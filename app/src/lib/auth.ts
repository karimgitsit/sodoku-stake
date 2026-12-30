import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { createPublicClient, http } from 'viem';
import { worldchain } from 'viem/chains';
import { parseSiweMessage, verifySiweMessage } from '@worldcoin/minikit-js/siwe';
import { getOrCreateUser, getUserById } from '@/lib/db';
import { getServerClient } from '@/lib/supabase';
import type { User } from '@/types/database';

type TokenPurpose = 'session' | 'nonce';

export const SESSION_COOKIE = 'sodoku_session';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const NONCE_COOKIE = 'sodoku_nonce';
export const NONCE_TTL_SECONDS = 10 * 60;

const WALLET_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

// A separate key per purpose stops a nonce cookie from being accepted as a session.
function sign(purpose: TokenPurpose, payload: string): Buffer {
  const secret =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    (process.env.NODE_ENV === 'development' ? 'sodoku-stake-development-only' : '');
  if (!secret) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required to sign sessions');
  }
  const key = createHmac('sha256', secret).update(`sodoku-stake:${purpose}`).digest();
  return createHmac('sha256', key).update(payload).digest();
}

export function createToken(purpose: TokenPurpose, value: string, ttlSeconds: number): string {
  const expiresAt = Date.now() + ttlSeconds * 1000;
  const payload = Buffer.from(JSON.stringify({ value, expiresAt })).toString('base64url');
  return `${payload}.${sign(purpose, payload).toString('base64url')}`;
}

export function readToken(purpose: TokenPurpose, token: string | undefined): string | null {
  const [payload, signature] = token?.split('.') ?? [];
  if (!payload || !signature) return null;

  const expected = sign(purpose, payload);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  const { value, expiresAt } = JSON.parse(Buffer.from(payload, 'base64url').toString());
  return expiresAt > Date.now() ? value : null;
}

export async function getSessionUser(request: NextRequest): Promise<User | null> {
  const userId = readToken('session', request.cookies.get(SESSION_COOKIE)?.value);
  return userId ? getUserById(userId) : null;
}

export function notSignedInResponse() {
  return NextResponse.json(
    { error: 'Please sign in to continue.', code: 'not_signed_in' },
    { status: 401 }
  );
}

export function toPublicUser(user: User) {
  return { id: user.id, username: user.username, walletAddress: user.wallet_address };
}

function matchesAllowedHost(domain: string, host: string | null, forwardedHost?: string | null): boolean {
  const normalizedDomain = domain.replace(/^https?:\/\//, '').toLowerCase();
  const allowed = [host, forwardedHost?.split(',')[0]?.trim()]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase());
  return allowed.includes(normalizedDomain);
}

export async function verifyWalletSignature(
  payload: { address: string; message: string; signature: string },
  nonce: string,
  host: string | null,
  forwardedHost?: string | null
): Promise<boolean> {
  if (!WALLET_ADDRESS.test(payload.address)) return false;

  const client = createPublicClient({
    chain: worldchain,
    transport: http(process.env.WORLD_CHAIN_RPC_URL, { timeout: 10_000, retryCount: 2 }),
  });

  try {
    const { isValid, siweMessageData } = await verifySiweMessage(
      payload,
      nonce,
      undefined,
      undefined,
      client
    );
    // verifySiweMessage ignores the domain, so a signature given to another site would pass without this.
    if (isValid && matchesAllowedHost(siweMessageData.domain, host, forwardedHost)) {
      return true;
    }
  } catch (error) {
    console.warn('[Auth] verifySiweMessage failed, trying ERC-6492 fallback:', error);
  }

  // Fallback via viem verifyMessage supports counterfactual (ERC-6492) smart wallets
  // that have not yet been deployed on World Chain.
  try {
    const siwe = parseSiweMessage(payload.message);
    if (siwe.nonce !== nonce) return false;
    if (siwe.expiration_time && new Date(siwe.expiration_time) < new Date()) return false;
    if (siwe.not_before && new Date(siwe.not_before) > new Date()) return false;
    if (siwe.address && siwe.address.toLowerCase() !== payload.address.toLowerCase()) return false;
    if (!matchesAllowedHost(siwe.domain, host, forwardedHost)) return false;

    return await client.verifyMessage({
      address: payload.address as `0x${string}`,
      message: payload.message,
      signature: payload.signature as `0x${string}`,
    });
  } catch (error) {
    console.warn('[Auth] Wallet signature rejected:', error);
    return false;
  }
}

export async function getUserForWallet(
  address: string,
  previousUserId?: unknown,
  username?: unknown
): Promise<User> {
  if (!WALLET_ADDRESS.test(address)) {
    throw new Error('Invalid wallet address');
  }

  const cleanUsername =
    typeof username === 'string' && username.trim().length > 0 ? username.trim() : undefined;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = getServerClient() as any;
  if (db) {
    // Existing players are keyed by World ID hash, so they can only be recognised by their wallet.
    const { data, error } = await db
      .from('users')
      .select('*')
      .ilike('wallet_address', address)
      .order('last_played_date', { ascending: false, nullsFirst: false })
      .order('total_games_played', { ascending: false })
      .limit(1);
    if (error) {
      throw new Error(`Wallet lookup failed: ${error.message}`);
    }
    if (data.length > 0) {
      const existing = data[0] as User;
      if (cleanUsername && !existing.username) {
        const { data: updated } = await db
          .from('users')
          .update({ username: cleanUsername, updated_at: new Date().toISOString() })
          .eq('id', existing.id)
          .select('*')
          .maybeSingle();
        if (updated) return updated as User;
      }
      return existing;
    }

    // Players whose wallet was never saved are recognised by the World ID hash the old app kept on their phone.
    if (typeof previousUserId === 'string' && previousUserId) {
      const linkPatch: Record<string, string> = {
        wallet_address: address.toLowerCase(),
        updated_at: new Date().toISOString(),
      };
      if (cleanUsername) linkPatch.username = cleanUsername;
      const { data: linked, error: linkError } = await db
        .from('users')
        .update(linkPatch)
        .eq('world_id_hash', previousUserId)
        .is('wallet_address', null)
        .select('*');
      if (linkError) throw new Error(`Linking the wallet failed: ${linkError.message}`);
      if (linked.length > 0) return linked[0] as User;
    }
  } else if (process.env.NODE_ENV !== 'development') {
    throw new Error('Database is not configured');
  }

  const wallet = address.toLowerCase();
  return getOrCreateUser(`wallet:${wallet}`, cleanUsername, wallet);
}
