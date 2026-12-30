/**
 * Prize Distribution Cron Job
 * 
 * POST /api/cron/distribute
 * 
 * Distributes prizes for yesterday's puzzle.
 * Should run daily at 00:00 UTC via Vercel cron.
 * 
 * Security: Requires CRON_SECRET header to prevent unauthorized access.
 */

import { NextRequest, NextResponse } from 'next/server';
import { ethers } from 'ethers';
import { createClient } from '@supabase/supabase-js';

export const maxDuration = 300;

// =============================================================================
// CONFIGURATION
// =============================================================================

const CRON_SECRET = process.env.CRON_SECRET;
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PAYOUT_WALLET_KEY = process.env.PAYOUT_WALLET_PRIVATE_KEY;
const DEVELOPER_WALLET = process.env.NEXT_PUBLIC_DEVELOPER_WALLET;
const RPC_URL = process.env.WORLD_CHAIN_RPC_URL || 'https://worldchain-mainnet.g.alchemy.com/public';
const USDC_ADDRESS = process.env.USDC_CONTRACT_ADDRESS || '0x79A02482A880bCE3F13e09Da970dC34db4CD24d1';

// Entry fee and rates
const ENTRY_FEE = 1.00;
const EXTRA_LIFE_FEE = 0.25;
const BASE_REFERRAL_RATE = 0.10;

// USDC ERC-20 minimal ABI
const USDC_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
];
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');

const RPC_TIMEOUT_MS = 15_000;
const SETTLE_TIMEOUT_MS = 60_000;
const RECEIPT_POLL_MS = 1_000;
// Leaves room to wait for the receipt and write the result before the function is killed.
const LAST_BROADCAST_MS = maxDuration * 1000 - SETTLE_TIMEOUT_MS - 15_000;

// How far back to look for winners an earlier run left unpaid.
const LOOKBACK_DAYS = 7;
const ENTRY_COLUMNS = 'id, puzzle_id, status, user_id, puzzle_date, prize_amount, refund_amount, prize_transaction_hash, streak_insurance_applied, extra_lives_purchased, users!inner(username, wallet_address, current_streak, has_streak_insurance, referred_by)';

// Notification API
const NOTIFICATION_API_URL = 'https://developer.worldcoin.org/api/v2/minikit/send-notification';

// =============================================================================
// TYPES
// =============================================================================

interface EntryWithUser {
  id: string;
  puzzle_id: string;
  status: 'in_progress' | 'won' | 'lost';
  user_id: string;
  puzzle_date: string;
  prize_amount: number | null;
  refund_amount: number | null;
  prize_transaction_hash: string | null;
  streak_insurance_applied: boolean;
  extra_lives_purchased: number | null;
  users: {
    username: string | null;
    wallet_address: string | null;
    current_streak: number;
    has_streak_insurance: boolean;
    referred_by: string | null;
  };
}

interface Settlement {
  outcome: 'confirmed' | 'reverted' | 'rejected' | 'unknown';
  receipt?: ethers.TransactionReceipt;
}

interface DistributionResult {
  success: boolean;
  puzzleDate: string;
  stats: {
    totalPlayers: number;
    winners: number;
    losers: number;
    taxRate: number;
    prizePerWinner: number;
    totalDistributed: number;
    platformRevenue: number;
  };
  payouts: {
    winners: number;
    insurance: number;
    referrals: number;
    failed: number;
  };
  error?: string;
}

// =============================================================================
// HELPERS
// =============================================================================

function calculateReferralCommissionRate(taxPercent: number): number {
  return BASE_REFERRAL_RATE * (taxPercent / 20);
}

/**
 * Timeout wrapper - rejects if operation takes too long
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => 
      setTimeout(() => reject(new Error(`${operation} timed out after ${timeoutMs}ms`)), timeoutMs)
    )
  ]);
}

/**
 * Retry helper for reads and idempotent writes. Never wrap sending a transfer in it.
 * Retries up to 3 times with exponential backoff
 */
