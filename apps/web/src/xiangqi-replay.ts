// Lightweight client-side xiangqi game replay. One board, stepped through a
// move list by replaying through the rules kernel — no per-ply SVG is shipped,
// each position is rendered on demand. Reusable game viewer; first used by the
// Xiangqi Rules article to show a full historical game.

import {
  applyXiangqiRecordMove,
  createInitialXiangqiState,
  formatXiangqiMoves,
  parseJudgmentComment,
  parseStandardXiangqiFen,
  type XiangqiBoard,
  type XiangqiColor,
  type XiangqiGameState,
  type XiangqiMove,
  type XiangqiPiece,
  type XiangqiSquare,
} from '@mistboard/game';
import { track } from './analytics.js';
import type { ArticleLang } from './article-i18n.js';
import { articleAnalysisLoader } from './article-replay-analysis.js';
import { glideSvgPiece, pieceAnimationDurationMs } from './board-anim.js';
import { type MoveNumbering, moveNumberingFromPly, plyBeforeMove } from './review/game-tree.js';
import { animateMoveGlyphsOnLanding } from './review/move-glyph.js';
import './board-glyph-marker.css';
import './embed/embed-credit.css';
import {
  animateBoardLastMoveArrival,
  BOARD_LASTMOVE_OVER_GROUP_ATTRS,
  type BoardLastMoveLayer,
  boardLastMoveCellMarksSvg,
  boardLastMoveMarkersSvg,
  boardLastMoveOuterRadius,
  boardLastMovePiece,
} from './board-lastmove.js';
import { tokenPieceSize, xiangqiPieceCellBox, xiangqiPieceDrawSize } from './board-metrics.js';
import { readDisplayPreferences } from './display-preferences.js';
import { t } from './i18n/catalog.js';
import {
  pageArticleLang,
  type ReplayStepperCopy,
  replayStepperCopy,
} from './replay-stepper-copy.js';
import { seatDiscEl } from './seat-disc.js';
import { svgBoardArrow } from './svg-board-arrow.js';
import './variant-tenant/board-annotations.css';
import { GLYPH_SUFFIX_CLASS } from './study-chapter-annotations.js';
import { readStoredXiangqiPieceSet, xiangqiAppearanceChangedEvent } from './theme.js';
import {
  readStoredXiangqiBoardLayout,
  type XiangqiBoardLayout,
} from './xiangqi-appearance-storage.js';
import { LIVE_BOARD_SURFACE } from './xiangqi-board.js';
import {
  type XiangqiBoardGeometry,
  xiangqiBoardPoint,
  xiangqiBoardViewBox,
} from './xiangqi-board-geometry.js';
import {
  type XiangqiSurfaceConfig,
  xiangqiSurfaceCoords,
  xiangqiSurfaceGrid,
  xiangqiSurfacePalace,
  xiangqiSurfacePalaceBands,
  xiangqiSurfaceRiver,
  xiangqiSurfaceStartMarkers,
} from './xiangqi-board-surface.js';
import { xiangqiCoordLabels } from './xiangqi-coord-labels.js';
import { drawsCrossedSoldier } from './xiangqi-crossed-soldier.js';
import { currentXiangqiNotationStyle, xiangqiNotationChangedEvent } from './xiangqi-notation.js';
import { renderXiangqiPieceGlyphed, XIANGQI_PIECE_SETS } from './xiangqi-piece-sets.js';
import type { ReplayChartSource } from './xiangqi-replay-chart.js';
import { normalizeReplayMetadata, type XiangqiReplayMetadata } from './xiangqi-replay-metadata.js';
import { xiangqiDiagramRiverText } from './xiangqi-river-text.js';

// Geometry/colours mirror the static xiangqi diagrams in articles-data.ts so
// the replay board is visually identical to the rules diagrams.
const CELL = 31;
// The layout piece size the marks are tuned on; the piece itself is drawn larger,
// its outline spanning 98% of the point gap (2026-10-14).
const PIECE = tokenPieceSize(CELL);
const PIECE_DRAWN = xiangqiPieceDrawSize(CELL);
// The live board draws its judgment badge at r=13 / offset 21 on a 60px cell.
// Same proportions here so the badge sits in the same place relative to the
// piece; the markup and palette are the shared ones (board-glyph-marker.css).
const GLYPH_RADIUS = (13 / 60) * CELL;
const GLYPH_OFFSET = (21 / 60) * CELL;
// A drawn arrow's shaft width and start inset, as the review board draws them
// (9 and 12 on a 60-unit cell).
const ARROW_WIDTH = (9 / 60) * CELL;
const ARROW_START_INSET = (12 / 60) * CELL;

/**
 * The margin has to clear everything drawn around a piece on an EDGE
 * intersection, not just the piece. Three things reach past its centre:
 *
 *   the piece itself         PIECE_DRAWN / 2           16.0 at CELL 31
 *   the last-move band       outer edge                16.5 (widest rim)
 *   the judgment badge       offset + its own radius   17.6
 *
 * A previous version set this to 15 by reasoning only about the piece, which
 * clipped the ring on every edge move and cut the top off a `?!` badge on any
 * piece that reached the back rank. Derived rather than chosen, so adding a
 * fourth decoration that reaches further cannot silently crop it.
 */
const MARGIN = Math.ceil(
  Math.max(
    PIECE_DRAWN / 2,
    // The band hugs the drawn piece, so it reaches furthest on the set with the
    // widest rim; the reader can switch sets without a re-layout.
    ...XIANGQI_PIECE_SETS.map(({ id }) =>
      boardLastMoveOuterRadius(PIECE, boardLastMovePiece(PIECE_DRAWN, id)),
    ),
    GLYPH_OFFSET + GLYPH_RADIUS,
  ),
);
const GLYPH_CLASS: Record<string, string> = {
  '??': 'xq-marker--blunder',
  '?': 'xq-marker--mistake',
  '?!': 'xq-marker--inaccuracy',
  '!!': 'xq-marker--brilliant',
  // The shared palette calls this one --good; --great has no fill defined and
  // the badge renders as an empty disc.
  '!': 'xq-marker--good',
};
const RADIUS = 8;

/**
 * Engine annotation for one mainline ply (1-based). Produced by the postgame
 * analysis path and shaped by scripts/annotate-game.mjs, so an article never
 * hand-writes a judgment or a line.
 */
/** A line replacing a move, with at most one further level of replies. */
export type XiangqiReplayBranch = {
  /** ICCS from the position before the mainline ply (or reply's replaced move). */
  line: string;
  label?: string;
  lineEval?: string;
  note?: string;
  /** Alternatives to this line's move at a 1-based ply index. */
  replies?: Record<number, XiangqiReplayBranch[]>;
};

export type XiangqiReplayAnnotation = {
  /**
   * Judgment glyph. The negative classes come from analysis.ts; `!` and `!!`
   * come from the positive classifier (xiangqi-move-classification.ts) and only
   * appear on games run through it.
   */
  glyph?: '??' | '?' | '?!' | '!' | '!!';
  /** Eval AFTER the played move, Red POV, centipawns. */
  cp?: number | null;
  /** Mate distance after the played move, Red POV. */
  mate?: number | null;
  /**
   * What the engine wanted instead, from the position BEFORE this ply, as
   * space-separated ICCS tokens. Steppable: entering it replays the mainline
   * prefix and then this line.
   */
  line?: string;
  branches?: XiangqiReplayBranch[];
  /** Optional human note, shown under the line. Prose is ours, never lifted. */
  note?: string;
  /**
   * Tag on the branch, replacing "Better was". For a line that is not an
   * improvement but an alternative: a second mate, a transposition.
   */
  label?: string;
  /**
   * Assessment at the END of `line`, in the chess-literature symbols (+−, ±, ⩲,
   * =, ⩱, ∓, −+). Deliberately not derived from `cp`: that eval is the
   * position after the move actually PLAYED, one ply deep, while this is the
   * line's destination with best play from both sides. They answer different
   * questions and routinely disagree. Measured by scripts/champions-line-evals.mjs.
   */
  lineEval?: string;
  /** The study's own comment on the sideline (its first move's comment), when
   *  the author wrote one; the engine-generated specs carry none. */
  lineNote?: string;
  /** Assessment on the position after the played move itself (a study's NAG
   *  10-19 on a mainline node): the verdict a chapter's mainline plays out to. */
  assessment?: string;
};

export type XiangqiReplayAnnotations = {
  /** Keyed by 1-based mainline ply. */
  byPly: Record<number, XiangqiReplayAnnotation>;
};

export type XiangqiReplaySpec = {
  // Space-separated ICCS coordinate tokens (e.g. "h2e2 h9g7 ..."). ICCS ranks
  // are 0-9 with 0 = Red's back rank; engine ranks are 1-10, so rank + 1.
  iccs: string;
  /** Exact chart analysis budget; absent means the legacy 1M site pass. */
  analysisNodes?: number;
  /**
   * Position the line starts from, as a standard xiangqi FEN. Omitted means the
   * opening, which is right for a game record and wrong for everything else: a
   * study chapter, an endgame, a composed problem. A FEN that does not parse
   * falls back to the opening rather than rendering an empty board, and the
   * caller is expected to have validated it.
   *
   * The side to move comes from the FEN, so a line can begin with Black.
   */
  startFen?: string;
  red: string;
  black: string;
  event: string;
  /** Verified recorded header fields; absent values are never inferred. */
  metadata?: XiangqiReplayMetadata;
  // Optional standalone title, used when the record is a named study or manual
  // line rather than a game between two players. When set, the header reads
  // "<title> · <event>" instead of "<red> (Red) vs <black> (Black) · <event>".
  title?: string;
  perspective?: XiangqiColor;
  /**
   * A study chapter's drawn shapes, keyed by the mainline ply whose position
   * they sit on (0 = the root). The board-only embed (mountXiangqiReplayBoard)
   * draws them: an engine-annotated study puts the engine's move here as an
   * arrow on the position before each judged move.
   */
  shapes?: Record<number, { orig: string; dest?: string; brush: string }[]>;
  /**
   * Optional "play it from here" link, drawn as the card's last row so the
   * invitation belongs to the game it continues rather than sitting below the
   * figure as a separate button. Annotated cards only.
   */
  play?: { label: string; href: string };
  // Shown on the final ply (the records stop at the mating move, so the rules
  // kernel still reports "playing"; the result is supplied explicitly).
  resultText: string;
  /**
   * Optional engine annotations. Absent means this renders exactly as it always
   * has: a bare mainline stepper. Present adds a clickable move list with
   * judgment glyphs and steppable engine lines.
   */
  annotations?: XiangqiReplayAnnotations;
  /**
   * Mainline ply to open on (the position AFTER this many plies), so a page can
   * start a game at the moment it is about, with the reader's side to move,
   * instead of at the opening every time. 0 or absent is the opening; a value
   * past the end clamps to the final position. The stepper still walks the
   * whole game from there in either direction.
   */
  startPly?: number;
  /**
   * The game's board in the broadcast archive (`/broadcast/xiangqi/board/<id>`),
   * when it has one. Set, a "Full game analysis" link sits under the card: an
   * article board carries only the moves the page is about, and the board page
   * has the advantage chart and every move's verdict. Absent, no link.
   */
  boardId?: string;
};

