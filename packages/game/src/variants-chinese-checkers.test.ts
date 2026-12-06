import assert from 'node:assert/strict';
import test from 'node:test';
import * as kernel from './index.js';

// The 121-hole star is a non-default kernel board (the canonical game is the
// side-7 diamond, decided 2026-12-02). Every call here names the star
// explicitly, with 15 pieces a side unless a test says otherwise.
const STAR: kernel.ChineseCheckersBoardSpec = { board: 'star', diamondSide: 7 };
const STAR_RULES: Partial<kernel.ChineseCheckersRules> = { ...STAR, piecesPerSide: 15 };
type BoardOnly = Pick<kernel.ChineseCheckersState, 'board'> & {
  readonly rules?: kernel.ChineseCheckersBoardSpec;
};
const game = {
  ...kernel,
  CHINESE_CHECKERS_HOLES: kernel.chineseCheckersBoardHoles(STAR),
  CHINESE_CHECKERS_HOLE_COUNT: kernel.chineseCheckersBoardHoles(STAR).length,
  createChineseCheckersGame: (rules: Partial<kernel.ChineseCheckersRules> = {}) =>
    kernel.createChineseCheckersGame({ ...STAR_RULES, ...rules }),
  parseChineseCheckersPosition: (text: string, rules: Partial<kernel.ChineseCheckersRules> = {}) =>
    kernel.parseChineseCheckersPosition(text, { ...STAR_RULES, ...rules }),
  chineseCheckersPosition: (
    state: Pick<kernel.ChineseCheckersState, 'board' | 'turn'> & BoardOnly,
  ) => kernel.chineseCheckersPosition({ rules: STAR, ...state }),
  chineseCheckersDistanceToTarget: (state: BoardOnly, side: kernel.ChineseCheckersSide) =>
    kernel.chineseCheckersDistanceToTarget({ rules: STAR, ...state }, side),
  chineseCheckersNeighbors: (id: number) => kernel.chineseCheckersNeighbors(id, STAR),
  chineseCheckersCornerHoles: (corner: kernel.ChineseCheckersCorner) =>
    kernel.chineseCheckersCornerHoles(corner, STAR),
  chineseCheckersHomeHoles: (side: kernel.ChineseCheckersSide, pieces: 10 | 15) =>
    kernel.chineseCheckersHomeHoles(side, pieces, STAR),
  chineseCheckersTargetHoles: (side: kernel.ChineseCheckersSide, pieces: 10 | 15) =>
    kernel.chineseCheckersTargetHoles(side, pieces, STAR),
  chineseCheckersHoleName: (id: number) => kernel.chineseCheckersHoleName(id, STAR),
  parseChineseCheckersHole: (name: string) => kernel.parseChineseCheckersHole(name, STAR),
  formatChineseCheckersMove: (move: kernel.ChineseCheckersMove) =>
    kernel.formatChineseCheckersMove(move, STAR),
  parseChineseCheckersMove: (notation: string) => kernel.parseChineseCheckersMove(notation, STAR),
};

type Side = kernel.ChineseCheckersSide;
type State = kernel.ChineseCheckersState;
type Rules = Partial<kernel.ChineseCheckersRules>;

const HOLES = game.CHINESE_CHECKERS_HOLES;

function hole(name: string): number {
  const id = game.parseChineseCheckersHole(name);
  assert.notEqual(id, null, `invalid fixture hole: ${name}`);
  return id as number;
}

const names = (ids: readonly number[]) => ids.map((id) => HOLES[id]!.name).sort();

/** A root from named holes, through the public position string. */
function setup(red: string[], blue: string[], turn: Side = 'red', rules: Rules = {}): State {
  const board: (Side | null)[] = Array(121).fill(null);
  for (const name of red) board[hole(name)] = 'red';
  for (const name of blue) board[hole(name)] = 'blue';
  const parsed = game.parseChineseCheckersPosition(game.chineseCheckersPosition({ board, turn }), {
    piecesPerSide: 10,
    ...rules,
  });
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.state;
}

function play(state: State, notation: string): State {
  const move = game.parseChineseCheckersMove(notation);
  assert.ok(move, `bad notation ${notation}`);
  const result = game.applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `${notation}: ${JSON.stringify(result)}`);
  return result.state;
}

function destinations(state: State, from: string): string[] {
  return names(game.getChineseCheckersDestinations(state, hole(from)));
}

function rng(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Independent geometry, from the cube-coordinate definition of the star.

const inStar = (q: number, r: number) => {
  const s = -q - r;
  return (q <= 4 && r <= 4 && s <= 4) || (q >= -4 && r >= -4 && s >= -4);
};
const cell = (q: number, r: number) => (q + 8) * 17 + (r + 8);
const ID_AT = new Int16Array(17 * 17).fill(-1);
for (const h of HOLES) ID_AT[cell(h.q, h.r)] = h.id;
const at = (q: number, r: number) =>
  q < -8 || q > 8 || r < -8 || r > 8 || !inStar(q, r) ? -1 : ID_AT[cell(q, r)]!;
const DIRS = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
] as const;
// A neutral corner: one coordinate beyond 4, and it is not r (r is the
// south-north axis the two seats race along).
const NEUTRAL = HOLES.map((h) => Math.abs(h.q) > 4 || Math.abs(h.s) > 4);

