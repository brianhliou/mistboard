#!/usr/bin/env node
// Read-only: games between people per week, and how much of the clock has one.
// SELECT only: the db-read- prefix is a contract. The one thing written is the
// local --out file. Run it through tsx so the filter is imported:
//
//   npm run prod:db -- npx tsx scripts/db-read-pvp.mjs [--out pvp.json]
//
// A game between people is countedPublicGame('g') AND g.mode = 'pvp', both read
// from persistence-counted-games.ts, the same filter db-read-milestone.mjs
// (gamesBetweenPeople) and db-read-cross-border.mjs use: completed, both sides
// moved, since launch, a variant that is live and public, and no seat of a
// stats-excluded account unless everyone opposite is a real person. Live and
// correspondence games both count; see live_only below.
//
// Weeks are Monday 00:00 UTC by finish time, the newest one partial. The /stats
// chart uses Pacific Mondays, so a Sunday evening there can land a week later
// here.
//
// Hours: an hour has PvP when a game was in progress during it: started before
// the hour ended, finished after it began. Two limits come from the table:
// - started_at is when the room opened, not the first move. The wait is small:
//   1 of 535 live games in the 35 days to 2026-12-25 waited over 10 minutes.
// - A game counts once it has finished, so hours covered only by a game still
//   being played read as zero until it ends. For correspondence that is weeks.
// last7 is the last 168 full clock hours; the hour being lived through is left
// out rather than read as an early zero.
//
// last7.live_only repeats the hour figures without correspondence games. One
// days-per-move game covers every hour until it ends (up to 451 hours in the
// same 35 days), so the plain figures can read zero empty hours on a week with
// nobody at a board.
//
// by_hour_utc[h] is the number of the last 28 days with a game in progress
// during hour h (0 to 28), so one long evening of rematches counts once;
// by_hour_utc_live_only leaves correspondence out, as above.

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const WEEKS = 12;
const LAST7_HOURS = 168;
const HOUR_OF_DAY_DAYS = 28;

function monday(date) {
  const result = new Date(date);
  result.setUTCHours(0, 0, 0, 0);
  result.setUTCDate(result.getUTCDate() - ((result.getUTCDay() + 6) % 7));
  return result;
}

// Every window the summary needs. A game that touches one finished after it
// began, and the twelve weeks start earliest, so one finish-time range is enough.
export function windowFor(now) {
  const to = new Date(now);
  if (!Number.isFinite(to.getTime())) throw new Error('Invalid read time');
  return { from: new Date(monday(to).getTime() - (WEEKS - 1) * WEEK_MS), to };
}

export function gamesQuery({ countedPublicGame, correspondenceGame }) {
  return `SELECT g.room_id AS "gameId", g.mode, g.status,
      g.started_at AS "startedAt", g.ended_at AS "endedAt",
      ${correspondenceGame('g')} AS correspondence
    FROM games g
    WHERE ${countedPublicGame('g')} AND g.mode = 'pvp'
      AND g.ended_at >= $1 AND g.ended_at < $2
    ORDER BY g.ended_at, g.room_id`;
}

// The filter lives in the query. A row it should have dropped means the filter
// and this script have come apart, so stop instead of counting it or hiding it.
function checked(row, seen) {
  if (row.mode !== 'pvp' || row.status !== 'completed') {
    throw new Error(`Not a finished game between people: ${row.mode} ${row.status}`);
  }
  if (seen.has(row.gameId)) throw new Error('Duplicate database gameId');
  seen.add(row.gameId);
  if (typeof row.correspondence !== 'boolean') throw new Error('Missing correspondence flag');
  const start = row.startedAt === null ? Number.NaN : new Date(row.startedAt).getTime();
  const end = row.endedAt === null ? Number.NaN : new Date(row.endedAt).getTime();
  if (!(start <= end)) throw new Error('Invalid game times');
  return { start, end, correspondence: row.correspondence };
}

