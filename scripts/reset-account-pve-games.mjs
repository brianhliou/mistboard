#!/usr/bin/env node
// Remove one account's program-played games in a time window, and the
// achievements they earned, keeping the rest of the account (#1458).
//
// Selects the account's finished PvE games (completed or aborted) that ended in
// [--since, --until) where every other seat is a first-party bot or engine. A
// game with another person or a guest is never touched. A selected game whose
// rating moved stops the run. Dry run by default: prints the rooms (by UTC day,
// variant, opponent and result), the rows keyed to them, the achievement rows
// that would go and which of them the remaining games earn again.
//
// --apply writes a JSON backup of every row it deletes (games, participants,
// events, seat tokens, chat, analysis and every other room-keyed table, plus
// the achievement rows) under --dir, deletes in one transaction, then re-runs
// the normal achievement derivation for the account. A second apply for the
// same account and window is refused from <dir>/applied.jsonl. Undo: restore
// the backup's tables (games and game_participants first).
//
//   npm run build --workspace @mistboard/server      # this reads dist/
//   DATABASE_URL=… node scripts/reset-account-pve-games.mjs @handle --since … --until …
//
// Production, from a worktree at origin/main with the server built:
//   npm run prod:db -- --read-only node scripts/reset-account-pve-games.mjs @handle \
//     --since 2026-12-10T00:00:00Z --until 2026-12-12T00:00:00Z
//   npm run prod:db -- node scripts/reset-account-pve-games.mjs @handle \
//     --since 2026-12-10T00:00:00Z --until 2026-12-12T00:00:00Z --apply
// Flags: --json prints the whole report; --dir overrides
// ~/.local/share/mistboard/account-games-reset.

import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    since: { type: 'string' },
    until: { type: 'string' },
    apply: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    dir: { type: 'string' },
  },
});

const user = positionals[0];
if (!user || !values.since || !values.until) {
  console.error(
    'usage: reset-account-pve-games.mjs <email|@handle|id> --since <ISO UTC> --until <ISO UTC> [--apply] [--json] [--dir <path>]',
  );
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required (prod: run through `npm run prod:db --`)');
  process.exit(2);
}
const since = new Date(values.since);
const until = new Date(values.until);
for (const [name, date] of [
  ['--since', since],
  ['--until', until],
]) {
  if (Number.isNaN(date.getTime())) {
    console.error(`${name} is not a date`);
    process.exit(2);
  }
}

const { init, close } = await import('../apps/server/dist/persistence-db.js');
const { resetAccountGames } = await import('../apps/server/dist/account-games-reset.js');

const line = (label, record) =>
  `${label}: ${
    Object.entries(record)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, n]) => `${k} ${n}`)
      .join(', ') || 'none'
  }`;

try {
  init(process.env.DATABASE_URL);
  const report = await resetAccountGames({
    user,
    since,
    until,
    apply: values.apply,
    ...(values.dir ? { dir: values.dir } : {}),
  });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `${report.applied ? 'APPLIED' : values.apply ? 'NOTHING TO APPLY' : 'DRY RUN'} @${report.handle} (${report.userId})`,
    );
    console.log(`window: ${report.since} to ${report.until}`);
    console.log(`program-played rooms: ${report.rooms.length}`);
    console.log(line('by UTC day', report.byDay));
    console.log(line('by variant', report.byVariant));
    console.log(line('by opponent', report.byOpponent));
    console.log(line('by result', report.byResult));
    console.log(`kept in window (games with people or guests): ${report.keptInWindow}`);
    console.log(
      line(
        'rows keyed to the rooms',
        Object.fromEntries(Object.entries(report.rows).filter(([, n]) => n > 0)),
      ),
    );
    if (report.playerReports > 0) {
      console.log(`player reports naming a removed room (kept): ${report.playerReports}`);
    }
    const a = report.achievements;
    console.log(`achievements removed: ${a.removed.length}`);
    for (const r of a.removed) {
      console.log(
        `  - ${r.achievementId} ${r.awardedAt} ${r.sourceKind}:${r.sourceId} (${r.reason})`,
      );
    }
    console.log(`achievements earned again by what remains: ${a.reAwarded.length}`);
    for (const r of a.reAwarded) {
      console.log(`  + ${r.achievementId} ${r.awardedAt} ${r.sourceKind}:${r.sourceId}`);
    }
    if (a.otherPending.length > 0) {
      console.log(`other awards the account is owed (also written): ${a.otherPending.length}`);
      for (const r of a.otherPending) console.log(`  + ${r.achievementId} ${r.awardedAt}`);
    }
    if (a.awarded) console.log(`derivation wrote: ${a.awarded.length}`);
    console.log(
      `finished games: ${report.before.games} -> ${report.after.games}; achievements: ${report.before.achievements} -> ${report.after.achievements}${report.applied ? '' : ' (predicted)'}`,
    );
    if (report.backupPath) console.log(`backup: ${report.backupPath}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await close();
}
