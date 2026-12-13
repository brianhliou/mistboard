// The classic six-pointed star (the kernel's 'star' board, 121 holes) as a
// static figure for the Chinese checkers rules page (#1232), drawn to the
// board's own recipe so it can stand beside the diamond: the same hole
// spacing, row height, marble size, lattice, rings, home tints and a sharp,
// mitred outline, all from chinese-checkers-board-looks.ts (look b). Nothing
// here is playable and the live board never calls it.
//
// Every hole, connector and corner comes from the kernel's star geometry
// (packages/game/src/variants-chinese-checkers.ts): the star is two triangles,
// q, r, s <= K and q, r, s >= -K, with K the south tip's q. The outline is
// their union with each edge line moved out by the look's outline offset,
// measured square to the edge, as the diamond's is; a point's tint runs from
// its tip to the look's home reach past the point's last row, and is in the
// colour of the opposite point, the side that travels there, as on the board.
//
// Marble colours are the caller's, one per point; the board's own Red and Blue
// are CHINESE_CHECKERS_PAGE_COLORS.red and .blue. A light marble (white,
// yellow) can carry its own outline colour so it reads on the plate.
//
// The row height is the caller's too: the rules page draws the star on the
// true triangular lattice (CHINESE_CHECKERS_EQUILATERAL_ROW_FRACTION) beside
// the live board's flatter diamond, and passes the diamond's neighbour scale
// as `sizeScale` so the marbles and margins match the board's.

import type {
  ChineseCheckersBoardSpec,
  ChineseCheckersCorner,
  ChineseCheckersHole,
} from '@mistboard/game';
import {
  CHINESE_CHECKERS_DIAMOND_SIDE_DEFAULT,
  chineseCheckersBoardHoles,
  chineseCheckersNeighbors,
} from '@mistboard/game/variants-chinese-checkers';
import {
  CHINESE_CHECKERS_PAGE_COLORS,
  CHINESE_CHECKERS_SPACING,
  type ChineseCheckersViewBox,
} from './chinese-checkers-board.js';
import {
  CHINESE_CHECKERS_DEFAULT_BOARD_LOOK,
  CHINESE_CHECKERS_DEFAULT_MARBLE_STYLE,
  type ChineseCheckersMarbleStyle,
  chineseCheckersLookMetrics,
} from './chinese-checkers-board-looks.js';
import {
  chineseCheckersNeighbourScale,
  chineseCheckersRowFraction,
} from './chinese-checkers-rows.js';

/** The kernel's star board. */
export const CHINESE_CHECKERS_STAR_SPEC: ChineseCheckersBoardSpec = Object.freeze({
  board: 'star',
  diamondSide: CHINESE_CHECKERS_DIAMOND_SIDE_DEFAULT,
});

const S = CHINESE_CHECKERS_SPACING;
/** Row height over spacing on a true triangular lattice: every neighbour one
 * spacing away, so the star is a regular six-pointed star. */
export const CHINESE_CHECKERS_EQUILATERAL_ROW_FRACTION = Math.sqrt(3) / 2;
/** Room beyond the outline's sharp corners, stroke and miter included (the board's). */
const AIR = 0.12 * S;
const LOOK = chineseCheckersLookMetrics(
  CHINESE_CHECKERS_DEFAULT_BOARD_LOOK === 'classic' ? 'b' : CHINESE_CHECKERS_DEFAULT_BOARD_LOOK,
);

const HOLES: readonly ChineseCheckersHole[] = chineseCheckersBoardHoles(CHINESE_CHECKERS_STAR_SPEC);
const SOUTH_TIP = HOLES.reduce((best, hole) => (hole.r < best.r ? hole : best));
/** Triangle bound: the star is q, r, s <= K or q, r, s >= -K. */
const K = SOUTH_TIP.q;

type Axis = 'q' | 'r' | 's';
const AXES: readonly Axis[] = ['q', 'r', 's'];
const CORNERS: readonly ChineseCheckersCorner[] = [
  'south',
  'southeast',
  'northeast',
  'north',
  'northwest',
  'southwest',
];

/** Which coordinate runs past K in a point, and on which side: read off the
 * kernel's own holes. */
