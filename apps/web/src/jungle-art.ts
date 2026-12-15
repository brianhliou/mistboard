// Shared Jungle / Flip Jungle art recipe — the SINGLE source of truth for the dobutsu
// token + terrain look, imported by the vanilla board (jungle-render.ts) and the flip board
// (jungle-flip-render.ts). Adjust the
// look here once and every jungle surface follows.
//
// CANONICAL: this recipe + the in-app piece set (apps/web/public/.../dobutsu) are the
// source of truth. No copy lives elsewhere: the jungle posts that drew a blog widget
// moved to mistboard articles (2026-10), which render through this recipe.

import { JUNGLE_GLYPH_PATHS } from '@mistboard/board-render/generated/jungle-glyph-paths';
import type { JungleColor, JunglePieceRole } from '@mistboard/game';
import {
  JUNGLE_COLORS,
  JUNGLE_JUMP_DIRS,
  JUNGLE_RANK,
  jungleRoleMayEnterWater,
} from '@mistboard/game/variants-jungle';
import { roundPieceBox } from './board-metrics.js';

// The composition spec. Ratios are relative to the token's nominal size (a cell-sized
// box), so e.g. a 1.55px ring stroke at a 48px cell is 1.55/48 ≈ 0.032.
//
// 2026-10-14 (the grid-board piece look, Brian): a token is a rounded square, not a
// disc. The cream face stops at the ring and the ring sits on the edge, 2.8 wide per
// 46 of half-width with corners of 14 per 46, the same square the xiangqi family
// draws on its grid boards. On a board the outer edge spans the whole cell
// (jungleTokenSize; 98% until 2026-10-15, see JUNGLE_TOKEN_REACH).
export const JUNGLE_ART = {
  /** Cream face under every revealed animal, out to the ring. */
  discFill: '#fff2cf',
  /** Ink by side: the last-move tint, the river badge and the character skin. */
  ink: { red: '#b5322b', black: '#28323c' } as Record<JungleColor, string>,
  /** The animal token's ring, one dark colour for both sides (Brian, 2026-10-14):
   *  the animal art is filled red or slate by side, so the ring need not say it. */
  animalRing: '#28323c',
  /** Cream face half-width ÷ token size (to the ring, not past it). */
  discRadiusRatio: 0.45,
  /** Ring half-width ÷ token size. */
  ringRadiusRatio: 0.45,
  /** Ring stroke width ÷ token size: 2.8 per 46 of the ring's half-width. */
  ringStrokeRatio: 0.0274,
  /** Corner radius per unit of half-width (14 per 46). */
  cornerPerHalf: 14 / 46,
  /** Per-role art trim so silhouettes sit consistently inside the disc; default 1. The
   *  v2 "Dobutsu Minimal" masters are pre-fitted (per-animal optical sizing baked into
   *  the PNGs), so no trims — adjust sizing in the masters, not here. */
  fit: {} as Partial<Record<JunglePieceRole, number>>,
  /** Soft drop-shadow, kept for callers that ask for one; the boards no longer do
   *  (2026-10-14: no shadow on the new tokens). */
  shadow: { dx: 0, dy: 1.5, std: 1, color: '#3a2c20', opacity: 0.34 },
  /** Flip Jungle face-down tile: a flat jade rounded square (neutral, the deal is
   *  hidden from both sides), the same outer size and shape as a face-up token, so
   *  its reach is JUNGLE_TOKEN_REACH's. Black edge like banqi's back (Brian, 2026-10-28).
   *  Ratios ÷ cell. The stroke is a face-up token's ring (ringStrokeRatio over
   *  the token's outer span), so a tile's outline keeps one weight when it
   *  turns over (Brian, 2026-10-28: "standardize... to the thinner one"). */
  faceDown: {
    fill: '#2f8f6b',
    stroke: '#202427',
    reach: 1,
    strokeRatio: 0.0274 / (2 * 0.45 + 0.0274),
  },
} as const;

