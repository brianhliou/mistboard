import { chineseCheckersFlipFor, chineseCheckersViewBox } from '@mistboard/board-render';
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRoomState,
  type ChineseCheckersRules,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  chineseCheckersPosition,
  formatChineseCheckersMove,
  isChineseCheckersSide,
  parseChineseCheckersHole,
  parseChineseCheckersMove,
} from '@mistboard/game';
import '../live-chinese-checkers.css';
import {
  animateChineseCheckersMove,
  chineseCheckersAnimationPath,
} from '../chinese-checkers-anim.js';
import { DISPLAY_PREFERENCES_CHANGE_EVENT } from '../display-preferences.js';
import { t } from '../i18n/catalog.js';
import type { SvgBoardSquareArrow } from '../svg-board-arrow.js';
import { seatInkFamily } from '../variant-seat-label.js';
import {
  type ChineseCheckersBoardMarker,
  createChineseCheckersReviewBoard,
} from './chinese-checkers-review-board.js';
import { makeChineseCheckersTreeAdapter } from './chinese-checkers-tree-adapter.js';
import type { CevalLine } from './engine/ceval.js';
import {
  bestMoveArrowWithParser,
  engineArrowsFromLinesWithParser,
  playedPoorMoveArrow,
} from './engine/engine-arrows.js';
import { chineseCheckersAdvantageSymbol, formatChineseCheckersEval } from './engine/eval-format.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

export type ChineseCheckersReviewConfig = TreeReviewConfig<
  ChineseCheckersMove,
  ChineseCheckersRoomState
> & {
  /** The analysis board: both sides are moved by hand, and the engine switch is
   *  remembered. Off: the finished-game review, whose board takes no input and
   *  whose engine starts off on every open. Both run the same browser engine. */
  analysisBoard?: boolean;
  /** The rules the game is played under: a finished game's as served, today's
   *  defaults on the analysis board and in a study. */
  rules: ChineseCheckersRules;
};

const ENGINE_CHOICE = 'mistboard.review.chinesecheckers.localEngine';

function readEngineChoice(): boolean {
  try {
    // Off until turned on, as on the other analysis boards; then remembered.
    return window.localStorage.getItem(ENGINE_CHOICE) === 'on';
  } catch {
    return false;
  }
}
function writeEngineChoice(on: boolean): void {
  try {
    window.localStorage.setItem(ENGINE_CHOICE, on ? 'on' : 'off');
  } catch {
    /* The current switch still works. */
  }
}

/** The analysis board at the position after `moves` from the start: the
 *  postgame's "Analyse from here". The tokens are the move labels ("m4-k8"). */
export function chineseCheckersAnalysisHref(moves: readonly ChineseCheckersMove[]): string {
  if (moves.length === 0) return '/analysis/chinese-checkers';
  const tokens = moves.map((move) => formatChineseCheckersMove(move)).join(' ');
  return `/analysis/chinese-checkers?moves=${encodeURIComponent(tokens)}`;
}

/** The kernel position string of a node, the engine's position input. */
export function chineseCheckersReviewPosition(truth: ChineseCheckersRoomState): string {
  return chineseCheckersPosition(chineseCheckersKernelState(truth));
}

/** The engine panel's position: the kernel position string, then the ply, the
 *  starting-corner deadline ("-" for none) and the win rule, so the search
 *  counts each side's moves to the deadline and scores a win as the game does.
 *  The Share box keeps the plain position string. */
export function chineseCheckersCevalPosition(truth: ChineseCheckersRoomState): string {
  const { homeDeadlineMove, winRule } = truth.rules;
  return `${chineseCheckersReviewPosition(truth)} ${truth.ply} ${homeDeadlineMove ?? '-'} ${winRule}`;
}

/** An engine move ("m4-k8") as the two hole names an arrow joins, or null for
 *  anything that is not a move on this board. */
function engineMoveHoles(uci: string): { from: string; to: string } | null {
  if (!parseChineseCheckersMove(uci)) return null;
  const [from, to] = uci.split('-');
  return from && to ? { from, to } : null;
}

/** The engine's line as board arrows: its first move, in the best-move ink
 *  every analysis board uses. The board draws a hop chain through its hops. */
export function chineseCheckersEngineArrows(lines: CevalLine[]): SvgBoardSquareArrow[] {
  return engineArrowsFromLinesWithParser(lines, engineMoveHoles);
}

/** A stored best move as a board arrow, in the same ink. */
export function chineseCheckersBestMoveArrow(
  best: string | null | undefined,
): SvgBoardSquareArrow[] {
  return bestMoveArrowWithParser(best, engineMoveHoles);
}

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

