// Standard-xiangqi review surface: the xiangqi presentation bundle over the
// generic tree-review controller (mountTreeReview, tree-review.ts). All the
// board/engine/tree/analysis machinery lives in the controller; this file only
// supplies the xiangqi-specific presentation seam. Both callers ride it:
//   - xiangqi-analysis.ts  — bare move list / empty start position (client views,
//     client ceval sweep). The lichess.org/analysis surface.
//   - xiangqi-postgame.ts  — a specific played/ingested game with a meta card
//     (server views, server Pikafish analysis). The lichess.org/{gameId} surface.
// The two callers differ only in ingress + metadata. The board is INTERACTIVE
// (play a move → it branches the tree, promote/delete variations).

import {
  applyXiangqiRecordMove,
  classifyXiangqiMove,
  createInitialStandardXiangqiState,
  formatXiangqiMoves,
  fsfUciToXiangqiSquares,
  parseStandardXiangqiFen,
  type StandardXiangqiPlayerView,
  standardXiangqiCheckedGeneral,
  standardXiangqiEngineFen,
  type XiangqiColor,
  type XiangqiGameState,
  type XiangqiMove,
  type XiangqiSquare,
  xiangqiRuleMate,
} from '@mistboard/game';
import { xiangqiAppearanceChangedEvent } from '../theme.js';
import {
  animateXiangqiBoardMove,
  createXiangqiInteractiveBoard,
  LIVE_BOARD_GEO,
  type XiangqiBoardArrow,
  type XiangqiBoardMarker,
  xiangqiPieceGhostSvg,
} from '../xiangqi-board.js';
import { xiangqiBoardAspect } from '../xiangqi-board-aspect.js';
import { currentXiangqiNotationStyle, xiangqiNotationChangedEvent } from '../xiangqi-notation.js';
import { capturedBetweenBoards, fillCapturedPoolWith } from './captured-pool.js';
import {
  bestMoveArrow,
  engineArrowsFromLines,
  threatArrowsFromLines,
} from './engine/engine-arrows.js';
import type { EnginePvLine, EnginePvPosition } from './engine/engine-panel.js';
import type { NodeShape } from './game-tree.js';
import { type HoverArrowTone, hoverArrowStyle } from './hover-arrow.js';
import { createOpeningExplorer, OPENING_EXPLORER_SETTLE_MS } from './opening-explorer.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';
import { xiangqiGamePhases } from './xiangqi-phases.js';
import { createXiangqiTablebasePanel } from './xiangqi-tablebase-panel.js';
import { xiangqiNoMoveWinner } from './xiangqi-terminal.js';
import { xiangqiRecordTreeAdapter, xiangqiTreeAdapter } from './xiangqi-tree-adapter.js';

/** Whole-game analysis source (variant-neutral; re-exported for the callers). */
export type { AnalysisSource as XiangqiAnalysisSource } from './tree-review.js';

/** Config for a standard-xiangqi review mount. */
export type XiangqiReviewConfig = TreeReviewConfig<
  XiangqiMove,
  XiangqiGameState,
  XiangqiBoardArrow
> & {
  /** Attach the opening-explorer underboard tab. Defaults to true. */
  openingExplorer?: boolean;
  /** Show the exact endgame table (chessdb.cn, via our server) inside the
   *  opening-explorer pane for covered positions. Defaults to on wherever the
   *  explorer is (analysis, game review, broadcast, study), as on lichess.
   *  Needs the explorer. */
  tablebasePanel?: boolean;
  /** The moves are a played record (a broadcast or archive game): replay past
   *  the draws an arbiter decides instead of stopping at the kernel's call. */
  record?: boolean;
};

/** Handle returned by mountXiangqiReview: snapshot the current tree to persist it. */
export type XiangqiReviewHandle = TreeReviewHandle;

const xiangqiPresentation: TreePresentation<
  XiangqiMove,
  XiangqiGameState,
  StandardXiangqiPlayerView,
  XiangqiColor,
  XiangqiBoardArrow,
  XiangqiBoardMarker