test('the star has 121 holes in six 10-hole corners around a 61-hole hexagon', () => {
  assert.equal(game.CHINESE_CHECKERS_HOLE_COUNT, 121);
  assert.equal(HOLES.length, 121);
  let expected = 0;
  for (let q = -8; q <= 8; q += 1) for (let r = -8; r <= 8; r += 1) if (inStar(q, r)) expected += 1;
  assert.equal(expected, 121);
  HOLES.forEach((h, i) => {
    assert.equal(h.id, i);
    assert.equal(h.q + h.r + h.s, 0);
    assert.ok(inStar(h.q, h.r));
    assert.equal(game.chineseCheckersHoleName(i), h.name);
    assert.equal(game.parseChineseCheckersHole(h.name), i);
  });
  assert.equal(new Set(HOLES.map((h) => h.name)).size, 121);
  // Rows run south to north, west to east.
  for (let i = 1; i < 121; i += 1) {
    const [a, b] = [HOLES[i - 1]!, HOLES[i]!];
    assert.ok(a.r < b.r || (a.r === b.r && b.q === a.q + 1));
  }
  const corners = ['south', 'north', 'southeast', 'northwest', 'southwest', 'northeast'] as const;
  const seen = new Set<number>();
  for (const corner of corners) {
    const ids = game.chineseCheckersCornerHoles(corner);
    assert.equal(ids.length, 10, corner);
    for (const id of ids) {
      assert.ok(!seen.has(id));
      seen.add(id);
      const h = HOLES[id]!;
      assert.equal([h.q, h.r, h.s].filter((c) => Math.abs(c) > 4).length, 1);
    }
  }
  const hexagon = HOLES.filter((h) => h.corner === null);
  assert.equal(hexagon.length, 61);
  assert.ok(hexagon.every((h) => Math.max(Math.abs(h.q), Math.abs(h.r), Math.abs(h.s)) <= 4));
  assert.equal(HOLES[0]!.name, 'm1');
  assert.equal(HOLES[120]!.name, 'e17');
  assert.equal(HOLES[60]!.name, 'i9');
  assert.equal(HOLES[60]!.q, 0);
  assert.equal(HOLES[60]!.r, 0);
});

test('neighbours are symmetric, match the hex directions and have the expected counts', () => {
  const histogram = new Map<number, number>();
  for (const h of HOLES) {
    const neighbours = game.chineseCheckersNeighbors(h.id);
    const expected = DIRS.map(([dq, dr]) => at(h.q + dq, h.r + dr)).filter((id) => id >= 0);
    assert.deepEqual([...neighbours].sort(), [...expected].sort(), h.name);
    for (const n of neighbours) assert.ok(game.chineseCheckersNeighbors(n).includes(h.id));
    histogram.set(neighbours.length, (histogram.get(neighbours.length) ?? 0) + 1);
  }
  // Per corner: a tip with 2, six edge holes with 4, three inner holes with 6.
  // The hexagon: six notch holes between two points with 5, the other 55 with 6.
  assert.deepEqual(Object.fromEntries([...histogram].sort()), { 2: 6, 4: 36, 5: 6, 6: 73 });
  assert.equal(game.chineseCheckersNeighbors(hole('i9')).length, 6);
  assert.deepEqual(names(game.chineseCheckersNeighbors(hole('m1'))), ['l2', 'm2']);
  assert.equal(game.chineseCheckersNeighbors(hole('m5')).length, 5);
});

test('point reflection maps the star to itself and each corner to its opposite', () => {
  const mirror = (id: number) => {
    const h = HOLES[id]!;
    return at(-h.q, -h.r);
  };
  const opposite = {
    south: 'north',
    north: 'south',
    southeast: 'northwest',
    northwest: 'southeast',
    southwest: 'northeast',
    northeast: 'southwest',
  } as const;
  for (const h of HOLES) {
    const m = mirror(h.id);
    assert.ok(m >= 0);
    assert.equal(HOLES[m]!.corner, h.corner === null ? null : opposite[h.corner]);
  }
  for (const pieces of [10, 15] as const) {
    const red = game.chineseCheckersHomeHoles('red', pieces);
    const blue = game.chineseCheckersHomeHoles('blue', pieces);
    assert.equal(red.length, pieces);
    assert.deepEqual(red.map(mirror).sort(), [...blue].sort());
    assert.deepEqual(game.chineseCheckersTargetHoles('red', pieces), blue);
    assert.deepEqual(game.chineseCheckersTargetHoles('blue', pieces), red);
  }
});