async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelay: number = 1000
): Promise<T> {
  let lastError: Error | undefined;
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      console.log(`[Distribute] Attempt ${attempt}/${maxRetries} failed: ${lastError.message}`);
      
      if (attempt < maxRetries) {
        const delay = baseDelay * Math.pow(2, attempt - 1);
        console.log(`[Distribute] Retrying in ${delay}ms...`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  
  throw lastError;
}

/** Broadcasts rawTx (if given) and waits for the receipt: a broadcast error alone never proves the transfer failed. */
async function settleTransaction(
  provider: ethers.JsonRpcProvider,
  hash: string,
  rawTx?: string
): Promise<Settlement> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  const rpcTimeout = () => Math.max(1_000, Math.min(RPC_TIMEOUT_MS, deadline - Date.now()));
  let needsBroadcast = rawTx !== undefined;
  let mayBeKnown = !needsBroadcast;

  while (Date.now() < deadline) {
    if (rawTx && needsBroadcast) {
      try {
        await withTimeout(provider.broadcastTransaction(rawTx), rpcTimeout(), 'broadcast');
        needsBroadcast = false;
      } catch (err) {
        if (!mayBeKnown && ethers.isError(err, 'INSUFFICIENT_FUNDS')) {
          return { outcome: 'rejected' };
        }
        console.log(`[Distribute] Broadcast of ${hash} not acknowledged: ${err instanceof Error ? err.message : err}`);
      }
      mayBeKnown = true;
    }

    try {
      const receipt = await withTimeout(provider.getTransactionReceipt(hash), rpcTimeout(), 'receipt');
      if (receipt) {
        return { outcome: receipt.status === 1 ? 'confirmed' : 'reverted', receipt };
      }
    } catch (err) {
      console.log(`[Distribute] Receipt lookup for ${hash} failed: ${err instanceof Error ? err.message : err}`);
    }

    await new Promise(resolve => setTimeout(resolve, RECEIPT_POLL_MS));
  }

  return { outcome: 'unknown' };
}

/** Exact USDC moved by a transaction; the DB columns only keep cents. */
function transferredUnits(receipt: ethers.TransactionReceipt | null | undefined): bigint | null {
  const log = receipt?.logs.find(
    l => l.address.toLowerCase() === USDC_ADDRESS.toLowerCase() && l.topics[0] === TRANSFER_TOPIC
  );
  return log ? BigInt(log.data) : null;
}

const ZERO = BigInt(0);
const toUnits = (usdc: number) => ethers.parseUnits(usdc.toFixed(6), 6);
const toUSDC = (units: bigint) => Number(ethers.formatUnits(units, 6));

async function sendPrizeNotification(
  walletAddress: string,
  username: string,
  prizeAmount: number
): Promise<boolean> {
  const apiKey = process.env.WORLD_API_KEY || process.env.DEV_PORTAL_API_KEY;
  const appId = process.env.NEXT_PUBLIC_APP_ID;
  
  if (!apiKey || !appId) return false;
  
  try {
    const response = await fetch(NOTIFICATION_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        app_id: appId,
        wallet_addresses: [walletAddress],
        title: '💸 Prize sent!',
        message: `${username || 'Hey'}, $${prizeAmount.toFixed(2)} USDC is on its way to your wallet. Congrats!`,
        mini_app_path: '/?screen=profile',
      }),
    });
    
    return response.ok;
  } catch {
    return false;
  }
}

// =============================================================================
// MAIN DISTRIBUTION LOGIC
// =============================================================================

