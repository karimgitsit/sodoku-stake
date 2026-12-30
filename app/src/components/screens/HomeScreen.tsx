'use client';

import { useGameStore } from '@/store/gameStore';
import { useWallet } from '@/components/MiniKitProvider';
import { ScreenHeader } from '@/components/ScreenHeader';
import { StreakTiles } from '@/components/StreakTiles';
import { FlameIcon } from '@/components/Icons';
import { useEffect, useState, useRef } from 'react';
import { payEntryFee, isMiniKitAvailable, requestJson, type SignedInUser } from '@/lib/worldcoin';

interface YesterdayStats {
  failureRate: number;
  prizePerWinner: number;
}

interface SessionResponse {
  success: boolean;
  hasSession: boolean;
  puzzle?: number[][];
  date?: string;
  difficulty?: string;
  entryId?: string;
  status?: 'in_progress' | 'won' | 'lost';
  mistakesCount?: number;
  maxMistakes?: number;
  gameLocked?: boolean;
  error?: string;
  userStats?: {
    currentStreak: number;
    longestStreak: number;
    hasStreakInsurance: boolean;
  };
}

const getTodayDate = () => {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
};

async function fetchSession(): Promise<SessionResponse> {
  const { ok, data } = await requestJson<SessionResponse>('/api/game/session');
  if (!ok || !data.success) {
    throw new Error(data.error || 'Could not check for a saved game. Please try again.');
  }
  return data;
}

function applySession(data: SessionResponse, user: SignedInUser): boolean {
  const { setUserInfo, restoreGameSession, setGameStatus } = useGameStore.getState();

  if (data.userStats) {
    setUserInfo({
      username: user.username || 'Player',
      walletAddress: user.walletAddress || '',
      streak: data.userStats.currentStreak,
      insurance: data.userStats.hasStreakInsurance,
    });
  }

  if (!data.hasSession || !data.puzzle || !data.date || !data.entryId) return false;

  restoreGameSession({
    puzzle: data.puzzle,
    date: data.date,
    userId: user.id,
    entryId: data.entryId,
    status: data.status || 'in_progress',
    mistakesCount: data.mistakesCount || 0,
    maxMistakes: data.maxMistakes || 3,
    gameLocked: data.gameLocked || false,
  });

  if (data.status === 'won') {
    setGameStatus('won');
  } else if (data.status === 'lost' || data.gameLocked) {
    setGameStatus('locked');
  } else {
    setGameStatus('playing');
  }
  return true;
}

