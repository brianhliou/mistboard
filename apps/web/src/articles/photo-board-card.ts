// The photo + position card: a player's portrait on the left, the position
// that made the story on the right, drawn by the site's own board renderer
// (xqBoardSvg). The move is marked one of two ways:
// - `lastMove` + `grade`: the position AFTER the move, marked as every board
//   on the site marks a last move (board-lastmove.ts: the origin wash and the
//   destination band, under the pieces), with the move's grade as a badge on
//   the piece that moved, in the review board's palette. The default for a
//   card about one move (decided 2026-12-16: an arrow and a ring on the
//   position before the move did not read as a move).
// - `played` (+ `held`, `glyph`): the position BEFORE the move, the move played
//   as a red arrow and ring, the move that held as a muted dashed arrow.
// The formula the most liked Lichess posts use (a face and the key position,
// every card its own palette); the reasons are in
// docs-private/research/lichess-deep-dive-articles-2026-12.md.
//
// The card is 320x200 (16:10, the index card's media box). The photo is placed
// at no more than its own size and is never resampled into a file; the board is
// vector at any size. Nothing is printed over the card's corners, so the board
// takes the panel's full height.
//
// The card carries no photo credit: a card is itself a link to the article, so
// the linked credit goes on the article page, as on the other face cards.
import { parseStandardXiangqiFen, type XiangqiColor, type XiangqiSquare } from '@mistboard/game';
import type { Locale } from '../i18n/locale.js';
import {
  boardLastMoveBand,
  boardLastMoveMarkersSvg,
  boardLastMovePiece,
  boardLastMoveUnit,
} from '../board-lastmove.js';
import {
  activeXiangqiPieceSet,
  XQ_BOARD_H,
  XQ_BOARD_W,
  xqBoardSvg,
  xqCoord,
  xqPieceDrawSize,
  xqPieceSize,
  xqPoint,
} from './diagrams.js';
import { CARD_HEIGHT, CARD_LATIN_FONT, CARD_WIDTH } from './text-card.js';

export type PhotoBoardPalette = 'paper' | 'ink' | 'crimson' | 'jade';

const PALETTES: Record<
  PhotoBoardPalette,
  { bg: string; sticker: string; stickerInk: string }
> = {
  paper: { bg: '#efe4cc', sticker: '#1f2a36', stickerInk: '#fff6e0' },
  ink: { bg: '#1f2a36', sticker: '#ffd54a', stickerInk: '#1f2a36' },
  crimson: { bg: '#7d1a1d', sticker: '#fff1d6', stickerInk: '#7d1a1d' },
  jade: { bg: '#1e4d44', sticker: '#f7d774', stickerInk: '#1e4d44' },
};

const PLAYED = '#d62a2a';
const HELD = '#23784f';
const PANEL_PAD = 0;
const BOARD_Y = 28; // xqBoardSvg draws the grid 28 below its y, under the title row.

export type PhotoBoardMove = { from: XiangqiSquare; to: XiangqiSquare };

/** A move grade, the symbol the review move list shows. */
export type PhotoBoardGrade = '!!' | '!' | '!?' | '?!' | '?' | '??';

/**
 * The review board's badge palette (board-glyph-marker.css, the .xq-marker--*
 * disc fills, which the move list shares), keyed by grade. Inline here because
 * a card is also drawn where the site's stylesheets are not loaded (the feed
 * thumbnail's resvg); photo-board-card.test.ts holds each value against the
 * stylesheet.
 */
export const PHOTO_BOARD_GRADE_COLORS: Readonly<Record<PhotoBoardGrade, string>> = {
  '!!': '#00a5a8', // .xq-marker--brilliant
  '!': '#00ad40', // .xq-marker--good
  '!?': '#7c3aed', // .xq-marker--speculative
  '?!': '#c29100', // .xq-marker--inaccuracy
  '?': '#eb7500', // .xq-marker--mistake
  '??': '#e5222c', // .xq-marker--blunder
};

