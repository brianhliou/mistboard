// Jungle-family look, split into the TWO axes it actually has (2026-07-26):
//
//   BOARD  'illustrated' — painted grass/water terrain + the dobutsu den/trap tiles.
//          'bare'        — flat tan land, flat water, vector den/trap marks.
//   PIECES 'animals'     — the dobutsu PNG cutouts (jungle-art.ts).
//          'characters'  — the animal's character (Noto Sans SC Bold, baked to
//                          paths) with its capture rank in the top-left corner.
//
// They were one 'skin' toggle at first, which could not express the combination
// that won: animal pieces ON the bare board. Board texture and piece face are
// independent choices, so they are independent settings.
//
// DEFAULT: animals on bare. The animal faces carry the piece identity for players
// who do not read the characters (the whole point of an English-first surface),
// while the flat board drops the illustrated texture that pulled against the rest
// of the product's look.
//
// The den/trap marks come from LUCIDE — the same designer-drawn set the rest of
// the app's icons come from (see ui-icon.ts) — rather than the painted
// den.png/trap.png (which bake a grass texture into their background and patch
// oddly on a flat board) or hand-rolled shapes. House reads as the den; Crosshair
// is the trap, and happens to match the painted trap tile's silhouette.

import { JUNGLE_GLYPH_PATHS } from '@mistboard/board-render';
import type { JungleColor, JunglePieceRole } from '@mistboard/game';
import { Crosshair, House, type IconNode } from 'lucide';
import {
  framedTokenSvg,
  JUNGLE_ART,
  type JungleCueBadgeSpec,
  jungleCueBadgeSvg,
  jungleTokenSquare,
} from './jungle-art.js';

export type JungleBoardSkin = 'illustrated' | 'bare';
export type JunglePieceSkin = 'animals' | 'characters';

export const DEFAULT_JUNGLE_BOARD_SKIN: JungleBoardSkin = 'bare';
export const DEFAULT_JUNGLE_PIECE_SKIN: JunglePieceSkin = 'animals';

export function isJungleBoardSkin(value: unknown): value is JungleBoardSkin {
  return value === 'illustrated' || value === 'bare';
}

export function isJunglePieceSkin(value: unknown): value is JunglePieceSkin {
  return value === 'animals' || value === 'characters';
}

/** Character per role, the face of a printed (unillustrated) set. Simplified 猫
 *  and 狮, as on the sets sold in the mainland; the other six are the same in
 *  both scripts. Every glyph is baked to a path (scripts/bake-jungle-glyphs.mjs). */
const GLYPH: Record<JunglePieceRole, string> = {
  rat: '鼠',
  cat: '猫',
  dog: '狗',
  wolf: '狼',
  leopard: '豹',
  tiger: '虎',
  lion: '狮',
  elephant: '象',
};

/** Capture rank, 1 (rat) to 8 (elephant). The rat-takes-elephant exception is a
 *  rule, not a rank, so it is not encoded here. */
const RANK: Record<JunglePieceRole, number> = {
  rat: 1,
  cat: 2,
  dog: 3,
  wolf: 4,
  leopard: 5,
  tiger: 6,
  lion: 7,
  elephant: 8,
};

export function jungleRoleGlyph(role: JunglePieceRole): string {
  return GLYPH[role];
}

export function jungleRoleRank(role: JunglePieceRole): number {
  return RANK[role];
}

/** Flat terrain colours for the bare board, in the board's own warm family. */
export const JUNGLE_BARE_TERRAIN = {
  water: '#8fb9c9',
  /** Den/trap tile tints — present enough to read as special ground, quiet enough
   *  that the tokens stay the loudest thing on the board. */
  den: '#d8b06a',
  trap: '#e8d3ae',
  /** Ink for the vector den/trap marks. */
  mark: '#8a6534',
} as const;

/** How far the trap mark is softened against the den's full-strength ink.
 *  Applied as a GROUP opacity, never as a translucent stroke colour: see
 *  lucideMarkSvg. */
