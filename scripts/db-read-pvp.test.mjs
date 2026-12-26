import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gamesQuery, main, summarize, windowFor } from './db-read-pvp.mjs';

// A Thursday. The last full clock hour ends at 12:00, so last7 is
// 2026-11-26 12:00 to 2026-12-03 12:00 UTC.
const NOW = '2026-12-03T12:30:00.000Z';
let nextId = 0;
const game = (startedAt, endedAt, over = {}) => {
  nextId += 1;
  return {
    gameId: `room-${nextId}`,
    mode: 'pvp',
    status: 'completed',
    startedAt,
    endedAt,
    correspondence: false,
    ...over,
  };
};
const hours = (summary) => {
  const { hours_with_pvp, hours_zero, longest_zero_run_hours } = summary.last7;
  return { hours_with_pvp, hours_zero, longest_zero_run_hours };
};

test('no games is twelve zero weeks and 168 empty hours, not a missing answer', () => {
  const summary = summarize([], NOW);
  assert.equal(summary.as_of, NOW);
  assert.equal(summary.hour_basis, 'in_progress');
  assert.equal(summary.weeks.length, 12);
  assert.deepEqual(summary.weeks[0], { week: '2026-09-14', pvp_games: 0, partial: false });
  assert.deepEqual(summary.weeks[11], { week: '2026-11-30', pvp_games: 0, partial: true });
  assert.equal(summary.weeks.filter((week) => week.partial).length, 1);
  assert.equal(summary.last7.pvp_games, 0);
  assert.equal(summary.last7.hours_total, 168);
  assert.deepEqual(hours(summary), {
    hours_with_pvp: 0,
    hours_zero: 168,
    longest_zero_run_hours: 168,
  });
  assert.deepEqual(summary.by_hour_utc, new Array(24).fill(0));
});

test('an empty week between two played ones stays in the series as zero', () => {
  const { weeks } = summarize(
    [
      game('2026-11-17T10:00:00Z', '2026-11-17T10:10:00Z'),
      game('2026-12-01T10:00:00Z', '2026-12-01T10:10:00Z'),
    ],
    NOW,
  );
  assert.deepEqual(weeks.slice(-3), [
    { week: '2026-11-16', pvp_games: 1, partial: false },
    { week: '2026-11-23', pvp_games: 0, partial: false },
    { week: '2026-11-30', pvp_games: 1, partial: true },
  ]);
});

test('weeks turn over at Monday 00:00 UTC by finish time, and the week just finished is full', () => {
  const rows = [
    game('2026-11-29T23:50:00Z', '2026-11-29T23:59:59.999Z'),
    game('2026-11-29T23:50:00Z', '2026-11-30T00:00:00Z'),
  ];
  assert.deepEqual(
    summarize(rows, NOW)
      .weeks.slice(-2)
      .map((week) => week.pvp_games),
    [1, 1],
  );
  // Read at the turn itself: the old week is complete and the new one is empty.
  assert.deepEqual(summarize([rows[0]], '2026-11-30T00:00:00.000Z').weeks.slice(-2), [
    { week: '2026-11-23', pvp_games: 1, partial: false },
    { week: '2026-11-30', pvp_games: 0, partial: true },
  ]);
});

test('a game spanning three hours marks three hours and counts once', () => {
  const summary = summarize([game('2026-12-02T09:50:00Z', '2026-12-02T11:05:00Z')], NOW);
  assert.equal(summary.last7.pvp_games, 1);
  // 11-26 12:00 to 12-02 09:00 is 141 empty hours; 12-02 12:00 to the end is 24.
  assert.deepEqual(hours(summary), {
    hours_with_pvp: 3,
    hours_zero: 165,
    longest_zero_run_hours: 141,
  });
  assert.deepEqual(
    summary.by_hour_utc,
    Array.from({ length: 24 }, (_, hour) => ([9, 10, 11].includes(hour) ? 1 : 0)),
  );
});

test('a game that ends on the hour does not mark the next one', () => {
  const summary = summarize([game('2026-12-02T09:00:00Z', '2026-12-02T10:00:00Z')], NOW);
  assert.equal(summary.last7.hours_with_pvp, 1);
  assert.equal(summary.by_hour_utc[9], 1);
  assert.equal(summary.by_hour_utc[10], 0);
});

test('several games in one hour are several games and one hour', () => {
  const summary = summarize(
    [
      game('2026-12-02T09:05:00Z', '2026-12-02T09:15:00Z'),
      game('2026-12-02T09:16:00Z', '2026-12-02T09:25:00Z'),
      game('2026-12-01T09:05:00Z', '2026-12-01T09:15:00Z'),
    ],
    NOW,
  );
  assert.equal(summary.last7.pvp_games, 3);
  assert.equal(summary.last7.hours_with_pvp, 2);
  assert.equal(summary.by_hour_utc[9], 2);
});

test('games that straddle the window edges mark only the hours inside it', () => {
  const before = summarize([game('2026-11-26T10:30:00Z', '2026-11-26T12:30:00Z')], NOW);
  assert.equal(before.last7.pvp_games, 1);
  assert.equal(before.last7.hours_with_pvp, 1);
  // Finished in the hour being lived through: its two full hours count, the
  // current hour is outside the 168, and so is the finish.
  const current = summarize([game('2026-12-03T10:30:00Z', '2026-12-03T12:10:00Z')], NOW);
  assert.equal(current.last7.pvp_games, 0);
  assert.equal(current.last7.hours_with_pvp, 2);
  const old = summarize([game('2026-11-26T10:30:00Z', '2026-11-26T12:00:00Z')], NOW);
  assert.equal(old.last7.hours_with_pvp, 0);
});

