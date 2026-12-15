// The site's boards, drawn for share cards.
//
// One renderer for every board card (position, study, rules, game): the board
// looks like the LIVE board with the site's DEFAULT piece set, not like the
// article diagrams. Live facts this mirrors, by surface:
//   xiangqi family  apps/web/src/xiangqi-board-surface.ts + app-base.css
//                   (--xq-board-bg #f5dca8, --xq-board-ink #5a3a14, 1.2px grid,
//                   margin 0.6 cell, no river label, no star points) and
//                   xiangqi-piece-sets.ts (`international`: #fef0d7 disc, one 2.8
//                   ring in #202427 on both sides, PNG art per INTERNATIONAL_IMAGE_FRAMES;
//                   jieqi face-down = pieceBackMark at the face's size; duck = gold
//                   ring + duck.png; treasure = the international treasure art).
//                   The piece's outer edge spans 98% of the point gap (board-metrics.ts
//                   xiangqiPieceDrawSize); no shadow (the piece look of 2026-10-14).
//   banqi           apps/web/src/live-banqi-render.ts (same bg/ink, 1.5px grid,
//                   international discs at 92% of the cell, jade face-down
//                   #2f8f6b / #184a38 at the same size).
//   jungle          apps/web/src/jungle-skins.ts + jungle-art.ts, the default
//                   'bare' board and 'animals' tokens: rounded squares spanning
//                   the whole cell, one #28323c ring on both sides.
//   fog chess       packages/board-render BROWN_PALETTE + inline cburnett pieces,
//                   via renderBoardComposition.
// Piece art is the same PNG the browser loads, embedded as a data URI from the
// web build (loadCardArt). Without the art (no dist, a missing file) a piece
// falls back to the baked traditional glyph so the card still draws. The art is
// 512-1024 px and a card draws it at ~100-200 px; resvg cannot shrink a raster
// that far cleanly, so each file is embedded from the halving (artHref) within
// 2x of the size it lands at in the PNG.
//
// The traditional (hanzi) set is the other xiangqi-family option, for the zh
// rules pages' cards (CardPieceSet); it is drawn from the baked glyph outlines,
// as the live board draws it, and needs no art.
//
// Layout rule (2026-09-12): a board card gives the board the full card height;
// caption text lives in the horizontal margin beside it, never under it.

import { promises as fs } from 'node:fs';
import { resolve } from 'node:path';
import {
  BROWN_PALETTE,
  boardCornerRadius,
  CHINESE_CHECKERS_VIEWBOX,
  goBoardGeometry,
  intersectionStarPoints,
  PIECE_SVGS,
  renderBoardComposition,
  renderChineseCheckersBoardSvg,
  XIANGQI_GLYPH_PATHS,
} from '@mistboard/board-render';
import {
  formatGoPoint,
  GOMOKU_BOARD_SIZE,
  type GoBoardSize,
  JUNGLE_DENS,
  JUNGLE_HEIGHT,
  JUNGLE_WIDTH,
  type JunglePieceRole,
  jungleIsWater,
  jungleSquareOf,
  jungleTrapOwner,
} from '@mistboard/game';
import type { PositionOgBoard } from './og-position.js';
import { escapeXml, OG_FONT, OG_HEIGHT, OG_WIDTH } from './og-primitives.js';
import { halvePng, OG_CARD_ZOOM, pngSize } from './og-raster.js';
import type {
  ChineseCheckersCardPosition,
  GoCardPosition,
  GomokuCardPosition,
} from './variant-tenant/registry.js';

type CardBoard =
  | PositionOgBoard
  | { kind: 'gomoku'; position: GomokuCardPosition }
  | { kind: 'go'; position: GoCardPosition }
  | { kind: 'chinese-checkers'; position: ChineseCheckersCardPosition };

// ── Card frame ────────────────────────────────────────────────────────────────

export const CARD_PAD = 24;
/** The board's slot: full card height less the pad. */
export const CARD_BOARD_HEIGHT = OG_HEIGHT - 2 * CARD_PAD;
export const CARD_BOARD_X = 40;
/** Widest a board may run, so a wide board (banqi 8x4) still leaves a caption
 *  column beside it. */
export const CARD_BOARD_MAX_WIDTH = 720;
/** Gap between the board's right edge and the caption column. */
const CAPTION_GAP = 56;
const CAPTION_RIGHT = OG_WIDTH - 48;
export const CARD_BG = '#0f1115';

// ── Art ───────────────────────────────────────────────────────────────────────

type Ink = 'red' | 'black';

/** The xiangqi-family piece sets a card can draw: the site default
 *  (international figurines) and the traditional hanzi set the site gives zh
 *  readers (memory piece_set_default_by_locale_settled). The traditional set
 *  has no art files: the live site draws it from the baked glyph outlines
 *  (xiangqi-piece-sets.ts renderXiangqiPieceGlyphed + cjkGlyphMark), and so does
 *  the card. Jungle and chess boards ignore it. */
export const CARD_PIECE_SETS = ['international', 'traditional'] as const;
export type CardPieceSet = (typeof CARD_PIECE_SETS)[number];

export function isCardPieceSet(value: string): value is CardPieceSet {
  return (CARD_PIECE_SETS as readonly string[]).includes(value);
}

/** One resolution of an art file: its longer side in pixels and its data URI. */
export type ArtLevel = { readonly px: number; readonly uri: string };
/** Each art file as its halvings, largest (the file itself) first. */
export type CardArt = ReadonlyMap<string, readonly ArtLevel[]>;

/** The smallest halving kept: no card draws a piece under ~100 px. */
const MIN_ART_PX = 64;

const XIANGQI_ROLES = [
  'general',
  'advisor',
  'elephant',
  'horse',
  'chariot',
  'cannon',
  'soldier',
  'crossed-soldier',
  'treasure',
] as const;
const JUNGLE_ROLES: readonly JunglePieceRole[] = [
  'rat',
  'cat',
  'dog',
  'wolf',
  'leopard',
  'tiger',
  'lion',
  'elephant',
];

/** Every art file a card can need, keyed by its public path (no query). */
export function cardArtPaths(): string[] {
  const paths: string[] = ['piece-sets/xiangqi/animal-dobutsu/duck.png'];
  for (const ink of ['red', 'black'] as const) {
    for (const role of XIANGQI_ROLES)
      paths.push(`piece-sets/xiangqi/international/${ink}-${role}.png`);
    for (const role of JUNGLE_ROLES) paths.push(`piece-sets/jungle/dobutsu/${ink}-${role}.png`);
  }
  return paths;
}

const artByDir = new Map<string, Promise<CardArt>>();

/** The piece art from a web build, read once per static dir and kept for the
 *  process (the files are immutable per deploy). A file that cannot be read is
 *  simply absent from the map; its piece draws the glyph fallback. */
export function loadCardArt(staticDir: string): Promise<CardArt> {
  let pending = artByDir.get(staticDir);
  if (!pending) {
    pending = (async () => {
      const art = new Map<string, readonly ArtLevel[]>();
      await Promise.all(
        cardArtPaths().map(async (relPath) => {
          try {
            let png: Buffer = await fs.readFile(resolve(staticDir, relPath));
            const levels: ArtLevel[] = [];
            for (;;) {
              const { width, height } = pngSize(png);
              const px = Math.max(width, height);
              levels.push({ px, uri: `data:image/png;base64,${png.toString('base64')}` });
              if (px / 2 < MIN_ART_PX) break;
              png = await halvePng(png);
            }
            art.set(relPath, levels);
          } catch {
            // absent: fallback glyph
          }
        }),
      );
      return art;
    })();
    artByDir.set(staticDir, pending);
  }
  return pending;
}

