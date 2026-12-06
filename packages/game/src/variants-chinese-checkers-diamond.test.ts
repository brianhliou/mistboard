import assert from 'node:assert/strict';
import test from 'node:test';
import * as game from './index.js';

// The canonical board (#1232, decided 2026-12-02): the side-7 diamond with 10
// pieces a side, all from the kernel defaults.

type Side = game.ChineseCheckersSide;
const HOLES = game.CHINESE_CHECKERS_HOLES;

function hole(name: string): number {
  const id = game.parseChineseCheckersHole(name);
  assert.notEqual(id, null, `invalid fixture hole: ${name}`);
  return id as number;
}
const names = (ids: readonly number[]) => ids.map((id) => HOLES[id]!.name).sort();

function setup(
  red: string[],
  blue: string[],
  turn: Side = 'red',
  rules: Partial<game.ChineseCheckersRules> = {},
) {
  const board: (Side | null)[] = Array(game.CHINESE_CHECKERS_HOLE_COUNT).fill(null);
  for (const name of red) board[hole(name)] = 'red';
  for (const name of blue) board[hole(name)] = 'blue';
  const parsed = game.parseChineseCheckersPosition(
    game.chineseCheckersPosition({ board, turn }),
    rules,
  );
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.state;
}

function play(state: game.ChineseCheckersState, notation: string) {
  const move = game.parseChineseCheckersMove(notation);
  assert.ok(move, `bad notation ${notation}`);
  const result = game.applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `${notation}: ${JSON.stringify(result)}`);
  return result.state;
}

test('the side-7 diamond has 49 holes in 13 rows of 1..7..1', () => {
  assert.equal(game.CHINESE_CHECKERS_HOLE_COUNT, 49);
  assert.equal(game.CHINESE_CHECKERS_ROW_COUNT, 13);
  const widths = new Map<number, number>();
  for (const h of HOLES) widths.set(h.r, (widths.get(h.r) ?? 0) + 1);
  assert.deepEqual([...widths.values()], [1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1]);
  for (const h of HOLES) {
    assert.ok(Math.abs(h.q) <= 3 && Math.abs(h.s) <= 3, h.name);
    assert.equal(game.parseChineseCheckersHole(h.name), h.id);
  }
  assert.equal(new Set(HOLES.map((h) => h.name)).size, 49);
  assert.equal(HOLES[0]!.name, 'g1');
  assert.equal(HOLES[48]!.name, 'a13');
  assert.equal(HOLES[24]!.q, 0);
  assert.equal(HOLES[24]!.r, 0);
  // Point symmetric: id n and 48 - n are mirror images.
  for (const h of HOLES) {
    const m = HOLES[48 - h.id]!;
    assert.deepEqual([m.q, m.r], [-h.q || 0, -h.r || 0]);
  }
  // Tips have 2 neighbours, the middle hole 6.
  assert.equal(game.chineseCheckersNeighbors(0).length, 2);
  assert.equal(game.chineseCheckersNeighbors(24).length, 6);
  // No neutral holes.
  assert.equal(
    HOLES.filter((h) => h.corner !== null && h.corner !== 'south' && h.corner !== 'north').length,
    0,
  );
});

test('homes are the four rows at each tip, 10 holes each, five rows between', () => {
  const red = game.chineseCheckersHomeHoles('red', 10);
  const blue = game.chineseCheckersHomeHoles('blue', 10);
  assert.equal(red.length, 10);
  assert.equal(blue.length, 10);
  assert.ok(red.every((id) => HOLES[id]!.r <= -3));
  assert.ok(blue.every((id) => HOLES[id]!.r >= 3));
  assert.deepEqual(game.chineseCheckersTargetHoles('red', 10), blue);
  assert.deepEqual(names(red), ['d4', 'e3', 'e4', 'f2', 'f3', 'f4', 'g1', 'g2', 'g3', 'g4']);
  const start = game.createChineseCheckersGame();
  assert.equal(start.rules.board, 'diamond');
  assert.equal(start.rules.piecesPerSide, 10);
  assert.equal(game.chineseCheckersPosition(start), 'B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR/R r');
  // Red's front row of four steps forward twice each; three hops from rank 3.
  assert.equal(game.getChineseCheckersLegalMoves(start).length, 8 + 6);
  assert.equal(game.chineseCheckersDistanceToTarget(start, 'red'), 10 * 12 - 20);
});

