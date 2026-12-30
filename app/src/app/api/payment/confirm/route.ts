import { NextRequest, NextResponse } from 'next/server';
import {
  getOrCreateUser,
  createGameEntry,
  generateVariantSeed,
  getUserById,
  getUserEntry,
  getUserEntryByTransaction,
  recordReveal,
  getUserReferrer,
  recordReferralEarning,
  getTodayStats,
  TaxRate,
  grantExtraLife,
  getOrCreateDailyPuzzle,
  getPaymentReferenceByRef,
  getCompletedPaymentByTransactionId,
  settlePaymentReference,
} from '@/lib/db';
import { getTodayDate } from '@/lib/supabase';
import type { PaymentReferenceRow, User } from '@/types/database';

/**
 * POST /api/payment/confirm
 *
 * Verifies a payment with the Worldcoin Developer Portal API and creates the
 * corresponding game state. Payment references are read from Supabase, so a
 * reference created on one serverless instance can be confirmed on another.
 *
 * Idempotency / recovery:
 * - Retrying a completed reference with its own transaction_id finishes or
 *   repeats the same grant, so a crash or a double tap never loses or doubles it.
 * - Only a definitive verdict marks a reference failed. Anything temporary
 *   returns 503 { retryable: true } and leaves it pending.
 *
 * Body:
 * - reference: payment reference from /api/payment/initiate
 * - transaction_id: transaction id returned by MiniKit
 */

const APP_ID = process.env.NEXT_PUBLIC_APP_ID;
const DEV_PORTAL_API_KEY = process.env.DEV_PORTAL_API_KEY;
const PLATFORM_WALLET = process.env.NEXT_PUBLIC_PLATFORM_WALLET;
const DEVELOPER_WALLET = process.env.NEXT_PUBLIC_DEVELOPER_WALLET;
const USDC_ADDRESS =
  process.env.USDC_CONTRACT_ADDRESS || '0x79A02482A880bCE3F13e09Da970dC34db4CD24d1';
const USDC_NAMES = ['usdc', 'usdce', 'usdc.e', USDC_ADDRESS.toLowerCase()];
const ACCEPTED_TRANSACTION_STATUSES = new Set([
  'pending',
  'mined',
  'completed',
  'submitted',
  'success',
]);
const VERIFY_TIMEOUT_MS = 8000;

// VERCEL_ENV keeps a deployment with a stray NODE_ENV=development from accepting mock payments.
const USE_MOCK_VERIFICATION =
  process.env.NODE_ENV === 'development' &&
  (process.env.VERCEL_ENV ?? 'development') === 'development' &&
  !DEV_PORTAL_API_KEY;

// World's live Developer Portal endpoint forwards the internal payments service record in camelCase
// (transactionStatus, inputTokenAmount, inputToken, recipientAddress, fromWalletAddress, miniappId),
// while the OpenAPI spec documents snake_case. Accept both so either shape verifies strictly.
interface TransactionResponse {
  reference?: string;
  referenceId?: string;
  transactionId?: string;
  transactionHash?: string;
  transactionStatus?: string;
  fromWalletAddress?: string;
  recipientAddress?: string;
  inputToken?: string;
  inputTokenAmount?: string | number;
  miniappId?: string;
  network?: string;
  updatedAt?: string;
  transaction_hash?: string;
  transaction_status?: string;
  from?: string;
  chain?: string;
  timestamp?: string;
  token_amount?: string | number;
  token?: string;
  to?: string;
  app_id?: string;
}

type Verdict =
  | { outcome: 'verified'; from?: string }
  // retry: no answer yet. reject: not this reference's transaction. failed: this payment is no good.
  | { outcome: 'retry' | 'reject' | 'failed'; error: string };

function retryLater(error: string) {
  return NextResponse.json({ error, retryable: true }, { status: 503 });
}

