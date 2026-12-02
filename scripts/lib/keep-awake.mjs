// Keep the Mac awake for the length of a release.
//
// 2026-11-28: the Mac slept on battery with the lid closed mid-release, and the
// drain wait in safe-deploy.mjs never came back. `caffeinate -i` holds off idle
// sleep and `-s` system sleep (honoured on AC power only); `-w <pid>` ties the
// assertion to this release's process, so it ends when the release does, even
// on a crash. No assertion survives closing the lid on battery, so that case
// gets a warning instead of a guarantee.
//
// Everything is injectable so the test can run on any platform.

import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';

/**
 * @param {{
 *   platform?: string,
 *   pid?: number,
 *   spawn?: typeof nodeSpawn,
 *   spawnSync?: typeof nodeSpawnSync,
 *   warn?: (line: string) => void,
 *   log?: (line: string) => void,
 * }} [deps]
 * @returns {{ caffeinated: boolean, onBattery: boolean | null, skipped: string | null }}
 */
export function keepAwakeForRelease(deps = {}) {
  const platform = deps.platform ?? process.platform;
  const pid = deps.pid ?? process.pid;
  const spawn = deps.spawn ?? nodeSpawn;
  const spawnSync = deps.spawnSync ?? nodeSpawnSync;
  const warn = deps.warn ?? ((line) => console.warn(line));
  const log = deps.log ?? ((line) => console.log(line));

  if (platform !== 'darwin') {
    return { caffeinated: false, onBattery: null, skipped: `platform ${platform}` };
  }

  let caffeinated = false;
  try {
    const child = spawn('caffeinate', ['-is', '-w', String(pid)], {
      stdio: 'ignore',
      detached: false,
    });
    // A missing binary reports through 'error', not a throw.
    child.on?.('error', (err) =>
      warn(`warn: caffeinate failed (${err.message}); the Mac may sleep mid-release`),
    );
    // Never let the assertion hold the release process open.
    child.unref?.();
    caffeinated = true;
    log(`keep-awake: caffeinate -is -w ${pid}`);
  } catch (err) {
    warn(`warn: caffeinate failed (${err.message}); the Mac may sleep mid-release`);
  }

  const onBattery = readOnBattery(spawnSync);
  if (onBattery) {
    warn(
      'warn: running on battery. caffeinate cannot stop sleep with the lid closed on battery; ' +
        'plug in or keep the lid open until the release finishes.',
    );
  }
  return { caffeinated, onBattery, skipped: null };
}

/** True on battery, false on AC, null when pmset could not be read. */
export function readOnBattery(spawnSync = nodeSpawnSync) {
  try {
    const result = spawnSync('pmset', ['-g', 'batt'], { encoding: 'utf8', timeout: 5_000 });
    if (result.status !== 0 || typeof result.stdout !== 'string') return null;
    return parsePmsetOnBattery(result.stdout);
  } catch {
    return null;
  }
}

/** `pmset -g batt` opens with "Now drawing from 'Battery Power'" or "'AC Power'". */
export function parsePmsetOnBattery(output) {
  const match = /drawing from '([^']+)'/.exec(output);
  if (!match) return null;
  return match[1] === 'Battery Power';
}
