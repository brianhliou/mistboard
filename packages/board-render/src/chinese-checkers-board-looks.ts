// Board looks for the Chinese checkers star board (#1232): the line-drawn
// diagram direction from the first playtest. Look b is the board (playtest
// verdict 2026-12-01); a, c and d stay reachable with ?ccboard=a|c|d, and
// 'classic', the first plate with its tints and wells, is drawn by
// chinese-checkers-board.ts itself.
//
// Every look draws a crisp star: the two triangles of the kernel offset
// outward by OUTLINE_OFFSET hole spacings and merged into one 12-point
// polygon, each of its six points rounded with a small arc (TIP_RADIUS) so a
// point ends a little short of where the offset edges would meet. The
// viewBox holds the whole outline, stroke included (a test computes the
// extremes). The zones share that geometry in cube coordinates
// (packages/game/src/variants-chinese-checkers.ts): a star point is where one
// coordinate passes D = 4 + offset, the hexagon is where none does, and a
// 15-piece home is its point plus the strip up to half a row past the row of
// five, so every zone edge falls between holes. The four side points are
// neutral (a move may pass through but not end there) and each look marks
// them as out of bounds.
//
// Only drawing changes here; the pieces keep one circle each with the same
// class and data attributes, so anything that finds them still does. How the
// marbles are painted (flat or shaded) is a separate renderer option.

import { CHINESE_CHECKERS_HOLES } from '@mistboard/game';

export const CHINESE_CHECKERS_BOARD_LOOKS = ['b', 'a', 'c', 'd', 'classic'] as const;
export type ChineseCheckersBoardLook = (typeof CHINESE_CHECKERS_BOARD_LOOKS)[number];
/** The look drawn when none is asked for, on every surface. */
export const CHINESE_CHECKERS_DEFAULT_BOARD_LOOK: ChineseCheckersBoardLook = 'b';
/** The line-drawn looks this module draws ('classic' is the board's own). */
export type ChineseCheckersLineLook = Exclude<ChineseCheckersBoardLook, 'classic'>;

/** A look from a query value: b, a, c, d or classic, else null (the default). */
export function parseChineseCheckersBoardLook(
  value: string | null | undefined,
): ChineseCheckersBoardLook | null {
  const normal = (value ?? '').trim().toLowerCase();
  return (CHINESE_CHECKERS_BOARD_LOOKS as readonly string[]).includes(normal)
    ? (normal as ChineseCheckersBoardLook)
    : null;
}

export const CHINESE_CHECKERS_MARBLE_STYLES = ['flat', 'shaded'] as const;
/** How a marble is painted: one flat colour, or a lit radial gradient. */
export type ChineseCheckersMarbleStyle = (typeof CHINESE_CHECKERS_MARBLE_STYLES)[number];
export const CHINESE_CHECKERS_DEFAULT_MARBLE_STYLE: ChineseCheckersMarbleStyle = 'flat';

/** A marble style from a query value: flat or shaded, else null (the default). */
export function parseChineseCheckersMarbleStyle(
  value: string | null | undefined,
): ChineseCheckersMarbleStyle | null {
  const normal = (value ?? '').trim().toLowerCase();
  return (CHINESE_CHECKERS_MARBLE_STYLES as readonly string[]).includes(normal)
    ? (normal as ChineseCheckersMarbleStyle)
    : null;
}

type Zone = 'hex' | 'red' | 'blue' | 'neutral';