/** The art file's data URI for an image `units` wide in the card's SVG: the
 *  smallest halving at least as large as the image lands in the PNG, so resvg
 *  never shrinks it by 2x or more (it aliases past that). Undefined when the
 *  file is not loaded. */
export function artHref(art: CardArt, relPath: string, units: number): string | undefined {
  const levels = art.get(relPath);
  if (!levels?.length) return undefined;
  const need = units * OG_CARD_ZOOM;
  let pick = levels[0]!;
  for (const level of levels) if (level.px >= need) pick = level;
  return pick.uri;
}

/** Forget loaded art (tests). */
export function resetCardArt(): void {
  artByDir.clear();
}

// ── Live palette ──────────────────────────────────────────────────────────────

const BOARD_BG = '#f5dca8';
const BOARD_INK = '#5a3a14';
const DISC_FACE = '#fef0d7';
/** INTERNATIONAL_RING_STROKE in apps/web/src/xiangqi-piece-sets.ts: one dark ring
 *  on both sides since 2026-10-14 (the figure's fill carries the side). */
const DISC_RING = '#202427';
const BACK: Record<Ink, { fill: string; stroke: string }> = {
  red: { fill: '#a95f4a', stroke: '#6f342c' },
  black: { fill: '#2f7d62', stroke: '#174536' },
};
const DUCK_RING = '#b8860b';
const JADE = { fill: '#2f8f6b', stroke: '#184a38' };
const JUNGLE = {
  land: '#e7ce96',
  water: '#8fb9c9',
  den: '#d8b06a',
  trap: '#e8d3ae',
  mark: '#8a6534',
  grid: 'rgba(91,74,50,0.55)',
  disc: '#fff2cf',
  /** Ink by side: only the text fallback when the art is missing. */
  ink: { red: '#b5322b', black: '#28323c' } as Record<Ink, string>,
  /** JUNGLE_ART.animalRing in apps/web/src/jungle-art.ts: one ring on both sides. */
  ring: '#28323c',
};
// Mirrors TRADITIONAL in apps/web/src/xiangqi-piece-sets.ts, the glyph fallback.
const TRADITIONAL: Record<Ink, Record<string, string>> = {
  red: {
    general: '帥',
    advisor: '仕',
    elephant: '相',
    horse: '傌',
    chariot: '俥',
    cannon: '炮',
    soldier: '兵',
  },
  black: {
    general: '將',
    advisor: '士',
    elephant: '象',
    horse: '馬',
    chariot: '車',
    cannon: '砲',
    soldier: '卒',
  },
};
// INTERNATIONAL_IMAGE_FRAMES in xiangqi-piece-sets.ts: where each PNG sits in
// the piece's 100-unit box.
const FRAMES: Record<string, { x: number; y: number; w: number; h: number }> = {
  general: { x: -7, y: -7, w: 114, h: 114 },
  advisor: { x: -7, y: -7, w: 114, h: 114 },
  elephant: { x: -5, y: -5, w: 110, h: 110 },
  horse: { x: -7, y: -7, w: 114, h: 114 },
  chariot: { x: -5.5, y: -7, w: 111, h: 114 },
  cannon: { x: -11, y: -11, w: 122, h: 122 },
  soldier: { x: 0, y: 0, w: 100, h: 100 },
  'crossed-soldier': { x: 0, y: 0, w: 100, h: 100 },
  // 2 units low, as on the site's disc: the diamond is top-heavy (xiangqi-piece-sets.ts).
  treasure: { x: -7, y: -5, w: 114, h: 114 },
};

// ── Geometry ──────────────────────────────────────────────────────────────────

/** Live intersection boards: margin 0.6 cell (xiangqi-board.ts CELL 60 / MARGIN 36). */
const INTERSECTION_MARGIN = 0.6;
// The piece look of 2026-10-14, ported from the web (the server cannot import
// apps/web): every xiangqi piece is drawn in a 100-unit box whose outline ends
// at 94.8 (r 46 plus half a 2.8 ring), so a piece whose outer edge spans REACH
// of the cell is drawn in a box of cell x REACH / 0.948.
//   xiangqi family  XIANGQI_PIECE_REACH 0.98, XIANGQI_PIECE_OUTLINE_SHARE 0.948
//                   (apps/web/src/board-metrics.ts xiangqiPieceDrawSize)
//   banqi           BANQI_PIECE_REACH 0.92 (apps/web/src/live-banqi-render.ts)
//   jungle          JUNGLE_TOKEN_REACH 1 (apps/web/src/jungle-art.ts)
const PIECE_OUTLINE_SHARE = 0.948;
const PIECE_RATIO = 0.98 / PIECE_OUTLINE_SHARE;
const BANQI_REACH = 0.92;
const BANQI_PIECE_RATIO = BANQI_REACH / PIECE_OUTLINE_SHARE;
/** The banqi jade back's stroke (.banqi-back > circle, 2 px on the 64 px cell). */
const BANQI_BACK_STROKE = 2 / 64;
// JUNGLE_ART in apps/web/src/jungle-art.ts: the token is a rounded square, the
// cream face out to the ring and the ring on the edge, ratios to its nominal size.
const JUNGLE_REACH = 1;
const JUNGLE_HALF = 0.45;
const JUNGLE_RING = 0.0274;
const JUNGLE_CORNER_PER_HALF = 14 / 46;
/** jungleTokenSize: the nominal token size whose outer edge spans JUNGLE_REACH of the cell. */
function jungleTokenSize(cell: number): number {
  return (cell * JUNGLE_REACH) / (2 * JUNGLE_HALF + JUNGLE_RING);
}
/** JUNGLE_ART.faceDown: the jade tile, a rounded square at the face-up size. */
const JUNGLE_BACK_STROKE = 0.039;

export function intersectionLayout(files: number, ranks: number, height: number) {
  const cell = height / (ranks - 1 + 2 * INTERSECTION_MARGIN);
  const margin = INTERSECTION_MARGIN * cell;
  const width = 2 * margin + (files - 1) * cell;
  return {
    cell,
    margin,
    width,
    pieceSize: PIECE_RATIO * cell,
    px: (file: number) => margin + file * cell,
    py: (rank: number) => margin + (ranks - rank) * cell,
  };
}

/** The board's width over its height, as drawn. */
function boardAspect(board: CardBoard): number {
  switch (board.kind) {
    case 'intersection': {
      const g = intersectionLayout(board.files, board.ranks, 1000);
      return g.width / 1000;
    }
    case 'grid':
      return board.files / board.ranks;
    case 'jungle':
      return JUNGLE_WIDTH / JUNGLE_HEIGHT;
    case 'chess':
    case 'gomoku':
    case 'go':
      return 1;
    case 'chinese-checkers':
      return CHINESE_CHECKERS_VIEWBOX.width / CHINESE_CHECKERS_VIEWBOX.height;
    default: {
      const unreachable: never = board;
      throw new Error(`card board: unhandled ${String(unreachable)}`);
    }
  }
}

/** The board's drawn size inside the slot: height-bound, then capped at the
 *  slot width for wide boards. */
export function boardSize(
  board: CardBoard,
  slotHeight: number = CARD_BOARD_HEIGHT,
  slotWidth: number = CARD_BOARD_MAX_WIDTH,
): { width: number; height: number } {
  const aspect = boardAspect(board);
  const h = slotHeight;
  if (h * aspect <= slotWidth) return { width: h * aspect, height: h };
  return { width: slotWidth, height: slotWidth / aspect };
}

// ── Piece primitives ──────────────────────────────────────────────────────────

function piece(cx: number, cy: number, size: number, inner: string): string {
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 100})">${inner}</g>`;
}