// One flag per clock hour in the `hours` hours before hourEnd, oldest first.
function hoursWithGame(games, hourEnd, hours) {
  const first = hourEnd - hours * HOUR_MS;
  const flags = new Array(hours).fill(false);
  for (const { start, end } of games) {
    // Ending exactly on the hour does not reach into the next one.
    const from = Math.max(0, Math.floor((start - first) / HOUR_MS));
    const to = Math.min(hours - 1, Math.ceil((end - first) / HOUR_MS) - 1);
    for (let hour = from; hour <= to; hour += 1) flags[hour] = true;
  }
  return flags;
}

function coverage(flags) {
  const withPvp = flags.filter(Boolean).length;
  let run = 0;
  let longest = 0;
  for (const flag of flags) {
    run = flag ? 0 : run + 1;
    longest = Math.max(longest, run);
  }
  return {
    hours_with_pvp: withPvp,
    hours_zero: flags.length - withPvp,
    longest_zero_run_hours: longest,
  };
}

function daysByHour(games, hourEnd) {
  const days = new Array(24).fill(0);
  const first = hourEnd - HOUR_OF_DAY_DAYS * DAY_MS;
  hoursWithGame(games, hourEnd, HOUR_OF_DAY_DAYS * 24).forEach((flag, index) => {
    if (flag) days[new Date(first + index * HOUR_MS).getUTCHours()] += 1;
  });
  return days;
}

export function summarize(rows, now) {
  const { from, to } = windowFor(now);
  const seen = new Set();
  const games = rows.map((row) => checked(row, seen));
  const hourEnd = Math.floor(to.getTime() / HOUR_MS) * HOUR_MS;
  const last7From = hourEnd - LAST7_HOURS * HOUR_MS;

  const weeks = Array.from({ length: WEEKS }, (_, index) => {
    const start = from.getTime() + index * WEEK_MS;
    return {
      week: new Date(start).toISOString().slice(0, 10),
      pvp_games: games.filter(
        ({ end }) => end >= start && end < start + WEEK_MS && end < to.getTime(),
      ).length,
      partial: start + WEEK_MS > to.getTime(),
    };
  });

  const live = games.filter(({ correspondence }) => !correspondence);
  const endedLast7 = ({ end }) => end >= last7From && end < hourEnd;
  return {
    as_of: to.toISOString(),
    week_basis: 'finished, Monday 00:00 UTC',
    hour_basis: 'in_progress',
    weeks,
    last7: {
      pvp_games: games.filter(endedLast7).length,
      hours_total: LAST7_HOURS,
      ...coverage(hoursWithGame(games, hourEnd, LAST7_HOURS)),
      live_only: {
        pvp_games: live.filter(endedLast7).length,
        ...coverage(hoursWithGame(live, hourEnd, LAST7_HOURS)),
      },
    },
    by_hour_basis: 'days of the last 28 with a game in progress in that UTC hour',
    by_hour_utc: daysByHour(games, hourEnd),
    by_hour_utc_live_only: daysByHour(live, hourEnd),
  };
}

async function loadGames({ from, to }) {
  // Lazy imports keep the pure summary usable by the plain node script runner.
  const [{ default: pg }, filters] = await Promise.all([
    import('pg'),
    import('../apps/server/src/persistence-counted-games.ts'),
  ]);
  if (!process.env.DATABASE_URL)
    throw new Error('DATABASE_URL required; run through npm run prod:db');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.DATABASE_URL).hostname,
  );
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    ssl: local ? false : { rejectUnauthorized: false },
    options: '-c default_transaction_read_only=on -c statement_timeout=60000',
  });
  try {
    await client.connect();
    const { rows } = await client.query(gamesQuery(filters), [
      from.toISOString(),
      to.toISOString(),
    ]);
    return rows;
  } finally {
    await client.end();
  }
}

export async function main(
  argv,
  { now = new Date(), readGames = loadGames, log = console.log } = {},
) {
  const { values } = parseArgs({ args: argv, options: { out: { type: 'string' } } });
  const summary = summarize(await readGames(windowFor(now)), now);
  if (values.out) writeFileSync(values.out, `${JSON.stringify(summary, null, 2)}\n`);
  log(JSON.stringify(summary));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