/** A token's outer edge (ring included) as a share of the cell on a board: the
 *  whole cell (2026-10-15; was 0.98). The boards draw grid lines on interior cell
 *  boundaries only, never a perimeter, so at 0.98 a tile in an edge cell stopped
 *  half a unit short of the board edge and showed a strip of grass against the
 *  frame, while between cells the grid line hid the same gap. At 1 an edge tile
 *  meets the board edge and two neighbours' rings meet on the grid line. */
export const JUNGLE_TOKEN_REACH = 1;

/** The nominal token size whose outer edge spans JUNGLE_TOKEN_REACH of the cell:
 *  the ring's outer half-width is size × (ringRadiusRatio + ringStrokeRatio / 2). */
export function jungleTokenSize(cell: number): number {
  const outerPerSize = 2 * JUNGLE_ART.ringRadiusRatio + JUNGLE_ART.ringStrokeRatio;
  return roundPieceBox((cell * JUNGLE_TOKEN_REACH) / outerPerSize);
}

/** A rounded square centred on (cx, cy), `half` from centre to edge. */
export function jungleTokenSquare(cx: number, cy: number, half: number, attrs: string): string {
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return `<rect x="${r(cx - half)}" y="${r(cy - half)}" width="${r(2 * half)}" height="${r(2 * half)}" rx="${r(half * JUNGLE_ART.cornerPerHalf)}" ${attrs}/>`;
}

const PIECES_DIR = '/piece-sets/jungle/dobutsu';
const BOARD_DIR = '/piece-sets/jungle/dobutsu/board';
/** Cache-buster for the piece PNGs; bump when the art in public/ changes. v2 = the
 *  "Dobutsu Minimal" edition (2026-07-02); v3 = the same art palette-quantized
 *  (2026-12-13). */
const PIECES_VERSION = 3;
/** Cache-buster for board terrain PNGs; bump when board art in public/ changes.
 *  v3 = grass, water, den and trap palette-quantized (2026-12-13); flip-board
 *  kept its original bytes because the quantized one failed the banding gate. */
const BOARD_VERSION = 3;

/** Dobutsu animal cutout href. */
export function jungleDobutsuPieceHref(color: JungleColor, role: JunglePieceRole): string {
  return `${PIECES_DIR}/${color}-${role}.png?v=${PIECES_VERSION}`;
}

/** Every animal cutout a Jungle board can draw: both colours, rat to elephant. */
export function jungleDobutsuPieceHrefs(): string[] {
  const roles = Object.keys(JUNGLE_RANK) as JunglePieceRole[];
  return JUNGLE_COLORS.flatMap((color) => roles.map((role) => jungleDobutsuPieceHref(color, role)));
}

/** Board terrain / tile art href: 'grass' | 'water' | 'den' | 'trap' | 'flip-board' | 'flip-back'. */
export function jungleBoardAssetHref(name: string): string {
  return `${BOARD_DIR}/${name}.png?v=${BOARD_VERSION}`;
}

/** A `<defs>` drop-shadow filter (not CSS, so it also renders in the rsvg/resvg OG pipeline). */
export function jungleShadowFilterDef(id: string): string {
  const { dx, dy, std, color, opacity } = JUNGLE_ART.shadow;
  return (
    `<filter id="${id}" x="-25%" y="-25%" width="150%" height="160%">` +
    `<feDropShadow dx="${dx}" dy="${dy}" stdDeviation="${std}" flood-color="${color}" flood-opacity="${opacity}"/>` +
    `</filter>`
  );
}

/** An <image> that covers its box (the terrain/tile layers). */
export function jungleCoverImage(href: string, x: number, y: number, w: number, h: number): string {
  return `<image href="${href}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/>`;
}

/** Side inks used for character tokens and corner rank numerals. Red is the
 *  Jungle red; the second side is a clear blue matching the Blue side branding
 *  so the sides read distinctly on the cream face. */