function internationalDisc(): string {
  return `<circle cx="50" cy="50" r="46" fill="${DISC_FACE}" stroke="${DISC_RING}" stroke-width="2.8"/>`;
}

/** A rounded square centred on (cx, cy), `half` from centre to edge, with the
 *  site's 14-per-46 corner (jungle-art.ts jungleTokenSquare). */
function roundedSquare(cx: number, cy: number, half: number, attrs: string): string {
  return `<rect x="${cx - half}" y="${cy - half}" width="${2 * half}" height="${2 * half}" rx="${half * JUNGLE_CORNER_PER_HALF}" ${attrs}/>`;
}

/** `size` is the piece's box in card units (`piece()` scales the 100-unit box to it). */
function artImage(art: CardArt, relPath: string, role: string, size: number): string | null {
  const f = FRAMES[role] ?? FRAMES.soldier!;
  const uri = artHref(art, relPath, (Math.max(f.w, f.h) / 100) * size);
  if (!uri) return null;
  return `<image href="${uri}" x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" preserveAspectRatio="xMidYMid meet"/>`;
}

function glyphInner(ink: Ink, glyph: string): string {
  const path = XIANGQI_GLYPH_PATHS[glyph];
  const inkHex = ink === 'red' ? '#b91c1c' : '#1f2937';
  const mark = path
    ? `<path d="${path}" fill="${inkHex}"/>`
    : `<text x="50" y="50" text-anchor="middle" dominant-baseline="central" font-family="${OG_FONT}" font-size="44" font-weight="700" fill="${inkHex}">${escapeXml(glyph)}</text>`;
  return `<circle cx="50" cy="50" r="46" fill="#f3e6c4" stroke="${inkHex}" stroke-width="2.5"/><circle cx="50" cy="50" r="38" fill="none" stroke="${inkHex}" stroke-width="1.5"/>${mark}`;
}

function traditionalInner(ink: Ink, role: string): string {
  return glyphInner(ink, TRADITIONAL[ink][role] ?? (role === 'treasure' ? '寶' : '?'));
}

/** A revealed xiangqi-family piece: the traditional set's character disc, or
 *  the international art (falling back to the character disc when the art is
 *  not loaded). */
function xiangqiPiece(
  art: CardArt,
  ink: Ink,
  role: string,
  artRole: string,
  size: number,
  pieceSet: CardPieceSet,
): string {
  if (pieceSet === 'traditional') return traditionalInner(ink, role);
  const image = artImage(
    art,
    `piece-sets/xiangqi/international/${ink}-${artRole}.png`,
    artRole,
    size,
  );
  if (image) return `${internationalDisc()}${image}`;
  return traditionalInner(ink, role);
}

/** A xiangqi piece's figure with no disc, `size` units square at (x, y): the
 *  international art, or the traditional character when the art is not loaded.
 *  For a frame that is the piece's own body, as a Xiangqi Mahjong tile is
 *  (apps/web/src/xiangqi-mahjong-tile-svg.ts draws the same mark). */
export function xiangqiFigureSvg(
  art: CardArt,
  ink: Ink,
  role: string,
  x: number,
  y: number,
  size: number,
): string {
  const image = artImage(art, `piece-sets/xiangqi/international/${ink}-${role}.png`, role, size);
  const path = XIANGQI_GLYPH_PATHS[TRADITIONAL[ink][role] ?? ''];
  const inner =
    image ?? (path ? `<path d="${path}" fill="${ink === 'red' ? '#b91c1c' : '#1f2937'}"/>` : '');
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 100 100">${inner}</svg>`;
}

/** pieceBackMark: a jieqi face-down piece (ink public, role hidden), the same
 *  outer size as the face-up piece beside it (r 46; it was r 43 before 2026-10-14). */
function backInner(ink: Ink): string {
  const b = BACK[ink];
  return `<circle cx="50" cy="50" r="46" fill="${b.fill}" stroke="${b.stroke}" stroke-width="3"/>`;
}

/** The duck as the live board draws it in each set (xiangqi-piece-sets.ts
 *  duckMarks): on the international disc, or inside the glyph sets' double-ring
 *  disc at the size their character would take. */
function duckInner(art: CardArt, size: number, pieceSet: CardPieceSet): string {
  const box = pieceSet === 'traditional' ? 74 : 84;
  const at = (100 - box) / 2;
  const uri = artHref(art, 'piece-sets/xiangqi/animal-dobutsu/duck.png', (box / 100) * size);
  const image = uri
    ? `<image href="${uri}" x="${at}" y="${at}" width="${box}" height="${box}" preserveAspectRatio="xMidYMid meet"/>`
    : `<text x="50" y="50" text-anchor="middle" dominant-baseline="central" font-family="${OG_FONT}" font-size="30" font-weight="700" fill="${DUCK_RING}">DUCK</text>`;
  if (pieceSet === 'traditional') {
    return `<circle cx="50" cy="50" r="46" fill="#f3e6c4" stroke="${DUCK_RING}" stroke-width="2.5"/><circle cx="50" cy="50" r="38" fill="none" stroke="${DUCK_RING}" stroke-width="1.5"/>${image}`;
  }
  // The international disc's own dark edge, as on the live board (2026-11-29).
  return `<circle cx="50" cy="50" r="46" fill="${DISC_FACE}" stroke="${DISC_RING}" stroke-width="2.8"/>${image}`;
}

// ── Boards ────────────────────────────────────────────────────────────────────

function hasCrossedRiver(ink: Ink, rank: number, ranks: number): boolean {
  // Standard 9x10: red crosses at rank 6, black at rank 5. Fortress soldiers are
  // veterans from move one (xiangqi-crossed-soldier.ts drawsFortressCrossedSoldier).
  if (ranks !== 10) return true;
  return ink === 'red' ? rank >= 6 : rank <= 5;
}

function renderIntersection(
  board: Extract<PositionOgBoard, { kind: 'intersection' }>,
  art: CardArt,
  height: number,
  pieceSet: CardPieceSet,
): string {
  const normal = intersectionLayout(board.files, board.ranks, height);
  const g =
    board.orientation === 'black'
      ? {
          ...normal,
          px: (file: number) => normal.px(board.files - 1 - file),
          py: (rank: number) => normal.py(board.ranks + 1 - rank),
        }
      : normal;
  const { cell, width } = g;
  const parts: string[] = [
    `<rect x="0" y="0" width="${width}" height="${height}" rx="${boardCornerRadius(width)}" fill="${BOARD_BG}"/>`,
  ];
  const lw = Math.max(1, cell / 50);
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${BOARD_INK}" stroke-width="${lw}" stroke-linecap="round"/>`;
  // Ranks: every rank line full width.
  for (let rank = 1; rank <= board.ranks; rank += 1) {
    parts.push(line(g.px(0), g.py(rank), g.px(board.files - 1), g.py(rank)));
  }
  // Files: the edge files run the whole height; interior files stop at the river.
  const river = board.riverBetweenRanks;
  for (let file = 0; file < board.files; file += 1) {
    const edge = file === 0 || file === board.files - 1;
    if (edge || !river) {
      parts.push(line(g.px(file), g.py(board.ranks), g.px(file), g.py(1)));
    } else {
      parts.push(line(g.px(file), g.py(river[0]), g.px(file), g.py(1)));
      parts.push(line(g.px(file), g.py(board.ranks), g.px(file), g.py(river[1])));
    }
  }
  for (const p of board.palaces) {
    parts.push(line(g.px(p.fileLo), g.py(p.rankLo), g.px(p.fileHi), g.py(p.rankHi)));
    parts.push(line(g.px(p.fileHi), g.py(p.rankLo), g.px(p.fileLo), g.py(p.rankHi)));
  }
  // Fog wash (a rules card's one-seat view): the same dark-wood wash the live
  // fog board uses, on each hidden point. Pieces there were filtered out by the
  // caller, so the wash hides nothing; it only says "unseen".
  for (const at of board.fog ?? []) {
    parts.push(
      `<rect x="${g.px(at.file) - cell / 2}" y="${g.py(at.rank) - cell / 2}" width="${cell}" height="${cell}" fill="rgba(58,40,16,0.42)"/>`,
    );
  }
  for (const pc of board.pieces) {
    const artRole =
      pc.role === 'soldier' && hasCrossedRiver(pc.color, pc.rank, board.ranks)
        ? 'crossed-soldier'
        : pc.role;
    parts.push(
      piece(
        g.px(pc.file),
        g.py(pc.rank),
        g.pieceSize,
        xiangqiPiece(art, pc.color, pc.role, artRole, g.pieceSize, pieceSet),
      ),
    );
  }
  for (const extra of board.extras) {
    const cx = g.px(extra.file);
    const cy = g.py(extra.rank);
    if (extra.kind === 'face-down') parts.push(piece(cx, cy, g.pieceSize, backInner(extra.ink)));
    else if (extra.kind === 'hidden-tile')
      parts.push(
        piece(
          cx,
          cy,
          g.pieceSize,
          '<circle cx="50" cy="50" r="46" fill="#99c4b5" stroke="#3a6b5c" stroke-width="3"/>',
        ),
      );
    else if (extra.kind === 'duck')
      parts.push(piece(cx, cy, g.pieceSize, duckInner(art, g.pieceSize, pieceSet)));
    else
      parts.push(
        piece(
          cx,
          cy,
          g.pieceSize,
          xiangqiPiece(art, extra.ink, 'treasure', 'treasure', g.pieceSize, pieceSet),
        ),
      );
  }
  return parts.join('');
}