type LookSpec = {
  /** Which lattice edges are drawn: every one, none touching a neutral hole, or none. */
  readonly lattice: 'all' | 'core' | 'none';
  /** Lattice ink as a percent of the board ink over the plate; width in viewBox units. */
  readonly latticeInk: number;
  readonly latticeWidth: number;
  /** Lattice ink inside the neutral points, when drawn. */
  readonly neutralLatticeInk: number;
  readonly hole: 'ring' | 'socket';
  /** Hole radius as a fraction of a spacing, inside and in the neutral points. */
  readonly holeRadius: number;
  readonly neutralHoleRadius: number;
  readonly holeInk: number;
  readonly neutralHoleInk: number;
  readonly holeStroke: number;
  readonly neutral: 'grey' | 'dim' | 'hatch' | 'outline';
  /** Home tint, percent of the side's ink over the plate. */
  readonly homeTint: number;
  /** Stroke the home edge in the side's ink at this percent (0: none). */
  readonly homeEdge: number;
  readonly outlineWidth: number;
  /** Destination dot radius as a fraction of a spacing. */
  readonly hint: number;
};

const SPECS: Record<ChineseCheckersLineLook, LookSpec> = {
  // a: the reference diagram. Every edge, rings at the nodes, tinted homes,
  // grey neutral points with their lattice greyed too.
  a: {
    lattice: 'all',
    latticeInk: 42,
    latticeWidth: 1.1,
    neutralLatticeInk: 24,
    hole: 'ring',
    holeRadius: 0.16,
    neutralHoleRadius: 0.13,
    holeInk: 70,
    neutralHoleInk: 34,
    holeStroke: 1.3,
    neutral: 'grey',
    homeTint: 32,
    homeEdge: 0,
    outlineWidth: 1.7,
    hint: 0.18,
  },
  // b: the same structure, quieter. Hairline edges, small rings, colour only
  // on the homes, neutral points dimmed with faint holes.
  b: {
    lattice: 'all',
    latticeInk: 22,
    latticeWidth: 0.8,
    neutralLatticeInk: 11,
    hole: 'ring',
    holeRadius: 0.12,
    neutralHoleRadius: 0.1,
    holeInk: 46,
    neutralHoleInk: 22,
    holeStroke: 1,
    neutral: 'dim',
    homeTint: 24,
    homeEdge: 0,
    outlineWidth: 1.2,
    hint: 0.17,
  },
  // c: no lattice. Sockets, filled home shapes with a coloured edge, hatched
  // neutral points, plain hexagon.
  c: {
    lattice: 'none',
    latticeInk: 0,
    latticeWidth: 0,
    neutralLatticeInk: 0,
    hole: 'socket',
    holeRadius: 0.2,
    neutralHoleRadius: 0.14,
    holeInk: 30,
    neutralHoleInk: 18,
    holeStroke: 0.9,
    neutral: 'hatch',
    homeTint: 34,
    homeEdge: 60,
    outlineWidth: 1.6,
    hint: 0.19,
  },
  // d: lattice only where a piece may stop (hexagon and homes); the neutral
  // points are bare outlines with small open holes to hop through.
  d: {
    lattice: 'core',
    latticeInk: 34,
    latticeWidth: 1,
    neutralLatticeInk: 0,
    hole: 'ring',
    holeRadius: 0.15,
    neutralHoleRadius: 0.09,
    holeInk: 62,
    neutralHoleInk: 30,
    holeStroke: 1.2,
    neutral: 'outline',
    homeTint: 30,
    homeEdge: 0,
    outlineWidth: 1.5,
    hint: 0.18,
  },
};

export function chineseCheckersLookHintRadius(look: ChineseCheckersLineLook): number {
  return SPECS[look].hint;
}

export type ChineseCheckersLookPalette = {
  readonly ink: string;
  readonly boardBg: string;
  readonly red: string;
  readonly blue: string;
  readonly mix: (color: string, percent: number, base: string) => string;
};

export type ChineseCheckersLookContext = {
  readonly look: ChineseCheckersLineLook;
  readonly flip: boolean;
  readonly piecesPerSide: 10 | 15;
  readonly spacing: number;
  readonly palette: ChineseCheckersLookPalette;
};

/** Outline offset beyond the outer rows, in spacings: room for a piece
 * (0.4) plus a small gap. */
