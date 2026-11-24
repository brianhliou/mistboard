import { describe, expect, it } from 'vitest';
import { winPercent } from './analysis.js';
import {
  GO_POINTS_LOST_THRESHOLDS,
  goMoveJudgment,
  goPointsLost,
  goWinrateToCp,
  isGoAnalysisEngine,
} from './go-analysis.js';

describe('Go move grades by points lost', () => {
  it('grades at 2 / 5 / 10 points and not below', () => {
    expect(GO_POINTS_LOST_THRESHOLDS).toEqual({ inaccuracy: 2, mistake: 5, blunder: 10 });
    expect(goMoveJudgment(0)).toBeNull();
    expect(goMoveJudgment(1.99)).toBeNull();
    expect(goMoveJudgment(2)).toBe('inaccuracy');
    expect(goMoveJudgment(4.9)).toBe('inaccuracy');
    expect(goMoveJudgment(5)).toBe('mistake');
    expect(goMoveJudgment(9.9)).toBe('mistake');
    expect(goMoveJudgment(10)).toBe('blunder');
    expect(goMoveJudgment(40)).toBe('blunder');
    expect(goMoveJudgment(Number.NaN)).toBeNull();
  });

  it('measures the loss from the mover side, never negative', () => {
    // Black (first seat) leads by 3, then by -9 after its move: lost 12.
    expect(goPointsLost(3, -9, true)).toBe(12);
    // White moves with Black at +1; Black is +8 after: White lost 7.
    expect(goPointsLost(1, 8, false)).toBe(7);
    // A move that gained on the previous estimate lost nothing.
    expect(goPointsLost(1, 4, true)).toBe(0);
    expect(goPointsLost(4, 1, false)).toBe(0);
  });

  it('stores the winrate as linear cp that winPercent reads back', () => {
    expect(isGoAnalysisEngine('katago-go9-analysis@b10c128')).toBe(true);
    expect(isGoAnalysisEngine('pikafish')).toBe(false);
    expect(isGoAnalysisEngine(undefined)).toBe(false);
    for (const winrate of [0, 0.123, 0.5, 0.87, 1]) {
      const cp = goWinrateToCp(winrate);
      expect(winPercent(cp, null, 'katago-go9-analysis@b10c128')).toBeCloseTo(winrate * 100, 0);
    }
    expect(goWinrateToCp(1.4)).toBe(1000);
    expect(goWinrateToCp(-0.2)).toBe(-1000);
  });
});
