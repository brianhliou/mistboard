// Go bot (#1231, slice 2): legality, determinism, planted tactics at level 8,
// passing, dead stones and seki, and a planted broken playout policy that
// must lose to the real one. MISTBOARD_GO_BOT_SCALE multiplies the seeded
// position counts and the broken-policy match length (default about 40 s).

import assert from 'node:assert/strict';
import test from 'node:test';
import { goBotPlayer, goRandomPlayer, runGoMatch, wilsonInterval } from './go-bot-match.js';
import { GoPlayoutBoard, GoRng } from './go-playout-board.js';
import * as game from './index.js';

const SCALE = Math.max(0, Number(process.env.MISTBOARD_GO_BOT_SCALE ?? '1') || 1);

function position(rows: string[], turn: 'b' | 'w', passes = 0, komi = 7.5): game.GoState {
  const parsed = game.parseGoPosition(`${rows.join('/')} ${turn} ${passes} 0,0 ${komi}`);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

function pt(name: string, size: game.GoBoardSize = 9): number {
  const point = game.parseGoPoint(name, size);
  if (point === null) throw new Error(name);
  return point;
}

function name(move: game.GoMove, size: game.GoBoardSize = 9): string {
  return game.formatGoMove(move, size);
}

/** Random play (never filling one's own eye) for `plies` plies. */
function randomPosition(size: game.GoBoardSize, seed: number, plies: number): game.GoState {
  const rng = new GoRng(seed);
  let state = game.createGoState({ size });
  for (let i = 0; i < plies && state.phase === 'play'; i += 1) {
    const board = GoPlayoutBoard.fromState(state);
    const me = state.turn === 'black' ? 1 : 2;
    const choices = game
      .getGoLegalPoints(state)
      .filter((p) => !board.isEyeish(board.geo.toPad[p], me));
    const move: game.GoMove =
      choices.length === 0 || (state.consecutivePasses === 0 && rng.next() < 0.02)
        ? { type: 'pass' }
        : { type: 'place', point: choices[rng.int(choices.length)] };
    const played = game.playGoMove(state, move);
    assert.ok(played.ok);
    if (played.state.phase !== 'play') break;
    state = played.state;
  }
  return state;
}

function assertLegal(state: game.GoState, decision: game.GoBotDecision, label: string): void {
  if (decision.move.type === 'pass') return;
  const check = game.checkGoMove(state, decision.move);
  assert.ok(
    check.ok,
    `${label}: illegal ${name(decision.move, state.size)} (${!check.ok && check.reason})`,
  );
}

// ---- Legality ----

test('the bot never plays an illegal move on 9x9, 13x13 or 19x19', () => {
  const sizes: [game.GoBoardSize, number][] = [
    [9, 60],
    [13, 16],
    [19, 8],
  ];
  for (const [size, count] of sizes) {
    for (let i = 0; i < Math.round(count * SCALE); i += 1) {
      const plies = (i * 37) % (size * size * 2);
      const state = randomPosition(size, size * 7919 + i, plies);
      const level = game.GO_BOT_LEVELS[i % 8];
      const decision = game.chooseGoMove(state, {
        level,
        seed: i,
        maxPlayouts: size === 9 ? 200 : 60,
      });
      assertLegal(state, decision, `size ${size} position ${i} level ${level}`);
      for (const move of decision.info.pv)
        assert.ok(move.type === 'pass' || move.point < size * size);
    }
  }
});

test('the bot never retakes a ko or repeats a whole-board position', () => {
  // Collect positions where the kernel refuses a point for superko, simple
  // ko or longer, from seeded random games; every level must stay legal there.
  const found: game.GoState[] = [];
  for (let seed = 0; seed < 400 && found.length < 12; seed += 1) {
    const rng = new GoRng(31 * seed + 5);
    let state = game.createGoState({ size: 9 });
    for (let ply = 0; ply < 300 && state.phase === 'play'; ply += 1) {
      const board = GoPlayoutBoard.fromState(state);
      const me = state.turn === 'black' ? 1 : 2;
      const legal = new Set(game.getGoLegalPoints(state));
      // A point the board's stones allow and the kernel refuses is a superko point.
      let refused = false;
      for (let p = 0; p < 81 && !refused; p += 1) {
        refused =
          !legal.has(p) &&
          board.cells[board.geo.toPad[p]] === 0 &&
          !board.isSuicide(board.geo.toPad[p], me);
      }
      if (refused) found.push(state);
      const choices = [...legal].filter((p) => !board.isEyeish(board.geo.toPad[p], me));
      const move: game.GoMove =
        choices.length === 0
          ? { type: 'pass' }
          : { type: 'place', point: choices[rng.int(choices.length)] };
      const played = game.playGoMove(state, move);
      assert.ok(played.ok);
      state = played.state;
    }
  }
  assert.ok(found.length >= 6, `only ${found.length} superko positions found`);
  for (const [i, state] of found.entries()) {
    for (const level of [1, 4, 8] as const) {
      const decision = game.chooseGoMove(state, { level, seed: i * 8 + level, maxPlayouts: 300 });
      assertLegal(state, decision, `superko position ${i} level ${level}`);
    }
  }
});

test('the bot refuses to move outside the play phase', () => {
  let state = game.createGoState({ size: 9 });
  for (let i = 0; i < 2; i += 1) {
    const played = game.playGoMove(state, { type: 'pass' });
    assert.ok(played.ok);
    state = played.state;
  }
  assert.equal(state.phase, 'scoring');
  assert.throws(() => game.chooseGoMove(state, { level: 3, seed: 1 }));
});

// ---- Determinism ----

test('the same seed and budget give the same move, line and win rate', () => {
  for (const [size, plies] of [
    [9, 20],
    [19, 60],
  ] as const) {
    const state = randomPosition(size, 424242, plies);
    for (const level of [2, 6] as const) {
      const a = game.chooseGoMove(state, { level, seed: 99, maxPlayouts: 400 });
      const b = game.chooseGoMove(state, { level, seed: 99, maxPlayouts: 400 });
      assert.deepEqual(a.move, b.move);
      assert.deepEqual(a.info.pv, b.info.pv);
      assert.equal(a.info.winRate, b.info.winRate);
      assert.equal(a.info.playouts, b.info.playouts);
    }
  }
});

test('the searching levels do not pass in the opening', () => {
  let state = game.createGoState({ size: 9 });
  for (let ply = 0; ply < 6; ply += 1) {
    const decision = game.chooseGoMove(state, { level: 7, seed: ply, maxPlayouts: 500 });
    assert.equal(decision.move.type, 'place', `ply ${ply}`);
    const played = game.playGoMove(state, decision.move);
    assert.ok(played.ok);
    state = played.state;
  }
});

test('a time cap stops a search early', () => {
  const state = game.createGoState({ size: 9 });
  const decision = game.chooseGoMove(state, { level: 8, seed: 1, timeMs: 30 });
  assert.ok(decision.info.playouts < game.goBotLevelPlayouts(8, 9));
  assert.ok(decision.info.elapsedMs < 1000);
});

test('budgets scale down by board area', () => {
  assert.equal(game.goBotLevelPlayouts(8, 9), 16000);
  assert.ok(game.goBotLevelPlayouts(8, 19) < game.goBotLevelPlayouts(8, 13));
  assert.ok(game.goBotLevelPlayouts(1, 19) >= 1);
});

test('each level searches more than the one below, and none plays a random stone', () => {
  const state = randomPosition(9, 12, 24);
  let below = 0;
  for (const level of game.GO_BOT_LEVELS) {
    const playouts = game.goBotLevelPlayouts(level, 9);
    assert.ok(playouts > below, `level ${level}`);
    below = playouts;
  }
  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    for (let seed = 0; seed < 40; seed += 1) {
      const { info } = game.chooseGoMove(state, { level, seed, maxPlayouts: 8 });
      assert.equal(info.reason, 'search', `level ${level} seed ${seed}`);
    }
  }
});

