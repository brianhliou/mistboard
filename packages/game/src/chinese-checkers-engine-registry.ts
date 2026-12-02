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
  type ChineseCheckersBotLevel,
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

/** The in-repo TypeScript alpha-beta search (chinese-checkers-bot.ts), unchanged. */
export const ccAlphaBetaEngine: ChineseCheckersEngine = Object.freeze({
  id: CC_ALPHABETA_ENGINE_ID,
  version: '1',
  chooseMove(
    state: ChineseCheckersState,
    options: ChineseCheckersEngineMoveOptions,
  ): ChineseCheckersEngineMove | null {
    const result = chooseChineseCheckersMove(state, {
      level: options.level,
      seed: options.seed,
      ...(options.timeMs === undefined ? {} : { timeMs: options.timeMs }),
      ...(options.maxNodes === undefined ? {} : { maxNodes: options.maxNodes }),
    });
    if (!result) return null;
    return {
      move: result.move,
      notation: result.notation,
      info: { ...result.info, engineId: CC_ALPHABETA_ENGINE_ID, engineVersion: '1' },
    };
  },
  evaluate(
    state: ChineseCheckersState,
    options: ChineseCheckersEvaluateOptions = {},
  ): ChineseCheckersEvaluation | null {
    const result = analyseChineseCheckersPosition(state, options);
    if (!result) return null;
    return { ...result, engineId: CC_ALPHABETA_ENGINE_ID, engineVersion: '1' };
  },
});

export type ChineseCheckersEngineTable = {
  readonly levels: Readonly<Record<ChineseCheckersBotLevel, string>>;
  readonly analysis: string;
};

/** THE table: which engine id plays each level, and which one analyses. */
export const CHINESE_CHECKERS_ENGINE_TABLE: ChineseCheckersEngineTable = Object.freeze({
  levels: Object.freeze({
    1: CC_ALPHABETA_ENGINE_ID,
    2: CC_ALPHABETA_ENGINE_ID,
    3: CC_ALPHABETA_ENGINE_ID,
    4: CC_ALPHABETA_ENGINE_ID,
    5: CC_ALPHABETA_ENGINE_ID,
    6: CC_ALPHABETA_ENGINE_ID,
    7: CC_ALPHABETA_ENGINE_ID,
    8: CC_ALPHABETA_ENGINE_ID,
  }),
  analysis: CC_ALPHABETA_ENGINE_ID,
});

/** Every engine the site can run, by id. */
export const CHINESE_CHECKERS_ENGINES: readonly ChineseCheckersEngine[] = Object.freeze([
  ccAlphaBetaEngine,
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