const OUTLINE_OFFSET = 0.52;
/** Radius of the arc that rounds each of the six points, in spacings. */
export const CHINESE_CHECKERS_TIP_RADIUS = 0.22;
/** Straight segments per rounded point. */
const TIP_SEGMENTS = 6;
const ROW_FRACTION = Math.sqrt(3) / 2;
const D = 4 + OUTLINE_OFFSET / ROW_FRACTION;

type Cube = readonly [number, number, number];
/** A half-plane in cube coordinates: a . (q, r, s) <= k. */
type HalfPlane = readonly [Cube, number];

function clip(polygon: readonly Cube[], [a, k]: HalfPlane): Cube[] {
  const f = (c: Cube) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2] - k;
  const out: Cube[] = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const p = polygon[i]!;
    const n = polygon[(i + 1) % polygon.length]!;
    const fp = f(p);
    const fn = f(n);
    if (fp <= 0) out.push(p);
    if ((fp < 0 && fn > 0) || (fp > 0 && fn < 0)) {
      const t = fp / (fp - fn);
      out.push([p[0] + t * (n[0] - p[0]), p[1] + t * (n[1] - p[1]), p[2] + t * (n[2] - p[2])]);
    }
  }
  return out;
}

/** Drop repeated and collinear vertices, so a clip that runs along an edge
 * leaves no zero-width spike for a stroke to draw. */
function simplify(polygon: readonly Cube[]): Cube[] {
  let points = [...polygon];
  let changed = true;
  while (changed && points.length > 3) {
    changed = false;
    for (let i = 0; i < points.length; i += 1) {
      const p = points[(i + points.length - 1) % points.length]!;
      const v = points[i]!;
      const n = points[(i + 1) % points.length]!;
      const cross = (p[0] - v[0]) * (n[1] - v[1]) - (p[1] - v[1]) * (n[0] - v[0]);
      if (Math.abs(cross) < 1e-9) {
        points = points.filter((_, index) => index !== i);
        changed = true;
        break;
      }
    }
  }
  return points;
}

const clipAll = (polygon: readonly Cube[], planes: readonly HalfPlane[]) =>
  simplify(planes.reduce<Cube[]>((poly, plane) => clip(poly, plane), [...polygon]));

// Cube coordinates to the plane in spacings (x east, y south) and back.
const toPlane = ([q, r]: Cube): [number, number] => [q + r / 2, -r * ROW_FRACTION];
const fromPlane = (x: number, y: number): Cube => {
  const r = -y / ROW_FRACTION;
  const q = x - r / 2;
  return [q, r, -q - r];
};

/** Replace each star point (a 60-degree corner) with an arc of `radius`
 * spacings tangent to both edges. */
function roundPoints(polygon: readonly Cube[], radius: number): Cube[] {
  const out: Cube[] = [];
  const n = polygon.length;
  for (let i = 0; i < n; i += 1) {
    const [px, py] = toPlane(polygon[(i + n - 1) % n]!);
    const [vx, vy] = toPlane(polygon[i]!);
    const [nx, ny] = toPlane(polygon[(i + 1) % n]!);
    const ax = px - vx;
    const ay = py - vy;
    const bx = nx - vx;
    const by = ny - vy;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    const ua = [ax / la, ay / la] as const;
    const ub = [bx / lb, by / lb] as const;
    const angle = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1])));
    // A star point meets at 60 degrees; an inner corner opens to 120 (and
    // turns the other way), so it stays sharp.
    if (angle > Math.PI / 2) {
      out.push(polygon[i]!);
      continue;
    }
    const tangent = radius / Math.tan(angle / 2);
    const centreDistance = radius / Math.sin(angle / 2);
    const bisector = [ua[0] + ub[0], ua[1] + ub[1]] as const;
    const bl = Math.hypot(bisector[0], bisector[1]);
    const cx = vx + (bisector[0] / bl) * centreDistance;
    const cy = vy + (bisector[1] / bl) * centreDistance;
    const start = Math.atan2(vy + ua[1] * tangent - cy, vx + ua[0] * tangent - cx);
    const end = Math.atan2(vy + ub[1] * tangent - cy, vx + ub[0] * tangent - cx);
    let sweep = end - start;
    while (sweep <= -Math.PI) sweep += 2 * Math.PI;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    for (let k = 0; k <= TIP_SEGMENTS; k += 1) {
      const theta = start + (sweep * k) / TIP_SEGMENTS;
      out.push(fromPlane(cx + radius * Math.cos(theta), cy + radius * Math.sin(theta)));
    }
  }
  return out;
}

