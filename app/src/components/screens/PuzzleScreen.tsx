'use client';

import { useGameStore } from '@/store/gameStore';
import { SudokuGrid } from '@/components/SudokuGrid';
import { NumberPad } from '@/components/NumberPad';
import { PaymentSheet } from '@/components/PaymentSheet';
import { BackIcon, HeartIcon } from '@/components/Icons';
import { useEffect, useRef, useState } from 'react';
import { payExtraLife } from '@/lib/worldcoin';
import { useWallet } from '@/components/MiniKitProvider';

const LIVES_SHOWN = 3;
const SOLVED_BOARD_SHOWN_MS = 2000;

export function PuzzleScreen() {
  const { 
    puzzle,
    startTime, 
    gameStatus, 
    setScreen,
    submitSolution,
    mistakesCount,
    maxMistakes,
    gameLocked,
    lastMistakeMessage,
    setLastMistakeMessage,
    puzzleUserId,
    puzzleDate,
    gameEntryId,
    setMistakesState,
    unlockGame,
  } = useGameStore();
  
  const { signIn } = useWallet();
  const [elapsedTime, setElapsedTime] = useState('00:00');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isPurchasingLife, setIsPurchasingLife] = useState(false);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);
  const solvedHere = useRef(false);

  // Timer
  useEffect(() => {
    if (gameStatus !== 'playing' || !startTime) return;

    const updateTimer = () => {
      const elapsed = Date.now() - startTime;
      const minutes = Math.floor(elapsed / 60000);
      const seconds = Math.floor((elapsed % 60000) / 1000);
      setElapsedTime(`${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [gameStatus, startTime]);

  // Let the solved board show before moving on; a puzzle solved earlier goes straight to its result
  useEffect(() => {
    if (gameStatus !== 'won') return;
    const timer = setTimeout(() => setScreen('results'), solvedHere.current ? SOLVED_BOARD_SHOWN_MS : 0);
    return () => clearTimeout(timer);
  }, [gameStatus, setScreen]);

  // Submit solution to server for validation
  const handleSubmit = async () => {
    if (isSubmitting || useGameStore.getState().gameLocked) return;

    setIsSubmitting(true);
    setSubmitError(null);
    solvedHere.current = true;

    try {
      const result = await submitSolution();
      if (!result.correct) {
        setSubmitError(result.message || 'Some cells are incorrect. Keep trying!');
      }
    } catch (error) {
      console.error('Submit error:', error);
      setSubmitError('Failed to submit. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Purchase extra life
  const handlePurchaseExtraLife = async () => {
    if (!puzzleUserId || !puzzleDate || !gameEntryId) {
      setPurchaseError('Missing game data. Please try again.');
      return;
    }

    setIsPurchasingLife(true);
    setPurchaseError(null);

    try {
      // Re-authenticate silently (or prompt if session expired mid-game) before initiating payment
      const signedInUser = await signIn();

      console.log('[ExtraLife] Processing $0.25 payment...');
      
      const result = await payExtraLife(signedInUser.id, puzzleDate, gameEntryId);
      
      if (!result.success) {
        throw new Error(result.error || 'Payment failed');
      }

      console.log('[ExtraLife] Payment confirmed! Transaction:', result.transactionId);
      
      // Update local state
      setMistakesState({
        mistakesCount: result.mistakesCount ?? mistakesCount,
        maxMistakes: result.maxMistakes ?? maxMistakes + 1,
        gameLocked: result.gameLocked ?? false,
      });
      
      if (!result.gameLocked) {
        unlockGame();
      }
      
      setLastMistakeMessage(null);
      setSubmitError(null);
    } catch (error) {
      console.error('[ExtraLife] Error:', error);
      setPurchaseError(error instanceof Error ? error.message : 'Failed to purchase extra life');
    } finally {
      setIsPurchasingLife(false);
    }
  };

  // Clear mistake message after some time
  useEffect(() => {
    if (lastMistakeMessage && !gameLocked && gameStatus !== 'not_started') {
      const timer = setTimeout(() => {
        setLastMistakeMessage(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [lastMistakeMessage, gameLocked, gameStatus, setLastMistakeMessage]);

  useEffect(() => {
    if (!submitError) return;
    const timer = setTimeout(() => setSubmitError(null), 5000);
    return () => clearTimeout(timer);
  }, [submitError]);

  if (!puzzle || gameStatus === 'not_started' || gameStatus === 'paying') {
    return (
      <div className="screen">
        <div className="m-auto text-center">
          <p className="mb-5 text-ink-soft">
            {gameStatus === 'paying'
              ? 'Getting your puzzle ready...'
              : lastMistakeMessage || 'No active puzzle. Go to Home to start playing!'}
          </p>
          <button onClick={() => setScreen('home')} className="key h-14 bg-primary px-8 text-lg text-white">
            Go to Home
          </button>
        </div>
      </div>
    );
  }

  const livesLeft = Math.max(0, maxMistakes - mistakesCount);
  const message = submitError || (gameLocked ? null : lastMistakeMessage);

  return (
    <div className="screen !gap-3.5 !px-0 !pb-[calc(env(safe-area-inset-bottom)+22px)]">
      {gameLocked && (
        <PaymentSheet
          title="Out of lives"
          description={`${mistakesCount} mistakes locked the board. One more life picks up exactly where you left off.`}
          cost="$0.25"
          confirmLabel="Add a life"
          cancelLabel="Not now"
          isProcessing={isPurchasingLife}
          error={purchaseError}
          onConfirm={handlePurchaseExtraLife}
          onCancel={() => setScreen('home')}
        />
      )}

      <header className="relative grid grid-cols-3 items-center px-4">
        <button
          onClick={() => setScreen('home')}
          aria-label="Leave puzzle"
          className="key flex h-[46px] w-12 items-center justify-center bg-tile text-ink"
        >
          <BackIcon />
        </button>
        <p className="text-center text-[28px] font-bold tracking-tight">{elapsedTime}</p>
        <div role="img" aria-label={`${livesLeft} lives left`} className="flex justify-end gap-px">
          {Array.from({ length: LIVES_SHOWN }, (_, i) => (
            <HeartIcon key={i} filled={i < livesLeft} />
          ))}
        </div>
        {message && (
          <p
            role="alert"
            className="pointer-events-none absolute inset-x-3 top-full z-10 mt-2 animate-[fade_0.2s] rounded-[14px] border-3 border-ink bg-tile px-4 py-2.5 text-center text-sm font-bold text-ink"
          >
            {message}
          </p>
        )}
      </header>

      <SudokuGrid />

      <div className="px-4">
        <NumberPad onSubmit={handleSubmit} isSubmitting={isSubmitting} />
      </div>
    </div>
  );
}
