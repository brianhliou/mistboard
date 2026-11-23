// Shared geometry for square lattice boards whose stones sit on the grid
// intersections (Gomoku 15x15, Go 9/13/19). Pure: no DOM, no styling.
//
// Points are addressed by column (0 = left) and row (0 = bottom), so A1 / a1
// is always the bottom-left intersection; these boards never rotate with the
// seat. `pad` is the wood between the outer grid line and the board edge.

export type IntersectionGeometry = {
  readonly size: number;
  readonly cell: number;
  readonly pad: number;
  /** Width and height of the square viewBox. */
  readonly edge: number;
  /** viewBox x of a column. */
  x(col: number): number;
  /** viewBox y of a row counted from the bottom. */
  y(row: number): number;
};

export function createIntersectionGeometry(options: {
  size: number;
  cell: number;
  pad: number;
}): IntersectionGeometry {
  const { size, cell, pad } = options;
  if (!Number.isInteger(size) || size < 2) throw new Error(`Invalid lattice size ${size}`);
  const edge = pad * 2 + cell * (size - 1);
  return {
    size,
    cell,
    pad,
    edge,
    x: (col) => pad + cell * col,
    y: (row) => pad + cell * (size - 1 - row),
  };
}

/** One grid line pair, index `i` from the top for the horizontal and from the
 * left for the vertical: callers that interleave other furniture per line
 * (coordinate labels) keep their order. */
export function intersectionGridLineSvg(
  geo: IntersectionGeometry,
  i: number,
  className: string,
): string {
  const p = geo.pad + i * geo.cell;
  const far = geo.edge - geo.pad;
  return `<path class="${className}" d="M${geo.pad} ${p}H${far}M${p} ${geo.pad}V${far}"/>`;
}

/**
 * Star points (hoshi) by the usual convention: the corner points sit on the
 * third line on boards under 13 and the fourth line from 13 up; odd boards add
 * the centre; boards of 15 and more add the four side midpoints. So 9 and 13
 * have five, 15 (Gomoku) and 19 have nine. Ascending by column, then row.
 */
export function intersectionStarPoints(size: number): { col: number; row: number }[] {
  if (size < 7) return [];
  const near = size < 13 ? 2 : 3;
  const far = size - 1 - near;
  const odd = size % 2 === 1;
  const mid = (size - 1) / 2;
  const lines = size >= 15 && odd ? [near, mid, far] : [near, far];
  const points: { col: number; row: number }[] = [];
  for (const col of lines) for (const row of lines) points.push({ col, row });
  if (odd && !lines.includes(mid)) points.push({ col: mid, row: mid });
  return points.sort((a, b) => a.col - b.col || a.row - b.row);
}

/**
 * The intersection under a viewBox coordinate: the nearest point, or null when
 * the coordinate is more than half a cell beyond the outer grid lines (the
 * wood margin outside every point's catchment).
 */
export function intersectionPointAt(
  geo: IntersectionGeometry,
  x: number,
  y: number,
): { col: number; row: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  // `+ 0` turns the -0 that rounding a small negative gives into 0.
  const col = Math.round((x - geo.pad) / geo.cell) + 0;
  const fromTop = Math.round((y - geo.pad) / geo.cell) + 0;
  if (col < 0 || col >= geo.size || fromTop < 0 || fromTop >= geo.size) return null;
  return { col, row: geo.size - 1 - fromTop };
}

/** Client (pointer event) coordinates to viewBox coordinates for a square
 * board drawn into `rect` (the SVG's getBoundingClientRect). */
export function clientToViewBox(
  geo: IntersectionGeometry,
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
  return {
    x: ((clientX - rect.left) / rect.width) * geo.edge,
    y: ((clientY - rect.top) / rect.height) * geo.edge,
  };
}
