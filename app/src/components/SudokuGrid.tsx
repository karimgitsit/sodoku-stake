'use client';

import type { CSSProperties } from 'react';
import { useGameStore } from '@/store/gameStore';

const NOTE_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

export function SudokuGrid() {
  const { puzzle, selectedCell, selectCell, errorCells, gameLocked, gameStatus } = useGameStore();

  if (!puzzle) return null;

  const isWon = gameStatus === 'won';
  const selectedValue = selectedCell ? puzzle[selectedCell.row][selectedCell.col].value : null;

  return (
    <div className={`sudoku-grid ${isWon ? 'won' : ''}`}>
      {puzzle.map((row, rowIndex) =>
        row.map((cell, colIndex) => {
          const isSelected = selectedCell?.row === rowIndex && selectedCell?.col === colIndex;
          const isPeer = selectedCell !== null && (
            selectedCell.row === rowIndex ||
            selectedCell.col === colIndex ||
            (Math.floor(selectedCell.row / 3) === Math.floor(rowIndex / 3) &&
              Math.floor(selectedCell.col / 3) === Math.floor(colIndex / 3))
          );
          const isMatch = selectedValue !== null && cell.value === selectedValue;
          const hasError = cell.hasError || errorCells.has(`${rowIndex},${colIndex}`);

          const highlight = hasError ? 'error' : isSelected ? 'selected' : isMatch ? 'match' : isPeer ? 'peer' : '';

          return (
            <button
              key={`${rowIndex}-${colIndex}`}
              className={`sudoku-cell ${cell.isGiven ? 'given' : ''} ${highlight}`}
              style={{ '--wave': rowIndex + colIndex } as CSSProperties}
              aria-label={`Row ${rowIndex + 1}, column ${colIndex + 1}, ${cell.value ?? 'empty'}`}
              aria-pressed={isSelected}
              disabled={gameLocked || isWon}
              onClick={() => selectCell(rowIndex, colIndex)}
            >
              {cell.value ? (
                <span className="sudoku-digit">{cell.value}</span>
              ) : cell.notes.size > 0 ? (
                <span className="sudoku-notes">
                  {NOTE_NUMBERS.map((n) => (
                    <span key={n}>{cell.notes.has(n) ? n : ''}</span>
                  ))}
                </span>
              ) : null}
            </button>
          );
        })
      )}
    </div>
  );
}
