import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, notSignedInResponse } from '@/lib/auth';
import { getUserEntry, getOrCreateDailyPuzzle } from '@/lib/db';
import { getTodayDate } from '@/lib/supabase';
import { applyVariantMapping } from '@/lib/variant';

/**
 * GET /api/game/session
 * 
 * Checks if the user has an existing game session for today.
 * If they do, returns the puzzle and game state so they can continue.
 * 
 * This prevents users from having to pay again if they quit mid-game.
 * 
 * Response:
 * - hasSession: boolean - whether user has an active game today
 * - date: today's puzzle date
 * - If hasSession is true, also returns:
 *   - puzzle: 9x9 grid with user's variant
 *   - difficulty: Puzzle difficulty level
 *   - entryId: Game entry ID
 *   - status: 'in_progress' | 'won' | 'lost'
 *   - mistakesCount: Number of mistakes made
 *   - maxMistakes: Maximum mistakes allowed
 *   - gameLocked: Whether game is locked due to mistakes
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser(request);
    if (!user) return notSignedInResponse();

    const today = getTodayDate();

    // Check if user already has an entry for today
    const entry = await getUserEntry(user.id, today);
    
    if (!entry) {
      // No active session - user needs to pay to start a new game
      // But still return user stats for streak display
      return NextResponse.json({
        success: true,
        hasSession: false,
        date: today,
        userStats: {
          currentStreak: user.current_streak || 0,
          longestStreak: user.longest_streak || 0,
          hasStreakInsurance: user.has_streak_insurance || false,
        },
      });
    }

    // User has an existing entry - return their puzzle and state
    const { puzzle, difficulty } = await getOrCreateDailyPuzzle(today);
    
    // Generate user's variant
    const variantPuzzle = applyVariantMapping(puzzle, user.id, today);

    console.log(`[Session] Restored session for user ${user.id.substring(0, 16)}... - status: ${entry.status}`);

    return NextResponse.json({
      success: true,
      hasSession: true,
      puzzle: variantPuzzle,
      date: today,
      difficulty,
      entryId: entry.id,
      status: entry.status,
      mistakesCount: entry.mistakes_count || 0,
      maxMistakes: entry.max_mistakes || 3,
      gameLocked: entry.game_locked || false,
      userStats: {
        currentStreak: user.current_streak || 0,
        longestStreak: user.longest_streak || 0,
        hasStreakInsurance: user.has_streak_insurance || false,
      },
    });

  } catch (error) {
    console.error('[API] Error checking game session:', error);
    return NextResponse.json(
      { error: 'Failed to check game session' },
      { status: 500 }
    );
  }
}

