#!/usr/bin/env node
// Game of the Week (#1338): pick the week's game from the finished xiangqi
// broadcast games, build a study:edit plan for an annotated @mistboard study of
// it, and print the News entry. A dry run unless --apply.
//
//   node scripts/game-of-the-week.mjs                       # last full Monday week (UTC)
//   node scripts/game-of-the-week.mjs --week 2026-09-14     # the Monday week holding that date
//   node scripts/game-of-the-week.mjs --pick 2              # build the plan for the second-ranked game
//   node scripts/game-of-the-week.mjs --number 4 --out /tmp/gotw.json
//   node scripts/game-of-the-week.mjs --apply               # create the study and store its chart
//
// Against production, through the tunnel wrapper (read-only without --apply):
//
//   npm run prod:db -- node scripts/game-of-the-week.mjs --out /tmp/gotw.json
//
// Ranking: the largest single-move swing in Red's win chance (points, from the
// stored Pikafish analysis), plus a bonus for a decisive result, for length,
// and for standing (the event's grade and the players' titles). A game with no
// stored analysis is skipped and listed, never ranked as zero. The week is the
// round's start time; rounds with none are left out. The News entry is printed
// for a person to paste: this script never edits announcements.ts.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { tsImport } from 'tsx/esm/api';
import {
  buildPlan,
  newsEntry,
  previousWeek,
  titles,
  weekOutcome,
  weekWindow,
} from './game-of-the-week-lib.mjs';

const { values } = parseArgs({
  options: {
    week: { type: 'string' },
    pick: { type: 'string', default: '1' },
    number: { type: 'string' },
    out: { type: 'string' },
    apply: { type: 'boolean', default: false },
    top: { type: 'string', default: '3' },
  },
});

const { checkCreate, checkPlan } = await tsImport(
  '../apps/server/src/study-edit-cli.ts',
  import.meta.url,
);
const { xiangqiBroadcastTourLevel } = await tsImport(
  '../apps/server/src/xiangqi-broadcast-levels.ts',
  import.meta.url,
);

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set (locally: postgres on 5435; prod: npm run prod:db -- …)');
  process.exit(2);
}

const window = values.week ? weekWindow(values.week) : previousWeek();
const day = (d) => d.toISOString().slice(0, 10);
const last = new Date(window.end);
last.setUTCDate(last.getUTCDate() - 1);
console.log(`week ${day(window.start)} to ${day(last)} (by the date each game was played)`);

const client = new pg.Client({ connectionString: url });
await client.connect();
let games;
let existing;
try {
  const rows = await client.query(
    `select b.id, b.tour_slug, b.board_number, b.red, b.black, b.result, b.moves,
            b.source_url, b.payload ? 'recordWithheld' as withheld,
            r.name as round_name, r.starts_at, g.played_on::text as played_on,
            t.name as tour_name, t.payload->>'nameEn' as tour_name_en,
            a.engine_id, a.depth, a.plies
       from xiangqi_broadcast_boards b
       join xiangqi_broadcast_rounds r on r.id = b.round_id
       join xiangqi_broadcast_tours t on t.slug = b.tour_slug
       left join lateral (
         select engine_id, depth, plies from game_analysis
          where room_id = 'broadcast:' || b.id
            and engine_id like 'pikafish-xiangqi-analysis@%'
          order by split_part(engine_id, '@', 2)::int desc, depth desc
          limit 1
       ) a on true
       -- A game's week is the date it was played. Most relayed rounds since
       -- late September have no start time, so the board's own playedAt
       -- (a calendar date) leads and the round start is the fallback.
       cross join lateral (
         select coalesce(
           case when b.payload->'details'->>'playedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
                then left(b.payload->'details'->>'playedAt', 10)::date end,
           (r.starts_at at time zone 'UTC')::date
         ) as played_on
       ) g
      where b.status = 'complete' and b.result <> '*' and t.listed
        and jsonb_array_length(b.moves) > 0
        and g.played_on >= $1::date and g.played_on < $2::date
      order by g.played_on, b.tour_slug, b.board_number`,
    [day(window.start), day(window.end)],
  );
  games = rows.rows
    .filter((row) => !row.withheld)
    .map((row) => ({
      id: row.id,
      tourSlug: row.tour_slug,
      board: row.board_number,
      red: row.red,
      black: row.black,
      result: row.result,
      moves: row.moves,
      sourceUrl: row.source_url,
      level: xiangqiBroadcastTourLevel(row.tour_slug),
      round: { name: row.round_name, startsAt: row.starts_at?.toISOString() ?? null },
      playedOn: row.played_on ?? null,
      tour: { name: row.tour_name, nameEn: row.tour_name_en },
      analysis: row.plies ? { engineId: row.engine_id, depth: row.depth, plies: row.plies } : null,
    }));
  existing = await client.query(
    `select count(*)::int as n from studies s join users u on u.id = s.owner_id
      where u.handle = 'mistboard' and s.name like 'Game of the Week #%'`,
  );
} finally {
  await client.end();
}