// The star: tips and inner corners in order round the board, each tip
// rounded.
const STAR: Cube[] = roundPoints(
  [
    [D, -2 * D, D],
    [D, -D, 0],
    [2 * D, -D, -D],
    [D, 0, -D],
    [D, D, -2 * D],
    [0, D, -D],
    [-D, 2 * D, -D],
    [-D, D, 0],
    [-2 * D, D, D],
    [-D, 0, D],
    [-D, -D, 2 * D],
    [0, -D, D],
  ],
  CHINESE_CHECKERS_TIP_RADIUS,
);

const plane = (q: number, r: number, s: number, k: number): HalfPlane => [[q, r, s], k];

// Zone polygons in the board's own frame (Red's home south), cube coordinates.
const POINTS: Record<'south' | 'north' | 'se' | 'nw' | 'sw' | 'ne', Cube[]> = {
  south: clipAll(STAR, [plane(0, 1, 0, -D)]),
  north: clipAll(STAR, [plane(0, -1, 0, -D)]),
  se: clipAll(STAR, [plane(-1, 0, 0, -D)]),
  nw: clipAll(STAR, [plane(1, 0, 0, -D)]),
  sw: clipAll(STAR, [plane(0, 0, -1, -D)]),
  ne: clipAll(STAR, [plane(0, 0, 1, -D)]),
};
const HOME15 = {
  red: clipAll(STAR, [plane(0, 1, 0, -3.5), plane(1, 0, 0, D), plane(0, 0, 1, D)]),
  blue: clipAll(STAR, [plane(0, -1, 0, -3.5), plane(-1, 0, 0, D), plane(0, 0, -1, D)]),
};
const NEUTRAL_POINTS = [POINTS.se, POINTS.ne, POINTS.nw, POINTS.sw];

function zoneOf(id: number, piecesPerSide: 10 | 15): Zone {
  const hole = CHINESE_CHECKERS_HOLES[id]!;
  if (hole.corner === 'south') return 'red';
  if (hole.corner === 'north') return 'blue';
  if (hole.corner !== null) return 'neutral';
  if (piecesPerSide === 15) {
    if (hole.r === -4 && hole.q <= 4 && hole.s <= 4) return 'red';
    if (hole.r === 4 && hole.q >= -4 && hole.s >= -4) return 'blue';
  }
  return 'hex';
}

// Every adjacent pair once (E, NE and NW from each hole), and whether either
// end is in a neutral point.
const HOLE_AT = new Map(CHINESE_CHECKERS_HOLES.map((hole) => [`${hole.q},${hole.r}`, hole]));
const EDGES: readonly (readonly [number, number, boolean])[] = CHINESE_CHECKERS_HOLES.flatMap(
  (hole) =>
    (
      [
        [1, 0],
        [0, 1],
        [-1, 1],
      ] as const
    ).flatMap(([dq, dr]) => {
      const other = HOLE_AT.get(`${hole.q + dq},${hole.r + dr}`);
      if (!other) return [];
      const neutral = (h: typeof hole) =>
        h.corner !== null && h.corner !== 'south' && h.corner !== 'north';
      return [[hole.id, other.id, neutral(hole) || neutral(other)] as const];
    }),
);

const r2 = (value: number) => {
  const rounded = Math.round(Math.abs(value) * 100) / 100;
  return value < 0 ? -rounded : rounded;
};