const POINT_AXIS: Readonly<Record<ChineseCheckersCorner, { axis: Axis; sign: 1 | -1 }>> =
  Object.fromEntries(
    CORNERS.map((corner) => {
      const holes = HOLES.filter((hole) => hole.corner === corner);
      for (const axis of AXES) {
        if (holes.every((hole) => hole[axis] > K)) return [corner, { axis, sign: 1 }];
        if (holes.every((hole) => hole[axis] < -K)) return [corner, { axis, sign: -1 }];
      }
      throw new Error(`Chinese checkers star: no axis for ${corner}`);
    }),
  ) as Record<ChineseCheckersCorner, { axis: Axis; sign: 1 | -1 }>;

const OPPOSITE: Readonly<Record<ChineseCheckersCorner, ChineseCheckersCorner>> = {
  south: 'north',
  north: 'south',
  southeast: 'northwest',
  northwest: 'southeast',
  southwest: 'northeast',
  northeast: 'southwest',
};

const r2 = (value: number) => {
  const rounded = Math.round(Math.abs(value) * 100) / 100;
  return value < 0 ? -rounded : rounded || 0;
};

type Cube = { q: number; r: number; s: number };
type Point = { readonly x: number; readonly y: number };

type StarGeometry = {
  readonly rowFraction: number;
  readonly viewBox: ChineseCheckersViewBox;
  readonly centres: readonly Point[];
  readonly outline: readonly Point[];
  readonly tints: Readonly<Record<ChineseCheckersCorner, readonly Point[]>>;
  readonly marble: number;
};

function starGeometry(rowFraction: number, sizeScale: number | null): StarGeometry {
  const row = rowFraction;
  const scale = sizeScale ?? chineseCheckersNeighbourScale(rowFraction);
  // One unit of q or s is `across` spacings square to its edge; one unit of r
  // is a row.
  const across = rowFraction / Math.hypot(0.5, rowFraction);
  const perUnit: Record<Axis, number> = { q: across, r: row, s: across };
  const offset = (axis: Axis) => (LOOK.outlineOffset * scale) / perUnit[axis];
  const reach = (axis: Axis) => (LOOK.homeReach * scale) / perUnit[axis];
  const toPoint = ({ q, r }: Cube): Point => ({ x: r2((q + r / 2) * S), y: r2(-r * row * S) });
  const cube = (q: number, r: number): Cube => ({ q, r, s: -q - r });

  const a = K + offset('q');
  const b = K + offset('r');
  const c = K + offset('s');
  // The six tips (the two triangles' corners) and the six inner corners
  // (where an edge of one triangle crosses an edge of the other), in turn
  // around the middle.
  const corners = [
    cube(a, b),
    cube(a, -a - c),
    cube(-b - c, b),
    cube(-a, -b),
    cube(-a, a + c),
    cube(b + c, -b),
    cube(a, -b),
    cube(a, c - a),
    cube(-a, b),
    cube(c - b, b),
    cube(-a, a - c),
    cube(b - c, -b),
  ].map(toPoint);
  const outline = corners.sort((p, q) => Math.atan2(p.y, p.x) - Math.atan2(q.y, q.x));

  // A point's tint: its tip, where both edges meet, and the two places those
  // edges cross the line `reach` past the point's last row.
  const bound: Record<Axis, number> = { q: a, r: b, s: c };
  const tints = Object.fromEntries(
    CORNERS.map((corner) => {
      const { axis, sign } = POINT_AXIS[corner];
      const [y, z] = AXES.filter((other) => other !== axis) as [Axis, Axis];
      const edgeY = -sign * bound[y];
      const edgeZ = -sign * bound[z];
      const base = sign * (K + 1) - sign * reach(axis);
      const make = (values: Partial<Record<Axis, number>>): Cube => {
        const known = AXES.filter((key) => values[key] !== undefined);
        const missing = AXES.find((key) => values[key] === undefined)!;
        const out = { ...values } as Cube;
        out[missing] = -known.reduce((sum, key) => sum + values[key]!, 0);
        return out;
      };
      return [
        corner,
        [
          make({ [y]: edgeY, [z]: edgeZ }),
          make({ [axis]: base, [y]: edgeY }),
          make({ [axis]: base, [z]: edgeZ }),
        ].map(toPoint),
      ];
    }),
  ) as Record<ChineseCheckersCorner, Point[]>;

  const halfX = Math.max(...outline.map((p) => Math.abs(p.x))) + AIR;
  const halfY = Math.max(...outline.map((p) => Math.abs(p.y))) + AIR;
  const width = r2(2 * halfX);
  const height = r2(2 * halfY);
  return {
    rowFraction,
    viewBox: { minX: -width / 2, minY: -height / 2, width, height },
    centres: HOLES.map((hole) => toPoint(hole)),
    outline,
    tints,
    marble: 0.4 * S * scale,
  };
}

