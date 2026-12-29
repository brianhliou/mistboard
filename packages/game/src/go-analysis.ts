// Go move grades from KataGo's score lead. Every other variant grades a move on
// the mover's win-chance drop (moveJudgment: 5 / 10 / 15 points), which on a
// 9x9 board with komi reads badly: a won game stays at 95%+ while one side gives
// away ten points, and a close one swings 20% on a one-point slip. Go players
// count in points, and KataGo reports the score lead directly, so a Go move is
// graded on the points the mover gave up instead.
//
// The analysis record is the one every variant stores (a PlyEval per position,
// first-seat POV): `cp` carries the first seat's expected score as
// (2 * winrate - 1) * 1000, the linear transport winPercent decodes for these
// engine ids, and `scoreLead` carries the first seat's lead in points. Black
// moves first in Go and sits in the first ('red') seat.

import { accuracyPercent, type MoveJudgment, moveJudgment, winPercent } from './analysis.js';
import { GO_ANALYSIS_ENGINE_PREFIX } from './go-analysis-engine.js';

export { GO_ANALYSIS_ENGINE_PREFIX, isGoAnalysisEngine } from './go-analysis-engine.js';

/**
 * Points of score lead the mover gave up at which a move earns each grade.
 * Two points is about one weak endgame move on 9x9, five a lost small group or
 * a missed tesuji, ten a dead group or a lost semeai: on a 9x9 board with 7
 * komi a ten-point swing usually decides the game.
 */
export const GO_POINTS_LOST_THRESHOLDS = { inaccuracy: 2, mistake: 5, blunder: 10 } as const;

/** The grade for a move that cost the mover `pointsLost` points of score lead. */
export function goMoveJudgment(pointsLost: number): MoveJudgment {
  if (!Number.isFinite(pointsLost)) return null;
  if (pointsLost >= GO_POINTS_LOST_THRESHOLDS.blunder) return 'blunder';
  if (pointsLost >= GO_POINTS_LOST_THRESHOLDS.mistake) return 'mistake';
  if (pointsLost >= GO_POINTS_LOST_THRESHOLDS.inaccuracy) return 'inaccuracy';
  return null;
}

/**
 * A move's accuracy from the points it cost. Each points threshold scores the
 * same as the win chance drop that earns the same grade (5, 10 and 15), so a
 * blunder costs a blunder's accuracy whichever scale caught it. Win chance alone
 * barely moves once a game is decided, and read 94% beside 21 blunders.
 */
export function goPointsAccuracy(pointsLost: number): number {
  const { inaccuracy, mistake, blunder } = GO_POINTS_LOST_THRESHOLDS;
  const lost = Math.max(0, pointsLost);
  const drop =
    lost <= inaccuracy
      ? (lost / inaccuracy) * 5
      : lost <= mistake
        ? 5 + ((lost - inaccuracy) / (mistake - inaccuracy)) * 5
        : 10 + ((lost - mistake) / (blunder - mistake)) * 5;
  return accuracyPercent(100, 100 - Math.min(100, drop));
}

/**
 * Points the mover gave up, from the first seat's lead before and after the
 * move. Never negative: a move that gained on the engine's previous estimate
 * lost nothing.
 */
export function goPointsLost(
  firstSeatLeadBefore: number,
  firstSeatLeadAfter: number,
  moverIsFirstSeat: boolean,
): number {
  const before = moverIsFirstSeat ? firstSeatLeadBefore : -firstSeatLeadBefore;
  const after = moverIsFirstSeat ? firstSeatLeadAfter : -firstSeatLeadAfter;
  return Math.max(0, before - after);
}

const JUDGMENT_RANK = { inaccuracy: 1, mistake: 2, blunder: 3 } as const;

/** One stored KataGo read, first-seat POV. */
export type GoStoredRead = { cp: number | null; scoreLead?: number | null };

/** The grade a Go review gives a move, from the stored reads before and after
 *  it: the worse of the points and the win chance it cost. */
export function goReadJudgment(
  before: GoStoredRead,
  after: GoStoredRead,
  moverIsFirstSeat: boolean,
): MoveJudgment {
  const win = (read: GoStoredRead): number => {
    const first = winPercent(read.cp, null, GO_ANALYSIS_ENGINE_PREFIX);
    return moverIsFirstSeat ? first : 100 - first;
  };
  const byWin = moveJudgment(win(before), win(after));
  if (before.scoreLead == null || after.scoreLead == null) return byWin;
  const byPoints = goMoveJudgment(
    goPointsLost(before.scoreLead, after.scoreLead, moverIsFirstSeat),
  );
  if (!byWin || !byPoints) return byPoints ?? byWin;
  return JUDGMENT_RANK[byPoints] >= JUDGMENT_RANK[byWin] ? byPoints : byWin;
}

/** KataGo's winrate for the first seat in [0, 1] as the stored `cp` transport. */
export function goWinrateToCp(firstSeatWinrate: number): number {
  const clamped = Math.min(1, Math.max(0, firstSeatWinrate));
  return Math.round((2 * clamped - 1) * 1000);
}
