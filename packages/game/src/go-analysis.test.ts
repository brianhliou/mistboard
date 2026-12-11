import assert from 'node:assert/strict';
import test from 'node:test';
import { accuracyPercent, winPercent } from './analysis.js';
import {
  GO_POINTS_LOST_THRESHOLDS,
  goMoveJudgment,
  goPointsAccuracy,
  goPointsLost,
  goWinrateToCp,
  isGoAnalysisEngine,
} from './go-analysis.js';

test('Go grades at 2 / 5 / 10 points lost and not below', () => {
  assert.deepEqual(GO_POINTS_LOST_THRESHOLDS, { inaccuracy: 2, mistake: 5, blunder: 10 });
  assert.equal(goMoveJudgment(0), null);
  assert.equal(goMoveJudgment(1.99), null);
  assert.equal(goMoveJudgment(2), 'inaccuracy');
  assert.equal(goMoveJudgment(4.9), 'inaccuracy');
  assert.equal(goMoveJudgment(5), 'mistake');
  assert.equal(goMoveJudgment(9.9), 'mistake');
  assert.equal(goMoveJudgment(10), 'blunder');
  assert.equal(goMoveJudgment(40), 'blunder');
  assert.equal(goMoveJudgment(Number.NaN), null);
});

test('points lost score the same accuracy as a win chance drop of the same grade', () => {
  assert.equal(goPointsAccuracy(0), 100);
  assert.equal(goPointsAccuracy(2), accuracyPercent(100, 95));
  assert.equal(goPointsAccuracy(5), accuracyPercent(100, 90));
  assert.equal(goPointsAccuracy(10), accuracyPercent(100, 85));
  let previous = 100;
  for (let lost = 0.5; lost <= 162; lost += 0.5) {
    const accuracy = goPointsAccuracy(lost);
    assert.ok(accuracy <= previous && accuracy >= 0, `${lost} points`);
    previous = accuracy;
  }
});

test('Go points lost are measured from the mover side, never negative', () => {
  // Black (first seat) leads by 3, then by -9 after its move: lost 12.
  assert.equal(goPointsLost(3, -9, true), 12);
  // White moves with Black at +1; Black is +8 after: White lost 7.
  assert.equal(goPointsLost(1, 8, false), 7);
  // A move that gained on the previous estimate lost nothing.
  assert.equal(goPointsLost(1, 4, true), 0);
  assert.equal(goPointsLost(4, 1, false), 0);
});

test('a Go winrate is stored as linear cp that winPercent reads back', () => {
  assert.equal(isGoAnalysisEngine('katago-go9-analysis@b10c128'), true);
  assert.equal(isGoAnalysisEngine('pikafish'), false);
  assert.equal(isGoAnalysisEngine(undefined), false);
  for (const winrate of [0, 0.123, 0.5, 0.87, 1]) {
    const cp = goWinrateToCp(winrate);
    const read = winPercent(cp, null, 'katago-go9-analysis@b10c128');
    assert.ok(Math.abs(read - winrate * 100) < 0.5, `${winrate} read back as ${read}`);
  }
  assert.equal(goWinrateToCp(1.4), 1000);
  assert.equal(goWinrateToCp(-0.2), -1000);
});
