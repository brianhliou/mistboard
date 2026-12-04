// The wait in safe-deploy.mjs: poll /api/server-status until active games hit
// zero or the window runs out, and fail fast when the wait can no longer mean
// anything.
//
// 2026-11-28: the Mac slept on battery mid-release and this wait never came
// back. Two signals now end it at once instead of hanging:
// - the server reports `restartAt: null`: no drain is active any more (it
//   lapsed or was cancelled), so waiting for zero would deploy into a site
//   that is taking new games again;
// - the wall clock moved far more than one poll interval across a single
//   sleep: the machine was asleep, and the drain we started may have lapsed.
//
// Clock, sleep and fetch are injected so the test drives both cases directly.

export const DRAIN_LOST_EXIT = 5;

/** A gap past this across one poll's sleep means the machine was asleep. */
export function sleepJumpThresholdMs(pollMs) {
  return Math.max(3 * pollMs, pollMs + 60_000);
}

/**
 * @param {{
 *   initialActive: number,
 *   windowMs: number,
 *   pollMs: number,
 *   fetchStatus: () => Promise<{ status: number, body: any }>,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: (line: string) => void,
 *   logError?: (line: string) => void,
 *   jumpThresholdMs?: number,
 * }} input
 * @returns {Promise<{ remainingActive: number }>}
 */
export async function waitForDrainToZero(input) {
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = input.log ?? ((line) => console.log(line));
  const logError = input.logError ?? ((line) => console.error(line));
  const { pollMs, windowMs } = input;
  const jumpThresholdMs = input.jumpThresholdMs ?? sleepJumpThresholdMs(pollMs);

  const deadline = now() + windowMs;
  let remainingActive = input.initialActive;
  while (remainingActive > 0 && now() < deadline) {
    const sleptFrom = now();
    await sleep(pollMs);
    const gapMs = now() - sleptFrom;
    if (gapMs > jumpThresholdMs) {
      throw drainLost(
        `wall clock jumped ${humanMs(gapMs)} across a ${humanMs(pollMs)} poll: the machine slept ` +
          'mid-drain, so the drain may have lapsed. Keep the Mac awake (plugged in, lid open) and re-run the release.',
      );
    }
    const tick = await input.fetchStatus();
    if (tick.status !== 200) {
      logError(`poll: status ${tick.status}. Retrying next tick.`);
      continue;
    }
    if (tick.body?.restartAt == null) {
      throw drainLost(
        'server reports no active drain (restartAt is null): it lapsed or was cancelled, ' +
          'so the site is taking new games again. Re-run the release.',
      );
    }
    remainingActive = tick.body.activeGames;
    const remainingMs = Math.max(0, deadline - now());
    log(`active=${remainingActive} window-remaining=${humanMs(remainingMs)}`);
  }
  return { remainingActive };
}

function drainLost(message) {
  const err = new Error(message);
  err.exitCode = DRAIN_LOST_EXIT;
  return err;
}

export function humanMs(ms) {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 100) / 10;
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s - m * 60);
  return rem > 0 ? `${m}m${rem}s` : `${m}m`;
}
