'use client';

import { useGameStore } from '@/store/gameStore';
import { ScreenHeader } from '@/components/ScreenHeader';
import { StreakTiles } from '@/components/StreakTiles';
import { BellIcon, ShareIcon } from '@/components/Icons';
import {
  getWorldNotificationPermission,
  requestWorldNotificationPermission,
  type WorldNotificationPermissionState,
} from '@/lib/worldcoin';
import { useEffect, useState } from 'react';

function formatSolveTime(seconds: number): string {
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

export function ResultsScreen() {
  const { 
    gameStatus, 
    puzzleDate,
    currentStreak,
    hasStreakInsurance,
    solveTimeSeconds,
    setScreen,
    resetGame,
  } = useGameStore();

  const [timeRemaining, setTimeRemaining] = useState('');
  const [resultsReady, setResultsReady] = useState(false);
  const [worldNotifPerm, setWorldNotifPerm] = useState<WorldNotificationPermissionState>('unknown');
  const [requestingNotifs, setRequestingNotifs] = useState(false);
  const [notifFeedback, setNotifFeedback] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getWorldNotificationPermission().then((state) => {
      if (!cancelled) setWorldNotifPerm(state);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleEnableNotifications = async () => {
    setRequestingNotifs(true);
    setNotifFeedback(null);
    try {
      const result = await requestWorldNotificationPermission();
      if (result.granted) {
        setWorldNotifPerm('granted');
        setNotifFeedback("Notifications are on. We'll ping you when payouts drop.");
      } else if (result.message) {
        setNotifFeedback(result.message);
      }
    } finally {
      setRequestingNotifs(false);
    }
  };

  useEffect(() => {
    const updateTimer = () => {
      const now = new Date();
      const midnight = new Date(puzzleDate ?? now);
      midnight.setUTCHours(24, 0, 0, 0);
      const diff = midnight.getTime() - now.getTime();
      
      if (diff <= 0) {
        setResultsReady(true);
        return;
      }
      
      const hours = Math.floor(diff / (1000 * 60 * 60));
      const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
      const seconds = Math.floor((diff % (1000 * 60)) / 1000);
      
      setTimeRemaining(`${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [puzzleDate]);

  const isWinner = gameStatus === 'won';

  const handleBackToHome = () => {
    const now = new Date();
    const today = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
    if (puzzleDate && puzzleDate !== today) {
      resetGame();
    }
    setScreen('home');
  };

  const handleShare = () => {
    const shareText = isWinner 
      ? `🧩 Sodoku Stake\n\n✅ SOLVED\n\n🔥 ${currentStreak}-day streak\n\nPlay on World App!`
      : `🧩 Sodoku Stake\n\n❌ Failed today's puzzle\n\nCan you beat tomorrow's puzzle?\n\nPlay on World App!`;
    
    if (navigator.share) {
      navigator.share({
        title: 'Sodoku Stake',
        text: shareText,
      });
    } else {
      navigator.clipboard.writeText(shareText);
      alert('Results copied to clipboard!');
    }
  };

  const solveTime = solveTimeSeconds !== null ? formatSolveTime(solveTimeSeconds) : null;
  const title = !resultsReady ? 'Nice work' : isWinner ? 'You won!' : 'Better luck tomorrow';

  return (
    <div className="screen">
      <ScreenHeader title={title} />

      {isWinner && (
        <div className="tile-board" role="img" aria-label={solveTime ? `Solved in ${solveTime}` : 'Solved'}>
          {[...'SOLVED'].map((letter) => (
            <div key={letter} className="tile">
              <strong className="money !text-[76px]">{letter}</strong>
            </div>
          ))}
          <div className="tile col-span-3">
            <strong className="!text-[42px]">{solveTime ?? 'Done'}</strong>
            {solveTime ? 'your time' : 'puzzle complete'}
          </div>
        </div>
      )}

      <div className="text-center text-[15px] leading-snug text-ink-soft">
        {!resultsReady ? (
          <>
            <strong className="block text-[34px] leading-tight tracking-tight text-foreground">{timeRemaining}</strong>
            {worldNotifPerm === 'denied'
              ? 'until the pool is split and sent to your wallet.'
              : "until the pool is split and sent to your wallet. We'll notify you."}
          </>
        ) : isWinner ? (
          'Your share of the prize pool is sent to your wallet automatically. Check your Profile for your updated earnings.'
        ) : hasStreakInsurance ? (
          'The puzzle has closed, but your streak insurance saved you 50% of your entry.'
        ) : (
          "The puzzle has closed. There's a new one waiting."
        )}
      </div>

      {!resultsReady && worldNotifPerm === 'denied' && (
        <div className="space-y-2">
          <button
            onClick={handleEnableNotifications}
            disabled={requestingNotifs}
            className="key flex h-12 w-full items-center justify-center gap-2 bg-tile text-[15px] text-ink"
          >
            <BellIcon />
            {requestingNotifs ? 'Opening World App...' : 'Notify me when prizes drop'}
          </button>
          {notifFeedback && (
            <p className="text-center text-xs font-medium text-ink-soft">{notifFeedback}</p>
          )}
        </div>
      )}

      {notifFeedback && worldNotifPerm === 'granted' && (
        <p className="text-center text-xs font-medium text-ink-soft">{notifFeedback}</p>
      )}

      <StreakTiles streak={currentStreak} isInsured={hasStreakInsurance} />

      <div className="grid grid-cols-2 gap-3 pb-1.5">
        <button onClick={handleBackToHome} className="key h-16 bg-tile text-lg text-ink">
          Home
        </button>
        <button
          onClick={handleShare}
          className="key flex h-16 items-center justify-center gap-2 bg-primary text-lg text-white"
        >
          <ShareIcon />
          Share
        </button>
      </div>
    </div>
  );
}
