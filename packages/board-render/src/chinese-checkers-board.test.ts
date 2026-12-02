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
    piecesPerSide: 15,
    staticColors: true,
    lastMovePath: [hole('i5'), hole('i7'), hole('i9')],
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

/** The tint of each home and the outline vertices it should be built from:
 * the tip farthest toward that home and the two notches beside it. */
function homeTintMismatches(svg: string, flip: boolean): string[] {
  const outline = pointsOf(svg, /class="cc-outline-star" points="([^"]+)"/);
  const y = (point: string) => Number(point.split(',')[1]);
  const problems: string[] = [];
  for (const side of ['red', 'blue'] as const) {
    // Red's home is the south point, at the bottom unless the board is flipped.
    const bottom = (side === 'red') !== flip;
    const tipIndex = outline.reduce(
      (best, point, i) =>
        (bottom ? y(point) > y(outline[best]!) : y(point) < y(outline[best]!)) ? i : best,
      0,
    );
    const expected = [
      outline[(tipIndex + outline.length - 1) % outline.length]!,
      outline[tipIndex]!,
      outline[(tipIndex + 1) % outline.length]!,
    ];
    const tint = pointsOf(svg, new RegExp(`class="cc-home cc-home--${side}" points="([^"]+)"`));
    if ([...tint].sort().join(' ') !== [...expected].sort().join(' ')) {
      problems.push(`${side}${flip ? ' flipped' : ''}: ${tint.join(' ')} vs ${expected.join(' ')}`);
    }
  }
  return problems;
}

test('a 10-piece home tint is exactly its star point: the outline tip and its two notches', () => {
  const board = createChineseCheckersGame({ piecesPerSide: 10 }).board;
  for (const look of CHINESE_CHECKERS_BOARD_LOOKS.filter((l) => l !== 'classic')) {
    for (const flip of [false, true]) {
      const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: 10, look, flip });
      assert.deepEqual(homeTintMismatches(svg, flip), [], `${look}`);
      // Twelve vertices, six sharp points: nothing rounded or faceted.
      assert.equal(pointsOf(svg, /class="cc-outline-star" points="([^"]+)"/).length, 12);
    }
  }
  // Planted: a home with a strip added past the point.
  const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: 10 });
  const strip = svg.replace(
    /(class="cc-home cc-home--red" points=")([^"]+)"/,
    (_, head, points: string) => `${head}${points} 1,2"`,
  );
  assert.equal(homeTintMismatches(strip, false).length, 1);
});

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

/** Holes on the wrong side of their tint: a home hole outside it or another
 * hole inside it, and a base that is not a row parallel to the row of five
 * half a row beyond it. */
function fiveRowTintMisses(svg: string, flip: boolean): string[] {
  const row = (CHINESE_CHECKERS_SPACING * Math.sqrt(3)) / 2;
  const misses: string[] = [];
  for (const side of ['red', 'blue'] as const) {
    const tint = pairsOf(
      pointsOf(svg, new RegExp(`class="cc-home cc-home--${side}" points="([^"]+)"`)),
    );
    const home = new Set(chineseCheckersHomeHoles(side, 15));
    for (const id of ids) {
      const c = chineseCheckersHoleCenter(id, flip);
      if (insideConvex([c.x, c.y], tint) !== home.has(id))
        misses.push(`${side}: ${home.has(id) ? 'home hole outside' : 'hole inside'} ${id}`);
    }
    // The base: the two corners nearest the middle, level with each other,
    // half a row beyond the home's innermost row.
    const [a, b] = [...tint].sort((p, q) => Math.abs(p[1]) - Math.abs(q[1]));
    const innermost = Math.min(
      ...[...home].map((id) => Math.abs(chineseCheckersHoleCenter(id, flip).y)),
    );
    if (Math.abs(a![1] - b![1]) > 0.02) misses.push(`${side}: base not level`);
    if (Math.abs(Math.abs(a![1]) - (innermost - row / 2)) > 0.02)
      misses.push(`${side}: base at ${a![1]}`);
  }
  return misses;
}

test('a 15-piece home tint covers the point and the row of five, and no other hole', () => {
  const board = createChineseCheckersGame({ piecesPerSide: 15 }).board;
  for (const look of CHINESE_CHECKERS_BOARD_LOOKS.filter((l) => l !== 'classic')) {
    for (const flip of [false, true]) {
      const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: 15, look, flip });
      assert.deepEqual(fiveRowTintMisses(svg, flip), [], `${look}${flip ? ' flipped' : ''}`);
      // Its sides are the point's own sides carried on: the tip and the two
      // notches beside it lie on the tint's edges, so the neutral points meet
      // it on one line.
      const outline = pairsOf(pointsOf(svg, /class="cc-outline-star" points="([^"]+)"/));
      const tint = pairsOf(pointsOf(svg, /class="cc-home cc-home--red" points="([^"]+)"/));
      const tip = tint.reduce((best, p) => (Math.abs(p[1]) > Math.abs(best[1]) ? p : best));
      const notches = outline.filter(
        ([x, y]) =>
          Math.abs(
            Math.hypot(x - tip[0], y - tip[1]) -
              Math.hypot(outline[0]![0] - outline[1]![0], outline[0]![1] - outline[1]![1]),
          ) < 0.05 && Math.sign(y) === Math.sign(tip[1]),
      );
      assert.equal(notches.length, 2, look);
      for (const [nx, ny] of notches) {
        const onEdge = tint.some(([x, y]) => {
          if (x === tip[0] && y === tip[1]) return false;
          return Math.abs((x - tip[0]) * (ny - tip[1]) - (y - tip[1]) * (nx - tip[0])) < 1;
        });
        assert.ok(onEdge, `${look}: notch ${nx},${ny} off the tint's side`);
      }
      // The row of five's holes take the tint as their base, like the point's.
      const fill = /class="cc-home cc-home--red" points="[^"]+" style="fill:([^;"]+)/.exec(
        svg,
      )![1]!;
      const rowHole = chineseCheckersHomeHoles('red', 15).find(
        (id) => !chineseCheckersHomeHoles('red', 10).includes(id),
      )!;
      const { x, y } = chineseCheckersHoleCenter(rowHole, flip);
      assert.ok(svg.includes(`<circle cx="${x}" cy="${y}" r=`), look);
      const well = new RegExp(`<circle cx="${x}" cy="${y}" r="[^"]+" style="fill:([^"]+)"`).exec(
        svg,
      )![1]!;
      assert.ok(well.includes(fill), `${look}: row-of-five hole base ${well}`);
    }
  }
  // Planted: a short tint (the point only, as for 10 pieces) leaves the row
  // of five outside, five holes per home.
  const full = renderChineseCheckersBoardSvg({ board, piecesPerSide: 15 });
  const short = renderChineseCheckersBoardSvg({ board, piecesPerSide: 10 });
  const pointOnly = (svg: string, side: string) =>
    new RegExp(`class="cc-home cc-home--${side}" points="([^"]+)"`).exec(svg)![1]!;
  const planted = full.replace(pointOnly(full, 'red'), pointOnly(short, 'red'));
  assert.equal(
    fiveRowTintMisses(planted, false).filter((miss) => miss.startsWith('red: home hole outside'))
      .length,
    5,
  );
});

test('each home is tinted for the side that must reach it, in both orientations', () => {
  const board = createChineseCheckersGame().board;
  for (const flip of [false, true]) {
    const svg = renderChineseCheckersBoardSvg({ board, piecesPerSide: 15, flip });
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
