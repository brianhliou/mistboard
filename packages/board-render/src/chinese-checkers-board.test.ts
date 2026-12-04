import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  chineseCheckersHomeHoles,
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
import { CHINESE_CHECKERS_ROW_FRACTION } from './chinese-checkers-rows.js';

// The canonical board (#1232, decided 2026-12-02): the side-7 diamond, 49
// holes, Red's tip g1 at the bottom, Blue's a13 at the top, d7 in the middle.
const N = CHINESE_CHECKERS_HOLE_COUNT;
const ids = Array.from({ length: N }, (_, id) => id);
const keyOf = (p: ChineseCheckersPoint) => `${p.x},${p.y}`;
const hole = (name: string) => {
  const id = parseChineseCheckersHole(name);
  assert.notEqual(id, null, name);
  return id!;
};

/** Holes whose flipped centre is not the unflipped centre of hole N - 1 - id,
 * the image of that hole under a 180-degree turn. */
function flipMismatches(centre: (id: number, flip: boolean) => ChineseCheckersPoint): number[] {
  return ids.filter((id) => keyOf(centre(id, true)) !== keyOf(centre(N - 1 - id, false)));
}

test('49 distinct hole centres, row neighbours one spacing apart, diagonals closer, the field centred', () => {
  assert.equal(N, 49);
  const centres = ids.map((id) => chineseCheckersHoleCenter(id));
  assert.equal(new Set(centres.map(keyOf)).size, N);
  // The default rows are 0.645 of a spacing (the flatter Jungle shape), so a
  // diagonal neighbour is hypot(0.5, 0.645) spacings away.
  const diagonal = Math.hypot(0.5, CHINESE_CHECKERS_ROW_FRACTION) * CHINESE_CHECKERS_SPACING;
  let rows = 0;
  let diagonals = 0;
  for (const id of ids) {
    for (const n of chineseCheckersNeighbors(id)) {
      const a = centres[id]!;
      const b = centres[n]!;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (a.y === b.y) {
        rows += 1;
        assert.ok(Math.abs(distance - CHINESE_CHECKERS_SPACING) < 0.02, `row ${id}-${n}`);
      } else {
        diagonals += 1;
        assert.ok(Math.abs(distance - diagonal) < 0.02, `diagonal ${id}-${n}`);
        assert.ok(
          Math.abs(Math.abs(a.y - b.y) - CHINESE_CHECKERS_SPACING * CHINESE_CHECKERS_ROW_FRACTION) <
            0.02,
        );
      }
    }
  }
  // An inner hole's six neighbours: two along its row, four on the diagonals.
  assert.ok(rows > 0 && diagonals > rows);
  // Marbles never overlap at the nearest neighbour distance.
  assert.ok(2 * CHINESE_CHECKERS_RADII.piece < diagonal);
  // South tip at the bottom, north tip at the top, centre at the origin.
  assert.ok(chineseCheckersHoleCenter(hole('g1')).y > 0);
  assert.ok(chineseCheckersHoleCenter(hole('a13')).y < 0);
  assert.deepEqual(chineseCheckersHoleCenter(hole('d7')), { x: 0, y: 0 });
  const xs = centres.map((p) => p.x);
  const ys = centres.map((p) => p.y);
  assert.ok(Math.abs(Math.min(...xs) + Math.max(...xs)) < 0.02);
  assert.ok(Math.abs(Math.min(...ys) + Math.max(...ys)) < 0.02);
});

