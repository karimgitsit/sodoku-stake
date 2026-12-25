import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, notSignedInResponse, toPublicUser } from '@/lib/auth';

export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser(request);
    if (!user) return notSignedInResponse();
    return NextResponse.json({ user: toPublicUser(user) });
  } catch (error) {
    console.error('[Auth] Failed to read session:', error);
    return NextResponse.json({ error: 'Failed to read session' }, { status: 500 });
  }
}
