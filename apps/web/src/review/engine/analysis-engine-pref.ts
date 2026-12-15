// Persisted "local engine on" choice for the standalone /analysis boards.
//
// One key for every board on the shared analysis routes, so a reader who turns
// the engine on keeps it on across a refresh, an in-place import, Back and
// Forward, and a switch to another variant. Go, Gomoku and Chinese checkers
// predate it and keep their own keys (their review mounts set `localEngine`
// themselves). Defaults OFF: a first visit does not start a worker unasked.

export const ANALYSIS_ENGINE_PREF_KEY = 'mistboard.review.analysis.localEngine';

/** Read the stored choice. Missing, malformed or unreadable storage (Safari
 *  private mode throws on access) all fall back to off. */
export function readAnalysisEngineOn(): boolean {
  try {
    return window.localStorage.getItem(ANALYSIS_ENGINE_PREF_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Persist the choice. A storage failure is not worth breaking the toggle
 *  over: the panel still holds its state for this page. */
export function writeAnalysisEngineOn(on: boolean): void {
  try {
    window.localStorage.setItem(ANALYSIS_ENGINE_PREF_KEY, on ? 'on' : 'off');
  } catch {
    // ignore
  }
}

/** The tree review's `localEngine` config for an analysis board. */
export function analysisLocalEngine(): { enabled: boolean; onToggle(on: boolean): void } {
  return { enabled: readAnalysisEngineOn(), onToggle: writeAnalysisEngineOn };
}
