/**
 * Chinese checkers engines by id, and the one table that says which engine
 * plays each level and which one analyses (#1232). Every caller (live play and
 * its worker, the EvE adapter, the ladder and match scripts) goes through
 * `chineseCheckersEngines`; an unknown id throws, with no fallback.
 *
 * To add an engine and switch a level to it:
 *   1. Implement `ChineseCheckersEngine` (chinese-checkers-engine.ts) with a new
 *      id and version, and add it to `CHINESE_CHECKERS_ENGINES` below.
 *   2. Point the level (or `analysis`) at its id in `CHINESE_CHECKERS_ENGINE_TABLE`.
 *   3. Measure it first: `node --import tsx scripts/chinese-checkers-engine-match.ts
 *      --a <new-id>:<level> --b cc-alphabeta:<level> --games 40 --nodes <M>`.
 *
 * The recorded engine version of a finished game (the tenant's `engineVersion`)
 * is `<id>@<version>` of the engine its level names here.
 */

import {
  analyseChineseCheckersPosition,
  CHINESE_CHECKERS_CLASSIC_EVAL,
  type ChineseCheckersBotLevel,
  type ChineseCheckersEvalWeights,
  chooseChineseCheckersMove,
} from './chinese-checkers-bot.js';
import type {
  ChineseCheckersEngine,
  ChineseCheckersEngineMove,
  ChineseCheckersEngineMoveOptions,
  ChineseCheckersEvaluateOptions,
  ChineseCheckersEvaluation,
} from './chinese-checkers-engine.js';
import type { ChineseCheckersState } from './variants-chinese-checkers.js';

export const CC_ALPHABETA_ENGINE_ID = 'cc-alphabeta';
export const CC_ALPHABETA_CHAIN_ENGINE_ID = 'cc-alphabeta-chain';
export const CC_ALPHABETA_PROGRESS_ENGINE_ID = 'cc-alphabeta-progress';

/**
 * An engine on the in-repo alpha-beta search (chinese-checkers-bot.ts) with
 * the given evaluation. Engines built here share the search and the level
 * table's levels (budget, depth, noise, random share); only the evaluation
 * differs. Also used by tuning runs to match unregistered weights.
 */
export function createAlphaBetaEngine(
  id: string,
  version: string,
  evaluation: ChineseCheckersEvalWeights,
): ChineseCheckersEngine {
  return Object.freeze({
    id,
    version,
    chooseMove(
      state: ChineseCheckersState,
      options: ChineseCheckersEngineMoveOptions,
    ): ChineseCheckersEngineMove | null {
      const result = chooseChineseCheckersMove(state, {
        level: options.level,
        seed: options.seed,
        evaluation,
        ...(options.timeMs === undefined ? {} : { timeMs: options.timeMs }),
        ...(options.maxNodes === undefined ? {} : { maxNodes: options.maxNodes }),
      });
      if (!result) return null;
      return {
        move: result.move,
        notation: result.notation,
        info: { ...result.info, engineId: id, engineVersion: version },
      };
    },
    evaluate(
      state: ChineseCheckersState,
      options: ChineseCheckersEvaluateOptions = {},
    ): ChineseCheckersEvaluation | null {
      const result = analyseChineseCheckersPosition(state, { ...options, evaluation });
      if (!result) return null;
      return { ...result, engineId: id, engineVersion: version };
    },
  });
}

/** The in-repo TypeScript alpha-beta search on the classic evaluation, unchanged.
 *  No level plays it; it analysed until cc-analysis@3 (#1232). */
export const ccAlphaBetaEngine: ChineseCheckersEngine = createAlphaBetaEngine(
  CC_ALPHABETA_ENGINE_ID,
  '1',
  CHINESE_CHECKERS_CLASSIC_EVAL,
);