export const JUNGLE_CHARACTER_INK: Record<JungleColor, string> = {
  red: '#b5322b',
  black: '#2b5a87',
};

// Placement in units of the token size (the baked glyphs are in a 100-unit box).
// Sized for a phone board so a ~44 px token keeps a ~9 px digit.
const RANK_SCALE = 0.0066;
const RANK_OFFSET = [-0.3, -0.3] as const;
// Cream halo painted behind the fill (in the baked glyph's 100-unit box) so the
// corner digit stays crisp when an elephant ear or lion mane passes near it.
// The animal cutout, in units of the token size: midway between the old
// ranks-on (0.94, nudged 0.025/0.03 down-right) and ranks-off (1.0, centred)
// sizes, used in both states.
const ANIMAL_ART_SCALE = 0.97;
const ANIMAL_ART_OFFSET = [0.0125, 0.015] as const;
const RANK_HALO_ATTRS = ` paint-order="stroke" stroke="${JUNGLE_ART.discFill}" stroke-width="11" stroke-linejoin="round"`;

export function bakedJungleGlyph(
  ch: string,
  cx: number,
  cy: number,
  scale: number,
  fill: string,
  attrs = '',
  extraAttrs = '',
): string {
  const glyph = JUNGLE_GLYPH_PATHS[ch];
  if (!glyph) throw new Error(`jungle glyph ${ch} is not baked`);
  const [x1, y1, x2, y2] = glyph.box;
  const f = (n: number) => Number(n.toFixed(3));
  return (
    `<path${attrs} d="${glyph.d}" fill="${fill}" transform="translate(${f(cx)} ${f(cy)}) ` +
    `scale(${f(scale)}) translate(${f(-(x1 + x2) / 2)} ${f(-(y1 + y2) / 2)})"${extraAttrs}/>`
  );
}

/** Crisp top-left capture rank numeral (1-8) from the baked Noto Sans SC Bold paths. */
export function jungleRankGlyphSvg(
  cx: number,
  cy: number,
  size: number,
  ink: JungleColor,
  role: JunglePieceRole,
  opts: { halo?: boolean } = {},
): string {
  const rank = String(JUNGLE_RANK[role]);
  return bakedJungleGlyph(
    rank,
    cx + size * RANK_OFFSET[0],
    cy + size * RANK_OFFSET[1],
    size * RANK_SCALE,
    JUNGLE_CHARACTER_INK[ink],
    ` data-jungle-rank="${rank}"`,
    opts.halo ? RANK_HALO_ATTRS : '',
  );
}

export type FramedTokenOptions = {
  /** Token centre. */
  cx: number;
  cy: number;
  /** Nominal token size (the disc is sized from this, not the literal disc diameter). */
  size: number;
  ink: JungleColor;
  role: JunglePieceRole;
  /** Override the ring stroke ratio (markers use a heavier ring so it survives at thumbnail size). */
  ringStrokeRatio?: number;
  /** Optional drop-shadow filter id (the boards no longer pass one). */
  filterId?: string;
  /** PROTOTYPE: draw the river-ability badge (Rat / Tiger / Lion). Off by default;
   *  per-token overrides let the lab sweep the look live. */
  cueBadge?: boolean;
  cueBadgeOverrides?: Partial<JungleCueBadgeSpec>;
  /** The size the river badge is drawn from, when it should not grow with the token
   *  (the boards keep the badge at its pre-2026-10-14 size). Defaults to `size`. */
  badgeSize?: number;
  /** Draw the top-left capture rank numeral (1-8). Defaults to true. */
  showRank?: boolean;
};

