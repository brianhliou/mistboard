import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHINESE_CHECKERS_ENGINE_TABLE,
  CHINESE_CHECKERS_ENGINES,
  type ChineseCheckersEngine,
  type ChineseCheckersMove,
  chineseCheckersEngines,
  createChineseCheckersEngineRegistry,
} from '../packages/game/src/chinese-checkers-engine-registry.js';
import {
  CHINESE_CHECKERS_HOLES,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
} from '../packages/game/src/variants-chinese-checkers.js';
import {
  formatEngineMatch,
  main,
  parseMatchSide,
  runEngineMatch,
} from './chinese-checkers-engine-match.js';

const rank = (id: number) => CHINESE_CHECKERS_HOLES[id]!.r;
let toyMoves = 0;

/** A toy engine, registered only here: the first legal move toward its target,
 * else the first legal move. Async, like an engine behind a process would be. */
const toyForward: ChineseCheckersEngine = {
  id: 'toy-forward',
  version: 'test',
  async chooseMove(state, options) {
    const legal = getChineseCheckersLegalMoves(state);
    if (legal.length === 0) return null;
    const ahead = (m: ChineseCheckersMove) =>
      state.turn === 'red' ? rank(m.to) > rank(m.from) : rank(m.to) < rank(m.from);
    const move = legal.find(ahead) ?? legal[0]!;
    toyMoves += 1;
    return {
      move,
      notation: formatChineseCheckersMove(move),
      info: {
        engineId: 'toy-forward',
        engineVersion: 'test',
        level: options.level,
        mode: 'forward',
        depth: 0,
        nodes: 0,
        score: null,
        elapsedMs: 0,
      },
    };
  },
};

// Level 1 switched to the toy by its table entry alone, as a real swap would be.
const registry = createChineseCheckersEngineRegistry([...CHINESE_CHECKERS_ENGINES, toyForward], {
  ...CHINESE_CHECKERS_ENGINE_TABLE,
  levels: { ...CHINESE_CHECKERS_ENGINE_TABLE.levels, 1: 'toy-forward' },
});

test('sides parse as id:level, id (level 8) or a bare level through the table', () => {
  assert.deepEqual(parseMatchSide('cc-alphabeta:3', registry), {
    engineId: 'cc-alphabeta',
    level: 3,
  });
  assert.deepEqual(parseMatchSide('cc-alphabeta', registry), {
    engineId: 'cc-alphabeta',
    level: 8,
  });
  assert.deepEqual(parseMatchSide('1', registry), { engineId: 'toy-forward', level: 1 });
  assert.deepEqual(parseMatchSide('1', chineseCheckersEngines), {
    engineId: 'cc-alphabeta-progress',
    level: 1,
  });
  assert.throws(
    () => parseMatchSide('cc-nope:4', registry),
    /Unknown Chinese checkers engine cc-nope/,
  );
  assert.throws(() => parseMatchSide('toy-forward', chineseCheckersEngines), /Unknown/);
  assert.throws(() => parseMatchSide('cc-alphabeta:9', registry), /Level is 1-8/);
  assert.throws(() => parseMatchSide('9', registry), /Level is 1-8/);
});

test('the toy engine, swapped in at level 1, plays legal games and loses to level 8', async () => {
  toyMoves = 0;
  const result = await runEngineMatch({
    registry,
    a: parseMatchSide('8', registry),
    b: parseMatchSide('1', registry),
    games: 6,
    nodes: 4_000,
    seed: 1232,
  });
  // Every move went through the kernel (an illegal one throws), and the toy moved.
  assert.ok(toyMoves > 10);
  assert.equal(result.a, 'cc-alphabeta-progress:8');
  assert.equal(result.b, 'toy-forward:1');
  assert.deepEqual(result.seats.red, { wins: 3, losses: 0, draws: 0 });
  assert.deepEqual(result.seats.blue, { wins: 3, losses: 0, draws: 0 });
  assert.deepEqual(result.total, { wins: 6, losses: 0, draws: 0 });
  assert.equal(result.score, 1);
  assert.equal(result.elo, Number.POSITIVE_INFINITY);
  // Six wins of six: the whole 95% interval is above an even score.
  assert.ok(result.interval[0] > 0.5 && result.eloInterval[0] > 0);
});

test('a match repeats exactly for fixed arguments, seats alternating', async () => {
  const options = {
    a: parseMatchSide('cc-alphabeta:4', chineseCheckersEngines),
    b: parseMatchSide('cc-alphabeta:3', chineseCheckersEngines),
    games: 4,
    nodes: 1_500,
    seed: 7,
  };
  const one = await runEngineMatch(options);
  const two = await runEngineMatch(options);
  const strip = (r: typeof one) => ({ ...r, seconds: 0 });
  assert.deepEqual(strip(two), strip(one));
  const seatGames = (t: { wins: number; losses: number; draws: number }) =>
    t.wins + t.losses + t.draws;
  assert.equal(seatGames(one.seats.red), 2);
  assert.equal(seatGames(one.seats.blue), 2);
  assert.match(
    formatEngineMatch(one),
    /^cc-alphabeta:4 vs cc-alphabeta:3, 4 games, nodes 1500, seed 7: A as Red \d+-\d+-\d+, A as Blue \d+-\d+-\d+, total \d+-\d+-\d+ \(W-L-D\), score \d+% \[95% \d+%-\d+%\], Elo /,
  );
});

test('main parses the arguments and rejects bad ones', async () => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => lines.push(line);
  try {
    const result = await main(
      ['--a', '8', '--b', '1', '--games', '2', '--nodes', '2000', '--seed', '3'],
      registry,
    );
    assert.equal(result.games, 2);
  } finally {
    console.log = log;
  }
  assert.equal(lines.length, 1);
  assert.match(
    lines[0]!,
    /^cc-alphabeta-progress:8 vs toy-forward:1, 2 games, nodes 2000, seed 3: /,
  );
  await assert.rejects(main(['--a', 'cc-alphabeta']), /--a and --b are required/);
  await assert.rejects(main(['--a', '1', '--b', '2', '--nodes', '0']), /--nodes/);
  await assert.rejects(main(['--a', 'cc-nope', '--b', '2', '--games', '1']), /Unknown/);
  await assert.rejects(main(['--a', '1', '--b', '2', '--time-ms', '0']), /--time-ms/);
  await assert.rejects(
    main(['--a', '1', '--b', '2', '--time-ms', '5', '--nodes', '100']),
    /exclusive/,
  );
});

test('a match on time per move reports the time, not a node budget, and counts distinct games', async () => {
  const result = await runEngineMatch({
    a: parseMatchSide('cc-alphabeta-chain:4', chineseCheckersEngines),
    b: parseMatchSide('cc-alphabeta:4', chineseCheckersEngines),
    games: 2,
    timeMs: 5,
    seed: 11,
  });
  assert.equal(result.timeMs, 5);
  assert.equal(result.nodes, null);
  assert.ok(result.distinctGames >= 0 && result.distinctGames <= 2);
  assert.ok(result.repetitions >= 0 && result.repetitions <= 2);
  assert.match(
    formatEngineMatch(result),
    /^cc-alphabeta-chain:4 vs cc-alphabeta:4, 2 games, 5 ms a move, seed 11: .*repetitions \d+, distinct \d+\/2/,
  );
});
