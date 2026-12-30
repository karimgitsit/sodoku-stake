import { NextRequest, NextResponse } from 'next/server';
import {
  NONCE_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  cookieOptions,
  createToken,
  getUserForWallet,
  readToken,
  toPublicUser,
  verifyWalletSignature,
} from '@/lib/auth';

const DEV_WALLET = '0xdead00000000000000000000000000000000dead';

/**
 * POST /api/auth/verify
 *
 * Body: { address, message, signature } from MiniKit.walletAuth, plus the previousUserId saved on the device, if any.
 * `next dev` also accepts { dev: true }, so the app can be played outside World App.
 */
export async function POST(request: NextRequest) {
  try {
    const { address, message, signature, previousUserId, username, dev } = await request.json();
    let wallet: string;

    if (process.env.NODE_ENV === 'development' && dev === true) {
      wallet = DEV_WALLET;
    } else {
      const nonce = readToken('nonce', request.cookies.get(NONCE_COOKIE)?.value);
      if (!nonce) {
        return NextResponse.json(
          { error: 'Sign-in expired. Please try again.', code: 'invalid_nonce' },
          { status: 401 }
        );
      }

      const verified = await verifyWalletSignature(
        { address: String(address), message: String(message), signature: String(signature) },
        nonce,
        request.headers.get('host'),
        request.headers.get('x-forwarded-host')
      );
      if (!verified) {
        return NextResponse.json(
          { error: 'We could not verify your wallet. Please try again.', code: 'invalid_signature' },
          { status: 401 }
        );
      }
      wallet = address;
    }

    const user = await getUserForWallet(wallet, previousUserId, username);
    const response = NextResponse.json({ user: toPublicUser(user) });
    response.cookies.set(
      SESSION_COOKIE,
      createToken('session', user.id, SESSION_TTL_SECONDS),
      cookieOptions(SESSION_TTL_SECONDS)
    );
    response.cookies.set(NONCE_COOKIE, '', cookieOptions(0));
    return response;
  } catch (error) {
    console.error('[Auth] Sign-in failed:', error);
    return NextResponse.json({ error: 'Sign-in failed. Please try again.' }, { status: 500 });
  }
}