/**
 * The last-move marks' paint (board-lastmove.css on a light board, which every
 * article board is): the origin wash's fill and outline, the destination
 * band's stroke. Inline for the same reason as the grade colours, and held
 * against the stylesheet by the same test.
 */
export const PHOTO_BOARD_LASTMOVE_PAINT = {
  originFill: 'rgba(250, 204, 21, 0.22)',
  originStroke: 'rgba(180, 83, 9, 0.55)',
  /** The origin outline's weight in canonical units (CSS default 2). */
  originStrokeWidth: 2,
  band: '#b45309',
} as const;

/** The narrowest blog index card, in CSS px (picture-cards.test.ts). */
const NARROWEST_CARD_PX = 211;
/** The grade badge's diameter on the narrowest card, at least. */
const GRADE_MIN_PX = 12;
/** Daylight between the badge and any other piece on the narrowest card. */
const GRADE_CLEAR_PX = 1;
/** Where the badge may sit on the moved piece, in screen degrees counter-
 *  clockwise from the right: upper right first, then turning either way in
 *  5-degree steps, so it takes the free spot nearest the upper right. */
const GRADE_ANGLES = [
  45,
  ...Array.from({ length: 35 }, (_, i) => [45 - 5 * (i + 1), 45 + 5 * (i + 1)]).flat(),
  225,
];