/** Banqi (8x4) and Flip Jungle (4x4) grids. Banqi is the xiangqi surface with
 *  international discs; flip jungle is the bare jungle board with animal tokens.
 *  Both use the jade face-down disc. Which look applies is decided by the tile
 *  marks: glyph marks are banqi, text marks are flip jungle. */
function renderGrid(
  board: Extract<PositionOgBoard, { kind: 'grid' }>,
  art: CardArt,
  width: number,
  height: number,
  pieceSet: CardPieceSet,
): string {
  const cell = width / board.files;
  const jungle = board.tiles.some((t) => !t.hidden && t.mark.kind === 'text');
  const bg = jungle ? JUNGLE.land : BOARD_BG;
  const gridInk = jungle ? JUNGLE.grid : BOARD_INK;
  const radius = boardCornerRadius(width);
  const lw = jungle ? 1 : Math.max(1, cell / 40);
  // Under an outline the fill stops at the stroke's centre line, not the board
  // edge: two curves ending on the same edge both antialias there, and the
  // light fill bled through the brown at every corner (Brian, 2026-10-11).
  const fillInset = jungle ? 0 : lw / 2;
  const parts: string[] = [
    `<rect x="${fillInset}" y="${fillInset}" width="${width - 2 * fillInset}" height="${height - 2 * fillInset}" rx="${Math.max(0, radius - fillInset)}" fill="${bg}"/>`,
  ];
  for (let f = 1; f < board.files; f += 1) {
    parts.push(
      `<line x1="${f * cell}" y1="0" x2="${f * cell}" y2="${height}" stroke="${gridInk}" stroke-width="${lw}"/>`,
    );
  }
  for (let r = 1; r < board.ranks; r += 1) {
    parts.push(
      `<line x1="0" y1="${r * cell}" x2="${width}" y2="${r * cell}" stroke="${gridInk}" stroke-width="${lw}"/>`,
    );
  }
  if (!jungle) {
    // The stroke is centred on a path inset by half its width, so the path must
    // round at the fill's radius less that inset: the same rx would put the
    // curve on a different centre and let the fill poke out past the outline at
    // every corner (Brian, 2026-10-11, on the banqi square card).
    parts.push(
      `<rect x="${lw / 2}" y="${lw / 2}" width="${width - lw}" height="${height - lw}" rx="${Math.max(0, radius - lw / 2)}" fill="none" stroke="${gridInk}" stroke-width="${lw}"/>`,
    );
  }
  const cx = (file: number) => (file + 0.5) * cell;
  const cy = (rank: number) => (board.ranks - rank + 0.5) * cell;
  for (const tile of board.tiles) {
    const x = cx(tile.file);
    const y = cy(tile.rank);
    if (tile.hidden) {
      // Face-down tiles match the face-up pieces' outer size and shape: the
      // jungle-art.ts jade rounded square, or live-banqi-render.ts's jade disc
      // whose outer edge (stroke included) lands at 92% of the cell.
      if (jungle) {
        const sw = JUNGLE_BACK_STROKE * cell;
        parts.push(
          roundedSquare(
            x,
            y,
            (JUNGLE_REACH * cell - sw) / 2,
            `fill="${JADE.fill}" stroke="${JADE.stroke}" stroke-width="${sw}"`,
          ),
        );
      } else {
        const sw = BANQI_BACK_STROKE * cell;
        parts.push(
          `<circle cx="${x}" cy="${y}" r="${(BANQI_REACH * cell - sw) / 2}" fill="${JADE.fill}" stroke="${JADE.stroke}" stroke-width="${sw}"/>`,
        );
      }
    } else if (tile.mark.kind === 'glyph') {
      const role = roleOfGlyph(tile.mark.glyph) ?? 'soldier';
      const size = BANQI_PIECE_RATIO * cell;
      parts.push(piece(x, y, size, xiangqiPiece(art, tile.ink, role, role, size, pieceSet)));
    } else {
      parts.push(
        jungleToken(art, x, y, jungleTokenSize(cell), tile.ink, roleOfJungleName(tile.mark.text)),
      );
    }
  }
  return parts.join('');
}

function roleOfGlyph(glyph: string): string | null {
  for (const ink of ['red', 'black'] as const) {
    for (const [role, g] of Object.entries(TRADITIONAL[ink])) if (g === glyph) return role;
  }
  return null;
}

function roleOfJungleName(text: string): JunglePieceRole {
  const lower = text.toLowerCase() as JunglePieceRole;
  return JUNGLE_ROLES.includes(lower) ? lower : 'rat';
}

function jungleToken(
  art: CardArt,
  cx: number,
  cy: number,
  size: number,
  ink: Ink,
  role: JunglePieceRole,
): string {
  const uri = artHref(art, `piece-sets/jungle/dobutsu/${ink}-${role}.png`, size);
  const inner = uri
    ? `<image href="${uri}" x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid meet"/>`
    : `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-family="${OG_FONT}" font-size="${size * 0.3}" font-weight="700" fill="${JUNGLE.ink[ink]}">${escapeXml(role[0]!.toUpperCase() + role.slice(1))}</text>`;
  const half = JUNGLE_HALF * size;
  return [
    roundedSquare(cx, cy, half, `fill="${JUNGLE.disc}"`),
    inner,
    roundedSquare(
      cx,
      cy,
      half,
      `fill="none" stroke="${JUNGLE.ring}" stroke-width="${JUNGLE_RING * size}"`,
    ),
  ].join('');
}

// Lucide House and Crosshair (jungle-skins.ts draws the den and the trap with
// them); node data copied so the server does not depend on the web's lucide.
const HOUSE = `<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`;
const CROSSHAIR = `<circle cx="12" cy="12" r="10"/><line x1="22" x2="18" y1="12" y2="12"/><line x1="6" x2="2" y1="12" y2="12"/><line x1="12" x2="12" y1="6" y2="2"/><line x1="12" x2="12" y1="22" y2="18"/>`;

