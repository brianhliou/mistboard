// The Duck Xiangqi bot picker: the Fairy-Stockfish ladder every server seats,
// and Misty's own engine above it where the server says it is installed
// (/api/engines/playable, `duckXiangqiEngines`). Until that answer arrives, and
// wherever it is empty, only the ladder shows.
import { notifyRuntimeEngineRostersChanged } from './runtime-engine-rosters.js';
import type { WebTenantEngineOption } from './variant-tenant/registry.js';

export const MISTY_DUCK_XIANGQI_ENGINE_ID = 'misty-duck-xiangqi-level-8';

const MISTY_OPTION: WebTenantEngineOption = {
  id: MISTY_DUCK_XIANGQI_ENGINE_ID,
  name: 'Misty Level 8',
  familyName: 'Misty',
  kind: 'container',
};
const LADDER: readonly WebTenantEngineOption[] = [8, 7, 6, 5, 4, 3, 2, 1].map((level) => ({
  id: `fairy-stockfish-duck-xiangqi-level-${level}`,
  name: `Fairy-Stockfish Level ${level}`,
  familyName: 'Fairy-Stockfish',
  kind: 'container',
}));
const LADDER_WITH_MISTY: readonly WebTenantEngineOption[] = [MISTY_OPTION, ...LADDER];

// Null until a server has answered.
let mistyInstalled: boolean | null = null;

export function setDuckXiangqiEngineOptions(engines: readonly { id: string }[]): void {
  const installed = engines.some((engine) => engine.id === MISTY_DUCK_XIANGQI_ENGINE_ID);
  const changed = installed !== (mistyInstalled ?? false);
  mistyInstalled = installed;
  if (changed) notifyRuntimeEngineRostersChanged();
}

export function duckXiangqiEngineOptions(
  withMisty = mistyInstalled === true,
): readonly WebTenantEngineOption[] {
  return withMisty ? LADDER_WITH_MISTY : LADDER;
}

/** Whether to name this engine as somebody's next opponent. Only Misty's Duck
 *  Xiangqi can be on a bot ladder and missing from the server. */
export function ladderEngineOffered(engineId: string): boolean {
  return engineId !== MISTY_DUCK_XIANGQI_ENGINE_ID || mistyInstalled === true;
}

/** That answer rests on a roster no page has loaded yet. */
export function ladderEngineOfferPending(engineId: string): boolean {
  return engineId === MISTY_DUCK_XIANGQI_ENGINE_ID && mistyInstalled === null;
}

/** Back to the page-load state (no answer yet), for tests. */
export function resetDuckXiangqiRosterForTests(): void {
  mistyInstalled = null;
}