export type PhotoBoardCardSpec = {
  /** Unique on the page: clip-path ids are built from it. */
  id: string;
  photo: {
    src: string;
    width: number;
    height: number;
    /** Where the face is, as a share of the photo's width (default 0.5). */
    focusX?: number;
  };
  fen: string;
  perspective?: XiangqiColor;
  /** The move played, with `fen` the position BEFORE it: red arrow and a red
   *  ring on its target. */
  played?: PhotoBoardMove;
  /** The move that held: a muted dashed arrow. */
  held?: PhotoBoardMove;
  /** A window of the board, inclusive, in board files (0 a .. 8 i) and ranks
   *  (1..10). Omit for the whole board. */
  crop?: { files: [number, number]; ranks: [number, number] };
  palette: PhotoBoardPalette;
  /** One short sticker line, English source; translated on zh pages through
   *  the article dictionary like any card word. */
  sticker?: string;
  /** An annotation glyph beside the ring ("??", "?!"). */
  glyph?: string;
  /** The move just played, with `fen` the position AFTER it: drawn with the
   *  site's last-move marks. */
  lastMove?: PhotoBoardMove;
  /** The grade of `lastMove`, a badge on the piece that moved. */
  grade?: PhotoBoardGrade;
  /** English source for the card's accessible name. */
  ariaLabel: string;
};

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The board window in xqBoardSvg's coordinates (board drawn at 0,0).
function boardWindow(spec: PhotoBoardCardSpec, perspective: XiangqiColor) {
  if (!spec.crop) return { x: 0, y: BOARD_Y, w: XQ_BOARD_W, h: XQ_BOARD_H };
  const { files, ranks } = spec.crop;
  const corners = [
    xqPoint(files[0], ranks[0], perspective, 0, BOARD_Y),
    xqPoint(files[1], ranks[1], perspective, 0, BOARD_Y),
  ];
  const a = xqPoint(0, 1, perspective, 0, BOARD_Y);
  const b = xqPoint(1, 1, perspective, 0, BOARD_Y);
  const pad = 0.62 * Math.abs(b.x - a.x);
  const x0 = Math.min(corners[0]!.x, corners[1]!.x) - pad;
  const x1 = Math.max(corners[0]!.x, corners[1]!.x) + pad;
  const y0 = Math.min(corners[0]!.y, corners[1]!.y) - pad;
  const y1 = Math.max(corners[0]!.y, corners[1]!.y) + pad;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function arrow(
  move: PhotoBoardMove,
  perspective: XiangqiColor,
  style: { color: string; width: number; opacity: number; dash?: string },
): string {
  const f = xqCoord(move.from);
  const t = xqCoord(move.to);
  const start = xqPoint(f.file, f.rank, perspective, 0, BOARD_Y);
  const end = xqPoint(t.file, t.rank, perspective, 0, BOARD_Y);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const head = style.width * 2.2;
  // The head's tip stops short of the target's centre, inside its ring.
  const tipX = end.x - ux * 5;
  const tipY = end.y - uy * 5;
  const baseX = tipX - ux * head;
  const baseY = tipY - uy * head;
  const px = -uy * head * 0.62;
  const py = ux * head * 0.62;
  const dash = style.dash ? ` stroke-dasharray="${style.dash}"` : '';
  return (
    `<g opacity="${style.opacity}">` +
    `<line x1="${start.x}" y1="${start.y}" x2="${baseX}" y2="${baseY}" stroke="${style.color}" stroke-width="${style.width}" stroke-linecap="round"${dash}/>` +
    `<path d="M${tipX},${tipY} L${baseX + px},${baseY + py} L${baseX - px},${baseY - py} Z" fill="${style.color}"/>` +
    '</g>'
  );
}

function ring(square: XiangqiSquare, perspective: XiangqiColor, spacing: number): string {
  const c = xqCoord(square);
  const p = xqPoint(c.file, c.rank, perspective, 0, BOARD_Y);
  return `<circle cx="${p.x}" cy="${p.y}" r="${spacing * 0.56}" fill="none" stroke="${PLAYED}" stroke-width="3.2"/>`;
}

function glyphBadge(square: XiangqiSquare, glyph: string, perspective: XiangqiColor, spacing: number): string {
  const c = xqCoord(square);
  const p = xqPoint(c.file, c.rank, perspective, 0, BOARD_Y);
  const r = spacing * 0.34;
  const cx = p.x + spacing * 0.48;
  const cy = p.y - spacing * 0.48;
  return (
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${PLAYED}" stroke="#fff" stroke-width="1.4"/>` +
    `<text x="${cx}" y="${cy + r * 0.38}" text-anchor="middle" font-family="${CARD_LATIN_FONT}" font-size="${r * 1.05}" font-weight="800" fill="#fff" translate="no">${esc(glyph)}</text>`
  );
}

type Point = { x: number; y: number };

function at(square: XiangqiSquare, perspective: XiangqiColor): Point {
  const c = xqCoord(square);
  return xqPoint(c.file, c.rank, perspective, 0, BOARD_Y);
}

/**
 * The site's last-move marks for one move, under the pieces: the geometry is
 * board-lastmove.ts's own (boardLastMoveMarkersSvg, as the rules diagrams draw
 * it), repainted with inline attributes in place of its stylesheet classes.
 */
function lastMoveUnderlay(move: PhotoBoardMove, perspective: XiangqiColor): string {
  const size = xqPieceSize();
  const marks = boardLastMoveMarkersSvg(
    { from: at(move.from, perspective), to: at(move.to, perspective) },
    size,
    'under',
    boardLastMovePiece(xqPieceDrawSize(), activeXiangqiPieceSet),
  );
  const paint = PHOTO_BOARD_LASTMOVE_PAINT;
  const originWidth = Math.round(paint.originStrokeWidth * boardLastMoveUnit(size) * 100) / 100;
  return marks
    .replace(
      'class="xq-live-lastmove-cell xq-live-lastmove-from"',
      `data-lastmove="from" fill="${paint.originFill}" stroke="${paint.originStroke}" stroke-width="${originWidth}" pointer-events="none"`,
    )
    .replace('class="xq-live-lastmove-ring"', `data-lastmove="to" fill="none" stroke="${paint.band}" pointer-events="none"`);
}

/**
 * The grade badge on the piece that moved: a disc in the grade's colour with
 * the symbol in white, its centre on the piece's rim at the upper right as on
 * the review board (svg-board-marker.ts), but sized to read on the narrowest
 * card. If it would touch another piece there it turns to the nearest free
 * side (GRADE_ANGLES).
 */
function gradeBadge(
  move: PhotoBoardMove,
  grade: PhotoBoardGrade,
  perspective: XiangqiColor,
  others: readonly Point[],
  unitPx: number,
  win: { x: number; y: number; w: number; h: number },
): string {
  const centre = at(move.to, perspective);
  const pieceR = boardLastMoveBand(boardLastMovePiece(xqPieceDrawSize(), activeXiangqiPieceSet)).inner;
  const r = GRADE_MIN_PX / 2 / unitPx;
  const stroke = r * 0.15;
  const clear = pieceR + r + stroke / 2 + GRADE_CLEAR_PX / unitPx;
  const fits = (p: Point) =>
    p.x - r >= win.x && p.x + r <= win.x + win.w && p.y - r >= win.y && p.y + r <= win.y + win.h;
  const place = (deg: number): Point => {
    const rad = (deg * Math.PI) / 180;
    return { x: centre.x + pieceR * Math.cos(rad), y: centre.y - pieceR * Math.sin(rad) };
  };
  const spot =
    GRADE_ANGLES.map(place).find((p) => fits(p) && others.every((o) => Math.hypot(o.x - p.x, o.y - p.y) >= clear)) ??
    place(45);
  const cx = Math.round(spot.x * 100) / 100;
  const cy = Math.round(spot.y * 100) / 100;
  const font = r * 1.15;
  return (
    `<g data-grade="${esc(grade)}" data-grade-square="${move.to}">` +
    `<circle cx="${cx}" cy="${cy}" r="${Math.round(r * 100) / 100}" fill="${PHOTO_BOARD_GRADE_COLORS[grade]}" stroke="#fff" stroke-width="${Math.round(stroke * 100) / 100}"/>` +
    `<text x="${cx}" y="${Math.round((cy + font * 0.36) * 100) / 100}" text-anchor="middle" font-family="${CARD_LATIN_FONT}" font-size="${Math.round(font * 100) / 100}" font-weight="800" fill="#fff" translate="no">${esc(grade)}</text>` +
    '</g>'
  );
}

export function photoBoardCardSvg(spec: PhotoBoardCardSpec, _locale: Locale = 'en'): string {
  const perspective = spec.perspective ?? 'red';
  const parsed = parseStandardXiangqiFen(spec.fen, `photo-card-${spec.id}`);
  if (!parsed.ok) throw new Error(`photoBoardCardSvg(${spec.id}): ${parsed.error}`);
  // A crop drops the pieces outside its window, so none shows as a sliver at the cut.
  const state = spec.crop
    ? {
        ...parsed.state,
        board: Object.fromEntries(
          Object.entries(parsed.state.board).filter(([square]) => {
            const { file, rank } = xqCoord(square as XiangqiSquare);
            const { files, ranks } = spec.crop!;
            return file >= files[0] && file <= files[1] && rank >= ranks[0] && rank <= ranks[1];
          }),
        ),
      }
    : parsed.state;
  const palette = PALETTES[spec.palette];
  const win = boardWindow(spec, perspective);
  const a = xqPoint(0, 1, perspective, 0, BOARD_Y);
  const b = xqPoint(1, 1, perspective, 0, BOARD_Y);
  const spacing = Math.abs(b.x - a.x);

  // Board panel on the right: the window at the card's height less padding.
  const boardH = CARD_HEIGHT - 2 * PANEL_PAD;
  const boardW = (boardH * win.w) / win.h;
  const panelW = boardW + 2 * PANEL_PAD;
  const photoW = CARD_WIDTH - panelW;
  if (photoW < 80) throw new Error(`photoBoardCardSvg(${spec.id}): the board window leaves ${photoW}px for the photo`);

  // The photo covers its panel, the face at the panel's centre where the crop allows.
  const scale = Math.max(photoW / spec.photo.width, CARD_HEIGHT / spec.photo.height);
  const imgW = spec.photo.width * scale;
  const imgH = spec.photo.height * scale;
  const focus = (spec.photo.focusX ?? 0.5) * imgW;
  const imgX = Math.min(0, Math.max(photoW - imgW, photoW / 2 - focus));
  const imgY = (CARD_HEIGHT - imgH) / 2;
  const clipId = `photo-card-clip-${spec.id}`;

  if (spec.grade && !spec.lastMove) throw new Error(`photoBoardCardSvg(${spec.id}): a grade needs its lastMove`);
  if (spec.lastMove) {
    // The FEN is the position after the move: its piece stands on `to`.
    if (!parsed.state.board[spec.lastMove.to] || parsed.state.board[spec.lastMove.from]) {
      throw new Error(
        `photoBoardCardSvg(${spec.id}): lastMove ${spec.lastMove.from}-${spec.lastMove.to} needs the position after it`,
      );
    }
  }
  // Board units to CSS px on the narrowest card.
  const unitPx = (boardH / win.h) * (NARROWEST_CARD_PX / CARD_WIDTH);
  const others = Object.entries(state.board)
    .filter(([square, piece]) => piece && square !== spec.lastMove?.to)
    .map(([square]) => at(square as XiangqiSquare, perspective));

  const underlay = spec.lastMove ? lastMoveUnderlay(spec.lastMove, perspective) : '';
  const overlay = [
    spec.held ? arrow(spec.held, perspective, { color: HELD, width: 4.6, opacity: 0.8, dash: '4 3' }) : '',
    spec.played ? arrow(spec.played, perspective, { color: PLAYED, width: 5, opacity: 0.92 }) : '',
    spec.played ? ring(spec.played.to, perspective, spacing) : '',
    spec.played && spec.glyph ? glyphBadge(spec.played.to, spec.glyph, perspective, spacing) : '',
    spec.lastMove && spec.grade ? gradeBadge(spec.lastMove, spec.grade, perspective, others, unitPx, win) : '',
  ].join('');
  const board = xqBoardSvg({ state, x: 0, y: 0, label: '', perspective, overlay, underlay });

  // The sticker sits on the photo's lower third, tilted, clear of the face and
  // the board's pieces.
  const stickerSvg = spec.sticker
    ? (() => {
        const size = 13;
        const w = spec.sticker.length * size * 0.56 + 18;
        const cx = Math.max(w / 2 + 6, photoW / 2);
        const cy = CARD_HEIGHT * 0.72;
        return (
          `<g transform="rotate(-6 ${cx} ${cy})">` +
          `<rect x="${cx - w / 2}" y="${cy - 13}" width="${w}" height="26" rx="5" fill="${palette.sticker}" stroke="#fff" stroke-width="1.5"/>` +
          `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-family="${CARD_LATIN_FONT}" font-size="${size}" font-weight="800" fill="${palette.stickerInk}">${esc(spec.sticker)}</text>` +
          '</g>'
        );
      })()
    : '';

  return (
    `<svg class="xq-article-svg xq-photo-board-card" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img" aria-label="${esc(spec.ariaLabel)}" xmlns="http://www.w3.org/2000/svg">` +
    `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${photoW}" height="${CARD_HEIGHT}"/></clipPath></defs>` +
    `<rect x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${palette.bg}"/>` +
    `<g clip-path="url(#${clipId})"><image href="${esc(spec.photo.src)}" x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" preserveAspectRatio="none"/></g>` +
    `<svg x="${photoW + PANEL_PAD}" y="${PANEL_PAD}" width="${boardW}" height="${boardH}" viewBox="${win.x} ${win.y} ${win.w} ${win.h}" overflow="hidden">${board}</svg>` +
    stickerSvg +
    '</svg>'
  );
}
