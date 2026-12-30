/**
 * Worldcoin MiniKit Integration
 * 
 * Handles:
 * - Wallet sign-in
 * - Payment processing ($1.00 entry, $0.20 reveal)
 * 
 * Payment flow follows Worldcoin best practices:
 * https://docs.world.org/mini-apps/commands/pay
 * 
 * 1. Backend generates payment reference (POST /api/payment/initiate)
 * 2. Frontend sends payment with reference via MiniKit
 * 3. Backend verifies payment with Worldcoin API (POST /api/payment/confirm)
 */

import { MiniKit } from '@worldcoin/minikit-js';
import { Permission, Tokens, tokenToDecimals } from '@worldcoin/minikit-js/commands';
import { getPersistedUserId } from '@/store/gameStore';

// =============================================================================
// CONSTANTS
// =============================================================================

// Entry fee in USDC - using tokenToDecimals for proper conversion
export const ENTRY_FEE_AMOUNT = 1; // $1.00
export const REVEAL_FEE_AMOUNT = 0.2; // $0.20
export const EXTRA_LIFE_FEE_AMOUNT = 0.25; // $0.25

// Convert to token decimals for MiniKit
export const ENTRY_FEE_USDC = tokenToDecimals(ENTRY_FEE_AMOUNT, Tokens.USDC).toString();
export const REVEAL_FEE_USDC = tokenToDecimals(REVEAL_FEE_AMOUNT, Tokens.USDC).toString();
export const EXTRA_LIFE_FEE_USDC = tokenToDecimals(EXTRA_LIFE_FEE_AMOUNT, Tokens.USDC).toString();

// Wallet addresses - set these in environment variables
// Platform wallet receives entry fees (forms prize pool)
// At midnight, prizes are distributed and remainder is swept to developer wallet
export const PLATFORM_WALLET = process.env.NEXT_PUBLIC_PLATFORM_WALLET || '0x0000000000000000000000000000000000000000';

// Developer wallet receives direct revenue (reveal fees, extra lives)
// WARNING: If not set, defaults to burn address - TOTAL LOSS OF REVENUE!
export const DEVELOPER_WALLET = process.env.NEXT_PUBLIC_DEVELOPER_WALLET || '0x0000000000000000000000000000000000000000';

// Log a warning if wallets are using default (burn) addresses
if (typeof window === 'undefined' && process.env.NODE_ENV === 'production') {
  if (PLATFORM_WALLET === '0x0000000000000000000000000000000000000000') {
    console.error('🚨 CRITICAL: NEXT_PUBLIC_PLATFORM_WALLET not set! Payments will be lost!');
  }
  if (DEVELOPER_WALLET === '0x0000000000000000000000000000000000000000') {
    console.error('🚨 CRITICAL: NEXT_PUBLIC_DEVELOPER_WALLET not set! Revenue will be lost!');
  }
}

// App ID from World Developer Portal
export const APP_ID = process.env.NEXT_PUBLIC_APP_ID || 'app_staging_demo';

const FETCH_TIMEOUT_MS = 15_000;
const SIGN_IN_TIMEOUT_MS = 60_000;
const CONFIRM_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];

// =============================================================================
// TYPES
// =============================================================================

export interface SignedInUser {
  id: string;
  username: string | null;
  walletAddress: string | null;
}

export interface PaymentResult {
  success: boolean;
  transactionId?: string;
  reference?: string;
  error?: string;
  // For entry payments
  puzzle?: number[][];
  date?: string;
  difficulty?: string;
  entryId?: string;
  // For reveal payments
  value?: number;
  row?: number;
  col?: number;
  // For extra life payments
  mistakesCount?: number;
  maxMistakes?: number;
  gameLocked?: boolean;
  // User stats (returned from session/payment APIs)
  userStats?: {
    currentStreak: number;
    longestStreak: number;
    hasStreakInsurance: boolean;
  };
}

export interface InitiatePaymentResponse {
  success: boolean;
  reference?: string;
  amount?: string;
  tokenAmount?: string;
  type?: 'entry' | 'reveal' | 'extra_life';
  error?: string;
}

