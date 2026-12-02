// Board looks for the Chinese checkers star board (#1232): the line-drawn
// diagram direction from the first playtest. Look b is the board (playtest
// verdict 2026-12-01); a, c and d stay reachable with ?ccboard=a|c|d, and
// 'classic', the first plate with its tints and wells, is drawn by
// chinese-checkers-board.ts itself.
//
// Every look draws a crisp star: the two triangles of the kernel offset
// outward by OUTLINE_OFFSET hole spacings and merged into one 12-point
// polygon with six sharp, mitred points. The viewBox holds the whole outline,
// stroke and miter included (a test computes the extremes). The zones are
// built from the outline's own vertices in cube coordinates
// (packages/game/src/variants-chinese-checkers.ts): a star point is the
// triangle of its tip and the two notches beside it, where one coordinate
// passes D = 4 + offset, and the hexagon is where none does. The four side
// points are neutral (a move may pass through but not end there) and each
// look marks them as out of bounds.
//
// Each home point is tinted in the colour of the side that must reach it:
// Red starts on the blue point and fills the red one, and Blue the other way
// round.
//
// Only drawing changes here; the pieces keep one circle each with the same
// class and data attributes, so anything that finds them still does. How the
// marbles are painted (flat or shaded) is a separate renderer option.

import { CHINESE_CHECKERS_HOLES, chineseCheckersHomeHoles } from '@mistboard/game';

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
  readonly spacing: number;
  readonly palette: ChineseCheckersLookPalette;
  /** 10 tints the star point; 15 tints the point and the row of five. */
  readonly piecesPerSide: 10 | 15;
};

/** Outline offset beyond the outer rows, in spacings: room for a piece
 * (0.4) plus a small gap. */
const OUTLINE_OFFSET = 0.52;
const ROW_FRACTION = Math.sqrt(3) / 2;
const D = 4 + OUTLINE_OFFSET / ROW_FRACTION;

type Cube = readonly [number, number, number];

// The star: its six sharp points and the six notches between them, in order
// round the board, in cube coordinates in the board's own frame (Red's home
// south). Even indices are the points, odd ones the notches.
const STAR: readonly Cube[] = [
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
];

/** A star point as a triangle: the notch before it, its tip and the notch
 * after it, the very vertices the outline is drawn through, so a zone fill
 * meets the outline and the hexagon on the same lines. */
const pointOf = (tip: number): Cube[] => [
  STAR[(tip + STAR.length - 1) % STAR.length]!,
  STAR[tip]!,
  STAR[(tip + 1) % STAR.length]!,
];

// Red's home is the south point, Blue's the north one; the other four are
// neutral. A 10-piece home is the point. A 15-piece home adds the row of five
// inside the hexagon, so its tint is a triangle of five rows: the point's two
// sides run on past the notches, along the hexagon's edges with the neutral
// points beside it (the same lines, so no seam and no overlap), to a base
// half a row beyond the row of five. That base is at 3.5 rows from the middle
// against the point's D; it stays inside the hexagon, so the outline needs no
// clip.
const FIVE_ROW_BASE = 3.5;
const homeOf = (tip: number, pieces: 10 | 15): Cube[] => {
  const [before, point, after] = pointOf(tip) as [Cube, Cube, Cube];
  if (pieces === 10) return [before, point, after];
  // Along tip -> notch, the tip's far coordinate goes from 2D to D; stop
  // where it reaches the five-row base.
  const k = (2 * D - FIVE_ROW_BASE) / D;
  const along = (notch: Cube): Cube => [
    point[0] + (notch[0] - point[0]) * k,
    point[1] + (notch[1] - point[1]) * k,
    point[2] + (notch[2] - point[2]) * k,
  ];
  return [along(before), point, along(after)];
};
const HOMES = {
  10: { red: homeOf(0, 10), blue: homeOf(6, 10) },
  15: { red: homeOf(0, 15), blue: homeOf(6, 15) },
} as const;
const NEUTRAL_POINTS = [pointOf(2), pointOf(4), pointOf(8), pointOf(10)];

/** The home tint's corners in cube coordinates (Red's home south), for a
 * test to check every home hole lies inside it and no other does. */
export function chineseCheckersLookHomeCorners(
  side: 'red' | 'blue',
  pieces: 10 | 15,
): readonly (readonly [number, number, number])[] {
  return HOMES[pieces][side];
}

const HOME_SETS = {
  10: {
    red: new Set(chineseCheckersHomeHoles('red', 10)),
    blue: new Set(chineseCheckersHomeHoles('blue', 10)),
  },
  15: {
    red: new Set(chineseCheckersHomeHoles('red', 15)),
    blue: new Set(chineseCheckersHomeHoles('blue', 15)),
  },
} as const;

/** The zone a hole sits in: 'red' is Red's home, 'blue' Blue's. */
function zoneOf(id: number, pieces: 10 | 15): Zone {
  if (HOME_SETS[pieces].red.has(id)) return 'red';
  if (HOME_SETS[pieces].blue.has(id)) return 'blue';
  const hole = CHINESE_CHECKERS_HOLES[id]!;
  if (hole.corner !== null) return 'neutral';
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
  // and reads as one more neutral point. Each home takes the colour of the
  // side travelling to it, the opponent of the side that starts there.
  const redTint = mix(red, spec.homeTint, '#ffffff');
  const blueTint = mix(blue, spec.homeTint, '#ffffff');
  const goalColor = { red: blue, blue: red } as const;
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
    red: blueTint,
    blue: redTint,
    neutral: neutralFill,
  };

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
    const color = goalColor[side];
    const edge =
      spec.homeEdge > 0
        ? `;stroke:${mix(color, spec.homeEdge, boardBg)};stroke-width:1.4;stroke-linejoin:miter`
        : '';
    out.push(
      `<polygon class="cc-home cc-home--${side}" points="${pts(HOMES[context.piecesPerSide][side])}" style="fill:${zoneFill[side]}${edge}"/>`,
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
  // One closed polygon through the twelve vertices, mitred (a 60-degree
  // point's miter is twice the half-width, inside the default limit of 4),
  // antialiased as geometry.
  out.push(
    `<polygon class="cc-outline-star" points="${pts(STAR)}" stroke-width="${spec.outlineWidth}" stroke-linejoin="miter" stroke-miterlimit="4" shape-rendering="geometricPrecision"/>`,
    '</g>',
  );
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
