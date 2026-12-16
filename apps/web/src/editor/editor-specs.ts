// Per-variant editor specs: geometry, palette, start position, FEN in and out,
// and the render-only board SVG. A Record over EditorVariantId with no default
// branch (variant dispatch is fail-closed): adding a member to
// EDITOR_VARIANT_IDS without a spec is a type error, and the page never guesses
// another variant's grammar.
//
// EditorVariantId, not AnalysisVariantId: the editor covers a SUBSET of the
// analysis catalog (editor-catalog.ts says which, and why), so an analysis
// variant the model cannot represent has no key here and cannot be handed to
// `editorSpec` at all.
//
// Duck Xiangqi is the variant that shaped that rule and then outgrew it. Its
// duck is not a piece, so it rides `model.duck` rather than `model.board`
// (editor-model.ts) and reaches the board through `duckEntry`, a colourless
// brush that is deliberately NOT `tileEntry`: a tile entry carries an
// EditorPiece and is painted straight into the piece map, which is the one
// thing the duck must never be.
//
// FEN assembly mirrors each variant's own writer byte-for-byte for the fields
// the editor controls (placement, side to move, and the derived pool for the
// dealt variants); the fixed trailing fields are the writer's fresh-game values,
// so a start position round-trips through normalizeStartFen unchanged. The
// grammars themselves live in packages/game (xiangqi-position.ts, jungle-fen.ts,
// variants-fortress-xiangqi.ts, variants.ts, banqi-fen.ts, jieqi-fen.ts,
// jungle-flip-fen.ts); the letter tables here are copies, pinned by
// editor-specs.test.ts against normalizeStartFen's canonical spelling.

import {
  CHINESE_CHECKERS_ROW_FRACTION,
  CHINESE_CHECKERS_SPACING,
  chineseCheckersHoleCenter,
  chineseCheckersViewBox,
  GO_CELL,
  goBoardGeometry,
  renderChineseCheckersBoardSvg,
  renderGoBoardSvg,
} from '@mistboard/board-render';
import {
  BANQI_PIECE_COUNTS,
  type BanqiPieceRole,
  type BanqiPlayerBoard,
  type BanqiPlayerView,
  type BanqiSquare,
  CHINESE_CHECKERS_HOLES,
  type Board as ChessBoard,
  type Color as ChessColor,
  type PieceRole as ChessRole,
  type Square as ChessSquare,
  type ChineseCheckersSide,
  chineseCheckersPosition,
  createChineseCheckersGame,
  createInitialFortressXiangqiBoard,
  createInitialJungleBoard,
  createInitialXiangqiBoard,
  DUCK_XIANGQI_START_FEN,
  type DuckXiangqiBoard,
  type DuckXiangqiPieceRole,
  type DuckXiangqiPlayerView,
  type DuckXiangqiSquare,
  FFQ_BANQI_DAMAGE,
  FFQ_BANQI_FACE_UP_SQUARES,
  FFQ_BANQI_ROLE_ORDER,
  FFQ_BANQI_START_HP,
  type FortressXiangqiBoard,
  type FortressXiangqiPieceRole,
  type FortressXiangqiPlayerView,
  type FortressXiangqiSquare,
  ffqBanqiStateToDealtFen,
  GO_DEFAULT_KOMI,
  GOMOKU_BOARD_SIZE,
  type GoColor,
  type GomokuColor,
  JIEQI_PIECE_COUNTS,
  type JieqiPlayerBoard,
  type JieqiPlayerView,
  type JieqiSquare,
  JUNGLE_FLIP_PIECE_COUNTS,
  type JungleBoard,
  type JungleFlipPieceRole,
  type JungleFlipSquare,
  type JunglePieceRole,
  type JungleSquare,
  jieqiHomeSquares,
  parseChineseCheckersHole,
  parseDuckXiangqiFen,
  parseFFQBanqiFen,
  type StandardXiangqiPlayerView,
  THREE_KINGDOMS_BANQI_SETUP_SQUARES,
  type ThreeKingdomsBanqiSquare,
  type XiangqiBoard,
  type XiangqiColor,
  type XiangqiPieceRole,
  type XiangqiSquare,
} from '@mistboard/game';
import { darkChessPieceGhostSvg, renderDarkChessBoardSvg } from '../dark-chess-render.js';
import { duckXiangqiBoardSvg } from '../duck-xiangqi-board.js';
import { ffqBanqiSquare } from '../ffq-banqi-board.js';
import {
  FXQ_GEO,
  fortressXiangqiPieceGhostSvg,
  installFortressXiangqiBoardStyles,
  renderFortressXiangqiBoardSvg,
} from '../fortress-xiangqi-render.js';
import { installGoBoardCss } from '../go-board-markers.js';
import '../gomoku-board.css';
import { gomokuBoardSvg } from '../gomoku-board.js';
import { type I18nKey, t } from '../i18n/catalog.js';
import { jungleFaceDownDiscSvg } from '../jungle-art.js';
import type { JungleFlipRenderBoard } from '../jungle-flip-render.js';
import { jungleFlipPieceGhostSvg, renderJungleFlipBoardSvg } from '../jungle-flip-render.js';
import { junglePieceGhostSvg, renderJungleBoardSvg } from '../jungle-render.js';
import {
  banqiFaceDownGhostSvg,
  banqiPieceGhostSvg,
  installBanqiBoardStyles,
  renderBanqiBoardSvg,
} from '../live-banqi-render.js';
import {
  installJieqiBoardStyles,
  JIEQI_GEO,
  jieqiPieceGhostSvg,
  renderJieqiBoardSvg,
} from '../live-jieqi-render.js';
import type { FaceDownFaces, FaceDownIdentity } from '../review/face-down-faces.js';
import {
  renderThreeKingdomsBanqiLiveBoardSvg,
  TK_LIVE_BOARD_VIEW,
  type TkLiveBoardEntry,
} from '../three-kingdoms-banqi-diagrams.js';
import {
  readStoredXiangqiBoardLayout,
  readStoredXiangqiPieceSet,
} from '../xiangqi-appearance-storage.js';
import {
  renderXiangqiBoardSvg,
  XIANGQI_LIVE_PIECE_SIZE,
  xiangqiPieceGhostSvg,
} from '../xiangqi-board.js';
import {
  type XiangqiBoardGeometry,
  xiangqiBoardPoint,
  xiangqiBoardViewBox,
} from '../xiangqi-board-geometry.js';
import { duckPieceMarks } from '../xiangqi-piece-sets.js';
import type { EditorVariantId } from './editor-catalog.js';
import {
  castlingField,
  effectiveChessExtras,
  fullChessExtras,
  parseChessExtras,
  reconcileChessExtras,
  renderChessExtrasCard,
} from './editor-chess.js';
import {
  type DealtRules,
  dealStart,
  faceDownCounts,
  type PoolRow,
  poolRows,
  readHiddenField,
  seededRng,
  withHiddenField,
} from './editor-deal.js';
import {
  allSquares,
  capturedKey,
  type EditorBoard,
  type EditorColor,
  type EditorModel,
  type EditorPiece,
  type EditorPlacementSubject,
  type EditorTurn,
  emptyModel,
  isDuckSubject,
  type PlacementGrammar,
  readPlacement,
  writePlacement,
} from './editor-model.js';

export type { DealtRules, PoolRow };
export { faceDownCounts, poolRows };

// ── Spec contract ───────────────────────────────────────────────────────────

