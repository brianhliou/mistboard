// Three Kingdoms banqi (#628) review surface: the study board. The variant's
// presentation bundle over the generic tree-review controller, on banqi's
// model (banqi-review.ts). The engine panel runs the in-browser
// MistyThreeKingdomsBanqi (misty-ceval.ts, public/engine/misty-three-kingdoms-banqi/),
// fed only the public engine FEN, never the deal. Recorded games and public
// replays keep no engine.
//
// The tree is always rooted at a parsed dealt position (config.root), which a
// study chapter stores. The board shows the masked view, so a face-down tile
// stays face down until a flip in the line being read turns it up.

import {
  type BanqiColor,
  type BanqiSeat,
  THREE_KINGDOMS_BANQI_POINTS,
  type ThreeKingdomsBanqiMove,
  type ThreeKingdomsBanqiPlayerView,
  type ThreeKingdomsBanqiReplayMove,
  type ThreeKingdomsBanqiReplayState,
  type ThreeKingdomsBanqiSquare,
  type ThreeKingdomsBanqiState,
  threeKingdomsBanqiMoveLabel,
  threeKingdomsBanqiStateToDealtFen,
  threeKingdomsBanqiStateToEngineFen,
} from '@mistboard/game';
import { banqiRevealOdds } from '../banqi-reveal-odds.js';
import { t } from '../i18n/catalog.js';
import { banqiPieceGhostSvg } from '../live-banqi-render.js';
import { createThreeKingdomsBanqiInteractiveBoard } from '../three-kingdoms-banqi-board.js';
import {
  animateThreeKingdomsBanqiBoardMove,
  animateThreeKingdomsBanqiReveal,
  TK_LIVE_BOARD_VIEW,
  type TkBoardArrow,
  type TkBoardMarker,
} from '../three-kingdoms-banqi-diagrams.js';
import { tkPoints } from '../three-kingdoms-banqi-score.js';
import { fillCapturedPoolWith } from './captured-pool.js';
import {
  bestMoveArrowWithParser,
  bestMoveMarkerWithParser,
  engineArrowsFromLinesWithParser,
  engineMarkersFromLinesWithParser,
  playedPoorMoveArrow,
  playedPoorMoveMarker,
} from './engine/engine-arrows.js';
import { withFaceDownReview } from './face-down-faces.js';
import { type FlipLuckDetail, flipLuckPieceSvg, publicFlipLuckDetail } from './flip-luck.js';
import type { NodeShape, VariantTreeAdapter } from './game-tree.js';
import { attachLuckMarkCard } from './luck-mark-card.js';
import { renderStudyHiddenPool } from './study-hidden-pool.js';
import { formatThreeKingdomsBanqiBestMove } from './three-kingdoms-banqi-decisions.js';
import {
  makeThreeKingdomsBanqiReplayTreeAdapter,
  makeThreeKingdomsBanqiTreeAdapter,
} from './three-kingdoms-banqi-tree-adapter.js';
import {
  type EnginePresentation,
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

export type ThreeKingdomsBanqiReviewConfig = TreeReviewConfig<
  ThreeKingdomsBanqiMove,
  ThreeKingdomsBanqiState,
  TkBoardArrow
>;

/** The FEN a reader may copy: the dealt FEN without its sixth field, so the
 *  Share box never spells out the deal under the face-down tiles. Pasted back,
 *  it samples a fresh deal from the pool (a five-field FEN). */
export function threeKingdomsBanqiShareFen(truth: ThreeKingdomsBanqiState): string {
  return threeKingdomsBanqiStateToDealtFen(truth).split(' ').slice(0, 5).join(' ');
}

/** Each ink's score: the points of the other ink's pieces it has taken. Read
 *  by ink, not seat, so it agrees with the board whoever moved first. */
export function threeKingdomsBanqiInkScores(
  captured: ThreeKingdomsBanqiPlayerView['captured'],
): Record<BanqiColor, number> {
  const scores: Record<BanqiColor, number> = { red: 0, black: 0 };
  for (const capture of captured) {
    scores[capture.owner === 'red' ? 'black' : 'red'] += THREE_KINGDOMS_BANQI_POINTS[capture.role];
  }
  return scores;
}

// The live room's wording (three-kingdoms-banqi-score.ts), beside the seat's
// captures as the room shows it beside the name: "45 pts". In the seat row,
// not the right rail, so the move list keeps the board's top and height as on
// every other review page.
function seatPoints(points: number): HTMLElement {
  const line = document.createElement('span');
  line.className = 'tk-banqi-scores';
  line.textContent = tkPoints(points);
  return line;
}

const adapter = makeThreeKingdomsBanqiTreeAdapter();

/** The engine's move dialect: board squares with ranks 1..5, a flip as from === to. */
export function parseThreeKingdomsBanqiEngineMove(uci: string): ThreeKingdomsBanqiMove | null {
  if (!/^[a-i][1-5][a-i][1-5]$/.test(uci)) return null;
  return {
    from: uci.slice(0, 2) as ThreeKingdomsBanqiSquare,
    to: uci.slice(2, 4) as ThreeKingdomsBanqiSquare,
  };
}

/** The in-browser MistyThreeKingdomsBanqi: the site's level 7 search (classical
 *  eval, chance-mixed flips). It is fed the public engine FEN (face-down tiles
 *  as X, the covered pool as counts), so it searches the as-played information
 *  state, as the server's analysis does. Scores read from the first seat (red
 *  seat), whichever ink that seat flipped. One line: the engine scores only its
 *  best root move. */
const engine: EnginePresentation<
  ThreeKingdomsBanqiMove,
  ThreeKingdomsBanqiState,
  TkBoardArrow,
  TkBoardMarker
> = {
  panelVariant: 'three-kingdoms-banqi',
  positionMode: 'fen',
  fen: threeKingdomsBanqiStateToEngineFen,
  canEvaluatePosition: (truth) => truth.status.type === 'playing',
  formatPvMove: formatThreeKingdomsBanqiBestMove,
  moveFromEngineUci: parseThreeKingdomsBanqiEngineMove,
  // A flip, or a capture of a covered tile, turns up a piece the engine only
  // guessed at (#1279): a clicked line stops there.
  pvStopsAfter: (truth, move) => move.from === move.to || truth.board[move.to]?.faceDown === true,
  engineArrowsFromLines: (lines) =>
    engineArrowsFromLinesWithParser(lines, parseThreeKingdomsBanqiEngineMove),
  engineMarkersFromLines: (lines) =>
    engineMarkersFromLinesWithParser(lines, parseThreeKingdomsBanqiEngineMove),
  bestMoveArrow: (best) => bestMoveArrowWithParser(best, parseThreeKingdomsBanqiEngineMove),
  bestMoveMarker: (best) => bestMoveMarkerWithParser(best, parseThreeKingdomsBanqiEngineMove),
};

const presentation: TreePresentation<
  ThreeKingdomsBanqiMove,
  ThreeKingdomsBanqiState,
  ThreeKingdomsBanqiPlayerView,
  BanqiSeat,
  TkBoardArrow,
  TkBoardMarker
> = {
  adapter,
  engine,
  // The Share box keeps its own public FEN; the engine block feeds the panel.
  fen: threeKingdomsBanqiShareFen,
  boardHostClassName: 'banqi-postgame-board tk-banqi-live-board',
  boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
  defaultBoardAriaLabel: 'Three Kingdoms banqi board',
  boardAspect: TK_LIVE_BOARD_VIEW.width / TK_LIVE_BOARD_VIEW.height,
  boardCols: 10,
  boardMaxPx: 720,
  phoneForkPicker: true,
  reserveGaugeTrack: true,
  // The board is the same for both seats, so the Flip control only swaps the
  // seat rows, as on banqi.
  perspective: (flipped) => (flipped ? 'black' : 'red'),
  seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
  createBoard: (opts) => createThreeKingdomsBanqiInteractiveBoard(opts),
  animateMove: (boardEl, move, _perspective, opts) => {
    if (move.from !== move.to) animateThreeKingdomsBanqiBoardMove(boardEl, move, opts);
    else if (!opts?.reverse) animateThreeKingdomsBanqiReveal(boardEl, move.to);
  },
  shapeToArrow: (s: NodeShape): TkBoardArrow => ({
    from: s.orig as TkBoardArrow['from'],
    to: (s.dest ?? s.orig) as TkBoardArrow['to'],
    className: `xq-arrow--draw xq-shape--${s.brush}`,
  }),
  shapeToMarker: (s: NodeShape): TkBoardMarker => ({
    square: s.orig as TkBoardMarker['square'],
    kind: 'circle',
    className: `xq-shape--${s.brush}`,
  }),
  firstSeatInk: (view) => view.firstColor,
  playedPoorMoveArrow,
  playedPoorMoveMarker,
  // The pieces this seat took, then its points. `owner` is the ink of the
  // pieces in the row, so the points are the other ink's score.
  seatCaptures: (host, view, _rootView, owner) => {
    if (owner !== 'red' && owner !== 'black') return;
    fillCapturedPoolWith(host, view.captured, owner, banqiPieceGhostSvg);
    const scorer: BanqiColor = owner === 'red' ? 'black' : 'red';
    host.append(seatPoints(threeKingdomsBanqiInkScores(view.captured)[scorer]));
  },
  hiddenPool: (host, view, rootView) =>
    renderStudyHiddenPool(
      host,
      view,
      rootView,
      banqiRevealOdds(view).pool,
      (ink) => t(ink === 'red' ? 'setup.red' : 'setup.black'),
      banqiPieceGhostSvg,
    ),
  moveGlyphMarker: (move: ThreeKingdomsBanqiMove, glyph): TkBoardMarker => ({
    square: move.to,
    kind: 'glyph',
    text: glyph.text,
    className: `xq-marker--${glyph.tone}`,
  }),
};

/** The luck die on a scored flip's tile, with banqi's hover card. The detail
 *  is read from the masked views the board shows before and after the flip,
 *  so it names only the piece the flip turned up. */
function boardLuck<Move extends { from: string; to: string }, Truth>(
  adapter: Pick<
    VariantTreeAdapter<Move, Truth, ThreeKingdomsBanqiPlayerView>,
    'applyMove' | 'project'
  >,
) {
  let current: FlipLuckDetail | null = null;
  const pieceSvg = (role: Parameters<typeof flipLuckPieceSvg>[1], color: BanqiColor) =>
    flipLuckPieceSvg('banqi', role, color);
  return {
    createBoard: (opts: Parameters<typeof presentation.createBoard>[0]) => {
      const board = presentation.createBoard(opts);
      const detach = attachLuckMarkCard(opts.board, () => current, pieceSvg);
      opts.signal?.addEventListener('abort', detach, { once: true });
      return board;
    },
    moveLuckMarker: (move: Move, info: { luck: number; before: Truth }): TkBoardMarker | null => {
      const before = adapter.project(info.before)[0]?.view;
      const after = before ? adapter.project(adapter.applyMove(info.before, move))[0]?.view : null;
      const drawn = after?.board[move.to as TkBoardMarker['square']];
      current =
        before && drawn && !drawn.faceDown
          ? publicFlipLuckDetail('banqi', move, info.luck, before, drawn)
          : null;
      return current
        ? { square: move.to as TkBoardMarker['square'], kind: 'luck', luck: { luck: info.luck } }
        : null;
    },
  };
}

export function mountThreeKingdomsBanqiReview(
  root: HTMLElement,
  config: ThreeKingdomsBanqiReviewConfig,
): TreeReviewHandle {
  if (!config.root) throw new Error('three kingdoms banqi review needs a dealt root position');
  const faceDown = withFaceDownReview(presentation.adapter, config);
  return mountTreeReview(
    root,
    // The die reads the plain masked views, never the face-down ghost faces.
    { ...presentation, ...boardLuck(presentation.adapter), adapter: faceDown.adapter },
    faceDown.config,
  );
}

/** Study replay over public occupancy and recorded outcomes. No dealt root,
 * hidden-face reveal, engine request or sampled branch is available here. */
export function mountThreeKingdomsBanqiPublicReplayReview(
  root: HTMLElement,
  config: TreeReviewConfig<
    ThreeKingdomsBanqiReplayMove,
    ThreeKingdomsBanqiReplayState,
    TkBoardArrow
  >,
): TreeReviewHandle {
  const {
    adapter: _adapter,
    fen: _fen,
    engine: _engine,
    moveEvalVisible: _moveEvalVisible,
    moveLuckMarker: _moveLuckMarker,
    moveListLuck: _moveListLuck,
    gamePhases: _gamePhases,
    material: _material,
    ...boardPresentation
  } = presentation;
  const replayAdapter = makeThreeKingdomsBanqiReplayTreeAdapter();
  return mountTreeReview(
    root,
    {
      ...boardPresentation,
      ...boardLuck(replayAdapter),
      adapter: replayAdapter,
      engine: null,
    },
    config,
  );
}

/** A recorded flip names the piece it turned up, read from the view after the
 * move: the tile is face up for every viewer then, and still face down in the
 * view before it, which would label every flip "(?)". */
export function recordedThreeKingdomsBanqiMoveLabel(
  views: ReadonlyMap<number, ThreeKingdomsBanqiPlayerView>,
  move: ThreeKingdomsBanqiMove,
  ply: number,
): string {
  const piece = views.get(ply + 1)?.board[move.to];
  return threeKingdomsBanqiMoveLabel(move, piece && !piece.faceDown ? piece : undefined);
}

/** Recorded games have no dealt position in the browser. Navigate only the
 * server's masked snapshots; never sample identities or branch into a secret. */
export function mountThreeKingdomsBanqiRecordedReview(
  root: HTMLElement,
  snapshots: readonly { ply: number; view: ThreeKingdomsBanqiPlayerView }[],
  config: TreeReviewConfig<ThreeKingdomsBanqiMove, number, TkBoardArrow>,
): TreeReviewHandle {
  const views = new Map(snapshots.map(({ ply, view }) => [ply, view]));
  if (!views.has(0)) throw new Error('three kingdoms banqi review needs a ply-0 view');
  const recorded: VariantTreeAdapter<ThreeKingdomsBanqiMove, number, ThreeKingdomsBanqiPlayerView> =
    {
      mode: 'perfect-info',
      initialTruth: () => 0,
      isLegal: (ply, move) => {
        const next = config.moves[ply];
        return !!next && next.from === move.from && next.to === move.to && views.has(ply + 1);
      },
      applyMove: (ply) => ply + 1,
      project: (ply) => [{ key: 'truth', label: 'Board', tier: 'primary', view: views.get(ply)! }],
      moveLabel: (move, ply) => recordedThreeKingdomsBanqiMoveLabel(views, move, ply),
      moveKey: adapter.moveKey,
      toEngineUci: adapter.toEngineUci,
      fromUci: () => null,
    };
  const {
    adapter: _adapter,
    fen: _fen,
    engine: _engine,
    moveEvalVisible: _moveEvalVisible,
    moveLuckMarker: _moveLuckMarker,
    moveListLuck: _moveListLuck,
    gamePhases: _gamePhases,
    material: _material,
    ...boardPresentation
  } = presentation;
  return mountTreeReview(
    root,
    {
      ...boardPresentation,
      ...boardLuck(recorded),
      adapter: recorded,
      engine: null,
      seatFor: () => null,
    },
    config,
  );
}
