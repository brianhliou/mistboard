// Two-player Chinese checkers board (#1232): geometry, hit testing and an SVG
// string renderer for the canonical board, the side-7 diamond of 49 holes
// (decided 2026-12-02). It draws only the kernel's default board.
//
// Geometry follows the kernel (packages/game/src/variants-chinese-checkers.ts):
// a hole at cube (q, r) sits at x = q + r / 2 hole spacings east of the centre
// and r rows north, a row being CHINESE_CHECKERS_ROW_FRACTION (0.645, the
// flatter "Jungle" shape; sqrt(3) / 2 is equilateral) of a spacing
// (chinese-checkers-rows.ts, where a dev build may set another to compare
// shapes; the marble and its targets shrink with it). The viewBox is
// centred on the middle hole d7, so the flip (viewer's home at the bottom) is
// a 180-degree turn, (x, y) -> (-x, -y), which maps hole id n onto
// CHINESE_CHECKERS_HOLE_COUNT - 1 - n.
//
// Pieces stand on holes, which are points, so the last move follows the
// intersection-board grammar: a pale amber wash on the hole the piece left, a
// thin gold band hugging the outside of the piece where it landed, both under
// the pieces. A hop chain adds the path: a gold line through every landing
// hole and a small dot on each intermediate one.
//
// Colours ride the site's board tokens (--xq-live-board-bg, --xq-live-ink,
// --board-highlight, --board-move-hint) with the light-theme values as
// fallbacks, so the board reads the same on a light or dark page and follows
// any board tone that rebinds them. --cc-red and --cc-blue override the piece
// inks. `staticColors` swaps in the same values as literals for the share
// card's rasteriser, which reads no CSS. Nothing animates.
//
// The board look (chinese-checkers-board-looks.ts) defaults to b on every
// surface; 'classic' keeps the first plate. The marble paint is its own
// option, flat by default.

import type { ChineseCheckersSide } from '@mistboard/game';
import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  chineseCheckersHomeHoles,
} from '@mistboard/game/variants-chinese-checkers';
import {
  CHINESE_CHECKERS_DEFAULT_BOARD_LOOK,
  CHINESE_CHECKERS_DEFAULT_MARBLE_STYLE,
  type ChineseCheckersBoardLook,
  type ChineseCheckersMarbleStyle,
  chineseCheckersLookHintRadius,
  chineseCheckersMarbleStyle,
  chineseCheckersOutlinePoints,
  renderChineseCheckersLookBackground,
  renderChineseCheckersMarbleDefs,
} from './chinese-checkers-board-looks.js';
import {
  CHINESE_CHECKERS_ROW_FRACTION,
  chineseCheckersNeighbourScale,
  chineseCheckersRowFraction,
} from './chinese-checkers-rows.js';

/** Distance between neighbouring hole centres along a row, in viewBox units. */
export const CHINESE_CHECKERS_SPACING = 40;
/** The classic plate's edge beyond the tip holes (a round-joined stroke). */
const CLASSIC_PLATE_OFFSET = 0.75 * CHINESE_CHECKERS_SPACING;
/** Room beyond the outline's sharp corners, stroke and miter included. */
const AIR = 0.12 * CHINESE_CHECKERS_SPACING;
// The classic plate's round-joined stroke reaches past the side corner holes
// farther than the line looks' outline does, and on a flat board past the tip
// holes too, since its offset does not shrink with the rows (the board test
// computes both).
const HOLE_X = Math.max(...CHINESE_CHECKERS_HOLES.map((h) => Math.abs(h.q + h.r / 2)));
const HOLE_ROWS = Math.max(...CHINESE_CHECKERS_HOLES.map((h) => Math.abs(h.r)));

export type ChineseCheckersViewBox = {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
};

export type ChineseCheckersRadii = {
  readonly well: number;
  readonly piece: number;
  readonly pieceStroke: number;
  readonly selection: number;
  readonly hint: number;
  readonly hopDot: number;
  readonly hit: number;
  readonly band: number;
  readonly path: number;
};

export type ChineseCheckersPoint = { readonly x: number; readonly y: number };

function round2(value: number): number {
  // Round the magnitude so a point and its flip stay exact negatives.
  const rounded = Math.round(Math.abs(value) * 100) / 100;
  return value < 0 ? -rounded : rounded;
}

