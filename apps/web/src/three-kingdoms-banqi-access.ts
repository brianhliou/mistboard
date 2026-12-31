// Three Kingdoms Banqi play admission hint. The build flag admits everyone;
// admins can enter with it off. The server independently checks admission.
// Search and public content follow the shared publicSurface launch switch.
import { threeKingdomsBanqiEnabled } from './feature-flags.js';
import { notifyRuntimeEngineRostersChanged, sameRuntimeRoster } from './runtime-engine-rosters.js';
import { isLikelyAdmin } from './signed-in-state.js';
import type { WebTenantEngineOption } from './variant-tenant/registry.js';

// A build flag cannot know which assets the running server has. Start closed
// and replace this roster from /api/engines/playable; never persist it.
let runtimeEngines: readonly WebTenantEngineOption[] = [];
// Whether a successful /api/engines/playable answer has set the roster yet.
// Until then an empty roster means "not known", not "no bot".
let rosterKnown = false;

export function setThreeKingdomsBanqiEngineOptions(
  engines: readonly WebTenantEngineOption[],
): void {
  const changed = !rosterKnown || !sameRuntimeRoster(runtimeEngines, engines);
  runtimeEngines = engines;
  rosterKnown = true;
  if (changed) notifyRuntimeEngineRostersChanged();
}

/** Offered, but no successful roster answer has arrived yet: the Play menu
 *  shows the tile neutral rather than "Soon". */
export function threeKingdomsBanqiRosterPending(): boolean {
  return threeKingdomsBanqiOffered() && !rosterKnown;
}

/** Back to the page-load state (no answer yet), for tests. */
export function resetThreeKingdomsBanqiRosterForTests(): void {
  runtimeEngines = [];
  rosterKnown = false;
}

export function threeKingdomsBanqiEngineOptions(): readonly WebTenantEngineOption[] | undefined {
  return threeKingdomsBanqiEngineOffered() ? runtimeEngines : undefined;
}

export function threeKingdomsBanqiOffered(): boolean {
  return threeKingdomsBanqiEnabled() || isLikelyAdmin();
}

// The bot rides the same door; the server's playable roster, not a build flag,
// says whether a tier is there.
export function threeKingdomsBanqiEngineOffered(): boolean {
  return threeKingdomsBanqiOffered() && runtimeEngines.length > 0;
}