/** Where an article board's analysis link points. */
export function broadcastBoardHref(boardId: string): string {
  return `/broadcast/xiangqi/board/${encodeURIComponent(boardId)}`;
}

/** Where a board's advantage chart comes from: the broadcast archive when the
 *  spec names a board, else a precomputed file for this exact record, else none. */
function replayChartSource(spec: XiangqiReplaySpec): ReplayChartSource | null {
  if (spec.boardId) return { boardId: spec.boardId };
  const load = articleAnalysisLoader(spec);
  return load ? { load } : null;
}

/** Board ids as the broadcast archive mints them: lowercase words joined by
 *  single hyphens. A spec's `boardId` is checked against this in tests. */
export const BROADCAST_BOARD_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type XiangqiReplayController = { destroy: () => void };

/** One setting for every article board's eval graph, kept across visits.
 *  Absent means shown, the default; only "hidden" is ever written. */
export const EVAL_GRAPH_STORAGE_KEY = 'mistboard.articleEvalGraph';
/** Fired on window when the setting changes; detail `{ hidden: boolean }`. */
export const evalGraphChangedEvent = 'mistboard:eval-graph-changed';

/** Whether the reader hid the eval graph. Storage that throws (private mode,
 *  blocked site data) reads as the default: shown. */
export function readEvalGraphHidden(): boolean {
  try {
    return window.localStorage.getItem(EVAL_GRAPH_STORAGE_KEY) === 'hidden';
  } catch {
    return false;
  }
}

/** Save the setting and tell every board on the page. The boards follow even
 *  when storage refuses the write; only the next visit forgets it then. */
export function writeEvalGraphHidden(hidden: boolean): void {
  try {
    if (hidden) window.localStorage.setItem(EVAL_GRAPH_STORAGE_KEY, 'hidden');
    else window.localStorage.removeItem(EVAL_GRAPH_STORAGE_KEY);
  } catch {
    // Not persisted; the page still follows.
  }
  window.dispatchEvent(new CustomEvent(evalGraphChangedEvent, { detail: { hidden } }));
}

// The square grid opens the river as a band, a fifth of a cell like the live
// board's (12 on its 60-unit cell). Coordinates get the same fifth as a gutter.
const RIVER_GAP = Math.round(CELL / 5);
const COORD_GUTTER = Math.round(CELL / 5);
// The square grid's outer cells end half a cell from the edge points, which
// leaves MARGIN - CELL / 2 of board beyond them. It is kept, so the badge and
// ring on an edge piece clear the edge on this layout too.
const CELL_PAD = MARGIN - CELL / 2;

/**
 * How this board is drawn right now: the perspective plus the reader's Square
 * grid and Coordinates settings (#558), resolved once per render so the
 * surface, pieces, markers and glide all place on the same geometry. The board
 * used to be intersection-only with its own grid, so those settings, and Start
 * markers, never reached an article replay or an embedded study board.
 */
type ReplayBoard = {
  perspective: XiangqiColor;
  layout: XiangqiBoardLayout;
  coords: boolean;
  surface: XiangqiSurfaceConfig;
};

function replayBoard(perspective: XiangqiColor): ReplayBoard {
  const layout = readStoredXiangqiBoardLayout();
  const coords = readDisplayPreferences().boardCoordinates;
  const gutter = coords ? COORD_GUTTER : 0;
  const geo: XiangqiBoardGeometry = {
    fileCount: 9,
    rankCount: 10,
    cell: CELL,
    margin: MARGIN,
    riverGap: layout === 'cell' ? RIVER_GAP : 0,
    coordGutter: layout === 'cell' ? CELL_PAD + gutter : gutter,
  };
  // The intersection board keeps the diagrams' own river caption (gridSvg), so
  // it reads the same as the static boards beside it in an article.
  return { perspective, layout, coords, surface: { ...LIVE_BOARD_SURFACE, geo, riverText: false } };
}

/**
 * Every point on this board goes through the shared geometry, so flipping is the
 * same 180 degree rotation the live, study and broadcast boards draw. This file
 * kept its own copy of the maths, which mirrored only the rank: the shared one
 * got the file fix on 2026-08-27 and this copy did not, so a flipped article
 * board left a1 on the reader's left, against the Chinese notation beside it.
 */
function pointXY(file: number, rank: number, board: ReplayBoard): { x: number; y: number } {
  return xiangqiBoardPoint(file, rank, board.perspective, board.layout, board.surface.geo);
}

function coord(square: XiangqiSquare): { file: number; rank: number } {
  return { file: 'abcdefghi'.indexOf(square[0]!), rank: Number(square.slice(1)) };
}

/** The shared board surface (xiangqi-board-surface.ts) in the diagrams' colours. */
function gridSvg(board: ReplayBoard): string {
  const { perspective, layout, surface } = board;
  const { cell, margin } = surface.geo;
  const vb = xiangqiBoardViewBox(layout, surface.geo);
  const parts: string[] = [
    `<rect x="${vb.minX}" y="${vb.minY}" width="${vb.width}" height="${vb.height}" rx="${RADIUS}" class="xq-diagram-bg"/>`,
    xiangqiSurfaceGrid({ ...surface, cornerRadius: RADIUS }, layout),
    xiangqiSurfaceStartMarkers(surface, perspective, layout),
  ];
  if (layout === 'cell') {
    parts.push(
      xiangqiSurfacePalaceBands(surface, perspective, layout),
      xiangqiSurfaceRiver(surface, perspective, layout),
    );
  } else {
    parts.push(
      `<g class="xq-diagram-line" stroke-width="1">${xiangqiSurfacePalace(surface, perspective, layout)}</g>`,
      xiangqiDiagramRiverText(margin + 4 * cell, margin + 4.5 * cell + 1, cell),
    );
  }
  if (board.coords) {
    const labels = xiangqiCoordLabels(currentXiangqiNotationStyle(), 9, 10);
    parts.push(
      `<g aria-hidden="true" pointer-events="none">${xiangqiSurfaceCoords(surface, perspective, layout, labels)}</g>`,
    );
  }
  return parts.join('');
}

function piecesSvg(pieces: XiangqiBoard, board: ReplayBoard): string {
  return Object.entries(pieces)
    .map(([sq, piece]) => {
      if (!piece) return '';
      const { file, rank } = coord(sq as XiangqiSquare);
      const { x, y } = pointXY(file, rank, board);
      const pieceSvg = renderXiangqiPieceGlyphed(
        piece as XiangqiPiece,
        readStoredXiangqiPieceSet(),
        {
          x: x - PIECE_DRAWN / 2,
          y: y - PIECE_DRAWN / 2,
          size: PIECE_DRAWN,
          shape: board.layout === 'cell' ? 'square' : 'disc',
          crossed: drawsCrossedSoldier(piece as XiangqiPiece, rank),
        },
      );
      // A keyed slot per piece, the live board's shape (xiangqi-board.ts), so a
      // one-ply step can find the piece that moved and glide it.
      return `<g class="xq-piece-slot" data-piece-square="${sq}">${pieceSvg}</g>`;
    })
    .join('');
}

function boardSvg(
  pieces: XiangqiBoard,
  lastMove: XiangqiMove | undefined,
  board: ReplayBoard,
  _key: number,
  glyph?: string,
  shapes: readonly { orig: string; dest?: string; brush: string }[] = [],
): string {
  const vb = xiangqiBoardViewBox(board.layout, board.surface.geo);
  // The site marks a last move with an origin wash and a destination ring
  // (board-lastmove.ts, shared by every live board). This widget used to draw
  // its own green arrow, which made an article embed look like a different
  // product from the game page. The origin wash sits under the pieces, the
  // destination ring over them (the pieces cover it otherwise).
  const body = [
    gridSvg(board),
    lastMove ? lastMoveSvg(lastMove, board, 'under') : '',
    piecesSvg(pieces, board),
    lastMove
      ? `<g ${BOARD_LASTMOVE_OVER_GROUP_ATTRS}>${lastMoveSvg(lastMove, board, 'over')}</g>`
      : '',
    // Over the pieces: the badge annotates the piece that just arrived, so it
    // has to sit on top of it rather than under.
    lastMove && glyph ? glyphMarkerSvg(lastMove, glyph, board) : '',
    // A study's drawn arrows, in the review board's classes so the brush
    // colours match (review/xiangqi-review.ts shapeToArrow).
    shapes.map((shape) => shapeArrowSvg(shape, board)).join(''),
  ].join('');
  // xq-surface scopes the shared surface's styles (xiangqi-board-surface.css).
  return `<svg class="xq-article-svg xq-surface xq-surface--${board.layout}" data-xq-layout="single" data-xiangqi-layout="${board.layout}" style="--xq-svg-width: ${vb.width}px" viewBox="${vb.minX} ${vb.minY} ${vb.width} ${vb.height}" role="img" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
}

/**
 * Glide the piece of a one-ply step, called right after the innerHTML swap that
 * drew the final position: forward slides the piece now on `move.to` in from
 * `move.from`; `reverse` (a back step) slides the piece now on `move.from` back
 * from `move.to`. Every other change (a jump, entering or leaving a line, a
 * flip) repaints instantly. Honours the piece-animation preference and reduced
 * motion through pieceAnimationDurationMs.
 */
function glideReplayMove(
  frame: HTMLElement,
  move: XiangqiMove,
  board: ReplayBoard,
  reverse: boolean,
): void {
  const duration = pieceAnimationDurationMs();
  if (duration <= 0) return;
  const settle = reverse ? move.from : move.to;
  const origin = reverse ? move.to : move.from;
  const slot = frame.querySelector(`[data-piece-square="${settle}"]`);
  if (!slot) return;
  const o = coord(origin);
  const s = coord(settle);
  const from = pointXY(o.file, o.rank, board);
  const to = pointXY(s.file, s.rank, board);
  glideSvgPiece(slot, from.x - to.x, from.y - to.y, duration);
  if (from.x !== to.x || from.y !== to.y) animateMoveGlyphsOnLanding(frame, duration);
  // Forward only: a back step draws the PRIOR move's markers somewhere else, so
  // neither would track this glide. The gold band rides on the piece; the
  // judgment badge fades in after the piece lands.
  if (!reverse) {
    animateBoardLastMoveArrival(frame, from, to, duration);
  }
}

function lastMoveSvg(move: XiangqiMove, board: ReplayBoard, layer: BoardLastMoveLayer): string {
  const from = coord(move.from);
  const to = coord(move.to);
  const ends = {
    from: pointXY(from.file, from.rank, board),
    to: pointXY(to.file, to.rank, board),
  };
  // The square grid gets its own marks (board-lastmove.ts), traced on the piece drawn.
  if (board.layout === 'cell') {
    return boardLastMoveCellMarksSvg(ends, board.surface.geo.cell, layer, {
      size: xiangqiPieceCellBox(PIECE_DRAWN),
      set: readStoredXiangqiPieceSet(),
    });
  }
  return boardLastMoveMarkersSvg(
    ends,
    PIECE,
    layer,
    boardLastMovePiece(PIECE_DRAWN, readStoredXiangqiPieceSet()),
  );
}

/** The judgment badge, pinned to the destination of the move just played. */
const SHAPE_SQUARE = /^[a-i](?:10|[1-9])$/;
function shapeArrowSvg(
  shape: { orig: string; dest?: string; brush: string },
  board: ReplayBoard,
): string {
  if (!shape.dest || shape.dest === shape.orig) return '';
  if (!SHAPE_SQUARE.test(shape.orig) || !SHAPE_SQUARE.test(shape.dest)) return '';
  const from = coord(shape.orig as XiangqiSquare);
  const to = coord(shape.dest as XiangqiSquare);
  return svgBoardArrow(
    { className: `xq-arrow--draw xq-shape--${shape.brush.replace(/[^a-z-]/gi, '')}` },
    pointXY(from.file, from.rank, board),
    pointXY(to.file, to.rank, board),
    // svgBoardArrow's defaults are in the review board's units (a 60-unit
    // cell). This board's cell is CELL, so scale them, or the shaft and head
    // come out about twice the review board's size.
    {
      baseClassName: 'xq-arrow',
      defaultWidth: ARROW_WIDTH,
      startInset: ARROW_START_INSET,
    },
  );
}

function glyphMarkerSvg(move: XiangqiMove, glyph: string, board: ReplayBoard): string {
  const kind = GLYPH_CLASS[glyph];
  if (!kind) return '';
  const to = coord(move.to);
  const at = pointXY(to.file, to.rank, board);
  // Screen-space offset, so the badge keeps the same corner when the board flips.
  const cx = at.x + GLYPH_OFFSET;
  const cy = at.y - GLYPH_OFFSET;
  return (
    `<g class="xq-marker xq-marker--glyph ${kind}">` +
    `<circle class="xq-marker__disc" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${GLYPH_RADIUS.toFixed(1)}"/>` +
    `<text class="xq-marker__label" x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="middle" ` +
    `dominant-baseline="central" font-size="${(GLYPH_RADIUS * 1.15).toFixed(1)}">${glyph}</text>` +
    '</g>'
  );
}