export interface EditorViewBox {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

/** Where the squares sit in the rendered SVG, so the page can lay a transparent
 *  hit layer over it without touching any renderer. Everything is in viewBox
 *  units; the page converts to percentages. */
export interface EditorGeometry {
  viewBox(flipped: boolean): EditorViewBox;
  center(square: string, flipped: boolean): { x: number; y: number };
  /** Hit box side length. */
  hit: number;
}

export interface EditorPaletteEntry {
  piece: EditorPiece;
  labelKey: I18nKey;
}

export interface PlacementProblem {
  key: I18nKey;
  params: Record<string, string>;
}

/** A colourless brush that puts something on the board which is NOT a piece.
 *  Duck Xiangqi's duck is the only one: it has no colour, so it can never be a
 *  `palette(color)` entry, and no role, so it can never be an EditorPiece. It
 *  brings its own art because the piece renderer has nothing to draw it with. */
export interface EditorTokenEntry {
  labelKey: I18nKey;
  /** The `data-role` the palette button carries, so tests and CSS can name it. */
  role: string;
  /** The token as the palette button draws it, in the piece renderer's own
   *  100-unit box so it sits the same size as the pieces beside it. */
  svg(): string;
}

export interface EditorSpec {
  id: EditorVariantId;
  /** [the colour at the bottom of the board by default, the colour at the top]. */
  colors: readonly EditorColor[];
  /** Banqi and jungle-flip show one fixed orientation. */
  flippable: boolean;
  /** Stone games (Go, Gomoku) list the first mover's palette first: the board
   *  has no near side, so the palettes follow move order, not seating. */
  firstColorOnTop?: boolean;
  /** Whether side-to-move may be '-' (banqi / jungle-flip's untouched opening). */
  openingTurn: boolean;
  dealt: DealtRules | null;
  grammar: PlacementGrammar;
  geometry: EditorGeometry;
  palette(color: EditorColor): EditorPaletteEntry[];
  /** The colourless face-down tile brush (banqi, jungle-flip), or null. Its
   *  subject IS an EditorPiece and lands in `model.board`; the duck's does not,
   *  which is why the duck gets `duckEntry` rather than a slot here. */
  tileEntry: EditorPaletteEntry | null;
  /** The colourless duck brush (duck-xiangqi), or null. Writes `model.duck`. */
  duckEntry: EditorTokenEntry | null;
  start(): EditorModel;
  /** Dealt variants: start squares whose dealt piece is face-up before the first
   *  move (Fanfanqi's four). */
  startFaceUp?: readonly string[];
  /** The variant's own check of a whole position, for one that a study cannot
   *  start from and normalizeStartFen therefore does not know (Fanfanqi). */
  normalize?(fen: string): { ok: true; fen: string } | { ok: false; error: string };
  toFen(model: EditorModel): string;
  /** The FEN ends in the half-move clock and the full-move number, so the
   *  editor can carry the counters of the position it opened with (toFen
   *  writes the fresh-game "0 1"). Absent where the tail is something else
   *  (a deal, a ply count, the duck's point) or there are no counters. */
  moveCounters?: true;
  /** Placement + side to move (+ the pool, for the dealt variants); the other
   *  fields are ignored. Null when the text is not this variant's shape. */
  fromFen(fen: string): EditorModel | null;
  renderSvg(model: EditorModel, perspective: EditorColor): string;
  ghostSvg(piece: EditorPiece): string;
  installStyles(): void;
  /** A rule the editor enforces itself before the variant parser sees the
   *  position (jieqi: a dark piece only stands on its colour's home squares;
   *  duck xiangqi: the duck and a piece never share a point). Takes the whole
   *  model because a rule can be about what is already on the board, and the
   *  SUBJECT rather than an EditorPiece because the duck is not one. */
  placementProblem(
    square: string,
    subject: EditorPlacementSubject,
    model: EditorModel,
  ): PlacementProblem | null;
  /** Extra FEN fields the board alone cannot tell (fog chess: castling rights
   *  and en passant), rendered as one more right-rail card under "Side to
   *  move". The page re-renders it on every update and passes the callback the
   *  card calls after it changes the model. Absent on every other variant. */
  extras?(model: EditorModel, onChange: () => void): HTMLElement | null;
  /** The points of a board that is not a full files x ranks grid (Chinese
   *  checkers' diamond); absent means every square of the grammar's grid. */
  squares?: readonly string[];
  /** The full set per colour of a variant with no deal, by role: the palette
   *  stops at it and a FEN over it is refused (editor-deal.ts). */
  full?: Readonly<Record<string, number>>;
  /** Pieces never leave the board (Chinese checkers), so every position holds
   *  exactly the full set: no palette, no delete brush and no clear, a FEN
   *  with any other count is refused, and the pointer only moves a piece to an
   *  empty point (drag, or tap the piece then the point). */
  fixedSet?: boolean;
  /** A standing line under "Side to move" about what the position leaves out
   *  (Chinese checkers: the move counter). */
  note?: I18nKey;
}

export const COLOR_LABEL_KEY: Record<EditorColor, I18nKey> = {
  red: 'editor.colorRed',
  black: 'editor.colorBlack',
  white: 'editor.colorWhite',
  blue: 'editor.colorBlue',
};

// ── Shared helpers ──────────────────────────────────────────────────────────

const ROLE_LABEL_KEYS: Record<string, I18nKey> = {
  general: 'editor.role.general',
  advisor: 'editor.role.advisor',
  elephant: 'editor.role.elephant',
  horse: 'editor.role.horse',
  chariot: 'editor.role.chariot',
  cannon: 'editor.role.cannon',
  soldier: 'editor.role.soldier',
  treasure: 'editor.role.treasure',
  rat: 'editor.role.rat',
  cat: 'editor.role.cat',
  dog: 'editor.role.dog',
  wolf: 'editor.role.wolf',
  leopard: 'editor.role.leopard',
  tiger: 'editor.role.tiger',
  lion: 'editor.role.lion',
  king: 'editor.role.king',
  queen: 'editor.role.queen',
  rook: 'editor.role.rook',
  bishop: 'editor.role.bishop',
  knight: 'editor.role.knight',
  pawn: 'editor.role.pawn',
  stone: 'editor.role.stone',
};

export function roleLabelKey(role: string): I18nKey {
  return ROLE_LABEL_KEYS[role] ?? 'editor.role.piece';
}

function algebraic(file: number, rank: number): string {
  return `${String.fromCharCode(97 + file)}${rank}`;
}

function fileOf(square: string): number {
  return square.charCodeAt(0) - 97;
}

function rankOf(square: string): number {
  return Number(square.slice(1));
}

function rolePalette(color: EditorColor, roles: readonly string[]): EditorPaletteEntry[] {
  return roles.map((role) => ({
    piece: { faceDown: false, color, role },
    labelKey: roleLabelKey(role),
  }));
}

function boardFromRecord(
  record: Readonly<Record<string, { color: EditorColor; role: string } | undefined>>,
): EditorBoard {
  const board: EditorBoard = new Map();
  for (const [square, piece] of Object.entries(record)) {
    if (piece) board.set(square, { faceDown: false, color: piece.color, role: piece.role });
  }
  return board;
}

/** Pieces in cell centres (the grid boards + banqi); `flips` says whether the
 *  renderer rotates the board for the second colour at all. */
function cellGeometry(
  files: number,
  ranks: number,
  cell: number,
  pad: number,
  flips: boolean,
  hit: number,
): EditorGeometry {
  const box = { minX: 0, minY: 0, width: files * cell + pad * 2, height: ranks * cell + pad * 2 };
  return {
    viewBox: () => box,
    center: (square, flipped) => {
      const file = fileOf(square);
      const rank = rankOf(square);
      const rotate = flips && flipped;
      const col = rotate ? files - 1 - file : file;
      const row = rotate ? rank - 1 : ranks - rank;
      return { x: pad + (col + 0.5) * cell, y: pad + (row + 0.5) * cell };
    },
    hit,
  };
}

function turnOf(token: string | undefined, upper: EditorColor, lower: EditorColor): EditorTurn {
  if (token === 'b') return lower;
  return upper;
}

// ── Dealt-variant pool bookkeeping ──────────────────────────────────────────

function poolFieldFor(model: EditorModel, spec: EditorSpec): string {
  const dealt = spec.dealt;
  if (!dealt) return '-';
  let out = '';
  for (const row of poolRows(model, spec)) {
    if (dealt.style === 'nonzero' && row.pool === 0) continue;
    const letter = dealt.poolChar[row.role] ?? '?';
    out += `${row.color === spec.colors[1] ? letter.toLowerCase() : letter}${row.pool}`;
  }
  return out === '' ? '-' : out;
}

/** Reads a pool field back into captured counts: whatever is neither on the
 *  board nor in the pool was captured. Unreadable text leaves nothing captured. */
function capturedFromPool(
  text: string | undefined,
  board: EditorBoard,
  spec: EditorSpec,
): Map<string, number> {
  const captured = new Map<string, number>();
  const dealt = spec.dealt;
  if (!dealt || !text || text === '-') return captured;
  const roleByChar = new Map<string, string>();
  for (const [role, letter] of Object.entries(dealt.poolChar)) roleByChar.set(letter, role);
  const pooled = new Map<string, number>();
  for (const match of text.matchAll(/([A-Za-z])(\d+)/g)) {
    const letter = match[1];
    const role = roleByChar.get(letter.toUpperCase());
    if (!role) continue;
    const color = letter === letter.toUpperCase() ? spec.colors[0] : spec.colors[1];
    const key = capturedKey(color, role);
    pooled.set(key, (pooled.get(key) ?? 0) + Number(match[2]));
  }
  const model: EditorModel = { board, turn: spec.colors[0], flipped: false, captured };
  for (const row of poolRows(model, spec)) {
    const key = capturedKey(row.color, row.role);
    const taken = row.remaining - (pooled.get(key) ?? 0);
    if (taken > 0) captured.set(key, taken);
  }
  return captured;
}

/** The model a dealt FEN reads into: placement, side to move, the captured
 *  counts the pool implies, and (#1308) the hidden field's identities. `at` says
 *  where the pool and the hidden field sit in the variant's grammar. */
function dealtModel(
  fields: readonly string[],
  turn: EditorTurn,
  spec: EditorSpec,
  at: { pool: number; hidden: number } = { pool: 2, hidden: 5 },
): EditorModel | null {
  const placed = readPlacement(fields[0] ?? '', spec.grammar);
  if (!placed) return null;
  const board = readHiddenField(placed, spec, fields[at.hidden]);
  return { board, turn, flipped: false, captured: capturedFromPool(fields[at.pool], board, spec) };
}

/** What lies under each cover, for the renderers' own ghost faces (#1372). The
 *  author sets the deal, so every ghost shows. */
function shownFaces(model: EditorModel): FaceDownFaces {
  const identities: Record<string, FaceDownIdentity> = {};
  for (const [square, piece] of model.board) {
    if (piece.faceDown && piece.identity) identities[square] = piece.identity;
  }
  return { identities, revealed: true };
}

// ── Xiangqi family (xiangqi, dark-xiangqi, jieqi share the 9x10 grammar) ────

const XIANGQI_ROLES: readonly string[] = [
  'general',
  'advisor',
  'elephant',
  'horse',
  'chariot',
  'cannon',
  'soldier',
];

const XIANGQI_ROLE_CHAR: Readonly<Record<string, string>> = {
  general: 'K',
  advisor: 'A',
  elephant: 'B',
  horse: 'N',
  chariot: 'R',
  cannon: 'C',
  soldier: 'P',
};

const XIANGQI_GRAMMAR: PlacementGrammar = {
  files: 9,
  ranks: 10,
  roleChar: XIANGQI_ROLE_CHAR,
  upper: 'red',
  lower: 'black',
  square: algebraic,
};

// The live board's geometry config (xiangqi-board.ts LIVE_BOARD_GEO): the hit
// layer must sit where that renderer puts the points under either layout.
const XIANGQI_LIVE_GEO: XiangqiBoardGeometry = {
  fileCount: 9,
  rankCount: 10,
  cell: 60,
  margin: 36,
  riverGap: 12,
};

// Hit geometry for a board drawn by the shared xiangqi geometry: it follows the
// stored layout (points or squares) and reserves no coordinate gutter, so the
// renderer is called with coordinates forced off to match.
function xiangqiLayoutGeometry(geo: XiangqiBoardGeometry, hit: number): EditorGeometry {
  const flat: XiangqiBoardGeometry = { ...geo, coordGutter: 0 };
  return {
    viewBox: () => xiangqiBoardViewBox(readStoredXiangqiBoardLayout(), flat),
    center: (square, flipped) =>
      xiangqiBoardPoint(
        fileOf(square),
        rankOf(square),
        flipped ? 'black' : 'red',
        readStoredXiangqiBoardLayout(),
        flat,
      ),
    hit,
  };
}

const XIANGQI_GEOMETRY = xiangqiLayoutGeometry(XIANGQI_LIVE_GEO, 54);

function xiangqiBoardOf(model: EditorModel): XiangqiBoard {
  const board: XiangqiBoard = {};
  for (const [square, piece] of model.board) {
    if (piece.faceDown) continue;
    board[square as XiangqiSquare] = {
      color: piece.color as XiangqiColor,
      role: piece.role as XiangqiPieceRole,
    };
  }
  return board;
}

function xiangqiTurn(model: EditorModel): XiangqiColor {
  return model.turn === 'black' ? 'black' : 'red';
}

function xiangqiSpec(id: 'xiangqi' | 'dark-xiangqi' | 'atomic-xiangqi'): EditorSpec {
  const spec: EditorSpec = {
    id,
    colors: ['red', 'black'],
    flippable: true,
    openingTurn: false,
    dealt: null,
    grammar: XIANGQI_GRAMMAR,
    geometry: XIANGQI_GEOMETRY,
    palette: (color) => rolePalette(color, XIANGQI_ROLES),
    tileEntry: null,
    duckEntry: null,
    moveCounters: true,
    start: () => ({ ...emptyModel('red'), board: boardFromRecord(createInitialXiangqiBoard()) }),
    // standardXiangqiFen: "<placement> <r|b> - - <progressClock> <moveNumber>".
    toFen: (model) =>
      `${writePlacement(model.board, XIANGQI_GRAMMAR)} ${model.turn === 'black' ? 'b' : 'r'} - - 0 1`,
    fromFen: (fen) => {
      const fields = fen.trim().split(/\s+/);
      const board = readPlacement(fields[0] ?? '', XIANGQI_GRAMMAR);
      if (!board) return null;
      return { ...emptyModel(turnOf(fields[1], 'red', 'black')), board };
    },
    renderSvg: (model, perspective) => {
      const view: StandardXiangqiPlayerView = {
        id: 'editor',
        perspective: perspective as XiangqiColor,
        board: xiangqiBoardOf(model),
        legalMoves: [],
        status: { type: 'playing', turn: xiangqiTurn(model) },
        moveNumber: 1,
      };
      // Coordinates forced off: the hit geometry (XIANGQI_LIVE_GEO) reserves
      // no label gutter, so a gutter here would slide the board out from under
      // the click layer (variant-board-coords.test.ts checks every editor).
      return renderXiangqiBoardSvg(view, perspective as XiangqiColor, { coordinates: false });
    },
    ghostSvg: (piece) =>
      piece.faceDown
        ? ''
        : xiangqiPieceGhostSvg({
            color: piece.color as XiangqiColor,
            role: piece.role as XiangqiPieceRole,
          }),
    installStyles: () => {},
    placementProblem: () => null,
  };
  return spec;
}

// ── Crazyhouse Xiangqi ──────────────────────────────────────────────────────

// The xiangqi board and pieces in Fairy-Stockfish's crazyhousexiangqi spelling
// (crazyhouseXiangqiFen): "<placement>[pocket] <w|b> - - 0 <moveNumber>". Like
// the Fortress editor, this one has no hands: the pocket is written empty and a
// pasted one is dropped. Where a piece may stand is the kernel's rule
// (crazyhouseXiangqiCanStand), checked when the analysis board parses the FEN.
const CRAZYHOUSE_XIANGQI_SPEC: EditorSpec = {
  ...xiangqiSpec('xiangqi'),
  id: 'crazyhouse-xiangqi',
  toFen: (model) =>
    `${writePlacement(model.board, XIANGQI_GRAMMAR)}[] ${model.turn === 'black' ? 'b' : 'w'} - - 0 1`,
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    const placement = (fields[0] ?? '').replace(/\[.*$/, '');
    const board = readPlacement(placement, XIANGQI_GRAMMAR);
    if (!board) return null;
    return { ...emptyModel(turnOf(fields[1], 'red', 'black')), board };
  },
};

// ── Jieqi ───────────────────────────────────────────────────────────────────

const JIEQI_GRAMMAR: PlacementGrammar = { ...XIANGQI_GRAMMAR, faceDown: 'coloured' };

// jieqi-fen.ts restPieces order (Pikafish: ROOK, ADVISOR, CANNON, PAWN, KNIGHT,
// BISHOP), every pair written even at zero.
const JIEQI_DEALT: DealtRules = {
  roles: ['chariot', 'advisor', 'cannon', 'soldier', 'horse', 'elephant'],
  // The kernel's own set, general included: the pool never holds a general
  // (generals stand face-up), but the full-set cap (#1309) counts it.
  full: JIEQI_PIECE_COUNTS,
  poolChar: XIANGQI_ROLE_CHAR,
  style: 'all',
  unknownChar: true,
};

const JIEQI_GEOMETRY = xiangqiLayoutGeometry(JIEQI_GEO, 62);

function jieqiHome(color: EditorColor): ReadonlySet<string> {
  return new Set<string>(jieqiHomeSquares(color as XiangqiColor));
}

const JIEQI_HOME: Record<'red' | 'black', ReadonlySet<string>> = {
  red: jieqiHome('red'),
  black: jieqiHome('black'),
};

const JIEQI_SPEC: EditorSpec = {
  id: 'jieqi',
  colors: ['red', 'black'],
  flippable: true,
  openingTurn: false,
  dealt: JIEQI_DEALT,
  grammar: JIEQI_GRAMMAR,
  geometry: JIEQI_GEOMETRY,
  // Generals are always face-up, so the dark entry is the only extra.
  palette: (color) => [
    ...rolePalette(color, XIANGQI_ROLES),
    { piece: { faceDown: true, color }, labelKey: 'editor.darkPiece' },
  ],
  tileEntry: null,
  duckEntry: null,
  start: () => {
    const board: EditorBoard = new Map();
    board.set('e1', { faceDown: false, color: 'red', role: 'general' });
    board.set('e10', { faceDown: false, color: 'black', role: 'general' });
    for (const color of ['red', 'black'] as const) {
      for (const square of JIEQI_HOME[color]) board.set(square, { faceDown: true, color });
    }
    return { ...emptyModel('red'), board };
  },
  // jieqiStateToPikafishFen: "<board> <w|b> <restPieces> <noCaptureClock> <moveNumber>".
  // The sixth (hidden) field follows once any identity is set (#1308).
  toFen: (model) =>
    withHiddenField(
      `${writePlacement(model.board, JIEQI_GRAMMAR)} ${model.turn === 'black' ? 'b' : 'w'} ${poolFieldFor(model, JIEQI_SPEC)} 0 1`,
      model,
      JIEQI_SPEC,
    ),
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    return dealtModel(fields, turnOf(fields[1], 'red', 'black'), JIEQI_SPEC);
  },
  renderSvg: (model, perspective) => {
    const board: JieqiPlayerBoard = {};
    for (const [square, piece] of model.board) {
      const sq = square as JieqiSquare;
      if (piece.faceDown) {
        board[sq] = { color: (piece.color ?? 'red') as XiangqiColor, faceDown: true };
      } else {
        board[sq] = {
          color: piece.color as XiangqiColor,
          role: piece.role as XiangqiPieceRole,
          faceDown: false,
        };
      }
    }
    const view: JieqiPlayerView = {
      id: 'editor',
      perspective: perspective as XiangqiColor,
      board,
      legalMoves: [],
      captured: [],
      inCheck: false,
      status: { type: 'playing', turn: xiangqiTurn(model) },
      moveNumber: 1,
    };
    // Coordinates forced off, as on the xiangqi editor: no gutter in the hit geometry.
    return renderJieqiBoardSvg(view, perspective as XiangqiColor, {
      coordinates: false,
      faceDownFaces: shownFaces(model),
    });
  },
  ghostSvg: (piece) =>
    jieqiPieceGhostSvg(
      piece.faceDown
        ? { color: (piece.color ?? 'red') as XiangqiColor, faceDown: true }
        : {
            color: piece.color as XiangqiColor,
            role: piece.role as XiangqiPieceRole,
            faceDown: false,
          },
    ),
  installStyles: installJieqiBoardStyles,
  placementProblem: (square, subject) => {
    if (isDuckSubject(subject)) return null;
    const piece = subject;
    if (!piece.faceDown || !piece.color) return null;
    const home = piece.color === 'black' ? JIEQI_HOME.black : JIEQI_HOME.red;
    if (home.has(square)) return null;
    return { key: 'editor.jieqiHomeOnly', params: { color: piece.color } };
  },
};