// ---- Planted tactics at level 8 ----

// A white chain A5-E5 with its only liberty at F5. Capturing wins for Black;
// connecting at F5 to the white wall wins for White (komi 20.5 sits between
// the two margins: 27 after the capture, 15 after the connection).
const CHAIN = ['5BW2', '5BW2', '5BW2', 'BBBBBBW2', 'WWWWW1W2', 'BBBBBBW2', '5BW2', '5BW2', '5BW2'];

test('level 8 captures a group in atari when the capture decides the game', () => {
  const decision = game.chooseGoMove(position(CHAIN, 'b', 0, 20.5), { level: 8, seed: 11 });
  assert.equal(name(decision.move), 'F5');
  assert.ok(decision.info.winRate > 0.5);
  // Also right after White passes: the estimate must not count the chain dead.
  const afterPass = game.chooseGoMove(position(CHAIN, 'b', 1, 20.5), { level: 8, seed: 12 });
  assert.equal(name(afterPass.move), 'F5');
});

test('level 8 saves its own group in atari', () => {
  const decision = game.chooseGoMove(position(CHAIN, 'w', 0, 20.5), { level: 8, seed: 13 });
  assert.equal(name(decision.move), 'F5');
});

// Seki in the top-left: Black A9 A8 A7 and White C9 C8 C7 B7 share the two
// liberties B9 and B8 and have no others; filling either is self-atari. The
// outer Black group (D column, row 5, G column) and the outer White group
// (A6 A5, row 4, E1-E3) each have two separate eye spaces.
const SEKI = [
  'B1WB2B2',
  'B1WB2B2',
  'BWWB2B2',
  'WBBB2B2',
  'WBBBBBBBB',
  'WWWWWWWWW',
  '4W4',
  '4W4',
  '4W4',
];

