// The local undo log of scripts/reset-account-puzzle-runs.mjs (#1457): one
// JSON line per apply, keyed so the same reset is never applied twice. Kept
// here, not in the script, so the repeat refusal and the record's contents are
// tested against a database.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  AccountPuzzleAttemptVoidReport,
  AccountPuzzleResetReport,
} from './account-puzzle-reset.js';

export type ResetLogStep = 'reset' | 'void-attempts';

// A full reset keeps the key it had before the attempts step existed, so a
// reset logged then still refuses a repeat.
export function resetLogKey(userId: string, sinceIso: string, step: ResetLogStep): string {
  return step === 'reset' ? `${userId}|${sinceIso}` : `${userId}|${sinceIso}|${step}`;
}

export function readResetLog(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** Throws when the log already holds an apply with this key. */
export function refuseLoggedRepeat(path: string, key: string): void {
  const earlier = readResetLog(path).find((run) => run.key === key);
  if (earlier) {
    throw new Error(
      `already applied at ${String(earlier.appliedAt)} (${path}); undo from that record first`,
    );
  }
}

export function appendResetLog(path: string, record: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

// What undoes step 4: set rated = true on each listed (userId, puzzleId) and
// write each variant's counters `before` back.
const attemptUndo = (attempts: AccountPuzzleResetReport['attempts']) => ({
  voidedAttempts: attempts.voided,
  attemptCounters: attempts.counters,
});

export function resetLogRecord(
  report: AccountPuzzleResetReport,
  appliedAt: string,
): Record<string, unknown> {
  return {
    key: resetLogKey(report.userId, report.since, 'reset'),
    appliedAt,
    userId: report.userId,
    handle: report.handle,
    since: report.since,
    ratings: report.ratings.map((r) => ({ variant: r.variant, before: r.before, after: r.after })),
    stormBests: report.storm.days,
    stormRuns: report.storm.runs,
    streakRuns: report.streak.runs,
    ...attemptUndo(report.attempts),
  };
}

export function voidLogRecord(
  report: AccountPuzzleAttemptVoidReport,
  appliedAt: string,
): Record<string, unknown> {
  return {
    key: resetLogKey(report.userId, report.since, 'void-attempts'),
    step: 'void-attempts',
    appliedAt,
    userId: report.userId,
    handle: report.handle,
    since: report.since,
    ...attemptUndo(report.attempts),
  };
}

/**
 * Whether scripts/recompute-puzzle-ratings.mjs has taken this account's
 * attempts from `since` on off puzzle ratings (its log, `runs`). Its replay
 * reads rated attempts only, so once they are voided it can no longer.
 */
export function recomputeCovers(
  runs: readonly Record<string, unknown>[],
  userId: string,
  since: Date,
): boolean {
  return runs.some((run) => {
    const ids = Array.isArray(run.excludedUserIds) ? run.excludedUserIds : [];
    if (!ids.includes(userId)) return false;
    // No --since: every attempt by the account was taken off.
    if (run.since === null || run.since === undefined) return true;
    return new Date(String(run.since)).getTime() <= since.getTime();
  });
}