// ── Banqi ───────────────────────────────────────────────────────────────────

const BANQI_ROLES: readonly string[] = [
  'general',
  'advisor',
  'elephant',
  'chariot',
  'horse',
  'cannon',
  'soldier',
];

const BANQI_ROLE_CHAR: Readonly<Record<string, string>> = {
  general: 'G',
  advisor: 'A',
  elephant: 'E',
  chariot: 'R',
  horse: 'H',
  cannon: 'C',
  soldier: 'S',
};

const BANQI_GRAMMAR: PlacementGrammar = {
  files: 8,
  ranks: 4,
  roleChar: BANQI_ROLE_CHAR,
  upper: 'red',
  lower: 'black',
  faceDown: 'colourless',
  square: algebraic,
};

const BANQI_DEALT: DealtRules = {
  roles: BANQI_ROLES,
  full: BANQI_PIECE_COUNTS,
  poolChar: BANQI_ROLE_CHAR,
  style: 'nonzero',
};

// live-banqi-render.ts: CELL 64, MARGIN 28, rank 4 at the top, no flip.
const BANQI_GEOMETRY = cellGeometry(8, 4, 64, 28, false, 62);

const BANQI_TILE: EditorPaletteEntry = {
  piece: { faceDown: true, color: null },
  labelKey: 'editor.faceDownTile',
};