test('level 8 never fills a shared liberty of a seki (self-atari of a large group)', () => {
  for (const turn of ['b', 'w'] as const) {
    for (const seed of [21, 22]) {
      const state = position(SEKI, turn);
      const decision = game.chooseGoMove(state, { level: 8, seed });
      assert.notEqual(name(decision.move), 'B9', `${turn} seed ${seed}`);
      assert.notEqual(name(decision.move), 'B8', `${turn} seed ${seed}`);
    }
  }
});

// Black wall on E with A5-D5, White wall on F with G5-I5: two eye spaces per
// side. Dead White stones B8 B7 in Black's area and a dead Black stone H3 in
// White's. Black 45 against White 36 + 7.5.
const FINISHED = [
  '4BW3',
  '1W2BW3',
  '1W2BW3',
  '4BW3',
  'BBBBBWWWW',
  '4BW3',
  '4BW1B1',
  '4BW3',
  '4BW3',
];

// The same borders with no stones left inside either area.
const CLEAN = ['4BW3', '4BW3', '4BW3', '4BW3', 'BBBBBWWWW', '4BW3', '4BW3', '4BW3', '4BW3'];

test('level 8 passes in a finished position it wins', () => {
  // White has passed: Black wins the count after removing the dead stones.
  for (const seed of [31, 32]) {
    const afterPass = game.chooseGoMove(position(FINISHED, 'b', 1), { level: 8, seed });
    assert.deepEqual(afterPass.move, { type: 'pass' });
    assert.equal(afterPass.info.reason, 'opponent-passed-ahead');
  }
  // Nobody has passed and nothing is left to play: pass first.
  for (const seed of [33, 34]) {
    const settled = game.chooseGoMove(position(CLEAN, 'b', 0), { level: 8, seed });
    assert.deepEqual(settled.move, { type: 'pass' });
    assert.equal(settled.info.reason, 'settled');
    assert.ok(settled.info.winRate > 0.5);
  }
});

test('the shallow levels pass when the game is over, and not while it is open', () => {
  // A search of 4 playouts reads ownership separately before it may pass.
  for (const level of [1, 2] as const) {
    for (let seed = 0; seed < 10; seed += 1) {
      const label = `level ${level} seed ${seed}`;
      const settled = game.chooseGoMove(position(CLEAN, 'b', 0), { level, seed });
      assert.equal(settled.info.reason, 'settled', label);
      const losing = game.chooseGoMove(position(CLEAN, 'w', 1), { level, seed });
      assert.deepEqual(losing.move, { type: 'pass' }, label);
      for (const plies of [0, 6, 20]) {
        const open = game.chooseGoMove(randomPosition(9, seed, plies), { level, seed });
        assert.equal(open.move.type, 'place', `${label} after ${plies} plies`);
      }
    }
  }
});

test('the losing side does not pass just because the opponent did', () => {
  // White to move after Black passed: White loses the count, so no pass.
  const decision = game.chooseGoMove(position(FINISHED, 'w', 1), {
    level: 8,
    seed: 33,
    maxPlayouts: 2000,
  });
  assert.notEqual(decision.info.reason, 'opponent-passed-ahead');
});