test('start layouts: the corner for 10 pieces, the corner plus the row of five for 15', () => {
  const south = ['j4', 'k3', 'k4', 'l2', 'l3', 'l4', 'm1', 'm2', 'm3', 'm4'];
  const north = ['e14', 'e15', 'e16', 'e17', 'f14', 'f15', 'f16', 'g14', 'g15', 'h14'];
  assert.deepEqual(names(game.chineseCheckersCornerHoles('south')), south);
  assert.deepEqual(names(game.chineseCheckersCornerHoles('north')), north);
  const ten = game.createChineseCheckersGame({ piecesPerSide: 10 });
  assert.deepEqual(names(ten.board.flatMap((p, i) => (p === 'red' ? [i] : []))), south);
  assert.deepEqual(names(ten.board.flatMap((p, i) => (p === 'blue' ? [i] : []))), north);
  assert.equal(
    game.chineseCheckersPosition(ten),
    'B/BB/BBB/BBBB/13/12/11/10/9/10/11/12/13/RRRR/RRR/RR/R r',
  );
  const fifteen = game.createChineseCheckersGame();
  assert.equal(fifteen.rules.piecesPerSide, 15);
  assert.deepEqual(
    names(fifteen.board.flatMap((p, i) => (p === 'red' ? [i] : []))),
    [...south, 'i5', 'j5', 'k5', 'l5', 'm5'].sort(),
  );
  assert.deepEqual(
    names(fifteen.board.flatMap((p, i) => (p === 'blue' ? [i] : []))),
    [...north, 'e13', 'f13', 'g13', 'h13', 'i13'].sort(),
  );
  assert.equal(
    game.chineseCheckersPosition(fifteen),
    'B/BB/BBB/BBBB/4BBBBB4/12/11/10/9/10/11/12/4RRRRR4/RRRR/RRR/RR/R r',
  );
  for (const state of [ten, fifteen]) {
    assert.equal(state.turn, 'red');
    assert.equal(state.ply, 0);
    assert.deepEqual(state.status, { type: 'playing' });
    assert.deepEqual(state.moves, []);
    assert.deepEqual(state.repetitions, { [game.chineseCheckersPosition(state)]: 1 });
    assert.equal(game.chineseCheckersPiecesHome(state, 'red'), 0);
  }
  // With 10 pieces Red leaves by its front row: two steps forward from each
  // of the four holes on rank 4, two hops over it from each of three on rank 3.
  assert.equal(game.getChineseCheckersLegalMoves(ten).length, 8 + 6);
  assert.equal(game.chineseCheckersDistanceToTarget(ten, 'red'), 10 * 16 - 20);
  assert.equal(game.chineseCheckersDistanceToTarget(ten, 'blue'), 140);
});

test('bad rules are refused on the star', () => {
  for (const bad of [
    { board: 'hexagon' as 'star' },
    { piecesPerSide: 12 as 10 },
    { maxPlies: 0 },
    { maxPlies: 1.5 },
    { winRule: 'race' as 'filled-target' },
    { noMoveRule: 'draw' as 'loss' },
  ]) {
    assert.throws(() => game.createChineseCheckersGame(bad), /Invalid Chinese checkers rules/);
    assert.equal(game.parseChineseCheckersPosition('x r', bad).ok, false);
  }
});

// ---------------------------------------------------------------------------
// Hand cases.

test('a step goes to any adjacent empty hole', () => {
  const state = setup(['i9'], ['e17']);
  assert.deepEqual(destinations(state, 'i9'), ['h10', 'h9', 'i10', 'i8', 'j8', 'j9']);
  const next = play(state, 'i9-i10');
  assert.equal(next.board[hole('i9')], null);
  assert.equal(next.board[hole('i10')], 'red');
  assert.equal(next.turn, 'blue');
  assert.equal(next.ply, 1);
  assert.deepEqual(next.moves, [{ side: 'red', from: hole('i9'), to: hole('i10') }]);
  assert.deepEqual(game.chineseCheckersMovePath(state, { from: hole('i9'), to: hole('i10') }), [
    hole('i9'),
    hole('i10'),
  ]);
});

test('a hop jumps one adjacent piece of either colour; chains turn and may stop', () => {
  // Over Blue on j9 to k9, then turning north over Red's own k10 to k11.
  const state = setup(['i9', 'k10'], ['j9', 'e17']);
  const from = destinations(state, 'i9');
  assert.ok(from.includes('k9'), 'stops after one hop');
  assert.ok(from.includes('k11'), 'chain turns');
  assert.ok(!from.includes('j9'));
  assert.deepEqual(game.chineseCheckersMovePath(state, { from: hole('i9'), to: hole('k11') }), [
    hole('i9'),
    hole('k9'),
    hole('k11'),
  ]);
  const mid = play(state, 'i9-k9');
  assert.equal(mid.board[hole('k9')], 'red');
  assert.equal(mid.board[hole('j9')], 'blue', 'nothing is captured');
  const full = play(state, 'i9-k11');
  assert.equal(full.board[hole('k11')], 'red');
  assert.equal(full.board[hole('k10')], 'red');
  assert.equal(full.board[hole('j9')], 'blue');
});

