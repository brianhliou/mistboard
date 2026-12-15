// The "still face-down" panel under a study's board (#1380): the same panel the
// live games and TV show (hidden-pool-panel.ts), counted at the position on the
// board.
//
// It reads the masked view and nothing else. A study chapter carries its whole
// deal, and this panel must never be a way to see it: the pool is the full set
// minus what has been turned up or taken, so it says which pieces are left and
// never where one stands.

import type { HiddenPool, HiddenPoolSide } from '@mistboard/game';
import { renderHiddenPoolPanel } from '../hidden-pool-panel.js';
import './study-hidden-pool.css';

type Ink = 'red' | 'black';
type MaskedTile = { faceDown: boolean } | null | undefined;
/** Keyed by point, or Fanfanqi's plain list of points. */
type MaskedBoard = Readonly<Partial<Record<string, MaskedTile>>> | readonly MaskedTile[];

const faceDownTiles = (board: MaskedBoard): number =>
  Object.values(board).filter((tile) => tile?.faceDown).length;

/**
 * Fill `host` for one position, or empty it when the chapter has nothing to say:
 * its starting position has no face-down tile, or the set minus what is seen does
 * not match the tiles on the board.
 *
 * Red is always first. The rows do not follow the board, because in the flip
 * variants the sides get their colours at the first flip and the rows would
 * change places there.
 */
export function renderStudyHiddenPool<Role extends string>(
  host: HTMLElement,
  view: { board: MaskedBoard },
  rootView: { board: MaskedBoard },
  pool: HiddenPool<Ink, Role>,
  inkLabel: (ink: Ink) => string,
  renderPiece: (entry: { color: Ink; role: Role }) => string,
): void {
  host.replaceChildren();
  if (faceDownTiles(rootView.board) === 0) return;
  if (faceDownTiles(view.board) !== pool.red.total + pool.black.total) return;
  renderHiddenPoolPanel(
    host,
    (['red', 'black'] as const).map(
      (color): { color: Ink; label: string; side: HiddenPoolSide<Role> } => ({
        color,
        label: inkLabel(color),
        side: pool[color],
      }),
    ),
    renderPiece,
  );
}
