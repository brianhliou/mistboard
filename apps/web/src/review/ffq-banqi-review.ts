import {
  type BanqiColor,
  type BanqiMove,
  type BanqiSeat,
  FFQ_BANQI_PUBLIC_REPLAY,
  FFQ_BANQI_SPEC_ID,
  type FFQBanqiPlayerView,
  type FFQBanqiState,
  ffqBanqiStateToFen,
} from '@mistboard/game';
import { createBanqiInteractiveBoard } from '../banqi-board.js';
import { banqiRevealOdds } from '../banqi-reveal-odds.js';
import { DISPLAY_PREFERENCES_CHANGE_EVENT } from '../display-preferences.js';
import { ffqBanqiBoardView, ffqBanqiClickResult, ffqBanqiIndex } from '../ffq-banqi-board.js';
import { createFFQBanqiHpMeter } from '../ffq-banqi-hp.js';
import { variantDisplayLabel } from '../game-display.js';
import { t } from '../i18n/catalog.js';
import {
  animateBanqiBoardMove,
  animateBanqiReveal,
  type BanqiBoardArrow,
  type BanqiBoardMarker,
  banqiPieceGhostSvg,
} from '../live-banqi-render.js';
import { fillCapturedPoolWith } from './captured-pool.js';
import {
  bestMoveArrowWithParser,
  bestMoveMarkerWithParser,
  engineArrowsFromLinesWithParser,
  engineMarkersFromLinesWithParser,
  playedPoorMoveArrow,
  playedPoorMoveMarker,
} from './engine/engine-arrows.js';
import { makeFFQBanqiAnalysisTreeAdapter } from './ffq-banqi-analysis-tree-adapter.js';
import { formatFFQBanqiBestMove, parseFFQBanqiEngineMove } from './ffq-banqi-decisions.js';
import {
  type FFQBanqiReviewSnapshot,
  makeFFQBanqiStudyTreeAdapter,
  makeFFQBanqiTreeAdapter,
} from './ffq-banqi-tree-adapter.js';
import { renderStudyHiddenPool } from './study-hidden-pool.js';
import {
  type EnginePresentation,
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

/** A flip or a capture of a covered piece draws from the hidden pool, so its
 *  luck die sits on the square it landed on, as banqi's does. It reads only the
 *  masked view before the move, so a stale score never marks a move that drew
 *  nothing. No odds card yet: FFQ has no hidden-pool helper to count from. */
export function ffqBanqiLuckMarker(
  move: BanqiMove,
  info: { luck: number; before: FFQBanqiReviewSnapshot },
): BanqiBoardMarker | null {
  return info.before.view.board[ffqBanqiIndex(move.to)]?.faceDown
    ? { square: move.to, kind: 'luck', luck: { luck: info.luck } }
    : null;
}

/** The in-browser MistyFFQ (misty-ceval.ts, `public/engine/misty-ffq-banqi/`)
 *  for a truth whose board reads by FFQ index. It is fed only the public FEN
 *  (`publicFen`: face-down tiles as X, the covered pool as counts), never the
 *  dealt FEN, so it searches the as-played information state, as the server's
 *  analysis does. One line: the engine scores only its best root move. */
function ffqBanqiEngine<Truth>(
  publicFen: (truth: Truth) => string,
  read: (truth: Truth) => {
    status: { type: string };
    board: ReadonlyArray<{ faceDown: boolean } | null>;
  },
): EnginePresentation<BanqiMove, Truth, BanqiBoardArrow, BanqiBoardMarker> {
  return {
    panelVariant: 'ffq-banqi',
    positionMode: 'fen',
    fen: publicFen,
    canEvaluatePosition: (truth) => read(truth).status.type === 'playing',
    formatPvMove: formatFFQBanqiBestMove,
    moveFromEngineUci: parseFFQBanqiEngineMove,
    // A flip, or a capture of a covered tile, turns up a piece the engine only
    // guessed at (#1279): a clicked line stops there.
    pvStopsAfter: (truth, move) =>
      move.from === move.to || read(truth).board[ffqBanqiIndex(move.to)]?.faceDown === true,
    engineArrowsFromLines: (lines) =>
      engineArrowsFromLinesWithParser(lines, parseFFQBanqiEngineMove),
    engineMarkersFromLines: (lines) =>
      engineMarkersFromLinesWithParser(lines, parseFFQBanqiEngineMove),
    bestMoveArrow: (best) => bestMoveArrowWithParser(best, parseFFQBanqiEngineMove),
    bestMoveMarker: (best) => bestMoveMarkerWithParser(best, parseFFQBanqiEngineMove),
  };
}

/** The engine presentation of a recorded game's frames: each frame's FEN is
 *  already the public one (ffqBanqiStateToFen of the masked replay state). */
export const ffqBanqiReviewEngine = ffqBanqiEngine<FFQBanqiReviewSnapshot>(
  (frame) => frame.fen,
  (frame) => frame.view,
);

/** The analysis board's engine presentation: the dealt truth is reduced to its
 *  public FEN here, so the deal under the covered tiles never reaches it. */
export const ffqBanqiAnalysisEngine = ffqBanqiEngine<FFQBanqiState>(
  ffqBanqiStateToFen,
  (state) => state,
);

type FFQPresentation<Truth> = TreePresentation<
  BanqiMove,
  Truth,
  FFQBanqiPlayerView,
  BanqiSeat,
  BanqiBoardArrow,
  BanqiBoardMarker
>;

/** What every Fanfanqi review board shares: the frame, the shapes and the seat
 *  rows (captures, then HP). The adapter, board factory and engine differ. */
const ffqBoardPresentation: Omit<
  FFQPresentation<unknown>,
  'adapter' | 'engine' | 'seatFor' | 'createBoard'
> = {
  boardHostClassName: 'banqi-postgame-board',
  boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
  defaultBoardAriaLabel: variantDisplayLabel(FFQ_BANQI_SPEC_ID),
  boardAspect: 568 / 312,
  // Coordinates are drawn inside the board, so a toggle only needs a re-render.
  appearanceEvent: DISPLAY_PREFERENCES_CHANGE_EVENT,
  boardCols: 10,
  // Three Kingdoms' cap: the game page's narrower rails (live-ffq-banqi.css)
  // leave the eight-file board room to reach it on a 1440px desktop.
  boardMaxPx: 720,
  // Keep the gauge's track so the columns land where banqi's and Three
  // Kingdoms' review pages put them.
  phoneForkPicker: true,
  reserveGaugeTrack: true,
  perspective: (flipped) => (flipped ? 'black' : 'red'),
  animateMove: (host, move, _pov, opts) => {
    if (move.from !== move.to) animateBanqiBoardMove(host, move, opts);
    else if (!opts?.reverse) animateBanqiReveal(host, move.to);
  },
  shapeToArrow: (shape) => ({
    from: shape.orig as BanqiBoardArrow['from'],
    to: (shape.dest ?? shape.orig) as BanqiBoardArrow['to'],
    className: `xq-shape--${shape.brush}`,
  }),
  shapeToMarker: (shape) => ({
    square: shape.orig as BanqiBoardMarker['square'],
    kind: 'circle',
    className: `xq-shape--${shape.brush}`,
  }),
  playedPoorMoveArrow,
  playedPoorMoveMarker,
  moveGlyphMarker: (move, glyph) => ({
    square: move.to,
    kind: 'glyph',
    text: glyph.text,
    className: `xq-marker--${glyph.tone}`,
  }),
  // The pieces this seat took, then its HP, as Three Kingdoms shows its
  // points. `owner` is the ink of the other seat's pieces in the row, so the
  // row and its HP belong to the other ink. Every Fanfanqi capture is public,
  // a covered one included.
  seatCaptures: (host, view, _root, owner) => {
    if (owner !== 'red' && owner !== 'black') return;
    const seat: BanqiColor = owner === 'red' ? 'black' : 'red';
    const taken = view.captured
      .filter((capture) => capture.capturedBy === seat)
      .map((capture) => ({ ...capture, takenFaceDown: capture.wasFaceDown }));
    // A cannon can take a covered piece of its own ink: it shows after the
    // other ink's, in the seat that took it.
    for (const ink of [owner, seat] as const)
      fillCapturedPoolWith(host, taken, ink, banqiPieceGhostSvg);
    host.append(createFFQBanqiHpMeter(view, seat));
  },
  hiddenPool: (host, view, rootView) =>
    renderStudyHiddenPool(
      host,
      view,
      rootView,
      banqiRevealOdds({ pool: view.pool }).pool,
      (ink) => t(ink === 'red' ? 'setup.red' : 'setup.black'),
      banqiPieceGhostSvg,
    ),
};

export function mountFFQBanqiReview(
  root: HTMLElement,
  snapshots: readonly FFQBanqiReviewSnapshot[],
  config: TreeReviewConfig<BanqiMove, FFQBanqiReviewSnapshot, BanqiBoardArrow>,
) {
  const presentation: FFQPresentation<FFQBanqiReviewSnapshot> = {
    ...ffqBoardPresentation,
    adapter:
      config.initialTree?.replay === FFQ_BANQI_PUBLIC_REPLAY
        ? makeFFQBanqiStudyTreeAdapter(config.initialTree.initialRevealed!)
        : makeFFQBanqiTreeAdapter(snapshots, config.moves),
    engine: ffqBanqiReviewEngine,
    // The stored analysis's better move is written "b3 flip" in the advice.
    formatBestMove: formatFFQBanqiBestMove,
    fen: (frame) => frame.fen,
    seatFor: () => null,
    createBoard: (opts) => {
      const board = createBanqiInteractiveBoard({
        ...opts,
        getInteractionView: () => null,
        seatFor: () => null,
        enabled: () => false,
        onMove: () => {},
      });
      return {
        ...board,
        render: (view, perspective) =>
          board.render(view ? ffqBanqiBoardView(view) : null, perspective),
      };
    },
    moveLuckMarker: ffqBanqiLuckMarker,
  };
  return mountTreeReview(root, presentation, config);
}

/** The free analysis board (#1300): rooted at a dealt position, both sides
 *  playable, flips and covered captures resolved from the deal. The browser
 *  MistyFFQ reads the public FEN only (ffqBanqiAnalysisEngine).
 *  The FEN box shows the public snapshot (ffqBanqiStateToFen), never the
 *  twelfth field, so it does not spell out the deal under the covered tiles;
 *  pasted back, a public FEN samples a fresh deal from the pool. */
export function mountFFQBanqiAnalysisReview(
  root: HTMLElement,
  config: TreeReviewConfig<BanqiMove, FFQBanqiState, BanqiBoardArrow>,
): TreeReviewHandle {
  if (!config.root) throw new Error('ffq banqi analysis needs a dealt root position');
  const presentation: FFQPresentation<FFQBanqiState> = {
    ...ffqBoardPresentation,
    adapter: makeFFQBanqiAnalysisTreeAdapter(),
    engine: ffqBanqiAnalysisEngine,
    fen: ffqBanqiStateToFen,
    seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
    // Banqi's board, fed the projected view; the click rule is Fanfanqi's (a
    // selected cannon takes a covered tile instead of flipping it), and every
    // callback hands the tree the FFQ view it projected.
    createBoard: (opts) => {
      const current = () => opts.getInteractionView();
      const board = createBanqiInteractiveBoard({
        ...opts,
        getInteractionView: () => {
          const view = current();
          return view ? ffqBanqiBoardView(view) : null;
        },
        seatFor: () => {
          const view = current();
          return view ? opts.seatFor(view) : null;
        },
        clickResult: (_projected, seat, selected, square) => {
          const view = current();
          return view ? ffqBanqiClickResult(view, seat, selected, square) : { kind: 'noop' };
        },
        onMove: (move) => {
          const view = current();
          if (view) opts.onMove(move, view);
        },
      });
      return {
        ...board,
        render: (view, perspective) =>
          board.render(view ? ffqBanqiBoardView(view) : null, perspective),
      };
    },
  };
  return mountTreeReview(root, presentation, config);
}
