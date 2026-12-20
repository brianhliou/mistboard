#!/usr/bin/env node
// Put one account's puzzle standing back to what it was before a cut-off
// (#1457): its puzzle rating per variant returns to the value it held at
// --since, and Storm and Streak runs from --since on stop counting as bests.
// Attempts, solved counts, puzzle ratings, games and game ratings stay. The
// logic and what each step touches: apps/server/src/account-puzzle-reset.ts.
//
// Dry run by default: prints each value before and after. --apply writes in
// one transaction and appends the before values to the undo log (default
// ~/.local/share/mistboard/account-puzzle-reset.jsonl, --log to change); an
// apply for an account and --since already in the log is refused.
//
//   npm run build --workspace @mistboard/server      # this reads dist/
//   DATABASE_URL=… node scripts/reset-account-puzzle-runs.mjs --user @handle --since 2026-12-12
//
// Production, from a worktree at origin/main with the server built:
//
//   npm run prod:db -- --read-only node scripts/reset-account-puzzle-runs.mjs \
//     --user @handle --since 2026-12-12
//   npm run prod:db -- node scripts/reset-account-puzzle-runs.mjs \
//     --user @handle --since 2026-12-12 --apply
//
// --user takes an account id or @handle. --since takes an ISO date or instant
// (a bare date is midnight UTC). --json prints the whole report.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { resetAccountPuzzleRuns } from '../apps/server/dist/account-puzzle-reset.js';
import { close, init } from '../apps/server/dist/persistence-db.js';

const { values } = parseArgs({
  options: {
    user: { type: 'string' },
    since: { type: 'string' },
    apply: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    log: {
      type: 'string',
      default: join(homedir(), '.local/share/mistboard/account-puzzle-reset.jsonl'),
    },
  },
});

if (!values.user) {
  console.error('--user <id|@handle> is required');
  process.exit(2);
}
if (!values.since) {
  console.error('--since <date> is required');
  process.exit(2);
}
const since = new Date(values.since);
if (Number.isNaN(since.getTime())) {
  console.error(`--since is not a date: ${values.since}`);
  process.exit(2);
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(2);
}

const runKey = (userId, sinceIso) => `${userId}|${sinceIso}`;
function loggedRuns(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
const g = (r) => `${r.rating.toFixed(0)} (rd ${r.rd.toFixed(0)}, vol ${r.volatility.toFixed(4)})`;
const best = (n) => (n === null ? '(row removed)' : String(n));

init(databaseUrl);
try {
  if (values.apply) {
    const preview = await resetAccountPuzzleRuns({ user: values.user, since });
    const earlier = loggedRuns(values.log).find(
      (run) => run.key === runKey(preview.userId, preview.since),
    );
    if (earlier) {
      throw new Error(
        `already applied at ${earlier.appliedAt} (${values.log}); undo from that record first`,
      );
    }
  }
  const report = await resetAccountPuzzleRuns({ user: values.user, since, apply: values.apply });
  if (report.applied) {
    mkdirSync(dirname(values.log), { recursive: true });
    appendFileSync(
      values.log,
      `${JSON.stringify({
        key: runKey(report.userId, report.since),
        appliedAt: new Date().toISOString(),
        userId: report.userId,
        handle: report.handle,
        since: report.since,
        ratings: report.ratings.map((r) => ({
          variant: r.variant,
          before: r.before,
          after: r.after,
        })),
        stormBests: report.storm.days,
        stormRuns: report.storm.runs,
        streakRuns: report.streak.runs,
      })}\n`,
    );
  }
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      report.applied ? `applied; undo record in ${values.log}` : 'dry run (pass --apply to write)',
    );
    console.log(`  account @${report.handle} (${report.userId}), cut-off ${report.since}`);
    console.log('  puzzle rating:');
    if (report.ratings.length === 0) console.log('    no rated attempts since the cut-off');
    for (const r of report.ratings) {
      console.log(
        `    ${r.variant.padEnd(18)} ${g(r.before)} -> ${g(r.after)} ` +
          `[${r.source}; ${r.ratedBefore} rated before, ${r.ratedSince} since, ` +
          `peak since ${r.peakSince ?? '-'}]`,
      );
    }
    console.log(`  Storm best ${report.storm.bestBefore} -> ${report.storm.bestAfter}`);
    for (const d of report.storm.days) {
      console.log(`    day ${d.day}: ${best(d.before)} -> ${best(d.after)}`);
    }
    console.log(`    runs voided ${report.storm.runs.length}`);
    for (const run of report.storm.runs.slice(0, 10)) {
      console.log(`      ${run.runId} ${run.createdAt} best ${run.bestScore}`);
    }
    if (report.storm.runs.length > 10) console.log(`      … ${report.storm.runs.length - 10} more`);
    console.log(`  Streak best ${report.streak.bestBefore} -> ${report.streak.bestAfter}`);
    console.log(`    runs voided ${report.streak.runs.length}`);
    for (const run of report.streak.runs.slice(0, 10)) {
      console.log(`      ${run.runId} ${run.createdAt} best ${run.bestScore}`);
    }
    if (report.streak.runs.length > 10)
      console.log(`      … ${report.streak.runs.length - 10} more`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await close();
}
