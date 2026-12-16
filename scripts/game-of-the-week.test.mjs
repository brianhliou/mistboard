// Game of the Week (#1338): the ranking, the skip, the empty week and the plan.
// Games are built from the start position with legal moves and made-up
// analysis rows, so nothing here needs a database; the one CLI test runs only
// when DATABASE_URL is set (the local pair's Postgres).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import {
  buildPlan,
  newsEntry,
  rankCandidates,
  sanctionedPlayers,
  scoreGame,
  titles,
  weekOutcome,
} from './game-of-the-week-lib.mjs';

const { checkCreate, checkPlan } = await tsImport(
  '../apps/server/src/study-edit-cli.ts',
  import.meta.url,
);

const ENGINE = 'pikafish-xiangqi-analysis@6';
// Six legal opening plies, in the record's own notation.
const MOVES = ['h3e3', 'h10g8', 'h1g3', 'i10h10', 'i1h1', 'b10c8'].map((t) => ({
  from: t.slice(0, 2),
  to: t.slice(2),
}));

/** A finished A-event game whose Red blunders on ply 3 (h1g3), from an even
 *  position to `cpAfter`; the engine wanted the other horse out (b1c3). */
function game(id, { cpAfter = -800, analysis = true, result = '0-1' } = {}) {
  const cp = [20, 15, 20, cpAfter, cpAfter, cpAfter, cpAfter];
  const best = ['h3e3', 'h10g8', 'b1c3', 'i10h10', 'i1h1', 'b10c8', null];
  const pv = {
    2: ['b1c3', 'b10c8', 'h1g3'],
  };
  return {
    id,
    tourSlug: 'test-tour',
    board: 1,
    red: { name: 'Red Player' },
    black: { name: 'Black Player' },
    result,
    moves: MOVES,
    sourceUrl: null,
    level: 'A',
    round: { name: 'Round 3', startsAt: '2026-09-15T02:00:00.000Z' },
    tour: { name: 'Test Open', nameEn: 'Test Open' },
    analysis: analysis
      ? {
          engineId: ENGINE,
          depth: 12,
          plies: cp.map((value, ply) => ({
            ply,
            cp: value,
            mate: null,
            best: best[ply],
            pv: pv[ply] ?? (best[ply] ? [best[ply]] : []),
          })),
        }
      : null,
  };
}

test('the planted largest-swing game ranks first, whatever the input order', () => {
  const games = [game('small', { cpAfter: -150 }), game('none', { cpAfter: 20 }), game('big')];
  const { ranked, skipped } = rankCandidates(games);
  assert.deepEqual(
    ranked.map((c) => c.game.id),
    ['big', 'small', 'none'],
  );
  assert.equal(skipped.length, 0);
  assert.equal(ranked[0].swingPly, 3);
  assert.ok(ranked[0].maxSwing > ranked[1].maxSwing);
});

test('a game with no stored analysis is skipped, never ranked as zero', () => {
  const partial = game('partial');
  partial.analysis.plies = partial.analysis.plies.slice(0, 3);
  const { ranked, skipped } = rankCandidates([
    game('none', { analysis: false }),
    partial,
    game('big'),
  ]);
  assert.deepEqual(
    ranked.map((c) => c.game.id),
    ['big'],
  );
  assert.deepEqual(
    skipped.map((g) => g.id),
    ['none', 'partial'],
  );
  assert.equal(scoreGame(game('none', { analysis: false })).analysed, false);
});

test('an empty week ends with a message and nothing ranked', () => {
  const empty = weekOutcome([]);
  assert.deepEqual(empty.ranked, []);
  assert.match(empty.message, /no finished relayed game this week/);
  const unanalysed = weekOutcome([game('none', { analysis: false })]);
  assert.match(unanalysed.message, /analysis/);
  assert.equal(unanalysed.skipped.length, 1);
  assert.equal(weekOutcome([game('big')]).message, null);
});