// ---- Dead stones ----

test('the dead-stone estimate finds obviously dead groups on both sides', () => {
  const dead = game.estimateGoDeadStones(position(FINISHED, 'b'), { seed: 5 });
  assert.deepEqual(
    dead,
    [pt('H3'), pt('B7'), pt('B8')].sort((a, b) => a - b),
  );
  const score = game.scoreGo(position(FINISHED, 'b'), dead);
  assert.ok(score.ok);
  assert.equal(score.score.black, 45);
  assert.equal(score.score.white, 36);
});

test('the dead-stone estimate leaves seki stones alive', () => {
  for (const seed of [1, 2, 3]) {
    assert.deepEqual(game.estimateGoDeadStones(position(SEKI, 'b'), { seed }), [], `seed ${seed}`);
    assert.deepEqual(game.estimateGoDeadStones(position(SEKI, 'w'), { seed }), [], `seed ${seed}`);
  }
  const estimate = game.estimateGoOwnership(position(SEKI, 'b'), { seed: 4 });
  // The shared liberties stay neutral.
  assert.ok(Math.abs(estimate.ownership[pt('B9')]) < 0.5);
  assert.ok(Math.abs(estimate.ownership[pt('B8')]) < 0.5);
});

test('the dead-stone estimate is deterministic for a seed', () => {
  const state = randomPosition(9, 77, 70);
  assert.deepEqual(
    game.estimateGoOwnership(state, { seed: 8 }).ownership,
    game.estimateGoOwnership(state, { seed: 8 }).ownership,
  );
});

// ---- Planted broken policy ----

// The planted mutant: playouts that fill their own eyes and play uniformly
// (no atari tactics, no shapes, self-atari allowed). Measured on the slice-2
// calibration: the real policy won 24 of 24 at 300 playouts. Eye filling alone
// (tactics kept) is a weaker mutant: 20 of 24, too close for a short test.
const BROKEN_POLICY = { avoidOwnEyes: false, tactics: 0, patterns: 0, selfAtariReject: 0 };

test('a bot whose playouts fill their own eyes loses to the real one', () => {
  const games = Math.max(8, Math.round(8 * SCALE));
  const real = goBotPlayer(8, { maxPlayouts: 300 });
  const broken = goBotPlayer(8, { maxPlayouts: 300, salt: 0x51ed, playoutPolicy: BROKEN_POLICY });
  const result = runGoMatch(real, broken, { size: 9, games, seed: 2026, arbiterPlayouts: 300 });
  const [low] = wilsonInterval(result.aScore, games);
  assert.ok(
    result.aScore >= games - 1,
    `real policy scored ${result.aScore}/${games} (95% low ${low.toFixed(2)})`,
  );
});

// ---- Ladder (opt-in) ----

// MISTBOARD_GO_BOT_MATCH=<games> plays every level against uniform random
// play and against the level below on 9x9, komi 7.5, and prints each match's
// score with a Wilson 95% interval. Sequential: 60 games per pairing is over
// an hour on one core. The slice-2 report ran the same games in shards.
const MATCH_GAMES = Number(process.env.MISTBOARD_GO_BOT_MATCH ?? '0') || 0;

test('ladder matches', { skip: MATCH_GAMES === 0 }, () => {
  for (const level of game.GO_BOT_LEVELS) {
    const opponents: [string, ReturnType<typeof goBotPlayer>][] = [['random', goRandomPlayer()]];
    if (level > 1)
      opponents.push([
        `L${level - 1}`,
        goBotPlayer((level - 1) as game.GoBotLevel, { salt: 0x2222 }),
      ]);
    for (const [label, opponent] of opponents) {
      const result = runGoMatch(goBotPlayer(level, { salt: 0x1111 }), opponent, {
        size: 9,
        komi: 7.5,
        games: MATCH_GAMES,
        seed: 1231,
      });
      const [low, high] = wilsonInterval(result.aScore, MATCH_GAMES);
      console.log(
        `L${level} vs ${label}: ${result.aScore}/${MATCH_GAMES} (${(low * 100).toFixed(0)}-${(high * 100).toFixed(0)}%)`,
      );
    }
  }
});
