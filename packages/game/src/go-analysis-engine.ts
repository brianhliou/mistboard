// Which analyses came from KataGo. In its own file because analysis.ts needs it
// and go-analysis.ts builds on analysis.ts.

/** Engine ids written by the KataGo analysis of a Go game start with this. */
export const GO_ANALYSIS_ENGINE_PREFIX = 'katago-go';

export function isGoAnalysisEngine(engineId: string | null | undefined): boolean {
  return engineId?.startsWith(GO_ANALYSIS_ENGINE_PREFIX) ?? false;
}