async function verifyTransactionWithWorldcoin(
  paymentRef: PaymentReferenceRow,
  transactionId: string
): Promise<Verdict> {
  if (USE_MOCK_VERIFICATION) {
    console.log('[Payment] Dev mode: Mocking transaction verification');
    return { outcome: 'verified', from: '0xDevMockWallet1234567890abcdef1234567890ab' };
  }

  // Must match the wallet the client pays for each type (see lib/worldcoin.ts).
  const recipient = paymentRef.type === 'reveal' ? DEVELOPER_WALLET : PLATFORM_WALLET;

  if (!DEV_PORTAL_API_KEY || !APP_ID || !recipient) {
    console.error('[Payment] Missing DEV_PORTAL_API_KEY, APP_ID or recipient wallet');
    return { outcome: 'retry', error: 'Server configuration error' };
  }

  let transaction: TransactionResponse;
  try {
    const response = await fetch(
      `https://developer.worldcoin.org/api/v2/minikit/transaction/${encodeURIComponent(transactionId)}?app_id=${APP_ID}&type=payment`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${DEV_PORTAL_API_KEY}` },
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Payment] Worldcoin API error:', response.status, errorText);
      return { outcome: 'retry', error: 'Could not verify the payment yet. Please try again.' };
    }

    transaction = ((await response.json()) ?? {}) as TransactionResponse;
  } catch (error) {
    console.error('[Payment] Error verifying with Worldcoin:', error);
    return { outcome: 'retry', error: 'Could not verify the payment yet. Please try again.' };
  }

  const reference = transaction.reference ?? transaction.referenceId;
  const status = (transaction.transactionStatus ?? transaction.transaction_status)?.toLowerCase();
  const amount = transaction.inputTokenAmount ?? transaction.token_amount;
  const token = transaction.inputToken ?? transaction.token;
  const to = transaction.recipientAddress ?? transaction.to;
  const from = transaction.fromWalletAddress ?? transaction.from;
  const appId = transaction.miniappId ?? transaction.app_id;

  if (reference && reference !== paymentRef.reference) {
    console.error(`[Payment] Transaction ${transactionId} belongs to another reference`);
    return { outcome: 'reject', error: 'Transaction does not match this payment' };
  }

  if (reference && status === 'failed') {
    return { outcome: 'failed', error: 'Transaction failed' };
  }

  // "pending"/"submitted" are accepted alongside "mined"/"completed", because the client
  // typically calls confirm before the transaction has propagated to the mined state.
  if (
    !reference ||
    !status ||
    !ACCEPTED_TRANSACTION_STATUSES.has(status) ||
    !/^\d+$/.test(String(amount)) ||
    !token ||
    !to
  ) {
    console.error('[Payment] Unexpected Worldcoin response, fields:', Object.keys(transaction), {
      hasReference: Boolean(reference),
      status,
      hasAmount: amount !== undefined && amount !== null,
      hasToken: Boolean(token),
      hasTo: Boolean(to),
    });
    return { outcome: 'retry', error: 'Could not verify the payment yet. Please try again.' };
  }

  const mismatches = [
    BigInt(String(amount)) !== BigInt(paymentRef.token_amount) && 'amount',
    to.toLowerCase() !== recipient.toLowerCase() && 'recipient',
    !USDC_NAMES.includes(token.toLowerCase()) && 'token',
    appId && appId !== APP_ID && 'app',
  ].filter(Boolean);

  if (mismatches.length > 0) {
    console.error(`[Payment] Transaction ${transactionId} has the wrong ${mismatches.join(', ')}`);
    return { outcome: 'failed', error: `Payment has the wrong ${mismatches.join(', ')}` };
  }

  return { outcome: 'verified', from };
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { reference, transaction_id } = body;

    if (!reference) {
      return NextResponse.json({ error: 'Missing payment reference' }, { status: 400 });
    }

    if (!transaction_id) {
      return NextResponse.json({ error: 'Missing transaction_id' }, { status: 400 });
    }

    let paymentRef = await getPaymentReferenceByRef(reference);

    if (!paymentRef) {
      return NextResponse.json(
        { error: 'Invalid or expired payment reference' },
        { status: 400 }
      );
    }

    console.log(
      `[Payment] Confirming ${paymentRef.type} payment: reference=${paymentRef.reference}, tx=${transaction_id}, status=${paymentRef.status}`
    );

    if (paymentRef.status === 'failed') {
      return NextResponse.json(
        { error: 'This payment previously failed. Please start a new payment.' },
        { status: 400 }
      );
    }

    if (paymentRef.status === 'completed' && paymentRef.transaction_id !== transaction_id) {
      return NextResponse.json(
        { error: 'Transaction does not match this payment' },
        { status: 400 }
      );
    }

    let firstConfirm = false;

    if (paymentRef.status !== 'completed') {
      const usedBy = await getCompletedPaymentByTransactionId(transaction_id);
      if (usedBy && usedBy.reference !== reference) {
        console.error(`[Payment] Transaction ${transaction_id} was already used by another reference`);
        return NextResponse.json(
          { error: 'This transaction was already used for another payment' },
          { status: 400 }
        );
      }

      const verdict = await verifyTransactionWithWorldcoin(paymentRef, transaction_id);

      if (verdict.outcome === 'retry') {
        return retryLater(verdict.error);
      }

      if (verdict.outcome !== 'verified') {
        if (verdict.outcome === 'failed') {
          await settlePaymentReference(reference, {
            status: 'failed',
            transaction_id,
            error_message: verdict.error,
          });
        }
        return NextResponse.json({ error: verdict.error }, { status: 400 });
      }

      const settled = await settlePaymentReference(reference, {
        status: 'completed',
        transaction_id,
        ...(verdict.from && { wallet_address: verdict.from }),
      });
      firstConfirm = settled !== null;

      // Not settled by us: go on only if a concurrent confirm completed it with this transaction.
      paymentRef = settled ?? (await getPaymentReferenceByRef(reference));
      if (paymentRef?.status !== 'completed' || paymentRef.transaction_id !== transaction_id) {
        return retryLater('Could not record the payment yet. Please try again.');
      }
    }

    if (paymentRef.type === 'entry') {
      return await handleEntryPayment(paymentRef, transaction_id);
    } else if (paymentRef.type === 'extra_life') {
      return await handleExtraLifePayment(paymentRef, transaction_id);
    } else {
      return await handleRevealPayment(paymentRef, transaction_id, firstConfirm);
    }
  } catch (error) {
    console.error('[Payment] Error confirming payment:', error);
    return retryLater('Failed to confirm payment');
  }
}

// Prizes go to wallet_address, so a payment may fill it but never replace it.
async function getPayingUser(paymentRef: PaymentReferenceRow): Promise<User> {
  const user = await getOrCreateUser(paymentRef.user_id, paymentRef.username ?? undefined);
  if (user.wallet_address || !paymentRef.wallet_address) return user;
  return getOrCreateUser(paymentRef.user_id, undefined, paymentRef.wallet_address);
}

// The player has already paid, so a commission error must not fail the request.
async function recordCommission(
  userId: string,
  type: 'entry' | 'reveal',
  sourceId: string,
  puzzleDate: string
) {
  try {
    const referrer = await getUserReferrer(userId);
    if (!referrer) return;
    const taxRate: TaxRate = type === 'entry' ? (await getTodayStats(puzzleDate)).taxRate : 20;
    await recordReferralEarning(referrer.id, userId, type, sourceId, puzzleDate, taxRate);
    console.log(`[Payment] Recorded ${type} referral commission for referrer ${referrer.id}`);
  } catch (error) {
    console.error('[Payment] Failed to record referral commission:', error);
  }
}

async function handleEntryPayment(paymentRef: PaymentReferenceRow, transactionId: string) {
  const user = await getPayingUser(paymentRef);

  // Looked up by transaction first, so repeating an old payment can't buy another day.
  // If an entry already exists for this user + day, return it instead of
  // erroring out. The on-chain transfer has already happened, so erroring here
  // is exactly the "paid but can't play" failure mode we're fixing.
  let entry =
    (await getUserEntryByTransaction(user.id, transactionId)) ??
    (await getUserEntry(user.id, paymentRef.puzzle_date));
  let puzzleDate = entry?.puzzle_date ?? paymentRef.puzzle_date;

  // A payment confirmed after midnight UTC buys the new puzzle, because the old one can't be played.
  if (!entry && puzzleDate !== getTodayDate()) {
    puzzleDate = getTodayDate();
    entry = await getUserEntry(user.id, puzzleDate);
  }

  const { puzzle, difficulty, puzzleId } = await getOrCreateDailyPuzzle(puzzleDate);
  const { applyVariantMapping } = await import('@/lib/variant');
  const variantPuzzle = applyVariantMapping(puzzle, user.id, puzzleDate);

  if (!entry) {
    const variantSeed = generateVariantSeed(user.id, puzzleDate);
    try {
      entry = await createGameEntry(user.id, puzzleId, puzzleDate, variantSeed, transactionId);
      await recordCommission(user.id, 'entry', entry.id, puzzleDate);
    } catch (error) {
      // A concurrent confirm may have created it; that request records the commission.
      entry = await getUserEntry(user.id, puzzleDate);
      if (!entry) throw error;
    }
  } else {
    console.log(
      `[Payment] Entry already existed for user=${user.id.substring(0, 16)}... date=${puzzleDate}; returning existing entry`
    );
  }

  // Creating the entry updates the streak in the database, so the earlier read is out of date.
  const updatedUser = await getUserById(user.id).catch((error) => {
    console.error('[Payment] Could not read the updated streak:', error);
    return null;
  });
  const { current_streak, longest_streak, has_streak_insurance } = updatedUser ?? user;

  console.log(`[Payment] Entry confirmed: user=${user.id.substring(0, 16)}..., date=${puzzleDate}`);

  return NextResponse.json({
    success: true,
    message: 'Entry confirmed! Good luck!',
    puzzle: variantPuzzle,
    date: puzzleDate,
    difficulty,
    entryId: entry.id,
    userStats: {
      currentStreak: current_streak || 0,
      longestStreak: longest_streak || 0,
      hasStreakInsurance: has_streak_insurance || false,
    },
  });
}

async function handleRevealPayment(
  paymentRef: PaymentReferenceRow,
  transactionId: string,
  firstConfirm: boolean
) {
  const { puzzle_date: puzzleDate, cell_row, cell_col } = paymentRef;

  if (cell_row === null || cell_col === null) {
    return NextResponse.json({ error: 'Missing cell position' }, { status: 400 });
  }

  const user = await getPayingUser(paymentRef);

  const { solution } = await getOrCreateDailyPuzzle(puzzleDate);

  const { generateVariantMapping } = await import('@/lib/variant');
  const mapping = generateVariantMapping(user.id, puzzleDate);
  const baseSolutionValue = solution[cell_row][cell_col];
  const mappedValue = mapping.get(baseSolutionValue) || baseSolutionValue;

  if (firstConfirm) {
    await recordReveal(user.id, puzzleDate, cell_row, cell_col, transactionId);
    await recordCommission(user.id, 'reveal', transactionId, puzzleDate);
  }

  console.log(
    `[Payment] Reveal confirmed: user=${user.id.substring(0, 16)}..., cell=[${cell_row},${cell_col}], value=${mappedValue}`
  );

  return NextResponse.json({
    success: true,
    message: 'Cell revealed!',
    value: mappedValue,
    row: cell_row,
    col: cell_col,
  });
}

async function handleExtraLifePayment(paymentRef: PaymentReferenceRow, transactionId: string) {
  const { puzzle_date: puzzleDate, game_entry_id: gameEntryId } = paymentRef;

  if (!gameEntryId) {
    return NextResponse.json({ error: 'Missing game entry ID' }, { status: 400 });
  }

  const user = await getPayingUser(paymentRef);

  const entry = await getUserEntry(user.id, puzzleDate);
  if (!entry) {
    return retryLater('Could not load your game yet. Please try again.');
  }
  if (entry.id !== gameEntryId) {
    return NextResponse.json({ error: 'Invalid game entry' }, { status: 400 });
  }

  const result = await grantExtraLife(user.id, gameEntryId, puzzleDate, transactionId);

  console.log(
    `[Payment] Extra life confirmed: user=${user.id.substring(0, 16)}..., maxMistakes=${result.maxMistakes}`
  );

  return NextResponse.json({
    success: true,
    message: 'Extra life purchased! You can continue playing.',
    mistakesCount: result.mistakesCount,
    maxMistakes: result.maxMistakes,
    gameLocked: result.gameLocked,
  });
}