test('a correspondence game covers its hours, and live_only shows them empty', () => {
  const summary = summarize(
    [
      game('2026-11-20T00:00:00Z', '2026-12-03T12:05:00Z', { correspondence: true }),
      game('2026-12-02T09:05:00Z', '2026-12-02T09:15:00Z'),
    ],
    NOW,
  );
  assert.deepEqual(hours(summary), {
    hours_with_pvp: 168,
    hours_zero: 0,
    longest_zero_run_hours: 0,
  });
  assert.deepEqual(summary.last7.live_only, {
    pvp_games: 1,
    hours_with_pvp: 1,
    hours_zero: 167,
    longest_zero_run_hours: 141,
  });
  // 11-20 00:00 on: 13 full days, and 12-03 up to 12:00.
  assert.deepEqual(
    summary.by_hour_utc,
    Array.from({ length: 24 }, (_, hour) => (hour < 12 ? 14 : 13)),
  );
  assert.deepEqual(
    summary.by_hour_utc_live_only,
    Array.from({ length: 24 }, (_, hour) => (hour === 9 ? 1 : 0)),
  );
});

test('planted: a bot game, an aborted game or a running one stops the read instead of counting', () => {
  const real = game('2026-12-02T09:05:00Z', '2026-12-02T09:15:00Z');
  const planted = [
    [{ mode: 'pve' }, /pve completed/],
    [{ mode: 'eve' }, /eve completed/],
    [{ status: 'aborted' }, /pvp aborted/],
    [{ status: 'running', endedAt: null }, /pvp running/],
  ];
  for (const [over, message] of planted) {
    assert.throws(() => summarize([real, { ...real, gameId: 'planted', ...over }], NOW), message);
  }
});

test('planted: bad rows fail instead of producing a misleading count', () => {
  const real = game('2026-12-02T09:05:00Z', '2026-12-02T09:15:00Z');
  assert.throws(() => summarize([real, real], NOW), /Duplicate/);
  for (const over of [{ startedAt: null }, { endedAt: null }, { startedAt: 'bad' }]) {
    assert.throws(() => summarize([{ ...real, ...over }], NOW), /Invalid game times/);
  }
  assert.throws(() => summarize([{ ...real, startedAt: '2026-12-02T10:00:00Z' }], NOW), /Invalid/);
  assert.throws(() => summarize([{ ...real, correspondence: undefined }], NOW), /correspondence/);
  assert.throws(() => summarize([], 'bad'), /Invalid read time/);
});

// Which games the filter drops (bots, aborts, one-sided games, the operator's
// own testing) is proved against Postgres in persistence-counted-games*.test.ts.
// Here: the query is that filter, not a second spelling of it.
test('the query is the canonical people-games filter, with both clauses', async () => {
  const filters = await import('../apps/server/src/persistence-counted-games.ts');
  const sql = gamesQuery(filters);
  assert.ok(sql.includes(`WHERE ${filters.countedPublicGame('g')} AND g.mode = 'pvp'`));
  assert.ok(sql.includes(filters.correspondenceGame('g')));
  assert.match(sql, /g\.status = 'completed'/);
  assert.ok(sql.includes(filters.bothSidesMoved('g')));
  assert.ok(sql.includes(filters.excludedFromStats('g')));
  const milestone = readFileSync(new URL('./db-read-milestone.mjs', import.meta.url), 'utf8');
  assert.match(milestone, /WHERE \$\{countedPublicGame\('g'\)\} AND g\.mode = 'pvp'/);
});

test('the script runs one statement and it is a SELECT', async () => {
  const filters = await import('../apps/server/src/persistence-counted-games.ts');
  const writes =
    /\b(INSERT|UPDATE|DELETE|MERGE|CREATE|DROP|ALTER|TRUNCATE|COPY|GRANT|REVOKE|CALL|DO|SET|BEGIN|COMMIT|LOCK|VACUUM)\b/;
  // Quoted literals go first: 'drop-mini-xiangqi' is a variant, not a statement.
  const sql = gamesQuery(filters).replace(/'[^']*'/g, "''");
  assert.match(sql, /^SELECT /);
  assert.doesNotMatch(sql, new RegExp(writes, 'i'));
  assert.ok(!sql.includes(';'));
  const source = readFileSync(new URL('./db-read-pvp.mjs', import.meta.url), 'utf8');
  assert.equal(source.match(/\.query\(/g).length, 1);
  assert.match(source, /client\.query\(gamesQuery\(filters\)/);
  assert.match(source, /default_transaction_read_only=on/);
  assert.doesNotMatch(source, writes);
  // The assertion itself must bite.
  assert.match('DELETE FROM games', writes);
});

test('main reads the twelve-week window, prints one JSON object and writes the same to --out', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'db-read-pvp-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const out = join(directory, 'pvp.json');
  const logs = [];
  await main(['--out', out], {
    now: NOW,
    readGames: async (window) => {
      assert.deepEqual(window, windowFor(NOW));
      assert.equal(window.from.toISOString(), '2026-09-14T00:00:00.000Z');
      assert.equal(window.to.toISOString(), NOW);
      return [game('2026-12-02T09:05:00Z', '2026-12-02T09:15:00Z')];
    },
    log: (line) => logs.push(line),
  });
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(logs[0]).last7.pvp_games, 1);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), JSON.parse(logs[0]));
});

test('an unknown argument fails before any database access', async () => {
  const readGames = async () => assert.fail('must not access the database');
  await assert.rejects(main(['--weeks', '3'], { readGames }));
});