const BANQI_SPEC: EditorSpec = {
  id: 'banqi',
  colors: ['red', 'black'],
  flippable: false,
  openingTurn: true,
  dealt: BANQI_DEALT,
  grammar: BANQI_GRAMMAR,
  geometry: BANQI_GEOMETRY,
  palette: (color) => rolePalette(color, BANQI_ROLES),
  tileEntry: BANQI_TILE,
  duckEntry: null,
  start: () => {
    const board: EditorBoard = new Map();
    for (const square of allSquares(BANQI_GRAMMAR))
      board.set(square, { faceDown: true, color: null });
    return { ...emptyModel('-'), board };
  },
  // banqiStateToEngineFen: "<board> <r|b|-> <pool> <noProgressClock> <moveNumber>".
  toFen: (model) =>
    withHiddenField(
      `${writePlacement(model.board, BANQI_GRAMMAR)} ${banqiTurnToken(model.turn)} ${poolFieldFor(model, BANQI_SPEC)} 0 1`,
      model,
      BANQI_SPEC,
    ),
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    return dealtModel(fields, banqiTurnOf(fields[1]), BANQI_SPEC);
  },
  renderSvg: (model) => {
    const board: BanqiPlayerBoard = {};
    for (const [square, piece] of model.board) {
      board[square as BanqiSquare] = piece.faceDown
        ? { faceDown: true }
        : {
            color: piece.color as XiangqiColor,
            role: piece.role as BanqiPieceRole,
            faceDown: false,
          };
    }
    const view: BanqiPlayerView = {
      id: 'editor',
      perspective: 'red',
      board,
      legalMoves: [],
      captured: [],
      status: { type: 'playing', turn: 'red' },
      ply: 0,
      firstColor: null,
      moveNumber: 1,
    };
    return renderBanqiBoardSvg(view, 'red', { faceDownFaces: shownFaces(model) });
  },
  ghostSvg: (piece) =>
    piece.faceDown
      ? banqiFaceDownGhostSvg()
      : banqiPieceGhostSvg({
          color: piece.color as XiangqiColor,
          role: piece.role as BanqiPieceRole,
        }),
  installStyles: installBanqiBoardStyles,
  placementProblem: () => null,
};

// ── Three Kingdoms banqi ────────────────────────────────────────────────────

// three-kingdoms-banqi-fen.ts: banqi's letters and pool on the 9x5 point board,
// the same 32 pieces, dealt onto every point off the e file and the 3rd rank.
const TK_GRAMMAR: PlacementGrammar = { ...BANQI_GRAMMAR, files: 9, ranks: 5 };

// The live room's point board (three-kingdoms-banqi-diagrams.ts): pieces on the
// line crossings, rank 5 on the top line, no flip.
const TK_GEOMETRY: EditorGeometry = {
  viewBox: () => ({
    minX: 0,
    minY: 0,
    width: TK_LIVE_BOARD_VIEW.width,
    height: TK_LIVE_BOARD_VIEW.height,
  }),
  center: (square) => ({
    x: TK_LIVE_BOARD_VIEW.margin + fileOf(square) * TK_LIVE_BOARD_VIEW.cell,
    y: TK_LIVE_BOARD_VIEW.margin + (TK_GRAMMAR.ranks - rankOf(square)) * TK_LIVE_BOARD_VIEW.cell,
  }),
  hit: 60,
};

const TK_SPEC: EditorSpec = {
  ...BANQI_SPEC,
  id: 'three-kingdoms-banqi',
  grammar: TK_GRAMMAR,
  geometry: TK_GEOMETRY,
  start: () => {
    const board: EditorBoard = new Map();
    for (const square of THREE_KINGDOMS_BANQI_SETUP_SQUARES)
      board.set(square, { faceDown: true, color: null });
    return { ...emptyModel('-'), board };
  },
  // threeKingdomsBanqiStateToDealtFen: banqi's five fields and sixth, 9x5.
  toFen: (model) =>
    withHiddenField(
      `${writePlacement(model.board, TK_GRAMMAR)} ${banqiTurnToken(model.turn)} ${poolFieldFor(model, TK_SPEC)} 0 1`,
      model,
      TK_SPEC,
    ),
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    return dealtModel(fields, banqiTurnOf(fields[1]), TK_SPEC);
  },
  renderSvg: (model) => {
    const board: Partial<Record<ThreeKingdomsBanqiSquare, TkLiveBoardEntry>> = {};
    for (const [square, piece] of model.board) {
      board[square as ThreeKingdomsBanqiSquare] = piece.faceDown
        ? { faceDown: true }
        : {
            color: piece.color as XiangqiColor,
            role: piece.role as BanqiPieceRole,
            faceDown: false,
          };
    }
    return renderThreeKingdomsBanqiLiveBoardSvg(board, {
      selected: null,
      targets: [],
      draggingFrom: null,
      lastMove: null,
      faceDownFaces: shownFaces(model),
    });
  },
};

// ── Fanfanqi (FFQ banqi) ────────────────────────────────────────────────────

// ffq-banqi-fen.ts writes the board standing: four files, eight ranks. Every
// Fanfanqi board on the site lies on banqi's 8x4 cells (ffq-banqi-board.ts), so
// the grammar's (file, rank) names the square it is drawn on.
const FFQ_GRAMMAR: PlacementGrammar = {
  ...BANQI_GRAMMAR,
  files: 4,
  ranks: 8,
  square: (file, rank) => algebraic(rank - 1, file + 1),
};

const FFQ_DEALT: DealtRules = { ...BANQI_DEALT, roles: FFQ_BANQI_ROLE_ORDER };

/** Each side's HP is its start less the damage of every piece it has lost. All
 *  Fanfanqi captures are public, so the board alone tells them. */
function ffqHp(model: EditorModel, color: EditorColor): number {
  let hp: number = FFQ_BANQI_START_HP;
  for (const row of poolRows(model, FFQ_SPEC)) {
    if (row.color === color) hp -= row.captured * FFQ_BANQI_DAMAGE[row.role as BanqiPieceRole];
  }
  return Math.max(0, hp);
}