function iccsToMove(tok: string): XiangqiMove {
  const conv = (c: string) => `${c[0]}${Number(c[1]) + 1}` as XiangqiSquare;
  return { from: conv(tok.slice(0, 2)), to: conv(tok.slice(2, 4)) };
}

type XiangqiReplayLine = {
  moves: XiangqiMove[];
  /** One position per ply, `states[0]` the start. */
  states: XiangqiGameState[];
  startState: XiangqiGameState;
  firstMover: XiangqiColor;
  /** Plies before the start position, as its own move number counts them
   *  (#1307): 0 from the opening, 1 for a black-first line at move 1 ("1... ,
   *  2."), 28 for a red-to-move FEN at move 15. Printed numbers only; every
   *  parity check keeps the line's own ply. */
  plyOffset: number;
  total: number;
  /** First refused ply (1-based), or null when the whole line replayed. */
  refusedPly: number | null;
};

/**
 * Replay once; cache every position so stepping is instant.
 *
 * Resuming past an arbiter-adjudicated draw is what makes a tournament record
 * replayable at all. Xiangqi's repetition and progress-clock draws are claimed
 * by a player or called by an arbiter, not automatic, so records run straight
 * past them: a 2015 world championship game shuffled a horse and a cannon for
 * eight plies, our kernel called the threefold at ply 200, and every position
 * after that froze. The notation under the board stayed right, because
 * formatXiangqiMoves already resumes; the board did not, so half the engine
 * lines pointed at a position that no longer moved.
 *
 * Only the two reasons a human decides, from the kernel's own set. Checkmate
 * and stalemate stay terminal, because no ruleset plays on through those.
 */
function replayLine(spec: XiangqiReplaySpec): XiangqiReplayLine {
  const tokens = spec.iccs
    .trim()
    .split(/\s+/)
    .filter((t) => /^[a-i]\d[a-i]\d$/.test(t));
  const moves = tokens.map(iccsToMove);
  const parsedStart = spec.startFen ? parseStandardXiangqiFen(spec.startFen, 'xq-replay') : null;
  const startState: XiangqiGameState =
    parsedStart?.ok === true ? parsedStart.state : createInitialXiangqiState('xq-replay');
  // Red opens a game, but not a chapter set from a FEN. Every ply-parity
  // decision counts from here rather than assuming Red is odd: the move
  // numbers and the Red/Black columns.
  const firstMover: XiangqiColor =
    startState.status.type === 'playing' ? startState.status.turn : 'red';
  const plyOffset = plyBeforeMove(startState.moveNumber, firstMover === 'black');
  const states: XiangqiGameState[] = [startState];
  let refusedPly: number | null = null;
  for (const [index, move] of moves.entries()) {
    const state = states[states.length - 1]!;
    const next = applyXiangqiRecordMove(state, move);
    if (next === state) {
      refusedPly = index + 1;
      break;
    }
    states.push(next);
  }
  const total = states.length - 1;
  return {
    moves: moves.slice(0, total),
    states,
    startState,
    firstMover,
    plyOffset,
    total,
    refusedPly,
  };
}

/**
 * The result a line's own last position settles, as a PGN tag: '1-0' when Red
 * has mated (or left Black no legal move, 困毙), '0-1' for Black, '' when the
 * line stops short of an ending. A composition chapter carries no result tag,
 * so without this its embed showed no result under a line that ends in mate.
 */
export function resultFromFinalPosition(spec: XiangqiReplaySpec): '1-0' | '0-1' | '' {
  // Record replay can pass Mistboard's draw rules and still recognize a
  // terminal board. A refused move leaves the legal prefix visible, but
  // supplies no inferred result for an incomplete or variant-specific line.
  const { states, refusedPly } = replayLine(spec);
  if (refusedPly !== null) return '';
  const last = states[states.length - 1]!;
  if (last.status.type !== 'finished' || !('winner' in last.status)) return '';
  if (last.status.winner === 'red') return '1-0';
  if (last.status.winner === 'black') return '0-1';
  return '';
}

export type XiangqiReplayMountOptions = { lang?: ArticleLang };

/** "Red wins" for a PGN-style result tag; nothing for an unfinished `*`; the
 *  tag itself for a spelling this does not know. */
export function xiangqiResultLabel(resultText: string, copy: ReplayStepperCopy): string {
  const tag = resultText.trim();
  if (tag === '*' || tag === '') return '';
  if (tag === '1-0') return copy.wins(copy.first);
  if (tag === '0-1') return copy.wins(copy.second);
  if (tag === '1/2-1/2' || tag === '½-½') return copy.draw;
  return tag;
}

