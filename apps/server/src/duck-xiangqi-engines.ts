// Every engine that plays Duck Xiangqi: the Fairy-Stockfish ladder
// (duck-xiangqi-fsf-engine.ts), levels 1 to 8 and the default, and Misty's own
// engine beside it (duck-xiangqi-misty-engine.ts). The room, the live loop and
// the EvE adapter ask here, so a seat works the same whichever family holds it.

import {
  DUCK_XIANGQI_FSF_ANALYSIS_DEPTH,
  DUCK_XIANGQI_FSF_ANALYSIS_ENGINE_ID,
  DUCK_XIANGQI_FSF_ENGINE_VERSION,
  type DuckXiangqiEngineTier,
  duckXiangqiFsfLiveMove,
  duckXiangqiFsfTierFor,
} from './duck-xiangqi-fsf-engine.js';
import {
  MISTY_DUCK_ANALYSIS_DEPTH,
  MISTY_DUCK_ANALYSIS_ENGINE_ID,
  MISTY_DUCK_ENGINE_VERSION,
  type MistyDuckEngineTier,
  mistyDuckEngineAvailable,
  mistyDuckEngineTierFor,
  mistyDuckInstalled,
  mistyDuckLiveEngineMove,
} from './duck-xiangqi-misty-engine.js';
import type { UciEval } from './uci-engine-harness.js';

export type DuckXiangqiAnyEngineTier = DuckXiangqiEngineTier | MistyDuckEngineTier;

export function duckXiangqiEngineTierFor(
  engineId: string | undefined,
): DuckXiangqiAnyEngineTier | null {
  return duckXiangqiFsfTierFor(engineId) ?? mistyDuckEngineTierFor(engineId);
}

export function duckXiangqiEngineDisplayName(engineId: string): string {
  return duckXiangqiEngineTierFor(engineId)?.name ?? engineId;
}

export function isDuckXiangqiEngineClientId(clientId: string | undefined): boolean {
  return duckXiangqiEngineTierFor(clientId) !== null;
}

export function duckXiangqiEngineVersion(clientId: string | undefined): string | null {
  if (mistyDuckEngineTierFor(clientId)) return MISTY_DUCK_ENGINE_VERSION;
  return duckXiangqiFsfTierFor(clientId) ? DUCK_XIANGQI_FSF_ENGINE_VERSION : null;
}

/**
 * Whether a new game may seat this engine here. A missing Fairy-Stockfish binary
 * is a broken deploy the boot check reports, so that ladder is always offered;
 * Misty is offered only where her binary and net are installed.
 */
export function duckXiangqiEngineAvailable(engineId: string | undefined): boolean {
  if (mistyDuckEngineTierFor(engineId)) return mistyDuckEngineAvailable(engineId);
  return duckXiangqiFsfTierFor(engineId) !== null;
}

export async function duckXiangqiLiveEngineMove(
  engineId: string,
  moves: string[],
  opts: { movetimeMs?: number } = {},
): Promise<UciEval> {
  return mistyDuckEngineTierFor(engineId)
    ? await mistyDuckLiveEngineMove(engineId, moves, opts)
    : await duckXiangqiFsfLiveMove(engineId, moves, opts);
}

export type DuckXiangqiAnalysisKey = {
  family: 'misty' | 'fairy-stockfish';
  engineId: string;
  depth: number;
};

/**
 * The one engine whose analysis of a finished game counts here: Misty with her
 * net, or Fairy-Stockfish where either file is not installed. The id is the
 * stored analysis's key, so whoever reads a stored Duck analysis (the review, the
 * fair-play readers) asks for this one, and a game the other engine graded reads
 * as not analysed yet.
 */
export function duckXiangqiAnalysisKeyInUse(): DuckXiangqiAnalysisKey {
  return mistyDuckInstalled()
    ? {
        family: 'misty',
        engineId: MISTY_DUCK_ANALYSIS_ENGINE_ID,
        depth: MISTY_DUCK_ANALYSIS_DEPTH,
      }
    : {
        family: 'fairy-stockfish',
        engineId: DUCK_XIANGQI_FSF_ANALYSIS_ENGINE_ID,
        depth: DUCK_XIANGQI_FSF_ANALYSIS_DEPTH,
      };
}

/**
 * SQL for the readers that take a game's newest analysis whatever engine made it
 * (the fair-play reads and the rivalry page): a Duck analysis counts only when it
 * comes from the engine in use. Two engines disagree about which Duck turn is
 * best, so an older engine's row is not a stand-in; the game reads as not
 * analysed until it is analysed again. Other variants pass through. `param` is
 * the placeholder bound to duckXiangqiAnalysisKeyInUse().engineId.
 */
export function currentDuckAnalysisSql(param: string): string {
  return `(engine_id NOT LIKE '%duck-xiangqi-analysis@%' OR engine_id = ${param})`;
}