/** The framed dobutsu token: cream rounded square + cutout (trimmed per role) + rank + ring. */
export function framedTokenSvg(opts: FramedTokenOptions): string {
  const {
    cx,
    cy,
    size,
    ink,
    role,
    ringStrokeRatio,
    filterId,
    cueBadge,
    cueBadgeOverrides,
    showRank = true,
  } = opts;
  const faceHalf = size * JUNGLE_ART.discRadiusRatio;
  const ringHalf = size * JUNGLE_ART.ringRadiusRatio;
  const ringW = size * (ringStrokeRatio ?? JUNGLE_ART.ringStrokeRatio);
  // One size and place for the animal with rank numbers on or off, so the toggle
  // only adds or removes the digit (2026-12-13; before, the art was 0.94 and
  // nudged down-right with ranks on, 1.0 and centred with them off).
  const imgSize = size * (JUNGLE_ART.fit[role] ?? 1) * ANIMAL_ART_SCALE;
  const imgDx = size * ANIMAL_ART_OFFSET[0];
  const imgDy = size * ANIMAL_ART_OFFSET[1];
  const open = filterId ? `<g filter="url(#${filterId})">` : '<g>';
  return [
    open,
    jungleTokenSquare(cx, cy, faceHalf, `fill="${JUNGLE_ART.discFill}"`),
    `<image href="${jungleDobutsuPieceHref(ink, role)}" x="${cx + imgDx - imgSize / 2}" y="${cy + imgDy - imgSize / 2}" width="${imgSize}" height="${imgSize}" preserveAspectRatio="xMidYMid meet"/>`,
    showRank ? jungleRankGlyphSvg(cx, cy, size, ink, role, { halo: true }) : '',
    jungleTokenSquare(
      cx,
      cy,
      ringHalf,
      `fill="none" stroke="${JUNGLE_ART.animalRing}" stroke-width="${ringW}"`,
    ),
    `</g>`,
    // Outside the token group on purpose: a shadow tuned for the big token would
    // smear a 10px badge into a grey smudge.
    cueBadge
      ? jungleCueBadgeSvg(cx, cy, opts.badgeSize ?? size, role, ink, cueBadgeOverrides ?? {})
      : '',
  ].join('');
}

/* ── River-ability badge (PROTOTYPE, off by default) ──────────────────────────
 *
 * Jungle's newcomer problem: three of the eight pieces have business with the
 * river and the other five do not, and the board never says which.
 *
 * WHY A CORNER BADGE and not a ring. A first pass drew concentric arcs outside
 * the token and it was the wrong family three ways over. (1) Every token already
 * wears an ink ring for identity, so a second ring made the piece mean two
 * unrelated things in one shape. (2) Rings and arcs are already spoken for on
 * this board -- last-move, selection and target marks are all circular -- so a
 * blue arc reads as unrecognised UI state before it reads as "jumps". (3) There
 * is no room: the token is 0.9 of a cell and the cream disc is 0.97 of the
 * token, leaving about 3px of margin on the AXES at a 48px cell, and the arcs
 * came out visibly shaved by the board edge on the back rank -- which is exactly
 * where both Lions and both Tigers start.
 *
 * The clearance is at the CORNERS, not the edges: the cell half-diagonal is
 * 0.786 in token units against a disc edge at 0.485, so a diagonal badge has
 * roughly 13px to live in at the same cell size. A badge is also icon
 * vocabulary rather than ring vocabulary, so it stops competing with the marks
 * the board already uses.
 *
 * The DIRECTIONS are not written here. They are read out of the rules
 * (JUNGLE_JUMP_DIRS / jungleRoleMayEnterWater), so a badge cannot promise a jump
 * the move generator will refuse. In this ruleset the Tiger and the Lion both
 * jump vertically or sideways (the Tiger was vertical-only until #430).
 *
 * Corner placement is screen-space and direction-free, so flipping the board for
 * Black's perspective needs no special case. The chevrons ARE direction-bearing,
 * and vertical stays vertical under that flip. */

/** What a role's badge says. Derived from the rules, never declared. */
export type JungleCueGlyph = 'water' | 'jump-vertical' | 'jump-ortho';

export function jungleCueGlyphFor(role: JunglePieceRole): JungleCueGlyph | null {
  if (jungleRoleMayEnterWater(role)) return 'water';
  const dirs = JUNGLE_JUMP_DIRS[role];
  if (!dirs || dirs.length === 0) return null;
  return dirs.some(([df]) => df !== 0) ? 'jump-ortho' : 'jump-vertical';
}