const FFQ_SPEC: EditorSpec = {
  ...BANQI_SPEC,
  id: 'ffq-banqi',
  // The dealt face-up pieces already bind the inks: Red or Black is to move.
  openingTurn: false,
  dealt: FFQ_DEALT,
  grammar: FFQ_GRAMMAR,
  startFaceUp: FFQ_BANQI_FACE_UP_SQUARES.map(ffqBanqiSquare),
  // A dealt start, not a blank one: four of its pieces are face-up, so there is
  // no undealt Fanfanqi position. The same deal every time; the page deals anew.
  start: () =>
    dealStart(
      {
        ...FFQ_SPEC,
        start: () => {
          const board: EditorBoard = new Map();
          for (const square of allSquares(FFQ_GRAMMAR)) {
            board.set(square, { faceDown: true, color: null });
          }
          return { ...emptyModel('red'), board };
        },
      },
      seededRng(1),
    ),
  // ffqBanqiStateToFen: "<board> <r|b> <redHP> <blackHP> <clock> <redChases>
  // <blackChases> <move> <pool> 0 0", then the hidden field.
  toFen: (model) =>
    withHiddenField(
      `${writePlacement(model.board, FFQ_GRAMMAR)} ${model.turn === 'black' ? 'b' : 'r'} ${ffqHp(model, 'red')} ${ffqHp(model, 'black')} 0 0 0 1 ${poolFieldFor(model, FFQ_SPEC)} 0 0`,
      model,
      FFQ_SPEC,
    ),
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    return dealtModel(fields, turnOf(fields[1], 'red', 'black'), FFQ_SPEC, { pool: 8, hidden: 11 });
  },
  normalize: (fen) => {
    const parsed = parseFFQBanqiFen(fen);
    if (!parsed.ok) return parsed;
    if (parsed.state.status.type !== 'playing') {
      return { ok: false, error: 'The game is already over in this position.' };
    }
    return { ok: true, fen: ffqBanqiStateToDealtFen(parsed.state) };
  },
};

function banqiTurnToken(turn: EditorTurn): string {
  if (turn === '-') return '-';
  return turn === 'black' ? 'b' : 'r';
}

function banqiTurnOf(token: string | undefined): EditorTurn {
  if (token === '-' || token === undefined) return '-';
  return token === 'b' ? 'black' : 'red';
}

// ── Jungle (Dou Shou Qi) + Flip Jungle ──────────────────────────────────────

// Strongest first for the palette; the FEN letters are JUNGLE_ROLE_LETTER.
const JUNGLE_ROLES: readonly string[] = [
  'elephant',
  'lion',
  'tiger',
  'leopard',
  'wolf',
  'dog',
  'cat',
  'rat',
];

const JUNGLE_ROLE_CHAR: Readonly<Record<string, string>> = {
  rat: 'R',
  cat: 'C',
  dog: 'D',
  wolf: 'W',
  leopard: 'P',
  tiger: 'T',
  lion: 'L',
  elephant: 'E',
};

const JUNGLE_GRAMMAR: PlacementGrammar = {
  files: 7,
  ranks: 9,
  roleChar: JUNGLE_ROLE_CHAR,
  upper: 'red',
  lower: 'black',
  square: algebraic,
};

const JUNGLE_SPEC: EditorSpec = {
  id: 'jungle',
  colors: ['red', 'black'],
  flippable: true,
  openingTurn: false,
  dealt: null,
  grammar: JUNGLE_GRAMMAR,
  // jungle-render.ts: 7x9 grid, CELL 48, pad 0, rotated for black.
  geometry: cellGeometry(7, 9, 48, 0, true, 46),
  palette: (color) => rolePalette(color, JUNGLE_ROLES),
  tileEntry: null,
  duckEntry: null,
  moveCounters: true,
  start: () => ({ ...emptyModel('red'), board: boardFromRecord(createInitialJungleBoard()) }),
  // jungleStateToEngineFen: "<board> <r|b> <progressClock> <moveNumber>".
  toFen: (model) =>
    `${writePlacement(model.board, JUNGLE_GRAMMAR)} ${model.turn === 'black' ? 'b' : 'r'} 0 1`,
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    const board = readPlacement(fields[0] ?? '', JUNGLE_GRAMMAR);
    if (!board) return null;
    return { ...emptyModel(turnOf(fields[1], 'red', 'black')), board };
  },
  renderSvg: (model, perspective) => {
    const board: JungleBoard = {};
    for (const [square, piece] of model.board) {
      if (piece.faceDown) continue;
      board[square as JungleSquare] = {
        color: piece.color as XiangqiColor,
        role: piece.role as JunglePieceRole,
      };
    }
    return renderJungleBoardSvg(board, {
      perspective: perspective === 'black' ? 'black' : 'red',
      shadow: false,
    });
  },
  ghostSvg: (piece) =>
    piece.faceDown
      ? ''
      : junglePieceGhostSvg({
          color: piece.color as XiangqiColor,
          role: piece.role as JunglePieceRole,
        }),
  installStyles: () => {},
  placementProblem: () => null,
};

const JUNGLE_FLIP_GRAMMAR: PlacementGrammar = {
  files: 4,
  ranks: 4,
  roleChar: JUNGLE_ROLE_CHAR,
  upper: 'red',
  lower: 'black',
  faceDown: 'colourless',
  square: algebraic,
};

// jungle-flip-fen.ts pool order: weak to strong.
const JUNGLE_FLIP_DEALT: DealtRules = {
  roles: ['rat', 'cat', 'dog', 'wolf', 'leopard', 'tiger', 'lion', 'elephant'],
  full: JUNGLE_FLIP_PIECE_COUNTS,
  poolChar: JUNGLE_ROLE_CHAR,
  style: 'nonzero',
};

const JUNGLE_FLIP_CELL = 64;

const JUNGLE_FLIP_SPEC: EditorSpec = {
  id: 'jungle-flip',
  colors: ['red', 'black'],
  flippable: false,
  openingTurn: true,
  dealt: JUNGLE_FLIP_DEALT,
  grammar: JUNGLE_FLIP_GRAMMAR,
  // jungle-flip-render.ts: 4x4 grid, CELL 64, pad 0, never rotated.
  geometry: cellGeometry(4, 4, JUNGLE_FLIP_CELL, 0, false, 62),
  palette: (color) => rolePalette(color, JUNGLE_ROLES),
  tileEntry: { piece: { faceDown: true, color: null }, labelKey: 'editor.faceDownTile' },
  duckEntry: null,
  start: () => {
    const board: EditorBoard = new Map();
    for (const square of allSquares(JUNGLE_FLIP_GRAMMAR)) {
      board.set(square, { faceDown: true, color: null });
    }
    return { ...emptyModel('-'), board };
  },
  // jungleFlipStateToEngineFen: "<board> <r|b|-> <pool> <noProgressClock> <ply>";
  // a fresh game is at ply 0.
  toFen: (model) =>
    withHiddenField(
      `${writePlacement(model.board, JUNGLE_FLIP_GRAMMAR)} ${banqiTurnToken(model.turn)} ${poolFieldFor(model, JUNGLE_FLIP_SPEC)} 0 0`,
      model,
      JUNGLE_FLIP_SPEC,
    ),
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    return dealtModel(fields, banqiTurnOf(fields[1]), JUNGLE_FLIP_SPEC);
  },
  renderSvg: (model) => {
    const board: JungleFlipRenderBoard = {};
    for (const [square, piece] of model.board) {
      board[square as JungleFlipSquare] = piece.faceDown
        ? { faceDown: true }
        : {
            faceDown: false,
            color: piece.color as XiangqiColor,
            role: piece.role as JungleFlipPieceRole,
          };
    }
    return renderJungleFlipBoardSvg(board, { shadow: false, faceDownFaces: shownFaces(model) });
  },
  ghostSvg: (piece) =>
    piece.faceDown
      ? `<svg viewBox="0 0 ${JUNGLE_FLIP_CELL} ${JUNGLE_FLIP_CELL}" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${jungleFaceDownDiscSvg(JUNGLE_FLIP_CELL / 2, JUNGLE_FLIP_CELL / 2, JUNGLE_FLIP_CELL)}</svg>`
      : jungleFlipPieceGhostSvg({
          color: piece.color as XiangqiColor,
          role: piece.role as JungleFlipPieceRole,
        }),
  installStyles: () => {},
  placementProblem: () => null,
};

// ── Fortress Xiangqi ────────────────────────────────────────────────────────

const FORTRESS_ROLES: readonly string[] = [
  'general',
  'advisor',
  'elephant',
  'horse',
  'chariot',
  'cannon',
  'treasure',
  'soldier',
];

// FORTRESS_ROLE_TO_FEN_LETTER (variants-fortress-xiangqi.ts).
const FORTRESS_ROLE_CHAR: Readonly<Record<string, string>> = {
  general: 'K',
  advisor: 'A',
  elephant: 'E',
  horse: 'N',
  chariot: 'R',
  cannon: 'C',
  treasure: 'Q',
  soldier: 'P',
};

const FORTRESS_GRAMMAR: PlacementGrammar = {
  files: 7,
  ranks: 8,
  roleChar: FORTRESS_ROLE_CHAR,
  upper: 'red',
  lower: 'black',
  square: algebraic,
};