const { ranked, skipped, excluded, message } = weekOutcome(games);
if (games.length) {
  console.log(
    `${games.length} finished games, ${ranked.length} with analysis, ${skipped.length} skipped (no analysis), ${excluded.length} left out (sanctioned player)`,
  );
  for (const { game, players } of excluded) {
    console.log(
      `  left out ${game.id}: ${players.map((p) => `${p.name} (${p.penalty})`).join(', ')}`,
    );
  }
}
if (message) {
  console.log(message);
  process.exit(0);
}

const n = values.number ? Number(values.number) : existing.rows[0].n + 1;
if (!Number.isInteger(n) || n < 1) throw new Error(`--number: ${values.number}`);

const top = Math.max(1, Number(values.top) || 3);
console.log(`\ntop ${Math.min(top, ranked.length)}:`);
ranked.slice(0, top).forEach((c, i) => {
  const g = c.game;
  console.log(
    `${i + 1}. ${titles(g, n).en.replace(/^Game of the Week #\d+: /, '')} (board ${g.board}, ${g.result}, ${g.moves.length} plies)\n` +
      `   score ${c.total.toFixed(1)} = swing ${c.maxSwing.toFixed(1)} (ply ${c.swingPly})` +
      ` + decisive ${c.decisive} + length ${c.length.toFixed(1)} + standing ${c.standing}` +
      ` (event ${g.level ?? 'ungraded'}${[g.red.title, g.black.title].filter(Boolean).length ? `, titles ${[g.red.title, g.black.title].filter(Boolean).join('/')}` : ''})\n` +
      `   ${g.id}`,
  );
});

const pick = Number(values.pick);
const chosen = ranked[pick - 1];
if (!chosen) throw new Error(`--pick ${values.pick}: only ${ranked.length} ranked games`);

const built = buildPlan(chosen, n);
const out = values.out ?? join(tmpdir(), `game-of-the-week-${day(window.start)}.json`);
writeFileSync(out, `${JSON.stringify(built.plan, null, 2)}\n`);

console.log(`\nplan (#${n}, pick ${pick}): ${out}`);
console.log(`  en:      ${built.title.en}`);
console.log(`  zh-Hans: ${built.title['zh-Hans']}`);
console.log(`  zh-Hant: ${built.title['zh-Hant']}`);
const s = built.summary;
console.log(
  `  ${s.plies} plies, ${s.marked} marked moves, ${s.sidelines} engine lines, turning points at ` +
    `${s.turningPoints.map((t) => `ply ${t.ply} (${t.points} pts)`).join(', ') || 'none'}`,
);
// #1342 (closed, tracked): reopen the ?! recalibration if three of the first six
// studies have no mark before move 40. Say so when this one is such a study.
if (s.firstMarkedPly == null || s.firstMarkedPly > 79) {
  console.log(
    `  no mark before move 40 (first at ${s.firstMarkedPly == null ? 'none' : `move ${Math.ceil(s.firstMarkedPly / 2)}`}): counts toward reopening #1342`,
  );
}
if (s.suspects.length) {
  console.log(
    `  scores the engine's own next move contradicts, after ply ${s.suspects.join(', ')}: ` +
      'the move before each is graded on the position after that reply',
  );
}
for (const t of s.trimmed) {
  console.log(
    `  line at ply ${t.ply}: kept ${t.kept} of ${t.of} moves (the kernel refused the next)`,
  );
}
const planned = checkCreate(built.plan.create);
for (const line of planned.lines) console.log(`  - ${line}`);
for (const line of checkPlan(planned.study, built.plan)) console.log(`  - ${line}`);

let studyId;
if (values.apply) {
  const run = spawnSync(
    'npx',
    ['tsx', 'apps/server/src/study-edit-cli.ts', '--plan', out, '--apply'],
    {
      cwd: new URL('..', import.meta.url).pathname,
      env: process.env,
      encoding: 'utf8',
    },
  );
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  if (run.status !== 0) process.exit(run.status ?? 1);
  studyId = /created (\S+)/.exec(run.stdout)?.[1];
  // The underboard advantage chart reads study_chapter_analysis. A chapter of a
  // relayed game copies the broadcast's stored evals, so this runs no engine.
  if (studyId) {
    const chart = spawnSync(
      'npx',
      ['tsx', 'apps/server/src/study-analysis-cli.ts', '--study', studyId, '--apply'],
      { cwd: new URL('..', import.meta.url).pathname, env: process.env, encoding: 'utf8' },
    );
    process.stdout.write(chart.stdout);
    process.stderr.write(chart.stderr);
    if (chart.status !== 0)
      console.error(`chart not stored: npm run study:analyse -- --study ${studyId} --apply`);
  }
} else {
  console.log(
    `\ndry run: nothing written. To create it: npm run study:edit -- --plan ${out} --apply`,
  );
}

const news = newsEntry(chosen, n, { date: day(new Date()), studyId });
console.log(
  `\nNews entry (paste by hand; this script does not edit announcements.ts):\n${news.text}`,
);
