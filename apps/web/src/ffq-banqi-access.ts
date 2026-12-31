// The build flag remains a kill switch after public launch. Until then only
// admins see the playtest. The server independently enforces admission.
import { FFQ_BANQI_SPEC_ID, isPublicGameSpec } from '@mistboard/game/game-specs';
import { ffqBanqiEnabled } from './feature-flags.js';
import { notifyRuntimeEngineRostersChanged, sameRuntimeRoster } from './runtime-engine-rosters.js';
import { isLikelyAdmin } from './signed-in-state.js';
import type { WebTenantEngineOption } from './variant-tenant/registry.js';

let runtimeEngines: readonly WebTenantEngineOption[] = [];
// Whether a successful /api/engines/playable answer has set the roster yet.
let rosterKnown = false;
export const ffqBanqiOffered = (): boolean =>
  ffqBanqiEnabled() && (isPublicGameSpec(FFQ_BANQI_SPEC_ID) || isLikelyAdmin());
export function setFFQBanqiEngineOptions(engines: readonly WebTenantEngineOption[]): void {
  const changed = !rosterKnown || !sameRuntimeRoster(runtimeEngines, engines);
  runtimeEngines = engines;
  rosterKnown = true;
  if (changed) notifyRuntimeEngineRostersChanged();
}
/** Offered, but no successful roster answer has arrived yet. */
export const ffqBanqiRosterPending = (): boolean => ffqBanqiOffered() && !rosterKnown;
/** Back to the page-load state (no answer yet), for tests. */
export function resetFFQBanqiRosterForTests(): void {
  runtimeEngines = [];
  rosterKnown = false;
}
export function ffqBanqiEngineOptions(): readonly WebTenantEngineOption[] | undefined {
  return ffqBanqiOffered() && runtimeEngines.length > 0 ? runtimeEngines : undefined;
}