const GEOMETRIES = new Map<string, StarGeometry>();
function geometry(
  rowFraction: number = chineseCheckersRowFraction(),
  sizeScale: number | null = null,
): StarGeometry {
  const key = `${rowFraction}|${sizeScale ?? ''}`;
  let found = GEOMETRIES.get(key);
  if (!found) {
    found = starGeometry(rowFraction, sizeScale);
    GEOMETRIES.set(key, found);
  }
  return found;
}

/** The star figure's viewBox, centred on the middle hole like the board's. */
export function chineseCheckersStarViewBox(
  rowFraction?: number | null,
  sizeScale?: number | null,
): ChineseCheckersViewBox {
  return geometry(rowFraction ?? undefined, sizeScale ?? null).viewBox;
}

/** A star hole's centre in viewBox units (same horizontal spacing as the board;
 * rows at the given row fraction, the board's own when absent). */
export function chineseCheckersStarHoleCenter(id: number, rowFraction?: number | null): Point {
  const centre = geometry(rowFraction ?? undefined).centres[id];
  if (!centre) throw new Error('Invalid Chinese checkers star hole');
  return centre;
}

/** The star's outline corners in viewBox units, in turn around the middle. */
export function chineseCheckersStarOutline(
  rowFraction?: number | null,
  sizeScale?: number | null,
): readonly Point[] {
  return geometry(rowFraction ?? undefined, sizeScale ?? null).outline;
}

/** A marble colour with its own outline, for a light marble on the plate. */
export type ChineseCheckersStarMarble = { readonly fill: string; readonly stroke: string };

export type ChineseCheckersStarDiagramOptions = {
  /** A CSS colour for each point whose 10 holes hold marbles; a point left
   * out is empty and untinted. */
  readonly points: Partial<
    Readonly<Record<ChineseCheckersCorner, string | ChineseCheckersStarMarble>>
  >;
  /** Accessible name. */
  readonly title: string;
  readonly className?: string;
  readonly style?: string;
  /** Row height over spacing; absent is the one boards draw with now. */
  readonly rowFraction?: number | null;
  /** Scale for what is sized against the nearest neighbour (marble, outline
   * margin, tint reach); absent is the row fraction's own. */
  readonly sizeScale?: number | null;
  readonly marbles?: ChineseCheckersMarbleStyle | null;
};

const mix = (color: string, percent: number, base: string) =>
  `color-mix(in srgb, ${color} ${percent}%, ${base})`;

const escapeXml = (text: string) =>
  text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