export type JungleCueBadgeSpec = {
  /** Badge centre distance from the token centre, along the diagonal, ÷ token size. */
  offsetRatio: number;
  /** Badge disc radius ÷ token size. */
  radiusRatio: number;
  corner: 'br' | 'tr' | 'bl' | 'tl';
  /** Badge disc fill. Ignored when `useInk`. */
  fill: string;
  /** Glyph (and, with `useInk`, still the glyph) colour. */
  glyph: string;
  stroke: string;
  strokeRatio: number;
  /** Fill the badge with the PIECE's ink instead of `fill`, so it reads as part of
   *  this piece rather than as a separate system laid over the board. */
  useInk: boolean;
  /**
   * Where each arm STARTS, ÷ badge radius. Must be > 0: with the arms running all
   * the way to the centre, the Lion's four shafts plus their round caps fuse into
   * a blob and the badge reads as a filled cross rather than as four directions.
   * A hole in the middle is what separates them.
   */
  shaftInnerRatio: number;
  /**
   * Draw arrowheads. OFF by default, and that is a finding rather than a taste:
   * at a 48px cell the badge is ~10px and a head is barely over a pixel, so the
   * Lion's four heads close into a diamond outline no matter how the arms are
   * spaced -- arms to the centre fuse into a blob, arms pushed off the centre
   * re-form the same rhombus one ring out. Dropping the heads entirely leaves a
   * bare BAR for the Tiger against a bare CROSS for the Lion: two shapes that
   * survive at any size and still say which axes the piece may leap along.
   */
  arrowHeads: boolean;
  /** Arm stroke width ÷ badge radius. */
  armStrokeRatio: number;
};

/**
 * Default: a solid water-blue badge with a cream glyph, at the bottom-right.
 *
 * The numbers are the corner budget spent deliberately. At 0.56 along the
 * diagonal the badge cleared the board boundary by a measured 1.71px at a 48px
 * cell -- not clipped, but the same knife-edge that made the ring look shaved,
 * so the default backs off to 0.54 for ~2.3px and lets the badge overlap the
 * cream disc a little more instead. A badge overlapping its host is ordinary;
 * a badge kissing the board edge is not. The lab prints the live worst-case
 * margin under the board so this stays a number rather than a judgement call.
 */
export const JUNGLE_CUE_BADGE: JungleCueBadgeSpec = {
  offsetRatio: 0.54,
  radiusRatio: 0.12,
  corner: 'br',
  // Only consulted when useInk is false; kept as the water-blue alternate.
  fill: '#2f7f9e',
  glyph: '#fff2cf',
  stroke: '#3a2c20',
  strokeRatio: 0.018,
  // The badge wears the PIECE's own red or navy, so the board gains a mark but no
  // new colour. Note what this trades away: with a water-blue badge the colour
  // itself said "river", and here it does not -- the meaning rides entirely on the
  // glyph (droplet / bar / cross). That is the better split anyway, because the
  // glyph is the part that distinguishes Rat from Tiger from Lion, and a colour
  // could never have carried that.
  useInk: true,
  shaftInnerRatio: 0,
  arrowHeads: false,
  armStrokeRatio: 0.2,
};

/** Unit corner directions, in SVG space (y grows downward). */
const CUE_CORNERS: Record<JungleCueBadgeSpec['corner'], readonly [number, number]> = {
  br: [1, 1],
  tr: [1, -1],
  bl: [-1, 1],
  tl: [-1, -1],
};

/**
 * An arrow -- shaft from the badge centre plus a head -- pointing along (ux, uy).
 *
 * Shaft, not a bare chevron. Four bare chevrons at this size close up into a
 * diamond outline: the reader sees one rhombus rather than four directions, which
 * loses the distinction between a four-way and a two-way jumper. Shafts make
 * a both-axes jumper a four-way arrow and a vertical-only one a double-headed
 * vertical arrow -- two shapes nobody has to be taught.
 */