test('a three-hop chain turns twice, and a chain that returns to the origin is not a move', () => {
  // i9 over j9 to k9, over k10 to k11, over j11 to i11. A second branch goes
  // over h10 to g11, whose only hop leads back over h10 into the origin.
  const state = setup(['i9'], ['j9', 'k10', 'j11', 'h10', 'e17']);
  const reach = destinations(state, 'i9');
  for (const name of ['k9', 'k11', 'i11', 'g11']) assert.ok(reach.includes(name), name);
  assert.ok(!reach.includes('i9'));
  assert.deepEqual(game.chineseCheckersMovePath(state, { from: hole('i9'), to: hole('i11') }), [
    hole('i9'),
    hole('k9'),
    hole('k11'),
    hole('i11'),
  ]);
  assert.equal(game.chineseCheckersMovePath(state, { from: hole('i9'), to: hole('i9') }), null);
  assert.equal(game.chineseCheckersMovePath(state, { from: hole('i9'), to: hole('l9') }), null);
});

// The client animates a move along this path (#1232), so which kind of move
// reached a hole must be unambiguous. A hop lands two holes along a direction,
// so every hop landing sits at an even offset (both cube coordinates) from the
// origin, and every neighbour at an odd one: a step and a hop chain can never
// reach the same hole, and a neighbour's path is always the one slide.
test('a step and a hop never reach the same hole; a neighbour is always one slide', () => {
  const evenOffset = (from: number, to: number) =>
    (HOLES[to]!.q - HOLES[from]!.q) % 2 === 0 && (HOLES[to]!.r - HOLES[from]!.r) % 2 === 0;
  const check = (state: State, from: number) => {
    const neighbours = game.chineseCheckersNeighbors(from);
    for (const to of game.getChineseCheckersDestinations(state, from)) {
      const path = game.chineseCheckersMovePath(state, { from, to })!;
      if (neighbours.includes(to)) {
        assert.deepEqual(path, [from, to], `${HOLES[from]!.name}-${HOLES[to]!.name}`);
        assert.equal(evenOffset(from, to), false);
        continue;
      }
      assert.deepEqual([path[0], path.at(-1)], [from, to]);
      for (let i = 1; i < path.length; i += 1) {
        const [a, b] = [HOLES[path[i - 1]!]!, HOLES[path[i]!]!];
        const distance = Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.s - b.s));
        assert.equal(distance, 2, 'every leg of a chain is one hop');
        assert.ok(evenOffset(from, b.id), 'a hop landing is at an even offset');
        assert.ok(!neighbours.includes(b.id), 'no landing next to the origin');
      }
    }
  };
  // i9 with three neighbours open for steps and three filled to hop over, and
  // a chain that circles round the origin (over j9, k10, j11, h10).
  const ring = setup(['i9', 'h9'], ['j9', 'k10', 'j11', 'h10', 'e17']);
  const reach = destinations(ring, 'i9');
  for (const name of ['i10', 'i8', 'j8', 'k9', 'k11', 'i11', 'g11'])
    assert.ok(reach.includes(name));
  check(ring, hole('i9'));
  // And from every Red piece of 300 random boards, ten pieces a side, none
  // standing in a neutral corner (a position the parser refuses).
  const random = rng(1232);
  for (let n = 0; n < 300; n += 1) {
    const ids = [...HOLES.keys()]
      .filter((id) => !NEUTRAL[id])
      .sort(() => random() - 0.5)
      .slice(0, 20);
    const named = ids.map((id) => HOLES[id]!.name);
    const state = setup(named.slice(0, 10), named.slice(10));
    for (const from of ids) check(state, from);
  }
});

test('no hop over two pieces, over a gap, or with a step', () => {
  const two = setup(['i9'], ['j9', 'k9', 'e17']);
  assert.ok(!destinations(two, 'i9').includes('l9'));
  assert.ok(!destinations(two, 'i9').includes('k9'));
  assert.equal(
    game.chineseCheckersMoveRejection(two, { from: hole('i9'), to: hole('l9') }),
    'unreachable',
  );
  const gap = setup(['i9'], ['k9', 'e17']);
  assert.ok(destinations(gap, 'i9').includes('j9'));
  assert.ok(!destinations(gap, 'i9').includes('l9'), 'no long jump');
  assert.ok(!destinations(gap, 'i9').includes('k9'));
  // A step then a hop is not a move: j9 is a step, l9 beyond k9 is not.
  assert.equal(
    game.chineseCheckersMoveRejection(gap, { from: hole('i9'), to: hole('l9') }),
    'unreachable',
  );
});