function lucide(body: string, cx: number, cy: number, size: number, opacity?: number): string {
  const soft = opacity === undefined ? '' : ` opacity="${opacity}"`;
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 24})"${soft} fill="none" stroke="${JUNGLE.mark}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
}

function renderJungle(
  board: Extract<PositionOgBoard, { kind: 'jungle' }>,
  art: CardArt,
  height: number,
): string {
  const cell = height / JUNGLE_HEIGHT;
  const width = JUNGLE_WIDTH * cell;
  const parts: string[] = [
    `<rect x="0" y="0" width="${width}" height="${height}" rx="${boardCornerRadius(width)}" fill="${JUNGLE.land}"/>`,
  ];
  const left = (file: number) => file * cell;
  const top = (rank: number) => (JUNGLE_HEIGHT - rank) * cell;
  for (let rank = 1; rank <= JUNGLE_HEIGHT; rank += 1) {
    for (let file = 0; file < JUNGLE_WIDTH; file += 1) {
      const square = jungleSquareOf(file, rank);
      const x = left(file);
      const y = top(rank);
      if (jungleIsWater(square)) {
        parts.push(
          `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${JUNGLE.water}"/>`,
        );
      } else if (JUNGLE_DENS.red === square || JUNGLE_DENS.black === square) {
        parts.push(
          `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${JUNGLE.den}"/>`,
        );
        parts.push(lucide(HOUSE, x + cell / 2, y + cell / 2, cell * 0.52));
      } else if (jungleTrapOwner(square)) {
        parts.push(
          `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${JUNGLE.trap}"/>`,
        );
        parts.push(lucide(CROSSHAIR, x + cell / 2, y + cell / 2, cell * 0.5, 0.75));
      }
    }
  }
  for (let f = 1; f < JUNGLE_WIDTH; f += 1) {
    parts.push(
      `<line x1="${f * cell}" y1="0" x2="${f * cell}" y2="${height}" stroke="${JUNGLE.grid}" stroke-width="1"/>`,
    );
  }
  for (let r = 1; r < JUNGLE_HEIGHT; r += 1) {
    parts.push(
      `<line x1="0" y1="${r * cell}" x2="${width}" y2="${r * cell}" stroke="${JUNGLE.grid}" stroke-width="1"/>`,
    );
  }
  for (const pc of board.pieces) {
    parts.push(
      jungleToken(
        art,
        left(pc.file) + cell / 2,
        top(pc.rank) + cell / 2,
        jungleTokenSize(cell),
        pc.ink,
        pc.role,
      ),
    );
  }
  return parts.join('');
}

// ── The card ──────────────────────────────────────────────────────────────────

/** Mirrors gomoku-board.ts and its default CSS, with presentation marks only:
 * no interactive targets, move hints or browser engine output. Rank 1 is at
 * the top, exactly as the unflipped live Gomoku board is drawn. */
function renderGomokuBoard(position: GomokuCardPosition, size: number): string {
  const cell = 32;
  const edge = cell * (GOMOKU_BOARD_SIZE + 1);
  const point = (index: number) => cell * (index + 1);
  const files = 'abcdefghijklmno';
  const parts = [
    `<svg width="${size}" height="${size}" viewBox="0 0 ${edge} ${edge}"><rect width="${edge}" height="${edge}" fill="#dcb975"/>`,
  ];
  for (let index = 0; index < GOMOKU_BOARD_SIZE; index += 1) {
    const p = point(index);
    parts.push(
      `<path d="M${cell} ${p}H${edge - cell}M${p} ${cell}V${edge - cell}" fill="none" stroke="#6e542e" stroke-width="1"/>`,
      `<text x="${p}" y="${edge - 6}" fill="#503e24" font-family="${OG_FONT}" font-size="11" text-anchor="middle">${files[index]}</text>`,
      `<text x="12" y="${p + 4}" fill="#503e24" font-family="${OG_FONT}" font-size="11" text-anchor="middle">${index + 1}</text>`,
    );
  }
  for (const x of [3, 7, 11])
    for (const y of [3, 7, 11])
      parts.push(`<circle cx="${point(x)}" cy="${point(y)}" r="3" fill="#6e542e"/>`);
  const winning = new Set<string>(position.winningLine);
  for (const [index, color] of position.board.entries()) {
    if (!color) continue;
    const square = `${files[index % GOMOKU_BOARD_SIZE]}${1 + Math.floor(index / GOMOKU_BOARD_SIZE)}`;
    const x = point(index % GOMOKU_BOARD_SIZE);
    const y = point(Math.floor(index / GOMOKU_BOARD_SIZE));
    parts.push(
      `<circle data-piece-square="${square}" class="gomoku-stone gomoku-stone--${color}" cx="${x}" cy="${y}" r="14" fill="${color === 'black' ? '#222' : '#faf7ee'}" stroke="${color === 'black' ? '#080808' : '#8a806d'}" stroke-width="1.2"/>`,
    );
    if (winning.has(square))
      parts.push(
        `<circle class="gomoku-winning" cx="${x}" cy="${y}" r="14" fill="none" stroke="#168344" stroke-width="4"/>`,
      );
    if (position.lastMove?.to === square)
      parts.push(
        `<rect class="gomoku-last" x="${x - 3}" y="${y - 3}" width="6" height="6" fill="#d65330"/>`,
      );
  }
  parts.push('</svg>');
  return parts.join('');
}

// The live Go board's colours (board-render go-board.ts GO_BOARD_CSS), written
// as attributes: the card rasteriser does not resolve CSS custom properties.
const GO_CARD = {
  wood: '#f5dca8',
  ink: '#5a3a14',
  black: '#1f1f1f',
  blackEdge: '#050505',
  white: '#faf7ee',
  whiteEdge: '#7d735f',
  last: '#d65330',
} as const;

/** Mirrors renderGoBoardSvg's geometry and marks for a finished position:
 * lattice, heavier outer line, star points, coordinates (A to J without I,
 * 1 at the bottom), stones, and the last stone ringed inside its disc. */
