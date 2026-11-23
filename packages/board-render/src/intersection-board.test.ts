import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createIntersectionGeometry,
  intersectionGridLineSvg,
  intersectionPointAt,
  intersectionStarPoints,
} from './intersection-board.js';

const GO_COLUMNS = 'ABCDEFGHJKLMNOPQRST';

type StarFn = (size: number) => { col: number; row: number }[];

// Star points by name, from the standard board diagrams; 15 is the Gomoku
// board, whose points (d4, d8, d12, h4, ...) the shared helper must keep.
const EXPECTED_STARS: Record<number, string[]> = {
  9: ['C3', 'C7', 'E5', 'G3', 'G7'],
  13: ['D4', 'D10', 'G7', 'K4', 'K10'],
  15: ['D4', 'D8', 'D12', 'H4', 'H8', 'H12', 'M4', 'M8', 'M12'],
  19: ['D4', 'D10', 'D16', 'K4', 'K10', 'K16', 'Q4', 'Q10', 'Q16'],
};

/** Sizes whose star points differ from the table (named with Go letters). */
function starMismatches(fn: StarFn): number[] {
  const bad: number[] = [];
  for (const [sizeText, expected] of Object.entries(EXPECTED_STARS)) {
    const size = Number(sizeText);
    const names = fn(size).map(({ col, row }) => `${GO_COLUMNS[col]}${row + 1}`);
    if (JSON.stringify(names) !== JSON.stringify(expected)) bad.push(size);
  }
  return bad;
}

test('star points match the standard diagrams for 9, 13, 15 and 19', () => {
  assert.deepEqual(starMismatches(intersectionStarPoints), []);
});

test('star point check catches a third-line-everywhere rule and a missing centre', () => {
  // Planted: corners always on the third line (wrong from 13 up).
  const thirdLine: StarFn = (size) => {
    const far = size - 3;
    const mid = (size - 1) / 2;
    return [
      { col: 2, row: 2 },
      { col: 2, row: far },
      { col: mid, row: mid },
      { col: far, row: 2 },
      { col: far, row: far },
    ];
  };
  assert.deepEqual(starMismatches(thirdLine), [13, 15, 19]);
  // Planted: the 9x9 tengen dropped.
  const noCentre: StarFn = (size) =>
    intersectionStarPoints(size).filter(({ col, row }) => size !== 9 || col !== 4 || row !== 4);
  assert.deepEqual(starMismatches(noCentre), [9]);
});

test('Gomoku star points keep their column-major order', () => {
  // gomoku-board.ts drew x in [3, 7, 11] outer, y inner; its SVG is unchanged.
  const order = intersectionStarPoints(15).map(({ col, row }) => `${col},${row}`);
  assert.deepEqual(order, ['3,3', '3,7', '3,11', '7,3', '7,7', '7,11', '11,3', '11,7', '11,11']);
});

test('geometry puts row 0 at the bottom and the pad outside the lattice', () => {
  const geo = createIntersectionGeometry({ size: 9, cell: 32, pad: 32 });
  assert.equal(geo.edge, 32 * 2 + 32 * 8);
  assert.equal(geo.x(0), 32);
  assert.equal(geo.y(0), geo.edge - 32);
  assert.equal(geo.y(8), 32);
  assert.equal(
    intersectionGridLineSvg(geo, 0, 'g'),
    `<path class="g" d="M32 32H${geo.edge - 32}M32 32V${geo.edge - 32}"/>`,
  );
  assert.throws(() => createIntersectionGeometry({ size: 1, cell: 32, pad: 32 }));
});

test('point lookup takes the nearest intersection and rejects the outer wood', () => {
  const geo = createIntersectionGeometry({ size: 13, cell: 32, pad: 32 });
  for (let row = 0; row < 13; row += 1) {
    for (let col = 0; col < 13; col += 1) {
      for (const [dx, dy] of [
        [0, 0],
        [15.9, 0],
        [-15.9, 15.9],
        [0, -15.9],
      ] as const) {
        assert.deepEqual(intersectionPointAt(geo, geo.x(col) + dx, geo.y(row) + dy), { col, row });
      }
    }
  }
  assert.equal(intersectionPointAt(geo, 4, 4), null);
  assert.equal(intersectionPointAt(geo, geo.edge - 4, geo.edge / 2), null);
  assert.equal(intersectionPointAt(geo, Number.NaN, 40), null);
});
