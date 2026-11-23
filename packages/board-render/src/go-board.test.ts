import assert from 'node:assert/strict';
import test from 'node:test';
import { createGoState, GO_BOARD_SIZES, type GoColor, playGoMove, scoreGo } from '@mistboard/game';
import { GO_BOARD_CSS, goForbiddenMessage, goPointLabel, renderGoBoardSvg } from './go-board.js';

const count = (svg: string, pattern: RegExp) => (svg.match(pattern) ?? []).length;

function midGame(size: 9 | 13 | 19, plies: number) {
  let state = createGoState({ size });
  for (let i = 0; i < plies; i += 1) {
    const point = (i * 37 + 11) % (size * size);
    const result = playGoMove(state, { type: 'place', point });
    if (result.ok) state = result.state;
  }
  return state;
}

test('draws the lattice, star points and stones for every size', () => {
  for (const size of GO_BOARD_SIZES) {
    const state = midGame(size, 20);
    const svg = renderGoBoardSvg({ size, board: state.board });
    assert.equal(count(svg, /class="go-grid"/g), size, `${size} grid`);
    assert.equal(count(svg, /class="go-star"/g), size === 19 ? 9 : 5, `${size} stars`);
    const stones = state.board.filter(Boolean).length;
    assert.equal(count(svg, /data-go-stone=/g), stones, `${size} stones`);
    assert.equal(count(svg, /<animate|animation|transition/g), 0, 'nothing moves on its own');
  }
});