const TRAP_MARK_OPACITY = 0.75;

// Lucide icons are IconNode data ([tag, attrs][]) drawn on a 24-unit box with
// stroke-based geometry. The board renderers build SVG STRINGS (they also run in
// the static/OG pipeline), so serialize the node rather than using lucide's
// DOM createElement the way ui-icon.ts does.
const LUCIDE_BOX = 24;

// Softening is a GROUP opacity, not a translucent stroke colour. A Lucide icon is
// several separate stroked elements, so a translucent stroke composites once per
// element and every overlap doubles up: Crosshair's four ticks end exactly on the
// circle's centreline with round caps, and at rgba(...,0.75) those four contact
// points rendered at 0.947 ink against the circle's own 0.755 (measured). Nothing
// overlapped the circle geometrically, but four patches ~25% darker than the curve
// they sat on read as bumps pushing out of it. A group opacity flattens the icon
// first and composites the result once, so overlaps cost nothing.
function lucideMarkSvg(
  icon: IconNode,
  cx: number,
  cy: number,
  size: number,
  color: string,
  opts: { opacity?: number; strokeWidth?: number } = {},
): string {
  const { opacity, strokeWidth = 2 } = opts;
  const scale = size / LUCIDE_BOX;
  const body = icon
    .map(([tag, attrs]) => {
      const serialized = Object.entries(attrs)
        .map(([key, value]) => `${key}="${value}"`)
        .join(' ');
      return `<${tag} ${serialized}/>`;
    })
    .join('');
  const softness = opacity === undefined ? '' : ` opacity="${opacity}"`;
  return (
    `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${scale})"${softness} fill="none" ` +
    `stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">` +
    `${body}</g>`
  );
}

/** The den (the square you must reach): a tinted tile under Lucide's House. */
export function jungleBareDenSvg(x: number, y: number, cell: number): string {
  const tile = `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${JUNGLE_BARE_TERRAIN.den}"/>`;
  return (
    tile + lucideMarkSvg(House, x + cell / 2, y + cell / 2, cell * 0.52, JUNGLE_BARE_TERRAIN.mark)
  );
}

/** The trap (where any animal can be taken): a tinted tile under Lucide's Crosshair. */
export function jungleBareTrapSvg(x: number, y: number, cell: number): string {
  const tile = `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${JUNGLE_BARE_TERRAIN.trap}"/>`;
  return (
    tile +
    lucideMarkSvg(Crosshair, x + cell / 2, y + cell / 2, cell * 0.5, JUNGLE_BARE_TERRAIN.mark, {
      opacity: TRAP_MARK_OPACITY,
    })
  );
}

/** The settings tile's sample: the red elephant in the set, as the xiangqi
 *  tiles show the red general. */
export function junglePieceTilePreview(skin: JunglePieceSkin): string {
  const draw = skin === 'characters' ? characterTokenSvg : framedTokenSvg;
  return (
    '<svg viewBox="0 0 100 100" aria-hidden="true">' +
    draw({ cx: 50, cy: 50, size: 96, ink: 'red', role: 'elephant' }) +
    '</svg>'
  );
}

export type PlainTokenOptions = {
  cx: number;
  cy: number;
  /** Nominal token size — the same value the animal token is sized from. */
  size: number;
  ink: JungleColor;
  role: JunglePieceRole;
  ringStrokeRatio?: number;
  filterId?: string;
  /** PROTOTYPE: the river-ability badge. Skin-independent -- it describes the RULE,
   *  not the art -- so both token skins draw the identical mark. */
  cueBadge?: boolean;
  cueBadgeOverrides?: Partial<JungleCueBadgeSpec>;
  /** The size the river badge is drawn from; defaults to `size` (see framedTokenSvg). */
  badgeSize?: number;
};