export function mountXiangqiReplay(
  host: HTMLElement,
  spec: XiangqiReplaySpec,
  options: XiangqiReplayMountOptions = {},
): XiangqiReplayController {
  const copy = replayStepperCopy(options.lang, 'xiangqi');
  let perspective: XiangqiColor = spec.perspective ?? 'red';
  const { moves, states, startState, firstMover, plyOffset, total } = replayLine(spec);

  host.classList.add('xq-replay', 'stepper');
  host.tabIndex = 0;

  const header = document.createElement('div');
  header.className = 'xq-replay-header';
  const eventHeader = document.createElement('div');
  eventHeader.className = 'xq-replay-header-event';
  eventHeader.textContent = spec.title
    ? `${spec.title} · ${spec.event}`
    : `${spec.red}${copy.firstRole} vs ${spec.black}${copy.secondRole} · ${spec.event}`;
  header.append(eventHeader);
  if (spec.metadata !== undefined) {
    // One quiet line under the event: round, date, time control, source. A
    // value the record does not carry is left out rather than printed as "not
    // recorded", and nothing folds open: a disclosure that pushed the board
    // down read as part of the page moving.
    const metadata = normalizeReplayMetadata(spec.metadata);
    const locale = options.lang ?? 'en';
    const line = document.createElement('div');
    line.className = 'xq-replay-metadata';
    const parts: (string | HTMLElement)[] = [];
    // Translate notation only when the source explicitly records both units.
    // Preserve the raw source fields in the spec, and never infer a control.
    const roundNumber = metadata.round?.match(/^第(\d+)[轮輪]$/)?.[1];
    if (roundNumber) {
      parts.push(t('articles.replay.roundN', { n: Number(roundNumber) }, locale));
    } else if (metadata.round) {
      parts.push(`${t('articles.replay.round', {}, locale)} ${metadata.round}`);
    }
    const day = metadata.date?.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (day) {
      parts.push(
        // Day-month order, as the article prose writes dates.
        new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : locale, {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        }).format(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]))),
      );
    } else if (metadata.date) {
      parts.push(metadata.date);
    }
    const control = metadata.timeControl?.match(/^(\d{1,3})分[＋+](\d{1,3})秒$/);
    if (control) {
      parts.push(
        t(
          'articles.replay.timeIncrement',
          { minutes: Number(control[1]), seconds: Number(control[2]) },
          locale,
        ),
      );
    } else if (metadata.timeControl) {
      parts.push(metadata.timeControl);
    }
    if (metadata.source?.label) {
      if (metadata.source.url) {
        const link = document.createElement('a');
        link.href = metadata.source.url;
        link.textContent = metadata.source.label;
        link.rel = 'noopener noreferrer';
        parts.push(link);
      } else {
        parts.push(metadata.source.label);
      }
    }
    parts.forEach((part, i) => {
      if (i > 0) line.append(' · ');
      line.append(part);
    });
    if (parts.length) {
      header.classList.add('xq-replay-header--metadata');
      header.append(line);
    }
  }

  const frame = document.createElement('div');
  frame.className = 'raw-svg-stepper-frame raw-svg-stepper-frame-xq';

  const controls = document.createElement('div');
  controls.className = 'stepper-controls';
  // Drawn, not typed. The media glyphs (U+23EE/U+23ED) and the arrows
  // (U+2190/U+2192) resolve from different fallback fonts, so as text they
  // never match in weight or optical size, and on some platforms the media
  // pair renders as a colour emoji.
  const ICON: Record<'first' | 'prev' | 'next' | 'last', string> = {
    first: '<rect x="3.4" y="4" width="1.7" height="8" rx="0.7"/><path d="M12.6 4.3v7.4L6.5 8z"/>',
    prev: '<path d="M11 4.3v7.4L4.9 8z"/>',
    next: '<path d="M5 4.3v7.4L11.1 8z"/>',
    last: '<rect x="10.9" y="4" width="1.7" height="8" rx="0.7"/><path d="M3.4 4.3v7.4L9.5 8z"/>',
  };
  const mkButton = (icon: keyof typeof ICON, aria: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'stepper-button';
    b.setAttribute('aria-label', aria);
    b.innerHTML =
      `<svg class="stepper-icon" viewBox="0 0 16 16" width="16" height="16" ` +
      `aria-hidden="true" focusable="false" fill="currentColor">${ICON[icon]}</svg>`;
    return b;
  };
  const first = mkButton('first', copy.firstMove);
  const prev = mkButton('prev', copy.previousMove);
  prev.classList.add('stepper-button-prev');

  // A three-control bar: back, a menu, forward. Jump-to-start and jump-to-end
  // are rare next to stepping, so they move into the menu rather than taking a
  // quarter of the bar each; nothing is lost, and the two controls a reader
  // actually uses get twice the target.
  const menuButton = document.createElement('button');
  menuButton.type = 'button';
  menuButton.className = 'stepper-button stepper-button-menu';
  menuButton.setAttribute('aria-haspopup', 'true');
  menuButton.setAttribute('aria-expanded', 'false');
  menuButton.setAttribute('aria-label', copy.moreActions);
  menuButton.innerHTML =
    '<svg class="stepper-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" ' +
    'focusable="false" fill="currentColor"><circle cx="8" cy="3.2" r="1.5"/>' +
    '<circle cx="8" cy="8" r="1.5"/><circle cx="8" cy="12.8" r="1.5"/></svg>';

  const menu = document.createElement('div');
  menu.className = 'xq-replay-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');

  const menuItem = (label: string, onSelect: () => void) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'xq-replay-menu-item';
    item.setAttribute('role', 'menuitem');
    item.textContent = label;
    item.addEventListener('click', () => {
      closeMenu();
      onSelect();
    });
    menu.append(item);
    return item;
  };

  function closeMenu(): void {
    menu.hidden = true;
    menuButton.setAttribute('aria-expanded', 'false');
  }
  function toggleMenu(): void {
    const open = menu.hidden;
    menu.hidden = !open;
    menuButton.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector<HTMLElement>('.xq-replay-menu-item')?.focus();
  }
  menuButton.addEventListener('click', toggleMenu);
  const counter = document.createElement('span');
  counter.className = 'stepper-counter';
  const next = mkButton('next', copy.nextMove);
  next.classList.add('stepper-button-next');
  const last = mkButton('last', copy.lastMove);
  if (spec.annotations) controls.append(prev, menuButton, next);
  else controls.append(first, prev, counter, next, last);

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.className = 'xq-replay-slider';
  slider.min = '0';
  slider.max = String(total);
  slider.step = '1';
  slider.setAttribute('aria-label', copy.sliderLabel);

  const narrative = document.createElement('div');
  narrative.className = 'stepper-narrative';

  // The annotated surface is additive: without annotations this renders exactly
  // as it always has, and none of the following nodes are attached.
  const annotated = spec.annotations;
  const moveList = document.createElement('ol');
  moveList.className = 'xq-replay-moves';

  const resultFoot = document.createElement('div');
  resultFoot.className = 'xq-replay-result';

  // The game's advantage chart, for a board whose game is in the broadcast
  // archive or has a precomputed analysis file (see xiangqi-replay-chart.ts).
  // The slot is placed now at the chart's full height, so a chart arriving later
  // moves nothing on the page; it is dropped again if the game turns out to have
  // no stored analysis, or one that does not match the record. Without
  // IntersectionObserver there is no lazy load, so there is no slot either.
  // A reader who hid the graph (the menu's "Hide eval graph", one setting for
  // every article board) gets no slot and no fetch: the card is its old height.
  const chartSource = replayChartSource(spec);
  let chartSlot: HTMLElement | null = null;
  if (chartSource && typeof IntersectionObserver === 'function') {
    chartSlot = document.createElement('div');
    chartSlot.className = 'xq-replay-chart';
  }
  /** The game has no stored analysis (or it did not match): never shown again. */
  let chartGone = false;
  let graphHidden = readEvalGraphHidden();
  const chartShown = (): boolean => chartSlot !== null && !chartGone && !graphHidden;
  /** Put the slot in the card, or take it out, to match chartShown(). */
  let placeChartSlot: () => void = () => {};
  let graphToggle: HTMLButtonElement | null = null;

  if (annotated) {
    // Study layout, built as ONE card rather than a board next to a bordered
    // box: seat bars top and bottom of the board the way a game page shows
    // them, the move tree flush against it behind a divider, and a single
    // control bar across the bottom. The plain stepper keeps its untouched
    // single-column stack.
    host.classList.add('xq-replay-annotated');

    // The names live in the seat bars now, so the line above the card carries
    // only the event; repeating the players there read as a caption on a card
    // that already names them.
    eventHeader.textContent = spec.title ? `${spec.title} · ${spec.event}` : spec.event;

    const seat = (name: string, side: 'red' | 'black') => {
      const el = document.createElement('div');
      el.className = `xq-replay-seat xq-replay-seat--${side}`;
      const dot = seatDiscEl(side, 'xq-replay-seat-dot');
      const label = document.createElement('span');
      label.className = 'xq-replay-seat-name';
      label.textContent = name;
      // No RED/BLACK text: the dot already says it, and so does the board two
      // pixels below. The word was a third statement of the same fact.
      el.append(dot, label);
      return el;
    };
    // Bottom seat is whoever the board is oriented for; the other sits on top.
    const bottomSide = perspective === 'black' ? 'black' : 'red';
    const topSide = bottomSide === 'red' ? 'black' : 'red';
    const nameOf = (side: 'red' | 'black') => (side === 'red' ? spec.red : spec.black);

    const boardCol = document.createElement('div');
    boardCol.className = 'xq-replay-board-col';
    // No scrubber and no ply counter here: the move list is the position
    // indicator and it is clickable, so both were a second, worse copy of it.
    counter.remove();
    controls.classList.add('stepper-controls-compact');
    const controlWrap = document.createElement('div');
    controlWrap.className = 'xq-replay-controls-wrap';
    controlWrap.append(controls, menu);
    const seatTop = seat(nameOf(topSide), topSide);
    const seatBottom = seat(nameOf(bottomSide), bottomSide);
    // The chart sits between the board and the control bar, so the bar stays
    // the card's bottom edge, level with the result foot beside it.
    let flipped = false;
    // An explicit re-order of the whole column, for a flip and for the graph
    // coming or going. Shuffling two nodes around each other left the control
    // bar above the board.
    placeChartSlot = () => {
      const slot = chartShown() && chartSlot ? [chartSlot] : [];
      boardCol.replaceChildren(
        flipped ? seatBottom : seatTop,
        frame,
        flipped ? seatTop : seatBottom,
        ...slot,
        controlWrap,
      );
    };
    placeChartSlot();

    // Registered here, where the column's parts are in scope. The callbacks run
    // later, and goto/render are hoisted function declarations, so referring to
    // them before their definitions is fine.
    menuItem(copy.flipBoard, () => {
      perspective = perspective === 'red' ? 'black' : 'red';
      flipped = !flipped;
      placeChartSlot();
      render();
    });
    menuItem(copy.backToStart, () => gotoMainline(0));
    menuItem(copy.jumpToEnd, () => gotoMainline(total));
    if (chartSlot) {
      // Writes the one shared setting; every board on the page (this one
      // included) follows through the change event, so the label is set there.
      graphToggle = menuItem('', () => writeEvalGraphHidden(!graphHidden));
      graphToggle.classList.add('xq-replay-menu-item--graph');
      graphToggle.textContent = graphHidden ? copy.showEvalGraph : copy.hideEvalGraph;
    }
    const moveCol = document.createElement('div');
    moveCol.className = 'xq-replay-move-col';
    // The move panel is taken out of flow (see the CSS) so a 180-ply list
    // cannot set the card's height; the board column does. This wrapper is what
    // gets positioned, so the list, the engine line, and the result still stack
    // normally inside it.
    const moveInner = document.createElement('div');
    moveInner.className = 'xq-replay-move-inner';
    // The result is a fixed foot under the scrolling list, the height of the
    // control bar beside it, so the two rules line up across the card: the
    // embed card's shape (embed-card.ts). It used to be the last item in the
    // scroller (9dff04c7); Brian, 2026-09-25, wanted it pinned and level.
    moveInner.append(moveList, resultFoot);
    moveCol.append(moveInner);
    const grid = document.createElement('div');
    grid.className = 'xq-replay-grid';
    grid.append(boardCol, moveCol);
    if (spec.play) {
      const play = document.createElement('a');
      play.className = 'xq-replay-play';
      play.href = spec.play.href;
      const icon = document.createElement('span');
      icon.className = 'xq-replay-play-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '▶';
      play.append(icon, spec.play.label);
      grid.append(play);
    }
    host.append(header, grid);
  } else {
    host.append(header, frame, controls, slider, narrative);
    placeChartSlot = () => {
      if (!chartSlot) return;
      if (chartShown()) {
        if (!chartSlot.isConnected) frame.after(chartSlot);
      } else {
        chartSlot.remove();
      }
    };
    placeChartSlot();
  }

  // The embed card's credit line, in the same place and the same type: under
  // the card, centred, muted until hovered (embed/embed-credit.css).
  if (spec.boardId) {
    const analysisLink = document.createElement('a');
    analysisLink.className = 'embed-credit xq-replay-analysis-link';
    analysisLink.href = broadcastBoardHref(spec.boardId);
    analysisLink.textContent = copy.fullAnalysis;
    host.append(analysisLink);
  }

  let index = Math.max(0, Math.min(total, Math.floor(spec.startPly ?? 0)));
  /**
   * When set, the board is showing the engine's line instead of the game: the
   * mainline up to `atPly - 1`, then `moves` up to `cursor`. Mainline `index`
   * is left untouched so leaving a variation lands exactly where it started.
   */
  let variation: {
    atPly: number;
    moves: XiangqiMove[];
    cursor: number;
    segments?: { id: string; start: number; end: number }[];
    branch?: OpenBranch;
  } | null = null;
  const expandedReplies = new Set<string>();

  type Segment = { id: string; start: number; end: number };
  /** The tree branch a variation walks: enough to find its replies again. */
  type OpenBranch = {
    data: XiangqiReplayBranch;
    id: string;
    prefix: XiangqiMove[];
    ancestors: Segment[];
    depth: number;
  };

  function annotationAt(ply: number): XiangqiReplayAnnotation | undefined {
    return annotated?.byPly[ply];
  }

  // WXF is the notation English xiangqi material actually uses, and it is short
  // enough for a move column. formatXiangqiMoves replays from the line's own
  // start, so a variation is formatted as prefix+line with the prefix sliced
  // back off — no mid-game state to thread, and an illegal line cannot be
  // notated into something that looks real. Passing the start position is what
  // keeps an endgame chapter in real notation: from the opening, its first move
  // is illegal and every label silently degrades to coordinates.
  // Move labels follow the reader's notation setting, the same preference the
  // review pages use. Recomputed (not cached across changes) because the
  // variation labels are derived from the mainline prefix and would otherwise
  // keep the old style after a switch.
  let mainlineLabels: string[] = [];
  let variationLabels = new Map<number, string[]>();
  /**
   * A tree branch's legal moves, labels and result, keyed by ply and branch id.
   * They depend only on the record and the notation style, yet rebuilding them
   * replays the game from its start for every branch: on a 120-ply game with a
   * dozen branches that was ~120ms per step, felt as lag on every move.
   */
  let branchCache = new Map<
    string,
    { line: XiangqiMove[]; labels: string[]; result: string | null }
  >();

  function relabel(): void {
    branchCache = new Map();
    mainlineLabels = annotated
      ? formatXiangqiMoves(moves, currentXiangqiNotationStyle(), startState)
      : [];
    variationLabels = new Map<number, string[]>();
  }

  function parseLine(ply: number): XiangqiMove[] {
    const raw = annotationAt(ply)?.line;
    if (!raw) return [];
    const parsed = raw
      .trim()
      .split(/\s+/)
      .filter((t) => /^[a-i]\d[a-i]\d$/.test(t))
      .map(iccsToMove);
    // Truncate at the first move the rules reject rather than carrying it.
    //
    // The same adjudicated-draw resume the mainline needs, for the same reason:
    // an engine line out of a repetition-heavy endgame repeats too, and without
    // this it is cut to its first move. In the 2015 world final every ply from
    // 248 on re-triggers the threefold, so two twenty-move lines rendered as
    // one move each.
    let state = states[ply - 1]!;
    const legal: XiangqiMove[] = [];
    for (const mv of parsed) {
      const next = applyXiangqiRecordMove(state, mv);
      if (next === state) break;
      legal.push(mv);
      state = next;
    }
    return legal;
  }

  /** "1-0" or "0-1" when the line ends the game with a winner, else null.
   *  Record replay retains mate/stalemate while allowing source draw rules. */
  function lineResult(ply: number, line: XiangqiMove[]): string | null {
    let state = states[ply - 1]!;
    for (const mv of line) {
      const next = applyXiangqiRecordMove(state, mv);
      if (next === state) return null;
      state = next;
    }
    if (state.status.type !== 'finished' || !state.status.winner) return null;
    return state.status.winner === 'red' ? '1-0' : '0-1';
  }

  function labelsForLine(ply: number, line: XiangqiMove[]): string[] {
    const cached = variationLabels.get(ply);
    if (cached) return cached;
    const prefix = moves.slice(0, ply - 1);
    const all = formatXiangqiMoves(
      [...prefix, ...line],
      currentXiangqiNotationStyle(),
      startState,
    ).slice(prefix.length);
    variationLabels.set(ply, all);
    return all;
  }

  function evalText(a: XiangqiReplayAnnotation | undefined): string {
    if (!a) return '';
    if (a.mate != null) return `#${a.mate}`;
    if (a.cp == null) return '';
    const pawns = a.cp / 100;
    return `${pawns >= 0 ? '+' : ''}${pawns.toFixed(2)}`;
  }

  function leaveVariation(): void {
    if (!variation) return;
    variation = null;
    render();
  }

  // Board state for the current view. A variation replays from the position the
  // judged move was played in, so an illegal token (a stale line against a
  // corrected record) truncates rather than throwing.
  function viewState(): { board: XiangqiBoard; lastMove: XiangqiMove | undefined; key: number } {
    if (!variation) {
      return {
        board: states[index]!.board,
        lastMove: index > 0 ? moves[index - 1] : undefined,
        key: index,
      };
    }
    let state = states[variation.atPly - 1]!;
    let last: XiangqiMove | undefined;
    for (let i = 0; i < variation.cursor; i += 1) {
      const mv = variation.moves[i]!;
      const next = applyXiangqiRecordMove(state, mv);
      if (next === state) break;
      state = next;
      last = mv;
    }
    return { board: state.board, lastMove: last, key: 1000 + variation.cursor };
  }
  /**
   * Set when a click on a move should leave the keyboard usable. renderMoveList
   * replaces every button, so the one the reader clicked is detached mid-render
   * and focus falls to <body>; the arrow handler is bound to `host` and stops
   * receiving anything. This is an explicit intent flag rather than a read of
   * document.activeElement because clicking a button focuses it in Chrome but
   * not in Safari, so sniffing focus would have fixed the bug in one browser
   * and left it in the other.
   */
  let takeFocusAfterRender = false;

  function moveButton(
    label: string,
    opts: { current: boolean; glyph?: string; onClick: () => void; title?: string },
  ): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'xq-replay-move-button';
    if (opts.current) b.classList.add('is-current');
    if (opts.title) b.title = opts.title;
    const text = document.createElement('span');
    text.className = 'xq-replay-move-t';
    text.textContent = label;
    b.appendChild(text);
    if (opts.glyph) {
      const g = document.createElement('span');
      const kind = opts.glyph === '??' ? 'blunder' : opts.glyph === '?' ? 'mistake' : 'inaccuracy';
      g.className = `xq-replay-glyph xq-replay-glyph-${kind}`;
      g.textContent = opts.glyph;
      b.appendChild(g);
    }
    b.addEventListener('click', () => {
      takeFocusAfterRender = true;
      opts.onClick();
    });
    return b;
  }

  /** Render one tree path; all moves are validated from their actual parent. */
  function branchLine(
    ply: number,
    data: XiangqiReplayBranch,
    id: string,
    prefix: XiangqiMove[],
  ): { line: XiangqiMove[]; labels: string[]; result: string | null } {
    const cacheKey = `${ply}|${id}`;
    let cached = branchCache.get(cacheKey);
    if (!cached) {
      let state = states[ply - 1]!;
      for (const move of prefix) state = applyXiangqiRecordMove(state, move);
      const parsed: XiangqiMove[] = [];
      for (const token of data.line.trim().split(/\s+/)) {
        if (!/^[a-i]\d[a-i]\d$/.test(token)) break;
        const move = iccsToMove(token);
        const next = applyXiangqiRecordMove(state, move);
        if (next === state) break;
        parsed.push(move);
        state = next;
      }
      const fullPath = [...prefix, ...parsed];
      cached = {
        line: parsed,
        labels: parsed.length
          ? formatXiangqiMoves(
              [...moves.slice(0, ply - 1), ...fullPath],
              currentXiangqiNotationStyle(),
              startState,
            ).slice(ply - 1 + prefix.length)
          : [],
        result: parsed.length ? lineResult(ply, fullPath) : null,
      };
      branchCache.set(cacheKey, cached);
    }
    return cached;
  }

  function renderTreeBranch(
    ply: number,
    data: XiangqiReplayBranch,
    id: string,
    prefix: XiangqiMove[] = [],
    ancestors: { id: string; start: number; end: number }[] = [],
    depth = 1,
  ): HTMLElement | null {
    const cached = branchLine(ply, data, id, prefix);
    const { line, labels } = cached;
    if (!line.length) return null;
    const path = [...prefix, ...line];
    const row = document.createElement('div');
    row.className = `xq-replay-branch xq-replay-tree-branch xq-replay-tree-depth-${depth}`;
    row.dataset.branchId = id;
    const tag = document.createElement('span');
    tag.className = 'xq-replay-branch-tag';
    tag.textContent = data.label ?? t('review.article.variation', {}, options.lang ?? 'en');
    row.append(tag);
    const segments = [...ancestors, { id, start: prefix.length + 1, end: path.length }];
    const active = variation?.segments?.find(
      (segment) =>
        variation && variation.cursor >= segment.start && variation.cursor <= segment.end,
    );
    if (variation?.atPly === ply && active?.id === id) row.classList.add('is-active');
    const replies =
      depth === 1
        ? Object.entries(data.replies ?? {}).filter(
            ([key]) =>
              Number.isInteger(Number(key)) && Number(key) >= 1 && Number(key) <= line.length,
          )
        : [];
    const count = replies.reduce((sum, [, children]) => sum + children.length, 0);
    const collapsed = window.innerWidth <= 480 && !expandedReplies.has(id);
    if (count && window.innerWidth <= 480) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'xq-replay-replies-toggle';
      toggle.textContent = `${collapsed ? '+' : '−'}${count}`;
      toggle.setAttribute(
        'aria-label',
        t(
          collapsed ? 'review.article.showReplies' : 'review.article.hideReplies',
          { count },
          options.lang ?? 'en',
        ),
      );
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.addEventListener('click', () => {
        if (collapsed) expandedReplies.add(id);
        else expandedReplies.delete(id);
        render();
        moveList
          .querySelector<HTMLElement>(`[data-branch-id="${id}"] .xq-replay-replies-toggle`)
          ?.focus({ preventScroll: true });
      });
      row.append(toggle);
    }
    line.forEach((_move, i) => {
      const absolutePly = ply + prefix.length + i + plyOffset;
      if (i === 0 || absolutePly % 2 === 1) {
        const number = document.createElement('span');
        number.className = 'xq-replay-move-n';
        number.textContent = `${Math.ceil(absolutePly / 2)}${absolutePly % 2 === 1 ? '.' : '…'}`;
        row.append(number);
      }
      row.append(
        moveButton(labels[i] ?? '', {
          current:
            variation?.atPly === ply &&
            active?.id === id &&
            variation.cursor === prefix.length + i + 1,
          onClick: () => {
            reportEngagement();
            variation = {
              atPly: ply,
              moves: path,
              cursor: prefix.length + i + 1,
              segments,
              branch: { data, id, prefix, ancestors, depth },
            };
            render();
          },
        }),
      );
      for (const [key, children] of replies) {
        if (Number(key) !== i + 1) continue;
        children.forEach((child, childIndex) => {
          const childPrefix = [...prefix, ...line.slice(0, i)];
          const childAncestors = [
            ...ancestors,
            { id, start: prefix.length + 1, end: prefix.length + i },
          ];
          const childRow = renderTreeBranch(
            ply,
            child,
            `${id}-${key}-${childIndex}`,
            childPrefix,
            childAncestors,
            depth + 1,
          );
          if (childRow) {
            childRow.hidden = collapsed;
            row.append(childRow);
          }
        });
      }
    });
    const result = cached.result;
    if (result || data.lineEval) {
      const verdict = document.createElement('span');
      verdict.className = 'xq-replay-branch-eval';
      verdict.textContent = result ?? data.lineEval ?? '';
      row.append(verdict);
    }
    if (data.note) {
      const note = document.createElement('span');
      note.className = 'xq-replay-branch-note';
      note.textContent = data.note;
      row.append(note);
    }
    return row;
  }

  // The move tree: mainline in numbered pairs, and a judged move's engine line
  // rendered INLINE directly beneath the row it belongs to, the way a study
  // shows a variation.
  function renderMoveList(): void {
    if (!annotated) return;
    moveList.replaceChildren();
    for (let ply = 1; ply <= total; ply += 1) {
      // Odd plies belong to whoever opened the line, which is not always Red.
      const isRed = (ply % 2 === 1) === (firstMover === 'red');
      let row: HTMLElement;
      if (isRed) {
        row = document.createElement('div');
        row.className = 'xq-replay-row';
        const n = document.createElement('span');
        n.className = 'xq-replay-move-n';
        n.textContent = `${Math.ceil((ply + plyOffset) / 2)}.`;
        row.appendChild(n);
        moveList.appendChild(row);
      } else {
        row = moveList.lastElementChild as HTMLElement;
        // A line inserted after Red's move means Black's move needs a new row.
        if (!row?.classList.contains('xq-replay-row') || row.children.length > 2) {
          row = document.createElement('div');
          // A sideline between the pair splits the move number across two rows, so
          // Black's move has to land in Black's column rather than sliding into the
          // empty Red slot beside it.
          row.className = 'xq-replay-row xq-replay-row-black';
          const n = document.createElement('span');
          n.className = 'xq-replay-move-n';
          n.textContent = `${Math.ceil((ply + plyOffset) / 2)}\u2026`;
          row.appendChild(n);
          moveList.appendChild(row);
        }
      }
      const a = annotationAt(ply);
      row.appendChild(
        moveButton(mainlineLabels[ply - 1] ?? '', {
          current: !variation && ply === index,
          glyph: a?.glyph,
          title: judgmentTitle(a),
          onClick: () => gotoMainline(ply),
        }),
      );

      if (a?.branches) {
        a.branches.forEach((branch, branchIndex) => {
          const branchRow = renderTreeBranch(ply, branch, `${ply}-${branchIndex}`);
          if (branchRow) moveList.append(branchRow);
        });
        continue;
      }
      const line = a?.line ? parseLine(ply) : [];
      if (line.length === 0) continue;
      const labels = labelsForLine(ply, line);
      const branch = document.createElement('div');
      branch.className = 'xq-replay-branch';
      const tag = document.createElement('span');
      tag.className = 'xq-replay-branch-tag';
      // "engine" named the source; this names the thing, which is what a reader
      // needs. An author can name it outright (a second answer that is not
      // better, only different); otherwise the played move's mark decides.
      tag.textContent = branchTag(a, copy);
      branch.appendChild(tag);
      // A line replacing a Black move starts mid-pair, so it opens the way a
      // score sheet does: the move number, then an ellipsis standing in for
      // Red's move, rather than a bare move with no number at all.
      if (!isRed) {
        const lead = document.createElement('span');
        lead.className = 'xq-replay-move-n';
        lead.textContent = `${Math.ceil((ply + plyOffset) / 2)}\u2026`;
        branch.appendChild(lead);
      }
      line.forEach((_mv, i) => {
        // Number the line from the move it replaces so it reads like a score.
        const movesIn = isRed ? i : i + 1;
        if (movesIn % 2 === 0) {
          const n = document.createElement('span');
          n.className = 'xq-replay-move-n';
          const num = Math.ceil((ply + plyOffset) / 2) + Math.floor(movesIn / 2);
          n.textContent = `${num}.`;
          branch.appendChild(n);
        }
        branch.appendChild(
          moveButton(labels[i] ?? '', {
            current: !variation?.segments && variation?.atPly === ply && variation.cursor === i + 1,
            onClick: () => {
              variation = { atPly: ply, moves: line, cursor: i + 1 };
              render();
            },
          }),
        );
      });
      // The line's verdict, where a reader's eye already is: at its end. A line
      // that mates on the board is a finished game and gets the result; an
      // assessment symbol is for a line that stops short of one.
      const result = lineResult(ply, line);
      if (result || a?.lineEval) {
        const verdict = document.createElement('span');
        verdict.className = 'xq-replay-branch-eval';
        verdict.textContent = result ?? a?.lineEval ?? '';
        branch.appendChild(verdict);
      }
      moveList.appendChild(branch);
    }
  }

  /**
   * Our own analysis writes judged-move notes to a fixed template. This used to
   * be rendered as a card under the move list, which restated the glyph already
   * on the move, pointed at a line already drawn beside it, and appeared and
   * disappeared as the reader stepped, shoving the list around. The one thing
   * only it carried was the numbers, so those move onto the move itself.
   *
   * The shape is `parseJudgmentComment` in @mistboard/game, not a pattern of our
   * own. This file used to carry its own copy, which required the eval to be a
   * single token: every `eval mate in 4 after` note therefore failed to match and
   * fell through to the branch below, printing the whole English sentence after a
   * Chinese label on five moves of the champions article.
   */

  /** Hover text for a judged move: the judgment, the cost, and the eval. */
  function judgmentTitle(a: XiangqiReplayAnnotation | undefined): string | undefined {
    if (!a?.glyph) return undefined;
    const label = copy.judgment[a.glyph as keyof typeof copy.judgment] ?? '';
    const machine = a.note ? parseJudgmentComment(a.note) : null;
    if (!machine) {
      // Prose we did not generate (the positive classifier writes its own).
      // It is English and stays English: it is authored text with no
      // translation, and a Chinese label in front of an English sentence reads
      // worse than leaving the pair alone.
      const note = a.note?.replace(/^(great|brilliant):\s*/i, '');
      return [label, note].filter(Boolean).join(': ');
    }
    const evaluation = evalText(a) || machine.evalText;
    return [
      label,
      copy.winChanceGivenUp(String(machine.lost)),
      evaluation ? `${copy.evalPrefix} ${evaluation}` : '',
    ]
      .filter(Boolean)
      .join(' \u00b7 ');
  }

  function render(glide?: { move: XiangqiMove; reverse: boolean }): void {
    forkPanel = null;
    const view = viewState();
    // Only the mainline carries a verdict; a position inside an engine line is
    // not a move anyone played.
    const playedGlyph = !variation && index > 0 ? annotationAt(index)?.glyph : undefined;
    const board = replayBoard(perspective);
    frame.innerHTML = boardSvg(view.board, view.lastMove, board, view.key, playedGlyph);
    if (glide) glideReplayMove(frame, glide.move, board, glide.reverse);
    if (counter.isConnected) counter.textContent = index === 0 ? copy.start : `${index} / ${total}`;
    // While a sideline is open the controls walk the LINE, so their enabled
    // state has to come from the line's cursor. Reading the mainline index here
    // meant entering a line from ply 0 left prev disabled, and stepping back
    // out is one of only two ways to leave a line.
    const line = variation;
    // Disabling the control the reader is CURRENTLY on hands focus back to the
    // document, and the arrow keys are bound to `host`, so they go dead exactly
    // when someone clicks their way to the last move and then wants to step
    // back. Remember what was focused, and catch it below if it just went away.
    const wasFocused = document.activeElement;
    // The move list is rebuilt below, so a focused move button is about to be
    // detached: the first arrow press after clicking a move worked and every
    // later one scrolled the page.
    const focusInMoveList = wasFocused !== null && moveList.contains(wasFocused);
    if (line) {
      first.disabled = false;
      prev.disabled = false;
      next.disabled = line.cursor >= line.moves.length;
      last.disabled = line.cursor >= line.moves.length;
    } else {
      first.disabled = index === 0;
      prev.disabled = index === 0;
      next.disabled = index === total;
      last.disabled = index === total;
    }
    if (
      wasFocused instanceof HTMLButtonElement &&
      wasFocused.disabled &&
      host.contains(wasFocused)
    ) {
      // preventScroll: the widget can be taller than the viewport, and yanking
      // the page to it on every step at the end of a game is worse than the bug.
      host.focus({ preventScroll: true });
    }
    if (slider.isConnected) slider.value = String(index);
    if (variation) {
      narrative.textContent = `Engine line, ${variation.cursor} of ${variation.moves.length}`;
    } else if (index === 0) {
      // A chapter set from a Black-to-move FEN opens with Black; the intro and
      // the mover attribution below follow the FEN, not the game's convention.
      narrative.textContent = firstMover === 'red' ? copy.intro : copy.introSecond;
    } else if (index === total) {
      narrative.textContent = spec.resultText;
    } else {
      const mv = moves[index - 1]!;
      const mover = (index % 2 === 1) === (firstMover === 'red') ? copy.first : copy.second;
      narrative.textContent = `${copy.movePrefix(Math.ceil(index / 2))} · ${mover}: ${mv.from}–${mv.to}`;
    }
    // The card always shows the result, the way a game page does; the running
    // narrative line is the plain stepper's job.
    resultFoot.textContent = xiangqiResultLabel(spec.resultText, copy) || spec.resultText;
    // Inside an engine line the cursor stays on the game move the line hangs off.
    chart?.setPly(index);
    renderMoveList();
    if (takeFocusAfterRender || (focusInMoveList && !wasFocused?.isConnected)) {
      takeFocusAfterRender = false;
      // Prefer the move now being shown, so the reader keeps a visible anchor;
      // `host` is the fallback at ply zero, where no move is current. Either
      // way the arrow handler, which is bound to `host`, is back in range.
      const current = moveList.querySelector<HTMLElement>('.xq-replay-move-button.is-current');
      (current ?? host).focus({ preventScroll: true });
    }
    scrollCurrentIntoView();
  }

  /**
   * Keep the played move visible in the move column. Long games scroll the list
   * well past the viewport, and a highlight you have to hunt for is the same as
   * no highlight. `block: 'nearest'` so an already-visible move does not jerk
   * the list, and the scroll is confined to the list element rather than the
   * page: scrollIntoView on a nested scroller will happily drag the whole
   * article to it otherwise.
   */
  function scrollCurrentIntoView(): void {
    const current = moveList.querySelector<HTMLElement>('.xq-replay-move-button.is-current');
    if (!current) return;
    const listBox = moveList.getBoundingClientRect();
    const box = current.getBoundingClientRect();
    if (box.top >= listBox.top && box.bottom <= listBox.bottom) return;
    const delta =
      box.top < listBox.top ? box.top - listBox.top - 8 : box.bottom - listBox.bottom + 8;
    moveList.scrollTop += delta;
  }

  // Fires once per mounted board. Stepping a move is the signal that a reader
  // actually engaged with an embed rather than scrolling past it; firing per
  // step would be high volume and answer the same question no better.
  let engagementReported = false;
  function reportEngagement(): void {
    if (engagementReported) return;
    engagementReported = true;
    track('article_replay_engaged', {
      slug: document.querySelector('[data-article-slug]')?.getAttribute('data-article-slug') ?? '',
      event: spec.event,
      annotated: Boolean(annotated),
    });
  }

  function goto(target: number): void {
    reportEngagement();
    // Stepping while a line is open walks the LINE, not the game; the mainline
    // cursor is preserved so leaving the line lands where it was entered.
    if (variation) {
      const step = target > index ? 1 : -1;
      const next = variation.cursor + step;
      if (next < 1) {
        leaveVariation();
        return;
      }
      const from = variation.cursor;
      variation.cursor = Math.min(variation.moves.length, next);
      if (variation.cursor === from) return;
      // One step inside the line: forward plays line move `cursor`, back
      // un-plays the move the cursor was on.
      const forward = variation.cursor > from;
      const move = variation.moves[(forward ? variation.cursor : from) - 1];
      render(move ? { move, reverse: !forward } : undefined);
      return;
    }
    const clamped = Math.max(0, Math.min(total, target));
    if (clamped !== index) {
      const from = index;
      index = clamped;
      render(oneStep(from, clamped));
    }
  }

  /** The glide for a mainline move from ply `from` to ply `to`, if it is one step. */
  function oneStep(from: number, to: number): { move: XiangqiMove; reverse: boolean } | undefined {
    if (Math.abs(to - from) !== 1) return undefined;
    const forward = to > from;
    const move = moves[(forward ? to : from) - 1];
    return move ? { move, reverse: !forward } : undefined;
  }
  /**
   * Put the board on a mainline ply, leaving any line that is open.
   *
   * Not `variation = null; goto(target)`, which is what the exits used to do:
   * goto repaints only when `index` moves, and opening a line leaves `index`
   * sitting on the move the line hangs off. Clicking that move to get back to
   * the game therefore cleared the variation and painted nothing, so the board
   * stayed in the sideline and the move read as a dead button. The two exits a
   * reader has are stepping off the head of the line and clicking a mainline
   * move; the second has to work for the move that owns the line too, which is
   * the one they are most likely to click.
   */
  function gotoMainline(target: number): void {
    reportEngagement();
    const wasInLine = variation !== null;
    variation = null;
    const clamped = Math.max(0, Math.min(total, target));
    const moved = clamped !== index;
    const from = index;
    index = clamped;
    // Leaving a line repaints the mainline instantly: the board jumps from the
    // line's position, which no single mainline move connects to.
    if (moved || wasInLine) render(wasInLine ? undefined : oneStep(from, clamped));
  }

  // --- Fork chooser ---------------------------------------------------------
  // Stepping forward onto a move that has alternatives asks which way to go
  // before anything moves: the game's move first, then each variation. Only the
  // forward step asks; clicking a move in the list, the slider and the jumps go
  // where they point.
  type ForkChoice = { label: string; tag: string; mark?: string; pick: () => void };
  let forkPly = 0;
  let forkPanel: HTMLElement | null = null;
  // The option the reader last moved to; Next picks it. Kept apart from
  // document focus because pressing the Next button moves focus onto it.
  let forkAt = 0;

  function enterBranch(ply: number, open: OpenBranch): void {
    const { line } = branchLine(ply, open.data, open.id, open.prefix);
    if (!line.length) return;
    const path = [...open.prefix, ...line];
    variation = {
      atPly: ply,
      moves: path,
      cursor: open.prefix.length + 1,
      segments: [
        ...open.ancestors,
        { id: open.id, start: open.prefix.length + 1, end: path.length },
      ],
      branch: open,
    };
    render({ move: path[open.prefix.length]!, reverse: false });
  }

  function forkChoices(): ForkChoice[] {
    const lang = options.lang ?? 'en';
    const variationTag = t('review.article.variation', {}, lang);
    const choices: ForkChoice[] = [];
    if (!variation) {
      const ply = index + 1;
      if (ply > total) return [];
      const a = annotationAt(ply);
      if (a?.branches?.length) {
        a.branches.forEach((data, branchIndex) => {
          const open = { data, id: `${ply}-${branchIndex}`, prefix: [], ancestors: [], depth: 1 };
          const { line, labels, result } = branchLine(ply, data, open.id, []);
          if (line.length) {
            choices.push({
              label: labels[0] ?? '',
              tag: data.label ?? variationTag,
              mark: result ?? data.lineEval,
              pick: () => enterBranch(ply, open),
            });
          }
        });
      } else if (a?.line) {
        const line = parseLine(ply);
        if (line.length) {
          choices.push({
            label: labelsForLine(ply, line)[0] ?? '',
            tag: branchTag(a, copy),
            mark: lineResult(ply, line) ?? a.lineEval,
            pick: () => {
              variation = { atPly: ply, moves: line, cursor: 1 };
              render({ move: line[0]!, reverse: false });
            },
          });
        }
      }
      if (!choices.length) return [];
      forkPly = ply;
      return [
        {
          label: mainlineLabels[ply - 1] ?? '',
          tag: t('review.mainLine', {}, lang),
          mark: a?.glyph,
          pick: () => goto(ply),
        },
        ...choices,
      ];
    }
    // Inside a first-level branch: its replies replace the branch's next move.
    const open = variation.branch;
    if (open?.depth !== 1 || !open.data.replies) return [];
    const atPly = variation.atPly;
    const key = variation.cursor - open.prefix.length + 1;
    const { line, labels, result } = branchLine(atPly, open.data, open.id, open.prefix);
    if (key < 2 || key > line.length) return [];
    (open.data.replies[key] ?? []).forEach((child, childIndex) => {
      const childOpen: OpenBranch = {
        data: child,
        id: `${open.id}-${key}-${childIndex}`,
        prefix: [...open.prefix, ...line.slice(0, key - 1)],
        ancestors: [
          ...open.ancestors,
          { id: open.id, start: open.prefix.length + 1, end: open.prefix.length + key - 1 },
        ],
        depth: 2,
      };
      const reply = branchLine(atPly, child, childOpen.id, childOpen.prefix);
      if (reply.line.length) {
        choices.push({
          label: reply.labels[0] ?? '',
          tag: child.label ?? variationTag,
          mark: reply.result ?? child.lineEval,
          pick: () => enterBranch(atPly, childOpen),
        });
      }
    });
    if (!choices.length) return [];
    forkPly = atPly + open.prefix.length + key - 1;
    return [
      {
        label: labels[key - 1] ?? '',
        tag: open.data.label ?? variationTag,
        mark: result ?? open.data.lineEval,
        pick: () => goto(index + 1),
      },
      ...choices,
    ];
  }

  function closeFork(refocus = false): void {
    if (!forkPanel) return;
    forkPanel.remove();
    forkPanel = null;
    if (refocus) host.focus({ preventScroll: true });
  }

  function openFork(choices: ForkChoice[]): void {
    closeFork();
    const lang = options.lang ?? 'en';
    const panel = document.createElement('div');
    panel.className = 'xq-replay-fork';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', t('review.chooseLine', {}, lang));
    const title = document.createElement('div');
    title.className = 'xq-replay-fork-title';
    title.textContent = t('review.chooseLine', {}, lang);
    const n = document.createElement('span');
    n.className = 'xq-replay-fork-n';
    // Odd plies belong to whoever moved first; a Black-first record numbers
    // its first move 1… and Red's reply 2., as the move list does.
    const redMoves = (forkPly % 2 === 1) === (firstMover === 'red');
    const number = Math.ceil((forkPly + plyOffset) / 2);
    n.textContent = `${number}${redMoves ? '.' : '…'}`;
    title.prepend(n, ' ');
    panel.append(title);
    choices.forEach((choice, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `xq-replay-fork-option${i === 0 ? ' is-main' : ''}`;
      const move = document.createElement('span');
      move.className = 'xq-replay-fork-move';
      move.textContent = choice.label;
      if (choice.mark) {
        const mark = document.createElement('span');
        const glyph =
          choice.mark === '??'
            ? 'blunder'
            : choice.mark === '?'
              ? 'mistake'
              : choice.mark === '?!'
                ? 'inaccuracy'
                : null;
        mark.className = glyph ? `xq-replay-glyph xq-replay-glyph-${glyph}` : 'xq-replay-fork-mark';
        mark.textContent = choice.mark;
        move.append(' ', mark);
      }
      const tag = document.createElement('span');
      tag.className = 'xq-replay-fork-tag';
      tag.textContent = choice.tag;
      button.append(move, tag);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        closeFork();
        takeFocusAfterRender = true;
        choice.pick();
      });
      button.addEventListener('focus', () => {
        forkAt = i;
      });
      panel.append(button);
    });
    frame.append(panel);
    forkPanel = panel;
    forkAt = 0;
    panel.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }

  /** Arrow keys inside the open chooser: up/down move, right picks, left/Escape close. */
  function forkKey(e: KeyboardEvent): boolean {
    if (!forkPanel) return false;
    const buttons = [...forkPanel.querySelectorAll<HTMLButtonElement>('button')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      buttons[(forkAt + step + buttons.length) % buttons.length]?.focus({ preventScroll: true });
    } else if (e.key === 'ArrowRight') {
      buttons[forkAt]?.click();
    } else if (e.key === 'ArrowLeft' || e.key === 'Escape') {
      closeFork(true);
    } else {
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  function stepForward(): void {
    if (forkPanel) {
      forkPanel.querySelectorAll<HTMLButtonElement>('button')[forkAt]?.click();
      return;
    }
    const choices = annotated ? forkChoices() : [];
    if (choices.length > 1) openFork(choices);
    else goto(index + 1);
  }

  const onFirst = () => goto(0);
  const onPrev = () => goto(index - 1);
  const onNext = () => stepForward();
  const onLast = () => goto(total);
  const onSlider = () => goto(Number(slider.value));
  first.addEventListener('click', onFirst);
  prev.addEventListener('click', onPrev);
  next.addEventListener('click', onNext);
  last.addEventListener('click', onLast);
  slider.addEventListener('input', onSlider);
  const onKey = (e: KeyboardEvent) => {
    if (forkKey(e)) return;
    if (e.key === 'ArrowLeft') {
      onPrev();
      e.preventDefault();
    } else if (e.key === 'ArrowRight') {
      onNext();
      e.preventDefault();
    }
  };
  host.addEventListener('keydown', onKey);
  const onDocPointer = (event: MouseEvent) => {
    const hit = event.target as Node | null;
    if (forkPanel && hit && !forkPanel.contains(hit) && !next.contains(hit)) closeFork();
    if (menu.hidden) return;
    const target = event.target as Node | null;
    if (target && (menu.contains(target) || menuButton.contains(target))) return;
    closeMenu();
  };
  const onDocKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !menu.hidden) {
      closeMenu();
      menuButton.focus({ preventScroll: true });
    }
  };
  document.addEventListener('click', onDocPointer);
  document.addEventListener('keydown', onDocKey);
  // Piece set is inline glyphs, so re-render the current ply when the picker
  // changes (board + fog react through CSS, like the static diagrams).
  const onAppearance = () => render();
  window.addEventListener(xiangqiAppearanceChangedEvent, onAppearance);
  // Notation is a display preference like the piece set: relabel and repaint.
  const onNotation = () => {
    relabel();
    render();
  };
  window.addEventListener(xiangqiNotationChangedEvent, onNotation);
  const onResize = () => render();
  window.addEventListener('resize', onResize);

  // --- Advantage chart (lazy) ----------------------------------------------
  let chart: { setPly(ply: number): void } | null = null;
  let chartJumpReported = false;
  let destroyed = false;
  let chartObserver: IntersectionObserver | null = null;

  /** "12. h2e2" / "12\u2026 h9g7", numbered the way the move list numbers its rows. */
  // The annotated card already holds the mainline in the reader's notation; the
  // plain stepper does not, so the chart formats its own, per notation style.
  let chartLabels: { style: string; labels: string[] } | null = null;
  const chartMoveLabel = (ply: number): string | null => {
    if (ply < 1 || ply > total) return null;
    let labels = mainlineLabels;
    if (labels.length === 0) {
      const style = currentXiangqiNotationStyle();
      if (chartLabels?.style !== style) {
        chartLabels = { style, labels: formatXiangqiMoves(moves, style, startState) };
      }
      labels = chartLabels.labels;
    }
    const isFirst = (ply % 2 === 1) === (firstMover === 'red');
    const n = Math.ceil((ply + plyOffset) / 2);
    return `${n}${isFirst ? '.' : '\u2026'} ${labels[ply - 1] ?? ''}`;
  };

  async function loadChart(source: ReplayChartSource, slot: HTMLElement): Promise<void> {
    const mod = await import('./xiangqi-replay-chart.js');
    const analysis = await mod.loadReplayChartAnalysis(source, total);
    if (destroyed) return;
    if (!analysis) {
      // No stored analysis: give the reserved height back, for good.
      dropChart();
      return;
    }
    const drawn = mod.createReplayAdvantageChart(analysis, {
      states,
      moveLabel: chartMoveLabel,
      ariaLabel: copy.advantageChart,
      phaseLabels: copy.phases,
      onJump: (ply) => {
        if (!chartJumpReported) {
          chartJumpReported = true;
          track('article_replay_chart_jump', {
            slug:
              document.querySelector('[data-article-slug]')?.getAttribute('data-article-slug') ??
              '',
            event: spec.event,
          });
        }
        gotoMainline(ply);
      },
    });
    slot.replaceChildren(drawn.el);
    slot.classList.add('is-loaded');
    chart = drawn;
    drawn.setPly(index);
  }

  /** No chart for this game: the slot leaves the card and never comes back. */
  function dropChart(): void {
    chartGone = true;
    placeChartSlot();
  }

  /** Watch for the board nearing the viewport, if the graph is wanted and has
   *  not been fetched yet. Fetched once, within 600px of the screen. */
  let chartRequested = false;
  function watchChart(): void {
    const slot = chartSlot;
    const source = chartSource;
    if (!slot || !source || chartRequested || chartObserver || !chartShown()) return;
    chartObserver = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        chartObserver?.disconnect();
        chartObserver = null;
        chartRequested = true;
        loadChart(source, slot).catch(() => {
          if (!destroyed) dropChart();
        });
      },
      { rootMargin: '600px 0px' },
    );
    chartObserver.observe(host);
  }

  // The shared show/hide setting. Every board on the page hears the change,
  // including the one whose menu made it.
  const onEvalGraphChanged = (event: Event): void => {
    const hidden = (event as CustomEvent<{ hidden: boolean }>).detail?.hidden;
    if (typeof hidden !== 'boolean' || hidden === graphHidden) return;
    graphHidden = hidden;
    if (graphToggle) graphToggle.textContent = hidden ? copy.showEvalGraph : copy.hideEvalGraph;
    if (hidden) {
      // Not fetched yet: stop watching, so a hidden graph is never fetched.
      chartObserver?.disconnect();
      chartObserver = null;
    }
    placeChartSlot();
    if (!hidden) {
      chart?.setPly(index);
      watchChart();
    }
  };
  if (chartSlot) window.addEventListener(evalGraphChangedEvent, onEvalGraphChanged);
  watchChart();

  relabel();
  render();

  return {
    destroy(): void {
      destroyed = true;
      chartObserver?.disconnect();
      window.removeEventListener(evalGraphChangedEvent, onEvalGraphChanged);
      first.removeEventListener('click', onFirst);
      prev.removeEventListener('click', onPrev);
      next.removeEventListener('click', onNext);
      last.removeEventListener('click', onLast);
      slider.removeEventListener('input', onSlider);
      host.removeEventListener('keydown', onKey);
      window.removeEventListener(xiangqiAppearanceChangedEvent, onAppearance);
      window.removeEventListener(xiangqiNotationChangedEvent, onNotation);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('click', onDocPointer);
      document.removeEventListener('keydown', onDocKey);
      host.replaceChildren();
      host.classList.remove('xq-replay', 'stepper');
    },
  };
}