function cueArrow(
  bx: number,
  by: number,
  inner: number,
  dist: number,
  arm: number,
  heads: boolean,
  ux: number,
  uy: number,
): string {
  // Perpendicular to the pointing direction, so one helper draws all four.
  const px = -uy;
  const py = ux;
  const tipX = bx + ux * dist;
  const tipY = by + uy * dist;
  const shaft =
    `M ${(bx + ux * inner).toFixed(2)} ${(by + uy * inner).toFixed(2)} ` +
    `L ${tipX.toFixed(2)} ${tipY.toFixed(2)}`;
  if (!heads) return shaft;
  const backX = tipX - ux * arm;
  const backY = tipY - uy * arm;
  return (
    `${shaft} ` +
    `M ${(backX + px * arm).toFixed(2)} ${(backY + py * arm).toFixed(2)} ` +
    `L ${tipX.toFixed(2)} ${tipY.toFixed(2)} ` +
    `L ${(backX - px * arm).toFixed(2)} ${(backY - py * arm).toFixed(2)}`
  );
}

/** The badge for one token, or '' when the role has no river business. */
export function jungleCueBadgeSvg(
  cx: number,
  cy: number,
  size: number,
  role: JunglePieceRole,
  ink: JungleColor,
  overrides: Partial<JungleCueBadgeSpec> = {},
): string {
  const spec = { ...JUNGLE_CUE_BADGE, ...overrides };
  const glyph = jungleCueGlyphFor(role);
  if (!glyph) return '';

  const [sx, sy] = CUE_CORNERS[spec.corner];
  // offsetRatio is measured along the diagonal, so each axis gets 1/sqrt(2) of it.
  const along = (size * spec.offsetRatio) / Math.SQRT2;
  const bx = cx + sx * along;
  const by = cy + sy * along;
  const r = size * spec.radiusRatio;
  const fill = spec.useInk ? JUNGLE_ART.ink[ink] : spec.fill;

  // data-cue-badge is a measurement handle, not styling: the lab reads these back
  // out of the rendered board to print the worst badge-to-board-edge gap.
  const disc =
    `<circle data-cue-badge cx="${bx.toFixed(2)}" cy="${by.toFixed(2)}" r="${r.toFixed(2)}" ` +
    `fill="${fill}" stroke="${spec.stroke}" stroke-width="${(size * spec.strokeRatio).toFixed(2)}"/>`;

  if (glyph === 'water') {
    // A teardrop, point up. Filled rather than stroked: at a ~10px badge a stroked
    // outline closes up into a blob, where a solid silhouette still reads.
    const h = r * 0.62;
    const w = r * 0.44;
    const d =
      `M ${bx.toFixed(2)} ${(by - h).toFixed(2)} ` +
      `C ${(bx + w).toFixed(2)} ${(by - h * 0.1).toFixed(2)} ` +
      `${(bx + w).toFixed(2)} ${(by + h * 0.62).toFixed(2)} ${bx.toFixed(2)} ${(by + h).toFixed(2)} ` +
      `C ${(bx - w).toFixed(2)} ${(by + h * 0.62).toFixed(2)} ` +
      `${(bx - w).toFixed(2)} ${(by - h * 0.1).toFixed(2)} ${bx.toFixed(2)} ${(by - h).toFixed(2)} Z`;
    return `${disc}<path d="${d}" fill="${spec.glyph}"/>`;
  }

  // One arrow per direction the piece may LEAP: four for a both-axes jumper (Lion
  // and Tiger), two for a vertical-only one -- so the badges differ in overall
  // SHAPE, not in the count of marks a reader would have to stop and tally.
  const dirs: ReadonlyArray<readonly [number, number]> =
    glyph === 'jump-ortho'
      ? [
          [0, -1],
          [0, 1],
          [-1, 0],
          [1, 0],
        ]
      : [
          [0, -1],
          [0, 1],
        ];
  const dist = r * 0.64;
  const inner = r * spec.shaftInnerRatio;
  const arm = r * 0.26;
  const strokes = dirs
    .map(([ux, uy]) => `<path d="${cueArrow(bx, by, inner, dist, arm, spec.arrowHeads, ux, uy)}"/>`)
    .join('');
  return (
    `${disc}<g fill="none" stroke="${spec.glyph}" ` +
    `stroke-width="${(r * spec.armStrokeRatio).toFixed(2)}" ` +
    `stroke-linecap="round" stroke-linejoin="round">${strokes}</g>`
  );
}

