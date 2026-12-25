import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { NONCE_COOKIE, NONCE_TTL_SECONDS, cookieOptions, createToken } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const nonce = randomBytes(16).toString('hex');
    const response = NextResponse.json({ nonce });
    response.cookies.set(
      NONCE_COOKIE,
      createToken('nonce', nonce, NONCE_TTL_SECONDS),
      cookieOptions(NONCE_TTL_SECONDS)
    );
    return response;
  } catch (error) {
    console.error('[Auth] Failed to issue nonce:', error);
    return NextResponse.json({ error: 'Failed to start sign-in' }, { status: 500 });
  }
}
