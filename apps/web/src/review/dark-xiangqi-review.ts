// Fog Xiangqi review surface: the dark-xiangqi presentation bundle over the
// generic tree-review controller (mountTreeReview). This is the FIRST fog consumer
// of the tree spine — project() returns the triptych (truth + each POV), which the
// controller renders as one interactive truth board plus two read-only POV boards.
//
// Fog has no client engine (the fog engine is a separate server/worker piece), so
// `engine: null`: the eval gauge and engine panel are omitted, but the interactive
// branching truth board, the POV projections, the move tree, control bar, and
// replay all work. In analysis the game is fully revealed, so the tree replays and
// branches on the TRUE move history like an open variant.

import type { XiangqiColor, XiangqiGameState, XiangqiMove, XiangqiSquare } from '@mistboard/game';
import { createDarkXiangqiInteractiveBoard } from '../dark-xiangqi-tree-board.js';
import {
  type DarkXiangqiBoardMarker,
  type DarkXiangqiWireView,
  FOG_GEO,
} from '../live-dark-xiangqi.js';
import { xiangqiAppearanceChangedEvent } from '../theme.js';
import { xiangqiBoardAspect } from '../xiangqi-board-aspect.js';
import { xiangqiNotationChangedEvent } from '../xiangqi-notation.js';
import { darkXiangqiTreeAdapter } from './dark-xiangqi-tree-adapter.js';
import type { NodeShape } from './game-tree.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

/** Config for a Fog Xiangqi review mount. */
export type DarkXiangqiReviewConfig = TreeReviewConfig<XiangqiMove, XiangqiGameState>;

/** Handle returned by mountDarkXiangqiReview: snapshot the current tree to persist it. */
export type DarkXiangqiReviewHandle = TreeReviewHandle;

// Fog has no client engine and the board paints no arrows, so Arrow is unused
// (setArrows is a no-op) and shapeToArrow passes the shape through opaquely.
// Markers are painted: drawn circles and each move's judgment badge.
const darkXiangqiPresentation: TreePresentation<
  XiangqiMove,
  XiangqiGameState,
  DarkXiangqiWireView,
  XiangqiColor,
  unknown,
  DarkXiangqiBoardMarker
> = {
  adapter: darkXiangqiTreeAdapter,
  engine: null,
  boardHostClassName: 'dxq-postgame__board xiangqi-live-board',
  boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
  defaultBoardAriaLabel: 'Fog Xiangqi board',
  boardAspect: () => xiangqiBoardAspect(FOG_GEO),
  // Both events matter now that coordinates are drawn ON the board: a notation
  // change relabels them, and toggling them changes the board's geometry. Before
  // that, this surface needed neither -- its pieces pick up their set via CSS --
  // which is why /analysis/{variant} ignored every appearance change until 2026-08-27.
  appearanceEvent: xiangqiAppearanceChangedEvent,
  labelsEvent: xiangqiNotationChangedEvent,
  boardCols: 9,
  perspective: (flipped) => (flipped ? 'black' : 'red'),
  // Review plays BOTH sides on the truth board: the interactive seat is the side
  // to move. Secondary POV boards are read-only (the controller disables input).
  seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
  createBoard: (opts) => createDarkXiangqiInteractiveBoard(opts),
  // No glide animation for fog (the board re-renders on navigation).
  animateMove: () => {},
  shapeToArrow: (s: NodeShape) => s,
  shapeToMarker: (s: NodeShape): DarkXiangqiBoardMarker => ({
    square: s.orig as XiangqiSquare,
    kind: 'circle',
    className: `xq-shape--${s.brush}`,
  }),
  // The badge rides the point the piece landed on, as on the xiangqi review.
  moveGlyphMarker: (move: XiangqiMove, glyph): DarkXiangqiBoardMarker => ({
    square: move.to,
    kind: 'glyph',
    text: glyph.text,
    className: `xq-marker--${glyph.tone}`,
  }),
};

export function mountDarkXiangqiReview(
  root: HTMLElement,
  config: DarkXiangqiReviewConfig,
): DarkXiangqiReviewHandle {
  return mountTreeReview(root, darkXiangqiPresentation, config);
}
