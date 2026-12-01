import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  chineseCheckersMovePath,
  chineseCheckersNeighbors,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
  parseChineseCheckersHole,
} from '@mistboard/game';
import {
  CHINESE_CHECKERS_RADII,
  CHINESE_CHECKERS_SPACING,
  CHINESE_CHECKERS_VIEWBOX,
  type ChineseCheckersPoint,
  chineseCheckersClientToBoard,
  chineseCheckersFlipFor,
  chineseCheckersHoleAt,
  chineseCheckersHoleCenter,
  chineseCheckersHoleFromClient,
  renderChineseCheckersBoardSvg,
} from './chinese-checkers-board.js';
import { CHINESE_CHECKERS_BOARD_LOOKS } from './chinese-checkers-board-looks.js';

const ids = Array.from({ length: CHINESE_CHECKERS_HOLE_COUNT }, (_, id) => id);
const keyOf = (p: ChineseCheckersPoint) => `${p.x},${p.y}`;
const hole = (name: string) => {
  const id = parseChineseCheckersHole(name);
  assert.notEqual(id, null, name);
  return id!;
};

/** Holes whose flipped centre is not the unflipped centre of hole 120 - id,
 * the image of that hole under a 180-degree turn. */
function flipMismatches(centre: (id: number, flip: boolean) => ChineseCheckersPoint): number[] {
  return ids.filter((id) => keyOf(centre(id, true)) !== keyOf(centre(120 - id, false)));
}

test('121 distinct hole centres, neighbours exactly one spacing apart', () => {
  const centres = ids.map((id) => chineseCheckersHoleCenter(id));
  assert.equal(new Set(centres.map(keyOf)).size, 121);
  for (const id of ids) {
    for (const n of chineseCheckersNeighbors(id)) {
      const a = centres[id]!;
      const b = centres[n]!;
      assert.ok(Math.abs(Math.hypot(a.x - b.x, a.y - b.y) - CHINESE_CHECKERS_SPACING) < 0.02);
    }
  }
  // South tip at the bottom, north tip at the top, centre at the origin.
  assert.ok(chineseCheckersHoleCenter(hole('m1')).y > 0);
  assert.ok(chineseCheckersHoleCenter(hole('e17')).y < 0);
  assert.deepEqual(chineseCheckersHoleCenter(hole('i9')), { x: 0, y: 0 });
});

test('the flip is a half turn: hole n lands where hole 120 - n stood', () => {
  assert.deepEqual(flipMismatches(chineseCheckersHoleCenter), []);
  const flipped = new Set(ids.map((id) => keyOf(chineseCheckersHoleCenter(id, true))));
  assert.deepEqual(flipped, new Set(ids.map((id) => keyOf(chineseCheckersHoleCenter(id)))));
  assert.ok(chineseCheckersHoleCenter(hole('m1'), true).y < 0);
  assert.equal(chineseCheckersFlipFor('blue'), true);
  assert.equal(chineseCheckersFlipFor('red'), false);
  assert.equal(chineseCheckersFlipFor(null), false);
  // Planted: a mirror (y only) also maps the star onto itself, so a
  // set-equality check alone would pass it; the id check must not.
  const mirror = (id: number, flip: boolean) => {
    const p = chineseCheckersHoleCenter(id);
    return flip ? { x: p.x, y: -p.y || 0 } : p;
  };
  assert.ok(flipMismatches(mirror).length > 0);
});

test('every hole name maps back through its centre, both orientations', () => {
  for (const h of CHINESE_CHECKERS_HOLES) {
    assert.equal(parseChineseCheckersHole(h.name), h.id);
    for (const flip of [false, true]) {
      assert.equal(chineseCheckersHoleAt(chineseCheckersHoleCenter(h.id, flip), flip), h.id);
    }
  }
  // Planted: looking a flipped point up unflipped finds the wrong hole.
  const m1 = hole('m1');
  assert.notEqual(chineseCheckersHoleAt(chineseCheckersHoleCenter(m1, true), false), m1);
});

test('every piece fits inside the viewBox, and a phone tap target is over 20px', () => {
  const { minX, minY, width, height } = CHINESE_CHECKERS_VIEWBOX;
  const reach = CHINESE_CHECKERS_RADII.piece + CHINESE_CHECKERS_RADII.band + 2;
  for (const id of ids) {
    const { x, y } = chineseCheckersHoleCenter(id);
    assert.ok(x - reach >= minX && x + reach <= minX + width, `x of ${id}`);
    assert.ok(y - reach >= minY && y + reach <= minY + height, `y of ${id}`);
  }
  const tapPx = (390 / width) * 2 * CHINESE_CHECKERS_RADII.hit;
  assert.ok(tapPx >= 20, `tap target ${tapPx}px`);
});

