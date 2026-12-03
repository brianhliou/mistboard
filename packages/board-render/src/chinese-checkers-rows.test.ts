import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  createChineseCheckersGame,
} from '@mistboard/game';
import {
  CHINESE_CHECKERS_RADII,
  CHINESE_CHECKERS_SPACING,
  CHINESE_CHECKERS_VIEWBOX,
  chineseCheckersClientToBoard,
  chineseCheckersHoleAt,
  chineseCheckersHoleCenter,
  chineseCheckersHoleFromClient,
  chineseCheckersRadii,
  chineseCheckersViewBox,
  renderChineseCheckersBoardSvg,
} from './chinese-checkers-board.js';
import { chineseCheckersOutlinePoints } from './chinese-checkers-board-looks.js';
import {
  CHINESE_CHECKERS_ROW_FRACTION,
  chineseCheckersNeighbourScale,
  chineseCheckersRowFraction,
  parseChineseCheckersRowFraction,
  setChineseCheckersRowFraction,
} from './chinese-checkers-rows.js';

// The row height is one setting (#1232): CHINESE_CHECKERS_ROW_FRACTION, the
// flatter "Jungle" 0.645 by default (decided 2026-12-03). These pin that the
// default is what every board draws, that another fraction (the equilateral
// sqrt(3) / 2 here) moves the hole centres and still draws the old board, and
// that hit testing and the marble size follow it.
const DEFAULT = 0.645;
const EQUILATERAL = Math.sqrt(3) / 2;
const ids = Array.from({ length: CHINESE_CHECKERS_HOLE_COUNT }, (_, id) => id);

test('the default row fraction is the flatter Jungle shape and draws the standard board', () => {
  assert.equal(CHINESE_CHECKERS_ROW_FRACTION, DEFAULT);
  assert.equal(chineseCheckersRowFraction(), CHINESE_CHECKERS_ROW_FRACTION);
  assert.equal(chineseCheckersNeighbourScale(DEFAULT), Math.hypot(0.5, DEFAULT));
  assert.ok(Math.abs(chineseCheckersNeighbourScale(DEFAULT) - 0.816) < 0.001);
  // The classic plate's tips, not the outline, set the height at the default.
  assert.deepEqual(CHINESE_CHECKERS_VIEWBOX, {
    minX: -156,
    minY: -190.8,
    width: 312,
    height: 381.6,
  });
  assert.deepEqual(chineseCheckersViewBox(), CHINESE_CHECKERS_VIEWBOX);
  assert.deepEqual(chineseCheckersRadii(), CHINESE_CHECKERS_RADII);
  const board = createChineseCheckersGame().board;
  assert.equal(
    renderChineseCheckersBoardSvg({ board, piecesPerSide: 10 }),
    renderChineseCheckersBoardSvg({ board, piecesPerSide: 10, rowFraction: DEFAULT }),
  );
});

test('the equilateral row fraction still draws the old 312 x 508.49 board', () => {
  assert.equal(chineseCheckersNeighbourScale(EQUILATERAL), 1);
  const old = chineseCheckersViewBox(EQUILATERAL);
  assert.deepEqual(old, { minX: -156, minY: -254.245, width: 312, height: 508.49 });
  assert.equal(chineseCheckersRadii(EQUILATERAL).piece, 0.4 * CHINESE_CHECKERS_SPACING);
  const board = createChineseCheckersGame().board;
  const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: 10, rowFraction: EQUILATERAL });
  assert.ok(svg.includes('viewBox="-156 -254.245 312 508.49"'));
  try {
    setChineseCheckersRowFraction(EQUILATERAL);
    assert.equal(renderChineseCheckersBoardSvg({ board, piecesPerSide: 10 }), svg);
  } finally {
    setChineseCheckersRowFraction(null);
  }
});

test('another row fraction moves every off-row centre and keeps x', () => {
  for (const id of ids) {
    const standard = chineseCheckersHoleCenter(id);
    const tall = chineseCheckersHoleCenter(id, false, EQUILATERAL);
    const { r } = CHINESE_CHECKERS_HOLES[id]!;
    assert.equal(tall.x, standard.x, `hole ${id} x`);
    assert.ok(
      Math.abs(standard.y - -r * CHINESE_CHECKERS_SPACING * DEFAULT) <= 0.005,
      `hole ${id} y`,
    );
    assert.ok(
      Math.abs(tall.y - -r * CHINESE_CHECKERS_SPACING * EQUILATERAL) <= 0.005,
      `hole ${id} equilateral y`,
    );
    if (r !== 0) assert.notEqual(tall.y, standard.y, `hole ${id} moved`);
  }
  assert.ok(
    CHINESE_CHECKERS_VIEWBOX.height < chineseCheckersViewBox(EQUILATERAL).height,
    'the default board is shorter than the equilateral one',
  );
  // The holes span 2 * fraction as tall as wide: about Jungle's 1.29 at the
  // default, 1.73 equilateral. (The viewBox adds the margins: 1.20 and 1.63.)
  const extent = (rowFraction: number, axis: 'x' | 'y') => {
    const values = ids.map((id) => chineseCheckersHoleCenter(id, false, rowFraction)[axis]);
    return Math.max(...values) - Math.min(...values);
  };
  assert.ok(Math.abs(extent(DEFAULT, 'y') / extent(DEFAULT, 'x') - 1.29) < 0.001);
  assert.ok(Math.abs(extent(EQUILATERAL, 'y') / extent(EQUILATERAL, 'x') - 1.732) < 0.001);
  // The default outline still holds every hole with a marble's room to spare.
  const outline = chineseCheckersOutlinePoints(DEFAULT);
  const maxY = Math.max(...outline.map((p) => Math.abs(p.y))) * CHINESE_CHECKERS_SPACING;
  for (const id of ids) {
    const { y } = chineseCheckersHoleCenter(id);
    assert.ok(Math.abs(y) + CHINESE_CHECKERS_RADII.piece < maxY, `hole ${id} inside the outline`);
  }
});