function renderGoCardBoard(position: GoCardPosition, size: number): string {
  const boardSize = position.size as GoBoardSize;
  const geo = goBoardGeometry(boardSize, true);
  const { edge, pad } = geo;
  const far = edge - pad;
  const stoneR = 15;
  const font = boardSize === 19 ? 15 : boardSize === 13 ? 13.5 : 9.5;
  const mid = (pad - stoneR) / 2;
  const parts = [
    `<svg width="${size}" height="${size}" viewBox="0 0 ${edge} ${edge}"><rect width="${edge}" height="${edge}" fill="${GO_CARD.wood}"/>`,
  ];
  for (let i = 0; i < boardSize; i += 1) {
    const x = geo.x(i);
    const y = geo.y(i);
    parts.push(
      `<path d="M${pad} ${y}H${far}M${x} ${pad}V${far}" fill="none" stroke="${GO_CARD.ink}" stroke-width="1"/>`,
      `<text x="${x}" y="${edge - mid + font * 0.35}" fill="${GO_CARD.ink}" font-family="${OG_FONT}" font-size="${font}" font-weight="500" text-anchor="middle">${formatGoPoint(i, boardSize).slice(0, 1)}</text>`,
      `<text x="${mid}" y="${y + font * 0.35}" fill="${GO_CARD.ink}" font-family="${OG_FONT}" font-size="${font}" font-weight="500" text-anchor="middle">${i + 1}</text>`,
    );
  }
  parts.push(
    `<rect x="${pad}" y="${pad}" width="${far - pad}" height="${far - pad}" fill="none" stroke="${GO_CARD.ink}" stroke-width="1.6"/>`,
  );
  for (const { col, row } of intersectionStarPoints(boardSize))
    parts.push(`<circle cx="${geo.x(col)}" cy="${geo.y(row)}" r="3.4" fill="${GO_CARD.ink}"/>`);
  const dead = new Set(position.dead);
  const crosses: string[] = [];
  for (const [point, color] of position.board.entries()) {
    if (!color) continue;
    const x = geo.x(point % boardSize);
    const y = geo.y(Math.floor(point / boardSize));
    const isDead = dead.has(point);
    parts.push(
      `<circle data-go-stone="${point}" class="go-stone go-stone--${color}${isDead ? ' go-dead' : ''}" cx="${x}" cy="${y}" r="${stoneR}" fill="${color === 'black' ? GO_CARD.black : GO_CARD.white}" stroke="${color === 'black' ? GO_CARD.blackEdge : GO_CARD.whiteEdge}" stroke-width="1.2"${isDead ? ' opacity="0.42"' : ''}/>`,
    );
    // The accepted dead stones, faded and crossed as the live room draws them,
    // so the picture agrees with the count.
    if (isDead) {
      const d = 8.5;
      crosses.push(
        `<path class="go-dead-mark" data-go-dead="${point}" d="M${x - d} ${y - d}L${x + d} ${y + d}M${x + d} ${y - d}L${x - d} ${y + d}" fill="none" stroke="${GO_CARD.ink}" stroke-width="2" stroke-linecap="round"/>`,
      );
    }
  }
  parts.push(...crosses);
  // A scored game's territory as the review board draws it: a small square of
  // the owner's colour on each empty or dead point the count gave a side. The
  // cross reaches past the square, so both read on a dead stone.
  if (position.ownership) {
    const half = 5.5;
    for (const [point, owner] of position.ownership.entries()) {
      const color = position.board[point];
      if (!owner || (color && !dead.has(point))) continue;
      const x = geo.x(point % boardSize);
      const y = geo.y(Math.floor(point / boardSize));
      parts.push(
        `<rect class="go-territory go-territory--${owner}" data-go-territory="${point}" x="${x - half}" y="${y - half}" width="${half * 2}" height="${half * 2}" fill="${owner === 'black' ? GO_CARD.black : GO_CARD.white}" stroke="${GO_CARD.blackEdge}" stroke-width="${owner === 'black' ? 0.8 : 1.2}"/>`,
      );
    }
  }
  const last = position.lastMove;
  if (last !== null && position.board[last] && !dead.has(last))
    parts.push(
      `<circle class="go-last" data-go-last="${last}" cx="${geo.x(last % boardSize)}" cy="${geo.y(Math.floor(last / boardSize))}" r="7.2" fill="none" stroke="${GO_CARD.last}" stroke-width="2.6"/>`,
    );
  parts.push('</svg>');
  return parts.join('');
}

/** The review board's own renderer (board-render chinese-checkers-board.ts),
 * one geometry for page and card, with literal colours for resvg. Red's home
 * at the bottom, as the unflipped live board is drawn. */
function renderChineseCheckersCardBoard(
  position: ChineseCheckersCardPosition,
  width: number,
  height: number,
): string {
  return renderChineseCheckersBoardSvg({
    board: position.board,
    piecesPerSide: position.piecesPerSide,
    lastMovePath: position.lastMovePath,
    staticColors: true,
  }).replace(/^<svg /, `<svg width="${width}" height="${height}" `);
}

/** Chinese checkers piece colours, matching the static board palette. */
const CHINESE_CHECKERS_DISC = {
  red: { fill: '#c2362b', stroke: '#6b1e18' },
  blue: { fill: '#2b5fa8', stroke: '#18345c' },
} as const;

function seatDisc(ink: 'red' | 'blue', cx: number, cy: number): string {
  const disc = CHINESE_CHECKERS_DISC[ink];
  return `<circle cx="${cx}" cy="${cy}" r="${TOKEN_SIZE * 0.4}" fill="${disc.fill}" stroke="${disc.stroke}" stroke-width="2"/>`;
}

export type CardPlayer = {
  name: string;
  /** The seat's ink: red/black on the xiangqi family and jungle, white/black
   *  on the chess board, red/blue on the Chinese checkers diamond. */
  ink: Ink | 'white' | 'blue';
  /** The seat's score: "1", "0", "½", or a scored Go game's point total
   *  ("12.5"). Absent on a card with no result. */
  score?: string;
};

export type CardCaption = {
  /** The headline for a card without players (the variant, a rules title, a
   *  study name), one entry per line. Ignored when `players` is set. */
  title?: string[];
  /** Article headlines wrap across the column at a readable size. Opt-in keeps
   *  the established rules/study title layout unchanged. */
  wrapTitle?: boolean;
  /** Muted line under the title (the side to move), or under the variant on
   *  a game card. */
  subtitle?: string;
  /** A game's two seats. `top` is the side whose pieces start at the top of the
   *  board as drawn (black ink), `bottom` the side at the bottom (red ink): the
   *  names sit level with the board's back ranks, each behind a disc in its
   *  ink, so "which side was I" is read off the board, not decoded. */
  players?: {
    top: CardPlayer;
    bottom: CardPlayer;
    variant: string;
    /** A muted line under the variant: how the game ended, where the seat
     *  scores alone do not say it (Go's margin, "Black won by 6.5 points"). */
    result?: string;
  };
};

/** Noto Sans Bold, roughly: Latin ~0.56 em, CJK a full em. */
function textWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) em += /[　-鿿＀-￯]/.test(ch) ? 1 : 0.56;
  return em * size;
}

function fit(text: string, base: number, min: number, maxWidth: number): number {
  const w = textWidth(text, base);
  return w <= maxWidth ? base : Math.max(min, Math.floor(base * (maxWidth / w)));
}

/** Break a headline into at most two lines when it is too wide for the column
 *  at its base size, so a long engine name keeps its size rather than shrinking
 *  to a whisper. The break is the most BALANCED one whose lines both fit (or,
 *  failing that, the most balanced one), never the longest first line: that
 *  orphans a trailing "4" under "Fairy-Stockfish Level". */
function breakLine(text: string, size: number, maxWidth: number): string[] {
  if (textWidth(text, size) <= maxWidth) return [text];
  const words = text.split(' ');
  if (words.length < 2) return [text];
  let best: { lines: string[]; score: number } | null = null;
  for (let i = 1; i < words.length; i += 1) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const widths = lines.map((line) => textWidth(line, size));
    const fits = widths.every((w) => w <= maxWidth);
    const score = (fits ? 0 : 1e6) + Math.abs(widths[0]! - widths[1]!);
    if (!best || score < best.score) best = { lines, score };
  }
  return best?.lines ?? [text];
}

/** Article titles can be full sentences. Wrap whole words (CJK at character
 *  boundaries), with a conservative width budget for Noto Sans Bold. Combining
 *  accents occupy no advance, so Vietnamese stays with its base character. */
function articleTitleLines(text: string, size: number, maxWidth: number): string[] {
  const width = (line: string) => {
    let em = 0;
    for (const ch of line.normalize('NFC')) {
      if (/\p{Mark}/u.test(ch)) continue;
      em += /[　-鿿＀-￯]/.test(ch) ? 1.05 : /[MW@]/.test(ch) ? 1 : 0.65;
    }
    return em * size;
  };
  const tokens =
    text.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|\s+/gu,
    ) ?? [];
  // Closing punctuation never opens a line: it wraps with the character before it.
  const units: string[] = [];
  for (const token of tokens) {
    if (units.length && /^[，。、：；！？）」』】]/u.test(token)) units[units.length - 1] += token;
    else units.push(token);
  }
  const lines: string[] = [];
  let line = '';
  let separator = '';
  for (const token of units) {
    if (/^\s+$/.test(token)) {
      separator = ' ';
      continue;
    }
    if (line && width(line + separator + token) > maxWidth) {
      lines.push(line);
      line = '';
    }
    // An unusually long unbroken word still stays inside the column.
    for (const ch of (line ? separator : '') + token) {
      if (line && width(line + ch) > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += ch;
    }
    separator = '';
  }
  if (line) lines.push(line);
  return lines;
}