const FORTRESS_SPEC: EditorSpec = {
  id: 'fortress-xiangqi',
  colors: ['red', 'black'],
  flippable: true,
  openingTurn: false,
  dealt: null,
  grammar: FORTRESS_GRAMMAR,
  geometry: xiangqiLayoutGeometry(FXQ_GEO, 62),
  palette: (color) => rolePalette(color, FORTRESS_ROLES),
  tileEntry: null,
  duckEntry: null,
  moveCounters: true,
  start: () => ({
    ...emptyModel('red'),
    board: boardFromRecord(createInitialFortressXiangqiBoard()),
  }),
  // fortressXiangqiEngineFen: "<placement>[pocket] <w|b> - - 0 <moveNumber>"; the
  // editor has no hands, so the pocket is omitted (the writer omits an empty one).
  toFen: (model) =>
    `${writePlacement(model.board, FORTRESS_GRAMMAR)} ${model.turn === 'black' ? 'b' : 'w'} - - 0 1`,
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    // A pocket rides on the placement field in brackets; the editor drops it.
    const placement = (fields[0] ?? '').replace(/\[.*$/, '');
    const board = readPlacement(placement, FORTRESS_GRAMMAR);
    if (!board) return null;
    return { ...emptyModel(turnOf(fields[1], 'red', 'black')), board };
  },
  renderSvg: (model, perspective) => {
    const board: FortressXiangqiBoard = {};
    for (const [square, piece] of model.board) {
      if (piece.faceDown) continue;
      board[square as FortressXiangqiSquare] = {
        color: piece.color as XiangqiColor,
        role: piece.role as FortressXiangqiPieceRole,
      };
    }
    const view: FortressXiangqiPlayerView = {
      id: 'editor',
      perspective: perspective as XiangqiColor,
      board,
      hands: { red: {}, black: {} },
      legalMoves: [],
      inCheck: false,
      status: { type: 'playing', turn: xiangqiTurn(model) },
      moveNumber: 1,
    };
    // Coordinates forced off, as on the xiangqi editor: no gutter in the hit geometry.
    return renderFortressXiangqiBoardSvg(view, perspective as XiangqiColor, {
      coordinates: false,
    });
  },
  ghostSvg: (piece) =>
    piece.faceDown
      ? ''
      : fortressXiangqiPieceGhostSvg({
          color: piece.color as XiangqiColor,
          role: piece.role as FortressXiangqiPieceRole,
        }),
  installStyles: installFortressXiangqiBoardStyles,
  placementProblem: () => null,
};

// ── Fog chess ───────────────────────────────────────────────────────────────

const CHESS_ROLES: readonly string[] = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];

const CHESS_ROLE_CHAR: Readonly<Record<string, string>> = {
  king: 'K',
  queen: 'Q',
  rook: 'R',
  bishop: 'B',
  knight: 'N',
  pawn: 'P',
};

const CHESS_GRAMMAR: PlacementGrammar = {
  files: 8,
  ranks: 8,
  roleChar: CHESS_ROLE_CHAR,
  upper: 'white',
  lower: 'black',
  square: algebraic,
};

const CHESS_START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const ALL_CHESS_SQUARES = allSquares(CHESS_GRAMMAR) as ChessSquare[];

const DARK_CHESS_SPEC: EditorSpec = {
  id: 'dark-chess',
  colors: ['white', 'black'],
  flippable: true,
  openingTurn: false,
  dealt: null,
  grammar: CHESS_GRAMMAR,
  // dark-chess-render.ts: 8x8 grid, CELL 50, pad 0, rotated for black.
  geometry: cellGeometry(8, 8, 50, 0, true, 50),
  palette: (color) => rolePalette(color, CHESS_ROLES),
  tileEntry: null,
  duckEntry: null,
  moveCounters: true,
  start: () =>
    DARK_CHESS_SPEC.fromFen(CHESS_START_FEN) ?? {
      ...emptyModel('white'),
      chess: fullChessExtras(),
    },
  // Standard chess FEN (darkChessFen is chessops' makeFen). Castling rights and
  // the en passant square come from model.chess (editor-chess.ts), filtered to
  // what the board can honour, so the field never claims a right the position
  // cannot use; the clocks are the fresh-game values.
  toFen: (model) => {
    const extras = effectiveChessExtras(model);
    const turn = model.turn === 'black' ? 'b' : 'w';
    const ep = extras.epSquare ?? '-';
    return `${writePlacement(model.board, CHESS_GRAMMAR)} ${turn} ${castlingField(extras)} ${ep} 0 1`;
  },
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    const board = readPlacement(fields[0] ?? '', CHESS_GRAMMAR);
    if (!board) return null;
    const model: EditorModel = {
      ...emptyModel(turnOf(fields[1], 'white', 'black')),
      board,
      chess: parseChessExtras(fields[2], fields[3]),
    };
    reconcileChessExtras(model);
    return model;
  },
  renderSvg: (model, perspective) => {
    const board: ChessBoard = {};
    for (const [square, piece] of model.board) {
      if (piece.faceDown) continue;
      board[square as ChessSquare] = {
        color: piece.color as ChessColor,
        role: piece.role as ChessRole,
      };
    }
    return renderDarkChessBoardSvg(
      { board, visibleSquares: ALL_CHESS_SQUARES },
      { perspective: perspective === 'black' ? 'black' : 'white', showFog: false },
    );
  },
  ghostSvg: (piece) =>
    piece.faceDown
      ? ''
      : darkChessPieceGhostSvg(piece.role as ChessRole, piece.color as ChessColor),
  installStyles: () => {},
  placementProblem: () => null,
  extras: renderChessExtrasCard,
};

// ── Duck Xiangqi ────────────────────────────────────────────────────────────
//
// The same 9x10 board, letters and geometry as standard xiangqi (it shares
// XIANGQI_GRAMMAR and XIANGQI_GEOMETRY outright — the board is rendered with
// coordinates forced off, i.e. at coordGutter 0, which is what XIANGQI_LIVE_GEO
// already describes). Everything below is about the one thing that differs: the duck.

/** The duck as the palette button draws it. `duckPieceMarks` is the SAME art the
 *  live board paints, in each piece set's own disc grammar, resolved the way
 *  every other duck surface resolves it — a second drawing of the duck would
 *  drift from the board it is a brush for. */
function duckBrushSvg(): string {
  return [
    `<svg class="xq-piece" width="${XIANGQI_LIVE_PIECE_SIZE}" height="${XIANGQI_LIVE_PIECE_SIZE}" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-label="duck">`,
    duckPieceMarks(readStoredXiangqiPieceSet()),
    `</svg>`,
  ].join('');
}

const DUCK_XIANGQI_SPEC: EditorSpec = {
  id: 'duck-xiangqi',
  colors: ['red', 'black'],
  flippable: true,
  openingTurn: false,
  dealt: null,
  grammar: XIANGQI_GRAMMAR,
  geometry: XIANGQI_GEOMETRY,
  // No duck here, ever: palette entries are keyed by colour and the duck has
  // none. It lives on the colourless brush row instead (duckEntry).
  palette: (color) => rolePalette(color, XIANGQI_ROLES),
  tileEntry: null,
  duckEntry: { labelKey: 'editor.duck', role: 'duck', svg: duckBrushSvg },
  // Seeded from the kernel's own start FEN rather than a board literal, so the
  // opening is whatever duck-xiangqi says it is. The trailing '-' is the duck
  // off the board, which IS the opening: it enters as the second half of Red's
  // first turn.
  start: () =>
    DUCK_XIANGQI_SPEC.fromFen(`${DUCK_XIANGQI_START_FEN} -`) ?? {
      ...emptyModel('red'),
      duck: { square: null },
    },
  // duckXiangqiFen: the standard six xiangqi fields plus a SEVENTH naming the
  // duck's point, '-' when it is off the board. Written here rather than by
  // calling the kernel writer because the editor has no DuckXiangqiGameState:
  // an illegal position has no state, and the editor has to be able to spell one.
  toFen: (model) =>
    `${writePlacement(model.board, XIANGQI_GRAMMAR)} ${model.turn === 'black' ? 'b' : 'w'} - - 0 1 ${
      model.duck?.square ?? '-'
    }`,
  // Read through the KERNEL parser, not readPlacement: the duck field is the
  // seventh field and only duck-xiangqi-fen.ts knows the grammar of it. The
  // parser validates placement and re-checks the facing rule WITH the duck, so
  // an illegal position simply fails to load here (every other spec is lenient
  // on read and lets normalizeStartFen report the problem inline). That is the
  // fail-closed direction: a duck FEN the kernel cannot read is one the editor
  // has no honest board for.
  fromFen: (fen) => {
    const parsed = parseDuckXiangqiFen(fen);
    if (!parsed.ok) return null;
    const board: EditorBoard = new Map();
    for (const [square, piece] of Object.entries(parsed.state.board)) {
      if (piece) board.set(square, { faceDown: false, color: piece.color, role: piece.role });
    }
    return {
      ...emptyModel(parsed.state.status.type === 'playing' ? parsed.state.status.turn : 'red'),
      board,
      duck: { square: parsed.state.duck ?? null },
    };
  },
  renderSvg: (model, perspective) => {
    const board: DuckXiangqiBoard = {};
    for (const [square, piece] of model.board) {
      if (piece.faceDown) continue;
      board[square as DuckXiangqiSquare] = {
        color: piece.color as XiangqiColor,
        role: piece.role as DuckXiangqiPieceRole,
      };
    }
    const view: DuckXiangqiPlayerView = {
      id: 'editor',
      perspective: perspective as XiangqiColor,
      board,
      duck: (model.duck?.square ?? undefined) as DuckXiangqiSquare | undefined,
      legalPieceMoves: [],
      status: { type: 'playing', turn: xiangqiTurn(model) },
      moveNumber: 1,
    };
    // Render-only: no click layer, no targets, and the layout the editor's own
    // hit geometry read, so the transparent buttons land on the points.
    // Coordinates forced off: the hit geometry (XIANGQI_LIVE_GEO) and the board
    // aspect it sets reserve no label gutter, and the board follows the reader's
    // coordinates preference by default since 2026-10-17.
    return duckXiangqiBoardSvg(view, perspective as XiangqiColor, {
      interactive: false,
      phase: { kind: 'piece', selected: null },
      targets: [],
      layout: readStoredXiangqiBoardLayout(),
      coordinates: false,
    });
  },
  ghostSvg: (piece) =>
    piece.faceDown
      ? ''
      : xiangqiPieceGhostSvg({
          color: piece.color as XiangqiColor,
          role: piece.role as XiangqiPieceRole,
        }),
  installStyles: () => {},
  // The duck and a piece never share a point, in either direction. Both halves
  // live here rather than in the page because it is a rule of the variant, and
  // because the page's brush code must not learn which variants have ducks.
  placementProblem: (square, subject, model) => {
    if (isDuckSubject(subject)) {
      return model.board.has(square) ? { key: 'editor.duckOnPiece', params: {} } : null;
    }
    return model.duck?.square === square ? { key: 'editor.pieceOnDuck', params: {} } : null;
  },
};

