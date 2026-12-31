#!/usr/bin/env node
// Put one account's puzzle standing back to what it was before a cut-off
// (#1457): its puzzle rating per variant returns to the value it held at
// --since, Storm and Streak runs from --since on stop counting as bests, and
// its rated attempts from --since on become rated = false, so the profile's
// puzzle rating chart and activity feed drop them, and its attempt and solved
// counts go down by what they added. The attempt rows stay on record (the
// owner's history and solve streak still read them). Puzzle ratings, games and
// game ratings stay. The logic and what each step touches:
// apps/server/src/account-puzzle-reset.ts.
//
// Take the account's effect off puzzle ratings first
// (scripts/recompute-puzzle-ratings.mjs): its replay reads rated attempts
// only, so once they are voided it cannot. An apply that would void attempts is
// refused until that script's log (--recompute-log) holds a run covering the
// account and --since; --skip-recompute-check overrides when it ran elsewhere.
//
// --void-attempts runs the attempts step alone, for an account reset before
// that step existed. It is keyed apart from the full reset, so it runs once.
//
// Dry run by default: prints each value before and after. --apply writes in
// one transaction and appends the before values to the undo log (default
// ~/.local/share/mistboard/account-puzzle-reset.jsonl, --log to change); an
// apply for an account, --since and step already in the log is refused.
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

import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  resetAccountPuzzleRuns,
  voidAccountPuzzleAttempts,
} from '../apps/server/dist/account-puzzle-reset.js';
import {
  appendResetLog,
  readResetLog,
  recomputeCovers,
  refuseLoggedRepeat,
  resetLogKey,
  resetLogRecord,
  voidLogRecord,
} from '../apps/server/dist/account-puzzle-reset-log.js';
import { close, init } from '../apps/server/dist/persistence-db.js';

const { values } = parseArgs({
  options: {
    user: { type: 'string' },
    since: { type: 'string' },
    apply: { type: 'boolean', default: false },
    'void-attempts': { type: 'boolean', default: false },
    'skip-recompute-check': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    log: {
      type: 'string',
      default: join(homedir(), '.local/share/mistboard/account-puzzle-reset.jsonl'),
    },
    'recompute-log': {
      type: 'string',
      default: join(homedir(), '.local/share/mistboard/puzzle-rating-recompute.jsonl'),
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

const voidOnly = values['void-attempts'];
const step = voidOnly ? 'void-attempts' : 'reset';
const run = (apply) =>
  voidOnly
    ? voidAccountPuzzleAttempts({ user: values.user, since, apply })
    : resetAccountPuzzleRuns({ user: values.user, since, apply });

const g = (r) => `${r.rating.toFixed(0)} (rd ${r.rd.toFixed(0)}, vol ${r.volatility.toFixed(4)})`;
const best = (n) => (n === null ? '(row removed)' : String(n));
const counters = (c) =>
  `attempts ${c.attempts}, solved ${c.solved}, last rated ${c.lastRatedAt ?? '-'}`;

function printAttempts(attempts) {
  const solved = attempts.voided.filter((a) => a.solved).length;
  console.log(
    `  rated attempts voided ${attempts.voided.length} ` +
      `(${solved} solved, ${attempts.voided.length - solved} failed)`,
  );
  for (const d of attempts.days) {
    console.log(`    ${d.day} UTC: ${d.solved} solved, ${d.failed} failed`);
  }
  for (const c of attempts.counters) {
    console.log(`    ${c.variant.padEnd(18)} ${counters(c.before)}`);
    console.log(`    ${''.padEnd(18)} -> ${counters(c.after)}`);
  }
}

init(databaseUrl);
try {
  if (values.apply) {
    const preview = await run(false);
    refuseLoggedRepeat(values.log, resetLogKey(preview.userId, preview.since, step));
    if (
      preview.attempts.voided.length > 0 &&
      !values['skip-recompute-check'] &&
      !recomputeCovers(readResetLog(values['recompute-log']), preview.userId, since)
    ) {
      throw new Error(
        `no puzzle rating recompute for this account from ${preview.since} in ` +
          `${values['recompute-log']}: run scripts/recompute-puzzle-ratings.mjs --exclude-user ` +
          `${values.user} --since ${values.since} --apply first (it cannot see voided attempts), ` +
          'or pass --skip-recompute-check if it ran elsewhere',
      );
    }
  }
  const report = await run(values.apply);
  if (report.applied) {
    const appliedAt = new Date().toISOString();
    appendResetLog(
      values.log,
      voidOnly ? voidLogRecord(report, appliedAt) : resetLogRecord(report, appliedAt),
    );
  }
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      report.applied ? `applied; undo record in ${values.log}` : 'dry run (pass --apply to write)',
    );
    console.log(`  account @${report.handle} (${report.userId}), cut-off ${report.since}`);
    if (!voidOnly) {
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
      for (const r of report.storm.runs.slice(0, 10)) {
        console.log(`      ${r.runId} ${r.createdAt} best ${r.bestScore}`);
      }
      if (report.storm.runs.length > 10)
        console.log(`      … ${report.storm.runs.length - 10} more`);
      console.log(`  Streak best ${report.streak.bestBefore} -> ${report.streak.bestAfter}`);
      console.log(`    runs voided ${report.streak.runs.length}`);
      for (const r of report.streak.runs.slice(0, 10)) {
        console.log(`      ${r.runId} ${r.createdAt} best ${r.bestScore}`);
      }
      if (report.streak.runs.length > 10)
        console.log(`      … ${report.streak.runs.length - 10} more`);
    }
    printAttempts(report.attempts);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await close();
}
