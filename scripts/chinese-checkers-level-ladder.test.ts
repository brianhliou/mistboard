import assert from 'node:assert/strict';
import test from 'node:test';
import {
  eloGap,
  formatLadderRow,
  mergeLadderRows,
  moveTimeSummary,
  parseMatchups,
  parseShard,
  runLadderMatchup,
  wilsonInterval,
} from './chinese-checkers-level-ladder.js';

test('parses level, baseline and trial matchups and refuses the rest', () => {
  assert.deepEqual(parseMatchups('2-1, 1-r, 1-g, x:500:2:30:0.1-3'), [
    { a: 2, b: 1 },
    { a: 1, b: 'random' },
    { a: 1, b: 'greedy' },
    { a: { trial: { nodes: 500, maxDepth: 2, noise: 30, randomShare: 0.1 } }, b: 3 },
  ]);
  assert.throws(() => parseMatchups('9-1'), /Unknown side/);
  assert.throws(() => parseMatchups('2-1-3'), /A-B/);
  assert.throws(() => parseMatchups('x:500:2:30-1'), /Trial side/);
  assert.throws(() => parseMatchups('x:500:2:30:2-1'), /Trial side/);
});

test('a trial side may name another engine evaluation by its short name', () => {
  assert.deepEqual(parseMatchups('x:500:2:30:0:progress-x:500:2:30:0:chain'), [
    {
      a: { trial: { nodes: 500, maxDepth: 2, noise: 30, randomShare: 0 }, engine: 'progress' },
      b: { trial: { nodes: 500, maxDepth: 2, noise: 30, randomShare: 0 }, engine: 'chain' },
    },
  ]);
  assert.throws(() => parseMatchups('x:500:2:30:0:nnue-1'), /Trial evaluation/);
});

test('parses a shard and refuses one out of range', () => {
  assert.deepEqual(parseShard(undefined), { index: 0, count: 1 });
  assert.deepEqual(parseShard('2/4'), { index: 2, count: 4 });
  assert.throws(() => parseShard('4/4'), /--shard/);
  assert.throws(() => parseShard('a/b'), /--shard/);
});

test('move times summarize as median and slowest', () => {
  assert.deepEqual(moveTimeSummary([]), { median: 0, max: 0 });
  assert.deepEqual(moveTimeSummary([5, 1, 3]), { median: 3, max: 5 });
  // An even count takes the lower middle.
  assert.deepEqual(moveTimeSummary([4, 1, 3, 2]), { median: 2, max: 4 });
});

test('Elo gap from a score', () => {
  assert.equal(eloGap(0.5), 0);
  assert.ok(Math.abs(eloGap(0.76) - 200) < 1);
  assert.ok(Math.abs(eloGap(0.24) + 200) < 1);
  assert.equal(eloGap(1), Number.POSITIVE_INFINITY);
  assert.equal(eloGap(0), Number.NEGATIVE_INFINITY);
});

test('Wilson interval brackets the score and stays inside 0..1', () => {
  const [lo, hi] = wilsonInterval(10, 20);
  assert.ok(lo < 0.5 && hi > 0.5);
  assert.ok(Math.abs(0.5 - lo - (hi - 0.5)) < 1e-9);
  const [allLo, allHi] = wilsonInterval(20, 20);
  assert.ok(allLo > 0.8 && allLo < 1);
  assert.ok(allHi > 0.999999 && allHi <= 1);
});

test('a short seeded matchup counts every game and repeats exactly', async () => {
  const one = await runLadderMatchup({ a: 1, b: 'random' }, { games: 2, seed: 7 });
  const two = await runLadderMatchup({ a: 1, b: 'random' }, { games: 2, seed: 7 });
  assert.equal(one.wins + one.losses + one.draws, 2);
  // Wall time and move times vary from run to run; the games do not.
  const games = (row: typeof one) => ({ ...row, seconds: 0, moveMs: null });
  assert.deepEqual(games(one), games(two));
  // The level's moves are timed (about half the plies); the random mover's are not.
  assert.ok(one.moveMs.a.length >= Math.floor(one.totalPlies / 2));
  assert.deepEqual(one.moveMs.b, []);
  assert.match(formatLadderRow(one), /^L1 vs random: \d-\d-\d \(W-L-D\) of 2, score/);
  assert.match(formatLadderRow(one), /move median\/max A [\d.]+\/[\d.]+ms/);
});

test('shards merge into the same tally as one unsharded run', async () => {
  const matchup = { a: 2, b: 1 } as const;
  const whole = await runLadderMatchup(matchup, { games: 4, seed: 11 });
  const [merged] = mergeLadderRows([
    await runLadderMatchup(matchup, { games: 4, seed: 11, shard: { index: 0, count: 2 } }),
    await runLadderMatchup(matchup, { games: 4, seed: 11, shard: { index: 1, count: 2 } }),
  ]);
  assert.ok(merged);
  for (const key of ['games', 'wins', 'losses', 'draws', 'plyCaps', 'totalPlies'] as const) {
    assert.equal(merged[key], whole[key], key);
  }
  assert.equal(merged.moveMs.a.length, whole.moveMs.a.length);
});