test('the flip is a half turn: hole n lands where hole N - 1 - n stood', () => {
  assert.deepEqual(flipMismatches(chineseCheckersHoleCenter), []);
  const flipped = new Set(ids.map((id) => keyOf(chineseCheckersHoleCenter(id, true))));
  assert.deepEqual(flipped, new Set(ids.map((id) => keyOf(chineseCheckersHoleCenter(id)))));
  assert.ok(chineseCheckersHoleCenter(hole('g1'), true).y < 0);
  assert.equal(chineseCheckersFlipFor('blue'), true);
  assert.equal(chineseCheckersFlipFor('red'), false);
  assert.equal(chineseCheckersFlipFor(null), false);
  // Planted: a mirror (y only) also maps the diamond onto itself, so a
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
  const g1 = hole('g1');
  assert.notEqual(chineseCheckersHoleAt(chineseCheckersHoleCenter(g1, true), false), g1);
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
  const d7 = hole('d7');
  const c = chineseCheckersHoleCenter(d7);
  const { hit } = CHINESE_CHECKERS_RADII;
  // The tap target is half the diagonal neighbour distance.
  assert.ok(
    Math.abs(2 * hit - Math.hypot(0.5, CHINESE_CHECKERS_ROW_FRACTION) * CHINESE_CHECKERS_SPACING) <
      1e-9,
  );
  assert.equal(chineseCheckersHoleAt({ x: c.x + 0.95 * hit, y: c.y }), d7);
  // Toward the east neighbour, a row away: past d7's target and short of the
  // neighbour's is nothing (row neighbours are a full spacing apart, wider
  // than two targets); inside the neighbour's target picks the neighbour.
  const east = chineseCheckersNeighbors(d7)[0]!;
  assert.equal(chineseCheckersHoleCenter(east).y, c.y);
  assert.equal(chineseCheckersHoleAt({ x: c.x + CHINESE_CHECKERS_SPACING / 2, y: c.y }), null);
  assert.equal(
    chineseCheckersHoleAt({ x: c.x + CHINESE_CHECKERS_SPACING - 0.95 * hit, y: c.y }),
    east,
  );
  // Toward a diagonal neighbour the targets touch: just either side of the
  // midpoint picks the nearer hole.
  const diagonal = chineseCheckersNeighbors(d7).find(
    (id) => chineseCheckersHoleCenter(id).y !== c.y,
  )!;
  const n = chineseCheckersHoleCenter(diagonal);
  const along = (t: number) => ({ x: c.x + (n.x - c.x) * t, y: c.y + (n.y - c.y) * t });
  assert.equal(chineseCheckersHoleAt(along(0.49)), d7);
  assert.equal(chineseCheckersHoleAt(along(0.51)), diagonal);
  // Off the diamond (the plate's top-left corner) and the gap between three
  // holes are nothing.
  const { minX, minY } = CHINESE_CHECKERS_VIEWBOX;
  assert.equal(chineseCheckersHoleAt({ x: minX + 1, y: minY + 1 }), null);
  const ne = chineseCheckersHoleCenter(chineseCheckersNeighbors(d7)[2]!);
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
  assert.equal(chineseCheckersHoleFromClient(centre, rect), hole('d7'));
  const g1 = chineseCheckersHoleCenter(hole('g1'));
  const scale = 1;
  const offsetX = width / 2;
  const client = {
    clientX: 10 + offsetX + (g1.x - CHINESE_CHECKERS_VIEWBOX.minX) * scale,
    clientY: 20 + (g1.y - CHINESE_CHECKERS_VIEWBOX.minY) * scale,
  };
  assert.equal(chineseCheckersHoleFromClient(client, rect), hole('g1'));
  assert.equal(chineseCheckersHoleFromClient(client, rect, true), hole('a13'));
  // The left letterbox band is off the board.
  assert.equal(
    chineseCheckersHoleFromClient({ clientX: 12, clientY: 20 + height / 2 }, rect),
    null,
  );
  assert.equal(chineseCheckersClientToBoard(centre, { ...rect, width: 0 }), null);
});

const countOf = (svg: string, pattern: RegExp) => (svg.match(pattern) ?? []).length;

