import assert from 'node:assert/strict';
import test from 'node:test';
import { chineseCheckersBoardHoles } from '@mistboard/game';
import { CHINESE_CHECKERS_ROW_FRACTION } from './chinese-checkers-rows.js';
import {
  CHINESE_CHECKERS_STAR_SPEC,
  chineseCheckersStarHoleCenter,
  chineseCheckersStarOutline,
  chineseCheckersStarViewBox,
  renderChineseCheckersStarDiagramSvg,
} from './chinese-checkers-star.js';

const HOLES = chineseCheckersBoardHoles(CHINESE_CHECKERS_STAR_SPEC);

/** Inside a polygon by ray casting (the outline is not convex). */
function inside(point: { x: number; y: number }, polygon: readonly { x: number; y: number }[]) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.y > point.y !== b.y > point.y) {
      const x = ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
      if (point.x < x) hit = !hit;
    }
  }
  return hit;
}

for (const rows of [CHINESE_CHECKERS_ROW_FRACTION, Math.sqrt(3) / 2]) {
  test(`star diagram: a 12-corner star around every hole, inside its viewBox (rows ${rows.toFixed(3)})`, () => {
    const outline = chineseCheckersStarOutline(rows);
    assert.equal(outline.length, 12);
    const box = chineseCheckersStarViewBox(rows);
    for (const corner of outline) {
      assert.ok(corner.x > box.minX && corner.x < box.minX + box.width);
      assert.ok(corner.y > box.minY && corner.y < box.minY + box.height);
    }
    for (const hole of HOLES) {
      assert.ok(inside(chineseCheckersStarHoleCenter(hole.id, rows), outline), hole.name);
    }
    // Planted: a point two spacings past the south tip hole is outside, so
    // the check above can fail.
    const tip = HOLES.reduce((best, hole) => (hole.r < best.r ? hole : best));
    const centre = chineseCheckersStarHoleCenter(tip.id, rows);
    assert.equal(inside({ x: centre.x, y: centre.y + 80 }, outline), false);
    // Symmetric about the middle hole.
    const xs = outline.map((corner) => corner.x);
    assert.ok(Math.abs(Math.max(...xs) + Math.min(...xs)) < 0.02);
  });
}

test('star diagram: fills the points it is given with 10 marbles each', () => {
  const svg = renderChineseCheckersStarDiagramSvg({
    title: 'Star & points',
    points: { south: '#c2362b', north: '#2b5fa8' },
  });
  assert.equal(svg.match(/<circle class="cc-star-hole"/g)?.length, 121);
  assert.equal(svg.match(/data-point="south"/g)?.length, 10);
  assert.equal(svg.match(/data-point="north"/g)?.length, 10);
  assert.doesNotMatch(svg, /data-point="(northeast|southeast|northwest|southwest)"/);
  // Only filled points are tinted, each in the colour of the side bound for it.
  assert.equal(svg.match(/class="cc-star-point /g)?.length, 2);
  assert.match(svg, /cc-star-point--south"[^>]*fill:color-mix\(in srgb, #2b5fa8/);
  assert.ok(svg.includes('<title>Star &amp; points</title>'));
  assert.ok(svg.includes('stroke-linejoin="miter"'));
});
