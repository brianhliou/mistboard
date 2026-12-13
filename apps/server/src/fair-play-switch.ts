// The fair-play scorer's admin switch (migration 237, decided 2026-12-13).
// Three states, read by the scorer at the top of every tick, so a change takes
// effect on the next tick with no restart:
//   off     nothing runs (the default, and what a missing row means);
//   timing  timing signals only; no engine analysis is queued;
//   full    timing, then engine agreement through the analysis queue.
// MISTBOARD_FAIR_PLAY_SCORER=off is a hard kill above the switch: the scorer
// is never started and the switch reads as off whatever the row says.
// Admin-only: routes/fair-play-admin.ts is the only reader and writer.

import { getPool } from './persistence-db.js';
import type { FairPlaySummaryDb } from './persistence-fair-play-summary.js';

export const FAIR_PLAY_MODES = ['off', 'timing', 'full'] as const;
export type FairPlayMode = (typeof FAIR_PLAY_MODES)[number];

export type FairPlaySwitchState = {
  /** What the row says. */
  mode: FairPlayMode;
  /** What the scorer does: off whenever the env hard kill is set. */
  effectiveMode: FairPlayMode;
  hardKilled: boolean;
  changedAt: Date | null;
  changedBy: string | null;
  /** When it last went from off to timing or full. */
  onSince: Date | null;
};

export function isFairPlayMode(value: unknown): value is FairPlayMode {
  return typeof value === 'string' && (FAIR_PLAY_MODES as readonly string[]).includes(value);
}

/** The env hard kill: MISTBOARD_FAIR_PLAY_SCORER=off. Any other value, or none,
 * leaves the admin switch in charge. */
export function fairPlayHardKilled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MISTBOARD_FAIR_PLAY_SCORER === 'off';
}

export function effectiveFairPlayMode(
  stored: FairPlayMode,
  env: NodeJS.ProcessEnv = process.env,
): FairPlayMode {
  return fairPlayHardKilled(env) ? 'off' : stored;
}

type SwitchRow = {
  mode: string;
  changed_at: Date;
  changed_by: string | null;
  on_since: Date | null;
};

function toState(row: SwitchRow | undefined, env: NodeJS.ProcessEnv): FairPlaySwitchState {
  const mode: FairPlayMode = row && isFairPlayMode(row.mode) ? row.mode : 'off';
  return {
    mode,
    effectiveMode: effectiveFairPlayMode(mode, env),
    hardKilled: fairPlayHardKilled(env),
    changedAt: row?.changed_at ?? null,
    changedBy: row?.changed_by ?? null,
    onSince: row?.on_since ?? null,
  };
}

export async function readFairPlaySwitch(
  db: FairPlaySummaryDb = getPool(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<FairPlaySwitchState> {
  const { rows } = await db.query<SwitchRow>(
    'SELECT mode, changed_at, changed_by, on_since FROM fair_play_switch WHERE id = 1',
    [],
  );
  return toState(rows[0], env);
}

/** Set the switch. on_since moves only on a change from off to on; a change
 * between timing and full keeps it. Writing the same mode again changes nothing. */
export async function writeFairPlaySwitch(
  mode: FairPlayMode,
  accountId: string | null,
  db: FairPlaySummaryDb = getPool(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<FairPlaySwitchState> {
  if (!isFairPlayMode(mode)) throw new Error(`unknown fair-play mode: ${String(mode)}`);
  const { rows } = await db.query<SwitchRow>(
    `INSERT INTO fair_play_switch (id, mode, changed_at, changed_by, on_since)
     VALUES (1, $1::text, now(), $2::text, CASE WHEN $1::text = 'off' THEN NULL ELSE now() END)
     ON CONFLICT (id) DO UPDATE SET
       mode = EXCLUDED.mode,
       changed_at = CASE WHEN fair_play_switch.mode = EXCLUDED.mode
                         THEN fair_play_switch.changed_at ELSE now() END,
       changed_by = CASE WHEN fair_play_switch.mode = EXCLUDED.mode
                         THEN fair_play_switch.changed_by ELSE EXCLUDED.changed_by END,
       on_since = CASE WHEN fair_play_switch.mode = 'off' AND EXCLUDED.mode <> 'off'
                       THEN now() ELSE fair_play_switch.on_since END
     RETURNING mode, changed_at, changed_by, on_since`,
    [mode, accountId],
  );
  return toState(rows[0], env);
}

/** The mode the scorer runs this tick. A failed read is off: the scorer never
 * runs on a guess. */
export async function fairPlayModeForTick(
  db: FairPlaySummaryDb = getPool(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<FairPlayMode> {
  if (fairPlayHardKilled(env)) return 'off';
  try {
    return (await readFairPlaySwitch(db, env)).effectiveMode;
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        kind: 'fair_play_switch_read_failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return 'off';
  }
}