type Geometry = {
  readonly rowFraction: number;
  readonly viewBox: ChineseCheckersViewBox;
  readonly radii: ChineseCheckersRadii;
  readonly centres: readonly ChineseCheckersPoint[];
  readonly plate: readonly ChineseCheckersPoint[];
};

function geometryFor(rowFraction: number): Geometry {
  const row = CHINESE_CHECKERS_SPACING * rowFraction;
  const outline = chineseCheckersOutlinePoints(rowFraction);
  const outlineX = Math.max(...outline.map((p) => Math.abs(p.x)));
  const outlineY = Math.max(...outline.map((p) => Math.abs(p.y)));
  const halfX = Math.max(
    outlineX * CHINESE_CHECKERS_SPACING,
    HOLE_X * CHINESE_CHECKERS_SPACING + CLASSIC_PLATE_OFFSET + 1.2,
  );
  const halfY = Math.max(
    outlineY * CHINESE_CHECKERS_SPACING,
    HOLE_ROWS * row + CLASSIC_PLATE_OFFSET + 1.2,
  );
  const width = round2(2 * (halfX + AIR));
  const height = round2(2 * (halfY + AIR));
  // Sized against the nearest neighbour: one spacing on the equilateral
  // board, closer on a flatter one such as the default (chinese-checkers-rows.ts).
  const unit = CHINESE_CHECKERS_SPACING * chineseCheckersNeighbourScale(rowFraction);
  const radii: ChineseCheckersRadii = {
    well: 0.17 * CHINESE_CHECKERS_SPACING,
    piece: 0.4 * unit,
    pieceStroke: 1.5,
    selection: 0.48 * unit,
    hint: 0.15 * CHINESE_CHECKERS_SPACING,
    hopDot: 0.11 * CHINESE_CHECKERS_SPACING,
    hit: 0.5 * unit,
    band: 2.6,
    path: 3.2,
  };
  const centres = CHINESE_CHECKERS_HOLES.map((hole) => ({
    x: round2((hole.q + hole.r / 2) * CHINESE_CHECKERS_SPACING),
    y: round2(-hole.r * row),
  }));
  // The plate: one polygon through the diamond's four corner holes.
  // Symmetric under the flip, so it is drawn unflipped.
  const by = (key: (p: ChineseCheckersPoint) => number) =>
    centres.reduce((best, p) => (key(p) > key(best) ? p : best));
  const plate = [by((p) => p.y), by((p) => p.x), by((p) => -p.y), by((p) => -p.x)];
  return {
    rowFraction,
    viewBox: { minX: -width / 2, minY: -height / 2, width, height },
    radii,
    centres,
    plate,
  };
}

const GEOMETRIES = new Map<number, Geometry>();
function geometry(rowFraction: number = chineseCheckersRowFraction()): Geometry {
  let found = GEOMETRIES.get(rowFraction);
  if (!found) {
    found = geometryFor(rowFraction);
    GEOMETRIES.set(rowFraction, found);
  }
  return found;
}

const STANDARD = geometry(CHINESE_CHECKERS_ROW_FRACTION);

/** The standard board's viewBox, centred on d7: `minX minY width height`.
 * A board drawn at another row fraction: chineseCheckersViewBox. */
export const CHINESE_CHECKERS_VIEWBOX: ChineseCheckersViewBox = STANDARD.viewBox;

/** The standard board's radii, in viewBox units. A tap target is a disc of
 * `hit` around a hole: half the nearest-neighbour distance, so neighbouring
 * targets touch and never overlap. The destination band is about 1.8px wide
 * on a 390px phone. Another row fraction: chineseCheckersRadii. */
export const CHINESE_CHECKERS_RADII: ChineseCheckersRadii = STANDARD.radii;

/** The viewBox at a row fraction; absent is the one boards draw with now. */
export function chineseCheckersViewBox(rowFraction?: number): ChineseCheckersViewBox {
  return geometry(rowFraction).viewBox;
}

/** The radii at a row fraction; absent is the one boards draw with now. */
export function chineseCheckersRadii(rowFraction?: number): ChineseCheckersRadii {
  return geometry(rowFraction).radii;
}

/** The centre of a hole in viewBox units; `flip` turns the board so Blue's
 * home is at the bottom. */
export function chineseCheckersHoleCenter(
  id: number,
  flip = false,
  rowFraction?: number,
): ChineseCheckersPoint {
  const centre = geometry(rowFraction).centres[id];
  if (!centre || !Number.isInteger(id)) throw new Error('Invalid Chinese checkers hole');
  return flip ? { x: -centre.x || 0, y: -centre.y || 0 } : centre;
}