function brandLine(x: number, y: number): string {
  return `<text x="${x}" y="${y}" fill="#8b9289" font-family="${OG_FONT}" font-size="30" font-weight="600" letter-spacing="1">mistboard.com</text>`;
}

function isJungleGrid(board: Extract<PositionOgBoard, { kind: 'grid' }>): boolean {
  return board.tiles.some((t) => !t.hidden && t.mark.kind === 'text');
}

// The caption's type scale, fixed so every game card reads the same: a name
// never grows to fill a column or shrinks to fit one (it wraps first), and the
// variant and brand keep their ratio to it.
const NAME_SIZE = 40;
const NAME_MIN = 30;
const SCORE_SIZE = 40;
const TOKEN_SIZE = 56;
const VARIANT_SIZE = 38;
const VARIANT_MIN = 26;
const RESULT_SIZE = 30;

/** The seat's king piece, drawn the way the board draws it: the general on
 *  the xiangqi family, the lion on the jungle boards, the cburnett king on the
 *  chess board (white or black ink means chess). */
function seatToken(
  art: CardArt,
  ink: CardPlayer['ink'],
  cx: number,
  cy: number,
  jungle: boolean,
  pieceSet: CardPieceSet,
): string {
  if (ink === 'white') return chessKing('white', cx, cy);
  if (ink === 'blue') return seatDisc('blue', cx, cy);
  if (jungle) return jungleToken(art, cx, cy, TOKEN_SIZE, ink, 'lion');
  return piece(
    cx,
    cy,
    TOKEN_SIZE,
    xiangqiPiece(art, ink, 'general', 'general', TOKEN_SIZE, pieceSet),
  );
}

function chessKing(color: 'white' | 'black', cx: number, cy: number): string {
  const svg = PIECE_SVGS[`${color}:king`] ?? '';
  const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const scale = TOKEN_SIZE / 45;
  return `<g transform="translate(${cx - TOKEN_SIZE / 2} ${cy - TOKEN_SIZE / 2}) scale(${scale})">${inner}</g>`;
}

/** A game card's column: one row per seat, level with that seat's back rank
 *  (black at the board's top, red at its bottom) behind that seat's own king
 *  piece (the general, or the jungle lion) with its score at the row's right
 *  edge, so the side and the result are read off the pieces; the variant and
 *  the brand centred between the rows (the termination stays in the page
 *  description: a score is a result, a clause is a caption). Chosen over a
 *  scoreboard stacked at the top (2026-09-12): the vertical position is itself
 *  the "which side" cue, and the column stays filled. */
function playerRows(
  players: NonNullable<CardCaption['players']>,
  art: CardArt,
  x: number,
  width: number,
  boardY: number,
  boardHeight: number,
  jungleInk: boolean,
  chess: boolean,
  stones: boolean,
  discs: boolean,
  pieceSet: CardPieceSet,
): string[] {
  const gap = 16;
  const nameX = x + TOKEN_SIZE + gap;
  const hasScore = Boolean(players.top.score || players.bottom.score);
  // Room for the widest score: a Go total ("43.5") is wider than a "1".
  const scoreW = hasScore
    ? Math.max(
        SCORE_SIZE * 0.7,
        textWidth(players.top.score ?? '', SCORE_SIZE),
        textWidth(players.bottom.score ?? '', SCORE_SIZE),
      ) + 24
    : 0;
  const nameW = width - (nameX - x) - scoreW;
  // A long name (an engine's) wraps before it shrinks; only a single word too
  // wide for the column shrinks, and never below NAME_MIN.
  const lines = (name: string) => breakLine(name, NAME_SIZE, nameW);
  const topLines = lines(players.top.name);
  const bottomLines = lines(players.bottom.name);
  const size = Math.min(
    ...[...topLines, ...bottomLines].map((line) => fit(line, NAME_SIZE, NAME_MIN, nameW)),
  );
  const lineGap = size * 1.12;
  const row = (player: CardPlayer, nameLines: string[], firstBaseline: number) => {
    const cx = x + TOKEN_SIZE / 2;
    const cy = firstBaseline - size * 0.36;
    const token = discs
      ? seatDisc(player.ink === 'blue' ? 'blue' : 'red', cx, cy)
      : stones
        ? `<circle cx="${cx}" cy="${cy}" r="${TOKEN_SIZE * 0.44}" fill="${player.ink === 'black' ? '#222' : '#faf7ee'}" stroke="${player.ink === 'black' ? '#080808' : '#8a806d'}" stroke-width="2"/>`
        : chess
          ? chessKing(player.ink === 'white' ? 'white' : 'black', cx, cy)
          : seatToken(art, player.ink, cx, cy, jungleInk, pieceSet);
    const score = player.score
      ? `<text x="${x + width}" y="${firstBaseline}" text-anchor="end" fill="#e5e9df" font-family="${OG_FONT}" font-size="${SCORE_SIZE}" font-weight="700">${escapeXml(player.score)}</text>`
      : '';
    return [
      token,
      ...nameLines.map(
        (line, index) =>
          `<text x="${nameX}" y="${firstBaseline + index * lineGap}" fill="#f3f4f6" font-family="${OG_FONT}" font-size="${size}" font-weight="700">${escapeXml(line)}</text>`,
      ),
      score,
    ].join('');
  };

  const topY = boardY + 8 + size;
  const bottomY = boardY + boardHeight - 10 - (bottomLines.length - 1) * lineGap;
  const midY = (topY + (topLines.length - 1) * lineGap + bottomY) / 2;
  // A long label (a broadcast event's name) wraps like a name rather than
  // running off the card; a one-line label sits exactly where it always did.
  // The width estimate runs narrow on bold Latin, hence the margin; a label
  // still too long for two lines shrinks, never below VARIANT_MIN.
  const variantWidth = width * 0.9;
  const variantLines = breakLine(players.variant, VARIANT_SIZE, variantWidth);
  const variantSize = Math.min(
    ...variantLines.map((line) => fit(line, VARIANT_SIZE, VARIANT_MIN, variantWidth)),
  );
  const variantGap = variantSize * 1.15;
  const resultSize = players.result ? fit(players.result, RESULT_SIZE, VARIANT_MIN, width) : 0;
  const resultGap = players.result ? resultSize * 1.35 : 0;
  const variantY = midY - 6 - ((variantLines.length - 1) * variantGap + resultGap) / 2;
  const variantFoot = variantY + (variantLines.length - 1) * variantGap;
  return [
    row(players.top, topLines, topY),
    ...variantLines.map(
      (line, index) =>
        `<text x="${x}" y="${variantY + index * variantGap}" fill="#c9cfc3" font-family="${OG_FONT}" font-size="${variantSize}" font-weight="600">${escapeXml(line)}</text>`,
    ),
    players.result
      ? `<text x="${x}" y="${variantFoot + resultGap}" fill="#b8bfb3" font-family="${OG_FONT}" font-size="${resultSize}" font-weight="600">${escapeXml(players.result)}</text>`
      : '',
    brandLine(x, variantFoot + resultGap + VARIANT_SIZE * 1.3),
    row(players.bottom, bottomLines, bottomY),
  ];
}

