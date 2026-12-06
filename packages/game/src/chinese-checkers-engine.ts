// The contract every two-player Chinese checkers bot implements (#1232), so a
// stronger engine can replace the first one level by level and two engines can
// be matched against each other. Registry and level table:
// chinese-checkers-engine-registry.ts.
//
// Every method may return a value or a promise: the first engine is a
// synchronous TypeScript search, a later one may be wasm or a native process.
// Callers always `await` the result.

import type { ChineseCheckersBotLevel } from './chinese-checkers-bot.js';
import {
  applyChineseCheckersMove,
  type ChineseCheckersMove,
  type ChineseCheckersState,
} from './variants-chinese-checkers.js';

export type ChineseCheckersMaybePromise<T> = T | Promise<T>;

export type ChineseCheckersEngineMoveOptions = {
  /** The player-facing level (1-8); an engine maps it to its own strength. */
  readonly level: ChineseCheckersBotLevel;
  /** Seeds any randomness; the same state, level, seed and budget give the same move. */
  readonly seed: number;
  /** Wall-clock budget. Not deterministic. */
  readonly timeMs?: number;
  /** Node budget; with no `timeMs` the move is deterministic. With neither, the
   * engine plays its level's live budget (cc-alphabeta: a 2 s wall-clock backstop). */
  readonly maxNodes?: number;
};

export type ChineseCheckersEngineMoveInfo = {
  readonly engineId: string;
  readonly engineVersion: string;
  readonly level: ChineseCheckersBotLevel;
  /** Engine-defined (cc-alphabeta: 'search', 'race' or 'random'). */
  readonly mode: string;
  readonly depth: number;
  readonly nodes: number;
  /** From the mover's side, in the engine's own units; null when it reports none. */
  readonly score: number | null;
  readonly elapsedMs: number;
};

export type ChineseCheckersEngineMove = {
  readonly move: ChineseCheckersMove;
  readonly notation: string;
  readonly info: ChineseCheckersEngineMoveInfo;
};

export type ChineseCheckersEvaluateOptions = {
  /** Node budget; with no `timeMs` the evaluation is deterministic. */
  readonly maxNodes?: number;
  readonly timeMs?: number;
};

export type ChineseCheckersEvaluation = {
  readonly engineId: string;
  readonly engineVersion: string;
  /** From the side to move, in the engine's own units. */
  readonly score: number;
  readonly bestMove: ChineseCheckersMove;
  /** Principal line, `bestMove` first. */
  readonly line: readonly ChineseCheckersMove[];
  readonly depth: number;
  readonly nodes: number;
  /** Engine-defined (cc-alphabeta: 'search' or 'race'; a race line holds the mover's moves only). */
  readonly mode: string;
  /** cc-alphabeta: the root score of each completed iteration (index 0 is
   * depth 1) and of a cut-short one whose best was kept; the analysis reads
   * them to score a position without the side-to-move swing. */
  readonly iterationScores?: readonly number[];
  readonly partialScore?: number | null;
};

export interface ChineseCheckersEngine {
  /** Stable id, the key of the level table ('cc-alphabeta'). */
  readonly id: string;
  /** Bumped whenever the same state, level and seed could give a different move. */
  readonly version: string;
  /** A move for the side to move; null when the game is over. */
  chooseMove(
    state: ChineseCheckersState,
    options: ChineseCheckersEngineMoveOptions,
  ): ChineseCheckersMaybePromise<ChineseCheckersEngineMove | null>;
  /** Full-strength, noise-free analysis; null when the game is over. Optional:
   * only the engine the table names for analysis must have it. */
  evaluate?(
    state: ChineseCheckersState,
    options?: ChineseCheckersEvaluateOptions,
  ): ChineseCheckersMaybePromise<ChineseCheckersEvaluation | null>;
}

/** Picks a move for one seat; may be async. */
export type ChineseCheckersEnginePlayer = (
  state: ChineseCheckersState,
) => ChineseCheckersMaybePromise<ChineseCheckersMove | null>;

/** Plays a game to its end from `state` with players that may be async; every
 * move goes through the kernel, so an illegal one throws. */
export async function playChineseCheckersEngineGame(
  state: ChineseCheckersState,
  players: {
    readonly red: ChineseCheckersEnginePlayer;
    readonly blue: ChineseCheckersEnginePlayer;
  },
): Promise<ChineseCheckersState> {
  let current = state;
  while (current.status.type === 'playing') {
    const move = await players[current.turn](current);
    if (!move) throw new Error('A playing Chinese checkers state had no move');
    const result = applyChineseCheckersMove(current, move);
    if (!result.ok) throw new Error(`Engine played an illegal move: ${result.reason}`);
    current = result.state;
  }
  return current;
}