test('a game with a sanctioned player is left out, however it ranks', () => {
  // A planted match-fixing name on the biggest swing of the week: it must not
  // be picked, and the run says why.
  const banned = game('banned', { cpAfter: -2000 });
  banned.red = { name: '王天一', nameEn: 'Wang Tianyi' };
  const reprimanded = game('reprimanded', { cpAfter: -2000 });
  reprimanded.black = { name: '曹岩磊', nameEn: 'Cao Yanlei' };
  const clean = game('clean');
  const week = weekOutcome([banned, reprimanded, clean]);
  assert.deepEqual(
    week.ranked.map((c) => c.game.id),
    ['clean'],
  );
  assert.deepEqual(
    week.excluded.map((e) => [e.game.id, e.players]),
    [
      ['banned', [{ name: '王天一', penalty: 'Life' }]],
      ['reprimanded', [{ name: '曹岩磊', penalty: 'Reprimand' }]],
    ],
  );
  assert.equal(week.message, null);
  assert.deepEqual(sanctionedPlayers(clean), []);
  assert.match(weekOutcome([banned]).message, /sanctioned player/);
});

test('the CLI exits 0 with the message on a week with no games', {
  skip: process.env.DATABASE_URL ? false : 'DATABASE_URL not set',
}, () => {
  const run = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./game-of-the-week.mjs', import.meta.url)), '--week', '2001-01-03'],
    { encoding: 'utf8', env: process.env, cwd: fileURLToPath(new URL('..', import.meta.url)) },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /week 2001-01-01 to 2001-01-07/);
  assert.match(run.stdout, /no finished relayed game this week: nothing to pick/);
});

test('the CLI finds a game by its played date when its round has no start time', {
  skip: process.env.DATABASE_URL ? false : 'DATABASE_URL not set',
}, async () => {
  // Most relayed rounds since late 2026-09 carry no start time; the board's own
  // details.playedAt is the date that places it in a week.
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const slug = 'gotw-test-played-on';
  try {
    await client.query('delete from xiangqi_broadcast_tours where slug = $1', [slug]);
    await client.query(
      `insert into xiangqi_broadcast_tours (slug, name, payload) values ($1, 'GOTW Test', '{}')`,
      [slug],
    );
    await client.query(
      `insert into xiangqi_broadcast_rounds (id, tour_slug, name, starts_at, payload)
       values ($1, $2, 'Round 1', null, '{}')`,
      [`${slug}-r1`, slug],
    );
    await client.query(
      `insert into xiangqi_broadcast_boards (id, tour_slug, round_id, source_board_id, board_number,
         red, black, status, result, moves, ply_count, final_status, payload)
       values ($1, $2, $3, 'b1', 1, '{"name":"R"}', '{"name":"B"}', 'complete', '1-0',
         '["h2e2"]', 1, '{}', '{"details":{"playedAt":"2001-02-07"}}')`,
      [`${slug}-b1`, slug, `${slug}-r1`],
    );
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./game-of-the-week.mjs', import.meta.url)), '--week', '2001-02-07'],
      { encoding: 'utf8', env: process.env, cwd: fileURLToPath(new URL('..', import.meta.url)) },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /1 finished games, 0 with analysis, 1 skipped/);
  } finally {
    await client.query('delete from xiangqi_broadcast_tours where slug = $1', [slug]);
    await client.end();
  }
});