> = {
  adapter: xiangqiTreeAdapter,
  engine: {
    panelVariant: 'xiangqi',
    fen: standardXiangqiEngineFen,
    // Mate or stalemate: no search, and the bar fills for the side that moved.
    terminalWinner: xiangqiNoMoveWinner,
    formatPvMove: formatXiangqiEngineMove,
    formatPvLine: formatXiangqiEnginePvLine,
    engineArrowsFromLines,
    bestMoveArrow,
    threat: { fen: xiangqiThreatFen, arrowsFromLines: threatArrowsFromLines },
    // `!!` / `!` by the shared xiangqi rules. The server hands the whole-game PV
    // in our own square notation (same dialect as `best`), decoded to the first
    // token the rules engine cannot read.
    praiseMove: ({
      before,
      move,
      winBefore,
      winAfter,
      playedBest,
      pv,
      secondBestWin,
      winTwoPliesAgo,
      pvAfterCapture,
    }) => {
      if (before.status.type !== 'playing') return null;
      // An unreadable token TRUNCATES a line: every move after it would land on
      // the wrong position.
      const decodeLine = (line: readonly string[]): XiangqiMove[] => {
        const out: XiangqiMove[] = [];
        for (const uci of line) {
          const decoded = fsfUciToXiangqiSquares(uci);
          if (!decoded) break;
          out.push(decoded);
        }
        return out;
      };
      return classifyXiangqiMove({
        before,
        move,
        winBefore,
        winAfter,
        playedBest,
        pvAfter: decodeLine(pv),
        secondBestWin,
        winTwoPliesAgo,
        pvAfterCapture: pvAfterCapture.length ? decodeLine(pvAfterCapture) : null,
      }).glyph;
    },
    // Pikafish scores a perpetual-check repetition as "mate 1"; the kernel decides whether a
    // mate score is that rule (stored best/pv are in our square notation).
    ruleVerdict: ({ root, history, entry }) =>
      xiangqiRuleMate({ history, mate: entry.mate, pv: entry.pv, initialState: root }),
  },
  boardHostClassName: 'dxq-postgame__board xiangqi-live-board',
  boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
  defaultBoardAriaLabel: 'Xiangqi board',
  boardAspect: () => xiangqiBoardAspect(LIVE_BOARD_GEO),
  boardCols: 9,
  // The xiangqi board renders pieces as inline SVG, so a piece-set change needs a
  // re-render (the chess board picks up its set via CSS and does not).
  appearanceEvent: xiangqiAppearanceChangedEvent,
  // Notation display-mode changes relabel the whole tree (labels cache at node
  // creation; see xiangqi-tree-adapter.moveLabel).
  labelsEvent: xiangqiNotationChangedEvent,
  perspective: (flipped) => (flipped ? 'black' : 'red'),
  // Review plays BOTH sides: the interactive seat is the side to move.
  seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
  // Learn from your mistakes: the played mistake draws as a from→to arrow.
  retro: { moveSquares: (move) => ({ orig: move.from, dest: move.to }) },
  createBoard: (opts) =>
    createXiangqiInteractiveBoard({
      ...opts,
      checkSquare: (view) => standardXiangqiCheckedGeneral(view.board, view.status),
    }),
  animateMove: animateXiangqiBoardMove,
  shapeToArrow: (s: NodeShape): XiangqiBoardArrow => ({
    from: s.orig as XiangqiSquare,
    to: (s.dest ?? s.orig) as XiangqiSquare,
    className: `xq-arrow--draw xq-shape--${s.brush}`,
  }),
  shapeToMarker: (s: NodeShape): XiangqiBoardMarker => ({
    square: s.orig as XiangqiSquare,
    kind: 'circle',
    className: `xq-shape--${s.brush}`,
  }),
  seatCaptures: (host, view, rootView, owner) => {
    if (owner !== 'red' && owner !== 'black') return;
    fillCapturedPoolWith(
      host,
      capturedBetweenBoards(rootView.board, view.board),
      owner,
      xiangqiPieceGhostSvg,
    );
  },
  // The badge rides the square the piece landed on, so it reads as a verdict on
  // the move just played rather than on the point it came from.
  moveGlyphMarker: (move: XiangqiMove, glyph): XiangqiBoardMarker => ({
    square: move.to,
    kind: 'glyph',
    text: glyph.text,
    className: `xq-marker--${glyph.tone}`,
  }),
  // Opening/Middlegame/Endgame segmentation for the chart dividers + per-phase
  // accuracy (heuristic; see xiangqi-phases.ts).
  gamePhases: xiangqiGamePhases,
};

/** The engine FEN of `state` with the other side to move (#1284), for threat
 *  mode: what that side would play if it were its turn. Null when the side to
 *  move is in check, where passing the move would leave a general capturable. */
export function xiangqiThreatFen(state: XiangqiGameState): string | null {
  if (standardXiangqiCheckedGeneral(state.board, state.status)) return null;
  const fields = standardXiangqiEngineFen(state).split(' ');
  fields[1] = fields[1] === 'b' ? 'w' : 'b';
  return fields.join(' ');
}