export function HomeScreen() {
  const { 
    setScreen, 
    setGameStatus, 
    setPuzzleFromServer,
    setUserInfo,
    setTodayStats,
    currentStreak, 
    hasStreakInsurance,
    todayPlayers,
    prizePool,
    gameStatus: storedGameStatus,
    puzzle: storedPuzzle,
    puzzleDate,
  } = useGameStore();
  
  // Get the actual username from MiniKit/World App
  const { user, username, signIn, signInError } = useWallet();

  const [timeRemaining, setTimeRemaining] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<'idle' | 'signing_in' | 'paying' | 'loading'>('idle');
  const [yesterdayStats, setYesterdayStats] = useState<YesterdayStats | null>(null);
  const [today, setToday] = useState(getTodayDate);
  const playInProgress = useRef(false);

  // The store keeps yesterday's game after midnight UTC, but it can no longer be played
  const isTodaysGame = puzzleDate === today;
  const puzzle = isTodaysGame ? storedPuzzle : null;
  const gameStatus = isTodaysGame ? storedGameStatus : 'not_started';

  // Look for an existing game in the background; Play stays usable and does its own check
  useEffect(() => {
    if (!user || playInProgress.current) return;

    const current = useGameStore.getState();
    if (
      current.puzzleDate === today &&
      (current.gameStatus === 'playing' || current.gameStatus === 'locked')
    ) {
      return;
    }

    let cancelled = false;
    fetchSession()
      .then((session) => {
        if (!cancelled && !playInProgress.current) applySession(session, user);
      })
      .catch((err) => console.error('[HomeScreen] Error checking session:', err));
    return () => {
      cancelled = true;
    };
  }, [user, today]);
  
  // Fetch today's stats from the API
  useEffect(() => {
    const fetchStats = async () => {
      try {
        const response = await fetch('/api/puzzle/stats');
        const data = await response.json();
        
        if (data.success && data.stats) {
          setTodayStats({
            players: data.stats.players,
            successRate: data.stats.failureRate, // API returns failure rate
            pool: data.stats.pool,
          });
        }
        
        // Also set yesterday's stats if available
        if (data.yesterdayStats) {
          setYesterdayStats({
            failureRate: data.yesterdayStats.failureRate,
            prizePerWinner: data.yesterdayStats.prizePerWinner,
          });
        }
      } catch (err) {
        console.error('[HomeScreen] Failed to fetch stats:', err);
      }
    };

    fetchStats();
    // Refresh stats every 30 seconds
    const interval = setInterval(fetchStats, 30000);
    return () => clearInterval(interval);
  }, [setTodayStats]);

  // Calculate time until midnight UTC
  useEffect(() => {
    const updateTimer = () => {
      setToday(getTodayDate());
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const diff = midnight.getTime() - now.getTime();
      
      const hours = Math.floor(diff / (1000 * 60 * 60));
      const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
      const seconds = Math.floor((diff % (1000 * 60)) / 1000);
      
      setTimeRemaining(`${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, []);

  const handlePlayClick = async () => {
    // If already playing (or locked but has puzzle), just navigate to puzzle screen
    if ((gameStatus === 'playing' || gameStatus === 'locked') && puzzle) {
      setScreen('puzzle');
      return;
    }

    setError(null);
    setGameStatus('paying');
    playInProgress.current = true;
    
    try {
      setStep('signing_in');
      const signedInUser = await signIn();

      // Never charge someone who already has a game today
      const session = await fetchSession();
      if (applySession(session, signedInUser)) {
        if (session.status !== 'won') setScreen('puzzle');
        return;
      }
      
      // Process payment (secure backend-first flow)
      // This does: initiate → pay → confirm, and returns puzzle on success
      setStep('paying');
      console.log('[Entry] Processing $1.00 entry fee (secure flow)...');
      
      const payResult = await payEntryFee(signedInUser.id, session.date || getTodayDate(), username || undefined);
      
      if (!payResult.success) {
        throw new Error(payResult.error || 'Payment failed');
      }
      
      console.log('[Entry] Payment confirmed! Transaction:', payResult.transactionId);
      
      // The payment confirmation already returns the puzzle
      if (!payResult.puzzle || !payResult.date) {
        throw new Error('Payment confirmed but puzzle data missing');
      }
      
      setStep('loading');
      
      console.log(`📅 Date: ${payResult.date}`);
      console.log(`📊 Difficulty: ${payResult.difficulty}`);
      console.log(`🎫 Entry ID: ${payResult.entryId}`);
      
      // Update user info with streak from payment confirmation
      if (payResult.userStats) {
        setUserInfo({
          username: username || 'Player',
          walletAddress: signedInUser.walletAddress || '',
          streak: payResult.userStats.currentStreak,
          insurance: payResult.userStats.hasStreakInsurance,
        });
      }
      
      // Set puzzle in store (puzzle comes from payment confirmation)
      setPuzzleFromServer(payResult.puzzle, payResult.date, signedInUser.id, payResult.entryId);
      setScreen('puzzle');
      
    } catch (err) {
      console.error('[Entry] Error:', err);
      setError(err instanceof Error ? err.message : 'Failed to start game');
      setGameStatus('not_started');
    } finally {
      playInProgress.current = false;
      setStep('idle');
    }
  };

  const isOver = gameStatus === 'won' || gameStatus === 'lost';
  const isStarted = (gameStatus === 'playing' || gameStatus === 'locked') && puzzle !== null;

  const getButtonText = () => {
    if (gameStatus === 'won') return 'Solved. Back tomorrow';
    if (gameStatus === 'lost') return 'Missed today. Back tomorrow';
    if (isStarted) return gameStatus === 'locked' ? 'Out of lives. Get one more' : 'Continue puzzle';
    
    switch (step) {
      case 'signing_in':
        return 'Signing in...';
      case 'paying':
        return 'Confirming payment...';
      case 'loading':
        return 'Loading puzzle...';
      default:
        return 'Play for $1.00';
    }
  };

  const getCaption = () => {
    if (isStarted) return 'Your entry is already paid';
    if (yesterdayStats && yesterdayStats.prizePerWinner > 0) {
      return `Yesterday's winners took home $${yesterdayStats.prizePerWinner.toFixed(2)} each`;
    }
    return 'Winners always break even or profit';
  };

  const pool = `$${prizePool.toFixed(2)}`;
  const poolSize = pool.length <= 6 ? '!text-[56px]' : pool.length <= 7 ? '!text-[46px]' : '!text-[36px]';

  // Show MiniKit availability warning (helpful for dev)
  const miniKitAvailable = isMiniKitAvailable();

  return (
    <div className="screen">
      <ScreenHeader title="Sodoku Stake" />

      {/* Dev Mode Warning */}
      {!miniKitAvailable && process.env.NODE_ENV === 'development' && (
        <p className="text-center text-xs text-ink-soft">Dev mode: outside World App, payments are mocked</p>
      )}

      <div className="tile-board">
        <div className="tile col-span-2 row-span-2 !text-sm">
          <span className="text-[15px] font-semibold">Prize pool</span>
          <strong className={`money !leading-tight !tracking-tighter ${poolSize}`}>{pool}</strong>
          split at midnight UTC
        </div>
        <div className="tile">
          <strong>{todayPlayers}</strong>
          players in
        </div>
        <div className="tile">
          <strong>{yesterdayStats ? `${yesterdayStats.failureRate}%` : '--'}</strong>
          missed yesterday
        </div>
        <div className="tile">
          <strong className="flex items-center gap-0.5">
            <FlameIcon />
            {currentStreak}
          </strong>
          day streak
        </div>
        <div className="tile col-span-2">
          <strong className="!text-[34px]">{timeRemaining || '--:--:--'}</strong>
          until it closes
        </div>
      </div>

      <StreakTiles streak={currentStreak} isInsured={hasStreakInsurance} />

      <div>
        <button
          onClick={handlePlayClick}
          disabled={isOver || step !== 'idle'}
          className={`key h-[72px] w-full !rounded-[20px] text-[22px] ${isOver ? 'bg-tan text-ink' : 'bg-primary text-white'}`}
        >
          {getButtonText()}
        </button>
        {step === 'idle' && (error || signInError) ? (
          <p role="alert" className="mt-4 text-center text-sm font-medium text-accent">{error || signInError}</p>
        ) : (
          <p className="mt-4 text-center text-sm text-ink-soft">{getCaption()}</p>
        )}
      </div>
    </div>
  );
}