export interface ConfirmPaymentResponse {
  success: boolean;
  message?: string;
  error?: string;
  // For entry payments
  puzzle?: number[][];
  date?: string;
  difficulty?: string;
  entryId?: string;
  // For reveal payments
  value?: number;
  row?: number;
  col?: number;
  // For extra life payments
  mistakesCount?: number;
  maxMistakes?: number;
  gameLocked?: boolean;
  // User stats (returned from payment confirm)
  userStats?: {
    currentStreak: number;
    longestStreak: number;
    hasStreakInsurance: boolean;
  };
}

// =============================================================================
// REQUESTS
// =============================================================================

export async function requestJson<T>(
  url: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T & { error?: string } }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { cache: 'no-store', ...init, signal: controller.signal });
    const data = response.ok ? await response.json() : await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    console.error(`[API] ${url} failed:`, error);
    throw new Error('Could not reach the server. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
  }
}

function postJson<T>(url: string, body: unknown) {
  return requestJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// =============================================================================
// SIGN-IN
// =============================================================================

/**
 * Check if MiniKit is available (running inside World App)
 */
export function isMiniKitAvailable(): boolean {
  return MiniKit.isInstalled();
}

let signInInFlight: Promise<SignedInUser> | null = null;

/**
 * Silently checks whether a valid session cookie already exists without triggering walletAuth.
 */
export async function checkExistingSession(): Promise<SignedInUser | null> {
  if (typeof window !== 'undefined' && !MiniKit.isInstalled()) {
    MiniKit.install(APP_ID);
  }
  try {
    const session = await requestJson<{ user: SignedInUser }>('/api/auth/me');
    return session.ok ? session.data.user : null;
  } catch {
    return null;
  }
}

/**
 * Returns the signed-in user, asking for a wallet signature only when there is no valid session.
 * Concurrent callers share one attempt. Rejects with an Error whose message can be shown to the user.
 */
export function ensureSignedIn(): Promise<SignedInUser> {
  signInInFlight ??= signIn()
    .catch((error) => {
      console.error('[Auth] Sign-in failed:', error);
      throw new Error(getSignInErrorMessage(error));
    })
    .finally(() => {
      signInInFlight = null;
    });
  return signInInFlight;
}

class SignInError extends Error {}

async function lookupWorldUsername(address: string): Promise<string | undefined> {
  try {
    const profile = await withTimeout(
      MiniKit.getUserByAddress(address),
      2_000,
      'Username lookup timed out'
    );
    return profile.username || undefined;
  } catch {
    return undefined;
  }
}

async function signIn(): Promise<SignedInUser> {
  if (!MiniKit.isInstalled()) {
    MiniKit.install(APP_ID);
  }

  const session = await requestJson<{ user: SignedInUser }>('/api/auth/me');
  if (session.ok) return session.data.user;
  if (session.status !== 401) throw new Error(`Session check returned ${session.status}`);

  if (!MiniKit.isInstalled()) {
    if (process.env.NODE_ENV === 'development') return verifySignIn({ dev: true });
    throw new SignInError('Please open this app in World App to play.');
  }

  const nonce = await requestJson<{ nonce: string }>('/api/auth/nonce');
  if (!nonce.ok) throw new Error(`Nonce request returned ${nonce.status}`);

  const { data } = await withTimeout(
    MiniKit.walletAuth({
      nonce: nonce.data.nonce,
      statement: 'Sign in to Sodoku Stake to enable prize payouts',
      expirationTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
    }),
    SIGN_IN_TIMEOUT_MS,
    'World App did not respond. Please try again.'
  );
  const username = await lookupWorldUsername(data.address);
  return verifySignIn({
    address: data.address,
    message: data.message,
    signature: data.signature,
    previousUserId: getPersistedUserId(),
    username,
  });
}

async function verifySignIn(body: object): Promise<SignedInUser> {
  const { ok, data } = await postJson<{ user: SignedInUser }>('/api/auth/verify', body);
  if (!ok) throw new SignInError(data.error || 'Sign-in failed. Please try again.');
  return data.user;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SignInError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function getSignInErrorMessage(error: unknown): string {
  if (error instanceof SignInError) return error.message;
  if (getErrorCode(error) === 'user_rejected') return 'Sign-in was cancelled. Please try again.';
  if (error instanceof Error && error.name === 'CommandUnavailableError') {
    return 'Please update World App to sign in.';
  }
  return 'Could not sign in. Check your connection and try again.';
}

function getErrorCode(error: unknown): string | undefined {
  const err = error as { error_code?: string; code?: string } | null;
  return err?.error_code || err?.code;
}

// =============================================================================
// NOTIFICATION PERMISSIONS
// =============================================================================

export type WorldNotificationPermissionState = 'granted' | 'denied' | 'unknown';

export type RequestNotificationPermissionStatus =
  | 'granted'
  | 'already_granted'
  | 'user_rejected'
  | 'already_requested'
  | 'permission_disabled'
  | 'unsupported'
  | 'unavailable'
  | 'error';

export interface RequestNotificationPermissionResult {
  granted: boolean;
  status: RequestNotificationPermissionStatus;
  message?: string;
}

/**
 * Reads the user's current World App notification permission for this mini app.
 * Returns 'unknown' outside World App or on older World App versions.
 */
export async function getWorldNotificationPermission(): Promise<WorldNotificationPermissionState> {
  if (typeof window === 'undefined') return 'unknown';
  if (!MiniKit.isInstalled()) {
    MiniKit.install(APP_ID);
  }
  if (!MiniKit.isInstalled()) return 'unknown';

  try {
    const result = await MiniKit.getPermissions();
    if (result.executedWith !== 'minikit') return 'unknown';
    const notifications = result.data.permissions?.notifications;
    if (notifications === true) return 'granted';
    if (notifications === false) return 'denied';
    return 'unknown';
  } catch (error) {
    console.warn('[Notifications] getPermissions unavailable:', error);
    return 'unknown';
  }
}

/**
 * Prompts the user inside World App to allow push notifications for this mini app.
 * Handles all MiniKit v2 permission error codes gracefully.
 */
export async function requestWorldNotificationPermission(): Promise<RequestNotificationPermissionResult> {
  if (typeof window === 'undefined') {
    return { granted: false, status: 'unavailable' };
  }
  if (!MiniKit.isInstalled()) {
    MiniKit.install(APP_ID);
  }
  if (!MiniKit.isInstalled()) {
    return {
      granted: false,
      status: 'unavailable',
      message: 'Open Sodoku Stake in World App to enable notifications.',
    };
  }

  try {
    const result = await MiniKit.requestPermission({
      permission: Permission.Notifications,
    });
    if (result.executedWith === 'minikit' && result.data.status === 'success') {
      return { granted: true, status: 'granted' };
    }
    return {
      granted: false,
      status: 'error',
      message: 'Could not enable notifications. Please try again.',
    };
  } catch (error) {
    const code = getErrorCode(error);
    if (code === 'already_granted') {
      return { granted: true, status: 'already_granted' };
    }
    if (code === 'user_rejected') {
      return {
        granted: false,
        status: 'user_rejected',
        message: 'You can turn notifications on anytime in Profile.',
      };
    }
    if (code === 'already_requested') {
      return {
        granted: false,
        status: 'already_requested',
        message: 'Enable notifications for Sodoku Stake in World App Settings.',
      };
    }
    if (code === 'permission_disabled') {
      return {
        granted: false,
        status: 'permission_disabled',
        message: 'Notifications are disabled in World App Settings.',
      };
    }
    if (
      code === 'unsupported_permission' ||
      (error instanceof Error && error.name === 'CommandUnavailableError')
    ) {
      return {
        granted: false,
        status: 'unsupported',
        message: 'Update World App to enable notifications.',
      };
    }
    console.warn('[Notifications] requestPermission failed:', error);
    return {
      granted: false,
      status: 'error',
      message: 'Could not enable notifications. Please try again.',
    };
  }
}

// =============================================================================
// SECURE PAYMENT PROCESSING (Backend-First Flow)
// =============================================================================

/**
 * Step 1: Initiate payment on the backend
 * This generates a secure reference ID that we'll use to verify the payment later
 */
async function initiatePayment(
  type: 'entry' | 'reveal' | 'extra_life',
  puzzleDate: string,
  details: {
    cellPosition?: { row: number; col: number };
    gameEntryId?: string;
    username?: string;
  }
): Promise<InitiatePaymentResponse> {
  try {
    const { ok, data } = await postJson<InitiatePaymentResponse>('/api/payment/initiate', {
      type,
      puzzleDate,
      ...details,
    });

    if (!ok || !data.success) {
      return {
        success: false,
        error: data.error || 'Failed to initiate payment',
      };
    }

    return {
      success: true,
      reference: data.reference,
      amount: data.amount,
      tokenAmount: data.tokenAmount,
      type: data.type,
    };

  } catch (error) {
    console.error('[Payment] Initiate error:', error);
    return {
      success: false,
      error: 'Failed to initiate payment',
    };
  }
}

/**
 * Step 2: Send payment via MiniKit
 * Uses the reference from step 1
 * 
 * @param toAddress - Optional destination wallet (defaults to PLATFORM_WALLET)
 */
async function sendPayment(
  reference: string,
  tokenAmount: string,
  description: string,
  toAddress?: string
): Promise<{ success: boolean; transactionId?: string; error?: string }> {
  try {
    // Default to platform wallet if no address specified
    const destinationWallet = toAddress || PLATFORM_WALLET;
    
    // Check if MiniKit is available
    if (!MiniKit.isInstalled()) {
      console.warn('[Payment] MiniKit not installed - running outside World App');
      // In development, return a mock success
      if (process.env.NODE_ENV === 'development') {
        return {
          success: true,
          transactionId: 'dev_mock_tx_' + Date.now(),
        };
      }
      return {
        success: false,
        error: 'Please open this app in World App to make payments',
      };
    }

    // Request payment with the backend-generated reference.
    // No timeout: the money may already have moved.
    const { data } = await MiniKit.pay({
      reference,
      to: destinationWallet,
      tokens: [
        {
          symbol: Tokens.USDC,
          token_amount: tokenAmount,
        },
      ],
      description,
    });

    console.log('[Payment] MiniKit payment successful:', data.transactionId);
    
    return {
      success: true,
      transactionId: data.transactionId,
    };

  } catch (error) {
    console.error('[Payment] MiniKit error:', error);
    return {
      success: false,
      error: getPaymentErrorMessage(getErrorCode(error)),
    };
  }
}

/**
 * Step 3: Confirm payment on the backend
 * This verifies the payment with Worldcoin API and processes the action.
 * The route is idempotent, so a lost response is retried rather than reported as a failed payment.
 */
async function confirmPayment(
  reference: string,
  transactionId: string
): Promise<ConfirmPaymentResponse & { unresolved?: boolean }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { ok, status, data } = await postJson<ConfirmPaymentResponse>('/api/payment/confirm', {
        reference,
        transaction_id: transactionId,
      });

      if (ok && data.success) return data;
      if (status < 500) {
        return {
          success: false,
          error: data.error || 'Failed to confirm payment',
        };
      }
      console.error('[Payment] Confirm returned', status, data.error);
    } catch (error) {
      console.error('[Payment] Confirm error:', error);
    }

    if (attempt === CONFIRM_RETRY_DELAYS_MS.length) {
      return {
        success: false,
        unresolved: true,
        error: 'Your payment was sent, but we could not confirm it yet. Please try again. You will not be charged twice.',
      };
    }
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_RETRY_DELAYS_MS[attempt]));
  }
}

