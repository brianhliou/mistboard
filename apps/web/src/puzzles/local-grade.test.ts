import {
  attemptJunglePuzzleLine,
  attemptStandardXiangqiPuzzleLine,
  JUNGLE_PUZZLES,
  XIANGQI_PUZZLES,
  type XiangqiMove,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import type { PuzzleDetail, PuzzleMove } from './adapter.js';
import { gradePuzzleLocally, isInstantVerdict, sameVerdict } from './local-grade.js';

const solverMoves = (line: readonly PuzzleMove[]) => line.filter((_, ply) => ply % 2 === 0);
const detailOf = (puzzle: object) => puzzle as unknown as PuzzleDetail;

describe('gradePuzzleLocally (#1401)', () => {
  it('grades a standard xiangqi line exactly as the server grader does', () => {
    const puzzle = XIANGQI_PUZZLES.find((candidate) => candidate.solution.length === 3)!;
    const line = solverMoves(puzzle.solution) as XiangqiMove[];
    const offLine: XiangqiMove[] = [{ from: 'a1', to: 'a2' } as XiangqiMove];
    for (const moves of [line.slice(0, 1), line, offLine]) {
      expect(gradePuzzleLocally(detailOf(puzzle), moves)).toEqual(
        JSON.parse(JSON.stringify(attemptStandardXiangqiPuzzleLine(puzzle, moves))),
      );
    }
  });

  it('grades a Jungle line with the Jungle grader', () => {
    const puzzle = JUNGLE_PUZZLES[0]!;
    const moves = solverMoves(puzzle.solution as PuzzleMove[]);
    const local = gradePuzzleLocally(detailOf(puzzle), moves);
    expect(local).toEqual(
      JSON.parse(JSON.stringify(attemptJunglePuzzleLine(puzzle, moves as never))),
    );
    expect(local?.ok && local.complete).toBe(true);
  });

  it('cannot grade without a line or for a variant it does not know', () => {
    const puzzle = XIANGQI_PUZZLES[0]!;
    const first = [puzzle.solution[0]!];
    expect(gradePuzzleLocally(detailOf({ ...puzzle, solution: undefined }), first)).toBeNull();
    expect(gradePuzzleLocally(detailOf({ ...puzzle, variant: 'chess' }), first)).toBeNull();
  });

  it('shows a found move or a plain miss at once; anything else waits', () => {
    const puzzle = XIANGQI_PUZZLES.find((candidate) => candidate.solution.length === 3)!;
    const found = attemptStandardXiangqiPuzzleLine(puzzle, [puzzle.solution[0]!]);
    expect(isInstantVerdict(found)).toBe(true);
    if (!found.ok) throw new Error('fixture must accept its own line');
    expect(isInstantVerdict({ ...found, complete: true, alternativeMate: true })).toBe(false);
    const miss = {
      ok: false as const,
      code: 'incorrect-move' as const,
      ply: 0,
      state: puzzle.initial,
      move: puzzle.solution[0]!,
    };
    expect(isInstantVerdict(miss)).toBe(true);
    expect(isInstantVerdict({ ...miss, code: 'illegal-move' })).toBe(false);
    expect(sameVerdict(found, found)).toBe(true);
    expect(sameVerdict(found, miss)).toBe(false);
    expect(sameVerdict(miss, { ...miss, code: 'line-too-long' })).toBe(false);
  });
});
