#!/usr/bin/env node
// Take one account's rated attempts back out of puzzle ratings (#1457).
//
// Replays every rated puzzle attempt in time order through the server's
// Glicko update (apps/server/src/puzzle-rating-recompute.ts) twice from each
// puzzle's seed, with and without the excluded accounts' attempts on or after
// --since, and writes each touched puzzle as its stored rating plus the
// difference. The seed is not always where prod started a puzzle, and that
// error is the same in both replays, so it cancels. Writes only
// puzzle_ratings rating, deviation and volatility of touched puzzles. Player
// puzzle ratings, attempts, plays and solves, the leaderboard and Storm/Streak
// bests are not touched.
//
// Dry run by default: prints puzzles changed, mean and median shift, the ten
// largest shifts, and the replay's drift from storage (a fidelity read, never
// written). --apply writes in one transaction, holding live attempts off
// puzzle_ratings for the few seconds it takes.
//
// Run once per account and cut-off. The excluded attempts stay on record, so a
// second --apply would take their effect off again. Every apply appends its
// before and after values to the log (default
// ~/.local/share/mistboard/puzzle-rating-recompute.jsonl, --log to change),
// which is also the undo record, and an apply whose accounts and --since match
// a logged one is refused.
//
//   npm run build --workspace @mistboard/server      # this reads dist/
//   DATABASE_URL=… node scripts/recompute-puzzle-ratings.mjs --exclude-user @handle --since 2026-12-12
//
// Production, from a worktree at origin/main with the server built. Dry run
// first, read-only:
//
//   npm run prod:db -- --read-only node scripts/recompute-puzzle-ratings.mjs \
//     --exclude-user @handle --since 2026-12-12
//   npm run prod:db -- node scripts/recompute-puzzle-ratings.mjs \
//     --exclude-user @handle --since 2026-12-12 --apply
//
// --exclude-user takes an account id or @handle and may repeat. --since takes
// an ISO date or instant (a bare date is midnight UTC); without it every rated
// attempt by the account drops out. --json prints the whole report.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { close, init } from '../apps/server/dist/persistence-db.js';
import { recomputePuzzleRatings } from '../apps/server/dist/puzzle-rating-recompute.js';

const { values } = parseArgs({
  options: {
    'exclude-user': { type: 'string', multiple: true },
    since: { type: 'string' },
    apply: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    log: {
      type: 'string',
      default: join(homedir(), '.local/share/mistboard/puzzle-rating-recompute.jsonl'),
    },
  },
});

const excludeUsers = values['exclude-user'] ?? [];
if (excludeUsers.length === 0) {
  console.error('--exclude-user <id|@handle> is required');
  process.exit(2);
}
let since = null;
if (values.since) {
  since = new Date(values.since);
  if (Number.isNaN(since.getTime())) {
    console.error(`--since is not a date: ${values.since}`);
    process.exit(2);
  }
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(2);
}

const fmt = (n) => (n >= 0 ? '+' : '') + n.toFixed(1);
const runKey = (ids, sinceIso) => `${[...ids].sort().join(',')}|${sinceIso ?? ''}`;

function loggedRuns(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

init(databaseUrl);
try {
  const sinceIso = since ? since.toISOString() : null;
  if (values.apply) {
    // Resolve the accounts first (a dry run), so the repeat check keys on ids.
    const preview = await recomputePuzzleRatings({ excludeUsers, since });
    const key = runKey(preview.excludedUserIds, sinceIso);
    const earlier = loggedRuns(values.log).find((run) => run.key === key);
    if (earlier) {
      throw new Error(
        `already applied at ${earlier.appliedAt} (${values.log}); a second apply would ` +
          'take the same attempts off again',
      );
    }
  }
  const report = await recomputePuzzleRatings({ excludeUsers, since, apply: values.apply });
  if (report.applied) {
    mkdirSync(dirname(values.log), { recursive: true });
    appendFileSync(
      values.log,
      `${JSON.stringify({
        key: runKey(report.excludedUserIds, sinceIso),
        appliedAt: new Date().toISOString(),
        excludedUserIds: report.excludedUserIds,
        since: sinceIso,
        puzzles: report.changed.map((c) => ({
          puzzleId: c.puzzleId,
          before: c.before,
          after: c.after,
        })),
      })}\n`,
    );
  }
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      report.applied ? `applied; logged to ${values.log}` : 'dry run (pass --apply to write)',
    );
    console.log(
      `  excluded accounts ${report.excludedUserIds.join(', ') || '(none)'}` +
        `${since ? ` from ${since.toISOString()}` : ''}`,
    );
    console.log(
      `  rated attempts replayed ${report.attemptsReplayed}, excluded ${report.attemptsExcluded}`,
    );
    console.log(`  puzzles changed ${report.changed.length}`);
    console.log(
      `  shift mean ${fmt(report.meanShift)}, median ${fmt(report.medianShift)} rating points`,
    );
    if (report.skippedNoSeed.length) {
      console.log(
        `  left alone, no longer served (no seed): ${report.skippedNoSeed.length} ` +
          `(${report.skippedNoSeed.slice(0, 5).join(', ')}${report.skippedNoSeed.length > 5 ? ', …' : ''})`,
      );
    }
    const { touched, untouched } = report.drift;
    console.log(
      `  replay drift from storage (cancels in the delta, not written): touched ` +
        `${touched.puzzles} puzzles mean ${touched.meanAbs.toFixed(1)}, untouched ` +
        `${untouched.puzzles} mean ${untouched.meanAbs.toFixed(1)}`,
    );
    console.log('  largest shifts:');
    for (const row of report.changed.slice(0, 10)) {
      console.log(
        `    ${row.puzzleId.padEnd(36)} ${row.variant.padEnd(18)} ` +
          `${row.before.rating.toFixed(0).padStart(5)} -> ${row.after.rating.toFixed(0).padStart(5)} ` +
          `(${fmt(row.shift)}), rd ${row.before.rd.toFixed(0)} -> ${row.after.rd.toFixed(0)}, ` +
          `replay miss ${fmt(row.replayMiss)}`,
      );
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await close();
}
