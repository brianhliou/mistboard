// Every engine that plays Duck Xiangqi: the Fairy-Stockfish ladder
// (duck-xiangqi-fsf-engine.ts), levels 1 to 8 and the default, and Misty's own
// engine beside it (duck-xiangqi-misty-engine.ts). The room, the live loop and
// the EvE adapter ask here, so a seat works the same whichever family holds it.

import {
  DUCK_XIANGQI_FSF_ENGINE_VERSION,
  type DuckXiangqiEngineTier,
  duckXiangqiFsfLiveMove,
  duckXiangqiFsfTierFor,
} from './duck-xiangqi-fsf-engine.js';
import {
  MISTY_DUCK_ENGINE_VERSION,
  type MistyDuckEngineTier,
  mistyDuckEngineAvailable,
  mistyDuckEngineTierFor,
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