/** The board alone, drawn at the origin at `width` x `height` (boardSize's
 *  numbers for the slot it goes in); the card frames place it. */
function renderBoardInner(
  board: CardBoard,
  art: CardArt,
  width: number,
  height: number,
  pieceSet: CardPieceSet,
  edgeToEdge = false,
): string {
  switch (board.kind) {
    case 'gomoku':
      return renderGomokuBoard(board.position, height);
    case 'go':
      return renderGoCardBoard(board.position, height);
    case 'chinese-checkers':
      return renderChineseCheckersCardBoard(board.position, width, height);
    case 'intersection':
      return renderIntersection(board, art, height, pieceSet);
    case 'grid':
      return renderGrid(board, art, width, height, pieceSet);
    case 'jungle':
      return renderJungle(board, art, height);
    case 'chess':
      // The composition centres its board on the canvas width it is given, so a
      // canvas of exactly the board's width puts it at the origin.
      return renderBoardComposition({
        layout: 'single',
        canvasWidth: width,
        boardY: 0,
        boardSize: height,
        palette: BROWN_PALETTE,
        fogStyle: 'solid',
        ...(edgeToEdge ? { cornerRadius: 0 } : {}),
        boards: [
          {
            pieces: board.pieces,
            fogSquares: board.fogSquares ? [...board.fogSquares] : undefined,
            orientation: board.orientation ?? 'white',
          },
        ],
      });
    default: {
      const unreachable: never = board;
      throw new Error(`card board: unhandled ${String(unreachable)}`);
    }
  }
}

/**
 * A finished board card: the board at full height on the left, the caption in
 * the column beside it, the brand at the column's foot. `board` is the public
 * projection og-position.ts resolves; `art` is loadCardArt's map (or an empty
 * map for the glyph fallback); `pieceSet` picks the xiangqi family's pieces.
 */
export function renderBoardCard(
  board: CardBoard,
  art: CardArt,
  caption: CardCaption,
  pieceSet: CardPieceSet = 'international',
): string {
  const { width, height } = boardSize(board);
  const boardX = CARD_BOARD_X;
  const boardY = CARD_PAD + (CARD_BOARD_HEIGHT - height) / 2;
  const inner = renderBoardInner(board, art, width, height, pieceSet);
  const columnX = boardX + width + CAPTION_GAP;
  const columnW = CAPTION_RIGHT - columnX;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${CARD_BG}"/>`,
    `<svg x="${boardX}" y="${boardY}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${inner}</svg>`,
  ];

  const jungleInk = board.kind === 'jungle' || (board.kind === 'grid' && isJungleGrid(board));
  if (caption.players) {
    parts.push(
      ...playerRows(
        caption.players,
        art,
        columnX,
        columnW,
        boardY,
        height,
        jungleInk,
        board.kind === 'chess',
        board.kind === 'gomoku' || board.kind === 'go',
        board.kind === 'chinese-checkers',
        pieceSet,
      ),
      `</svg>`,
    );
    return parts.join('');
  }

  // No players: the title from the column's top, the brand at its foot.
  const titleBase = 52;
  const titleLines = (caption.title ?? []).flatMap((line) =>
    caption.wrapTitle
      ? articleTitleLines(line, titleBase, columnW)
      : breakLine(line, titleBase, columnW),
  );
  const titleSize = caption.wrapTitle
    ? titleBase
    : Math.min(...titleLines.map((line) => fit(line, titleBase, 30, columnW)));
  let y = boardY + 24 + titleSize;
  for (const line of titleLines) {
    parts.push(
      `<text x="${columnX}" y="${y}" fill="#f3f4f6" font-family="${OG_FONT}" font-size="${titleSize}" font-weight="700">${escapeXml(line)}</text>`,
    );
    y += titleSize * 1.18;
  }
  if (caption.subtitle) {
    y += 14;
    const size = fit(caption.subtitle, 32, 22, columnW);
    parts.push(
      `<text x="${columnX}" y="${y}" fill="#b8bfb3" font-family="${OG_FONT}" font-size="${size}" font-weight="600">${escapeXml(caption.subtitle)}</text>`,
    );
  }
  parts.push(brandLine(columnX, boardY + height - 4), `</svg>`);
  return parts.join('');
}

// ── Aspect cards ──────────────────────────────────────────────────────────────

/** The extra shapes an Article's JSON-LD offers beside the wide card. Google
 *  crops the wide card to a square in some surfaces, which cut the caption off;
 *  these are framed for their own shape instead. */
export const CARD_ASPECTS = ['16x9', '4x3', '1x1'] as const;
export type CardAspect = (typeof CARD_ASPECTS)[number];

/** Each aspect's frame in SVG units. Rasterised at OG_CARD_ZOOM (2) that is
 *  1920x1080, 1600x1200 and 1200x1200; at these units the board comes out the
 *  same size as on the wide card (552 to 492 tall against 582), so pieces,
 *  lines and art mip levels match it. */
export const CARD_ASPECT_FRAMES: Record<CardAspect, { width: number; height: number }> = {
  '16x9': { width: 960, height: 540 },
  '4x3': { width: 800, height: 600 },
  '1x1': { width: 600, height: 600 },
};

export function isCardAspect(value: string): value is CardAspect {
  return (CARD_ASPECTS as readonly string[]).includes(value);
}

/**
 * The board alone, centred in an aspect frame: no caption and no brand. The
 * board owns the frame, and centring it means any further centre crop (a
 * square cut of the 16:9 card) still reads as a board. A caption is left off on
 * purpose: these images sit beside the page title in search, which already says
 * what the wide card's caption says, and text is what a crop cuts. The square
 * runs the board to the frame's edge on its own wood, so the frame leaves no
 * dark border at the tiny size search shows it.
 */
export function renderBoardAspectCard(
  board: CardBoard,
  art: CardArt,
  aspect: CardAspect,
  pieceSet: CardPieceSet = 'international',
): string {
  const frame = CARD_ASPECT_FRAMES[aspect];
  const pad = aspect === '1x1' ? 0 : CARD_PAD;
  const { width, height } = boardSize(
    board,
    frame.height - 2 * pad,
    Math.min(CARD_BOARD_MAX_WIDTH, frame.width - 2 * pad),
  );
  const boardX = (frame.width - width) / 2;
  const boardY = (frame.height - height) / 2;
  const edgeToEdge = aspect === '1x1';
  const inner = renderBoardInner(board, art, width, height, pieceSet, edgeToEdge);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}" viewBox="0 0 ${frame.width} ${frame.height}">`,
    `<rect width="${frame.width}" height="${frame.height}" fill="${edgeToEdge ? boardWood(board) : CARD_BG}"/>`,
    `<svg x="${boardX}" y="${boardY}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${inner}</svg>`,
    edgeToEdge ? jungleSideLines(board, boardX, width, frame.height) : '',
    `</svg>`,
  ].join('');
}

/** A narrow Jungle board's outer edges, for a frame painted the board's own
 *  colour: the board has no outline, so its cells would run on into the frame. */
function jungleSideLines(board: CardBoard, x: number, width: number, height: number): string {
  if (x <= 0 || boardWood(board) !== JUNGLE.land) return '';
  return [x, x + width]
    .map(
      (lineX) =>
        `<line x1="${lineX}" y1="0" x2="${lineX}" y2="${height}" stroke="${JUNGLE.grid}" stroke-width="1"/>`,
    )
    .join('');
}

/** The colour a board is painted on, for a frame that should read as more board. */
function boardWood(board: CardBoard): string {
  if (board.kind === 'jungle' || (board.kind === 'grid' && isJungleGrid(board))) return JUNGLE.land;
  return BOARD_BG;
}