/**
 * The chain evaluation cc-alphabeta-chain plays (#1232, measured 2026-12-02,
 * level 8 against cc-alphabeta level 8, seats alternating): the classic terms
 * with the dead width term dropped, plus a forward hop available next turn
 * (ladder, 2 a hop) and a pull toward the centre line (centre, 1 per unit of
 * |q - s|). Neither needs move generation at the leaf, so it searches at
 * about 0.7x cc-alphabeta's nodes per second. At 100 ms a move it scored
 * 59.1% [95% 52.3%-65.6%] over 208 games (two matches of 104 on separate
 * seeds: 59.6% and 58.7%), about +64 Elo; at 20k nodes a move, 67-69%.
 * A modest gain, close to the interval's edge; no level plays it yet.
 */
export const CHINESE_CHECKERS_CHAIN_EVAL: ChineseCheckersEvalWeights = Object.freeze({
  ...CHINESE_CHECKERS_CLASSIC_EVAL,
  width: 0,
  centre: 1,
  ladder: 2,
});

/**
 * CHINESE_CHECKERS_CHAIN_EVAL plus the best one-move forward gain, hops
 * included, mine minus theirs (progress, 6 a row). Much stronger at equal
 * nodes (89.8% at 2k, 83.0% at 20k, 67.7% at 200k nodes a move), but the
 * term costs speed: with the hop components scored once per leaf for every
 * piece (equal to the old per-piece flood fill, held by
 * chinese-checkers-progress.test.ts) it runs at about 0.36x cc-alphabeta's
 * nodes per second, 1.18x the flood fill's. At 100 ms a move, level 8, it
 * scored 61.5% [54.6%-68.0%] against cc-alphabeta over 200 games and 60.8%
 * [53.8%-67.3%] against cc-alphabeta-chain over 200 (that run's chain scored
 * 51.0% [44.1%-57.8%] against cc-alphabeta on the same seeds). Measured
 * 2026-12-03 over 200 games each: against cc-alphabeta 61.5% [54.6%-68.0%]
 * at 30 ms and 57.5% [50.6%-64.1%] at 300 ms; against cc-alphabeta-chain
 * 53.0% [46.1%-59.8%] at 30 ms and 54.3% [47.3%-61.0%] at 300 ms, so its
 * margin over chain is measured only at 100 ms. cc-alphabeta-progress plays
 * it, and level 8 plays cc-alphabeta-progress (decided 2026-12-03); since the
 * ladder retune (#1232) every level does, on its own search budget.
 */
export const CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL: ChineseCheckersEvalWeights = Object.freeze({
  ...CHINESE_CHECKERS_CHAIN_EVAL,
  progress: 6,
});

/** cc-alphabeta's search with CHINESE_CHECKERS_CHAIN_EVAL. No level plays it. */
export const ccAlphaBetaChainEngine: ChineseCheckersEngine = createAlphaBetaEngine(
  CC_ALPHABETA_CHAIN_ENGINE_ID,
  '1',
  CHINESE_CHECKERS_CHAIN_EVAL,
);

/** cc-alphabeta's search with CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL. Every level plays it, and it analyses. */
export const ccAlphaBetaProgressEngine: ChineseCheckersEngine = createAlphaBetaEngine(
  CC_ALPHABETA_PROGRESS_ENGINE_ID,
  '1',
  CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
);

export type ChineseCheckersEngineTable = {
  readonly levels: Readonly<Record<ChineseCheckersBotLevel, string>>;
  readonly analysis: string;
};