test('neutral corners: a chain may pass through; ending there is a rule', () => {
  // l7 hops over m7 into n7 (southeast corner), then over m8 out to l9.
  const red = ['l7'];
  const blue = ['m7', 'm8', 'e17'];
  const closed = setup(red, blue);
  assert.equal(HOLES[hole('n7')]!.corner, 'southeast');
  assert.deepEqual(destinations(closed, 'l7'), ['k7', 'k8', 'l6', 'l8', 'l9', 'm6']);
  assert.equal(
    game.chineseCheckersMoveRejection(closed, { from: hole('l7'), to: hole('n7') }),
    'neutral-corner',
  );
  assert.deepEqual(game.chineseCheckersMovePath(closed, { from: hole('l7'), to: hole('l9') }), [
    hole('l7'),
    hole('n7'),
    hole('l9'),
  ]);
  assert.equal(game.chineseCheckersMovePath(closed, { from: hole('l7'), to: hole('n7') }), null);
  const stepIn = setup(['m6'], ['e17']);
  assert.equal(
    game.chineseCheckersMoveRejection(stepIn, { from: hole('m6'), to: hole('n6') }),
    'neutral-corner',
  );
  const open = setup(red, blue, 'red', { mayEndInNeutralCorner: true });
  assert.deepEqual(destinations(open, 'l7'), ['k7', 'k8', 'l6', 'l8', 'l9', 'm6', 'n7']);
  const parked = play(open, 'l7-n7');
  assert.equal(parked.board[hole('n7')], 'red');
  // A piece may not stand in a neutral corner when moves may not end there.
  const board = parked.board;
  assert.equal(
    game.parseChineseCheckersPosition(game.chineseCheckersPosition({ board, turn: 'red' }), {
      piecesPerSide: 10,
    }).ok,
    false,
  );
});

test('every rejection reason is typed and leaves the state untouched', () => {
  const state = game.createChineseCheckersGame({ piecesPerSide: 10 });
  const cases: [kernel.ChineseCheckersMove, kernel.ChineseCheckersRejection][] = [
    [{ from: 121, to: hole('j5') }, 'unknown-hole'],
    [{ from: -1, to: hole('j5') }, 'unknown-hole'],
    [{ from: 1.5, to: hole('j5') }, 'unknown-hole'],
    [{ from: hole('j4'), to: hole('j4') }, 'same-hole'],
    [{ from: hole('i9'), to: hole('i10') }, 'no-piece'],
    [{ from: hole('e14'), to: hole('e13') }, 'not-your-piece'],
    [{ from: hole('m1'), to: hole('m2') }, 'occupied'],
    [{ from: hole('j4'), to: hole('i9') }, 'unreachable'],
  ];
  for (const [move, reason] of cases) {
    assert.deepEqual(game.applyChineseCheckersMove(state, move), { ok: false, reason });
  }
  const drawn = setup(['i9'], ['e17'], 'red', { maxPlies: 1 });
  const over = play(drawn, 'i9-i10');
  assert.deepEqual(game.applyChineseCheckersMove(over, { from: hole('e17'), to: hole('e16') }), {
    ok: false,
    reason: 'game-over',
  });
  assert.deepEqual(game.getChineseCheckersLegalMoves(over), []);
});

const NORTH = ['e14', 'e15', 'e16', 'e17', 'f14', 'f15', 'f16', 'g14', 'g15', 'h14'];
const others = (skip: string[]) => NORTH.filter((name) => !skip.includes(name));

test('filled target: a blocker in the target does not stop the win', () => {
  // Blue never left g14; Red fills the last hole with nine pieces.
  const red = [...others(['g14', 'h14']), 'h13', 'i9'];
  const blocked = setup(red, ['g14', 'm1'], 'red', { winRule: 'filled-target' });
  const won = play(blocked, 'h13-h14');
  assert.deepEqual(won.status, { type: 'finished', winner: 'red', reason: 'home' });
  assert.equal(game.chineseCheckersPiecesHome(won, 'red'), 9);
  // The same move under the default rule is not a win: i9 is still out.
  const strict = setup(red, ['g14', 'm1'], 'red', { winRule: 'all-pieces-home' });
  assert.deepEqual(play(strict, 'h13-h14').status, { type: 'playing' });
  // A target filled entirely by the opponent is not a win for anyone.
  assert.deepEqual(game.createChineseCheckersGame().status, { type: 'playing' });
});

test('all pieces home wins under both rules', () => {
  for (const winRule of ['filled-target', 'all-pieces-home'] as const) {
    const state = setup([...others(['h14']), 'h13'], ['i5'], 'red', { winRule });
    const won = play(state, 'h13-h14');
    assert.deepEqual(won.status, { type: 'finished', winner: 'red', reason: 'home' });
    assert.equal(game.chineseCheckersPiecesHome(won, 'red'), 10);
    assert.equal(game.chineseCheckersDistanceToTarget(won, 'red'), 20);
  }
  const fifteen = game.chineseCheckersTargetHoles('red', 15).map((id) => HOLES[id]!.name);
  // With 15 a side Blue's target takes in row 5, so Blue's lone piece waits on i9.
  const state = setup([...fifteen.filter((n) => n !== 'i13'), 'i12'], ['i9'], 'red', {
    piecesPerSide: 15,
  });
  const won = play(state, 'i12-i13');
  assert.deepEqual(won.status, { type: 'finished', winner: 'red', reason: 'home' });
  assert.equal(game.chineseCheckersDistanceToTarget(won, 'red'), 40);
});