/** The look's layers under the last-move marks: defs, star, zones, lattice,
 * holes and the outline, as one SVG fragment. */
export function renderChineseCheckersLookBackground(
  context: ChineseCheckersLookContext,
  holeCenter: (id: number) => { readonly x: number; readonly y: number },
): string {
  const spec = SPECS[context.look];
  const { ink, boardBg, red, blue, mix } = context.palette;
  const S = context.spacing;
  const row = S * ROW_FRACTION;
  const sign = context.flip ? -1 : 1;
  const toPoint = ([q, r]: Cube) =>
    `${r2(sign * (q + r / 2) * S) || 0},${r2(sign * -r * row) || 0}`;
  const pts = (polygon: readonly Cube[]) => polygon.map(toPoint).join(' ');

  // Homes tint toward white, not the board: blue over a warm board turns grey
  // and reads as one more neutral point.
  const redTint = mix(red, spec.homeTint, '#ffffff');
  const blueTint = mix(blue, spec.homeTint, '#ffffff');
  const neutralFill =
    spec.neutral === 'grey'
      ? mix('#8e8e8e', 42, boardBg)
      : spec.neutral === 'dim'
        ? mix(ink, 9, boardBg)
        : spec.neutral === 'outline'
          ? mix(ink, 7, boardBg)
          : boardBg;
  const zoneFill: Record<Zone, string> = {
    hex: boardBg,
    red: redTint,
    blue: blueTint,
    neutral: neutralFill,
  };
  const homes =
    context.piecesPerSide === 15
      ? { red: HOME15.red, blue: HOME15.blue }
      : { red: POINTS.south, blue: POINTS.north };

  const out: string[] = [];
  const id = `cc-look-${context.look}`;
  if (spec.neutral === 'hatch') {
    out.push(
      '<defs>',
      `<pattern id="${id}-hatch" patternUnits="userSpaceOnUse" width="7" height="7" patternTransform="rotate(45)">`,
      `<rect width="7" height="7" style="fill:${boardBg}"/>`,
      `<line x1="0" y1="0" x2="0" y2="7" style="stroke:${mix(ink, 34, boardBg)}" stroke-width="1.8"/>`,
      '</pattern>',
      '</defs>',
    );
  }

  // Plate and zones.
  out.push(`<g class="cc-plate cc-plate--${context.look}" aria-hidden="true">`);
  out.push(`<polygon points="${pts(STAR)}" style="fill:${boardBg}"/>`);
  const neutralStyle = spec.neutral === 'hatch' ? `fill:url(#${id}-hatch)` : `fill:${neutralFill}`;
  for (const polygon of NEUTRAL_POINTS) {
    out.push(`<polygon class="cc-neutral" points="${pts(polygon)}" style="${neutralStyle}"/>`);
  }
  for (const side of ['red', 'blue'] as const) {
    const color = side === 'red' ? red : blue;
    const edge =
      spec.homeEdge > 0
        ? `;stroke:${mix(color, spec.homeEdge, boardBg)};stroke-width:1.4;stroke-linejoin:miter`
        : '';
    out.push(
      `<polygon class="cc-home cc-home--${side}" points="${pts(homes[side])}" style="fill:${zoneFill[side]}${edge}"/>`,
    );
  }
  out.push('</g>');

  // Lattice: one path per ink, every adjacent pair once.
  if (spec.lattice !== 'none') {
    const core: string[] = [];
    const side: string[] = [];
    for (const [from, to, touchesNeutral] of EDGES) {
      if (touchesNeutral && spec.lattice === 'core') continue;
      const a = holeCenter(from);
      const b = holeCenter(to);
      (touchesNeutral ? side : core).push(`M${a.x} ${a.y}L${b.x} ${b.y}`);
    }
    out.push(
      `<g class="cc-lattice" fill="none" stroke-linecap="round" aria-hidden="true">`,
      `<path d="${core.join('')}" style="stroke:${mix(ink, spec.latticeInk, boardBg)}" stroke-width="${spec.latticeWidth}"/>`,
    );
    if (side.length > 0) {
      out.push(
        `<path class="cc-lattice-neutral" d="${side.join('')}" style="stroke:${mix(ink, spec.neutralLatticeInk, neutralFill)}" stroke-width="${spec.latticeWidth}"/>`,
      );
    }
    out.push('</g>');
  }

  // Holes.
  out.push(`<g class="cc-wells cc-wells--${context.look}" aria-hidden="true">`);
  for (const hole of CHINESE_CHECKERS_HOLES) {
    const zone = zoneOf(hole.id, context.piecesPerSide);
    const neutral = zone === 'neutral';
    const { x, y } = holeCenter(hole.id);
    const radius = r2((neutral ? spec.neutralHoleRadius : spec.holeRadius) * S);
    const base = zoneFill[zone];
    const inkPercent = neutral ? spec.neutralHoleInk : spec.holeInk;
    if (spec.hole === 'ring') {
      out.push(
        `<circle cx="${x}" cy="${y}" r="${radius}" style="fill:${base};stroke:${mix(ink, inkPercent, base)}" stroke-width="${spec.holeStroke}"/>`,
      );
    } else {
      out.push(
        `<circle cx="${x}" cy="${y}" r="${radius}" style="fill:${mix(ink, inkPercent, base)};stroke:${mix(ink, inkPercent + 22, base)}" stroke-width="${spec.holeStroke}"/>`,
      );
    }
  }
  out.push('</g>');

  // The outline last, so no zone fill covers half of it; in look d the
  // neutral points' inner edge is drawn too.
  out.push(
    `<g class="cc-outline" fill="none" stroke-linejoin="miter" aria-hidden="true" style="stroke:${ink}">`,
  );
  if (spec.neutral === 'outline') {
    for (const polygon of NEUTRAL_POINTS) {
      out.push(
        `<polygon points="${pts(polygon)}" style="stroke:${mix(ink, 45, boardBg)}" stroke-width="1" stroke-dasharray="3 3"/>`,
      );
    }
  }
  out.push(`<polygon points="${pts(STAR)}" stroke-width="${spec.outlineWidth}"/>`, '</g>');
  return out.join('');
}

