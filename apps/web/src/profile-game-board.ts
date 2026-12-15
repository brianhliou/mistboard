// The final position of a game in a profile's list (#509, #682). The server
// sends it with the row (apps/server/src/profile-game-boards.ts), finished
// games only, so nothing here fetches or replays. The element fills whatever
// width its container gives it and holds the board's shape from the start; the
// drawing itself (profile-game-board-draw.ts) loads behind it.

import type { FinalBoard } from '@mistboard/board-render';
import { hasOwnKey } from '@mistboard/game';
import './profile-game-board.css';
import { boardAppearanceChangedEvent, xiangqiAppearanceChangedEvent } from './theme.js';

/** What the profile list sends for a game's last position. */
export type ProfileBoardThumb = FinalBoard;

/** Width over height of each drawn board, so a row keeps its height while the
 *  board loads. profile-game-board.test.ts checks them against the drawings. */
const ASPECT: Readonly<Record<FinalBoard['variant'], number>> = {
  xiangqi: 552 / 612,
  'atomic-xiangqi': 552 / 612,
  'crazyhouse-xiangqi': 552 / 612,
  'dark-xiangqi': 552 / 612,
  'duck-xiangqi': 552 / 612,
  jieqi: 552 / 612,
  banqi: 568 / 312,
  'ffq-banqi': 568 / 312,
  'three-kingdoms-banqi': 586 / 330,
  jungle: 336 / 432,
  'jungle-flip': 1,
  'dark-chess': 1,
  gomoku: 1,
  go: 1,
  'chinese-checkers': 312 / 381.6,
  'xiangqi-mahjong': 300 / 333,
};

/** The boards on the page, for a redraw when the piece set or theme changes. */
const drawn = new WeakMap<Element, { board: FinalBoard; key: string }>();
let count = 0;
let listening = false;

/** One element filling its container's width: the board, or an empty cell when
 *  the game has none, so the list's columns stay aligned. */
export function buildProfileGameBoard(board: FinalBoard | null | undefined): HTMLElement {
  const cell = document.createElement('span');
  cell.className = 'profile-game-board';
  cell.setAttribute('aria-hidden', 'true');
  // A board from a newer server than this build has no shape here.
  if (!board || !hasOwnKey(ASPECT, board.variant)) {
    cell.classList.add('profile-game-board-empty');
    return cell;
  }
  count += 1;
  cell.dataset.variant = board.variant;
  cell.style.aspectRatio = String(ASPECT[board.variant]);
  drawn.set(cell, { board, key: `profile-${count}` });
  redrawOnAppearanceChange();
  void draw(cell);
  return cell;
}

async function draw(cell: HTMLElement): Promise<void> {
  const entry = drawn.get(cell);
  if (!entry) return;
  let svg: string | null = null;
  try {
    const { drawFinalBoardSvg } = await import('./profile-game-board-draw.js');
    svg = await drawFinalBoardSvg(entry.board, entry.key);
  } catch {
    // A chunk that did not load: leave what is there.
    if (cell.childElementCount > 0) return;
  }
  if (svg) cell.innerHTML = svg;
  else cell.classList.add('profile-game-board-empty');
  // From here the drawing sets the height: the square board layout is a little
  // taller than the one reserved for.
  cell.style.aspectRatio = '';
}

function redrawOnAppearanceChange(): void {
  if (listening) return;
  listening = true;
  const redraw = () => {
    for (const cell of document.querySelectorAll<HTMLElement>('.profile-game-board')) {
      void draw(cell);
    }
  };
  window.addEventListener(boardAppearanceChangedEvent, redraw);
  window.addEventListener(xiangqiAppearanceChangedEvent, redraw);
}