test('filled target: the mover can complete the opponent’s target', () => {
  // Blue has nine pieces in the south corner; Red steps its own piece into
  // the last hole of its home, which is Blue's target.
  const south = ['j4', 'k3', 'k4', 'l2', 'l3', 'l4', 'm1', 'm2', 'm3', 'm4'];
  const state = setup(
    ['j5', 'e17'],
    south.filter((n) => n !== 'j4'),
    'red',
    { winRule: 'filled-target' },
  );
  const result = play(state, 'j5-j4');
  assert.deepEqual(result.status, { type: 'finished', winner: 'blue', reason: 'home' });
});

test('threefold repetition of the position with the same side to move is a draw', () => {
  let state = setup(['i9'], ['e17']);
  const shuffle = ['i9-i10', 'e17-e16', 'i10-i9', 'e16-e17'];
  for (let round = 0; round < 2; round += 1) {
    for (const [i, move] of shuffle.entries()) {
      state = play(state, move);
      if (round === 1 && i === 3) break;
      assert.deepEqual(state.status, { type: 'playing' }, `${round}:${move}`);
    }
  }
  assert.equal(state.ply, 8);
  assert.deepEqual(state.status, { type: 'finished', winner: null, reason: 'repetition' });
  assert.equal(state.repetitions[game.chineseCheckersPosition(state)], 3);
});

test('the ply cap ends the game as a draw', () => {
  let state = setup(['i9'], ['e17'], 'red', { maxPlies: 3 });
  state = play(state, 'i9-i10');
  state = play(state, 'e17-e16');
  assert.deepEqual(state.status, { type: 'playing' });
  state = play(state, 'i10-i11');
  assert.equal(state.ply, 3);
  assert.deepEqual(state.status, { type: 'finished', winner: null, reason: 'ply-cap' });
});

test('no legal move: a loss by default, a pass under the pass rule', () => {
  // Blue's lone piece on the north tip; Red closes the last hop landing. Red's
  // fifth piece stays out on i9, so Red has not won by having all home.
  const red = ['e16', 'f16', 'e15', 'g14', 'i9'];
  const loss = play(setup(red, ['e17']), 'g14-g15');
  assert.deepEqual(loss.status, { type: 'finished', winner: 'red', reason: 'no-moves' });
  const pass = play(setup(red, ['e17'], 'red', { noMoveRule: 'pass' }), 'g14-g15');
  assert.deepEqual(pass.status, { type: 'playing' });
  assert.equal(pass.turn, 'red');
  assert.equal(pass.ply, 2);
  assert.deepEqual(pass.moves.at(-1), { side: 'blue', pass: true });
  // A root where the side to move is stuck is refused.
  const stuck = { ...loss, turn: 'blue' as const };
  assert.equal(
    game.parseChineseCheckersPosition(game.chineseCheckersPosition(stuck), { piecesPerSide: 10 })
      .ok,
    false,
  );
});

// ---------------------------------------------------------------------------
// Notation and position strings.

test('move notation and position strings round-trip; malformed input is refused', () => {
  for (const h of HOLES) {
    for (const n of game.chineseCheckersNeighbors(h.id)) {
      const move = { from: h.id, to: n };
      const text = game.formatChineseCheckersMove(move);
      assert.match(text, /^[a-q](?:[1-9]|1[0-7])-[a-q](?:[1-9]|1[0-7])$/);
      assert.deepEqual(game.parseChineseCheckersMove(text), move);
    }
  }
  for (const bad of ['', 'm1', 'm1-', 'm1-m2-m3', 'a1-m2', 'M1-m2', 'm1 -m2', 'm01-m2', 'm1-m2\n'])
    assert.equal(game.parseChineseCheckersMove(bad), null, JSON.stringify(bad));
  assert.throws(() => game.chineseCheckersHoleName(121));
  const start = 'B/BB/BBB/BBBB/13/12/11/10/9/10/11/12/13/RRRR/RRR/RR/R r';
  for (const bad of [
    '',
    start.replace(' r', ''),
    start.replace(' r', ' x'),
    start.replace('B/BB', 'BB/BB'),
    start.replace('/9/', '/8/'),
    start.replace('/9/', '/10/'),
    start.replace('/9/', '/4X4/'),
    start.replace('B/BB/BBB/BBBB/13/12/', '13/12/'),
    start.replace('/9/', '/4B4/'),
  ]) {
    assert.equal(
      game.parseChineseCheckersPosition(bad, { piecesPerSide: 10 }).ok,
      false,
      JSON.stringify(bad),
    );
  }
  assert.equal(game.parseChineseCheckersPosition(start).ok, true, '10 of 15 pieces is a drill');
  const parsed = game.parseChineseCheckersPosition(`  ${start}  `, { piecesPerSide: 10 });
  assert.ok(parsed.ok);
  assert.equal(game.chineseCheckersPosition(parsed.state), start);
});

