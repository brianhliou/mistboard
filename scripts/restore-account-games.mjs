#!/usr/bin/env node
// Put named rooms back from an account games reset backup (#1481): for a game
// the reset (scripts/reset-account-pve-games.mjs, #1458) removed that turns
// out to have been played by hand.
//
// Dry run by default: prints the rows the backup holds for the rooms and
// refuses a room that is not in the backup or that exists again. --apply
// inserts every backed-up row keyed to the rooms in one transaction, parents
// first, then re-runs the normal achievement derivation for the account and
// appends a line to <dir>/restored.jsonl.
//
//   npm run build --workspace @mistboard/server      # this reads dist/
//   DATABASE_URL=… node scripts/restore-account-games.mjs <backup.json> <roomId> [<roomId> …]
//
// Production, from a worktree with the server built:
//   npm run prod:db -- --read-only node scripts/restore-account-games.mjs <backup.json> <roomId>
//   npm run prod:db -- node scripts/restore-account-games.mjs <backup.json> <roomId> --apply
// Flags: --json prints the whole report; --dir overrides
// ~/.local/share/mistboard/account-games-reset.

import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    apply: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    dir: { type: 'string' },
  },
});

const [backupPath, ...roomIds] = positionals;
if (!backupPath || roomIds.length === 0) {
  console.error(
    'usage: restore-account-games.mjs <backup.json> <roomId> [<roomId> …] [--apply] [--json] [--dir <path>]',
  );
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required (prod: run through `npm run prod:db --`)');
  process.exit(2);
}

const { init, close } = await import('../apps/server/dist/persistence-db.js');
const { restoreAccountGames } = await import('../apps/server/dist/account-games-reset.js');

try {
  init(process.env.DATABASE_URL);
  const report = await restoreAccountGames({
    backupPath,
    roomIds,
    apply: values.apply,
    ...(values.dir ? { dir: values.dir } : {}),
  });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${report.applied ? 'RESTORED' : 'DRY RUN'} @${report.handle} (${report.userId})`);
    console.log(`rooms: ${report.roomIds.join(', ')}`);
    console.log(
      `rows: ${
        Object.entries(report.rows)
          .filter(([, n]) => n > 0)
          .map(([table, n]) => `${table} ${n}`)
          .join(', ') || 'none'
      }`,
    );
    if (report.awarded) {
      console.log(`derivation wrote: ${report.awarded.length}`);
      for (const a of report.awarded) {
        console.log(`  + ${a.achievementId} ${a.awardedAt} ${a.sourceKind}:${a.sourceId}`);
      }
    }
    const after = report.after ?? report.before;
    console.log(
      `finished games: ${report.before.games} -> ${after.games}; achievements: ${report.before.achievements} -> ${after.achievements}`,
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await close();
}