/** The star as a static SVG string. Pure. */
export function renderChineseCheckersStarDiagramSvg(
  options: ChineseCheckersStarDiagramOptions,
): string {
  const shape = geometry(options.rowFraction ?? undefined, options.sizeScale ?? null);
  const { minX, minY, width, height } = shape.viewBox;
  const { ink, boardBg } = CHINESE_CHECKERS_PAGE_COLORS;
  const marbles = options.marbles ?? CHINESE_CHECKERS_DEFAULT_MARBLE_STYLE;
  const pts = (points: readonly Point[]) => points.map((p) => `${p.x},${p.y}`).join(' ');
  const fillOf = (corner: ChineseCheckersCorner): string | undefined => {
    const point = options.points[corner];
    return typeof point === 'object' ? point.fill : point;
  };
  const tintOf = (corner: ChineseCheckersCorner): string | null => {
    const travelling = fillOf(OPPOSITE[corner]);
    return options.points[corner] && travelling ? mix(travelling, LOOK.homeTint, '#ffffff') : null;
  };
  const zoneFill = (hole: ChineseCheckersHole) => (hole.corner && tintOf(hole.corner)) || boardBg;
  const title = escapeXml(options.title);
  const style = options.style ? ` style="${escapeXml(options.style)}"` : '';
  const out: string[] = [
    `<svg class="cc-star${options.className ? ` ${escapeXml(options.className)}` : ''}"${style} viewBox="${minX} ${minY} ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
  ];

  const colours = CORNERS.flatMap((corner) => {
    const point = options.points[corner];
    if (!point) return [];
    const colour = typeof point === 'object' ? point.fill : point;
    const stroke = typeof point === 'object' ? point.stroke : null;
    return [[corner, colour, stroke] as const];
  });
  if (marbles === 'shaded') {
    out.push('<defs>');
    for (const [corner, colour] of colours) {
      out.push(
        `<radialGradient id="cc-star-marble-${corner}" cx="0.42" cy="0.38" r="0.62">`,
        `<stop offset="0" style="stop-color:${mix(colour, 62, '#ffffff')}"/>`,
        `<stop offset="0.55" style="stop-color:${colour}"/>`,
        `<stop offset="1" style="stop-color:${mix(colour, 82, '#000000')}"/>`,
        '</radialGradient>',
      );
    }
    out.push('</defs>');
  }

  // Plate and point tints.
  out.push('<g class="cc-star-plate" aria-hidden="true">');
  out.push(`<polygon points="${pts(shape.outline)}" style="fill:${boardBg}"/>`);
  for (const corner of CORNERS) {
    const tint = tintOf(corner);
    if (!tint) continue;
    out.push(
      `<polygon class="cc-star-point cc-star-point--${corner}" points="${pts(shape.tints[corner])}" style="fill:${tint}"/>`,
    );
  }
  out.push('</g>');

  // Lattice: every neighbouring pair once, from the kernel's neighbour table.
  const edges: string[] = [];
  for (const hole of HOLES) {
    for (const other of chineseCheckersNeighbors(hole.id, CHINESE_CHECKERS_STAR_SPEC)) {
      if (other < hole.id) continue;
      const p = shape.centres[hole.id]!;
      const q = shape.centres[other]!;
      edges.push(`M${p.x} ${p.y}L${q.x} ${q.y}`);
    }
  }
  out.push(
    '<g class="cc-star-lattice" fill="none" stroke-linecap="round" aria-hidden="true">',
    `<path d="${edges.join('')}" style="stroke:${mix(ink, LOOK.latticeInk, boardBg)}" stroke-width="${LOOK.latticeWidth}"/>`,
    '</g>',
  );

  // Holes.
  out.push('<g class="cc-star-holes" aria-hidden="true">');
  const holeRadius = r2(LOOK.holeRadius * S);
  for (const hole of HOLES) {
    const { x, y } = shape.centres[hole.id]!;
    const base = zoneFill(hole);
    out.push(
      `<circle class="cc-star-hole" cx="${x}" cy="${y}" r="${holeRadius}" style="fill:${base};stroke:${mix(ink, LOOK.holeInk, base)}" stroke-width="${LOOK.holeStroke}"/>`,
    );
  }
  out.push('</g>');

  // The outline after the fills, mitred like the diamond's.
  out.push(
    `<g class="cc-star-outline" fill="none" aria-hidden="true" style="stroke:${ink}">`,
    `<polygon points="${pts(shape.outline)}" stroke-width="${LOOK.outlineWidth}" stroke-linejoin="miter" stroke-miterlimit="4" shape-rendering="geometricPrecision"/>`,
    '</g>',
  );

  // Marbles, painted as the board paints its own.
  out.push('<g class="cc-star-marbles" aria-hidden="true">');
  const radius = r2(shape.marble);
  for (const [corner, colour, outline] of colours) {
    const paint =
      marbles === 'shaded'
        ? `fill:url(#cc-star-marble-${corner});stroke:${outline ?? mix(colour, 50, '#000000')}`
        : `fill:${colour};stroke:${outline ?? mix(colour, 55, '#000')}`;
    const strokeWidth = marbles === 'shaded' ? 1.2 : 1.5;
    for (const hole of HOLES) {
      if (hole.corner !== corner) continue;
      const { x, y } = shape.centres[hole.id]!;
      out.push(
        `<circle class="cc-star-marble" data-point="${corner}" cx="${x}" cy="${y}" r="${radius}" style="${paint}" stroke-width="${strokeWidth}"/>`,
      );
    }
  }
  out.push('</g></svg>');
  return out.join('');
}