// ---------------------------------------------------------------------------
// Differential check against a naive reference.

type Mutant = 'hop-over-empty' | 'no-turn' | 'no-neutral-transit';

/** Naive reference: per origin, steps plus a recursive depth-first search of
 * hop chains from coordinates. Shares only the hole table with the kernel,
 * and that table is checked against the cube definition above. */
function referenceMoves(state: State, mutant?: Mutant): string[] {
  const out: string[] = [];
  const allowNeutral = state.rules.mayEndInNeutralCorner;
  // Past its deadline move a side may not stop in the corner it started in
  // (read off the opening board, not the kernel's corner tables).
  const deadline = state.rules.homeDeadlineMove;
  const startBoard = game.createChineseCheckersGame(state.rules).board;
  const closed = deadline !== null && Math.floor(state.ply / 2) + 1 > deadline;
  for (const origin of HOLES) {
    if (state.board[origin.id] !== state.turn) continue;
    const vacant = (id: number) => id === origin.id || state.board[id] === null;
    const reached = new Set<number>();
    for (const [dq, dr] of DIRS) {
      const n = at(origin.q + dq, origin.r + dr);
      if (n >= 0 && vacant(n)) reached.add(n);
    }
    const visited = new Set<number>([origin.id]);
    const dfs = (q: number, r: number, onlyDir: number) => {
      DIRS.forEach(([dq, dr], d) => {
        if (onlyDir >= 0 && d !== onlyDir) return;
        const over = at(q + dq, r + dr);
        const land = at(q + 2 * dq, r + 2 * dr);
        if (over < 0 || land < 0 || !vacant(land) || visited.has(land)) return;
        if (vacant(over) && mutant !== 'hop-over-empty') return;
        if (mutant === 'no-neutral-transit' && !allowNeutral && NEUTRAL[land]) return;
        visited.add(land);
        reached.add(land);
        dfs(q + 2 * dq, r + 2 * dr, mutant === 'no-turn' ? d : -1);
      });
    };
    dfs(origin.q, origin.r, -1);
    reached.delete(origin.id);
    for (const to of reached) {
      if (!allowNeutral && NEUTRAL[to]) continue;
      if (closed && startBoard[to] === state.turn) continue;
      out.push(`${origin.name}-${HOLES[to]!.name}`);
    }
  }
  return out.sort();
}

const kernelMoves = (state: State) =>
  game.getChineseCheckersLegalMoves(state).map(game.formatChineseCheckersMove).sort();

/** Hop distance by breadth-first search, for checking the path helper. */
function referenceHopDistance(state: State, from: number, to: number): number {
  const vacant = (id: number) => id === from || state.board[id] === null;
  const dist = new Map<number, number>([[from, 0]]);
  const queue = [from];
  while (queue.length) {
    const id = queue.shift()!;
    const h = HOLES[id]!;
    for (const [dq, dr] of DIRS) {
      const over = at(h.q + dq, h.r + dr);
      const land = at(h.q + 2 * dq, h.r + 2 * dr);
      if (over < 0 || land < 0 || vacant(over) || !vacant(land) || dist.has(land)) continue;
      dist.set(land, dist.get(id)! + 1);
      queue.push(land);
    }
  }
  return dist.get(to) ?? -1;
}

function rulesForSeed(seed: number): Rules {
  return {
    piecesPerSide: seed % 2 ? 15 : 10,
    mayEndInNeutralCorner: seed % 4 >= 2,
    winRule: seed % 8 >= 4 ? 'all-pieces-home' : 'filled-target',
    maxPlies: 300,
  };
}

/** Forward-biased random play: three times in four, a move that most reduces
 * the mover's summed distance; otherwise any legal move. */
function pickMove(state: State, moves: kernel.ChineseCheckersMove[], random: () => number) {
  if (random() >= 0.75) return moves[Math.floor(random() * moves.length)]!;
  const side = state.turn;
  const distance = (id: number) => {
    const h = HOLES[id]!;
    return side === 'red'
      ? Math.max(h.q + 4, 8 - h.r, h.s + 4)
      : Math.max(4 - h.q, h.r + 8, 4 - h.s);
  };
  let best = Number.POSITIVE_INFINITY;
  let bests: kernel.ChineseCheckersMove[] = [];
  for (const move of moves) {
    const delta = distance(move.to) - distance(move.from);
    if (delta < best) {
      best = delta;
      bests = [move];
    } else if (delta === best) bests.push(move);
  }
  return bests[Math.floor(random() * bests.length)]!;
}

type Report = {
  games: number;
  positions: number;
  mismatch?: string;
  lengths: number[];
  results: Map<string, number>;
};