test('hit testing: nearest hole within the radius, else none', () => {
  const i9 = hole('i9');
  const c = chineseCheckersHoleCenter(i9);
  const near = 0.45 * CHINESE_CHECKERS_SPACING;
  assert.equal(chineseCheckersHoleAt({ x: c.x + near, y: c.y }), i9);
  // Just past half a spacing toward the east neighbour picks the neighbour.
  const east = chineseCheckersNeighbors(i9)[0]!;
  assert.equal(chineseCheckersHoleAt({ x: c.x + 0.55 * CHINESE_CHECKERS_SPACING, y: c.y }), east);
  // Off the star (the plate's top-left corner) and the gap between three
  // holes are nothing.
  const { minX, minY } = CHINESE_CHECKERS_VIEWBOX;
  assert.equal(chineseCheckersHoleAt({ x: minX + 1, y: minY + 1 }), null);
  const ne = chineseCheckersHoleCenter(chineseCheckersNeighbors(i9)[2]!);
  const centroid = {
    x: (c.x + chineseCheckersHoleCenter(east).x + ne.x) / 3,
    y: (c.y + chineseCheckersHoleCenter(east).y + ne.y) / 3,
  };
  assert.equal(chineseCheckersHoleAt(centroid), null);
  assert.equal(chineseCheckersHoleAt({ x: Number.NaN, y: 0 }), null);
  // Planted: an unbounded nearest-hole search would answer the corner.
  assert.notEqual(chineseCheckersHoleAt({ x: minX + 1, y: minY + 1 }, false, Infinity), null);
});

test('client coordinates map through a letterboxed svg', () => {
  const { width, height } = CHINESE_CHECKERS_VIEWBOX;
  // A rect twice as wide as the board's aspect: the board sits in the middle.
  const rect = { left: 10, top: 20, width: 2 * width, height };
  const centre = { clientX: 10 + width, clientY: 20 + height / 2 };
  assert.equal(chineseCheckersHoleFromClient(centre, rect), hole('i9'));
  const m1 = chineseCheckersHoleCenter(hole('m1'));
  const scale = 1;
  const offsetX = width / 2;
  const client = {
    clientX: 10 + offsetX + (m1.x - CHINESE_CHECKERS_VIEWBOX.minX) * scale,
    clientY: 20 + (m1.y - CHINESE_CHECKERS_VIEWBOX.minY) * scale,
  };
  assert.equal(chineseCheckersHoleFromClient(client, rect), hole('m1'));
  assert.equal(chineseCheckersHoleFromClient(client, rect, true), hole('e17'));
  // The left letterbox band is off the board.
  assert.equal(
    chineseCheckersHoleFromClient({ clientX: 12, clientY: 20 + height / 2 }, rect),
    null,
  );
  assert.equal(chineseCheckersClientToBoard(centre, { ...rect, width: 0 }), null);
});

const countOf = (svg: string, pattern: RegExp) => (svg.match(pattern) ?? []).length;

