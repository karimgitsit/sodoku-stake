'use client';

import { useGameStore } from '@/store/gameStore';
import { useRef, useState } from 'react';
import { payRevealFee } from '@/lib/worldcoin';
import { useWallet } from '@/components/MiniKitProvider';
import { PaymentSheet } from './PaymentSheet';
import { ClearIcon, NotesIcon, RevealIcon, UndoIcon } from './Icons';

const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

interface NumberPadProps {
  onSubmit: () => void;
  isSubmitting: boolean;
}

function isBoardComplete(): boolean {
  const { puzzle, errorCells } = useGameStore.getState();
  return puzzle !== null && errorCells.size === 0 && puzzle.every(row => row.every(cell => cell.value !== null));
}

export function NumberPad({ onSubmit, isSubmitting }: NumberPadProps) {
  const { 
    selectCell,
    setNumber, 
    setNumberWithValidation,
    clearCell, 
    toggleNotesMode, 
    undo, 
    notesMode, 
    selectedCell, 
    puzzle, 
    puzzleUserId,
    puzzleDate,
    gameLocked,
    gameStatus,
  } = useGameStore();
  
  const { signIn } = useWallet();
  const [showHintConfirm, setShowHintConfirm] = useState(false);
  const [isProcessingReveal, setIsProcessingReveal] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const pendingChecks = useRef(0);
  const [isValidating, setIsValidating] = useState(false);

  const isBoardFrozen = gameLocked || isSubmitting || gameStatus === 'won';
  const isDisabled = !selectedCell || isBoardFrozen;
  
  // Check if selected cell already has a value (reveal would be useless)
  const selectedCellHasValue = selectedCell && puzzle 
    ? puzzle[selectedCell.row][selectedCell.col].value !== null
    : false;
  const isSelectedCellWrong = selectedCell && puzzle
    ? puzzle[selectedCell.row][selectedCell.col].hasError
    : false;
  const isRevealDisabled = isDisabled || selectedCellHasValue;
  const isComplete = isBoardComplete();

  const countOnBoard = (num: number) =>
    puzzle?.flat().filter(cell => cell.value === num && !cell.hasError).length ?? 0;

  const handleNumber = async (num: number) => {
    // A number on the board is already checked, so typing over it could only cost a life
    if (isDisabled || (selectedCellHasValue && !isSelectedCellWrong)) return;

    if (notesMode) {
      setNumber(num);
      return;
    }

    pendingChecks.current += 1;
    setIsValidating(true);
    const { correct } = await setNumberWithValidation(num);
    pendingChecks.current -= 1;
    if (pendingChecks.current > 0) return;

    setIsValidating(false);
    if (correct && isBoardComplete()) onSubmit();
  };

  const handleHint = () => {
    if (!selectedCell || !puzzle) return;
    
    // Show confirmation dialog for paid hint
    setRevealError(null);
    setShowHintConfirm(true);
  };

  const confirmHint = async () => {
    if (!selectedCell || !puzzle || !puzzleUserId || !puzzleDate) {
      setRevealError('Missing puzzle data. Please try again.');
      return;
    }
    
    const { row, col } = selectedCell;
    setIsProcessingReveal(true);
    setRevealError(null);
    
    try {
      // Re-authenticate silently (or prompt if session expired mid-game) before initiating payment
      const signedInUser = await signIn();

      // New secure payment flow: initiate → pay → confirm
      // The payRevealFee function now handles everything and returns the value directly
      console.log('[Reveal] Processing $0.20 payment (secure flow)...');
      
      const payResult = await payRevealFee(signedInUser.id, puzzleDate, { row, col });
      
      if (!payResult.success) {
        throw new Error(payResult.error || 'Payment failed');
      }
      
      console.log('[Reveal] Payment confirmed! Transaction:', payResult.transactionId);
      
      // The value is returned directly from the payment confirmation
      if (payResult.value === undefined) {
        throw new Error('Payment confirmed but reveal value missing');
      }
      
      // The selection may have moved during the payment
      selectCell(row, col);
      // Set the revealed number in the puzzle (forceValue=true to bypass notes mode)
      setNumber(payResult.value, true);
      setShowHintConfirm(false);
      console.log('[Reveal] Cell revealed:', payResult.value);
      if (isBoardComplete()) onSubmit();
      
    } catch (err) {
      console.error('[Reveal] Error:', err);
      setRevealError(err instanceof Error ? err.message : 'Failed to reveal cell');
    } finally {
      setIsProcessingReveal(false);
    }
  };

  return (
    <div className="grid grid-cols-4 gap-x-[9px] gap-y-[13px]">
      {showHintConfirm && (
        <PaymentSheet
          title="Reveal this square?"
          description="We fill in the right number for the square you picked."
          cost="$0.20"
          confirmLabel="Reveal it"
          cancelLabel="Keep trying"
          isProcessing={isProcessingReveal}
          error={revealError}
          onConfirm={confirmHint}
          onCancel={() => setShowHintConfirm(false)}
        />
      )}

      <div className="col-span-3 grid grid-cols-3 gap-x-[9px] gap-y-[13px]">
        {NUMBERS.map((num) => {
          const isUsedUp = countOnBoard(num) >= 9;
          return (
            <button
              key={num}
              onClick={() => handleNumber(num)}
              disabled={isDisabled || isUsedUp}
              aria-label={isUsedUp ? `${num}, all placed` : `Place ${num}`}
              className={`key pad-key bg-tile text-[28px] text-ink ${isUsedUp ? 'used-up' : ''}`}
            >
              {num}
            </button>
          );
        })}
      </div>

      <div className="grid gap-y-[13px]">
        <button
          onClick={undo}
          disabled={isBoardFrozen}
          className="key pad-key flex flex-col items-center justify-center bg-tan text-xs text-ink"
        >
          <UndoIcon />
          Undo
        </button>
        <button
          onClick={clearCell}
          disabled={isDisabled}
          className="key pad-key flex flex-col items-center justify-center bg-tan text-xs text-ink"
        >
          <ClearIcon />
          Clear
        </button>
        <button
          onClick={toggleNotesMode}
          aria-pressed={notesMode}
          className={`key pad-key flex flex-col items-center justify-center text-xs ${
            notesMode ? 'bg-primary text-white' : 'bg-tan text-ink'
          }`}
        >
          <NotesIcon />
          Notes
        </button>
      </div>

      {isComplete ? (
        <button
          onClick={onSubmit}
          disabled={isSubmitting || isValidating || gameStatus === 'won'}
          className="key col-span-4 h-[52px] bg-primary text-base text-white disabled:!opacity-100"
        >
          {gameStatus === 'won' ? 'Solved!' : isSubmitting || isValidating ? 'Checking...' : 'Submit solution'}
        </button>
      ) : (
        <button
          onClick={handleHint}
          disabled={isRevealDisabled}
          className="key col-span-4 flex h-[52px] items-center justify-center gap-2 bg-amber text-base text-ink"
        >
          <RevealIcon size={20} />
          Reveal this square, $0.20
        </button>
      )}
    </div>
  );
}