/** Character-set inks. Red is the Jungle red; the second side is a clear blue
 *  rather than the slate `JUNGLE_ART.ink.black`, because here the ink is the ONLY
 *  thing that tells the sides apart (the animal art carries its own red and blue
 *  bodies, a character does not). The side is branded Blue, as in Dobutsu. */
export const JUNGLE_CHARACTER_INK: Record<JungleColor, string> = {
  red: '#b5322b',
  black: '#2b5a87',
};

// Placement in units of the token size (the baked glyphs are in a 100-unit box).
// The rank sits in the top-left corner, as on printed sets that number the
// corner; the river and jump badges sit on the bottom-right corner. Both lie on
// one diagonal, so the character is centred between them and sized to clear
// both boxes (2026-12-03: at 0.52 of the token, nudged bottom-right, it ran
// under the badge). The board draws the badge from 0.9 of a cell against a
// token of ~1.08 cells, so its centre sits ~0.32 of the token from the token
// centre; jungle-piece-set.test.ts pins the clearance at every token size.
// The rank is sized for a phone board (a ~44 px token keeps a ~9 px digit).
const CHAR_SCALE = 0.0099; // a ~44-unit glyph to ~0.44 of the token
const CHAR_OFFSET = [0.005, 0.005] as const;
const RANK_SCALE = 0.0066;
const RANK_OFFSET = [-0.3, -0.3] as const;

function bakedGlyph(
  ch: string,
  cx: number,
  cy: number,
  scale: number,
  fill: string,
  attrs = '',
): string {
  const glyph = JUNGLE_GLYPH_PATHS[ch];
  if (!glyph) throw new Error(`jungle glyph ${ch} is not baked`);
  const [x1, y1, x2, y2] = glyph.box;
  const f = (n: number) => Number(n.toFixed(3));
  return (
    `<path${attrs} d="${glyph.d}" fill="${fill}" transform="translate(${f(cx)} ${f(cy)}) ` +
    `scale(${f(scale)}) translate(${f(-(x1 + x2) / 2)} ${f(-(y1 + y2) / 2)})"/>`
  );
}

/** The character token: the same cream rounded square + ring as the animal token,
 *  with the animal's character and its capture rank in place of the cutout, drawn
 *  from paths baked from Noto Sans SC Bold (the Simplified xiangqi set's font).
 *  Sharing the geometry means a swap never moves a piece or breaks a last-move mark. */
export function characterTokenSvg(opts: PlainTokenOptions): string {
  const { cx, cy, size, ink, role, ringStrokeRatio, filterId, cueBadge, cueBadgeOverrides } = opts;
  const faceHalf = size * JUNGLE_ART.discRadiusRatio;
  const ringHalf = size * JUNGLE_ART.ringRadiusRatio;
  const ringW = size * (ringStrokeRatio ?? JUNGLE_ART.ringStrokeRatio);
  const inkHex = JUNGLE_CHARACTER_INK[ink];
  const open = filterId ? `<g filter="url(#${filterId})">` : '<g>';
  return [
    open,
    jungleTokenSquare(cx, cy, faceHalf, `fill="${JUNGLE_ART.discFill}"`),
    bakedGlyph(
      GLYPH[role],
      cx + size * CHAR_OFFSET[0],
      cy + size * CHAR_OFFSET[1],
      size * CHAR_SCALE,
      inkHex,
      ' data-jungle-glyph',
    ),
    bakedGlyph(
      String(RANK[role]),
      cx + size * RANK_OFFSET[0],
      cy + size * RANK_OFFSET[1],
      size * RANK_SCALE,
      inkHex,
      ' data-jungle-rank',
    ),
    jungleTokenSquare(cx, cy, ringHalf, `fill="none" stroke="${inkHex}" stroke-width="${ringW}"`),
    `</g>`,
    cueBadge
      ? jungleCueBadgeSvg(cx, cy, opts.badgeSize ?? size, role, ink, cueBadgeOverrides ?? {})
      : '',
  ].join('');
}