/** What the board-only mount hands its host: the shape of the game replay
 *  handles (`ReplayHandle`), so one card can drive a study board or a game
 *  board without knowing which. */
export type XiangqiReplayBoardHandle = {
  destroy: () => void;
  jumpToPly: (ply: number) => void;
  plyCount: () => number;
  /** One entry per mainline ply, labelled in the reader's notation, with the
   *  judgment glyph as the suffix where the chapter carries one, the note under
   *  it, and the sideline (labels, verdict, note) the host's sheet draws. */
  moveEntries: () => Array<{
    ply: number;
    label: string;
    suffix?: string;
    suffixClass?: string;
    note?: string;
    assessment?: string;
    line?: { moves: string[]; tag?: string; verdict?: string; note?: string };
  }>;
  /** Show the position after `cursor` moves of the sideline hung off `atPly`.
   *  A ply with no sideline is ignored. jumpToPly leaves the line. */
  jumpToLine: (atPly: number, cursor: number) => void;
  /** Which move-order seat sits at the bottom of the board. */
  bottomSeat: () => 'first' | 'second';
  /** Who opens the line and its first move number, for the host's sheet. */
  moveNumbering: () => MoveNumbering;
};

const FAULT_GLYPHS: ReadonlySet<string> = new Set(['?', '??', '?!']);

