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
// equilateral sqrt(3) / 2 by default. These pin that the default is what
// every board draws, that another fraction moves the hole centres, and that
// hit testing and the marble size follow it.
const FLAT = 0.645;
const ids = Array.from({ length: CHINESE_CHECKERS_HOLE_COUNT }, (_, id) => id);

test('the default row fraction is the equilateral one and draws the standard board', () => {
  assert.equal(CHINESE_CHECKERS_ROW_FRACTION, Math.sqrt(3) / 2);
  assert.equal(chineseCheckersRowFraction(), CHINESE_CHECKERS_ROW_FRACTION);
  assert.equal(chineseCheckersNeighbourScale(CHINESE_CHECKERS_ROW_FRACTION), 1);
  assert.deepEqual(chineseCheckersViewBox(), CHINESE_CHECKERS_VIEWBOX);
  assert.deepEqual(chineseCheckersRadii(), CHINESE_CHECKERS_RADII);
  const board = createChineseCheckersGame().board;
  assert.equal(
    renderChineseCheckersBoardSvg({ board, piecesPerSide: 10 }),
    renderChineseCheckersBoardSvg({
      board,
      piecesPerSide: 10,
      rowFraction: CHINESE_CHECKERS_ROW_FRACTION,
    }),
  );
});

test('a flatter row fraction moves every off-row centre and keeps x', () => {
  for (const id of ids) {
    const standard = chineseCheckersHoleCenter(id);
    const flat = chineseCheckersHoleCenter(id, false, FLAT);
    const { r } = CHINESE_CHECKERS_HOLES[id]!;
    assert.equal(flat.x, standard.x, `hole ${id} x`);
    assert.ok(Math.abs(flat.y - -r * CHINESE_CHECKERS_SPACING * FLAT) <= 0.005, `hole ${id} y`);
    if (r !== 0) assert.notEqual(flat.y, standard.y, `hole ${id} moved`);
  }
  const standard = CHINESE_CHECKERS_VIEWBOX;
  const flat = chineseCheckersViewBox(FLAT);
  assert.ok(flat.height < standard.height, 'a flatter board is shorter');
  // The holes span 2 * fraction as tall as wide: 1.73 today, about Jungle's
  // 1.29 at 0.645. (The viewBox adds the margins: 1.63 and 1.20.)
  const extent = (rowFraction: number, axis: 'x' | 'y') => {
    const values = ids.map((id) => chineseCheckersHoleCenter(id, false, rowFraction)[axis]);
    return Math.max(...values) - Math.min(...values);
  };
  assert.ok(Math.abs(extent(FLAT, 'y') / extent(FLAT, 'x') - 1.29) < 0.001);
  assert.ok(
    Math.abs(
      extent(CHINESE_CHECKERS_ROW_FRACTION, 'y') / extent(CHINESE_CHECKERS_ROW_FRACTION, 'x') -
        1.732,
    ) < 0.001,
  );
  // The outline still holds every hole with a marble's room to spare.
  const outline = chineseCheckersOutlinePoints(FLAT);
  const maxY = Math.max(...outline.map((p) => Math.abs(p.y))) * CHINESE_CHECKERS_SPACING;
  const radii = chineseCheckersRadii(FLAT);
  for (const id of ids) {
    const { y } = chineseCheckersHoleCenter(id, false, FLAT);
    assert.ok(Math.abs(y) + radii.piece < maxY, `hole ${id} inside the outline`);
  }
});

test('marbles shrink so diagonal neighbours never touch on a flatter board', () => {
  const diagonal = Math.hypot(0.5, FLAT) * CHINESE_CHECKERS_SPACING;
  const radii = chineseCheckersRadii(FLAT);
  assert.ok(2 * radii.piece < diagonal, 'marbles of diagonal neighbours do not touch');
  assert.ok(Math.abs(2 * radii.hit - diagonal) < 1e-9, 'tap targets touch, never overlap');
  assert.equal(chineseCheckersRadii(0.95).piece, CHINESE_CHECKERS_RADII.piece);
});

test('hit testing finds the right hole at 0.645, at the centre and near the edge', () => {
  const { hit } = chineseCheckersRadii(FLAT);
  for (const flip of [false, true]) {
    for (const id of ids) {
      const c = chineseCheckersHoleCenter(id, flip, FLAT);
      assert.equal(chineseCheckersHoleAt(c, flip, undefined, FLAT), id, `centre ${id}`);
      // Just inside the target toward each diagonal neighbour.
      for (const [dx, dy] of [
        [0.5, FLAT],
        [-0.5, FLAT],
        [0.5, -FLAT],
        [-0.5, -FLAT],
      ] as const) {
        const len = Math.hypot(dx, dy);
        const p = { x: c.x + (dx / len) * hit * 0.95, y: c.y + (dy / len) * hit * 0.95 };
        assert.equal(chineseCheckersHoleAt(p, flip, undefined, FLAT), id, `near ${id}`);
      }
    }
  }
  // The standard board's lookup at that point would pick another row.
  const g = chineseCheckersHoleCenter(
    CHINESE_CHECKERS_HOLES.findIndex((h) => h.r === 3),
    false,
    FLAT,
  );
  assert.notEqual(chineseCheckersHoleAt(g), chineseCheckersHoleAt(g, false, undefined, FLAT));
});

test('the dev override redraws and re-hit-tests every later board, then restores', () => {
  try {
    setChineseCheckersRowFraction(FLAT);
    assert.equal(chineseCheckersRowFraction(), FLAT);
    assert.deepEqual(chineseCheckersViewBox(), chineseCheckersViewBox(FLAT));
    const rect = { left: 0, top: 0, width: 400, height: 400 };
    const view = chineseCheckersViewBox(FLAT);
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