/** Flip Jungle face-down tile: the neutral jade rounded square (no identity), the same
 *  outer size and shape as a face-up token. `cell` is the cell size; pass a filter id
 *  for a shadow. */
export function jungleFaceDownDiscSvg(
  cx: number,
  cy: number,
  cell: number,
  filterId?: string,
): string {
  const { fill, stroke, reach, strokeRatio } = JUNGLE_ART.faceDown;
  const width = cell * strokeRatio;
  const half = (cell * reach - width) / 2;
  const open = filterId ? `<g filter="url(#${filterId})">` : '<g>';
  return `${open}${jungleTokenSquare(cx, cy, half, `fill="${fill}" stroke="${stroke}" stroke-width="${Math.round(width * 1000) / 1000}"`)}</g>`;
}

/** Last-move mark spec shared by Jungle AND Flip Jungle (one spec so the two
 *  boards never drift apart again).
 *
 *  These boards place pieces in CELL CENTRES, so the mark tints the whole cell
 *  rather than ringing the piece -- the same call banqi makes, and for the same
 *  reason: a circular mark on a cell board either traces the grid line or has to
 *  be squeezed into the few units between the piece and the cell edge. A tint is
 *  bounded by the cell by construction.
 *
 *  The tint carries the MOVER's ink. On a normal move the piece that landed
 *  already says who moved, but Flip Jungle turns up a RANDOM tile whose colour
 *  is independent of the flipper, so a flip otherwise carries no signal at all.
 *
 *  EVERY alpha lives in the rgba colour, never in `opacity`: the arrival
 *  animation fades element opacity 0 -> 1, and a mark with a resting opacity
 *  below 1 flashes solid and then snaps back. Concrete colours (no CSS vars)
 *  keep the marks visible in standalone SVGs such as OG cards.
 */
export const JUNGLE_LAST_MOVE = {
  /** Tints keyed by the ink that ACTED. `null` is the pre-binding fallback. */
  fill: {
    red: { from: 'rgba(181,50,43,0.20)', to: 'rgba(181,50,43,0.38)' },
    // JungleColor calls this side 'black', but it inks as navy (#28323c) and
    // reads as blue on the board, so the tint follows the ink, not the name.
    black: { from: 'rgba(22,78,150,0.28)', to: 'rgba(22,78,150,0.5)' },
    none: { from: 'rgba(227,179,77,0.26)', to: 'rgba(227,179,77,0.44)' },
  },
} as const;

export type JungleLastMoveInk = 'red' | 'black' | null;
export type JungleLastMoveKind = 'from' | 'to' | 'flip';

/**
 * One last-move cell tint. `x`/`y` are the cell's top-left corner. A flip takes
 * a move's destination tint and no border (Brian, 2026-10-28: "I prefer it when
 * it's a single shade"): one tinted cell already reads as a flip against two.
 */
export function jungleLastMoveCellSvg(
  x: number,
  y: number,
  cell: number,
  kind: JungleLastMoveKind,
  ink: JungleLastMoveInk,
): string {
  const fill = JUNGLE_LAST_MOVE.fill[ink ?? 'none'][kind === 'from' ? 'from' : 'to'];
  return `<rect class="jungle-last-move-${kind}" x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${fill}"/>`;
}