const UNCONFIRMED_PAYMENTS_KEY = 'sodoku_stake_unconfirmed_payments';

type SentPayment = { reference: string; transactionId: string };

function loadUnconfirmedPayments(): Record<string, SentPayment> {
  try {
    return JSON.parse(localStorage.getItem(UNCONFIRMED_PAYMENTS_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveUnconfirmedPayments(payments: Record<string, SentPayment>): void {
  try {
    localStorage.setItem(UNCONFIRMED_PAYMENTS_KEY, JSON.stringify(payments));
  } catch (error) {
    console.error('[Payment] Could not remember the payment on this device:', error);
  }
}

/**
 * Complete secure payment flow: initiate → pay → confirm.
 * A sent payment is remembered until it is confirmed, so trying again confirms it instead of charging twice.
 *
 * @param target - What is being bought, so only the same purchase resumes the payment
 */
async function payAndConfirm(
  type: 'entry' | 'reveal' | 'extra_life',
  userId: string,
  puzzleDate: string,
  target: string,
  details: Parameters<typeof initiatePayment>[2],
  description: string,
  toAddress?: string
): Promise<PaymentResult> {
  const key = [userId, type, target].join('|');
  let sent: SentPayment | undefined = loadUnconfirmedPayments()[key];

  if (!sent) {
    const initResult = await initiatePayment(type, puzzleDate, details);
    if (!initResult.success) return { success: false, error: initResult.error };

    const payResult = await sendPayment(
      initResult.reference!,
      initResult.tokenAmount!,
      description,
      toAddress
    );
    if (!payResult.success) return { success: false, error: payResult.error };

    sent = { reference: initResult.reference!, transactionId: payResult.transactionId! };
    saveUnconfirmedPayments({ ...loadUnconfirmedPayments(), [key]: sent });
  }

  const { unresolved, ...confirmResult } = await confirmPayment(sent.reference, sent.transactionId);
  if (!unresolved) {
    const remaining = loadUnconfirmedPayments();
    delete remaining[key];
    saveUnconfirmedPayments(remaining);
  }

  return { ...confirmResult, ...sent };
}

/**
 * Process entry fee payment ($1.00 USDC)
 * 
 * @param userId - The signed-in user's id
 * @param puzzleDate - The date of the puzzle being entered
 * @param username - Shown on the leaderboard
 */
export function payEntryFee(
  userId: string,
  puzzleDate: string,
  username?: string
): Promise<PaymentResult> {
  return payAndConfirm('entry', userId, puzzleDate, '', { username }, `Sodoku Stake Entry - ${puzzleDate}`);
}

/**
 * Process reveal payment ($0.20 USDC)
 * 
 * @param userId - The signed-in user's id
 * @param puzzleDate - The date of the puzzle
 * @param cellPosition - The cell being revealed
 */
export function payRevealFee(
  userId: string,
  puzzleDate: string,
  cellPosition: { row: number; col: number }
): Promise<PaymentResult> {
  return payAndConfirm(
    'reveal',
    userId,
    puzzleDate,
    `${puzzleDate},${cellPosition.row},${cellPosition.col}`,
    { cellPosition },
    'Sodoku Stake - Reveal Cell',
    DEVELOPER_WALLET // Revenue goes directly to developer, not the prize pool
  );
}

/**
 * Process extra life payment ($0.25 USDC), which adds to the prize pool.
 * Allows user to continue playing after making too many mistakes.
 * 
 * @param userId - The signed-in user's id
 * @param puzzleDate - The date of the puzzle
 * @param gameEntryId - The game entry ID to add extra life to
 */
export function payExtraLife(
  userId: string,
  puzzleDate: string,
  gameEntryId: string
): Promise<PaymentResult> {
  return payAndConfirm('extra_life', userId, puzzleDate, gameEntryId, { gameEntryId }, 'Sodoku Stake - Extra Life');
}

// =============================================================================
// ERROR MESSAGES
// =============================================================================

function getPaymentErrorMessage(errorCode: string | undefined): string {
  const messages: Record<string, string> = {
    'user_rejected': 'Payment was cancelled.',
    'insufficient_balance': 'Insufficient balance. Please add funds to your wallet.',
    'payment_rejected': 'Payment was rejected. Please try again.',
    'invalid_receiver': 'Invalid payment recipient. Please contact support.',
    'transaction_failed': 'Transaction failed. Please try again.',
    'input_error': 'Invalid payment details. Please try again.',
    'user_blocked': 'Payments are not available in your region.',
    'generic_error': 'Payment failed. Please try again.',
  };
  return messages[errorCode || ''] || 'Payment failed. Please try again.';
}

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

/**
 * Format USDC amount for display
 */
export function formatUSDC(amountInSmallestUnit: string): string {
  const amount = parseInt(amountInSmallestUnit, 10) / 1_000_000;
  return `$${amount.toFixed(2)}`;
}