test('coordinates skip I and number from the bottom', () => {
  const svg = renderGoBoardSvg({ size: 19, board: Array(361).fill(null) });
  const letters = [...svg.matchAll(/class="go-coordinate" x="[^"]+" y="[^"]+">([A-Z])</g)].map(
    (m) => m[1],
  );
  assert.equal(letters.join(''), 'ABCDEFGHJKLMNOPQRST');
  const bare = renderGoBoardSvg({ size: 9, board: Array(81).fill(null) }, { coordinates: false });
  assert.equal(count(bare, /go-coordinate"/g), 0);
});

test('the compact frame keeps 9x9 labels clear of first-line stones', () => {
  const board = Array(81).fill('black');
  const svg = renderGoBoardSvg({ size: 9, board }, { compact: true });
  assert.match(svg, /viewBox="0 0 312 312"/);
  const labels = [...svg.matchAll(/class="go-coordinate" x="([^"]+)" y="([^"]+)">([^<]+)</g)];
  assert.equal(labels.length, 18);
  // Font 12: a digit is about 9 units tall and 7 wide; the first-line stone's
  // rim is at 28 - 15 = 13 units from the edge.
  for (const [, x, y, text] of labels) {
    if (/^[0-9]$/.test(text)) assert.ok(Number(x) + 3.5 < 13, `row ${text} clear of the stone`);
    else assert.ok(312 - Number(y) + 4.5 < 13, `column ${text} clear of the stone`);
  }
});

test('last move rings only a stone that is still there and alive', () => {
  const board: (GoColor | null)[] = Array(81).fill(null);
  board[40] = 'black';
  assert.match(renderGoBoardSvg({ size: 9, board, lastMove: 40 }), /data-go-last="40"/);
  assert.doesNotMatch(renderGoBoardSvg({ size: 9, board, lastMove: 41 }), /data-go-last/);
});

test('ghost and forbidden marks sit only on empty points', () => {
  const board: (GoColor | null)[] = Array(81).fill(null);
  board[40] = 'white';
  const svg = renderGoBoardSvg({
    size: 9,
    board,
    ghost: { point: 30, color: 'black' },
    forbidden: { point: 31, reason: 'ko' },
  });
  assert.match(svg, /go-ghost" data-go-ghost="30"/);
  assert.match(svg, /data-go-forbidden="31" data-go-reason="ko"/);
  const onStone = renderGoBoardSvg({
    size: 9,
    board,
    ghost: { point: 40, color: 'black' },
    forbidden: { point: 40, reason: 'ko' },
  });
  assert.doesNotMatch(onStone, /data-go-ghost|data-go-forbidden/);
  assert.match(goForbiddenMessage('ko'), /^Ko: /);
  for (const reason of ['ko', 'superko', 'suicide'] as const) {
    assert.doesNotMatch(goForbiddenMessage(reason), /—/);
  }
});

test('scoring dims dead stones and marks territory on empty and dead points only', () => {
  let state = createGoState({ size: 9 });
  // Black wall on column C, White wall on column G, one black stone deep in White's side.
  // Alternate C1/G1, C2/G2, ... C9/G9, then Black J9.
  const moves = [...Array.from({ length: 9 }, (_, row) => [row * 9 + 2, row * 9 + 6]).flat(), 80];
  for (const point of moves) {
    const result = playGoMove(state, { type: 'place', point });
    if (!result.ok) throw new Error(`setup move ${point}: ${result.reason}`);
    state = result.state;
  }
  const scored = scoreGo(state, [80]);
  assert.ok(scored.ok);
  const { ownership, dead } = scored.score;
  const svg = renderGoBoardSvg({ size: 9, board: state.board, scoring: { ownership, dead } });
  assert.match(svg, /go-stone--black go-dead" data-go-stone="80"/);
  const marked = [...svg.matchAll(/data-go-territory="(\d+)"/g)].map((m) => Number(m[1]));
  const expected = ownership
    .map((owner, point) => (owner && (!state.board[point] || dead.includes(point)) ? point : -1))
    .filter((point) => point >= 0);
  assert.deepEqual(marked, expected);
  assert.ok(marked.includes(80), 'a dead stone shows the territory it counts for');
  assert.ok(!marked.includes(2), 'a live stone carries no territory square');
  // Neutral points (between the walls, D to F) get no mark.
  assert.ok(ownership.some((owner) => owner === null));
  for (const point of marked) assert.ok(ownership[point] !== null);
});

test('interactive board names every point and disables the rest', () => {
  const board: (GoColor | null)[] = Array(81).fill(null);
  board[0] = 'black';
  const svg = renderGoBoardSvg(
    { size: 9, board, lastMove: 0, ghost: { point: 40, color: 'white' } },
    { interactive: true, actionable: new Set([40, 41]) },
  );
  assert.equal(count(svg, /class="go-hit"/g), 81);
  assert.match(
    svg,
    /data-go-point="0"[^>]*aria-label="A1, black stone, last move" aria-disabled="true"/,
  );
  assert.match(
    svg,
    /data-go-point="40"[^>]*aria-label="E5, empty, white stone to confirm" aria-disabled="false" tabindex="0"/,
  );
  assert.equal(count(svg, /tabindex="0"/g), 2);
  assert.match(svg, /role="group"/);
  assert.match(renderGoBoardSvg({ size: 9, board }), /role="img" aria-label="Go board, 9 by 9"/);
});

test('point labels name territory and dead stones', () => {
  const base = {
    point: 0,
    coordinate: 'A1',
    stone: null,
    dead: false,
    territory: null,
    lastMove: false,
    ghost: null,
    forbidden: null,
  } as const;
  assert.equal(goPointLabel({ ...base, territory: 'white' }), 'A1, empty, white territory');
  assert.equal(
    goPointLabel({ ...base, stone: 'black', dead: true, territory: 'white' }),
    'A1, black stone, dead',
  );
  assert.equal(goPointLabel({ ...base, forbidden: 'suicide' }), 'A1, empty, illegal: no liberties');
});

test('colours come from site tokens with fallbacks', () => {
  assert.match(GO_BOARD_CSS, /var\(--xq-live-board-bg,#f5dca8\)/);
  assert.match(GO_BOARD_CSS, /var\(--xq-live-ink,#5a3a14\)/);
  assert.equal(count(GO_BOARD_CSS, /animation|transition/g), 0);
});