async function distributePrizes(puzzleDate: string): Promise<DistributionResult> {
  const startedAt = Date.now();
  console.log(`[Distribute] Starting distribution for ${puzzleDate}`);
  
  // Validate configuration
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Missing Supabase configuration');
  }
  
  if (!PAYOUT_WALLET_KEY || !DEVELOPER_WALLET) {
    throw new Error('Missing wallet configuration');
  }
  
  // Connect to Supabase
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
  
  // Get all entries for the date
  const { data: entries, error } = await supabase
    .from('game_entries')
    .select(ENTRY_COLUMNS)
    .eq('puzzle_date', puzzleDate);
  
  if (error) {
    throw new Error(`Database error: ${error.message}`);
  }

  // The hash is saved before broadcast, so a hash alone means "maybe paid"; refund_amount then holds the intended amount.
  const isClaimed = (e: EntryWithUser) =>
    !!e.prize_transaction_hash && e.prize_amount === null && !e.streak_insurance_applied;

  const lookbackStart = new Date(`${puzzleDate}T00:00:00Z`);
  lookbackStart.setUTCDate(lookbackStart.getUTCDate() - LOOKBACK_DAYS);
  const { data: unfinished, error: unfinishedError } = await supabase
    .from('game_entries')
    .select(ENTRY_COLUMNS)
    .or('status.eq.won,prize_transaction_hash.not.is.null')
    .is('prize_amount', null)
    .gte('puzzle_date', lookbackStart.toISOString().split('T')[0])
    .lt('puzzle_date', puzzleDate)
    .order('puzzle_date');

  if (unfinishedError) {
    throw new Error(`Database error: ${unfinishedError.message}`);
  }

  const earlierEntries = unfinished as unknown as EntryWithUser[];
  const earlierWinners = earlierEntries.filter(
    e => e.status === 'won' && (isClaimed(e) || ethers.isAddress(e.users.wallet_address))
  );
  const earlierInsurance = earlierEntries.filter(e => e.status !== 'won' && isClaimed(e));

  // Each day's entry and extra-life fees belong to that day, so fees already paid for later puzzles are left alone.
  const sumPoolFees = async (
    query: PromiseLike<{ data: { extra_lives_purchased: number | null }[] | null; error: { message: string } | null }>
  ) => {
    const { data, error: queryError } = await query;
    if (queryError || !data) throw new Error(`Database error: ${queryError?.message ?? 'no entries'}`);
    return data.reduce(
      (sum, row) => sum + ENTRY_FEE + (row.extra_lives_purchased ?? 0) * EXTRA_LIFE_FEE,
      0
    );
  };
  const laterFees = toUnits(await sumPoolFees(
    supabase.from('game_entries').select('extra_lives_purchased').gt('puzzle_date', puzzleDate)
  ));
  
  if ((!entries || entries.length === 0) && earlierWinners.length === 0 && earlierInsurance.length === 0) {
    return {
      success: true,
      puzzleDate,
      stats: { totalPlayers: 0, winners: 0, losers: 0, taxRate: 0, prizePerWinner: 0, totalDistributed: 0, platformRevenue: 0 },
      payouts: { winners: 0, insurance: 0, referrals: 0, failed: 0 },
    };
  }
  
  const typedEntries = (entries ?? []) as unknown as EntryWithUser[];
  
  // Connect to blockchain first to get actual balance
  // Unbatched, so a hung broadcast can't also block the receipt lookups that settle it.
  const provider = new ethers.JsonRpcProvider(RPC_URL, undefined, { batchMaxCount: 1, staticNetwork: true });
  const wallet = new ethers.Wallet(PAYOUT_WALLET_KEY, provider);
  const usdc = new ethers.Contract(USDC_ADDRESS, USDC_ABI, wallet);

  let successfulPayouts = 0;
  let failedPayouts = 0;
  let insurancePayouts = 0;
  const recovery = { winners: 0, failed: 0 };

  // Once set, nothing more is sent in this run.
  let halted = false;
  let nextNonce = 0;
  // Wallet balance as read once claims are resolved, less every transfer confirmed since.
  let walletBalance = ZERO;

  const claimEntry = async (entry: EntryWithUser, hash: string, amount: bigint) => {
    const { data, error: claimError } = await supabase
      .from('game_entries')
      .update({ prize_transaction_hash: hash, refund_amount: toUSDC(amount) })
      .eq('id', entry.id)
      .is('prize_transaction_hash', null)
      .is('prize_amount', null)
      .select('id');

    if (claimError || data?.length !== 1) {
      halted = true;
      throw new Error(claimError ? `claim not saved: ${claimError.message}` : 'already claimed by another run');
    }
  };

  // Only for a transfer that is certain not to have moved money. refund_amount stays, so a later night knows what is owed.
  const releaseClaim = (entry: EntryWithUser, hash: string) => withRetry(async () => {
    const { error: releaseError } = await supabase
      .from('game_entries')
      .update({ prize_transaction_hash: null })
      .eq('id', entry.id)
      .eq('prize_transaction_hash', hash);
    if (releaseError) throw new Error(`claim not released: ${releaseError.message}`);
  });

  // Resolves only once the transfer is confirmed.
  const sendTransfer = async (to: string, amount: bigint, entry?: EntryWithUser): Promise<string> => {
    const data = usdc.interface.encodeFunctionData('transfer', [to, amount]);
    const { nonce, rawTx } = await withRetry(() => withTimeout((async () => {
      const nonce = Math.max(await provider.getTransactionCount(wallet.address, 'pending'), nextNonce);
      // Explicit gas limit to avoid estimation hanging
      const tx = await wallet.populateTransaction({ to: USDC_ADDRESS, data, nonce, gasLimit: 100000 });
      return { nonce, rawTx: await wallet.signTransaction(tx) };
    })(), RPC_TIMEOUT_MS, 'signing'));
    const hash = ethers.keccak256(rawTx);

    if (Date.now() - startedAt > LAST_BROADCAST_MS) {
      halted = true;
      throw new Error('not enough time left in this run');
    }

    if (entry) await claimEntry(entry, hash, amount);

    console.log(`[Distribute] Broadcasting ${hash} (nonce ${nonce}, ${ethers.formatUnits(amount, 6)} USDC)`);
    const { outcome } = await settleTransaction(provider, hash, rawTx);

    if (outcome === 'confirmed' || outcome === 'reverted') {
      nextNonce = nonce + 1;
    } else {
      halted = true;
    }
    if (entry && (outcome === 'reverted' || outcome === 'rejected')) await releaseClaim(entry, hash);
    if (outcome !== 'confirmed') throw new Error(`transfer ${hash} (nonce ${nonce}) ${outcome}`);
    walletBalance -= amount;
    return hash;
  };

  const recordWinnerPaid = async (winner: EntryWithUser, hash: string, amountUSDC: number) => {
    let attempts = 0;
    const finalised = await withRetry(async () => {
      attempts++;
      const { data, error: updateError } = await supabase
        .from('game_entries')
        .update({ prize_amount: amountUSDC, refund_amount: null })
        .eq('id', winner.id)
        .eq('prize_transaction_hash', hash)
        .is('prize_amount', null)
        .select('id');
      if (updateError) throw new Error(`paid in ${hash} but not recorded: ${updateError.message}`);
      // On a retry, no match means the first attempt was saved and only its reply was lost.
      return data.length === 1 || attempts > 1;
    });
    // An overlapping run recorded it, and does the rest too.
    if (!finalised) return;

    // Update user's total earnings
    try {
      const currentEarnings = await withRetry(async () => {
        const { data, error: readError } = await supabase
          .from('users')
          .select('total_earnings')
          .eq('id', winner.user_id)
          .single();
        if (readError) throw new Error(readError.message);
        return data.total_earnings || 0;
      });
      await withRetry(async () => {
        const { error: updateError } = await supabase
          .from('users')
          .update({ total_earnings: currentEarnings + amountUSDC })
          .eq('id', winner.user_id);
        if (updateError) throw new Error(updateError.message);
      });
    } catch (err) {
      console.error(`[Distribute] ⚠️ total_earnings not updated for user ${winner.user_id} (run scripts/backfill-stats.ts):`, err);
    }

    // Send notification
    if (winner.users.wallet_address) {
      await sendPrizeNotification(winner.users.wallet_address, winner.users.username || 'Player', amountUSDC);
    }
  };

  const recordInsurancePaid = async (loser: EntryWithUser, hash: string, amountUSDC: number) => {
    // Consumed before the entry is marked paid, so a re-run can finish a crash in between.
    await withRetry(async () => {
      const { error: consumeError } = await supabase
        .from('users')
        .update({ has_streak_insurance: false, insurance_streak: 0 })
        .eq('id', loser.user_id);
      if (consumeError) throw new Error(`paid in ${hash} but insurance not consumed: ${consumeError.message}`);
    });
    await withRetry(async () => {
      const { error: updateError } = await supabase
        .from('game_entries')
        .update({ streak_insurance_applied: true, refund_amount: amountUSDC })
        .eq('id', loser.id)
        .eq('prize_transaction_hash', hash);
      if (updateError) throw new Error(`paid in ${hash} but not recorded: ${updateError.message}`);
    });
  };

  // What a date's winners got, read from the chain.
  const prizePaid = async (paid: EntryWithUser[]): Promise<bigint> => {
    const reference = paid.reduce((a, b) => ((b.prize_amount ?? 0) > (a.prize_amount ?? 0) ? b : a));
    const receipt = await withRetry(() => withTimeout(
      provider.getTransactionReceipt(reference.prize_transaction_hash!), RPC_TIMEOUT_MS, 'receipt'
    ));
    return transferredUnits(receipt) ?? toUnits(reference.prize_amount ?? 0);
  };

  // Resolve transfers an earlier run claimed but didn't record.
  const claims = [...earlierWinners, ...earlierInsurance, ...typedEntries].filter(isClaimed);
  const settlements = await Promise.all(claims.map(e => settleTransaction(provider, e.prize_transaction_hash!)));

  // Recorded one by one: the same user can have claims on two dates, and both add to total_earnings.
  for (const [i, entry] of claims.entries()) {
    const isEarlier = entry.puzzle_date !== puzzleDate;
    const hash = entry.prize_transaction_hash!;
    const { outcome, receipt } = settlements[i];
    try {
      if (outcome === 'confirmed') {
        const units = transferredUnits(receipt);
        const amountUSDC = units === null ? entry.refund_amount ?? 0 : toUSDC(units);
        if (entry.status === 'won') {
          entry.prize_amount = amountUSDC;
          await recordWinnerPaid(entry, hash, amountUSDC);
          if (isEarlier) recovery.winners++;
          else successfulPayouts++;
        } else {
          entry.streak_insurance_applied = true;
          await recordInsurancePaid(entry, hash, amountUSDC);
          insurancePayouts++;
        }
      } else if (outcome === 'reverted') {
        await releaseClaim(entry, hash);
        entry.prize_transaction_hash = null;
      } else {
        // Still in the mempool: new transfers would queue behind it.
        const inMempool = await withTimeout(provider.getTransaction(hash), RPC_TIMEOUT_MS, 'lookup')
          .then(tx => tx !== null, () => true);
        if (inMempool) halted = true;
        throw new Error(`MANUAL REVIEW: claimed for $${entry.refund_amount}, ${inMempool ? 'unconfirmed' : 'not on chain'}. Not paying again; clear prize_transaction_hash only once that hash can no longer be mined.`);
      }
    } catch (err) {
      if (isEarlier) recovery.failed++;
      else failedPayouts++;
      console.error(`[Distribute] ❌ Could not resolve ${hash} for entry ${entry.id}:`, err);
    }
  }

  // Get actual USDC balance in prize pool wallet
  walletBalance = await withRetry(() => usdc.balanceOf(wallet.address));

  // Winners of earlier dates come first, oldest date first, each owed what their date paid.
  const debts: { winner: EntryWithUser; units: bigint }[] = [];
  let unknownFees = ZERO;
  for (const date of new Set(earlierWinners.map(e => e.puzzle_date))) {
    const ofDate = earlierWinners.filter(e => e.puzzle_date === date);
    const owed = ofDate.filter(e => e.prize_amount === null);
    if (owed.length === 0) continue;

    const { data: paid, error: paidError } = await supabase
      .from('game_entries')
      .select(ENTRY_COLUMNS)
      .eq('puzzle_date', date)
      .eq('status', 'won')
      .gt('prize_amount', 0)
      .not('prize_transaction_hash', 'is', null)
      .order('prize_amount', { ascending: false })
      .limit(1);
    if (paidError) throw new Error(`Database error: ${paidError.message}`);

    const paidOnDate = [...ofDate.filter(e => e.prize_amount !== null), ...(paid as unknown as EntryWithUser[])];
    const units = paidOnDate.length > 0
      ? await prizePaid(paidOnDate)
      : toUnits(Math.max(...owed.map(e => e.refund_amount ?? 0)));
    if (units > ZERO) debts.push(...owed.map(winner => ({ winner, units })));
    else {
      // Its prizes were never worked out, so that date's fees are held back until someone decides.
      unknownFees += toUnits(await sumPoolFees(
        supabase.from('game_entries').select('extra_lives_purchased').eq('puzzle_date', date)
      ));
      recovery.failed += owed.length;
      console.error(`[Distribute] 🔎 MANUAL REVIEW: ${owed.length} winner(s) on ${date} have no recorded prize. Check on chain that they were not paid, then set refund_amount on each to the prize owed, or prize_amount to 0 to write it off.`);
    }
  }

  const total = (list: typeof debts) => list.reduce((sum, d) => sum + d.units, ZERO);
  const claimedDebts = debts.filter(d => isClaimed(d.winner));
  let reserved = total(debts);
  // Fees of a date that has already paid out are gone from the wallet, so there is nothing left to protect.
  const todaysPoolAmount = typedEntries.reduce(
    (sum, e) => sum + ENTRY_FEE + (e.extra_lives_purchased ?? 0) * EXTRA_LIFE_FEE,
    0
  );
  const todaysFees = typedEntries.some(e => e.prize_transaction_hash) ? ZERO : toUnits(todaysPoolAmount);

  for (const { winner, units } of debts.filter(d => !claimedDebts.includes(d))) {
    const label = `$${toUSDC(units)} owed to ${winner.id} since ${winner.puzzle_date}`;
    try {
      if (winner.refund_amount === null) {
        throw new Error('MANUAL REVIEW: no amount was recorded, so it may already have been sent. Check the wallet on chain, then set refund_amount to pay it or prize_amount to write it off');
      }
      if (halted) throw new Error('sending has stopped for this run');
      if (units > walletBalance - total(claimedDebts) - laterFees - todaysFees) throw new Error('not covered by what earlier dates left in the wallet');
      const hash = await sendTransfer(winner.users.wallet_address!, units, winner);
      reserved -= units;
      winner.prize_amount = toUSDC(units);
      await recordWinnerPaid(winner, hash, winner.prize_amount);
      recovery.winners++;
      console.log(`[Distribute] ✅ Paid ${label}`);
    } catch (err) {
      recovery.failed++;
      console.error(`[Distribute] ❌ Failed to pay ${label}: ${err instanceof Error ? err.message : err}`);
    }
  }
  const recoveredUSDC = earlierWinners.reduce((sum, e) => sum + (e.prize_amount ?? 0), 0);

  if (typedEntries.length === 0) {
    return {
      success: true,
      puzzleDate,
      stats: { totalPlayers: 0, winners: 0, losers: 0, taxRate: 0, prizePerWinner: 0, totalDistributed: recoveredUSDC, platformRevenue: 0 },
      payouts: { winners: recovery.winners, insurance: 0, referrals: 0, failed: recovery.failed },
    };
  }

  const smaller = (a: bigint, b: bigint) => (a < b ? a : b);
  const orZero = (units: bigint) => (units > ZERO ? units : ZERO);
  const owedEarlier = reserved + unknownFees;
  // What earlier dates are owed comes out of what they left behind, never out of today's own fees.
  const heldBack = smaller(owedEarlier, orZero(walletBalance - laterFees - todaysFees));
  const balance = orZero(walletBalance - laterFees - heldBack);
  const balanceUSDC = toUSDC(balance);
  
  console.log(`[Distribute] Prize pool balance: $${balanceUSDC.toFixed(2)} USDC ($${toUSDC(heldBack).toFixed(2)} held for earlier dates, $${toUSDC(laterFees).toFixed(2)} for later ones)`);
  
  // Count winners (status === 'won'). winnerCount is the total for prize math;
  // winnersToPay is the subset still needing payout, so re-runs don't double-pay.
  const totalPlayers = typedEntries.length;
  const wonEntries = typedEntries.filter(e => e.status === 'won');
  const nonWinners = typedEntries.filter(e => e.status !== 'won');
  const winnerCount = wonEntries.length;
  const winnersToPay = wonEntries.filter(e => !e.prize_transaction_hash && e.prize_amount === null);
  const unresolvedWinners = wonEntries.filter(isClaimed);
  const paidWinners = wonEntries.filter(e => e.prize_transaction_hash && !isClaimed(e));
  const alreadyPaidWinners = paidWinners.length;

  // Streak insurance - calculate obligation first (reserved from balance).
  // Skip recipients already paid on a prior run.
  const insuranceRecipients = nonWinners.filter(
    e => e.users.has_streak_insurance === true && !e.streak_insurance_applied && !e.prize_transaction_hash
  );
  const insurancePerPerson = ENTRY_FEE * 0.50;
  // Unresolved claims may still leave the wallet, so they stay reserved.
  const insuranceOwedCount = insuranceRecipients.length + nonWinners.filter(isClaimed).length;
  const totalInsuranceNeeded = insuranceOwedCount * insurancePerPerson;
  
  // Reserve insurance from balance first, then calculate prizes from remainder
  // If balance can't cover full insurance, reduce proportionally
  let actualInsurancePayout = insurancePerPerson;
  let insuranceReserve = totalInsuranceNeeded;
  let insuranceUnits = toUnits(insurancePerPerson);
  
  if (balanceUSDC < totalInsuranceNeeded) {
    // Not enough for full insurance - pay what we can proportionally
    insuranceReserve = balanceUSDC;
    actualInsurancePayout = insuranceOwedCount > 0 
      ? balanceUSDC / insuranceOwedCount 
      : 0;
    insuranceUnits = balance / BigInt(insuranceOwedCount);
    console.log(`[Distribute] ⚠️ Insufficient balance for full insurance. Reduced to $${actualInsurancePayout.toFixed(2)} per person`);
  }
  
  // Available balance for winners after insurance is reserved
  const availableForWinners = Math.max(0, balanceUSDC - insuranceReserve);
  
  // Calculate dynamic platform fee based on winner ratio
  const winnerRatio = totalPlayers > 0 ? winnerCount / totalPlayers : 0;
  let platformFeePercent: number;
  
  if (winnerRatio <= 0.80) {
    platformFeePercent = 0.20;
  } else if (winnerRatio <= 0.90) {
    platformFeePercent = 0.10;
  } else {
    platformFeePercent = 0;
  }
  
  // Calculate prize distribution from available balance (after insurance)
  const platformFee = availableForWinners * platformFeePercent;
  const prizePool = availableForWinners - platformFee;
  let payoutPerWinner = winnerCount > 0 ? prizePool / winnerCount : 0;
  // Transfers use whole units rounded down: a prize rounded up can leave the last one short.
  const availableUnits = balance - insuranceUnits * BigInt(insuranceOwedCount);
  let prizeUnits = winnerCount > 0
    ? availableUnits * BigInt(Math.round((1 - platformFeePercent) * 100)) / BigInt(100 * winnerCount)
    : ZERO;

  // Winners left over from an earlier run get what the others got, not a share of what's left.
  let coversPrizes = true;
  if (paidWinners.length > 0) {
    prizeUnits = await prizePaid(paidWinners);
    payoutPerWinner = toUSDC(prizeUnits);
    coversPrizes = prizeUnits * BigInt(winnersToPay.length + unresolvedWinners.length) <= availableUnits;
  }
  
  console.log(`[Distribute] Players: ${totalPlayers}, Winners: ${winnerCount} (${alreadyPaidWinners} already paid), Tax: ${platformFeePercent * 100}%`);
  console.log(`[Distribute] Balance: $${balanceUSDC.toFixed(2)}, Insurance reserve: $${insuranceReserve.toFixed(2)}, Available for winners: $${availableForWinners.toFixed(2)}`);
  console.log(`[Distribute] Prize per winner: $${payoutPerWinner.toFixed(2)}, Insurance per person: $${actualInsurancePayout.toFixed(2)}`)

  // Refuse to send dust — if the wallet was already swept on a prior run, the
  // math collapses to ~0 and we'd fire useless or reverting transfers.
  const canPayWinners = payoutPerWinner >= 0.01 && coversPrizes;
  if (!canPayWinners && winnersToPay.length > 0) {
    console.error(`[Distribute] ❌ payoutPerWinner=$${payoutPerWinner.toFixed(6)} ${coversPrizes ? 'below dust threshold' : 'not covered by the balance'}; ${winnersToPay.length} winner(s) need manual recovery`);
    failedPayouts += winnersToPay.length;
  }

  // Saved before paying: a later night pays only winners with a recorded amount, even if this run is killed.
  if (canPayWinners && winnersToPay.length > 0) {
    await withRetry(async () => {
      const { error: amountError } = await supabase
        .from('game_entries')
        .update({ refund_amount: payoutPerWinner })
        .eq('puzzle_date', puzzleDate)
        .eq('status', 'won')
        .is('prize_amount', null)
        .is('prize_transaction_hash', null);
      if (amountError) throw new Error(amountError.message);
    }).catch(err => console.error(`[Distribute] ⚠️ Amount owed to unpaid winners ($${payoutPerWinner}) not saved:`, err));
  }

  // Pay winners
  for (const winner of canPayWinners ? winnersToPay : []) {
    const walletAddr = winner.users.wallet_address;
    
    if (!walletAddr) {
      console.log(`[Distribute] Skipping winner ${winner.id} - no wallet`);
      failedPayouts++;
      continue;
    }
    
    if (halted) {
      failedPayouts++;
      continue;
    }
    
    console.log(`[Distribute] Processing winner ${winner.id.substring(0, 8)}... -> ${walletAddr.substring(0, 10)}...`);
    
    try {
      const hash = await sendTransfer(walletAddr, prizeUnits, winner);
      await recordWinnerPaid(winner, hash, payoutPerWinner);
      
      successfulPayouts++;
      console.log(`[Distribute] ✅ Paid $${payoutPerWinner.toFixed(2)} to ${walletAddr.substring(0, 10)}...`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.error(`[Distribute] ❌ Failed to pay ${winner.id}: ${errorMsg}`);
      failedPayouts++;
    }
  }
  
  // Pay insurance
  for (const loser of insuranceRecipients) {
    const walletAddr = loser.users.wallet_address;
    
    if (!walletAddr || halted) {
      failedPayouts++;
      continue;
    }
    
    console.log(`[Distribute] Processing insurance for ${loser.id.substring(0, 8)}...`);
    
    try {
      const hash = await sendTransfer(walletAddr, insuranceUnits, loser);
      await recordInsurancePaid(loser, hash, actualInsurancePayout);
      
      insurancePayouts++;
      console.log(`[Distribute] ✅ Paid insurance $${actualInsurancePayout.toFixed(2)} to ${walletAddr.substring(0, 10)}...`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.error(`[Distribute] ❌ Failed insurance for ${loser.id}: ${errorMsg}`);
      failedPayouts++;
    }
  }
  
  // Sweep remaining to developer wallet. Skip if any payouts failed — the
  // leftover balance still owes someone, and we shouldn't move it out of the
  // payout wallet before that's resolved.
  console.log(`[Distribute] Checking remaining balance for sweep...`);
  let remainingBalance: bigint = await withRetry(() => usdc.balanceOf(wallet.address));
  if (owedEarlier + laterFees > ZERO) {
    // The node may still report a balance from before the last transfers, which would let the sweep eat into money that is owed.
    remainingBalance = orZero(smaller(remainingBalance, walletBalance) - owedEarlier - laterFees);
  }
  const remainingUSDC = toUSDC(remainingBalance);
  console.log(`[Distribute] Remaining balance: $${remainingUSDC.toFixed(2)}`);

  if (failedPayouts > 0 || halted) {
    console.error(`[Distribute] ⛔ Skipping sweep — ${failedPayouts} payout(s) failed; leaving $${remainingUSDC.toFixed(2)} in payout wallet for recovery`);
  } else if (remainingUSDC > 0.01) {
    try {
      console.log(`[Distribute] Sweeping to developer wallet: ${DEVELOPER_WALLET?.substring(0, 10)}...`);
      await sendTransfer(DEVELOPER_WALLET, remainingBalance);
      console.log(`[Distribute] ✅ Swept $${remainingUSDC.toFixed(2)} to developer wallet`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.error(`[Distribute] ❌ Failed to sweep: ${errorMsg}`);
    }
  }
  
  const totalDistributed = (successfulPayouts * payoutPerWinner) + (insurancePayouts * actualInsurancePayout) + recoveredUSDC;

  // Persist daily summary so new-puzzle notifications and historical stats can read yesterday's results.
  const puzzleId = typedEntries[0]?.puzzle_id;
  if (puzzleId) {
    try {
      const { error: resultsError } = await supabase
        .from('daily_results')
        .upsert(
          {
            puzzle_id: puzzleId,
            date: puzzleDate,
            total_players: totalPlayers,
            total_winners: winnerCount,
            total_entry_pool: Number(todaysPoolAmount.toFixed(2)),
            applied_tax_rate: Math.round(platformFeePercent * 100),
            platform_fee: Number(platformFee.toFixed(2)),
            prize_pool: Number(prizePool.toFixed(2)),
            prize_per_winner: winnerCount > 0 ? Number(payoutPerWinner.toFixed(2)) : 0,
            distributed_at: new Date().toISOString(),
          },
          { onConflict: 'date' }
        );
      if (resultsError) {
        console.error('[Distribute] ⚠️ Failed to record daily_results:', resultsError.message);
      }
    } catch (err) {
      console.error('[Distribute] ⚠️ Error recording daily_results:', err);
    }
  }
  
  return {
    success: true,
    puzzleDate,
    stats: {
      totalPlayers,
      winners: winnerCount,
      losers: nonWinners.length,
      taxRate: platformFeePercent * 100,
      prizePerWinner: payoutPerWinner,
      totalDistributed,
      platformRevenue: remainingUSDC,
    },
    payouts: {
      winners: successfulPayouts + recovery.winners,
      insurance: insurancePayouts,
      referrals: 0, // Simplified - referrals handled separately
      failed: failedPayouts + recovery.failed,
    },
  };
}

// =============================================================================
// API HANDLER
// =============================================================================

export async function POST(request: NextRequest) {
  // Verify cron secret
  if (process.env.NODE_ENV === 'production') {
    const authHeader = request.headers.get('authorization');
    const providedSecret = authHeader?.replace('Bearer ', '');
    
    if (!CRON_SECRET || providedSecret !== CRON_SECRET) {
      console.error('[Distribute] Unauthorized request');
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }
  
  try {
    // Calculate yesterday's date
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const puzzleDate = yesterday.toISOString().split('T')[0];
    
    console.log(`[Distribute] Starting cron job for ${puzzleDate}`);
    
    const result = await distributePrizes(puzzleDate);

    console.log('[Distribute] Complete:', JSON.stringify(result.stats));

    // Surface partial failures as a non-2xx so Vercel's failed-crons view fires.
    if (result.payouts.failed > 0) {
      return NextResponse.json(
        { ...result, success: false, error: `${result.payouts.failed} payout(s) failed` },
        { status: 500 }
      );
    }

    return NextResponse.json(result);

  } catch (error) {
    console.error('[Distribute] Error:', error);
    return NextResponse.json(
      { 
        success: false,
        error: error instanceof Error ? error.message : 'Distribution failed',
      },
      { status: 500 }
    );
  }
}

// Vercel cron jobs send GET requests, so we need to handle them
export async function GET(request: NextRequest) {
  // Vercel cron jobs use GET - forward to main handler
  return POST(request);
}