test('renders 121 labelled holes, both sides, and the home tints', () => {
  for (const pieces of [10, 15] as const) {
    const state = createChineseCheckersGame({ piecesPerSide: pieces });
    const svg = renderChineseCheckersBoardSvg({ board: state.board, piecesPerSide: pieces });
    assert.equal(countOf(svg, /data-hole="/g), 121);
    assert.equal(countOf(svg, /cc-piece--red"/g), pieces);
    assert.equal(countOf(svg, /cc-piece--blue"/g), pieces);
    assert.equal(countOf(svg, /class="cc-home cc-home--/g), 2);
    assert.match(svg, /aria-label="m1, red piece"/);
    assert.match(svg, /aria-label="e17, blue piece"/);
    assert.match(svg, /aria-label="i9, empty"/);
    assert.equal(countOf(svg, /role="img"/g), 121);
    assert.doesNotMatch(svg, /<animate|animation|transition/);
  }
});

test('the flipped board puts the south tip at the top', () => {
  const state = createChineseCheckersGame();
  const m1 = hole('m1');
  const svg = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 15,
    flip: true,
  });
  const { x, y } = chineseCheckersHoleCenter(m1, true);
  assert.match(svg, new RegExp(`data-hole="${m1}" data-hole-name="m1" cx="${x}" cy="${y}"`));
  assert.ok(y < 0);
});

test('last move draws the hop path, a dot per intermediate hole, and both endpoint marks', () => {
  // Red on i9 hops the blue pieces on i10 and i12: i9 -> i11 -> i13.
  const board = createChineseCheckersGame().board.map(() => null) as ('red' | 'blue' | null)[];
  board[hole('i9')] = 'red';
  board[hole('i10')] = 'blue';
  board[hole('i12')] = 'blue';
  const state = { ...createChineseCheckersGame(), board };
  const hop = chineseCheckersMovePath(state, { from: hole('i9'), to: hole('i13') });
  assert.deepEqual(hop, [hole('i9'), hole('i11'), hole('i13')]);
  assert.ok(hop);
  const svg = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 15,
    lastMovePath: hop,
  });
  const polyline = svg.match(/class="cc-last-path" points="([^"]+)"/);
  assert.ok(polyline);
  assert.equal(polyline[1]!.split(' ').length, hop.length);
  assert.equal(countOf(svg, /class="cc-last-hop"/g), hop.length - 2);
  assert.equal(countOf(svg, /class="cc-last-from"/g), 1);
  assert.equal(countOf(svg, /class="cc-last-to"/g), 1);
  // The marks sit under the pieces.
  assert.ok(svg.indexOf('cc-last-to') < svg.indexOf('class="cc-pieces"'));
  const from = CHINESE_CHECKERS_HOLES[hop[0]!]!.name;
  assert.match(svg, new RegExp(`aria-label="${from}, [^"]*last move from here"`));
  // A step has no intermediate dots.
  const step = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 15,
    lastMovePath: [hop[0]!, chineseCheckersNeighbors(hop[0]!)[0]!],
  });
  assert.equal(countOf(step, /class="cc-last-hop"/g), 0);
  assert.equal(countOf(step, /class="cc-last-to"/g), 1);
});

test('selection shows only empty destinations, and interactive holes are buttons', () => {
  const state = createChineseCheckersGame();
  const moves = getChineseCheckersLegalMoves(state);
  const from = moves[0]!.from;
  const legal = moves.filter((m) => m.from === from).map((m) => m.to);
  const svg = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 15,
    selected: from,
    // An occupied hole slipped in must not get a dot.
    destinations: [...legal, from],
    interactive: true,
    actionable: ids.filter((id) => state.board[id] === 'red'),
  });
  assert.equal(countOf(svg, /class="cc-hint"/g), legal.length);
  assert.equal(countOf(svg, /class="cc-selected"/g), 1);
  assert.equal(countOf(svg, /role="button"/g), 121);
  assert.equal(countOf(svg, /tabindex="0"/g), 15 + legal.length);
  assert.match(svg, /, red piece, selected"/);
  assert.equal(countOf(svg, /legal destination"/g), legal.length);
  // No selection, no dots, whatever destinations say.
  const none = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 15,
    destinations: legal,
  });
  assert.equal(countOf(none, /class="cc-hint"/g), 0);
});

