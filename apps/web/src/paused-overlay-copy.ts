// Which sentence the paused board shows (#1301).
//
// A restart pauses every live game and the socket drops right after. While it
// is down the restart is still happening, so the board says so. Once this
// client is connected again the new build is up and the game is only waiting
// for the player to move (or the grace window), so "is restarting" would be
// stale: the board says the server has restarted and what the game waits on.
// An engine failure keeps its own sentence; any other pause reason (admin)
// keeps the generic one.

export type PausedOverlayInput = {
  connected: boolean;
  // Chess-stack rooms send why they paused; tenant rooms pause only for a
  // restart (shutdown, or an orphaned room the new build adopted), so they
  // pass 'shutdown'.
  pauseReason: string | null;
};

export type PausedOverlayKeys = {
  title: 'live.pausedTitle' | 'live.pausedEngineStopped';
  body: 'live.pausedBody' | 'live.pausedAfterRestartBody' | 'live.pausedEngineStoppedBody';
};

export function pausedOverlayKeys(input: PausedOverlayInput): PausedOverlayKeys {
  if (input.pauseReason === 'engine-error') {
    return { title: 'live.pausedEngineStopped', body: 'live.pausedEngineStoppedBody' };
  }
  if (input.connected && (input.pauseReason === 'shutdown' || input.pauseReason === 'orphaned')) {
    return { title: 'live.pausedTitle', body: 'live.pausedAfterRestartBody' };
  }
  return { title: 'live.pausedTitle', body: 'live.pausedBody' };
}