/** Plays seeded games with the kernel and compares `candidate` with the
 * reference at every ply. Stops at the first mismatch. */
function differential(
  candidate: (state: State) => string[],
  games: number,
  extraChecks: boolean,
): Report {
  const report: Report = { games: 0, positions: 0, lengths: [], results: new Map() };
  for (let seed = 1; seed <= games; seed += 1) {
    const random = rng(seed);
    let state = game.createChineseCheckersGame(rulesForSeed(seed));
    while (state.status.type === 'playing') {
      report.positions += 1;
      const expected = referenceMoves(state);
      const actual = candidate(state);
      if (expected.join() !== actual.join()) {
        const missing = expected.filter((m) => !actual.includes(m));
        const extra = actual.filter((m) => !expected.includes(m));
        report.mismatch = `seed ${seed} ply ${state.ply} ${game.chineseCheckersPosition(state)}: missing [${missing}] extra [${extra}]`;
        return report;
      }
      const moves = game.getChineseCheckersLegalMoves(state);
      const move = pickMove(state, moves, random);
      if (extraChecks) {
        const path = game.chineseCheckersMovePath(state, move)!;
        assert.equal(path[0], move.from);
        assert.equal(path.at(-1), move.to);
        if (path.length > 2 || !game.chineseCheckersNeighbors(move.from).includes(move.to)) {
          assert.equal(path.length - 1, referenceHopDistance(state, move.from, move.to));
          for (let i = 1; i < path.length; i += 1) {
            const [a, b] = [HOLES[path[i - 1]!]!, HOLES[path[i]!]!];
            const over = at((a.q + b.q) / 2, (a.r + b.r) / 2);
            assert.ok(over >= 0 && over !== move.from && state.board[over] !== null);
            assert.ok(b.id === move.to || state.board[b.id] === null);
          }
        }
        // A random own piece to a random hole outside its moves is refused.
        const own = moves[Math.floor(random() * moves.length)]!.from;
        const target = Math.floor(random() * 121);
        if (!expected.includes(`${HOLES[own]!.name}-${HOLES[target]!.name}`)) {
          assert.notEqual(
            game.chineseCheckersMoveRejection(state, { from: own, to: target }),
            null,
          );
        }
      }
      const result = game.applyChineseCheckersMove(state, move);
      assert.ok(result.ok, `seed ${seed}: ${JSON.stringify(result)}`);
      if (extraChecks && state.ply % 16 === 0) {
        const text = game.chineseCheckersPosition(result.state);
        const parsed = game.parseChineseCheckersPosition(text, state.rules);
        if (parsed.ok) assert.equal(game.chineseCheckersPosition(parsed.state), text);
        else assert.notEqual(result.state.status.type, 'playing');
      }
      state = result.state;
    }
    report.games += 1;
    report.lengths.push(state.ply);
    const status = state.status;
    const key = `${state.rules.piecesPerSide}/${state.rules.winRule}: ${status.reason}`;
    report.results.set(key, (report.results.get(key) ?? 0) + 1);
  }
  return report;
}

const GAMES = Number(process.env.CHINESE_CHECKERS_GAMES ?? 10_000);

test(`kernel move sets match the naive reference at every ply of ${GAMES} seeded games`, (t) => {
  const report = differential(kernelMoves, GAMES, true);
  assert.equal(report.mismatch, undefined);
  assert.equal(report.games, GAMES);
  const sorted = [...report.lengths].sort((a, b) => a - b);
  const quantile = (p: number) => sorted[Math.floor(p * (sorted.length - 1))];
  t.diagnostic(
    `positions ${report.positions}; plies min ${quantile(0)} median ${quantile(0.5)} p90 ${quantile(0.9)} max ${quantile(1)}`,
  );
  t.diagnostic(JSON.stringify(Object.fromEntries([...report.results].sort())));
  // The random games must reach the win rule, not only draws.
  const reasons = [...report.results.keys()].join();
  assert.match(reasons, /home/);
});

// Blind spots, by construction of this check:
// - Whether the origin counts as empty during a chain is unobservable: every
//   hop moves two holes along a line, so a chain only lands on origin + 2x
//   (x a lattice vector) and never stands next to its origin to hop over it.
//   A mutant that leaves the origin occupied passes every test here.
// - Random games never reach a position where neither side can move, nor a
//   pass; the no-move rule is covered only by the hand case above.
// - Builder and reference share the hole table (checked against the cube
//   definition above) and the reading of the rules in the brief.
test('planted failures: the differential check catches broken move generators', (t) => {
  for (const mutant of ['hop-over-empty', 'no-turn', 'no-neutral-transit'] as const) {
    const report = differential((state) => referenceMoves(state, mutant), 200, false);
    assert.ok(report.mismatch, `${mutant} was not caught`);
    t.diagnostic(
      `${mutant}: caught after ${report.positions} positions (${report.mismatch.slice(0, 60)}...)`,
    );
  }
});
