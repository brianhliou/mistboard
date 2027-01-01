// How each variant's browser engine grades a try in "Learn from your mistakes"
// (retro.ts). Xiangqi's rule, a depth 12 search read on lila's win curve, holds
// for a UCI engine that deepens one ply at a time and scores in centipawns. It
// also fits Crazyhouse Xiangqi, whose stored analysis is the same
// Fairy-Stockfish at depth 12. These are the ones it does not fit.
import { winPercent } from '@mistboard/game';
import type { CevalLine } from './engine/ceval-types.js';
import { DUCK_WIN_PCT_K } from './engine/duck-xiangqi-ceval.js';
import type { RetroGrading } from './retro.js';

/** KataGo reports the length of its line where the others report depth, and a
 *  long line can come from a thin search, so Go waits for visits. */
export const GO_GRADE_VISITS = 150;

/** Rapfi's score is its own win rate carried as 320 * ln(p / (1 - p))
 *  (rapfi-ceval.ts), so it goes back through the inverse, unclamped: the shared
 *  curve cuts scores at 1000, which here would read a 99% win as 96% and fail
 *  a winning move for it. */
function gomokuWinPercent(line: CevalLine): number {
  if (line.mate !== null) return line.mate > 0 ? 100 : 0;
  return 100 / (1 + Math.exp(-(line.scoreCp ?? 0) / 320));
}

/** Rapfi's searches are always bounded (at most five seconds), and an early
 *  iteration swings widely on a threat it has not read out, so a try waits for
 *  the finished one. A move with no score (the engine's instant reply on an
 *  empty board) has nothing to compare.
 *
 *  Xiangqi's 4 win points hold here, against the stored read or against the
 *  browser's own read of the better move, whichever is lower. The stored read
 *  alone fails good tries, and a longer search does not help it, because the two
 *  engines' reads of one position differ. Measured on 64 tries at 18 positions
 *  in four finished games, checked at 2 million nodes: the stored read alone
 *  passed 10 of the 17 good tries (within 5 points of the best move), 11 with 25
 *  times the search; with the second read all 17 passed. Neither passed any of
 *  the 32 bad ones (15 points or more behind). */
export const GOMOKU_RETRO_GRADING: RetroGrading = {
  ready: () => false,
  lineWinPercent: gomokuWinPercent,
  comparable: (line) => line.scoreCp !== null || line.mate !== null,
  recheckAgainstBest: true,
};

/** The nodes behind each position of Jungle's stored analysis. */
export const JUNGLE_GRADE_NODES = 500_000;

/** MistyJungle searches to a node budget and reports once at the end of it, so
 *  its depth says little; the stored analysis is the same engine on the same
 *  scale at this many nodes. A timed search ends on its own and is graded
 *  then; the threshold is for an unlimited one.
 *
 *  Xiangqi's 4 win points hold here too. Measured on 65 tries at 13 positions
 *  in one game, checked at 10 million nodes: 4 passed 49 of the 51 good tries
 *  (within 3 points of the best move) and 2 of the 14 weaker ones; 8 passed 50
 *  and 6. */
export const JUNGLE_RETRO_GRADING: RetroGrading = {
  ready: (_line, search) => search.nodes >= JUNGLE_GRADE_NODES,
};

/** Go: visits, KataGo's linear win rate, and points beside it, because a stone
 *  that gives away a group in a decided game costs almost no win rate.
 *
 *  The stored read is the server's 9x9 net and the try is graded by the smaller
 *  net the browser runs, so the two disagree more than two reads of one engine
 *  do. Measured on 60 tries at 17 mistakes in three finished games, each read by
 *  the small net at 150 visits and checked with the 9x9 net at 60: xiangqi's 4
 *  win points alone passed 18 of 24 bad tries (10 win points or 5 points lost);
 *  4 with a limit of 2 points passed 1, and only 19 of 29 good ones; 8 with a
 *  limit of 3 points passes 2 of the bad and 26 of the good. Three points is
 *  also short of the five that make a mistake. */
export const GO_RETRO_GRADING: RetroGrading = {
  ready: (_line, search) => search.nodes >= GO_GRADE_VISITS,
  lineWinPercent: (line) => winPercent(line.scoreCp, line.mate, 'katago-go'),
  // Only KataGo reports a lead. The playout engine that stands in for it where
  // the browser cannot run it counts wins of random games, a different number.
  comparable: (line) => line.scoreLead !== undefined,
  tolerance: 8,
  maxPointsLost: 3,
};

/** The depth MistyDuck reads a Duck Xiangqi turn to, about a tenth of a second
 *  on a laptop. Depth 8 takes seven times as long and judged 124 of 133 marks and
 *  385 of 397 tries the same way; held against a stronger evaluation the two were
 *  level. */
export const DUCK_GRADE_DEPTH = 6;

/** MistyDuck's score on its own curve, unclamped as Gomoku's is. */
function duckWinPercent(line: CevalLine): number {
  if (line.mate !== null) return line.mate > 0 ? 100 : 0;
  return 100 / (1 + Math.exp(-(line.scoreCp ?? 0) * DUCK_WIN_PCT_K));
}

/** The stored Duck analysis is the server's: Misty's engine on its trained net,
 *  a stronger read than the browser's, which runs the same engine on its hand
 *  evaluation and scores on another scale. So the stored marks say where to look,
 *  and MistyDuck, the engine in the panel, confirms each one and grades the tries.
 *  It left out 4 of the 45 marks in nine finished games (2026-12-30). An analysis
 *  Fairy-Stockfish made, on a server without the net, disagrees far more: 131 of
 *  its 186 marks in the same games, so its better turn is not called the best. A try is a whole turn, so any duck point that keeps
 *  the position as good passes. */
export const DUCK_RETRO_GRADING: RetroGrading = {
  ownReadDepth: DUCK_GRADE_DEPTH,
  lineWinPercent: duckWinPercent,
  storedBestIsBest: (engineId) => engineId.startsWith('misty-duck-xiangqi-analysis@'),
};
