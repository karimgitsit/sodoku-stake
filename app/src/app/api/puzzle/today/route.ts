import { NextRequest, NextResponse } from 'next/server';
import { getOrCreateDailyPuzzle, getUserEntry } from '@/lib/db';
import { getSessionUser, notSignedInResponse } from '@/lib/auth';
import { getTodayDate } from '@/lib/supabase';
import { applyVariantMapping } from '@/lib/variant';

/**
 * GET /api/puzzle/today
 *
 * Returns the signed-in user's personalized puzzle variant for today if - and only if -
 * they already have a paid entry for today. Entry creation only happens via
 * /api/payment/confirm. Auto-creating an entry here would bypass payment and
 * also collide with the "already has entry" guard in /api/payment/initiate,
 * blocking legitimate payments.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser(request);
    if (!user) return notSignedInResponse();

    const today = getTodayDate();
    const entry = await getUserEntry(user.id, today);

    if (!entry) {
      return NextResponse.json(
        { error: 'No paid entry for today. Pay the entry fee to start playing.', hasEntry: false },
        { status: 404 }
      );
    }

    const { puzzle, difficulty } = await getOrCreateDailyPuzzle(today);
    const variantPuzzle = applyVariantMapping(puzzle, user.id, today);

    return NextResponse.json({
      success: true,
      puzzle: variantPuzzle,
      date: today,
      difficulty,
      entryId: entry.id,
    });
  } catch (error) {
    console.error('[API] Error fetching puzzle:', error);
    return NextResponse.json({ error: 'Failed to fetch puzzle' }, { status: 500 });
  }
}