test('renders 49 labelled holes, both sides, and the home tints', () => {
  for (const pieces of [10, 15] as const) {
    const state = createChineseCheckersGame({ piecesPerSide: pieces });
    const svg = renderChineseCheckersBoardSvg({ board: state.board, piecesPerSide: pieces });
    assert.equal(countOf(svg, /data-hole="/g), N);
    assert.equal(countOf(svg, /cc-piece--red"/g), pieces);
    assert.equal(countOf(svg, /cc-piece--blue"/g), pieces);
    assert.equal(countOf(svg, /class="cc-home cc-home--/g), 2);
    assert.match(svg, /aria-label="g1, red piece"/);
    assert.match(svg, /aria-label="a13, blue piece"/);
    assert.match(svg, /aria-label="d7, empty"/);
    assert.equal(countOf(svg, /role="img"/g), N);
    // The diamond has no neutral corners.
    assert.equal(countOf(svg, /class="cc-neutral/g), 0);
    assert.doesNotMatch(svg, /<animate|animation|transition/);
  }
});

test('the flipped board puts the south tip at the top', () => {
  const state = createChineseCheckersGame();
  const g1 = hole('g1');
  const svg = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 10,
    flip: true,
  });
  const { x, y } = chineseCheckersHoleCenter(g1, true);
  assert.match(svg, new RegExp(`data-hole="${g1}" data-hole-name="g1" cx="${x}" cy="${y}"`));
  assert.ok(y < 0);
});

/** How far a colour stands from the board colour, as a straight sRGB distance
 * scaled by its opacity over the board. */
function strength(hex: string, opacity: number): number {
  const channels = (value: string) =>
    [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));
  const board = channels('#f5dca8');
  const mark = channels(hex);
  return opacity * Math.hypot(...mark.map((value, i) => value - board[i]!));
}

test('the last-move marks stand about 30% stronger against the board than the plain gold', () => {
  const state = createChineseCheckersGame();
  const svg = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 10,
    staticColors: true,
    lastMovePath: [hole('d5'), hole('d7'), hole('d9')],
  });
  const gold = '#d6af4e';
  const path =
    /class="cc-last-path"[^>]*style="stroke:(#[0-9a-f]{6})" stroke-opacity="([\d.]+)"/.exec(svg)!;
  const dot = /class="cc-last-hop"[^>]*style="fill:(#[0-9a-f]{6})"/.exec(svg)!;
  const band =
    /class="cc-last-to"[^>]*style="stroke:(#[0-9a-f]{6})" stroke-opacity="([\d.]+)"/.exec(svg)!;
  const gain = (hex: string, opacity: number, before: number) =>
    strength(hex, opacity) / strength(gold, before);
  const gains = [
    gain(path[1]!, Number(path[2]), 0.85),
    gain(dot[1]!, 1, 1),
    gain(band[1]!, Number(band[2]), 0.9),
  ];
  for (const value of gains) {
    assert.ok(value >= 1.25 && value <= 1.35, `gain ${value}`);
  }
  // The origin disc: the same colours, 1.3 times as opaque (0.3 and 0.6 before).
  assert.match(
    svg,
    /class="cc-last-from"[^>]*style="fill:rgba\(250, 204, 21, 0.39\);stroke:rgba\(180, 83, 9, 0.78\)"/,
  );
  // Planted: the plain gold at the old opacity is no stronger.
  assert.equal(gain(gold, 0.85, 0.85), 1);
});

test('last move draws the hop path, a dot per intermediate hole, and both endpoint marks', () => {
  // Red on d4 hops the blue pieces on d5 and d7: d4 -> d6 -> d8.
  const board = createChineseCheckersGame().board.map(() => null) as ('red' | 'blue' | null)[];
  board[hole('d4')] = 'red';
  board[hole('d5')] = 'blue';
  board[hole('d7')] = 'blue';
  const state = { ...createChineseCheckersGame(), board };
  const hop = chineseCheckersMovePath(state, { from: hole('d4'), to: hole('d8') });
  assert.deepEqual(hop, [hole('d4'), hole('d6'), hole('d8')]);
  assert.ok(hop);
  const svg = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 10,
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
    piecesPerSide: 10,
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
    piecesPerSide: 10,
    selected: from,
    // An occupied hole slipped in must not get a dot.
    destinations: [...legal, from],
    interactive: true,
    actionable: ids.filter((id) => state.board[id] === 'red'),
  });
  assert.equal(countOf(svg, /class="cc-hint"/g), legal.length);
  assert.equal(countOf(svg, /class="cc-selected"/g), 1);
  assert.equal(countOf(svg, /role="button"/g), N);
  assert.equal(countOf(svg, /tabindex="0"/g), 10 + legal.length);
  assert.match(svg, /, red piece, selected"/);
  assert.equal(countOf(svg, /legal destination"/g), legal.length);
  // No selection, no dots, whatever destinations say.
  const none = renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: 10,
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
  // The precomputed mixes. Red's home is tinted for the side travelling to it,
  // Blue: in the default look 24% blue over white (Blue's home 24% red), on
  // the classic plate 22% blue over the board colour.
  assert.match(card, /cc-home--red" points="[^"]*" style="fill:#ccd9ea/);
  assert.match(card, /cc-home--blue" points="[^"]*" style="fill:#f0cfcc/);
  assert.match(card, /cc-piece--red"[^>]*style="fill:#c2362b;stroke:#6b1e18/);
  const classic = renderChineseCheckersBoardSvg({
    ...options,
    staticColors: true,
    look: 'classic',
  });
  assert.doesNotMatch(classic, /var\(|color-mix\(/);
  assert.match(classic, /cc-home--red" points="[^"]*" style="fill:#c9c1a8/);
  assert.match(classic, /cc-home--blue" points="[^"]*" style="fill:#eab78d/);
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
 * included: half the stroke width all round each vertex, and at a miter join
 * the miter's tip, which stands out from the vertex along the corner's outer
 * bisector by half the width over sin of half the corner angle (a sharp
 * 60-degree star point: one full width), unless that ratio passes the miter
 * limit of 4, where the join is beveled. The join is the polygon's own or the
 * nearest enclosing group's. */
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
    const grow = (x: number, y: number) => {
      extent.minX = Math.min(extent.minX, x);
      extent.maxX = Math.max(extent.maxX, x);
      extent.minY = Math.min(extent.minY, y);
      extent.maxY = Math.max(extent.maxY, y);
    };
    points.forEach(([x, y], i) => {
      const half = width / 2;
      grow(x - half, y - half);
      grow(x + half, y + half);
      if (join === 'round' || width === 0) return;
      const [px, py] = points[(i + points.length - 1) % points.length]!;
      const [nx, ny] = points[(i + 1) % points.length]!;
      const a = Math.hypot(px - x, py - y);
      const b = Math.hypot(nx - x, ny - y);
      const ux = (px - x) / a + (nx - x) / b;
      const uy = (py - y) / a + (ny - y) / b;
      const bisector = Math.hypot(ux, uy);
      if (bisector < 1e-9) return;
      const cos = ((px - x) * (nx - x) + (py - y) * (ny - y)) / (a * b);
      const miter = 1 / Math.sin(Math.acos(Math.max(-1, Math.min(1, cos))) / 2);
      if (miter > 4) return;
      grow(x - (ux / bisector) * half * miter, y - (uy / bisector) * half * miter);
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
    [false, true].flatMap((flip) =>
      ([10, 15] as const).flatMap((piecesPerSide) => {
        const e = polygonExtent(
          renderChineseCheckersBoardSvg({ board, piecesPerSide, look, flip }),
        );
        const inside =
          e.minX >= viewBox.minX + air &&
          e.minY >= viewBox.minY + air &&
          e.maxX <= viewBox.minX + viewBox.width - air &&
          e.maxY <= viewBox.minY + viewBox.height - air;
        return inside
          ? []
          : [`${look}${flip ? ' flipped' : ''} ${piecesPerSide} ${JSON.stringify(e)}`];
      }),
    ),
  );
}

test('every look keeps the whole diamond, stroke included, inside the viewBox with air', () => {
  assert.deepEqual(clippedLooks(CHINESE_CHECKERS_VIEWBOX, 1.5), []);
  // Planted: a viewBox one spacing narrower clips the side corners.
  const { minX, minY, width, height } = CHINESE_CHECKERS_VIEWBOX;
  const narrow = {
    minX: minX + CHINESE_CHECKERS_SPACING / 2,
    minY,
    width: width - CHINESE_CHECKERS_SPACING,
    height,
  };
  assert.ok(clippedLooks(narrow, 0).length > 0);
  // Planted: a polygon past the edge is seen, a miter included.
  const spike = `<g stroke-linejoin="miter"><polygon points="0,0 10,0 5,${CHINESE_CHECKERS_VIEWBOX.minY + 1}" stroke-width="4"/></g>`;
  assert.ok(polygonExtent(spike).minY < CHINESE_CHECKERS_VIEWBOX.minY);
  // Planted: a sharp 60-degree point 1.5 inside the edge with a 2-wide
  // stroke. Half the width (1) keeps it in; its miter (2) does not.
  const top = CHINESE_CHECKERS_VIEWBOX.minY + 1.5;
  const h = 10 * Math.sqrt(3);
  const sharp = `<polygon points="-10,${top + h} 0,${top} 10,${top + h}" stroke-width="2"/>`;
  assert.ok(Math.abs(polygonExtent(sharp).minY - (top - 2)) < 1e-6);
  assert.ok(polygonExtent(sharp).minY < CHINESE_CHECKERS_VIEWBOX.minY);
  assert.ok(
    polygonExtent(sharp.replace('<polygon', '<polygon stroke-linejoin="round"')).minY >
      CHINESE_CHECKERS_VIEWBOX.minY,
  );
});

const pointsOf = (svg: string, pattern: RegExp): string[] =>
  pattern.exec(svg)![1]!.trim().split(/\s+/);

const pairsOf = (points: string[]) =>
  points.map((p) => p.split(',').map(Number) as [number, number]);

/** Strictly inside a polygon given in either winding (convex: every edge on
 * the same side). */
function insideConvex([x, y]: readonly [number, number], polygon: [number, number][]): boolean {
  const sides = polygon.map(([ax, ay], i) => {
    const [bx, by] = polygon[(i + 1) % polygon.length]!;
    return Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
  });
  return sides.every((side) => side === 1) || sides.every((side) => side === -1);
}

/** What is wrong with each home tint: it must be a triangle whose tip is the
 * outline corner toward that home and whose base is level, beyond the home's
 * innermost row and short of the next one, with every home hole inside and no
 * other hole. (How far beyond: the marble test below.) */
function homeTintMisses(svg: string, flip: boolean, pieces: 10 | 15): string[] {
  const row = CHINESE_CHECKERS_SPACING * CHINESE_CHECKERS_ROW_FRACTION;
  const outline = pointsOf(svg, /class="cc-outline-star" points="([^"]+)"/);
  const y = (point: string) => Number(point.split(',')[1]);
  const misses: string[] = [];
  for (const side of ['red', 'blue'] as const) {
    const raw = pointsOf(svg, new RegExp(`class="cc-home cc-home--${side}" points="([^"]+)"`));
    const tint = pairsOf(raw);
    if (tint.length !== 3) misses.push(`${side}: ${tint.length} corners`);
    // Red's home is the south tip, at the bottom unless the board is flipped.
    const bottom = (side === 'red') !== flip;
    const tip = outline.reduce((best, point) =>
      (bottom ? y(point) > y(best) : y(point) < y(best)) ? point : best,
    );
    if (!raw.includes(tip)) misses.push(`${side}: tip ${tip} not in ${raw.join(' ')}`);
    const home = new Set(chineseCheckersHomeHoles(side, pieces));
    for (const id of ids) {
      const c = chineseCheckersHoleCenter(id, flip);
      if (insideConvex([c.x, c.y], tint) !== home.has(id))
        misses.push(`${side}: ${home.has(id) ? 'home hole outside' : 'hole inside'} ${id}`);
    }
    const [a, b] = [...tint].sort((p, q) => Math.abs(p[1]) - Math.abs(q[1]));
    const innermost = Math.min(
      ...[...home].map((id) => Math.abs(chineseCheckersHoleCenter(id, flip).y)),
    );
    if (Math.abs(a![1] - b![1]) > 0.02) misses.push(`${side}: base not level`);
    const past = innermost - Math.abs(a![1]);
    if (!(past > 0 && past < row)) misses.push(`${side}: base at ${a![1]}`);
  }
  return misses;
}

test('each home tint covers every home hole and no other, for 10 and 15 pieces', () => {
  for (const pieces of [10, 15] as const) {
    const board = createChineseCheckersGame({ piecesPerSide: pieces }).board;
    for (const look of CHINESE_CHECKERS_BOARD_LOOKS.filter((l) => l !== 'classic')) {
      for (const flip of [false, true]) {
        const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: pieces, look, flip });
        const where = `${look}${flip ? ' flipped' : ''} ${pieces}`;
        assert.deepEqual(homeTintMisses(svg, flip, pieces), [], where);
        // Four sharp corners: nothing rounded or faceted.
        assert.equal(pointsOf(svg, /class="cc-outline-star" points="([^"]+)"/).length, 4, where);
        // Every home hole takes the tint as its base.
        for (const side of ['red', 'blue'] as const) {
          const fill = new RegExp(
            `class="cc-home cc-home--${side}" points="[^"]+" style="fill:([^;"]+)`,
          ).exec(svg)![1]!;
          for (const id of chineseCheckersHomeHoles(side, pieces)) {
            const { x, y } = chineseCheckersHoleCenter(id, flip);
            const well = new RegExp(
              `<circle cx="${x}" cy="${y}" r="[^"]+" style="fill:([^"]+)"`,
            ).exec(svg);
            assert.ok(well?.[1]?.includes(fill), `${where}: ${side} home hole ${id} base`);
          }
        }
      }
    }
  }
  // Planted: the 10-piece tint on a 15-piece board leaves the row of five
  // outside, five holes per home.
  const board = createChineseCheckersGame({ piecesPerSide: 15 }).board;
  const full = renderChineseCheckersBoardSvg({ board, piecesPerSide: 15 });
  const short = renderChineseCheckersBoardSvg({ board, piecesPerSide: 10 });
  const tintOf = (svg: string, side: string) =>
    new RegExp(`class="cc-home cc-home--${side}" points="([^"]+)"`).exec(svg)![1]!;
  const planted = full.replace(tintOf(full, 'red'), tintOf(short, 'red'));
  assert.equal(
    homeTintMisses(planted, false, 15).filter((miss) => miss.startsWith('red: home hole outside'))
      .length,
    5,
  );
  // Planted: a home with a strip added past the tip.
  const strip = full.replace(
    /(class="cc-home cc-home--red" points=")([^"]+)"/,
    (_, head, points: string) => `${head}${points} 1,2"`,
  );
  assert.ok(homeTintMisses(strip, false, 15).length > 0);
});

test('the classic plate tints every home hole too', () => {
  for (const pieces of [10, 15] as const) {
    const board = createChineseCheckersGame({ piecesPerSide: pieces }).board;
    const svg = renderChineseCheckersBoardSvg({
      board,
      piecesPerSide: pieces,
      look: 'classic',
      staticColors: true,
    });
    for (const side of ['red', 'blue'] as const) {
      const tint = pairsOf(
        pointsOf(svg, new RegExp(`class="cc-home cc-home--${side}" points="([^"]+)"`)),
      );
      // The triangle runs through the corner holes; its round-joined stroke
      // covers them, so every home hole is inside it or on its edge.
      const xs = tint.map((p) => p[0]);
      const ys = tint.map((p) => p[1]);
      for (const id of chineseCheckersHomeHoles(side, pieces)) {
        const c = chineseCheckersHoleCenter(id);
        assert.ok(c.x >= Math.min(...xs) - 0.02 && c.x <= Math.max(...xs) + 0.02);
        assert.ok(c.y >= Math.min(...ys) - 0.02 && c.y <= Math.max(...ys) + 0.02);
      }
      assert.equal(tint.length, 3);
    }
  }
});

test('each home is tinted for the side that must reach it, in both orientations', () => {
  const board = createChineseCheckersGame().board;
  for (const flip of [false, true]) {
    const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: 10, flip });
    // Red starts on Red's home (cc-home--red), tinted blue, and the reverse.
    assert.match(
      svg,
      /cc-home--red" points="[^"]*" style="fill:color-mix\(in srgb, var\(--cc-blue/,
    );
    assert.match(
      svg,
      /cc-home--blue" points="[^"]*" style="fill:color-mix\(in srgb, var\(--cc-red/,
    );
  }
});

/** Signed distance from a point to each edge of a convex polygon, positive
 * inside; the smallest is how far the point sits inside. */
function depthInside([x, y]: readonly [number, number], polygon: [number, number][]): number {
  const area = polygon.reduce((sum, [ax, ay], i) => {
    const [bx, by] = polygon[(i + 1) % polygon.length]!;
    return sum + (ax * by - bx * ay);
  }, 0);
  const winding = Math.sign(area);
  return Math.min(
    ...polygon.map(([ax, ay], i) => {
      const [bx, by] = polygon[(i + 1) % polygon.length]!;
      const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      return (winding * cross) / Math.hypot(bx - ax, by - ay);
    }),
  );
}

/** Home holes whose marble, rim included, is not inside its tint with at
 * least `gap` viewBox units to spare. */
function marblesOverTint(svg: string, flip: boolean, pieces: 10 | 15, gap: number): string[] {
  const reach = CHINESE_CHECKERS_RADII.piece + CHINESE_CHECKERS_RADII.pieceStroke / 2 + gap;
  const misses: string[] = [];
  for (const side of ['red', 'blue'] as const) {
    const tint = pairsOf(
      pointsOf(svg, new RegExp(`class="cc-home cc-home--${side}" points="([^"]+)"`)),
    );
    for (const id of chineseCheckersHomeHoles(side, pieces)) {
      const { x, y } = chineseCheckersHoleCenter(id, flip);
      const depth = depthInside([x, y], tint);
      if (depth < reach) misses.push(`${side} ${id}: ${depth.toFixed(2)} < ${reach.toFixed(2)}`);
    }
  }
  return misses;
}

test('every home marble sits wholly inside its tint, with a gap, on every look', () => {
  // The marble's radius and half its rim, plus 2 units: about 2px on a phone.
  const GAP = 2;
  for (const pieces of [10, 15] as const) {
    const board = createChineseCheckersGame({ piecesPerSide: pieces }).board;
    for (const look of CHINESE_CHECKERS_BOARD_LOOKS.filter((l) => l !== 'classic')) {
      for (const flip of [false, true]) {
        const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: pieces, look, flip });
        assert.deepEqual(marblesOverTint(svg, flip, pieces, GAP), [], `${look} ${flip} ${pieces}`);
      }
    }
    // The classic tint is a triangle through the corner holes grown by a
    // round-joined stroke, so a home marble is covered when half the stroke
    // reaches past its rim.
    const classic = renderChineseCheckersBoardSvg({
      board,
      piecesPerSide: pieces,
      look: 'classic',
    });
    const stroke = Number(
      /class="cc-home cc-home--red"[^>]*stroke-width="([^"]+)"/.exec(classic)![1],
    );
    assert.ok(
      stroke / 2 >= CHINESE_CHECKERS_RADII.piece + CHINESE_CHECKERS_RADII.pieceStroke / 2 + GAP,
    );
  }
  // Planted: the first tint, its base half a row past the home's last row,
  // left that row's marbles over the edge (#1232). Rebuilt here by sliding
  // the base corners up the tint's own edges to that height.
  const board = createChineseCheckersGame().board;
  const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: 10 });
  const row = CHINESE_CHECKERS_SPACING * CHINESE_CHECKERS_ROW_FRACTION;
  const lastRowY = Math.min(
    ...chineseCheckersHomeHoles('red', 10).map((id) => chineseCheckersHoleCenter(id).y),
  );
  const halfRow = lastRowY - row / 2;
  const planted = svg.replace(
    /(class="cc-home cc-home--red" points=")([^"]+)"/,
    (_, head, points: string) => {
      const corners = pairsOf(points.trim().split(/\s+/));
      const tip = corners.reduce((best, p) => (p[1] > best[1] ? p : best));
      const moved = corners.map((p) => {
        if (p === tip) return p;
        const t = (tip[1] - halfRow) / (tip[1] - p[1]);
        return [tip[0] + t * (p[0] - tip[0]), halfRow] as [number, number];
      });
      return `${head}${moved.map((p) => p.join(',')).join(' ')}"`;
    },
  );
  const misses = marblesOverTint(planted, false, 10, 0);
  // The whole last row of four hangs over, and only Red's.
  assert.equal(misses.length, 4, misses.join('; '));
  assert.ok(misses.every((miss) => miss.startsWith('red ')));
});
