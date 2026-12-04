// Fanfanqi (FFQ banqi) adapter for the free analysis board (#1300). Banqi's
// dealt-root model: the tree is rooted at a parsed dealt position (config.root,
// from the URL's dealt FEN or a deal minted on the page), so every covered tile
// already holds the identity the deal put there and branching is deterministic.
// A flip, or a cannon taking a covered tile, turns up the same piece in any line.
//
// The deal is the reader's own sandbox, never a game's: recorded games and
// studies keep the masked adapters in ffq-banqi-tree-adapter.ts.
//
// The board is projected MASKED for the seat to move, so a covered tile shows
// its back until a move in THIS line turns it over. Moves use the board's square
// names (ffqBanqiSquare); a flip is the self-move { from: X, to: X }, so from+to
// is a stable, reversible key ("b3b3").

import {
  applyFFQBanqiMove,
  type BanqiMove,
  type BanqiSquare,
  banqiMoveLabel,
  type FFQBanqiPlayerView,
  type FFQBanqiState,
  ffqBanqiSeatToMove,
  getFFQBanqiPlayerView,
  isFFQBanqiLegalMove,
} from '@mistboard/game';
import { ffqBanqiIndex } from '../ffq-banqi-board.js';
import type { ProjectedView, VariantTreeAdapter } from './game-tree.js';

const kernelMove = (move: BanqiMove) => ({
  from: ffqBanqiIndex(move.from),
  to: ffqBanqiIndex(move.to),
});

/** A tree adapter over a parsed dealt position. There is no recorded game to
 *  replay from, so initialTruth throws: a mount without config.root is a wiring
 *  bug, never a silently fresh deal. */
export function makeFFQBanqiAnalysisTreeAdapter(): VariantTreeAdapter<
  BanqiMove,
  FFQBanqiState,
  FFQBanqiPlayerView
> {
  return {
    mode: 'perfect-info',
    initialTruth: () => {
      throw new Error('ffq banqi analysis adapter: no deal; mount with config.root');
    },
    isLegal: (truth, move) =>
      truth.status.type === 'playing' && isFFQBanqiLegalMove(truth, kernelMove(move)),
    applyMove: (truth, move) => applyFFQBanqiMove(truth, kernelMove(move)),
    project: (truth): ProjectedView<FFQBanqiPlayerView>[] => [
      {
        key: 'truth',
        label: 'Board',
        tier: 'primary',
        view: getFFQBanqiPlayerView(truth, ffqBanqiSeatToMove(truth)),
      },
    ],
    // A flip names what it turned up: the parent's covered tile already holds
    // its dealt identity. The label appears only once the flip is played.
    moveLabel: (move, parentTruth) =>
      banqiMoveLabel(
        move,
        move.from === move.to ? parentTruth.board[ffqBanqiIndex(move.from)] : null,
      ),
    moveKey: (move) => `${move.from}${move.to}`,
    toEngineUci: (move) => `${move.from}${move.to}`,
    fromUci: (uci) => {
      if (!/^[a-h][1-4][a-h][1-4]$/.test(uci)) return null;
      return { from: uci.slice(0, 2) as BanqiSquare, to: uci.slice(2, 4) as BanqiSquare };
    },
  };
}