/** THE table: which engine id plays each level, and which one analyses. */
export const CHINESE_CHECKERS_ENGINE_TABLE: ChineseCheckersEngineTable = Object.freeze({
  // Every level plays the progress evaluation and differs only in its search
  // settings, depth, noise and nodes (CHINESE_CHECKERS_BOT_LEVELS); level 8 holds level 7's place until a
  // trained bot takes it (#1232).
  levels: Object.freeze({
    1: CC_ALPHABETA_PROGRESS_ENGINE_ID,
    2: CC_ALPHABETA_PROGRESS_ENGINE_ID,
    3: CC_ALPHABETA_PROGRESS_ENGINE_ID,
    4: CC_ALPHABETA_PROGRESS_ENGINE_ID,
    5: CC_ALPHABETA_PROGRESS_ENGINE_ID,
    6: CC_ALPHABETA_PROGRESS_ENGINE_ID,
    7: CC_ALPHABETA_PROGRESS_ENGINE_ID,
    8: CC_ALPHABETA_PROGRESS_ENGINE_ID,
  }),
  // Analysis reads the engine every level plays, so a review never grades a
  // bot's move with a weaker search than the one that chose it (#1232).
  analysis: CC_ALPHABETA_PROGRESS_ENGINE_ID,
});

/** Every engine the site can run, by id. */
export const CHINESE_CHECKERS_ENGINES: readonly ChineseCheckersEngine[] = Object.freeze([
  ccAlphaBetaEngine,
  ccAlphaBetaChainEngine,
  ccAlphaBetaProgressEngine,
]);

const LEVELS: readonly ChineseCheckersBotLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];

export type ChineseCheckersEngineRegistry = {
  readonly table: ChineseCheckersEngineTable;
  readonly ids: readonly string[];
  /** The engine with this id; throws for an unknown one. */
  engine(id: string): ChineseCheckersEngine;
  /** The engine the table names for a level; throws for a level outside 1-8. */
  forLevel(level: number): ChineseCheckersEngine;
  /** The engine the table names for analysis. */
  forAnalysis(): ChineseCheckersEngine;
  /** `<id>@<version>` of the level's engine, the string recorded with a finished game. */
  versionForLevel(level: number): string;
  /** The level's engine picks a move. */
  chooseMove(
    state: ChineseCheckersState,
    options: ChineseCheckersEngineMoveOptions,
  ): Promise<ChineseCheckersEngineMove | null>;
  /** The analysis engine evaluates the position. */
  evaluate(
    state: ChineseCheckersState,
    options?: ChineseCheckersEvaluateOptions,
  ): Promise<ChineseCheckersEvaluation | null>;
};

/** A registry over `engines` and `table`. Fails at construction when the table
 * names an id no engine has, or the analysis engine has no `evaluate`. */
export function createChineseCheckersEngineRegistry(
  engines: readonly ChineseCheckersEngine[],
  table: ChineseCheckersEngineTable,
): ChineseCheckersEngineRegistry {
  const byId = new Map<string, ChineseCheckersEngine>();
  for (const engine of engines) {
    if (byId.has(engine.id)) throw new Error(`Duplicate Chinese checkers engine ${engine.id}`);
    byId.set(engine.id, engine);
  }
  const engine = (id: string): ChineseCheckersEngine => {
    const found = byId.get(id);
    if (!found) throw new Error(`Unknown Chinese checkers engine ${id}`);
    return found;
  };
  const forLevel = (level: number): ChineseCheckersEngine => {
    const id = table.levels[level as ChineseCheckersBotLevel];
    if (id === undefined) throw new Error(`Unknown Chinese checkers bot level ${String(level)}`);
    return engine(id);
  };
  for (const level of LEVELS) forLevel(level);
  const analysis = engine(table.analysis);
  if (!analysis.evaluate)
    throw new Error(`Chinese checkers analysis engine ${analysis.id} has no evaluate`);
  return {
    table,
    ids: [...byId.keys()],
    engine,
    forLevel,
    forAnalysis: () => analysis,
    versionForLevel: (level) => {
      const found = forLevel(level);
      return `${found.id}@${found.version}`;
    },
    chooseMove: async (state, options) => forLevel(options.level).chooseMove(state, options),
    evaluate: async (state, options) => analysis.evaluate!(state, options),
  };
}

export const chineseCheckersEngines: ChineseCheckersEngineRegistry =
  createChineseCheckersEngineRegistry(CHINESE_CHECKERS_ENGINES, CHINESE_CHECKERS_ENGINE_TABLE);
