import { CHINESE_CHECKERS_VIEWBOX } from '@mistboard/board-render';
import type {
  ChineseCheckersMove,
  ChineseCheckersPlayerView,
  ChineseCheckersRoomState,
  ChineseCheckersSide,
} from '@mistboard/game';
import '../live-chinese-checkers.css';
import { t } from '../i18n/catalog.js';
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
    // The star's widest row is 13 holes.
    boardCols: 13,
    perspective: (flipped) => (flipped ? 'blue' : 'red'),
    // Nobody plays on this board: stepping the record is the whole interaction.
    seatFor: () => null,
    createBoard: createChineseCheckersReviewBoard,
    animateMove: () => {},
    shapeToArrow: (shape) => shape,
    shapeToMarker: (shape) => shape,
  };
  const handle = mountTreeReview(root, presentation, { firstMover: 'red', ...config });
  // Red and Blue: the jungle family's ink pair, scoped to this mount's chrome.
  for (const child of root.children) {
    if (child instanceof HTMLElement) child.dataset.seatInkFamily = 'jungle';
  }
  return handle;
}