/**
 * The tag on a sideline. "Better was" is a verdict, so it needs a faulted move
 * to hang off: an engine line always has one, but a study's branch often does
 * not (a second key, an equally fast mate), and every study embed once called
 * those better. The author's own label still wins.
 */
export function branchTag(a: XiangqiReplayAnnotation | undefined, copy: ReplayStepperCopy): string {
  if (a?.label) return a.label;
  return a?.glyph && FAULT_GLYPHS.has(a.glyph) ? copy.betterWas : copy.alsoWas;
}

/**
 * The board alone: the position at a ply, the last-move marks, the judgment
 * badge on the played piece, and nothing else. The host draws the seats, the
 * controls, the move list and the result around it (the embed card does), so
 * a study and a game framed side by side are one card with two boards.
 *
 * The move entries carry each judged move's note and sideline (labels, verdict)
 * for the host's sheet to draw, and jumpToLine shows a position inside a
 * sideline, so an embedded chapter shows what the chapter argues rather than
 * the mark alone (a study embed used to be mainline-only; the club-move post
 * of 2026-09-21 embedded six chapters whose whole point was the sideline). The
 * flip menu and the narrative stay the article widget's (mountXiangqiReplay).
 */
export function mountXiangqiReplayBoard(
  host: HTMLElement,
  spec: XiangqiReplaySpec,
  hooks: { onPlyChange?: (ply: number, maxPly: number) => void } = {},
): XiangqiReplayBoardHandle {
  const perspective: XiangqiColor = spec.perspective ?? 'red';
  const { moves, states, startState, firstMover, plyOffset, total } = replayLine(spec);
  const annotated = spec.annotations;
  const stepperCopy = replayStepperCopy(pageArticleLang(), 'xiangqi');

  const frame = document.createElement('div');
  frame.className = 'raw-svg-stepper-frame raw-svg-stepper-frame-xq';
  host.replaceChildren(frame);

  let index = 0;
  let labels: string[] = [];
  // Sidelines, keyed by the ply they hang off: the line's moves (parsed once)
  // and its labels in the current notation.
  const lines = new Map<number, { moves: XiangqiMove[]; labels: string[] }>();
  const relabel = (): void => {
    labels = formatXiangqiMoves(moves, currentXiangqiNotationStyle(), startState);
    lines.clear();
    for (const [key, a] of Object.entries(annotated?.byPly ?? {})) {
      const ply = Number(key);
      if (!a.line || ply < 1 || ply > total) continue;
      const lineMoves = a.line
        .trim()
        .split(/\s+/)
        .filter((tok) => /^[a-i]\d[a-i]\d$/.test(tok))
        .map(iccsToMove);
      if (!lineMoves.length) continue;
      const prefix = moves.slice(0, ply - 1);
      const lineLabels = formatXiangqiMoves(
        [...prefix, ...lineMoves],
        currentXiangqiNotationStyle(),
        startState,
      ).slice(prefix.length);
      lines.set(ply, { moves: lineMoves, labels: lineLabels });
    }
  };
  relabel();

  // What the board is showing: a mainline ply, or a step inside a sideline.
  let inLine: { atPly: number; cursor: number } | null = null;

  const render = (glide?: { move: XiangqiMove; reverse: boolean }): void => {
    const board = replayBoard(perspective);
    if (inLine) {
      // Replay the sideline from the position the judged move was played in;
      // an illegal token truncates the line rather than throwing.
      const line = lines.get(inLine.atPly);
      let state = states[inLine.atPly - 1]!;
      let last: XiangqiMove | undefined;
      for (let i = 0; line && i < inLine.cursor; i += 1) {
        const mv = line.moves[i]!;
        const next = applyXiangqiRecordMove(state, mv);
        if (next === state) break;
        state = next;
        last = mv;
      }
      frame.innerHTML = boardSvg(state.board, last, board, 1000 + inLine.cursor);
      if (glide) glideReplayMove(frame, glide.move, board, glide.reverse);
      return;
    }
    const glyph = index > 0 ? annotated?.byPly[index]?.glyph : undefined;
    frame.innerHTML = boardSvg(
      states[index]!.board,
      index > 0 ? moves[index - 1] : undefined,
      board,
      index,
      glyph,
      spec.shapes?.[index],
    );
    if (glide) glideReplayMove(frame, glide.move, board, glide.reverse);
    hooks.onPlyChange?.(index, total);
  };
  const onAppearance = (): void => render();
  const onNotation = (): void => relabel();
  window.addEventListener(xiangqiAppearanceChangedEvent, onAppearance);
  window.addEventListener(xiangqiNotationChangedEvent, onNotation);
  const onResize = () => render();
  window.addEventListener('resize', onResize);
  render();

  return {
    destroy: () => {
      window.removeEventListener(xiangqiAppearanceChangedEvent, onAppearance);
      window.removeEventListener(xiangqiNotationChangedEvent, onNotation);
      window.removeEventListener('resize', onResize);
      host.replaceChildren();
    },
    jumpToPly: (ply) => {
      const clamped = Math.max(0, Math.min(total, ply));
      if (clamped === index && !inLine) return;
      const wasInLine = inLine !== null;
      const from = index;
      inLine = null;
      index = clamped;
      // One mainline step glides; a jump, or leaving a line, repaints instantly.
      const forward = clamped > from;
      const move = moves[(forward ? clamped : from) - 1];
      render(
        !wasInLine && Math.abs(clamped - from) === 1 && move
          ? { move, reverse: !forward }
          : undefined,
      );
    },
    jumpToLine: (atPly, cursor) => {
      const line = lines.get(atPly);
      if (!line) return;
      const prev = inLine;
      inLine = { atPly, cursor: Math.max(1, Math.min(line.moves.length, cursor)) };
      // One step inside the same line glides, like the mainline.
      const step =
        prev && prev.atPly === atPly && Math.abs(inLine.cursor - prev.cursor) === 1
          ? inLine.cursor > prev.cursor
            ? { move: line.moves[inLine.cursor - 1], reverse: false }
            : { move: line.moves[prev.cursor - 1], reverse: true }
          : undefined;
      render(step?.move ? { move: step.move, reverse: step.reverse } : undefined);
    },
    plyCount: () => total,
    moveEntries: () =>
      moves.map((_, i) => {
        const ply = i + 1;
        const a = annotated?.byPly[ply];
        const glyph = a?.glyph;
        const line = lines.get(ply);
        return {
          ply,
          label: labels[i] ?? '',
          ...(glyph ? { suffix: glyph, suffixClass: GLYPH_SUFFIX_CLASS[glyph] } : {}),
          ...(a?.note ? { note: a.note } : {}),
          ...(a?.assessment ? { assessment: a.assessment } : {}),
          ...(line
            ? {
                line: {
                  moves: line.labels,
                  // Same tag as the article widget's (branchTag).
                  tag: branchTag(a, stepperCopy),
                  ...(a?.lineEval ? { verdict: a.lineEval } : {}),
                  ...(a?.lineNote ? { note: a.lineNote } : {}),
                },
              }
            : {}),
        };
      }),
    // The board is drawn for `perspective`; that side sits at the bottom, and
    // whether it is the first mover depends on who opened the line.
    bottomSeat: () => (perspective === firstMover ? 'first' : 'second'),
    // The start position's own side to move and move number (#1307), so a
    // chapter set from a FEN at move 15 lists "15." first, not "1.".
    moveNumbering: () => moveNumberingFromPly(plyOffset),
  };
}