export function mountXiangqiReview(
  root: HTMLElement,
  config: XiangqiReviewConfig,
): XiangqiReviewHandle {
  // Standard-xiangqi review surfaces get the opening explorer by default: the
  // corpus is keyed by position, so it is as useful on a played game as on the
  // analysis board. Default-on rather than opt-in so a NEW surface inherits it
  // instead of quietly missing it. Set `openingExplorer: false` to decline; no
  // surface does today (the study board did until 2026-08-26). The panel is
  // closed until the reader opens it from the book tool, so this costs nothing
  // on a surface where nobody looks.
  // The tablebase rides inside the explorer pane (lichess): same book button,
  // and a covered position shows the exact table instead of the book.
  const withTablebase = xiangqiTablebaseEnabled(config);
  const explorer =
    config.openingExplorer === false
      ? undefined
      : (config.explorer ?? xiangqiOpeningExplorer(withTablebase));
  // A record's event played on past a repetition our rules would have ended, so the moves
  // into a rule verdict go ungraded there; a game played here keeps its grades.
  const presentation = config.record
    ? { ...xiangqiPresentation, adapter: xiangqiRecordTreeAdapter, ruleVerdictsEnforced: false }
    : xiangqiPresentation;
  return mountTreeReview(root, presentation, { ...config, explorer });
}

/** The board preview for a hovered book or tablebase row: the standard hover
 *  arrow (review/hover-arrow.ts), inked by where the move came from. */
export function xiangqiHoverArrow(
  move: XiangqiMove | null,
  tone: HoverArrowTone | null,
): XiangqiBoardArrow | null {
  return move ? { from: move.from, to: move.to, ...hoverArrowStyle(tone ?? 'book') } : null;
}

/** The tablebase is on wherever the explorer is, unless a caller opts out. */
export function xiangqiTablebaseEnabled(config: { tablebasePanel?: boolean }): boolean {
  return config.tablebasePanel ?? true;
}

/** The shared explorer panel, typed to the xiangqi kernel state. */
function xiangqiOpeningExplorer(
  withTablebase: boolean,
): NonNullable<XiangqiReviewConfig['explorer']> {
  const explorer = createOpeningExplorer({
    settleMs: OPENING_EXPLORER_SETTLE_MS,
    ...(withTablebase ? { tablebase: createXiangqiTablebasePanel() } : {}),
  });
  return {
    el: explorer.el,
    setTruth: (truth) => explorer.setState(truth),
    setActive: (isActive) => explorer.setActive(isActive),
    onPlayMove: (handler) => explorer.onPlayMove(handler),
    onHoverMove: (handler) =>
      explorer.onHoverMove((move, tone) => handler(xiangqiHoverArrow(move, tone))),
  };
}

// Fairy-Stockfish xiangqi UCI back to our `from-to` notation for readable PV
// lines. FSF is 1-indexed like us, so this is a plain square split. Shared with
// the live broadcast engine panel, whose server lines use the same dialect.
export function formatXiangqiEngineMove(uci: string): string {
  const squares = fsfUciToXiangqiSquares(uci);
  return squares ? `${squares.from}-${squares.to}` : uci;
}

// The position an engine request starts from, kept for the next update: the
// panel repaints the same position several times a second while it searches.
let pvStartCache: { key: string; state: XiangqiGameState | null } | null = null;

function xiangqiPvStartState(position: EnginePvPosition): XiangqiGameState | null {
  const key = `${position.initialFen ?? ''}|${position.movesUci.join(' ')}`;
  if (pvStartCache?.key === key) return pvStartCache.state;
  let state: XiangqiGameState | null = position.initialFen
    ? (() => {
        const parsed = parseStandardXiangqiFen(position.initialFen, 'engine-pv');
        return parsed.ok ? parsed.state : null;
      })()
    : createInitialStandardXiangqiState('engine-pv');
  for (const uci of position.movesUci) {
    const squares = state ? fsfUciToXiangqiSquares(uci) : null;
    if (!state || !squares) {
      state = null;
      break;
    }
    const next = applyXiangqiRecordMove(state, squares);
    state = next === state ? null : next;
  }
  pvStartCache = { key, state };
  return state;
}

/** An engine PV in the reader's notation, numbered from the analysed
 *  position's ply (#1278). Null when the start position cannot be rebuilt,
 *  so the panel falls back to formatXiangqiEngineMove. */
export function formatXiangqiEnginePvLine(
  pvUci: readonly string[],
  position: EnginePvPosition,
): EnginePvLine | null {
  const start = xiangqiPvStartState(position);
  if (!start) return null;
  const moves: XiangqiMove[] = [];
  for (const uci of pvUci) {
    const squares = fsfUciToXiangqiSquares(uci);
    if (!squares) return null;
    moves.push(squares);
  }
  const blackToMove = start.status.type === 'playing' && start.status.turn === 'black';
  const startPly = (start.moveNumber - 1) * 2 + (blackToMove ? 1 : 0);
  return {
    startPly: Math.max(0, startPly),
    moves: formatXiangqiMoves(moves, currentXiangqiNotationStyle(), start),
  };
}
