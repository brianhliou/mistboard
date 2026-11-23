import assert from 'node:assert/strict';
import test from 'node:test';
import {
  eloGap,
  formatLadderRow,
  parseMatchups,
  runLadderMatchup,
  wilsonInterval,
} from './chinese-checkers-level-ladder.js';

test('parses level and random matchups and refuses the rest', () => {
  assert.deepEqual(parseMatchups('2-1, 1-r'), [
    { a: 2, b: 1 },
    { a: 1, b: 'random' },
  ]);
  assert.throws(() => parseMatchups('9-1'), /Unknown side/);
  assert.throws(() => parseMatchups('2-1-3'), /A-B/);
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

test('a short seeded matchup counts every game and repeats exactly', () => {
  const one = runLadderMatchup({ a: 1, b: 'random' }, { games: 2, seed: 7 });
  const two = runLadderMatchup({ a: 1, b: 'random' }, { games: 2, seed: 7 });
  assert.equal(one.wins + one.losses + one.draws, 2);
  assert.deepEqual({ ...one, seconds: 0 }, { ...two, seconds: 0 });
  assert.match(formatLadderRow(one), /^L1 vs random: \d-\d-\d \(W-L-D\) of 2, score/);
});
