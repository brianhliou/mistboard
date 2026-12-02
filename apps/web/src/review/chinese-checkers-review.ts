import { CHINESE_CHECKERS_VIEWBOX, chineseCheckersFlipFor } from '@mistboard/board-render';
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  isChineseCheckersSide,
} from '@mistboard/game';
import '../live-chinese-checkers.css';
import {
  animateChineseCheckersMove,
  chineseCheckersAnimationPath,
} from '../chinese-checkers-anim.js';
import { DISPLAY_PREFERENCES_CHANGE_EVENT } from '../display-preferences.js';
import { t } from '../i18n/catalog.js';
import { seatInkFamily } from '../variant-seat-label.js';
import { createChineseCheckersReviewBoard } from './chinese-checkers-review-board.js';
import { makeChineseCheckersTreeAdapter } from './chinese-checkers-tree-adapter.js';
import type { NodeShape } from './game-tree.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

export type ChineseCheckersReviewConfig = TreeReviewConfig<
  ChineseCheckersMove,
  ChineseCheckersRoomState
>;

/**
 * Play a review step with the game page's own motion (#1232): a step slides, a
 * hop chain plays as one eased jump, at the piece-speed setting, none for
 * reduced motion. The board already shows the position the step arrived at;
 * `opts.after` is always the position after `move` (tree-review passes it both
 * ways), whose recorded last-move path is this move's. A back-step plays that
 * path in reverse onto the origin hole.
 */
export function animateChineseCheckersReviewMove(
  boardEl: HTMLElement,
  move: ChineseCheckersMove,
  perspective: ChineseCheckersSide,
  opts?: {
    reverse?: boolean;
    before?: ChineseCheckersPlayerView | null;
    after?: ChineseCheckersPlayerView | null;
  },
): void {
  const after = opts?.after;
  if (!after) return;
  const side = after.board[move.to];
  if (!isChineseCheckersSide(side)) return;
  const { perspective: _perspective, legalMoves: _legalMoves, ...room } = after;
  const kernel = chineseCheckersKernelState({ ...room, repetitions: {} });
  const path = chineseCheckersAnimationPath(kernel, move, side, after.lastMove);
  if (!path) return;
  animateChineseCheckersMove(
    boardEl,
    opts?.reverse ? [...path].reverse() : path,
    chineseCheckersFlipFor(perspective),
  );
}

/** The finished-game review (#1232): the record stepped move by move, with no
 *  engine (the variant has no browser engine and no stored analysis). Mounted
 *  only by the flag-gated postgame route. */
export function mountChineseCheckersReview(
  root: HTMLElement,
  config: ChineseCheckersReviewConfig,
): TreeReviewHandle {
  const presentation: TreePresentation<
    ChineseCheckersMove,
    ChineseCheckersRoomState,
    ChineseCheckersPlayerView,
    ChineseCheckersSide,
    NodeShape,
    NodeShape
  > = {
    adapter: makeChineseCheckersTreeAdapter(),
    engine: null,
    hideAcpl: true,
    boardHostClassName: 'cc-live-board',
    boardWrapClassName: 'review-board-host',
    defaultBoardAriaLabel: t('live.chineseCheckersBoard'),
    boardAspect: CHINESE_CHECKERS_VIEWBOX.width / CHINESE_CHECKERS_VIEWBOX.height,
    // Only sizes the capture tray (--capture-cols), which this game never
    // fills; kept at the 13 rows the diamond stands on.
    boardCols: 13,
    perspective: (flipped) => (flipped ? 'blue' : 'red'),
    // Nobody plays on this board: stepping the record is the whole interaction.
    seatFor: () => null,
    // A display-preferences change (piece speed among them) redraws the board,
    // as on every other review.
    appearanceEvent: DISPLAY_PREFERENCES_CHANGE_EVENT,
    createBoard: createChineseCheckersReviewBoard,
    animateMove: animateChineseCheckersReviewMove,
    shapeToArrow: (shape) => shape,
    shapeToMarker: (shape) => shape,
  };
  // The review's two slots are named red and black; the second one plays Blue,
  // so every slot-painted surface (strips, move-time bars and totals) says so.
  const handle = mountTreeReview(root, presentation, {
    firstMover: 'red',
    seatColors: { red: 'red', black: 'blue' },
    ...config,
  });
  // Red and Blue, scoped to this mount's chrome (seat-disc-ink.css).
  const family = seatInkFamily(CHINESE_CHECKERS_SPEC_ID);
  for (const child of root.children) {
    if (child instanceof HTMLElement && family) child.dataset.seatInkFamily = family;
  }
  return handle;
}
