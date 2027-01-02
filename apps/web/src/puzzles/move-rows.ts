/**
 * The rows of the trainer's move list: numbered two-column rows, the ✓ / ✗ on a
 * move, and the indented row of wrong tries under the move they were tried at.
 * Kept free of the puzzle session and the variant registry so the practice
 * player (review/xiangqi-practice-player.ts) draws the same list.
 */

import { oppositePuzzleColor, type PuzzleColor, type PuzzleMove } from './adapter.js';

export type PuzzleMoveCell = {
  label: string;
  active: boolean;
  mark?: 'right' | 'wrong';
  revealed?: boolean;
  // A move of the source game before the puzzle: greyed, read-only.
  history?: boolean;
  // The viewPly the board shows after this move (absent on a wrong try).
  viewPly?: number;
  tryMove?: { ply: number; move: PuzzleMove };
};
export type PuzzleMoveRowCells = { black?: PuzzleMoveCell; red?: PuzzleMoveCell };
export type JumpTo = ((viewPly: number) => void) | undefined;

export function puzzleVariationBlock(
  number: number,
  attempts: readonly PuzzleMoveRowCells[],
  onTry?: (ply: number, move: PuzzleMove) => void,
): HTMLElement {
  const block = document.createElement('li');
  block.className = 'puzzle-move-variations';
  for (const cells of attempts) {
    const color = cells.red ? 'red' : 'black';
    const move = cells[color]!;
    const item = document.createElement('div');
    item.className = 'puzzle-move-variation';
    const numberCell = puzzleMoveCell(
      'puzzle-move-variation-number',
      `${number}${color === 'black' ? '…' : '.'}`,
    );
    const cell = puzzleMoveCell(`puzzle-move-${color}`, move.label);
    dressMoveCell(cell, move, undefined);
    if (onTry && move.tryMove) {
      const attempt = move.tryMove;
      cell.classList.add('puzzle-move-cell--jump');
      cell.setAttribute('role', 'button');
      cell.tabIndex = 0;
      cell.addEventListener('click', () => onTry(attempt.ply, attempt.move));
      cell.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onTry(attempt.ply, attempt.move);
        }
      });
    }
    item.append(numberCell, cell);
    block.append(item);
  }
  return block;
}

export function puzzleMoveRow(
  number: number,
  rowMoves: PuzzleMoveRowCells,
  firstColor: PuzzleColor,
  onJump: JumpTo,
): HTMLElement {
  const row = document.createElement('li');
  row.className = 'puzzle-move-item';
  const numberCell = puzzleMoveCell('puzzle-move-number', String(number));
  // When the list leads with black (black-first solve, or a red-solve whose
  // setup move was black's), row 1 has no red move; show the "…" lead marker
  // (matching puzzleMoveContextRow) so the opening move reads as the reply.
  const blackLeads = firstColor === 'black';
  const redCell = puzzleMoveCell(
    'puzzle-move-red',
    rowMoves.red ? rowMoves.red.label : number === 1 && blackLeads ? '...' : '',
  );
  const blackCell = puzzleMoveCell('puzzle-move-black', rowMoves.black ? rowMoves.black.label : '');
  dressMoveCell(redCell, rowMoves.red, onJump);
  dressMoveCell(blackCell, rowMoves.black, onJump);
  row.append(numberCell, redCell, blackCell);
  return row;
}

function dressMoveCell(cell: HTMLElement, move: PuzzleMoveCell | undefined, onJump: JumpTo): void {
  if (!move) return;
  if (move.active) cell.classList.add('puzzle-move-cell--active');
  if (move.history) cell.classList.add('puzzle-move-cell--history');
  if (move.revealed) cell.classList.add('puzzle-move-cell--revealed');
  const target = move.viewPly;
  if (onJump && target !== undefined) {
    cell.classList.add('puzzle-move-cell--jump');
    cell.dataset.viewPly = String(target);
    cell.addEventListener('click', () => onJump(target));
  }
  const mark = move.mark;
  if (!mark) return;
  cell.classList.add(`puzzle-move-cell--${mark}`);
  const glyph = document.createElement('span');
  glyph.className = 'puzzle-move-mark';
  glyph.textContent = mark === 'right' ? ' ✓' : ' ✗';
  cell.append(glyph);
}

export function puzzleMoveCell(className: string, text: string): HTMLSpanElement {
  const cell = document.createElement('span');
  cell.className = className;
  cell.textContent = text;
  return cell;
}

export function moveColorAt(firstColor: PuzzleColor, plyIndex: number): PuzzleColor {
  return plyIndex % 2 === 0 ? firstColor : oppositePuzzleColor(firstColor);
}

// Full-move number for a solution ply. Red always occupies the left column, so
// when BLACK moves first its opening move sits alone in row 1 (red cell blank),
// pushing red down one — otherwise black's move and red's reply would share a
// row and, printed red-cell-first, read in reversed order (e.g. "1. d2-d6 h7-h3"
// when black actually played h7-h3 first). Red-first is the ordinary chess case.
export function puzzleMoveRowNumber(firstColor: PuzzleColor, plyIndex: number): number {
  const leadOffset = firstColor === 'black' ? 1 : 0;
  return Math.floor((plyIndex + leadOffset) / 2) + 1;
}
