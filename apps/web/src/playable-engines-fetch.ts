// The one reader of /api/engines/playable that writes the runtime bot rosters
// (Three Kingdoms Banqi, Fanfanqi, Jungle, Flip Jungle's net tier, Misty's Duck
// Xiangqi). Several
// callers fetch it at once (the landing's retry loop, its focus refetch, the
// Play dialog opened from another page, a rules page), and on a phone resume
// their answers can settle in any order. So:
//   - a failed request never touches a roster: the last good list stays;
//   - a successful answer is applied only if no newer request's answer has
//     been applied already, so a slow older response cannot undo a newer one.
import { setDuckXiangqiEngineOptions } from './duck-xiangqi-engine-access.js';
import { setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import { setThreeKingdomsBanqiEngineOptions } from './three-kingdoms-banqi-access.js';
import {
  setJungleEngineOptions,
  setJungleFlipEngineOptions,
  type WebTenantEngineOption,
} from './variant-tenant/registry.js';

export interface PlayableEnginesResponse {
  engines?: WebTenantEngineOption[];
  banqiEngines?: WebTenantEngineOption[];
  ffqBanqiEngines?: WebTenantEngineOption[];
  threeKingdomsBanqiEngines?: WebTenantEngineOption[];
  jungleEngines?: WebTenantEngineOption[];
  jungleFlipEngines?: WebTenantEngineOption[];
  duckXiangqiEngines?: WebTenantEngineOption[];
}

let requestSeq = 0;
let appliedSeq = 0;
// The main bot roster (`engines`): what every variant without a tenant roster
// offers, Fog Chess among them. The homepage reads it from the response; a page
// that opens the Play dialog in place reads it here.
let playableEngines: WebTenantEngineOption[] = [];

/** The last main roster loaded, or [] before any load succeeded. */
export function loadedPlayableEngines(): WebTenantEngineOption[] {
  return playableEngines;
}

/** One request. Resolves the response body on success (applying its rosters
 *  unless a newer answer already landed), or null on any failure, leaving the
 *  rosters as they were. Never throws. */
export async function fetchPlayableEngines(): Promise<PlayableEnginesResponse | null> {
  requestSeq += 1;
  const seq = requestSeq;
  let data: PlayableEnginesResponse;
  try {
    const resp = await fetch('/api/engines/playable');
    if (!resp.ok) return null;
    data = (await resp.json()) as PlayableEnginesResponse;
  } catch {
    return null;
  }
  if (seq > appliedSeq) {
    appliedSeq = seq;
    setThreeKingdomsBanqiEngineOptions(data.threeKingdomsBanqiEngines ?? []);
    setFFQBanqiEngineOptions(data.ffqBanqiEngines ?? []);
    setJungleFlipEngineOptions(data.jungleFlipEngines ?? []);
    setJungleEngineOptions(data.jungleEngines ?? []);
    setDuckXiangqiEngineOptions(data.duckXiangqiEngines ?? []);
    if (data.engines && data.engines.length > 0) playableEngines = data.engines;
  }
  return data;
}

/** Waits between attempts: quick at first (a deploy, a cold start), then a
 *  slow steady retry for a caller that must not give up. */
export const PLAYABLE_ENGINES_BACKOFF_MS = [600, 1200, 2400, 4800] as const;
const PLAYABLE_ENGINES_SLOW_RETRY_MS = [10_000, 20_000, 30_000] as const;

/** Retries `attempt` with backoff until it yields a value. After the quick
 *  backoff run it gives up with null unless `keepTrying()` still says yes, in
 *  which case it carries on at a slower pace (capped at 30s). */
export async function retryWithBackoff<T>(
  attempt: () => Promise<T | null>,
  keepTrying: () => boolean = () => false,
): Promise<T | null> {
  for (let tries = 0; ; tries += 1) {
    const value = await attempt();
    if (value !== null) return value;
    let wait: number | undefined = PLAYABLE_ENGINES_BACKOFF_MS[tries];
    if (wait === undefined) {
      if (!keepTrying()) return null;
      const slow = tries - PLAYABLE_ENGINES_BACKOFF_MS.length;
      wait =
        PLAYABLE_ENGINES_SLOW_RETRY_MS[slow] ??
        PLAYABLE_ENGINES_SLOW_RETRY_MS[PLAYABLE_ENGINES_SLOW_RETRY_MS.length - 1]!;
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, wait));
  }
}

let rosterLoad: Promise<void> | null = null;

/** Loads the runtime rosters for a page the landing never mounted (a rules
 *  page opened from search, the Play dialog opened in place). Shares one
 *  in-flight load, retries a failure with backoff, and never caches the
 *  outcome: a later call fetches again. Resolves without throwing. */
export function loadRuntimeEngineRosters(): Promise<void> {
  if (rosterLoad) return rosterLoad;
  const load: Promise<void> = retryWithBackoff(fetchPlayableEngines).then(
    () => undefined,
    () => undefined,
  );
  rosterLoad = load;
  void load.then(() => {
    if (rosterLoad === load) rosterLoad = null;
  });
  return load;
}

/** Drops the shared in-flight load (a test that left a request hanging). */
export function resetRuntimeEngineRosterLoadForTests(): void {
  rosterLoad = null;
  playableEngines = [];
}