/** Gradient defs for shaded marbles, one per side. */
export function renderChineseCheckersMarbleDefs(palette: ChineseCheckersLookPalette): string {
  const out = ['<defs>'];
  for (const [side, color] of [
    ['red', palette.red],
    ['blue', palette.blue],
  ] as const) {
    out.push(
      `<radialGradient id="cc-marble-${side}" cx="0.42" cy="0.38" r="0.62">`,
      `<stop offset="0" style="stop-color:${palette.mix(color, 62, '#ffffff')}"/>`,
      `<stop offset="0.55" style="stop-color:${color}"/>`,
      `<stop offset="1" style="stop-color:${palette.mix(color, 82, '#000000')}"/>`,
      '</radialGradient>',
    );
  }
  out.push('</defs>');
  return out.join('');
}

/** The style attribute of a marble: flat is one colour with a darker rim,
 * shaded fills from the gradient renderChineseCheckersMarbleDefs drew. */
export function chineseCheckersMarbleStyle(
  style: ChineseCheckersMarbleStyle,
  side: 'red' | 'blue',
  palette: ChineseCheckersLookPalette,
): { readonly style: string; readonly strokeWidth: number } {
  const color = side === 'red' ? palette.red : palette.blue;
  return style === 'shaded'
    ? {
        style: `fill:url(#cc-marble-${side});stroke:${palette.mix(color, 50, '#000000')}`,
        strokeWidth: 1.2,
      }
    : { style: `fill:${color};stroke:${palette.mix(color, 55, '#000')}`, strokeWidth: 1.5 };
}
