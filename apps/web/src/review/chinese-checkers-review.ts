import { CHINESE_CHECKERS_VIEWBOX } from '@mistboard/board-render';
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
} from '@mistboard/game';
import '../live-chinese-checkers.css';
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