// ── Gomoku ──────────────────────────────────────────────────────────────────

// gomoku-fen.ts: ranks 15 to 1, B and W for the stones, an empty run written as
// a decimal that can take two digits, then the side to move. Two digits is why
// Gomoku reads and writes its own placement instead of the shared one.
const GOMOKU_GRAMMAR: PlacementGrammar = {
  files: GOMOKU_BOARD_SIZE,
  ranks: GOMOKU_BOARD_SIZE,
  roleChar: {},
  upper: 'black',
  lower: 'white',
  square: algebraic,
};

const GOMOKU_LETTER: Readonly<Record<string, string>> = { black: 'B', white: 'W' };
// gomoku-board.ts: points 32 apart, 32 in from the edge, stones of radius 14.
const GOMOKU_CELL = 32;
const GOMOKU_EDGE = GOMOKU_CELL * (GOMOKU_BOARD_SIZE + 1);

function writeGomokuPlacement(board: EditorBoard): string {
  const rows: string[] = [];
  for (let rank = GOMOKU_BOARD_SIZE; rank >= 1; rank -= 1) {
    let row = '';
    for (let file = 0; file < GOMOKU_BOARD_SIZE; file += 1) {
      row += GOMOKU_LETTER[board.get(algebraic(file, rank))?.color ?? ''] ?? '.';
    }
    rows.push(row.replace(/\.+/g, (run) => String(run.length)));
  }
  return rows.join('/');
}

function readGomokuPlacement(text: string): EditorBoard | null {
  const rows = text.split('/');
  if (rows.length !== GOMOKU_BOARD_SIZE) return null;
  const board: EditorBoard = new Map();
  for (const [i, row] of rows.entries()) {
    if (!/^(?:\d+|[BW])+$/.test(row)) return null;
    let file = 0;
    for (const token of row.match(/\d+|[BW]/g) ?? []) {
      if (token === 'B' || token === 'W') {
        if (file < GOMOKU_BOARD_SIZE) {
          const color = token === 'B' ? 'black' : 'white';
          board.set(algebraic(file, GOMOKU_BOARD_SIZE - i), {
            faceDown: false,
            color,
            role: 'stone',
          });
        }
        file += 1;
      } else {
        file += Number(token);
      }
    }
    if (file !== GOMOKU_BOARD_SIZE) return null;
  }
  return board;
}

const GOMOKU_SPEC: EditorSpec = {
  id: 'gomoku',
  colors: ['black', 'white'],
  // Gomoku coordinates never rotate with the seat: a1 is always bottom left.
  firstColorOnTop: true,
  flippable: false,
  openingTurn: false,
  dealt: null,
  grammar: GOMOKU_GRAMMAR,
  geometry: {
    viewBox: () => ({ minX: 0, minY: 0, width: GOMOKU_EDGE, height: GOMOKU_EDGE }),
    center: (square) => ({
      x: GOMOKU_CELL * (fileOf(square) + 1),
      y: GOMOKU_CELL * (GOMOKU_BOARD_SIZE - rankOf(square) + 1),
    }),
    hit: GOMOKU_CELL,
  },
  palette: (color) => rolePalette(color, ['stone']),
  tileEntry: null,
  duckEntry: null,
  start: () => emptyModel('black'),
  toFen: (model) => `${writeGomokuPlacement(model.board)} ${model.turn === 'white' ? 'w' : 'b'}`,
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    const board = readGomokuPlacement(fields[0] ?? '');
    if (!board) return null;
    return { ...emptyModel(fields[1] === 'w' ? 'white' : 'black'), board };
  },
  renderSvg: (model) => {
    const board: (GomokuColor | null)[] = [];
    for (const square of allSquares(GOMOKU_GRAMMAR)) {
      board.push((model.board.get(square)?.color as GomokuColor | undefined) ?? null);
    }
    return gomokuBoardSvg(
      {
        id: 'editor',
        rule: 'freestyle',
        perspective: 'black',
        board,
        ply: model.board.size,
        moveNumber: 1,
        status: { type: 'playing', turn: model.turn === 'white' ? 'white' : 'black' },
        legalMoves: [],
        winningLine: [],
      },
      false,
    );
  },
  ghostSvg: (piece) =>
    `<svg viewBox="0 0 ${GOMOKU_CELL} ${GOMOKU_CELL}" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" aria-hidden="true"><circle class="gomoku-stone gomoku-stone--${piece.color}" cx="16" cy="16" r="14"/></svg>`,
  installStyles: () => {},
  placementProblem: () => null,
};

// ── Chinese checkers ────────────────────────────────────────────────────────

// variants-chinese-checkers.ts: the canonical diamond's 49 holes, named a to g
// by rank 1 to 13 (Red's corner at rank 1). Its position string is one rank per
// row of holes, north first, with R, B and runs of empty holes, then r or b.
// The rows are not all the same width, so the shared placement reader (a fixed
// grid) does not fit; this reads and writes it row by row from the hole list.
//
// The string carries no move counter, so a set-up position is move 1 for both
// sides wherever it opens (the analysis board's ?fen=, a study): each side gets
// its full 50 own moves before the starting-corner deadline, and the rule can
// never fire on the first move of a position nobody has played into. The
// editor says so under "Side to move" (`note`).
const CC_ROWS: readonly (readonly string[])[] = (() => {
  const rows = new Map<number, string[]>();
  // Holes run row by row from the south, west to east, so each row's names
  // come out in file order and the rows in rank order.
  for (const hole of CHINESE_CHECKERS_HOLES) {
    const row = rows.get(hole.r) ?? [];
    row.push(hole.name);
    rows.set(hole.r, row);
  }
  return [...rows.values()];
})();
const CC_SQUARES: readonly string[] = CC_ROWS.flat();
const CC_PIECES_PER_SIDE = 10;
const CC_GRAMMAR: PlacementGrammar = {
  files: 7,
  ranks: CC_ROWS.length,
  roleChar: {},
  upper: 'red',
  lower: 'blue',
  square: algebraic,
};
// Square hit boxes one row tall: the nearest neighbours are a row apart (or a
// whole spacing apart on one row), so the boxes touch and never overlap.
const CC_HIT = CHINESE_CHECKERS_SPACING * CHINESE_CHECKERS_ROW_FRACTION;

function ccSide(color: EditorColor | null | undefined): ChineseCheckersSide | null {
  return color === 'red' || color === 'blue' ? color : null;
}

function ccBoard(model: EditorModel): (ChineseCheckersSide | null)[] {
  return CHINESE_CHECKERS_HOLES.map((hole) => ccSide(model.board.get(hole.name)?.color));
}

/** The placement field, read leniently (any number of pieces a side): the
 *  kernel judges the counts when the position is checked. */
function readChineseCheckersPlacement(text: string): EditorBoard | null {
  const ranks = text.split('/');
  if (ranks.length !== CC_ROWS.length) return null;
  const board: EditorBoard = new Map();
  for (const [i, rank] of ranks.entries()) {
    // North first in the text, south first in CC_ROWS.
    const row = CC_ROWS[CC_ROWS.length - 1 - i] ?? [];
    if (!/^(?:\d+|[RB])+$/.test(rank)) return null;
    let at = 0;
    for (const token of rank.match(/\d+|[RB]/g) ?? []) {
      if (token === 'R' || token === 'B') {
        const square = row[at];
        if (square) {
          board.set(square, {
            faceDown: false,
            color: token === 'R' ? 'red' : 'blue',
            role: 'piece',
          });
        }
        at += 1;
      } else {
        at += Number(token);
      }
    }
    if (at !== row.length) return null;
  }
  return board;
}