/** The side whose home should face the viewer: flip for Blue. */
export function chineseCheckersFlipFor(side: ChineseCheckersSide | null): boolean {
  return side === 'blue';
}

/** The hole nearest a viewBox point, or null when the nearest centre is
 * farther than `radius` (default: the tap target, half the nearest-neighbour
 * distance). */
export function chineseCheckersHoleAt(
  point: ChineseCheckersPoint,
  flip = false,
  radius?: number,
  rowFraction?: number,
): number | null {
  const { centres, radii } = geometry(rowFraction);
  const x = flip ? -point.x : point.x;
  const y = flip ? -point.y : point.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  let best: number | null = null;
  const reach = radius ?? radii.hit;
  let bestDistance = reach * reach;
  for (let id = 0; id < CHINESE_CHECKERS_HOLE_COUNT; id += 1) {
    const centre = centres[id]!;
    const dx = centre.x - x;
    const dy = centre.y - y;
    const distance = dx * dx + dy * dy;
    if (distance <= bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

export type ChineseCheckersClientRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

/** Client (pointer) coordinates to viewBox units for an svg laid out in
 * `rect` with the default preserveAspectRatio (xMidYMid meet), so a
 * letterboxed board still maps exactly. Null for an empty rect. */
export function chineseCheckersClientToBoard(
  client: { readonly clientX: number; readonly clientY: number },
  rect: ChineseCheckersClientRect,
  rowFraction?: number,
): ChineseCheckersPoint | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const { minX, minY, width, height } = chineseCheckersViewBox(rowFraction);
  const scale = Math.min(rect.width / width, rect.height / height);
  const offsetX = (rect.width - width * scale) / 2;
  const offsetY = (rect.height - height * scale) / 2;
  return {
    x: minX + (client.clientX - rect.left - offsetX) / scale,
    y: minY + (client.clientY - rect.top - offsetY) / scale,
  };
}

/** Pointer to hole in one step: null off the board or between holes. */
export function chineseCheckersHoleFromClient(
  client: { readonly clientX: number; readonly clientY: number },
  rect: ChineseCheckersClientRect,
  flip = false,
  rowFraction?: number,
): number | null {
  const point = chineseCheckersClientToBoard(client, rect, rowFraction);
  return point ? chineseCheckersHoleAt(point, flip, undefined, rowFraction) : null;
}

export type ChineseCheckersHoleLabels = {
  readonly red: string;
  readonly blue: string;
  readonly empty: string;
  readonly selected: string;
  readonly destination: string;
  readonly lastFrom: string;
  readonly lastTo: string;
};

export const CHINESE_CHECKERS_DEFAULT_LABELS: ChineseCheckersHoleLabels = Object.freeze({
  red: 'red piece',
  blue: 'blue piece',
  empty: 'empty',
  selected: 'selected',
  destination: 'legal destination',
  lastFrom: 'last move from here',
  lastTo: 'last move to here',
});

export type ChineseCheckersBoardOptions = {
  /** Occupancy by hole id, as in the kernel's state. */
  readonly board: readonly (ChineseCheckersSide | null)[];
  /** 10 or 15: how many holes each home holds; every look tints them all
   * (for 15, the point and the row of five). */
  readonly piecesPerSide: 10 | 15;
  /** Turn the board so Blue's home is at the bottom. */
  readonly flip?: boolean;
  /** The last move's path, origin first and destination last: a step is two
   * holes, a hop chain one more per hop (chineseCheckersMovePath on the state
   * before the move). */
  readonly lastMovePath?: readonly number[] | null;
  readonly selected?: number | null;
  readonly destinations?: readonly number[];
  /** Hit targets become buttons (with tabindex on the ones a tap acts on);
   * otherwise each hole is a labelled image. */
  readonly interactive?: boolean;
  /** Holes a tap acts on when interactive: the mover's pieces. Destinations
   * are always actionable. */
  readonly actionable?: readonly number[];
  readonly labels?: ChineseCheckersHoleLabels;
  /** Accessible name of the whole board. */
  readonly title?: string;
  readonly className?: string;
  /** Literal colours instead of the site's CSS tokens, for a rasteriser that
   * reads no stylesheet (the share card). The page board leaves it off. */
  readonly staticColors?: boolean;
  /** The board look (chinese-checkers-board-looks.ts); absent or null draws
   * the default, b. 'classic' is the first plate, tints and wells. */
  readonly look?: ChineseCheckersBoardLook | null;
  /** How marbles are painted; absent or null is flat. */
  readonly marbles?: ChineseCheckersMarbleStyle | null;
  /** Row height over spacing (chinese-checkers-rows.ts); absent or null is
   * the one boards draw with now, the default unless a dev build set it. */
  readonly rowFraction?: number | null;
};

type Palette = {
  readonly ink: string;
  readonly boardBg: string;
  readonly red: string;
  readonly blue: string;
  readonly highlight: string;
  readonly hint: string;
  readonly mix: (color: string, percent: number, base: string) => string;
};

// The page board: the site's tokens, light-theme values as fallbacks.
const TOKEN_PALETTE: Palette = {
  ink: 'var(--xq-live-ink, #5a3a14)',
  boardBg: 'var(--xq-live-board-bg, #f5dca8)',
  red: 'var(--cc-red, #c2362b)',
  blue: 'var(--cc-blue, #2b5fa8)',
  highlight: 'var(--board-highlight, #d6af4e)',
  hint: 'var(--board-move-hint, rgba(31, 111, 91, 0.72))',
  mix: (color, percent, base) => `color-mix(in srgb, ${color} ${percent}%, ${base})`,
};

/** The page board's plate, ink and side colours as CSS (the site's tokens with
 * light-theme fallbacks), for a figure drawn beside the board in the same
 * colours (chinese-checkers-star.ts). */
export const CHINESE_CHECKERS_PAGE_COLORS = Object.freeze({
  ink: TOKEN_PALETTE.ink,
  boardBg: TOKEN_PALETTE.boardBg,
  red: TOKEN_PALETTE.red,
  blue: TOKEN_PALETTE.blue,
});

function hexChannels(hex: string): [number, number, number] {
  const digits = hex.slice(1);
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits;
  const value = Number.parseInt(full, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** color-mix in srgb on two #rrggbb colours, worked out here. */
function mixHex(color: string, percent: number, base: string): string {
  const a = hexChannels(color);
  const b = hexChannels(base);
  const t = percent / 100;
  return `#${a
    .map((channel, index) =>
      Math.round(channel * t + b[index]! * (1 - t))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

// A rasteriser with no CSS (the share card's resvg): the same light-theme
// values as literals, mixes precomputed.
/** How much of the site's highlight gold the last-move marks keep, the rest
 * the board ink: the strength of the Chinese checkers marks (see below). */
const CHINESE_CHECKERS_LAST_MOVE_MARK_PERCENT = 78;

const STATIC_PALETTE: Palette = {
  ink: '#5a3a14',
  boardBg: '#f5dca8',
  red: '#c2362b',
  blue: '#2b5fa8',
  highlight: '#d6af4e',
  hint: 'rgba(31, 111, 91, 0.72)',
  mix: mixHex,
};

const escapeXml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function pointsAttr(points: readonly ChineseCheckersPoint[]): string {
  return points.map((p) => `${p.x},${p.y}`).join(' ');
}

/** The three corner centres of the triangle a set of holes fills (a home of
 * 10 or 15): the hole farthest from the middle and the two ends of the row
 * nearest it. */
function triangleCorners(
  ids: readonly number[],
  flip: boolean,
  rowFraction: number,
): ChineseCheckersPoint[] {
  const points = ids.map((id) => chineseCheckersHoleCenter(id, flip, rowFraction));
  const byDistance = [...points].sort((a, b) => Math.abs(b.y) - Math.abs(a.y));
  const tip = byDistance[0]!;
  const baseY = byDistance[byDistance.length - 1]!.y;
  const base = points.filter((p) => p.y === baseY).sort((a, b) => a.x - b.x);
  return [tip, base[0]!, base[base.length - 1]!];
}

/** The board as an SVG string. Pure: the same options give the same
 * markup, so a caller can diff or snapshot it. */
export function renderChineseCheckersBoardSvg(options: ChineseCheckersBoardOptions): string {
  const flip = options.flip ?? false;
  const labels = options.labels ?? CHINESE_CHECKERS_DEFAULT_LABELS;
  const shape = geometry(options.rowFraction ?? undefined);
  const R = shape.radii;
  const { minX, minY, width, height } = shape.viewBox;
  const at = (id: number) => chineseCheckersHoleCenter(id, flip, shape.rowFraction);
  const selected =
    options.selected != null && options.board[options.selected] ? options.selected : null;
  const destinations = new Set(
    selected === null ? [] : (options.destinations ?? []).filter((id) => !options.board[id]),
  );
  const path = (options.lastMovePath ?? []).filter(
    (id) => Number.isInteger(id) && id >= 0 && id < CHINESE_CHECKERS_HOLE_COUNT,
  );
  const lastFrom = path.length >= 2 ? path[0]! : null;
  const lastTo = path.length >= 2 ? path[path.length - 1]! : null;
  const actionable = new Set(options.actionable ?? []);
  const {
    ink: INK,
    boardBg: BOARD_BG,
    red: RED,
    blue: BLUE,
    highlight: HIGHLIGHT,
    hint: HINT,
    mix,
  } = options.staticColors ? STATIC_PALETTE : TOKEN_PALETTE;

  const out: string[] = [
    `<svg class="cc-board${options.className ? ` ${escapeXml(options.className)}` : ''}" viewBox="${minX} ${minY} ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="${escapeXml(options.title ?? 'Chinese checkers board')}" data-flip="${flip}">`,
  ];

  const look = options.look ?? CHINESE_CHECKERS_DEFAULT_BOARD_LOOK;
  const marbles = options.marbles ?? CHINESE_CHECKERS_DEFAULT_MARBLE_STYLE;
  const palette = { ink: INK, boardBg: BOARD_BG, red: RED, blue: BLUE, mix };
  if (marbles === 'shaded') out.push(renderChineseCheckersMarbleDefs(palette));
  if (look !== 'classic') {
    out.push(
      renderChineseCheckersLookBackground(
        {
          look,
          flip,
          spacing: CHINESE_CHECKERS_SPACING,
          palette,
          piecesPerSide: options.piecesPerSide,
          rowFraction: shape.rowFraction,
        },
        at,
      ),
    );
  } else {
    // Plate: the diamond stroked wide with round joins, so its edge sits
    // CLASSIC_PLATE_OFFSET beyond the corner holes with rounded corners. An
    // ink pass one unit wider, then the fill pass over it, leaves a hairline
    // outline.
    const plateWidth = 2 * CLASSIC_PLATE_OFFSET;
    const plate = pointsAttr(shape.plate);
    out.push(
      `<g class="cc-plate" stroke-linejoin="round" aria-hidden="true">`,
      `<polygon points="${plate}" style="fill:${INK};stroke:${INK}" stroke-width="${plateWidth + 2.4}"/>`,
      `<polygon points="${plate}" style="fill:${BOARD_BG};stroke:${BOARD_BG}" stroke-width="${plateWidth}"/>`,
      '</g>',
    );

    // Home triangles, each tinted with the ink of the side that must reach it
    // (the opponent of the side that starts there). Opaque mixes, so the
    // round-join stroke that grows the triangle past its holes does not
    // double the tint at the edges.
    const tintWidth = 0.84 * CHINESE_CHECKERS_SPACING;
    out.push(`<g class="cc-homes" stroke-linejoin="round" aria-hidden="true">`);
    for (const side of ['red', 'blue'] as const) {
      const tint = mix(side === 'red' ? BLUE : RED, 22, BOARD_BG);
      const corners = triangleCorners(
        chineseCheckersHomeHoles(side, options.piecesPerSide),
        flip,
        shape.rowFraction,
      );
      out.push(
        `<polygon class="cc-home cc-home--${side}" points="${pointsAttr(corners)}" style="fill:${tint};stroke:${tint}" stroke-width="${tintWidth}"/>`,
      );
    }
    out.push('</g>');

    // Hole wells.
    out.push(`<g class="cc-wells" style="fill:${mix(INK, 40, BOARD_BG)}" aria-hidden="true">`);
    for (let id = 0; id < CHINESE_CHECKERS_HOLE_COUNT; id += 1) {
      const { x, y } = at(id);
      out.push(`<circle cx="${x}" cy="${y}" r="${R.well}"/>`);
    }
    out.push('</g>');
  }

  // Last move, under the pieces. The site's gold marks, about 30% stronger
  // against this board than elsewhere: the gold darkened 22% toward the ink
  // (its distance from the board colour grows by 31%) and the origin disc's
  // fill and ring 1.3 times as opaque. Same shapes and widths.
  if (lastFrom !== null && lastTo !== null) {
    const points = path.map(at);
    const MARK = mix(HIGHLIGHT, CHINESE_CHECKERS_LAST_MOVE_MARK_PERCENT, INK);
    out.push(`<g class="cc-last" pointer-events="none" aria-hidden="true">`);
    out.push(
      `<polyline class="cc-last-path" points="${pointsAttr(points)}" fill="none" style="stroke:${MARK}" stroke-opacity="0.85" stroke-width="${R.path}" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
    for (const point of points.slice(1, -1)) {
      out.push(
        `<circle class="cc-last-hop" cx="${point.x}" cy="${point.y}" r="${R.hopDot}" style="fill:${MARK}"/>`,
      );
    }
    const from = points[0]!;
    out.push(
      `<circle class="cc-last-from" cx="${from.x}" cy="${from.y}" r="${round2(R.piece - 1)}" style="fill:rgba(250, 204, 21, 0.39);stroke:rgba(180, 83, 9, 0.78)" stroke-width="1.5"/>`,
    );
    const to = points[points.length - 1]!;
    const bandInner = R.piece + R.pieceStroke / 2;
    out.push(
      `<circle class="cc-last-to" cx="${to.x}" cy="${to.y}" r="${round2(bandInner + R.band / 2)}" fill="none" style="stroke:${MARK}" stroke-opacity="0.9" stroke-width="${R.band}"/>`,
    );
    out.push('</g>');
  }

  if (selected !== null) {
    const { x, y } = at(selected);
    out.push(
      `<circle class="cc-selected" cx="${x}" cy="${y}" r="${R.selection}" style="fill:rgba(20, 102, 63, 0.95)" pointer-events="none" aria-hidden="true"/>`,
    );
  }

  // Pieces: plain discs.
  out.push(`<g class="cc-pieces" pointer-events="none" aria-hidden="true">`);
  for (let id = 0; id < CHINESE_CHECKERS_HOLE_COUNT; id += 1) {
    const side = options.board[id];
    if (!side) continue;
    const { x, y } = at(id);
    const paint = chineseCheckersMarbleStyle(marbles, side, palette);
    out.push(
      `<circle class="cc-piece cc-piece--${side}" data-piece-hole="${id}" cx="${x}" cy="${y}" r="${R.piece}" style="${paint.style}" stroke-width="${paint.strokeWidth}"/>`,
    );
  }
  out.push('</g>');

  if (destinations.size > 0) {
    out.push(`<g class="cc-hints" pointer-events="none" aria-hidden="true">`);
    for (const id of destinations) {
      const { x, y } = at(id);
      const hint =
        look !== 'classic'
          ? round2(chineseCheckersLookHintRadius(look) * CHINESE_CHECKERS_SPACING)
          : R.hint;
      out.push(`<circle class="cc-hint" cx="${x}" cy="${y}" r="${hint}" style="fill:${HINT}"/>`);
    }
    out.push('</g>');
  }

  // Hit targets with each hole's accessible name.
  out.push('<g class="cc-hits">');
  for (const hole of CHINESE_CHECKERS_HOLES) {
    const { x, y } = at(hole.id);
    const side = options.board[hole.id];
    const parts = [hole.name, side ? labels[side] : labels.empty];
    if (hole.id === selected) parts.push(labels.selected);
    if (destinations.has(hole.id)) parts.push(labels.destination);
    if (hole.id === lastFrom) parts.push(labels.lastFrom);
    if (hole.id === lastTo) parts.push(labels.lastTo);
    const label = escapeXml(parts.join(', '));
    const acts = destinations.has(hole.id) || actionable.has(hole.id);
    // An interactive hole is also a `[data-square]`, the key the shared board
    // drag (installBoardDrag) finds a press and a drop by.
    const role = options.interactive
      ? `role="button" aria-disabled="${!acts}"${acts ? ' tabindex="0"' : ''} data-square="${hole.id}"`
      : 'role="img"';
    out.push(
      `<circle class="cc-hit" data-hole="${hole.id}" data-hole-name="${hole.name}" cx="${x}" cy="${y}" r="${R.hit}" fill="transparent" ${role} aria-label="${label}"/>`,
    );
  }
  out.push('</g></svg>');
  return out.join('');
}