test('the plan creates an annotated public @mistboard study study:edit accepts', () => {
  const [chosen] = rankCandidates([game('big')]).ranked;
  const built = buildPlan(chosen, 3);
  const { plan } = built;

  assert.equal(plan.create.owner, 'mistboard');
  assert.equal(plan.create.visibility, 'public');
  assert.equal(
    plan.create.name,
    'Game of the Week #3: Red Player vs Black Player, Test Open round 3',
  );
  assert.equal(plan.create.chapter.variant, 'xiangqi');
  assert.equal(plan.create.chapter.tags.result, '0-1');
  assert.deepEqual(Object.keys(plan.ops[0].i18n).sort(), ['zh-Hans', 'zh-Hant']);
  assert.match(plan.ops[0].i18n['zh-Hans'].name, /^每周名局 #3：.+ 对 .+，Test Open 第3轮$/);
  assert.match(plan.ops[0].i18n['zh-Hant'].name, /^每週名局 #3：.+ 對 .+，Test Open 第3輪$/);

  // study:edit's own checks pass on the plan as written.
  const created = checkCreate(plan.create);
  assert.ok(created.lines.some((line) => line.startsWith('create ')));
  checkPlan(created.study, plan);

  // The mainline is the game, the blunder carries ?? and a comment, and the
  // engine's line hangs beside it ending in an assessment glyph.
  const { tree } = plan.create.chapter;
  assert.match(tree.root.annotations.comments[0].text, /Pikafish/);
  const mainline = [];
  let node = tree.root;
  while (node.children.length) {
    mainline.push(node);
    node = node.children[0];
  }
  mainline.push(node);
  assert.deepEqual(
    mainline.slice(1).map((n) => n.uci),
    MOVES.map((m) => `${m.from}${m.to}`),
  );
  const blunder = mainline[3];
  assert.deepEqual(blunder.annotations.glyphs, [4]);
  assert.match(blunder.annotations.comments[0].text, /turning point/i);
  assert.match(
    blunder.annotations.comments[0].text,
    /^Turning point: .+ goes from \d+% to \d+%\.$/,
  );
  const before = mainline[2];
  assert.equal(before.children.length, 2);
  const side = before.children[1];
  assert.equal(side.uci, 'b1c3');
  assert.equal(side.annotations?.comments, undefined, 'the line speaks for itself');
  let tail = side;
  while (tail.children.length) tail = tail.children[0];
  assert.equal(tail.annotations.glyphs.length, 1);
  assert.ok(tail.annotations.glyphs[0] >= 10, 'an assessment NAG, not a move glyph');
  assert.deepEqual(
    before.annotations.shapes.map((s) => [s.orig, s.dest]),
    [['b1', 'c3']],
  );
  assert.equal(built.summary.marked, 1);
  assert.equal(built.summary.sidelines, 1);
});

test('the copy has no em dashes and says points, not squares', () => {
  const [chosen] = rankCandidates([game('big')]).ranked;
  const { plan } = buildPlan(chosen, 1);
  const news = newsEntry(chosen, 1, { date: '2026-12-07', studyId: 'abc123' });
  const copy = `${JSON.stringify(plan)}\n${news.text}`;
  assert.doesNotMatch(copy, /—/);
  assert.doesNotMatch(copy, /\bsquares?\b/i);
  assert.equal(news.entry.href, '/study/abc123');
  assert.equal(news.entry.kind, 'update');
  assert.match(news.entry.headline, /^Game of the Week #1: Red Player vs Black Player\.$/);
  assert.equal(titles(chosen.game, 1).en, plan.create.name);
});

test('the chapter starts from the standard position without spelling it out, so it gets a chart', () => {
  const [chosen] = rankCandidates([game('big')]).ranked;
  const { plan } = buildPlan(chosen, 1);
  assert.equal(plan.create.chapter.tree.rootFen, undefined);
  assert.ok(plan.create.chapter.tree.root);
});

test('only turning points carry a note; marked moves keep their glyph and line', () => {
  const [chosen] = rankCandidates([game('big')]).ranked;
  const { plan, summary } = buildPlan(chosen, 1);
  const notes = [];
  const walk = (node) => {
    for (const c of node.annotations?.comments ?? []) notes.push(c.text);
    for (const child of node.children ?? []) walk(child);
  };
  for (const child of plan.create.chapter.tree.root.children) walk(child);
  assert.ok(summary.marked >= 1);
  assert.equal(notes.length, summary.turningPoints.length);
  for (const text of notes) assert.match(text, /turning point: .* goes from \d+% to \d+%\.$/i);
});

test('the summary names the first marked move, which the #1342 reopen check reads', () => {
  const [chosen] = rankCandidates([game('big')]).ranked;
  const { summary } = buildPlan(chosen, 1);
  assert.equal(typeof summary.firstMarkedPly, 'number');
  assert.ok(summary.firstMarkedPly >= 1 && summary.firstMarkedPly <= summary.plies);
});