const CHINESE_CHECKERS_SPEC: EditorSpec = {
  id: 'chinese-checkers',
  colors: ['red', 'blue'],
  flippable: true,
  openingTurn: false,
  dealt: null,
  grammar: CC_GRAMMAR,
  squares: CC_SQUARES,
  full: { piece: CC_PIECES_PER_SIDE },
  fixedSet: true,
  note: 'editor.ccDeadlineNote',
  geometry: {
    // The diamond is symmetric under the board's own flip, so one box serves.
    viewBox: () => chineseCheckersViewBox(CHINESE_CHECKERS_ROW_FRACTION),
    center: (square, flipped) => {
      const id = parseChineseCheckersHole(square);
      if (id === null) return { x: 0, y: 0 };
      return chineseCheckersHoleCenter(id, flipped, CHINESE_CHECKERS_ROW_FRACTION);
    },
    hit: CC_HIT,
  },
  palette: (color) => rolePalette(color, ['piece']),
  tileEntry: null,
  duckEntry: null,
  start: () => {
    const game = createChineseCheckersGame();
    const model = emptyModel('red');
    for (const [id, side] of game.board.entries()) {
      const hole = CHINESE_CHECKERS_HOLES[id];
      if (side && hole) model.board.set(hole.name, { faceDown: false, color: side, role: 'piece' });
    }
    return model;
  },
  toFen: (model) =>
    chineseCheckersPosition({
      board: ccBoard(model),
      turn: model.turn === 'blue' ? 'blue' : 'red',
    }),
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    const board = readChineseCheckersPlacement(fields[0] ?? '');
    if (!board) return null;
    return { ...emptyModel(fields[1] === 'b' ? 'blue' : 'red'), board };
  },
  renderSvg: (model, perspective) =>
    renderChineseCheckersBoardSvg({
      board: ccBoard(model),
      piecesPerSide: CC_PIECES_PER_SIDE,
      flip: perspective === 'blue',
      rowFraction: CHINESE_CHECKERS_ROW_FRACTION,
    }),
  // The board's own token colours, so the palette marble matches the board's.
  ghostSvg: (piece) =>
    `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" aria-hidden="true"><circle cx="50" cy="50" r="40" fill="var(--cc-${piece.color === 'blue' ? 'blue' : 'red'}, ${piece.color === 'blue' ? '#2b5fa8' : '#c2362b'})" stroke="rgba(0,0,0,0.35)" stroke-width="3"/></svg>`,
  installStyles: () => {},
  // Only the diamond's holes take a piece, and that is structural: the hit
  // layer is `squares` (the 49 holes) and the reader writes only holes, so no
  // other point ever reaches the model. The count is `fixedSet`'s: the
  // editor only moves pieces, and refuses a FEN without ten a side.
  placementProblem: () => null,
};

// ── Go ──────────────────────────────────────────────────────────────────────

// Go 9x9 (#1231). The position is the kernel's position string (goPosition):
// rows 9 to 1, B and W for the stones, an empty run as a number, then the side
// to move, the passes, the prisoners and the komi. The editor sets the stones
// and the side to move; it writes no passes, no prisoners and the site's komi.
// A point is named as Go names it, columns A to J without I, so the hit
// targets read "j9" where the board's labels read J9.
const GO_SIZE = 9;
const GO_FILES = 'abcdefghj';
const GO_GRAMMAR: PlacementGrammar = {
  files: GO_SIZE,
  ranks: GO_SIZE,
  roleChar: {},
  upper: 'black',
  lower: 'white',
  square: (file, rank) => `${GO_FILES[file]}${rank}`,
};
const GO_GEO = goBoardGeometry(GO_SIZE);
const GO_STONE_FILL: Readonly<Record<string, readonly [string, string]>> = {
  black: ['#1f1f1f', '#050505'],
  white: ['#faf7ee', '#7d735f'],
};

function goPointOf(square: string): { col: number; row: number } {
  return { col: GO_FILES.indexOf(square[0] ?? ''), row: Number(square.slice(1)) - 1 };
}

function goBoardOf(board: EditorBoard): (GoColor | null)[] {
  const out: (GoColor | null)[] = [];
  for (const square of allSquares(GO_GRAMMAR)) {
    const color = board.get(square)?.color;
    out.push(color === 'black' || color === 'white' ? color : null);
  }
  return out;
}

function writeGoPlacement(board: EditorBoard): string {
  const rows: string[] = [];
  for (let rank = GO_SIZE; rank >= 1; rank -= 1) {
    let row = '';
    for (let file = 0; file < GO_SIZE; file += 1) {
      const color = board.get(GO_GRAMMAR.square(file, rank))?.color;
      row += color === 'black' ? 'B' : color === 'white' ? 'W' : '.';
    }
    rows.push(row.replace(/\.+/g, (run) => String(run.length)));
  }
  return rows.join('/');
}

function readGoPlacement(text: string): EditorBoard | null {
  const rows = text.split('/');
  if (rows.length !== GO_SIZE) return null;
  const board: EditorBoard = new Map();
  for (const [i, row] of rows.entries()) {
    if (!/^(?:[1-9]|[BW])+$/.test(row)) return null;
    let file = 0;
    for (const token of row.match(/[1-9]|[BW]/g) ?? []) {
      if (token === 'B' || token === 'W') {
        if (file >= GO_SIZE) return null;
        board.set(GO_GRAMMAR.square(file, GO_SIZE - i), {
          faceDown: false,
          color: token === 'B' ? 'black' : 'white',
          role: 'stone',
        });
        file += 1;
      } else {
        file += Number(token);
      }
    }
    if (file !== GO_SIZE) return null;
  }
  return board;
}

const GO_SPEC: EditorSpec = {
  id: 'go',
  colors: ['black', 'white'],
  firstColorOnTop: true,
  // Go coordinates never rotate with the seat: A1 is always bottom left.
  flippable: false,
  openingTurn: false,
  dealt: null,
  grammar: GO_GRAMMAR,
  geometry: {
    viewBox: () => ({ minX: 0, minY: 0, width: GO_GEO.edge, height: GO_GEO.edge }),
    center: (square) => {
      const { col, row } = goPointOf(square);
      return { x: GO_GEO.x(col), y: GO_GEO.y(row) };
    },
    hit: GO_CELL,
  },
  palette: (color) => rolePalette(color, ['stone']),
  tileEntry: null,
  duckEntry: null,
  start: () => emptyModel('black'),
  // A stone with no liberties is the kernel's to report (parseGoPosition, via
  // normalizeStartFen): the editor shows the reason and holds the links, as
  // Gomoku's does for a finished row of five.
  toFen: (model) =>
    `${writeGoPlacement(model.board)} ${model.turn === 'white' ? 'w' : 'b'} 0 0,0 ${GO_DEFAULT_KOMI}`,
  fromFen: (fen) => {
    const fields = fen.trim().split(/\s+/);
    const board = readGoPlacement(fields[0] ?? '');
    if (!board) return null;
    return { ...emptyModel(fields[1] === 'w' ? 'white' : 'black'), board };
  },
  renderSvg: (model) =>
    renderGoBoardSvg(
      { size: GO_SIZE, board: goBoardOf(model.board) },
      { includeStyle: false, label: t('live.goBoard') },
    ),
  ghostSvg: (piece) => {
    const [fill, stroke] = GO_STONE_FILL[piece.color ?? 'black'] ?? GO_STONE_FILL.black!;
    return `<svg viewBox="0 0 ${GO_CELL} ${GO_CELL}" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="${fill}" stroke="${stroke}"/></svg>`;
  },
  installStyles: () => installGoBoardCss(),
  placementProblem: () => null,
};

// ── Registry ────────────────────────────────────────────────────────────────

export const EDITOR_SPECS: Record<EditorVariantId, EditorSpec> = {
  xiangqi: xiangqiSpec('xiangqi'),
  banqi: BANQI_SPEC,
  'three-kingdoms-banqi': TK_SPEC,
  'ffq-banqi': FFQ_SPEC,
  jungle: JUNGLE_SPEC,
  'jungle-flip': JUNGLE_FLIP_SPEC,
  'fortress-xiangqi': FORTRESS_SPEC,
  jieqi: JIEQI_SPEC,
  'dark-xiangqi': xiangqiSpec('dark-xiangqi'),
  // Same pieces, same board, same FEN grammar; the explosion is a rule of
  // play, not of position, so the editor has nothing to add for it.
  'atomic-xiangqi': xiangqiSpec('atomic-xiangqi'),
  'crazyhouse-xiangqi': CRAZYHOUSE_XIANGQI_SPEC,
  'dark-chess': DARK_CHESS_SPEC,
  'duck-xiangqi': DUCK_XIANGQI_SPEC,
  go: GO_SPEC,
  gomoku: GOMOKU_SPEC,
  'chinese-checkers': CHINESE_CHECKERS_SPEC,
};

export function editorSpec(id: EditorVariantId): EditorSpec {
  return EDITOR_SPECS[id];
}
