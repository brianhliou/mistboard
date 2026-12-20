#!/usr/bin/env node
// Rebuild puzzle ratings without one account's rated attempts (#1457).
//
// Replays every rated puzzle attempt in time order through the server's
// Glicko update (apps/server/src/puzzle-rating-recompute.ts), rebuilding each
// puzzle from its seed and leaving out the attempts of the excluded accounts
// on or after --since. Writes only puzzle_ratings rating, deviation and
// volatility. Player puzzle ratings, attempts, plays and solves, the
// leaderboard and Storm/Streak bests are not touched.
//
// By default only puzzles an excluded attempt touched are written; --all
// writes the full replay, which also moves puzzles whose seed or opponents'
// starting ratings changed since they were rated (the dry run prints that
// drift either way).
//
// Dry run by default: prints puzzles changed, mean and median shift, and the
// ten largest shifts. --apply writes in one transaction, holding live attempts
// off puzzle_ratings for the few seconds it takes.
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

import { parseArgs } from 'node:util';
import { close, init } from '../apps/server/dist/persistence-db.js';
import { recomputePuzzleRatings } from '../apps/server/dist/puzzle-rating-recompute.js';

const { values } = parseArgs({
  options: {
    'exclude-user': { type: 'string', multiple: true },
    since: { type: 'string' },
    apply: { type: 'boolean', default: false },
    all: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
});

const excludeUsers = values['exclude-user'] ?? [];
if (excludeUsers.length === 0 && !values.all) {
  console.error('--exclude-user <id|@handle> is required (or --all for a plain rebuild)');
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

init(databaseUrl);
try {
  const report = await recomputePuzzleRatings({
    excludeUsers,
    since,
    apply: values.apply,
    scope: values.all ? 'all' : 'excluded',
  });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `${report.applied ? 'applied' : 'dry run (pass --apply to write)'}; scope ${report.scope}`,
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
    console.log(
      `  replay drift outside scope: ${report.drift.puzzles} puzzles differ by 1+ point, ` +
        `mean ${report.drift.meanAbs.toFixed(1)} (not written${report.scope === 'all' ? '' : '; --all would'})`,
    );
    console.log('  largest shifts:');
    for (const row of report.changed.slice(0, 10)) {
      console.log(
        `    ${row.puzzleId.padEnd(36)} ${row.variant.padEnd(18)} ` +
          `${row.before.rating.toFixed(0).padStart(5)} -> ${row.after.rating.toFixed(0).padStart(5)} ` +
          `(${fmt(row.shift)}), rd ${row.before.rd.toFixed(0)} -> ${row.after.rd.toFixed(0)}`,
      );
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await close();
}
