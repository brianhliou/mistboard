// Board looks for the Chinese checkers board (#1232): the line-drawn
// diagram direction from the first playtest. Look b is the board (playtest
// verdict 2026-12-01); a, c and d stay reachable with ?ccboard=a|c|d, and
// 'classic', the first plate with its tints and wells, is drawn by
// chinese-checkers-board.ts itself.
//
// Every look draws a crisp diamond, the canonical board (decided
// 2026-12-02): the lines through the kernel's four edge rows offset outward
// by OUTLINE_OFFSET hole spacings, with four sharp, mitred corners. The
// viewBox holds the whole outline, stroke and miter included (a test
// computes the extremes). A home is the triangle of the tip corner and the
// two edge points far enough past the home's last row that its marbles sit
// inside the tint with a gap (HOME_REACH; the board test checks every one)
// (packages/game/src/variants-chinese-checkers.ts). The diamond has no
// neutral holes.
//
// Each home is tinted in the colour of the side that must reach it: Red
// starts on the blue tip and fills the red one, and Blue the other way round.
//
// Only drawing changes here; the pieces keep one circle each with the same
// class and data attributes, so anything that finds them still does. How the
// marbles are painted (flat or shaded) is a separate renderer option.

import {
  CHINESE_CHECKERS_HOLES,
  chineseCheckersHomeHoles,
} from '@mistboard/game/variants-chinese-checkers';
import {
  CHINESE_CHECKERS_ROW_FRACTION,
  chineseCheckersNeighbourScale,
} from './chinese-checkers-rows.js';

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
  // c: no lattice. Sockets, filled home shapes with a coloured edge, plain
  // middle. (The neutral fields below are the star's; the diamond has none.)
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
  /** 10 tints the tip's four rows; 15 its five. */
  readonly piecesPerSide: 10 | 15;
  /** Row height over spacing (chinese-checkers-rows.ts); absent is the default. */
  readonly rowFraction?: number;
};

/** Outline offset beyond the outer rows, in spacings: room for a piece
 * (0.4) plus a small gap, both shrinking with the marble on a flatter board. */
const OUTLINE_OFFSET = 0.52;
/** How far a home tint's base runs past the centres of the home's last row,
 * square to the row, in spacings: a marble (0.4) with its rim and a small gap,
 * shrinking with the marble on a flatter board. Half a row, the first value,
 * left the last row's marbles hanging over the edge (#1232). */
const HOME_REACH = 0.5;

/** The numbers a line look draws with, for a figure drawn outside this
 * module from the same recipe (the rules page's classic star,
 * chinese-checkers-star.ts): lattice, holes, home tint and outline, and the
 * outline and home margins in spacings. Read only; the board does not use it. */
export function chineseCheckersLookMetrics(look: ChineseCheckersLineLook): {
  readonly latticeInk: number;
  readonly latticeWidth: number;
  readonly holeRadius: number;
  readonly holeInk: number;
  readonly holeStroke: number;
  readonly homeTint: number;
  readonly outlineWidth: number;
  readonly outlineOffset: number;
  readonly homeReach: number;
} {
  const spec = SPECS[look];
  return {
    latticeInk: spec.latticeInk,
    latticeWidth: spec.latticeWidth,
    holeRadius: spec.holeRadius,
    holeInk: spec.holeInk,
    holeStroke: spec.holeStroke,
    homeTint: spec.homeTint,
    outlineWidth: spec.outlineWidth,
    outlineOffset: OUTLINE_OFFSET,
    homeReach: HOME_REACH,
  };
}

type Cube = readonly [number, number, number];

const Q_LO = Math.min(...CHINESE_CHECKERS_HOLES.map((h) => h.q));
const Q_HI = Math.max(...CHINESE_CHECKERS_HOLES.map((h) => h.q));
const R_MIN = Math.min(...CHINESE_CHECKERS_HOLES.map((h) => h.r));
const R_MAX = Math.max(...CHINESE_CHECKERS_HOLES.map((h) => h.r));

type Frame = {
  readonly diamond: readonly Cube[];
  readonly homes: { readonly [P in 10 | 15]: { readonly red: Cube[]; readonly blue: Cube[] } };
  readonly outline: readonly { x: number; y: number }[];
};

