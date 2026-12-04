import {
  applyChineseCheckersRoomMove,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRoomState,
  type ChineseCheckersRules,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersPlayerView,
  parseChineseCheckersMove,
} from '@mistboard/game';
import type { VariantTreeAdapter } from './game-tree.js';

/** The finished-game review's rules seam (#1232): perfect information, one view,
 *  every game from the one 15-piece setup, under the rules it was played by
 *  (a game recorded before the starting-corner deadline replays with none). A
 *  move's label and key are its two hole names ("m4-k8"), the same text the
 *  JSON export writes; there is no notation standard for the game to follow
 *  instead. */
export function makeChineseCheckersTreeAdapter(
  rules: ChineseCheckersRules,
): VariantTreeAdapter<ChineseCheckersMove, ChineseCheckersRoomState, ChineseCheckersPlayerView> {
  return {
    mode: 'perfect-info',
    initialTruth: () => createChineseCheckersRoomState('review', rules),
    isLegal: (truth, move) => applyChineseCheckersRoomMove(truth, move).ok,
    applyMove: (truth, move) => {
      const next = applyChineseCheckersRoomMove(truth, move);
      return next.ok ? next.state : truth;
    },
    project: (truth) => [
      {
        key: 'truth',
        label: 'Board',
        tier: 'primary',
        // A spectator view: the review board plays no moves, so it needs no
        // legal-move list, and the board is public either way.
        view: getChineseCheckersPlayerView(truth, 'red', true),
      },
    ],
    // Wrapped: the adapter passes the parent position second, which is not a
    // board spec.
    moveLabel: (move) => formatChineseCheckersMove(move),
    moveKey: (move) => formatChineseCheckersMove(move),
    toEngineUci: (move) => formatChineseCheckersMove(move),
    // The analysis URL strips the dash from ?moves= tokens, as it does for
    // every variant's `from-to` spelling; a hole name is a letter and a
    // number, so "m4k8" splits back into its two holes unambiguously.
    fromUci: (uci) => parseChineseCheckersMove(uci.replace(/^([a-z]+\d+)([a-z]+\d+)$/, '$1-$2')),
  };
}
