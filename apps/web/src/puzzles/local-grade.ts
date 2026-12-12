/**
 * Grade a puzzle move at the click (#1401, decided 2026-12-12, Lichess parity).
 *
 * The detail payload carries the solution line, and the browser runs the same
 * pure per-variant grader `POST /api/puzzles/:id/attempt` runs, so the two
 * cannot drift. The server stays the record: every move still goes out, and
 * its verdict replaces this one if they disagree (puzzles.ts submitMove).
 *
 * Both puzzle variants (standard xiangqi, Jungle) are open-board: the line
 * reveals nothing about the position the solver cannot already see.
 */

import {
  attemptJunglePuzzleLine,
  attemptStandardXiangqiPuzzleLine,
  deepCloneJson,
  JUNGLE_SPEC_ID,
  type JungleMove,
  type JunglePuzzle,
  XIANGQI_SPEC_ID,
  type XiangqiMove,
  type XiangqiPuzzle,
} from '@mistboard/game';
import type { PuzzleDetail, PuzzleMove } from './adapter.js';
import type { PuzzleAttempt } from './api.js';

/**
 * The attempt the server would return for `solverMoves`, or null when the page
 * cannot grade it: no solution in the payload (Storm and Streak boards), a
 * variant without a grader here (fail-closed), or a grader that throws.
 */
export function gradePuzzleLocally(
  puzzle: PuzzleDetail,
  solverMoves: readonly PuzzleMove[],
): PuzzleAttempt | null {
  const solution = puzzle.solution;
  if (!solution?.length) return null;
  // The graders read id, variant, goal, initial and solution only.
  const graded = { ...puzzle, solution };
  try {
    if (puzzle.variant === XIANGQI_SPEC_ID) {
      return deepCloneJson(
        attemptStandardXiangqiPuzzleLine(
          graded as unknown as XiangqiPuzzle,
          solverMoves as XiangqiMove[],
        ),
      ) as PuzzleAttempt;
    }
    if (puzzle.variant === JUNGLE_SPEC_ID) {
      return deepCloneJson(
        attemptJunglePuzzleLine(graded as unknown as JunglePuzzle, solverMoves as JungleMove[]),
      ) as PuzzleAttempt;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Whether a local verdict can be shown before the server answers: a move on
 * the stored line (✓, its reply) or a plain wrong move (✗). An unstored mate
 * the grader accepted (`alternativeMate`), and anything malformed, wait for
 * the server.
 */
export function isInstantVerdict(attempt: PuzzleAttempt): boolean {
  if (attempt.ok) return attempt.alternativeMate !== true;
  return attempt.code === 'incorrect-move';
}

/** Whether the server's verdict says the same as the one shown at the click. */
export function sameVerdict(shown: PuzzleAttempt, server: PuzzleAttempt): boolean {
  if (shown.ok !== server.ok) return false;
  if (shown.ok && server.ok) {
    return (
      shown.complete === server.complete &&
      JSON.stringify(shown.playedMoves) === JSON.stringify(server.playedMoves)
    );
  }
  return !shown.ok && !server.ok && shown.code === server.code;
}