/** The finished-game review (#1232): the record stepped move by move, with the
 *  stored analysis's scores (move list and advantage chart) once it is loaded,
 *  and its move grades on this variant's own fitted win-chance curve
 *  (CHINESE_CHECKERS_WIN_PCT_K): a graded move's better move is drawn as an
 *  arrow on the position it was missed from. The engine panel is off until the
 *  reader turns it on, as on every finished game. With `analysisBoard` it is the
 *  analysis board instead: the side to move plays on the board and the engine
 *  switch is remembered; a study chapter mounts it that way too, from its own root.
 *  Mounted only by flag-gated routes. */
export function mountChineseCheckersReview(
  root: HTMLElement,
  config: ChineseCheckersReviewConfig,
): TreeReviewHandle {
  const { analysisBoard = false, rules, ...treeConfig } = config;
  const presentation: TreePresentation<
    ChineseCheckersMove,
    ChineseCheckersRoomState,
    ChineseCheckersPlayerView,
    ChineseCheckersSide,
    SvgBoardSquareArrow,
    ChineseCheckersBoardMarker
  > = {
    adapter: makeChineseCheckersTreeAdapter(rules),
    // The Share box's position: the engine's own input carries extra fields.
    fen: chineseCheckersReviewPosition,
    engine: {
      panelVariant: 'chinesecheckers',
      positionMode: 'fen',
      fen: chineseCheckersCevalPosition,
      canEvaluatePosition: (truth) => truth.status.type === 'playing',
      formatPvMove: (uci) => uci,
      // The line's first move as an arrow; every move travels, so no markers.
      engineArrowsFromLines: chineseCheckersEngineArrows,
      bestMoveArrow: chineseCheckersBestMoveArrow,
      // With the engine off, a finished game draws the stored analysis's better
      // move from the position a graded move was played from. The analysis board
      // draws nothing.
      showStoredBestWhenOff: !analysisBoard,
    },
    hideAcpl: true,
    // Scores in rows ("+6.1"), and glyphs on this game's own win curve: the
    // chess scale reads nearly every line "=" (#1232).
    formatEval: formatChineseCheckersEval,
    advantageSymbol: chineseCheckersAdvantageSymbol,
    boardHostClassName: 'cc-live-board',
    boardWrapClassName: 'review-board-host',
    defaultBoardAriaLabel: t('live.chineseCheckersBoard'),
    boardAspect: chineseCheckersViewBox().width / chineseCheckersViewBox().height,
    // Only sizes the capture tray (--capture-cols), which this game never
    // fills; kept at the 13 rows the diamond stands on.
    boardCols: 13,
    perspective: (flipped) => (flipped ? 'blue' : 'red'),
    // The analysis board lets the side to move play; the review's board takes
    // no input, so stepping the record is the whole interaction.
    seatFor: (view) => (analysisBoard && view.status.type === 'playing' ? view.status.turn : null),
    // A display-preferences change (piece speed among them) redraws the board,
    // as on every other review.
    appearanceEvent: DISPLAY_PREFERENCES_CHANGE_EVENT,
    createBoard: createChineseCheckersReviewBoard,
    animateMove: animateChineseCheckersReviewMove,
    // Nothing draws shapes on this board; a stored one is drawn only when it
    // names a legal move from the position (the board checks).
    shapeToArrow: (shape) => ({
      from: shape.orig,
      to: shape.dest ?? shape.orig,
      className: `xq-arrow--draw xq-shape--${shape.brush}`,
    }),
    shapeToMarker: (shape) => ({
      kind: 'circle',
      hole: parseChineseCheckersHole(shape.orig, rules),
      className: `xq-shape--${shape.brush}`,
    }),
    // The badge rides the hole the marble landed in, the end of a hop chain,
    // so it reads as a verdict on the move just played.
    moveGlyphMarker: (move, glyph) => ({
      kind: 'glyph',
      hole: move.to,
      text: glyph.text,
      className: `xq-marker--${glyph.tone}`,
    }),
    playedPoorMoveArrow: (move, judgment) =>
      playedPoorMoveArrow(engineMoveHoles(formatChineseCheckersMove(move)), judgment),
  };
  // The review's two slots are named red and black; the second one plays Blue,
  // so every slot-painted surface (strips, move-time bars and totals) says so.
  // A study chapter rooted at a hand-set position may have Blue to move first,
  // which is the second slot.
  const chapterRoot = treeConfig.root?.truth;
  const handle = mountTreeReview(root, presentation, {
    firstMover:
      chapterRoot?.status.type === 'playing' && chapterRoot.status.turn === 'blue'
        ? 'black'
        : 'red',
    seatColors: { red: 'red', black: 'blue' },
    ...treeConfig,
    ...(analysisBoard
      ? { localEngine: { enabled: readEngineChoice(), onToggle: writeEngineChoice } }
      : {}),
  });
  // Red and Blue, scoped to this mount's chrome (seat-disc-ink.css).
  const family = seatInkFamily(CHINESE_CHECKERS_SPEC_ID);
  for (const child of root.children) {
    if (child instanceof HTMLElement && family) child.dataset.seatInkFamily = family;
  }
  return handle;
}
