// Whole-game "Computer analysis" of a finished Duck Xiangqi game: one score a ply
// from Red's side, with the better turn and its line, cached and coalesced.
//
// Two engines can make it, and duckXiangqiAnalysisKeyInUse picks: Misty's own
// engine with its net where both files are installed (the server only: neither the
// net nor anything read from it but scores and turns leaves this process), else
// the Fairy-Stockfish pass. Each stores under its own versioned engine id, so a
// game Fairy-Stockfish graded before Misty arrived misses the cache here and is
// analysed again the next time someone asks; its old row is never served as hers.
//
// Finished games only. The payload comes from duckXiangqiPostgameForApi, which has
// nothing for a game still being played.

import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  type DuckXiangqiTurn,
} from '@mistboard/game';
import {
  duckXiangqiAnalysisFsfMoves,
  duckXiangqiAnalysisPliesToKeys,
} from './duck-xiangqi-analysis-pv.js';
import {
  type DuckXiangqiAnalysisKey,
  duckXiangqiAnalysisKeyInUse,
} from './duck-xiangqi-engines.js';
import {
  type DuckXiangqiPositionEval,
  withDuckXiangqiFsfAnalysisSession,
} from './duck-xiangqi-fsf-engine.js';
import { withMistyDuckAnalysisSession } from './duck-xiangqi-misty-engine.js';
import {
  type AnalysisProgressStore,
  liveAnalysisProgressStore,
  resolveCachedComputation,
} from './game-analysis-kernel.js';
import {
  isVacuousAnalysis,
  type SweepPlyEval,
  sweepPlyEvals,
  VacuousAnalysisError,
} from './game-analysis-sweep.js';
import * as persistence from './persistence.js';

export type DuckXiangqiGameAnalysis = {
  engineId: string;
  depth: number;
  plies: SweepPlyEval[];
};

export type DuckXiangqiAnalysisPayload = {
  timeline: ReadonlyArray<{ type: string; move?: DuckXiangqiTurn }>;
};

/** Scores every position of a game given as duck tokens; `best` and `pv` come
 *  back in the same tokens. */
export type DuckXiangqiAnalyze = (
  moves: string[],
  turns: readonly DuckXiangqiTurn[],
) => Promise<SweepPlyEval[]>;

// Red-side cp of a position whose game is over, the value the review reads as
// decided (winPercent). The kernel knows the result, so no engine is asked.
const DECIDED_CP = 30_000;

/** The score after the last turn when it ended the game on the board; null when
 *  the game ended some other way (a resignation, the clock). */
function finishedEval(turns: readonly DuckXiangqiTurn[]): DuckXiangqiPositionEval | null {
  let state = createInitialDuckXiangqiState('analysis');
  for (const turn of turns) {
    if (state.status.type !== 'playing') break;
    state = applyDuckXiangqiTurn(state, turn);
  }
  if (state.status.type !== 'finished') return null;
  const { winner } = state.status;
  const cp = winner === 'red' ? DECIDED_CP : winner === 'black' ? -DECIDED_CP : 0;
  return { cp, mate: null, best: null, depth: 0 };
}

// One engine process for the whole game. With a `progress` store the sweep saves
// after every ply and resumes from there; the rows hold duck tokens, and the key
// rewrite runs over the finished series, so a resumed sweep converts the same way.
function sweepWith(
  key: DuckXiangqiAnalysisKey,
  progress?: AnalysisProgressStore<SweepPlyEval>,
): DuckXiangqiAnalyze {
  return (moves, turns) => {
    if (key.family === 'fairy-stockfish')
      return withDuckXiangqiFsfAnalysisSession((evaluate) =>
        sweepPlyEvals(moves, (prefix) => evaluate(prefix), key.depth, progress),
      );
    const finished = finishedEval(turns.slice(0, moves.length));
    return withMistyDuckAnalysisSession((evaluate) =>
      sweepPlyEvals(
        moves,
        async (prefix) =>
          finished && prefix.length === moves.length ? finished : await evaluate(prefix),
        key.depth,
        progress,
      ),
    );
  };
}

/**
 * The Red-side series for a finished game from its postgame payload. `best` and
 * `pv` are rewritten from the engines' shared token (`b3e3,e3h9`) to the review
 * tree's key (`b3e3@h9`), read in the position each ply was searched in.
 */
export async function analyzeDuckXiangqiPostgame(
  payload: DuckXiangqiAnalysisPayload,
  key: DuckXiangqiAnalysisKey = duckXiangqiAnalysisKeyInUse(),
  analyze: DuckXiangqiAnalyze = sweepWith(key),
): Promise<DuckXiangqiGameAnalysis> {
  const turns = payload.timeline.flatMap((entry) =>
    entry.type === 'move-played' && entry.move ? [entry.move] : [],
  );
  const plies = await analyze(duckXiangqiAnalysisFsfMoves(turns), turns);
  return {
    engineId: key.engineId,
    depth: key.depth,
    plies: duckXiangqiAnalysisPliesToKeys(turns, plies),
  };
}

// Cache read/write, injectable for tests. The live one is the game_analysis table
// (no-ops when persistence is disabled).
export type DuckXiangqiAnalysisCache = {
  get(roomId: string, engineId: string, depth: number): Promise<SweepPlyEval[] | null>;
  save(roomId: string, engineId: string, depth: number, plies: SweepPlyEval[]): Promise<void>;
};

const liveAnalysisCache: DuckXiangqiAnalysisCache = {
  get: (roomId, engineId, depth) => persistence.getGameAnalysis(roomId, engineId, depth),
  save: (roomId, engineId, depth, plies) =>
    persistence.saveGameAnalysis(roomId, engineId, depth, plies),
};

/**
 * Cache-first, coalesced whole-game analysis (shared skeleton: game-analysis-kernel).
 * Serves what the engine in use has stored, else computes it once and stores it. A
 * sweep with no scores at all throws VacuousAnalysisError and is never stored; the
 * route answers that with a 503.
 */
export async function resolveDuckXiangqiAnalysis(
  roomId: string,
  payload: DuckXiangqiAnalysisPayload,
  opts: {
    computeIfMissing?: boolean;
    cache?: DuckXiangqiAnalysisCache;
    analyze?: DuckXiangqiAnalyze;
  } = {},
): Promise<DuckXiangqiGameAnalysis | null> {
  const key = duckXiangqiAnalysisKeyInUse();
  const { engineId, depth } = key;
  // Checkpoints only on the real path; an injected analyzer (tests) has none.
  const progress = opts.analyze
    ? null
    : liveAnalysisProgressStore<SweepPlyEval>(roomId, engineId, depth);
  const plies = await resolveCachedComputation<SweepPlyEval[]>({
    roomId,
    engineId,
    depth,
    cache: opts.cache ?? liveAnalysisCache,
    computeIfMissing: opts.computeIfMissing ?? true,
    compute: async () =>
      (
        await analyzeDuckXiangqiPostgame(
          payload,
          key,
          opts.analyze ?? sweepWith(key, progress ?? undefined),
        )
      ).plies,
    validate: (series) => {
      if (isVacuousAnalysis(series)) throw new VacuousAnalysisError('duck-xiangqi');
    },
    afterSave: progress ? () => progress.clear() : undefined,
  });
  return plies ? { engineId, depth, plies } : null;
}