// The diamond: its four sharp corners in cube coordinates in the board's own
// frame (Red's home south), the edge lines q = Q_LO, q = Q_HI, s = Q_LO and
// s = Q_HI moved out by the outline offset, measured square to the edge (one
// unit of q is rowFraction / hypot(1/2, rowFraction) spacings across, exactly
// sqrt(3) / 2 on the equilateral board). Index 0 is Red's tip, 2 Blue's.
function frameFor(rowFraction: number): Frame {
  const across = rowFraction / Math.hypot(0.5, rowFraction);
  const O = (OUTLINE_OFFSET * chineseCheckersNeighbourScale(rowFraction)) / across;
  const HI = Q_HI + O;
  const LO = Q_LO - O;
  const diamond: readonly Cube[] = [
    [HI, -2 * HI, HI],
    [HI, -(HI + LO), LO],
    [LO, -2 * LO, LO],
    [LO, -(HI + LO), HI],
  ];
  // A home of 10 is the tip's four rows, of 15 its five: a triangle from the
  // tip corner along both edge lines to HOME_REACH past the last home row, so
  // its sides are the outline's own lines. Rows are rowFraction spacings
  // apart, so the reach in rows is HOME_REACH (scaled) over the row fraction.
  const reach = (HOME_REACH * chineseCheckersNeighbourScale(rowFraction)) / rowFraction;
  const homeOf = (side: 'red' | 'blue', pieces: 10 | 15): Cube[] => {
    const rows = pieces === 15 ? 5 : 4;
    if (side === 'red') {
      const base = R_MIN + rows - 1 + reach;
      return [[HI, base, -HI - base], diamond[0]!, [-HI - base, base, HI]];
    }
    const base = R_MAX - rows + 1 - reach;
    return [[LO, base, -LO - base], diamond[2]!, [-LO - base, base, LO]];
  };
  return {
    diamond,
    homes: {
      10: { red: homeOf('red', 10), blue: homeOf('blue', 10) },
      15: { red: homeOf('red', 15), blue: homeOf('blue', 15) },
    },
    outline: diamond.map(([q, r]) => ({ x: q + r / 2, y: -r * rowFraction })),
  };
}

const FRAMES = new Map<number, Frame>();
function frame(rowFraction: number): Frame {
  let found = FRAMES.get(rowFraction);
  if (!found) {
    found = frameFor(rowFraction);
    FRAMES.set(rowFraction, found);
  }
  return found;
}

/** The board's outline in spacings (x east, y south of the middle hole),
 * unflipped, at a row fraction (default: the standard board): for a caller
 * sizing the viewBox. */
export function chineseCheckersOutlinePoints(
  rowFraction: number = CHINESE_CHECKERS_ROW_FRACTION,
): readonly { x: number; y: number }[] {
  return frame(rowFraction).outline;
}

/** The standard board's outline (chineseCheckersOutlinePoints at the default). */
export const CHINESE_CHECKERS_OUTLINE_POINTS: readonly { x: number; y: number }[] =
  chineseCheckersOutlinePoints();

/** The home tint's corners in cube coordinates (Red's home south), for a
 * test to check every home hole lies inside it and no other does. */
export function chineseCheckersLookHomeCorners(
  side: 'red' | 'blue',
  pieces: 10 | 15,
  rowFraction: number = CHINESE_CHECKERS_ROW_FRACTION,
): readonly (readonly [number, number, number])[] {
  return frame(rowFraction).homes[pieces][side];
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

/** The look's layers under the last-move marks: defs, plate, zones, lattice,
 * holes and the outline, as one SVG fragment. */
export function renderChineseCheckersLookBackground(
  context: ChineseCheckersLookContext,
  holeCenter: (id: number) => { readonly x: number; readonly y: number },
): string {
  const spec = SPECS[context.look];
  const { ink, boardBg, red, blue, mix } = context.palette;
  const S = context.spacing;
  const rowFraction = context.rowFraction ?? CHINESE_CHECKERS_ROW_FRACTION;
  const row = S * rowFraction;
  const { diamond: DIAMOND, homes: HOMES } = frame(rowFraction);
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
  out.push(`<polygon points="${pts(DIAMOND)}" style="fill:${boardBg}"/>`);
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

  // The outline last, so no zone fill covers half of it: one closed polygon
  // through the four corners, mitred (a 60-degree tip's miter is twice the
  // half-width, inside the default limit of 4), antialiased as geometry.
  out.push(
    `<g class="cc-outline" fill="none" stroke-linejoin="miter" aria-hidden="true" style="stroke:${ink}">`,
    `<polygon class="cc-outline-star" points="${pts(DIAMOND)}" stroke-width="${spec.outlineWidth}" stroke-linejoin="miter" stroke-miterlimit="4" shape-rendering="geometricPrecision"/>`,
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