test('static colours: the same board with no CSS token or color-mix left in it', () => {
  const state = createChineseCheckersGame({ piecesPerSide: 15 });
  const [move] = getChineseCheckersLegalMoves(state);
  const options = {
    board: state.board,
    piecesPerSide: 15 as const,
    lastMovePath: chineseCheckersMovePath(state, move!),
  };
  const page = renderChineseCheckersBoardSvg(options);
  const card = renderChineseCheckersBoardSvg({ ...options, staticColors: true });
  // Planted: the page board rides the tokens, so the check below can fail.
  assert.match(page, /var\(--cc-red|color-mix\(/);
  assert.doesNotMatch(card, /var\(|color-mix\(/);
  // Same geometry and marks: only colour values differ.
  const shape = (svg: string) => svg.replace(/style="[^"]*"/g, '');
  assert.equal(shape(card), shape(page));
  // The precomputed mixes: the default look's red home is 24% red over white;
  // the classic plate's is 22% red over the board colour.
  assert.match(card, /cc-home--red" points="[^"]*" style="fill:#f0cfcc/);
  assert.match(card, /cc-piece--red"[^>]*style="fill:#c2362b;stroke:#6b1e18/);
  const classic = renderChineseCheckersBoardSvg({
    ...options,
    staticColors: true,
    look: 'classic',
  });
  assert.doesNotMatch(classic, /var\(|color-mix\(/);
  assert.match(classic, /cc-home--red" points="[^"]*" style="fill:#eab78d/);
  const shaded = renderChineseCheckersBoardSvg({
    ...options,
    staticColors: true,
    marbles: 'shaded',
  });
  assert.doesNotMatch(shaded, /var\(|color-mix\(/);
  assert.match(shaded, /cc-piece--red"[^>]*style="fill:url\(#cc-marble-red\)/);
});

type Extent = { minX: number; minY: number; maxX: number; maxY: number };

/** How far every stroked or filled polygon in an SVG string reaches, stroke
 * included: each vertex grows by half the stroke width, times the miter
 * length at a miter join (1 / sin of half the corner angle, beveled past the
 * default miter limit of 4) and times 1 at a round join. The join is the
 * polygon's own or the nearest enclosing group's. */
function polygonExtent(svg: string): Extent {
  const extent = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const joins: (string | null)[] = [];
  const attr = (tag: string, name: string) =>
    new RegExp(`(?:^|[\\s;"])${name}[=:]"?([^";\\s]+)`).exec(tag)?.[1] ?? null;
  for (const match of svg.matchAll(/<(\/?)(g|polygon)\b([^>]*?)(\/?)>/g)) {
    const [, closing, name, body] = match;
    if (name === 'g') {
      if (closing) joins.pop();
      else joins.push(attr(body!, 'stroke-linejoin') ?? joins.at(-1) ?? null);
      continue;
    }
    const join = attr(body!, 'stroke-linejoin') ?? joins.at(-1) ?? 'miter';
    const width = Number(attr(body!, 'stroke-width') ?? 0);
    const points = /\bpoints="([^"]+)"/
      .exec(body!)![1]!
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split(',').map(Number) as [number, number]);
    points.forEach(([x, y], i) => {
      const [px, py] = points[(i + points.length - 1) % points.length]!;
      const [nx, ny] = points[(i + 1) % points.length]!;
      const angle = Math.abs(Math.atan2(py - y, px - x) - Math.atan2(ny - y, nx - x));
      const corner = Math.min(angle, 2 * Math.PI - angle);
      const miter = 1 / Math.sin(corner / 2);
      const reach = (width / 2) * (join === 'round' ? 1 : miter > 4 ? 1 : miter);
      extent.minX = Math.min(extent.minX, x - reach);
      extent.maxX = Math.max(extent.maxX, x + reach);
      extent.minY = Math.min(extent.minY, y - reach);
      extent.maxY = Math.max(extent.maxY, y + reach);
    });
  }
  return extent;
}

/** Looks whose plate reaches past the viewBox, or within `air` of its edge. */
function clippedLooks(
  viewBox: { minX: number; minY: number; width: number; height: number },
  air: number,
): string[] {
  const board = createChineseCheckersGame().board;
  return CHINESE_CHECKERS_BOARD_LOOKS.flatMap((look) =>
    [false, true].flatMap((flip) => {
      const e = polygonExtent(
        renderChineseCheckersBoardSvg({ board, piecesPerSide: 15, look, flip }),
      );
      const inside =
        e.minX >= viewBox.minX + air &&
        e.minY >= viewBox.minY + air &&
        e.maxX <= viewBox.minX + viewBox.width - air &&
        e.maxY <= viewBox.minY + viewBox.height - air;
      return inside ? [] : [`${look}${flip ? ' flipped' : ''} ${JSON.stringify(e)}`];
    }),
  );
}

test('every look keeps its whole star, stroke included, inside the viewBox with air', () => {
  assert.deepEqual(clippedLooks(CHINESE_CHECKERS_VIEWBOX, 1.5), []);
  // Planted: the old viewBox, 0.75 of a spacing beyond the outer holes, cut
  // the points off (the playtest of 2026-12-01).
  const margin = 0.75 * CHINESE_CHECKERS_SPACING;
  const width = 12 * CHINESE_CHECKERS_SPACING + 2 * margin;
  const height = 16 * ((CHINESE_CHECKERS_SPACING * Math.sqrt(3)) / 2) + 2 * margin;
  const old = { minX: -width / 2, minY: -height / 2, width, height };
  assert.ok(clippedLooks(old, 0).length > 0);
  // Planted: a polygon past the edge is seen, a miter included.
  const spike = `<g stroke-linejoin="miter"><polygon points="0,0 10,0 5,${CHINESE_CHECKERS_VIEWBOX.minY + 1}" stroke-width="4"/></g>`;
  assert.ok(polygonExtent(spike).minY < CHINESE_CHECKERS_VIEWBOX.minY);
});