test('marbles shrink so diagonal neighbours never touch at the default', () => {
  const diagonal = Math.hypot(0.5, DEFAULT) * CHINESE_CHECKERS_SPACING;
  const radii = CHINESE_CHECKERS_RADII;
  // About 82% of the equilateral marble.
  assert.ok(Math.abs(radii.piece / chineseCheckersRadii(EQUILATERAL).piece - 0.816) < 0.001);
  assert.ok(2 * radii.piece < diagonal, 'marbles of diagonal neighbours do not touch');
  assert.ok(2 * radii.selection < diagonal, 'selection discs of diagonal neighbours do not touch');
  assert.ok(Math.abs(2 * radii.hit - diagonal) < 1e-9, 'tap targets touch, never overlap');
  // Row neighbours are still one spacing apart, farther than the diagonals.
  assert.ok(2 * radii.piece < CHINESE_CHECKERS_SPACING);
  // Above the equilateral fraction nothing grows.
  assert.equal(chineseCheckersRadii(0.95).piece, chineseCheckersRadii(EQUILATERAL).piece);
});

test('hit testing finds the right hole at the default, at the centre and near the edge', () => {
  const { hit } = CHINESE_CHECKERS_RADII;
  for (const flip of [false, true]) {
    for (const id of ids) {
      const c = chineseCheckersHoleCenter(id, flip);
      assert.equal(chineseCheckersHoleAt(c, flip), id, `centre ${id}`);
      // Just inside the target toward each diagonal and row neighbour.
      for (const [dx, dy] of [
        [0.5, DEFAULT],
        [-0.5, DEFAULT],
        [0.5, -DEFAULT],
        [-0.5, -DEFAULT],
        [1, 0],
        [-1, 0],
      ] as const) {
        const len = Math.hypot(dx, dy);
        const p = { x: c.x + (dx / len) * hit * 0.95, y: c.y + (dy / len) * hit * 0.95 };
        assert.equal(chineseCheckersHoleAt(p, flip), id, `near ${id}`);
      }
    }
  }
  // The equilateral board's lookup at that point would pick another row.
  const g = chineseCheckersHoleCenter(CHINESE_CHECKERS_HOLES.findIndex((h) => h.r === 3));
  assert.notEqual(
    chineseCheckersHoleAt(g),
    chineseCheckersHoleAt(g, false, undefined, EQUILATERAL),
  );
});

test('the dev override redraws and re-hit-tests every later board, then restores', () => {
  try {
    setChineseCheckersRowFraction(EQUILATERAL);
    assert.equal(chineseCheckersRowFraction(), EQUILATERAL);
    assert.deepEqual(chineseCheckersViewBox(), chineseCheckersViewBox(EQUILATERAL));
    const rect = { left: 0, top: 0, width: 400, height: 400 };
    const view = chineseCheckersViewBox(EQUILATERAL);
    const scale = Math.min(rect.width / view.width, rect.height / view.height);
    for (const id of ids) {
      const c = chineseCheckersHoleCenter(id);
      const client = {
        clientX: (rect.width - view.width * scale) / 2 + (c.x - view.minX) * scale,
        clientY: (rect.height - view.height * scale) / 2 + (c.y - view.minY) * scale,
      };
      const point = chineseCheckersClientToBoard(client, rect)!;
      assert.ok(Math.abs(point.x - c.x) < 1e-9 && Math.abs(point.y - c.y) < 1e-9);
      assert.equal(chineseCheckersHoleFromClient(client, rect), id);
    }
    const svg = renderChineseCheckersBoardSvg({
      board: createChineseCheckersGame().board,
      piecesPerSide: 10,
    });
    assert.ok(svg.includes(`viewBox="${view.minX} ${view.minY} ${view.width} ${view.height}"`));
  } finally {
    setChineseCheckersRowFraction(null);
  }
  assert.equal(chineseCheckersRowFraction(), CHINESE_CHECKERS_ROW_FRACTION);
  // Out of range falls back to the default.
  setChineseCheckersRowFraction(0.2);
  assert.equal(chineseCheckersRowFraction(), CHINESE_CHECKERS_ROW_FRACTION);
});

test('the query value parses only a plain fraction in range', () => {
  assert.equal(parseChineseCheckersRowFraction('0.645'), 0.645);
  assert.equal(parseChineseCheckersRowFraction(' .75 '), 0.75);
  assert.equal(parseChineseCheckersRowFraction('1'), 1);
  for (const bad of [null, '', 'abc', '0.3', '1.5', '-0.7', '0.7e0', 'Infinity', '0x1']) {
    assert.equal(parseChineseCheckersRowFraction(bad), null, String(bad));
  }
});