test('the defaults are the canonical rules: diamond, side 7, 10 pieces', () => {
  assert.deepEqual(game.CHINESE_CHECKERS_DEFAULT_RULES, {
    board: 'diamond',
    diamondSide: 7,
    piecesPerSide: 10,
    mayEndInNeutralCorner: false,
    winRule: 'all-pieces-home',
    noMoveRule: 'loss',
    maxPlies: 400,
    homeDeadlineMove: 50,
  });
  assert.equal(game.isChineseCheckersDefaultBoard(game.CHINESE_CHECKERS_DEFAULT_RULES), true);
  assert.equal(game.isChineseCheckersDefaultBoard({ board: 'diamond', diamondSide: 8 }), false);
  assert.equal(game.isChineseCheckersDefaultBoard({ board: 'star', diamondSide: 7 }), false);
  for (const bad of [
    { board: 'hexagon' as 'diamond' },
    { diamondSide: 4 },
    { diamondSide: 10 },
    { diamondSide: 7.5 },
    // Two 5-row homes leave no row between them on a side-5 diamond.
    { diamondSide: 5, piecesPerSide: 15 as const },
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

/** Plays hole-id moves ("8-12") from the start under `rules`; the state after each. */
function playIds(line: string, rules: Partial<game.ChineseCheckersRules> = {}) {
  let state = game.createChineseCheckersGame(rules);
  const states: game.ChineseCheckersState[] = [];
  for (const move of line.split(' ')) {
    const [from, to] = move.split('-').map(Number) as [number, number];
    const result = game.applyChineseCheckersMove(state, { from, to });
    assert.ok(result.ok, `${move}: ${JSON.stringify(result)}`);
    state = result.state;
    states.push(state);
  }
  return states;
}

test('the default win rule is all pieces home (decided 2026-12-04): no win by a filled corner', () => {
  // Two games the old default ended early: Red fills Blue's corner around
  // Blue's own pieces at ply 5, and Blue fills Red's at ply 14.
  const early = [
    { line: '8-12 43-34 1-17 34-29 12-43', winner: 'red' },
    {
      line: '8-13 42-37 13-19 37-31 6-8 45-14 19-13 31-24 8-6 48-36 13-18 40-17 5-8 14-5',
      winner: 'blue',
    },
  ] as const;
  for (const { line, winner } of early) {
    const plies = line.split(' ').length;
    const old = playIds(line, { winRule: 'filled-target' });
    assert.deepEqual(old.at(-1)!.status, { type: 'finished', winner, reason: 'home' });
    assert.ok(
      old.slice(0, -1).every((s) => s.status.type === 'playing'),
      'the old rule ends it only on the last move',
    );
    const now = playIds(line);
    assert.equal(now.length, plies);
    assert.ok(
      now.every((s) => s.status.type === 'playing'),
      `${line}: still playing under the default`,
    );
    assert.ok(game.getChineseCheckersLegalMoves(now.at(-1)!).length > 0);
  }
});

test('served rules without a win rule are read as filled-target, the rule they were played under', () => {
  assert.equal(
    game.chineseCheckersRulesAsServed({ homeDeadlineMove: 50 }).winRule,
    'filled-target',
  );
  assert.equal(game.chineseCheckersRulesAsServed(undefined).winRule, 'filled-target');
  assert.equal(
    game.chineseCheckersRulesAsServed({ homeDeadlineMove: 50, winRule: 'all-pieces-home' }).winRule,
    'all-pieces-home',
  );
  assert.throws(() =>
    game.chineseCheckersRulesAsServed({
      winRule: 'most-pieces-home' as game.ChineseCheckersRules['winRule'],
    }),
  );
});

test('all ten in the target wins; nine with the tenth outside does not', () => {
  const target = names(game.chineseCheckersTargetHoles('red', 10));
  const apex = 'a13';
  assert.ok(target.includes(apex));
  // Nine in the target, the tenth one step from its last empty hole.
  const nine = target.filter((n) => n !== 'd10');
  const state = setup([...nine, 'd9'], ['g6', 'f6'], 'red');
  const won = play(state, 'd9-d10');
  assert.deepEqual(won.status, { type: 'finished', winner: 'red', reason: 'home' });
  assert.equal(game.chineseCheckersPiecesHome(won, 'red'), 10);
  // A target filled with Blue's help is not a win: nine Red pieces and one
  // Blue piece fill every hole.
  const shared = setup([...nine, 'd8'], ['d9', 'g6'], 'blue');
  const filled = play(shared, 'd9-d10');
  assert.deepEqual(filled.status, { type: 'playing' });
  assert.equal(game.chineseCheckersPiecesHome(filled, 'red'), 9);
  // The same move under the old rule ends the game for Red.
  const old = setup([...nine, 'd8'], ['d9', 'g6'], 'blue', { winRule: 'filled-target' });
  assert.deepEqual(play(old, 'd9-d10').status, { type: 'finished', winner: 'red', reason: 'home' });
});

test('shape, side and count stay kernel parameters, each with its own hole names', () => {
  const fifteen = game.createChineseCheckersGame({ piecesPerSide: 15 });
  assert.equal(
    game.chineseCheckersPosition(fifteen),
    'B/BB/BBB/BBBB/BBBBB/6/7/6/RRRRR/RRRR/RRR/RR/R r',
  );
  const eight = { board: 'diamond', diamondSide: 8 } as const;
  const big = game.createChineseCheckersGame(eight);
  assert.equal(big.board.length, 64);
  assert.equal(game.chineseCheckersBoardHoles(eight).length, 64);
  assert.equal(game.chineseCheckersPosition(big), 'B/BB/BBB/BBBB/5/6/7/8/7/6/5/RRRR/RRR/RR/R r');
  assert.equal(game.getChineseCheckersLegalMoves(big).length, 8 + 6);
  const star = { board: 'star', diamondSide: 7 } as const;
  const classic = game.createChineseCheckersGame(star);
  assert.equal(classic.board.length, 121);
  assert.equal(game.parseChineseCheckersHole('m1', star), 0);
  // A name means a hole only on its own board: m1 is off the diamond.
  assert.equal(game.parseChineseCheckersHole('m1'), null);
  assert.equal(game.chineseCheckersHoleName(0), 'g1');
  assert.equal(game.chineseCheckersHoleName(48), 'a13');
});

test('a step goes to any adjacent empty hole; an edge hole has fewer', () => {
  const state = setup(['d7'], ['a13']);
  assert.equal(HOLES[hole('d7')]!.q, 0);
  assert.equal(game.getChineseCheckersDestinations(state, hole('d7')).length, 6);
  const next = play(state, 'd7-d8');
  assert.equal(next.board[hole('d8')], 'red');
  assert.equal(next.turn, 'blue');
  // g1, the south tip, has two neighbours.
  const tip = setup(['g1'], ['a13']);
  assert.deepEqual(names(game.getChineseCheckersDestinations(tip, hole('g1'))), ['f2', 'g2']);
});

test('a hop chain turns and stops after any hop, and stays on the diamond', () => {
  // Red d7 hops north over d8 to d9, then over c10 to b11 (the NW line).
  const state = setup(['d7'], ['d8', 'c10', 'a13']);
  const dests = names(game.getChineseCheckersDestinations(state, hole('d7')));
  assert.ok(dests.includes('d9'), dests.join(','));
  assert.ok(dests.includes('b11'), dests.join(','));
  const path = game.chineseCheckersMovePath(state, { from: hole('d7'), to: hole('b11') });
  assert.deepEqual(
    path?.map((id) => HOLES[id]!.name),
    ['d7', 'd9', 'b11'],
  );
  const after = play(state, 'd7-b11');
  assert.equal(after.board[hole('b11')], 'red');
  assert.equal(after.board[hole('d7')], null);
  // Off the edge: a piece on the west edge cannot hop out of the board.
  const edge = setup(['a7'], ['a8', 'a13']);
  for (const id of game.getChineseCheckersDestinations(edge, hole('a7'))) {
    assert.ok(id >= 0 && id < 49);
  }
});

test('filled-target, kept as a kernel parameter: a blocker in the target does not stop the win', () => {
  const blue = game.chineseCheckersHomeHoles('blue', 10).map((id) => HOLES[id]!.name);
  // Red holds nine target holes, Blue holds one more target hole and pieces
  // elsewhere; Red's tenth piece steps into the last empty target hole.
  const empty = blue.find((name) => name === 'd10')!;
  assert.ok(empty);
  const redIn = blue.filter((name) => name !== empty && name !== 'a10');
  const filledTarget = { winRule: 'filled-target' } as const;
  const state = setup([...redIn, 'd9'], ['a10', 'g1', 'f2', 'g2', 'e3'], 'red', filledTarget);
  const won = play(state, 'd9-d10');
  assert.deepEqual(won.status, { type: 'finished', winner: 'red', reason: 'home' });
  assert.equal(game.chineseCheckersPiecesHome(won, 'red'), 9);
  // Under the default the blocker stops it: one of Red's ten is still out.
  const blocked = setup([...redIn, 'd9', 'g7'], ['a10', 'g1', 'f2', 'g2', 'e3']);
  assert.deepEqual(play(blocked, 'd9-d10').status, { type: 'playing' });
});
