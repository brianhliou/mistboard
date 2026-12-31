import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { XiangqiBroadcastBoard, XiangqiBroadcastTour } from '@mistboard/game';
import {
  backfillOptions,
  backfillReportLines,
  parseBackfillCliArgs,
} from './backfill-xiangqi-broadcast-translations.js';
import { seedBroadcastDiscoveryFixture } from './broadcast-discovery-test-support.js';
import { readXiangqiBroadcastFixturePack } from './import-xiangqi-broadcast.js';
import { getPool } from './persistence-db.js';
import { getGameAnalysis, saveGameAnalysis } from './persistence-game-analysis.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import {
  applyXiangqiBroadcastBoardUpdate,
  backfillXiangqiBroadcastTranslations,
  deleteXiangqiBroadcastTour,
  extendXiangqiBroadcastTourEndsAt,
  getXiangqiBroadcastBoard,
  getXiangqiBroadcastTour,
  importXiangqiBroadcastPack,
  listXiangqiBroadcastBoards,
  listXiangqiBroadcastFinalEvals,
  listXiangqiBroadcastRounds,
  listXiangqiBroadcastScheduledTours,
  listXiangqiBroadcastSyncLogs,
  listXiangqiBroadcastTourSourcesOn,
  listXiangqiBroadcastTours,
  nextUnanalysedXiangqiBroadcastBoard,
  queryCompletedXiangqiBroadcastBoards,
  seedXiangqiBroadcastSiblingTourOn,
  setXiangqiBroadcastTourSchedule,
} from './persistence-xiangqi-broadcasts.js';
import {
  xiangqiBroadcastBoardStreamForApi,
  xiangqiBroadcastRoundStreamForApi,
} from './routes/xiangqi-broadcasts.js';
import { dpxqPairingBoard, parseDpxqRoundPage } from './xiangqi-broadcast-dpxq-pairings.js';
import {
  pollXiangqiBroadcastSourceOnce,
  type XiangqiBroadcastSourceFetch,
} from './xiangqi-broadcast-poller.js';
import {
  runXiangqiBroadcastTape,
  xiangqiBroadcastSourceResponse,
} from './xiangqi-broadcast-sim.js';
import { translateXiangqiEventName } from './xiangqi-broadcast-translate.js';

const FIXTURE_DIR = fileURLToPath(
  new URL('../../../packages/game/fixtures/xiangqi-broadcast/2025-wxc-sample', import.meta.url),
);
const FIXTURE_SOURCE_POLICY = { allowedHosts: ['fixture.invalid'], allowLocal: false } as const;
const WXF_FIXTURE_HTML = readFileSync(
  fileURLToPath(new URL('../fixtures/wxf-dhtmlxq/2019-wxc-men-r1a-mini.html', import.meta.url)),
  'utf-8',
);
const WXF_FIXTURE_HTML_PAGE_B = readFileSync(
  fileURLToPath(new URL('../fixtures/wxf-dhtmlxq/2019-wxc-men-manifest/r1b.html', import.meta.url)),
  'utf-8',
);

// Legal 89-ply movelist of a real dpxq game; slicing a prefix stays legal
// because a prefix of a legal game is legal.
const DPXQ_FULL_MOVELIST =
  '77477062796780708979727666651242192710222625001009191016273576663554707967792241191863645442204265644264186816176866171479670304665641335655644255356254474330413555546243631464677564666947664655516270517146767583768683628666636533253948254462746676656776776766403071704456485777577073563749483745663657777333304074534553335377765333232429077646333460823433';

// A dpxq live-room per-board feed (view.asp): [DhtmlXQ_*] tags inline, no
// [DhtmlXQiFrame] wrapper, empty binit = standard start, empty result = live.
function dpxqLiveBoardPage(input: { plies: number; result?: string }): string {
  return [
    '<html><head><title>象棋直播室</title></head><body>',
    '[DhtmlXQ_event]赛事测试杯[/DhtmlXQ_event]<br>',
    '[DhtmlXQ_round]第01轮[/DhtmlXQ_round]<br>',
    '[DhtmlXQ_binit][/DhtmlXQ_binit]<br>',
    `[DhtmlXQ_result]${input.result ?? ''}[/DhtmlXQ_result]<br>`,
    '[DhtmlXQ_red]王天一[/DhtmlXQ_red]<br>',
    '[DhtmlXQ_black]郑惟桐[/DhtmlXQ_black]<br>',
    `[DhtmlXQ_movelist]${DPXQ_FULL_MOVELIST.slice(0, input.plies * 4)}[/DhtmlXQ_movelist]<br>`,
    '</body></html>',
  ].join('');
}

async function fixturePack(includeGameFiles = false) {
  return await readXiangqiBroadcastFixturePack(FIXTURE_DIR, includeGameFiles);
}

function fixtureTape(): unknown {
  return JSON.parse(readFileSync(`${FIXTURE_DIR}/tape.json`, 'utf-8')) as unknown;
}

function sourceBodyText(body: unknown): string {
  return typeof body === 'string' ? body : JSON.stringify(body);
}

function sourceFetch(body: unknown, status = 200): XiangqiBroadcastSourceFetch {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return sourceBodyText(body);
    },
  });
}

function multiSourceFetch(bodies: Record<string, unknown>): XiangqiBroadcastSourceFetch {
  return async (url) => {
    const body = bodies[url];
    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      async text() {
        return sourceBodyText(body ?? { error: 'not_found' });
      },
    };
  };
}

function timeoutFetch(): XiangqiBroadcastSourceFetch {
  return async (_url, init) =>
    await new Promise((_, reject) => {
      const rejectAbort = () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      };
      if (init.signal?.aborted) {
        rejectAbort();
        return;
      }
      init.signal?.addEventListener('abort', rejectAbort, { once: true });
    });
}

definePersistenceTests('xiangqi broadcasts', () => {
  test('discovery excludes unlisted events while direct reads, polling and reimports preserve them', async () => {
    const { tours, rounds, boards } = await seedBroadcastDiscoveryFixture();
    const hidden = tours[1]!;
    assert.deepEqual(
      (await listXiangqiBroadcastTours()).map((tour) => tour.slug),
      [tours[0]!.slug],
    );
    assert.equal((await listXiangqiBroadcastTours({ includeUnlisted: true })).length, 2);
    assert.equal((await getXiangqiBroadcastTour(tours[0]!.slug))?.listed, true);
    assert.equal((await getXiangqiBroadcastTour(hidden.slug))?.listed, false);
    assert.equal((await listXiangqiBroadcastRounds(hidden.slug)).length, 1);
    assert.equal((await listXiangqiBroadcastBoards(rounds[1]!.id)).length, 2);
    for (const board of boards.filter((board) => board.tourSlug === hidden.slug)) {
      assert.deepEqual((await getXiangqiBroadcastBoard(board.id))?.moves, board.moves);
    }
    const page = await queryCompletedXiangqiBroadcastBoards({});
    assert.equal(page.total, 1);
    assert.deepEqual(
      page.boards.map((board) => board.tourSlug),
      [tours[0]!.slug],
    );
    assert.deepEqual(await queryCompletedXiangqiBroadcastBoards({ event: hidden.name }), {
      boards: [],
      total: 0,
    });
    await importXiangqiBroadcastPack({ tour: hidden, rounds: [], boards: [] });
    assert.equal((await getXiangqiBroadcastTour(hidden.slug))?.listed, false);
    assert.ok(
      (await listXiangqiBroadcastScheduledTours()).some((tour) => tour.slug === hidden.slug),
    );
    const sibling = { ...hidden, slug: `${hidden.slug}-women` };
    assert.equal(
      await seedXiangqiBroadcastSiblingTourOn(getPool(), {
        parentSlug: hidden.slug,
        tourId: '99999',
        tour: sibling,
        pollMode: 'auto',
        pollIntervalMs: 30_000,
      }),
      true,
    );
    assert.equal((await getXiangqiBroadcastTour(sibling.slug))?.listed, false);
  });
  test('a source that states no schedule does not erase the seeded one', async () => {
    // The seeded tour/round dates are what the calendar shows and what
    // resolveScheduledRound reads to pick a poll's round. A converted game page
    // states neither, so a plain upsert nulled them on the FIRST successful
    // import: the event imported one round, lost its schedule, and every later
    // poll then found no active round and quietly imported nothing.
    // The fixture pack is deliberately `unknown`-typed (validation happens at
    // import), so shape it here.
    const pack = await fixturePack();
    const baseTour = pack.tour as Record<string, unknown>;
    const baseRounds = pack.rounds as Record<string, unknown>[];
    const slug = baseTour.slug as string;

    const seededTour = {
      ...baseTour,
      location: 'Shanghai',
      startsAt: '2026-09-09T13:30:00+08:00',
      endsAt: '2026-09-13T23:59:59+08:00',
    };
    const seededRounds = baseRounds.map((round) => ({
      ...round,
      startsAt: '2026-09-09T13:30:00+08:00',
    }));
    await importXiangqiBroadcastPack({ tour: seededTour, rounds: seededRounds, boards: [] });

    // Re-import the same tour and rounds as a poll would rebuild them: no
    // location, no dates, and the source's own event name.
    const { startsAt: _s, endsAt: _e, location: _l, ...tourNoDates } = seededTour;
    await importXiangqiBroadcastPack({
      tour: { ...tourNoDates, name: '2026年全国象棋男子甲级联赛' },
      rounds: seededRounds.map(({ startsAt: _r, ...round }) => round),
      boards: [],
    });

    const tours = await listXiangqiBroadcastTours();
    const tour = tours.find((row) => row.slug === slug);
    assert.ok(tour, 'tour survives the re-import');
    assert.equal(tour.startsAt, '2026-09-09T13:30:00+08:00');
    assert.equal(tour.endsAt, '2026-09-13T23:59:59+08:00');
    assert.equal(tour.location, 'Shanghai');
    // The name is not curated the same way: a re-poll is allowed to correct it.
    assert.equal(tour.name, '2026年全国象棋男子甲级联赛');

    const rounds = await listXiangqiBroadcastRounds(slug);
    assert.ok(rounds.length > 0);
    for (const round of rounds) {
      assert.equal(round.startsAt, '2026-09-09T13:30:00+08:00');
    }
  });

  test('imports the M0 fixture pack into tour, round, and board rows', async () => {
    const result = await importXiangqiBroadcastPack(await fixturePack());

    assert.deepEqual(
      {
        tourSlug: result.tourSlug,
        roundsImported: result.roundsImported,
        boardsImported: result.boardsImported,
        boardsSkipped: result.boardsSkipped,
      },
      {
        tourSlug: '2025-wxc-sample',
        roundsImported: 1,
        boardsImported: 2,
        boardsSkipped: 0,
      },
    );

    const tour = await getXiangqiBroadcastTour('2025-wxc-sample');
    assert.equal(tour?.name, '2025 World Xiangqi Championship Sample');

    const rounds = await listXiangqiBroadcastRounds('2025-wxc-sample');
    assert.equal(rounds.length, 1);
    assert.equal(rounds[0]?.id, 'men-r1');

    const boards = await listXiangqiBroadcastBoards('men-r1');
    assert.equal(boards.length, 2);
    assert.equal(boards[0]?.plyCount, 8);
    assert.equal(boards[1]?.status, 'live');
  });

  test('deleteXiangqiBroadcastTour removes the tour and everything under it', async () => {
    await importXiangqiBroadcastPack(await fixturePack());
    assert.ok(await getXiangqiBroadcastTour('2025-wxc-sample'));

    const deleted = await deleteXiangqiBroadcastTour('2025-wxc-sample');
    assert.equal(deleted, true);

    assert.equal(await getXiangqiBroadcastTour('2025-wxc-sample'), null);
    assert.equal((await listXiangqiBroadcastRounds('2025-wxc-sample')).length, 0);
    assert.equal((await listXiangqiBroadcastBoards('men-r1')).length, 0);
    assert.equal((await listXiangqiBroadcastSyncLogs({ tourSlug: '2025-wxc-sample' })).length, 0);

    // Deleting a slug that no longer exists is a no-op, not an error.
    assert.equal(await deleteXiangqiBroadcastTour('2025-wxc-sample'), false);
  });

  test('re-importing the same fixture pack is idempotent for public rows', async () => {
    await importXiangqiBroadcastPack(await fixturePack());
    await importXiangqiBroadcastPack(await fixturePack());

    assert.equal((await listXiangqiBroadcastRounds('2025-wxc-sample')).length, 1);
    assert.equal((await listXiangqiBroadcastBoards('men-r1')).length, 2);
    assert.equal((await listXiangqiBroadcastSyncLogs({ tourSlug: '2025-wxc-sample' })).length, 0);
  });

  test('invalid boards are logged and do not replace an existing valid board', async () => {
    const pack = await fixturePack();
    const validBoard = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    await importXiangqiBroadcastPack({ ...pack, boards: [validBoard] });

    const invalidReplacement: XiangqiBroadcastBoard = {
      ...validBoard,
      status: 'live',
      result: '*',
      moves: [{ from: 'a7', to: 'a6' }],
    };
    const result = await importXiangqiBroadcastPack({ ...pack, boards: [invalidReplacement] });

    assert.equal(result.boardsImported, 0);
    assert.equal(result.boardsSkipped, 1);
    assert.equal(result.errors[0]?.kind, 'illegal_move');

    const stored = await getXiangqiBroadcastBoard(validBoard.id);
    assert.equal(stored?.result, '1-0');
    assert.equal(stored?.moves.length, validBoard.moves.length);

    const logs = await listXiangqiBroadcastSyncLogs({ boardId: validBoard.id });
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.kind, 'illegal_move');
  });

  test('a withheld record imports as a result with its reason, and one with moves is refused', async () => {
    const pack = await fixturePack();
    const validBoard = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    const held: XiangqiBroadcastBoard = {
      ...validBoard,
      status: 'complete',
      result: '0-1',
      moves: [],
      recordWithheld: 'ambiguous',
      sourceUrl: 'https://fixture.invalid/game.html',
    };
    const imported = await importXiangqiBroadcastPack({ ...pack, boards: [held] });
    assert.equal(imported.boardsImported, 1);
    const stored = await getXiangqiBroadcastBoard(validBoard.id);
    assert.equal(stored?.recordWithheld, 'ambiguous');
    assert.equal(stored?.moves.length, 0);
    assert.equal(stored?.result, '0-1');

    // A withheld record never carries a game: the validator refuses it and
    // the stored board stays as it was.
    const refused = await importXiangqiBroadcastPack({
      ...pack,
      boards: [{ ...held, moves: validBoard.moves }],
    });
    assert.equal(refused.boardsImported, 0);
    assert.equal(refused.boardsSkipped, 1);
    assert.equal(refused.errors[0]?.kind, 'schema_validation_failed');
    assert.equal((await getXiangqiBroadcastBoard(validBoard.id))?.moves.length, 0);
  });

  test('including individual game files exercises invalid fixture rejection', async () => {
    const result = await importXiangqiBroadcastPack(await fixturePack(true));

    assert.equal(result.boardsImported, 2);
    assert.equal(result.boardsSkipped, 1);
    assert.equal(result.errors[0]?.boardId, '2025-wxc-sample-men-r1-b03-invalid');
    assert.equal((await listXiangqiBroadcastBoards('men-r1')).length, 2);
  });

  test('live board updates create, dedupe, extend, ignore stale, and reject incompatible moves', async () => {
    const pack = await fixturePack();
    const fullBoard = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });

    const emptyBoard: XiangqiBroadcastBoard = {
      ...fullBoard,
      status: 'live',
      result: '*',
      moves: [],
    };
    const onePly = { ...emptyBoard, moves: fullBoard.moves.slice(0, 1) };
    const twoPly = { ...emptyBoard, moves: fullBoard.moves.slice(0, 2) };
    const incompatible = {
      ...emptyBoard,
      moves: [fullBoard.moves[0]!, fullBoard.moves[2]!],
    };

    assert.deepEqual(await applyXiangqiBroadcastBoardUpdate(emptyBoard), {
      ok: true,
      boardId: fullBoard.id,
      status: 'created',
      plyCount: 0,
    });
    const duplicate = await applyXiangqiBroadcastBoardUpdate(emptyBoard);
    assert.equal(duplicate.ok ? duplicate.status : duplicate.kind, 'unchanged');
    const extended = await applyXiangqiBroadcastBoardUpdate(twoPly);
    assert.equal(extended.ok ? extended.status : extended.kind, 'extended');
    const stale = await applyXiangqiBroadcastBoardUpdate(onePly);
    assert.equal(stale.ok ? stale.status : stale.kind, 'unchanged');

    const rejected = await applyXiangqiBroadcastBoardUpdate(incompatible);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.ok ? '' : rejected.kind, 'illegal_move');
    assert.equal((await getXiangqiBroadcastBoard(fullBoard.id))?.moves.length, 2);
  });

  test('clock and timeControl metadata-only updates persist and duplicate reads stay unchanged', async () => {
    const pack = await fixturePack();
    const original = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    const board = { ...original, status: 'live' as const, result: '*' as const };
    await importXiangqiBroadcastPack({ ...pack, boards: [board] });
    const clock = { redMs: 90_000, blackMs: 80_000, at: 1234 };
    const withClock = { ...board, clock };
    const updated = await applyXiangqiBroadcastBoardUpdate(withClock);
    assert.equal(updated.ok && updated.status, 'updated');
    assert.deepEqual((await getXiangqiBroadcastBoard(board.id))?.clock, clock);
    const withTimeControl = { ...withClock, details: { timeControl: '90+30' } };
    const metadata = await applyXiangqiBroadcastBoardUpdate(withTimeControl);
    assert.equal(metadata.ok && metadata.status, 'updated');
    const stored = await getXiangqiBroadcastBoard(board.id);
    assert.equal(stored?.details?.timeControl, '90+30');
    assert.deepEqual(stored?.clock, clock);
    const duplicate = await applyXiangqiBroadcastBoardUpdate(withTimeControl);
    assert.equal(duplicate.ok && duplicate.status, 'unchanged');
    assert.equal(
      (await getXiangqiBroadcastBoard(board.id))?.updatedAt.getTime(),
      stored?.updatedAt.getTime(),
    );
    assert.deepEqual(
      (await xiangqiBroadcastBoardStreamForApi(board.id))?.payload.board.clock,
      clock,
    );
  });

  // #416 follow-through: the derived board key changed to include the source
  // page's game id, so the first poll after the change files a polling tour's
  // derived boards under new ids. The record under the old id is the same game
  // and must go, while a second game from a different page keeps its own row.
  test('creating a re-keyed derived board retires the same game under the old key', async () => {
    const pack = await fixturePack();
    const fullBoard = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });

    const pageA = 'http://www.dpxq.com/hldcg/search/view_m_143679.html';
    const derived = (id: string, sourceUrl: string, plies: number): XiangqiBroadcastBoard => ({
      ...fullBoard,
      id: `${fullBoard.tourSlug}-${fullBoard.roundId}-${id}`,
      sourceBoardId: id,
      sourceUrl,
      status: 'live',
      result: '*',
      moves: fullBoard.moves.slice(0, plies),
    });

    const legacy = derived('b1legacy', pageA, 2);
    const rekeyed = derived('b1rekeyed', pageA, 4);
    const otherGame = derived('b2other', 'http://www.dpxq.com/hldcg/search/view_m_143681.html', 3);
    const titled = derived('mr1t02', pageA, 3);

    for (const board of [legacy, otherGame, titled]) {
      const created = await applyXiangqiBroadcastBoardUpdate(board);
      assert.equal(created.ok ? created.status : created.kind, 'created');
    }

    const created = await applyXiangqiBroadcastBoardUpdate(rekeyed);
    assert.equal(created.ok ? created.status : created.kind, 'created');

    const remaining = (await listXiangqiBroadcastBoards(fullBoard.roundId)).map((b) => b.id);
    assert.equal(remaining.includes(legacy.id), false, 'old key retired');
    assert.equal(remaining.includes(rekeyed.id), true);
    assert.equal(remaining.includes(otherGame.id), true, 'a different page is a different game');
    assert.equal(remaining.includes(titled.id), true, 'title-named boards are never retired');

    const logs = await listXiangqiBroadcastSyncLogs({ tourSlug: fullBoard.tourSlug });
    const rekeyLog = logs.find((log) => log.kind === 'rekeyed');
    assert.equal(rekeyLog?.payload.retiredBoardId, legacy.id);
  });

  test('a dpxq tour with no records yet polls quietly; an unreachable list still logs', async () => {
    // Every event looks like this before its first round: the list page
    // answers and is empty. It is not a fault, so no sync log every poll.
    const slug = 'asian-2026-men-empty';
    const sourceUrl = `mistboard-discover://dpxq-tour?tour=12526&tourSlug=${slug}`;
    await importXiangqiBroadcastPack({
      tour: {
        schema: 'mistboard.xiangqi.broadcast.v1',
        slug,
        name: '2026年第21届亚洲象棋个人锦标赛 男子组',
        sourceUrl,
      },
      rounds: [],
      boards: [],
    });
    const poll = (pages: Record<string, string>) =>
      pollXiangqiBroadcastSourceOnce({
        sourceUrl,
        tourSlug: slug,
        fetchImpl: multiSourceFetch(pages),
        sourcePolicy: { allowedHosts: ['www.dpxq.com'], allowLocal: false },
      });

    const empty = await poll({
      'http://www.dpxq.com/hldcg/movelist_12526.html': '<table></table>',
    });
    assert.equal(empty.ok, false);
    assert.match(empty.ok ? '' : empty.message, /lists no game records yet/);
    assert.deepEqual(await listXiangqiBroadcastSyncLogs({ tourSlug: slug }), []);

    const unreachable = await poll({});
    assert.equal(unreachable.ok, false);
    const logs = await listXiangqiBroadcastSyncLogs({ tourSlug: slug });
    assert.equal(logs.length, 1);
    assert.match(logs[0]?.message ?? '', /unreachable/);
  });

  test('a dpxq tour poll files every paired table; a record extends its results-only board', async () => {
    // The 2024 Asian individual championship, men (dpxq tour 9503): round
    // pages for rounds 1 and 7, the game list's records for those rounds.
    const dpxqFixture = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../fixtures/dpxq/${name}`, import.meta.url)), 'utf-8');
    const slug = 'asian-2024-men';
    const sourceUrl = `mistboard-discover://dpxq-tour?tour=9503&tourSlug=${slug}`;
    await importXiangqiBroadcastPack({
      tour: {
        schema: 'mistboard.xiangqi.broadcast.v1',
        slug,
        name: '2024年第20届亚洲象棋个人锦标赛 男子组',
        sourceUrl,
      },
      rounds: [],
      boards: [],
    });
    const pages: Record<string, string> = {
      'http://www.dpxq.com/hldcg/round_9503.html': dpxqFixture(
        'round_9503-asian-2024-men-r07.html',
      ),
      'http://www.dpxq.com/hldcg/round_9503_1.html': dpxqFixture(
        'round_9503_1-asian-2024-men-r01.html',
      ),
      'http://www.dpxq.com/hldcg/movelist_9503.html': dpxqFixture(
        'movelist_9503-asian-2024-men-r01-r07.html',
      ),
    };
    for (const id of ['128342', '128343', '131470', '131471']) {
      pages[`http://www.dpxq.com/hldcg/search/view_m_${id}.html`] = dpxqFixture(
        `view_m_${id}-asian-2024.html`,
      );
    }
    const fetched: string[] = [];
    const pageFetch = multiSourceFetch(pages);
    const poll = () =>
      pollXiangqiBroadcastSourceOnce({
        sourceUrl,
        tourSlug: slug,
        fetchImpl: async (url, init) => {
          fetched.push(url);
          return await pageFetch(url, init);
        },
        sourcePolicy: { allowedHosts: ['www.dpxq.com'], allowLocal: false },
      });

    const first = await poll();
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    const rounds = await listXiangqiBroadcastRounds(slug);
    assert.deepEqual(
      rounds.map((round) => round.id),
      [`${slug}-r01`, `${slug}-r07`],
    );
    const r01 = await listXiangqiBroadcastBoards(`${slug}-r01`);
    const r07 = await listXiangqiBroadcastBoards(`${slug}-r07`);
    assert.equal(r01.length, 15, 'every table of round 1');
    assert.equal(r07.length, 16, 'every table of round 7, the final as its two games');
    const withMoves = [...r01, ...r07].filter((board) => board.moves.length > 0);
    assert.deepEqual(withMoves.map((board) => board.sourceBoardId).sort(), [
      'r01t13',
      'r01t15',
      'r07t01g1',
      'r07t01g2',
    ]);
    const t02 = r07.find((board) => board.sourceBoardId === 'r07t02')!;
    assert.equal(t02.status, 'complete');
    assert.equal(t02.result, '1-0');
    assert.equal(t02.red.name, '郑彦隆');
    assert.equal(t02.red.federation, '中国香港');
    assert.equal(t02.sourceUrl, 'http://www.dpxq.com/hldcg/round_9503_7.html');
    // The records did not rename the tour after their event tag.
    assert.equal(
      (await getXiangqiBroadcastTour(slug))?.name,
      '2024年第20届亚洲象棋个人锦标赛 男子组',
    );

    // Nothing changed: quiet. Round 1 is settled (every board finished) and
    // is not fetched again; rounds 2-6 hold nothing yet and still are.
    fetched.length = 0;
    const second = await poll();
    assert.equal(second.ok, false);
    assert.equal(second.ok ? '' : second.message, 'every listed board is already imported');
    const roundPages = fetched.filter((url) => url.includes('round_'));
    assert.equal(roundPages[0], 'http://www.dpxq.com/hldcg/round_9503.html');
    assert.equal(roundPages.includes('http://www.dpxq.com/hldcg/round_9503_1.html'), false);
    assert.equal(roundPages.length, 6);
    assert.equal(
      fetched.some((url) => url.includes('view_m_')),
      false,
      'records are final',
    );
    assert.equal((await listXiangqiBroadcastBoards(`${slug}-r07`)).length, 16);

    // The games database lists games, not results.
    const listed = await queryCompletedXiangqiBroadcastBoards({ event: '亚洲' });
    assert.equal(listed.total, 4);

    // A record filed under the pairing's id extends the results-only board.
    const moves = withMoves.find((board) => board.sourceBoardId === 'r01t13')!.moves;
    const extended = await applyXiangqiBroadcastBoardUpdate({
      ...t02,
      moves: moves.slice(0, 6),
      sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_1.html',
    });
    assert.equal(extended.ok ? extended.status : extended.kind, 'extended');

    // A record that arrives under its own id retires the results-only twin.
    const t03 = r07.find((board) => board.sourceBoardId === 'r07t03')!;
    const twin = await applyXiangqiBroadcastBoardUpdate({
      ...t03,
      id: `${slug}-${slug}-r07-bunmatched`,
      sourceBoardId: 'bunmatched',
      moves: moves.slice(0, 4),
      sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_2.html',
    });
    assert.equal(twin.ok ? twin.status : twin.kind, 'created');
    const after = (await listXiangqiBroadcastBoards(`${slug}-r07`)).map((board) => board.id);
    assert.equal(after.includes(t03.id), false, 'results-only twin retired');
    assert.equal(after.length, 16);

    // Rows stored before the two halves of a printed name were split (2026
    // World Rapid): the pairing carries both, a later round the Chinese alone,
    // and one row is a bye.
    const t04 = r07.find((board) => board.sourceBoardId === 'r07t04')!;
    const t05 = r07.find((board) => board.sourceBoardId === 'r07t05')!;
    const t06 = r07.find((board) => board.sourceBoardId === 'r07t06')!;
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL ?? '' });
    await client.connect();
    const plant = async (id: string, side: 'red' | 'black', tag: object) => {
      await client.query(
        `UPDATE xiangqi_broadcast_boards
            SET ${side} = $2::jsonb, payload = jsonb_set(payload, '{${side}}', $2::jsonb)
          WHERE id = $1`,
        [id, JSON.stringify(tag)],
      );
    };
    try {
      await plant(t04.id, 'red', {
        name: '林超贤 Lim Chau Sian',
        nameEn: 'Linchaoxian Lim Chau Sian',
        federation: '马来西亚',
      });
      await plant(t05.id, 'red', {
        name: '林超贤',
        nameEn: 'Lin Chaoxian',
        federation: '马来西亚',
      });
      await plant(t06.id, 'black', { name: 'NO', federation: '轮空' });
    } finally {
      await client.end();
    }
    const withoutBye = await listXiangqiBroadcastBoards(`${slug}-r07`);
    assert.equal(
      withoutBye.some((board) => board.id === t06.id),
      false,
      'a stored bye is not listed as a game',
    );
    const preview = await backfillXiangqiBroadcastTranslations({ dryRun: true, tourSlug: slug });
    assert.deepEqual(preview.changes.find((change) => change.id === t04.id)?.fields['red.name'], {
      before: '林超贤 Lim Chau Sian',
      after: '林超贤',
    });
    await backfillXiangqiBroadcastTranslations({ tourSlug: slug });
    const corrected = await listXiangqiBroadcastBoards(`${slug}-r07`);
    for (const id of [t04.id, t05.id]) {
      const red = corrected.find((board) => board.id === id)!.red;
      assert.deepEqual([red.name, red.nameEn], ['林超贤', 'Lim Chau Sian']);
    }
    const again = await backfillXiangqiBroadcastTranslations({ tourSlug: slug });
    assert.equal(again.changes.length, 0);

    // A record that prints both halves is the pairing stored under the Chinese.
    const record = corrected.find((board) => board.id === t04.id)!;
    await applyXiangqiBroadcastBoardUpdate({
      ...t04,
      red: { name: '林超贤 Lim Chau Sian', federation: '马来西亚' },
      black: record.black,
      id: `${slug}-${slug}-r07-bprinted`,
      sourceBoardId: 'bprinted',
      moves: moves.slice(0, 4),
      sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_3.html',
    });
    const last = (await listXiangqiBroadcastBoards(`${slug}-r07`)).map((board) => board.id);
    assert.equal(last.includes(t04.id), false, 'the pairing gives way to its record');
  });

  test('a table aggregate stored before its per-game rows is retired when they land', async () => {
    // The 2026 Asian championship, men, round 7 table 1: dpxq first listed the
    // playoff as one aggregate row, a poll stored it as r07t01, and the
    // per-game rows landed beside it; standings scored it as a fourth game.
    // Replayed on the 2024 final: poll 1 reads the round page before its
    // per-game rows and records exist, poll 2 reads it after.
    const dpxqFixture = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../fixtures/dpxq/${name}`, import.meta.url)), 'utf-8');
    const slug = 'asian-2024-men-playoff';
    const sourceUrl = `mistboard-discover://dpxq-tour?tour=9503&tourSlug=${slug}`;
    await importXiangqiBroadcastPack({
      tour: {
        schema: 'mistboard.xiangqi.broadcast.v1',
        slug,
        name: '2024年第20届亚洲象棋个人锦标赛 男子组',
        sourceUrl,
      },
      rounds: [],
      boards: [],
    });
    const full: Record<string, string> = {
      'http://www.dpxq.com/hldcg/round_9503.html': dpxqFixture(
        'round_9503-asian-2024-men-r07.html',
      ),
      'http://www.dpxq.com/hldcg/round_9503_1.html': dpxqFixture(
        'round_9503_1-asian-2024-men-r01.html',
      ),
      'http://www.dpxq.com/hldcg/movelist_9503.html': dpxqFixture(
        'movelist_9503-asian-2024-men-r01-r07.html',
      ),
    };
    for (const id of ['128342', '128343', '131470', '131471']) {
      full[`http://www.dpxq.com/hldcg/search/view_m_${id}.html`] = dpxqFixture(
        `view_m_${id}-asian-2024.html`,
      );
    }
    const dropLines = (html: string, pattern: RegExp) =>
      html
        .split('\n')
        .filter((line) => !pattern.test(line))
        .join('\n');
    const early = {
      ...full,
      'http://www.dpxq.com/hldcg/round_9503.html': dropLines(
        full['http://www.dpxq.com/hldcg/round_9503.html']!,
        /class="duojun"/,
      ),
      'http://www.dpxq.com/hldcg/movelist_9503.html': dropLines(
        full['http://www.dpxq.com/hldcg/movelist_9503.html']!,
        /第07轮/,
      ),
    };
    const poll = (pages: Record<string, string>) =>
      pollXiangqiBroadcastSourceOnce({
        sourceUrl,
        tourSlug: slug,
        fetchImpl: multiSourceFetch(pages),
        sourcePolicy: { allowedHosts: ['www.dpxq.com'], allowLocal: false },
      });
    const r07Ids = async () =>
      (await listXiangqiBroadcastBoards(`${slug}-r07`)).map((board) => board.sourceBoardId).sort();

    const first = await poll(early);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    assert.equal((await r07Ids()).includes('r07t01'), true, 'the aggregate stored as a board');

    const second = await poll(full);
    assert.equal(second.ok, true, second.ok ? '' : second.message);
    const ids = await r07Ids();
    assert.equal(ids.includes('r07t01'), false, 'the aggregate is retired');
    assert.deepEqual(
      ids.filter((id) => id.startsWith('r07t01')),
      ['r07t01g1', 'r07t01g2'],
    );
    assert.equal(ids.length, 16);
    if (second.ok) {
      assert.deepEqual(
        second.updates.flatMap((u) => (u.ok && u.status === 'retired' ? [u.boardId] : [])),
        [`${slug}-${slug}-r07-r07t01`],
      );
    }
    const logs = await listXiangqiBroadcastSyncLogs({ tourSlug: slug });
    assert.equal(logs.filter((log) => log.kind === 'superseded').length, 1);

    // Retired once: the next poll has nothing to do.
    const third = await poll(full);
    assert.equal(third.ok ? 'ok' : third.message, 'every listed board is already imported');
  });

  test('a team league round stored by table alone is re-filed by match, the old boards retired', async () => {
    // The 2026 women's league (dpxq 12776) round 1: 19 games in five matches,
    // no records. Keyed by round and table, prod held six boards, each the
    // last match's game at that table. Replayed: the six as stored, then a
    // poll that keys by match.
    const dpxqFixture = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../fixtures/dpxq/${name}`, import.meta.url)), 'utf-8');
    const slug = 'womens-league-2026';
    const sourceUrl = `mistboard-discover://dpxq-tour?tour=12776&tourSlug=${slug}`;
    const roundPage = dpxqFixture('round_12776_1-womens-league-2026-r01.html');
    const roundId = `${slug}-r01`;
    const parsed = parseDpxqRoundPage(roundPage)!;
    // The old key: the last pairing read at each table wins.
    const byTable = new Map<number, (typeof parsed.pairings)[number]>();
    for (const pairing of parsed.pairings) byTable.set(pairing.table, pairing);
    const stale = [...byTable.values()].map(({ match, matchName, order, ...pairing }) =>
      dpxqPairingBoard({
        tourSlug: slug,
        roundId,
        pairing,
        sourceUrl: 'http://www.dpxq.com/hldcg/round_12776_1.html',
      }),
    );
    assert.equal(stale.length, 6);
    await importXiangqiBroadcastPack({
      tour: {
        schema: 'mistboard.xiangqi.broadcast.v1',
        slug,
        name: '2026年全国象棋女子甲级联赛',
        sourceUrl,
      },
      rounds: [
        {
          schema: 'mistboard.xiangqi.broadcast.v1',
          id: roundId,
          tourSlug: slug,
          name: 'Round 1',
          sourceUrl: 'http://www.dpxq.com/hldcg/round_12776_1.html',
        },
      ],
      boards: stale,
    });
    const page1Only = roundPage.replace(/最新对阵<\/a>\(\d+\)/, '最新对阵</a>(1)');
    const poll = () =>
      pollXiangqiBroadcastSourceOnce({
        sourceUrl,
        tourSlug: slug,
        fetchImpl: multiSourceFetch({
          'http://www.dpxq.com/hldcg/round_12776.html': page1Only,
          'http://www.dpxq.com/hldcg/round_12776_1.html': page1Only,
          'http://www.dpxq.com/hldcg/movelist_12776.html': '<html><body></body></html>',
        }),
        sourcePolicy: { allowedHosts: ['www.dpxq.com'], allowLocal: false },
      });

    const first = await poll();
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    const boards = await listXiangqiBroadcastBoards(roundId);
    const ids = boards.map((board) => board.sourceBoardId);
    assert.equal(boards.length, 19, 'every game of the round, the six table-keyed boards retired');
    assert.equal(
      ids.some((id) => /^r01t/.test(id)),
      false,
    );
    const tangDan = boards.find((board) => board.red.name === '唐丹')!;
    assert.equal(tangDan.sourceBoardId, 'r01m03t01');
    assert.equal(tangDan.result, '1-0');
    assert.equal(tangDan.details?.match, '北京棋院-浙江泰顺队');
    const logs = await listXiangqiBroadcastSyncLogs({ tourSlug: slug });
    assert.equal(logs.filter((log) => log.kind === 'superseded').length, 6);

    const second = await poll();
    assert.equal(second.ok ? 'ok' : second.message, 'every listed board is already imported');
  });

  test('the same league as prod held it: latest round paired by team only, round 1 settled', async () => {
    // Prod after 2026-10-03: dpxq's latest round page was round 10, paired by
    // team with no individual table, and round 1's six collided boards were all
    // complete, so the round counted as settled. Every poll answered "lists no
    // game records yet" and the six boards stayed until 10-10.
    const dpxqFixture = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../fixtures/dpxq/${name}`, import.meta.url)), 'utf-8');
    const slug = 'womens-league-2026-prod';
    const sourceUrl = `mistboard-discover://dpxq-tour?tour=12776&tourSlug=${slug}`;
    const roundOnePage = dpxqFixture('round_12776_1-womens-league-2026-r01.html');
    const parsed = parseDpxqRoundPage(roundOnePage)!;
    const byTable = new Map<number, (typeof parsed.pairings)[number]>();
    for (const pairing of parsed.pairings) byTable.set(pairing.table, pairing);
    const stale = [...byTable.values()].map(({ match, matchName, order, ...pairing }) =>
      dpxqPairingBoard({
        tourSlug: slug,
        roundId: `${slug}-r01`,
        pairing,
        sourceUrl: 'http://www.dpxq.com/hldcg/round_12776_1.html',
      }),
    );
    await importXiangqiBroadcastPack({
      tour: {
        schema: 'mistboard.xiangqi.broadcast.v1',
        slug,
        name: '2026年全国象棋女子甲级联赛',
        sourceUrl,
      },
      rounds: [1, 2].map((n) => ({
        schema: 'mistboard.xiangqi.broadcast.v1' as const,
        id: `${slug}-r0${n}`,
        tourSlug: slug,
        name: `Round ${n}`,
      })),
      boards: stale,
    });
    // The captures predate the 比赛时间 read; live pages state it, and an
    // undated round of results is read again until a page dates it.
    const dated = (html: string, day: string) =>
      `${html}<td style="text-align:left;">比赛时间：${day}</td>`;
    const poll = () =>
      pollXiangqiBroadcastSourceOnce({
        sourceUrl,
        tourSlug: slug,
        fetchImpl: multiSourceFetch({
          'http://www.dpxq.com/hldcg/round_12776.html': dated(
            dpxqFixture('round_12776-womens-league-2026-latest-r10.html'),
            '2026-10-03',
          ),
          'http://www.dpxq.com/hldcg/round_12776_1.html': dated(roundOnePage, '2026-09-12'),
          'http://www.dpxq.com/hldcg/round_12776_2.html': dated(
            dpxqFixture('round_12776_2-womens-league-2026-r02.html'),
            '2026-09-13',
          ),
          'http://www.dpxq.com/hldcg/movelist_12776.html': '<html><body></body></html>',
        }),
        sourcePolicy: { allowedHosts: ['www.dpxq.com'], allowLocal: false },
      });
    const ids = async (round: number) =>
      (await listXiangqiBroadcastBoards(`${slug}-r0${round}`)).map((b) => b.sourceBoardId);

    // Round 2 lands keyed by match. Round 1's stale boards carry no date, so
    // the same pass reads round 1 again and re-files it by match.
    const first = await poll();
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    assert.equal((await ids(2)).length, 16);
    assert.ok((await ids(2)).every((id) => /^r02m\d+t\d+$/.test(id)));
    const roundOne = await ids(1);
    assert.equal(roundOne.length, 19);
    assert.equal(
      roundOne.some((id) => /^r01t/.test(id)),
      false,
    );
    const logs = await listXiangqiBroadcastSyncLogs({ tourSlug: slug });
    assert.equal(logs.filter((log) => log.kind === 'superseded').length, 6);

    // Both rounds are dated and keyed by match now, so they settle.
    const second = await poll();
    assert.equal(second.ok ? 'ok' : second.message, 'every listed board is already imported');
  });

  test('explicit correction can replace a non-prefix legal board update', async () => {
    const pack = await fixturePack();
    const fullBoard = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });

    const sideLine: XiangqiBroadcastBoard = {
      ...fullBoard,
      status: 'live',
      result: '*',
      moves: [
        { from: 'h3', to: 'e3' },
        { from: 'h8', to: 'e8' },
        { from: 'a1', to: 'a2' },
      ],
    };
    const correction: XiangqiBroadcastBoard = {
      ...fullBoard,
      status: 'live',
      result: '*',
      moves: [
        { from: 'h3', to: 'e3' },
        { from: 'h8', to: 'e8' },
        { from: 'b1', to: 'c3' },
      ],
    };

    const created = await applyXiangqiBroadcastBoardUpdate(sideLine);
    assert.equal(created.ok ? created.status : created.kind, 'created');
    const rejected = await applyXiangqiBroadcastBoardUpdate(correction);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.ok ? '' : rejected.kind, 'incompatible_update');

    const corrected = await applyXiangqiBroadcastBoardUpdate(correction, { allowCorrection: true });
    assert.equal(corrected.ok, true);
    assert.equal(corrected.ok ? corrected.status : '', 'corrected');
    assert.deepEqual((await getXiangqiBroadcastBoard(fullBoard.id))?.moves, correction.moves);

    const logs = await listXiangqiBroadcastSyncLogs({ boardId: fullBoard.id });
    assert.equal(
      logs.some((log) => log.kind === 'corrected'),
      true,
    );
  });

  test('fixture tape runner applies a full local live simulation', async () => {
    const pack = await fixturePack();
    const result = await runXiangqiBroadcastTape({ pack, tape: fixtureTape(), speed: 'instant' });

    assert.equal(result.framesApplied, 9);
    assert.deepEqual(
      result.updates.map((update) => (update.ok ? update.status : update.kind)),
      [
        'created',
        'created',
        'extended',
        'extended',
        'unchanged',
        'extended',
        'extended',
        'extended',
        'extended',
      ],
    );

    const board1 = await getXiangqiBroadcastBoard('2025-wxc-sample-men-r1-b01');
    const board2 = await getXiangqiBroadcastBoard('2025-wxc-sample-men-r1-b02');
    assert.equal(board1?.status, 'complete');
    assert.equal(board1?.result, '1-0');
    assert.equal(board1?.moves.length, 8);
    assert.equal(board2?.status, 'live');
    assert.equal(board2?.moves.length, 4);
  });

  test('source poller imports tour rounds and live board snapshots', async () => {
    const pack = await fixturePack();
    const source = xiangqiBroadcastSourceResponse(pack, fixtureTape(), 16000, 'clean');
    assert.equal(source.status, 200);
    assert.ok(!('malformed' in source.body));
    if ('malformed' in source.body) return;

    const updatedBody = {
      ...source.body,
      rounds: [{ ...(source.body.rounds[0] as Record<string, unknown>), name: 'Round 1 Live' }],
    };
    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch(updatedBody),
    });

    assert.equal(result.ok, true);
    assert.equal(result.ok ? result.roundsImported : 0, 1);
    assert.equal(result.ok ? result.boardsSeen : 0, 2);
    assert.deepEqual(
      result.ok ? result.updates.map((update) => (update.ok ? update.status : update.kind)) : [],
      ['created', 'created'],
    );

    const rounds = await listXiangqiBroadcastRounds('2025-wxc-sample');
    assert.equal(rounds[0]?.name, 'Round 1 Live');
    assert.equal((await getXiangqiBroadcastBoard('2025-wxc-sample-men-r1-b01'))?.moves.length, 8);
    assert.equal((await getXiangqiBroadcastBoard('2025-wxc-sample-men-r1-b02'))?.moves.length, 2);
  });

  test('source poller updates persisted broadcast stream snapshots', async () => {
    const pack = await fixturePack();
    const fullBoard = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });
    await applyXiangqiBroadcastBoardUpdate({
      ...fullBoard,
      status: 'live',
      result: '*',
      moves: [],
    });

    const boardBefore = await xiangqiBroadcastBoardStreamForApi(fullBoard.id);
    const roundBefore = await xiangqiBroadcastRoundStreamForApi(
      fullBoard.tourSlug,
      fullBoard.roundId,
    );
    const source = xiangqiBroadcastSourceResponse(pack, fixtureTape(), 16000, 'clean');
    assert.equal(source.status, 200);
    assert.ok(!('malformed' in source.body));
    if ('malformed' in source.body) return;

    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch(source.body),
    });

    assert.equal(result.ok, true);
    const boardAfter = await xiangqiBroadcastBoardStreamForApi(fullBoard.id);
    const roundAfter = await xiangqiBroadcastRoundStreamForApi(
      fullBoard.tourSlug,
      fullBoard.roundId,
    );

    assert.ok(boardBefore);
    assert.ok(boardAfter);
    assert.ok(roundBefore);
    assert.ok(roundAfter);
    assert.notEqual(boardBefore.version, boardAfter.version);
    assert.notEqual(roundBefore.version, roundAfter.version);
    assert.equal(boardBefore.payload.timeline.length, 0);
    assert.equal(boardAfter.payload.timeline.length, 8);
    assert.equal(roundBefore.payload.boards.length, 1);
    assert.equal(roundAfter.payload.boards.length, 2);
  });

  test('source poller logs malformed HTTP and timeout failures', async () => {
    const httpError = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch({ error: 'fixture_source_error' }, 500),
    });
    assert.equal(httpError.ok, false);
    assert.equal(httpError.ok ? '' : httpError.kind, 'source_http_error');

    const malformed = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch({ malformed: true, boards: { bad: true } }),
    });
    assert.equal(malformed.ok, false);
    assert.equal(malformed.ok ? '' : malformed.kind, 'source_malformed');

    const timedOut = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      timeoutMs: 1,
      fetchImpl: timeoutFetch(),
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.ok ? '' : timedOut.kind, 'source_timeout');

    const logs = await listXiangqiBroadcastSyncLogs({});
    assert.deepEqual(logs.map((log) => log.kind).sort(), [
      'source_http_error',
      'source_malformed',
      'source_timeout',
    ]);
    const malformedLog = logs.find((log) => log.kind === 'source_malformed');
    assert.deepEqual(malformedLog?.payload.bodySummary, {
      type: 'object',
      keys: ['boards', 'malformed'],
      keyCount: 2,
    });
    assert.equal(Object.hasOwn(malformedLog?.payload ?? {}, 'body'), false);
  });

  test('source poller stamps its failure logs with the tour it was polling for', async () => {
    const malformed = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      tourSlug: '2026-shanghai-cup',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch({ malformed: true, boards: { bad: true } }),
    });
    assert.equal(malformed.ok, false);
    // The tour endpoint reads health as the newest log WITH its slug, so an
    // unstamped error is invisible there: five days of source_malformed on the
    // 2026 Shanghai Cup read as "no sync log" while the source was misconfigured.
    const logs = await listXiangqiBroadcastSyncLogs({ tourSlug: '2026-shanghai-cup' });
    assert.deepEqual(
      logs.map((log) => log.kind),
      ['source_malformed'],
    );
  });

  test('source poller rejects disallowed URLs before fetch', async () => {
    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://unapproved.example/source.json',
      sourcePolicy: { allowedHosts: [], allowLocal: false },
      fetchImpl: async () => {
        throw new Error('fetch should not run');
      },
    });

    assert.equal(result.ok, false);
    assert.equal(result.ok ? '' : result.kind, 'source_disallowed');

    const logs = await listXiangqiBroadcastSyncLogs({});
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.kind, 'source_disallowed');
    assert.equal(logs[0]?.payload.reason, 'host_not_allowed');
    assert.equal(logs[0]?.payload.sourceUrl, 'https://unapproved.example/source.json');
  });

  test('dry-run poll previews board updates without persisting anything', async () => {
    const pack = await fixturePack();
    const source = xiangqiBroadcastSourceResponse(pack, fixtureTape(), 16000, 'clean');
    assert.equal(source.status, 200);
    assert.ok(!('malformed' in source.body));
    if ('malformed' in source.body) return;

    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch(source.body),
      dryRun: true,
    });

    assert.equal(result.ok, true);
    assert.equal(result.dryRun, true);
    assert.deepEqual(
      result.ok ? result.updates.map((update) => (update.ok ? update.status : update.kind)) : [],
      ['created', 'created'],
    );

    assert.equal(await getXiangqiBroadcastTour('2025-wxc-sample'), null);
    assert.equal((await listXiangqiBroadcastRounds('2025-wxc-sample')).length, 0);
    assert.equal((await listXiangqiBroadcastSyncLogs({})).length, 0);
  });

  test('dry-run poll previews corrections against existing persisted state', async () => {
    const pack = await fixturePack();
    await importXiangqiBroadcastPack(pack);

    const board = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    const divergent: XiangqiBroadcastBoard = {
      ...board,
      status: 'live',
      result: '*',
      moves: [{ from: 'a4', to: 'a5' }],
    };
    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch({ tour: pack.tour, rounds: pack.rounds, boards: [divergent] }),
      dryRun: true,
      allowCorrection: true,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(
      result.ok ? result.updates.map((update) => (update.ok ? update.status : update.kind)) : [],
      ['corrected'],
    );

    const persisted = await getXiangqiBroadcastBoard(board.id);
    assert.deepEqual(persisted?.moves, board.moves);
    assert.equal((await listXiangqiBroadcastSyncLogs({})).length, 0);
  });

  test('dry-run poll failures record no sync logs', async () => {
    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/source.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch({ error: 'fixture_source_error' }, 500),
      dryRun: true,
    });

    assert.equal(result.ok, false);
    assert.equal(result.ok ? '' : result.kind, 'source_http_error');
    assert.equal((await listXiangqiBroadcastSyncLogs({})).length, 0);
  });

  test('source poller converts a WXF DhtmlXQ page directly', async () => {
    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/r1a.html',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch(WXF_FIXTURE_HTML),
    });

    assert.equal(result.ok, true);
    assert.equal(result.ok ? result.boardsSeen : 0, 2);
    assert.equal(result.ok ? result.boardsFailed : 1, 0);

    const tour = await getXiangqiBroadcastTour(result.ok ? result.tourSlug : '');
    assert.ok(tour);
    const rounds = await listXiangqiBroadcastRounds(tour.slug);
    assert.equal(rounds.length, 1);
    assert.equal((await listXiangqiBroadcastBoards(rounds[0]!.id)).length, 2);
  });

  test('source poller broadcasts a growing dpxq live board: created then extended to complete', async () => {
    const sourceUrl = 'https://fixture.invalid/view.asp?owner=u&id=1';
    const poll = (page: string) =>
      pollXiangqiBroadcastSourceOnce({
        sourceUrl,
        sourcePolicy: FIXTURE_SOURCE_POLICY,
        fetchImpl: sourceFetch(page),
      });

    const first = await poll(dpxqLiveBoardPage({ plies: 4 }));
    assert.equal(first.ok, true);
    assert.deepEqual(first.ok ? first.updates.map((u) => (u.ok ? u.status : u.kind)) : [], [
      'created',
    ]);

    const second = await poll(dpxqLiveBoardPage({ plies: 12 }));
    assert.deepEqual(second.ok ? second.updates.map((u) => (u.ok ? u.status : u.kind)) : [], [
      'extended',
    ]);

    const third = await poll(dpxqLiveBoardPage({ plies: 30, result: '和' }));
    assert.deepEqual(third.ok ? third.updates.map((u) => (u.ok ? u.status : u.kind)) : [], [
      'extended',
    ]);

    // The persisted board reflects the final live state: full ply count, drawn,
    // complete. This is the live-broadcast loop end to end through the DB path.
    const tourSlug = third.ok ? third.tourSlug : '';
    const rounds = await listXiangqiBroadcastRounds(tourSlug);
    const boards = await listXiangqiBroadcastBoards(rounds[0]!.id);
    assert.equal(boards.length, 1);
    assert.equal(boards[0]?.moves.length, 30);
    assert.equal(boards[0]?.status, 'complete');
    assert.equal(boards[0]?.result, '1/2-1/2');

    // Ingestion caches English names next to the Chinese originals on every
    // persisted level (tour, round, both players).
    const tour = await getXiangqiBroadcastTour(tourSlug);
    assert.equal(tour?.name, '赛事测试杯');
    assert.match(tour?.nameEn ?? '', /Cup$/);
    assert.equal(rounds[0]?.name, '第01轮');
    assert.equal(rounds[0]?.nameEn, 'Round 1');
    assert.equal(boards[0]?.red.name, '王天一');
    assert.equal(boards[0]?.red.nameEn, 'Wang Tianyi');
    assert.equal(boards[0]?.black.name, '郑惟桐');
    assert.equal(boards[0]?.black.nameEn, 'Zheng Weitong');

    // The completed-game search projection surfaces the cached English names
    // and matches English queries against them.
    const found = await queryCompletedXiangqiBroadcastBoards({ player: 'Wang Tianyi' });
    assert.equal(found.boards.length, 1);
    // The count describes the same filtered slice as the rows, not the table.
    assert.equal(found.total, 1);
    assert.equal(found.boards[0]?.redName, '王天一');
    assert.equal(found.boards[0]?.redNameEn, 'Wang Tianyi');
    assert.equal(found.boards[0]?.blackNameEn, 'Zheng Weitong');
    assert.equal(found.boards[0]?.roundNameEn, 'Round 1');
    assert.match(found.boards[0]?.tourNameEn ?? '', /Cup$/);

    // The /games search walks this lane page by page, so an offset skips rows
    // while the total still counts the whole filtered set.
    const skipped = await queryCompletedXiangqiBroadcastBoards({
      player: 'Wang Tianyi',
      offset: 1,
    });
    assert.deepEqual(skipped.boards, []);
    assert.equal(skipped.total, 1);
  });

  test('translate-backfill recomputes cached English names without re-importing', async () => {
    // Ingest a Chinese dpxq game, then strip the cached translations with raw
    // SQL to simulate rows persisted before translation existed.
    const polled = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/view.asp?owner=u&id=1',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch(dpxqLiveBoardPage({ plies: 30, result: '和' })),
    });
    assert.equal(polled.ok, true);
    const tourSlug = polled.ok ? polled.tourSlug : '';

    const client = new pg.Client({ connectionString: TEST_DATABASE_URL ?? '' });
    await client.connect();
    try {
      await client.query(`UPDATE xiangqi_broadcast_tours SET payload = payload - 'nameEn'`);
      await client.query(`UPDATE xiangqi_broadcast_rounds SET payload = payload - 'nameEn'`);
      await client.query(
        `UPDATE xiangqi_broadcast_boards
            SET red = red - 'nameEn',
                black = black - 'nameEn',
                payload = jsonb_set(
                  jsonb_set(payload, '{red}', (payload->'red') - 'nameEn'),
                  '{black}',
                  (payload->'black') - 'nameEn'
                )`,
      );
    } finally {
      await client.end();
    }
    assert.equal((await getXiangqiBroadcastTour(tourSlug))?.nameEn, undefined);

    // Dry run reports the pending changes but writes nothing.
    const preview = await backfillXiangqiBroadcastTranslations({ dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.changes.length, 3);
    assert.equal((await getXiangqiBroadcastTour(tourSlug))?.nameEn, undefined);

    // The real run restores every cached translation.
    const applied = await backfillXiangqiBroadcastTranslations();
    assert.equal(applied.changes.length, 3);
    const tour = await getXiangqiBroadcastTour(tourSlug);
    assert.match(tour?.nameEn ?? '', /Cup$/);
    const rounds = await listXiangqiBroadcastRounds(tourSlug);
    assert.equal(rounds[0]?.nameEn, 'Round 1');
    const boards = await listXiangqiBroadcastBoards(rounds[0]!.id);
    assert.equal(boards[0]?.red.nameEn, 'Wang Tianyi');
    assert.equal(boards[0]?.black.nameEn, 'Zheng Weitong');

    // Re-running is a no-op once the caches match.
    const repeat = await backfillXiangqiBroadcastTranslations();
    assert.equal(repeat.changes.length, 0);
  });

  test('translate-backfill CLI previews by default, scopes to --tour, and writes only with --apply', async () => {
    const polled = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/view.asp?owner=u&id=1',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: sourceFetch(dpxqLiveBoardPage({ plies: 30, result: '和' })),
    });
    assert.equal(polled.ok, true);
    const tourSlug = polled.ok ? polled.tourSlug : '';
    const [round] = await listXiangqiBroadcastRounds(tourSlug);
    const redName = async () => (await listXiangqiBroadcastBoards(round!.id))[0]?.red.nameEn;

    // Plant the state a corrected romanisation leaves behind: a stored board
    // still carrying the old English spelling of a player.
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL ?? '' });
    await client.connect();
    try {
      await client.query(
        `UPDATE xiangqi_broadcast_boards
            SET red = jsonb_set(red, '{nameEn}', '"Wang Tian Yi"'),
                payload = jsonb_set(payload, '{red,nameEn}', '"Wang Tian Yi"')
          WHERE tour_slug = $1`,
        [tourSlug],
      );
    } finally {
      await client.end();
    }
    assert.equal(await redName(), 'Wang Tian Yi');

    // No flag is a dry run: it names the old and new value and writes nothing.
    const previewOptions = backfillOptions(parseBackfillCliArgs(['--tour', tourSlug]));
    assert.deepEqual(previewOptions, { dryRun: true, tourSlug });
    const preview = await backfillXiangqiBroadcastTranslations(previewOptions);
    assert.equal(preview.dryRun, true);
    assert.deepEqual(
      preview.changes.map((change) => change.fields),
      [{ 'red.nameEn': { before: 'Wang Tian Yi', after: 'Wang Tianyi' } }],
    );
    const lines = backfillReportLines(preview);
    assert.ok(lines.some((line) => line.endsWith('red.nameEn: Wang Tian Yi -> Wang Tianyi')));
    assert.ok(lines.some((line) => line.includes('re-run with --apply')));
    assert.equal(await redName(), 'Wang Tian Yi');

    // --tour scopes the pass: another event's slug reads none of this one.
    const elsewhere = await backfillXiangqiBroadcastTranslations(
      backfillOptions(parseBackfillCliArgs(['--tour', 'another-event', '--apply'])),
    );
    assert.equal(elsewhere.toursSeen, 0);
    assert.equal(elsewhere.boardsSeen, 0);
    assert.equal(elsewhere.changes.length, 0);
    assert.equal(await redName(), 'Wang Tian Yi');

    // --apply writes the fix, and a second pass finds nothing left.
    const applied = await backfillXiangqiBroadcastTranslations(
      backfillOptions(parseBackfillCliArgs(['--tour', tourSlug, '--apply'])),
    );
    assert.equal(applied.dryRun, false);
    assert.equal(applied.changes.length, 1);
    assert.equal(await redName(), 'Wang Tianyi');
    const repeat = await backfillXiangqiBroadcastTranslations(
      backfillOptions(parseBackfillCliArgs(['--tour', tourSlug])),
    );
    assert.equal(repeat.changes.length, 0);
  });

  test('source poller walks a manifest of multiple pages through one policy gate', async () => {
    const manifest = {
      schema: 'mistboard.xiangqi.broadcast.manifest.v1',
      sources: [
        {
          url: 'https://fixture.invalid/r1a.html',
          tourSlug: 'wxc-manifest',
          tourName: 'WXC Manifest',
          roundId: 'wxc-manifest-r1a',
          roundName: 'Round 1 Page A',
        },
        {
          url: 'https://fixture.invalid/r1b.html',
          tourSlug: 'wxc-manifest',
          tourName: 'WXC Manifest',
          roundId: 'wxc-manifest-r1b',
          roundName: 'Round 1 Page B',
        },
        {
          url: 'https://unapproved.example/r1c.html',
          tourSlug: 'wxc-manifest',
          roundId: 'wxc-manifest-r1c',
        },
      ],
    };
    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/manifest.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: multiSourceFetch({
        'https://fixture.invalid/manifest.json': manifest,
        'https://fixture.invalid/r1a.html': WXF_FIXTURE_HTML,
        'https://fixture.invalid/r1b.html': WXF_FIXTURE_HTML_PAGE_B,
      }),
    });

    assert.equal(result.ok, true);
    assert.equal(result.ok ? result.tourSlug : '', 'wxc-manifest');
    assert.equal(
      (await getXiangqiBroadcastTour('wxc-manifest'))?.sourceUrl,
      'https://fixture.invalid/manifest.json',
    );
    assert.equal(result.ok ? result.sourcesSeen : 0, 3);
    assert.equal(result.ok ? result.sourcesFailed : 0, 1);
    assert.equal(result.ok ? result.roundsImported : 0, 2);
    assert.equal(result.ok ? result.boardsSeen : 0, 4);
    assert.equal(result.ok ? result.boardsFailed : 1, 0);

    const rounds = await listXiangqiBroadcastRounds('wxc-manifest');
    assert.deepEqual(
      rounds.map((round) => round.id),
      ['wxc-manifest-r1a', 'wxc-manifest-r1b'],
    );
    assert.equal((await listXiangqiBroadcastBoards('wxc-manifest-r1a')).length, 2);
    assert.equal((await listXiangqiBroadcastBoards('wxc-manifest-r1b')).length, 2);

    const logs = await listXiangqiBroadcastSyncLogs({});
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.kind, 'source_disallowed');
    assert.equal(logs[0]?.payload.manifestUrl, 'https://fixture.invalid/manifest.json');
  });

  test('tour poll modes persist, default to auto, and off drops a tour from the schedule', async () => {
    const pack = await fixturePack();
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });

    // A new tour is auto: listed for the scheduler, which applies its window.
    const listed = await listXiangqiBroadcastScheduledTours();
    const createdAt = listed[0]?.createdAt;
    assert.equal(typeof createdAt, 'string');
    assert.deepEqual(listed, [
      {
        slug: '2025-wxc-sample',
        sourceUrl: 'https://www.wxf-xiangqi.org/',
        pollMode: 'auto',
        pollIntervalMs: 30_000,
        startsAt: '2025-09-21T00:00:00.000Z',
        endsAt: '2025-09-27T00:00:00.000Z',
        createdAt,
        boards: { total: 0, recorded: 0 },
      },
    ]);
    // Boards with moves are what end the scheduler's late tail (#493); the
    // listing counts them, and a results-only board counts as not recorded.
    await importXiangqiBroadcastPack(pack);
    // The fixture's two boards both carry moves.
    assert.deepEqual((await listXiangqiBroadcastScheduledTours())[0]?.boards, {
      total: 2,
      recorded: 2,
    });
    const { rows: blanked } = await getPool().query<{ id: string; ply_count: number }>(
      `UPDATE xiangqi_broadcast_boards AS board SET ply_count = 0
         FROM (SELECT id, ply_count FROM xiangqi_broadcast_boards
                WHERE tour_slug = $1 ORDER BY id LIMIT 1) AS old
        WHERE board.id = old.id
        RETURNING old.id, old.ply_count`,
      ['2025-wxc-sample'],
    );
    assert.deepEqual((await listXiangqiBroadcastScheduledTours())[0]?.boards, {
      total: 2,
      recorded: 1,
    });
    // A tour whose tail began past the late cap is listed without counts, so
    // its boards are not scanned on every tick.
    assert.equal(
      (await listXiangqiBroadcastScheduledTours(Date.now() + 400 * 24 * 60 * 60_000))[0]?.boards,
      null,
    );
    await getPool().query(`UPDATE xiangqi_broadcast_boards SET ply_count = $2 WHERE id = $1`, [
      blanked[0]?.id,
      blanked[0]?.ply_count,
    ]);
    // The 2025 fixture event is long past, but the tour was seeded just now:
    // a backfill polls for the tail counted from its creation.
    const fresh = await getXiangqiBroadcastTour('2025-wxc-sample');
    assert.equal(fresh?.pollMode, 'auto');
    assert.equal(fresh?.pollEnabled, true);
    // Seeded more than the tail ago, auto stops polling it.
    await getPool().query(
      `UPDATE xiangqi_broadcast_tours SET created_at = now() - interval '8 days' WHERE slug = $1`,
      ['2025-wxc-sample'],
    );
    assert.equal((await getXiangqiBroadcastTour('2025-wxc-sample'))?.pollEnabled, false);

    const updated = await setXiangqiBroadcastTourSchedule('2025-wxc-sample', {
      pollMode: 'on',
      pollIntervalMs: 15_000,
    });
    assert.equal(updated?.pollMode, 'on');
    assert.equal(updated?.pollIntervalMs, 15_000);

    const tour = await getXiangqiBroadcastTour('2025-wxc-sample');
    assert.equal(tour?.pollMode, 'on');
    assert.equal(tour?.pollEnabled, true);
    assert.equal(tour?.pollIntervalMs, 15_000);
    // The retired column follows `on` so a rollback reads a sane value.
    const legacy = await getPool().query<{ poll_enabled: boolean }>(
      `SELECT poll_enabled FROM xiangqi_broadcast_tours WHERE slug = $1`,
      ['2025-wxc-sample'],
    );
    assert.equal(legacy.rows[0]?.poll_enabled, true);

    // Re-importing the pack must not clobber the operator's schedule.
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });
    assert.equal((await getXiangqiBroadcastTour('2025-wxc-sample'))?.pollMode, 'on');

    await setXiangqiBroadcastTourSchedule('2025-wxc-sample', {
      pollMode: 'off',
      pollIntervalMs: 15_000,
    });
    assert.deepEqual(await listXiangqiBroadcastScheduledTours(), []);

    assert.equal(
      await setXiangqiBroadcastTourSchedule('missing-tour', {
        pollMode: 'on',
        pollIntervalMs: 15_000,
      }),
      null,
    );
  });

  test('migration 150 keeps polling tours on only inside their window, the rest auto', async () => {
    const sql = readFileSync(
      fileURLToPath(new URL('../migrations/150_xiangqi_broadcast_poll_mode.sql', import.meta.url)),
      'utf-8',
    );
    const update = sql.slice(sql.indexOf('UPDATE xiangqi_broadcast_tours'));
    const pack = await fixturePack();
    const {
      startsAt: _startsAt,
      endsAt: _endsAt,
      ...undatedTour
    } = pack.tour as XiangqiBroadcastTour;
    const hour = 60 * 60_000;
    const now = Date.now();
    const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const cases: Array<{
      slug: string;
      enabled: boolean;
      startsAt: string | null;
      endsAt: string | null;
      expected: 'auto' | 'on';
    }> = [
      // Polling and live: stays on.
      {
        slug: 'm-live',
        enabled: true,
        startsAt: iso(-24 * hour),
        endsAt: iso(24 * hour),
        expected: 'on',
      },
      // Polling, ended a day ago (inside the 7-day tail): stays on.
      {
        slug: 'm-tail',
        enabled: true,
        startsAt: iso(-72 * hour),
        endsAt: iso(-24 * hour),
        expected: 'on',
      },
      // Polling, starts in 6 h (inside the 12 h lead): stays on.
      {
        slug: 'm-lead',
        enabled: true,
        startsAt: iso(6 * hour),
        endsAt: iso(48 * hour),
        expected: 'on',
      },
      // Polling with no dates: auto would never poll it, so on.
      { slug: 'm-undated', enabled: true, startsAt: null, endsAt: null, expected: 'on' },
      // Polling, ended a week ago: auto (the window is closed either way).
      {
        slug: 'm-old',
        enabled: true,
        startsAt: iso(-240 * hour),
        endsAt: iso(-168 * hour),
        expected: 'auto',
      },
      // Polling, a week away: auto (it opens by itself).
      {
        slug: 'm-soon',
        enabled: true,
        startsAt: iso(168 * hour),
        endsAt: iso(240 * hour),
        expected: 'auto',
      },
      // Off and upcoming: auto, so it turns on by itself.
      {
        slug: 'm-off-soon',
        enabled: false,
        startsAt: iso(168 * hour),
        endsAt: iso(240 * hour),
        expected: 'auto',
      },
      // Off and live: auto, which polls it now.
      {
        slug: 'm-off-live',
        enabled: false,
        startsAt: iso(-24 * hour),
        endsAt: iso(24 * hour),
        expected: 'auto',
      },
    ];
    for (const entry of cases) {
      await importXiangqiBroadcastPack({
        tour: {
          ...undatedTour,
          slug: entry.slug,
          ...(entry.startsAt ? { startsAt: entry.startsAt } : {}),
          ...(entry.endsAt ? { endsAt: entry.endsAt } : {}),
        },
        rounds: [],
        boards: [],
      });
      await getPool().query(
        `UPDATE xiangqi_broadcast_tours
            SET poll_enabled = $2, poll_mode = 'auto', starts_at = $3, ends_at = $4
          WHERE slug = $1`,
        [entry.slug, entry.enabled, entry.startsAt, entry.endsAt],
      );
    }
    await getPool().query(update);
    const { rows } = await getPool().query<{ slug: string; poll_mode: string }>(
      `SELECT slug, poll_mode FROM xiangqi_broadcast_tours WHERE slug LIKE 'm-%' ORDER BY slug`,
    );
    const actual = Object.fromEntries(rows.map((row) => [row.slug, row.poll_mode]));
    for (const entry of cases) {
      assert.equal(actual[entry.slug], entry.expected, entry.slug);
    }
  });

  test('the analysis sweep finds finished boards without analysis, and a move change drops a stored one', async () => {
    const pack = await fixturePack();
    const fullBoard = (pack.boards as XiangqiBroadcastBoard[])[0]!;
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });
    const partial: XiangqiBroadcastBoard = {
      ...fullBoard,
      status: 'complete',
      moves: fullBoard.moves.slice(0, 2),
    };
    await applyXiangqiBroadcastBoardUpdate(partial);
    const query = { engineId: 'engine@1', depth: 12, maxPlies: 300, skip: [] as string[] };

    assert.equal((await nextUnanalysedXiangqiBroadcastBoard(query))?.id, fullBoard.id);
    assert.equal(
      await nextUnanalysedXiangqiBroadcastBoard({ ...query, skip: [fullBoard.id] }),
      null,
    );
    // The top events go first, and a board outside them is still found.
    assert.equal(
      (await nextUnanalysedXiangqiBroadcastBoard({ ...query, preferTourSlugs: ['another-tour'] }))
        ?.id,
      fullBoard.id,
    );
    assert.equal(
      (
        await nextUnanalysedXiangqiBroadcastBoard({
          ...query,
          preferTourSlugs: [fullBoard.tourSlug],
        })
      )?.id,
      fullBoard.id,
    );

    await saveGameAnalysis(`broadcast:${fullBoard.id}`, 'engine@1', 12, [
      { ply: 0, cp: 20, mate: null, best: null },
      { ply: 2, cp: -310, mate: null, best: null },
    ]);
    assert.equal(await nextUnanalysedXiangqiBroadcastBoard(query), null);
    assert.deepEqual(
      await listXiangqiBroadcastFinalEvals({
        boardIds: [fullBoard.id],
        engineId: 'engine@1',
        depth: 12,
      }),
      new Map([[fullBoard.id, { cp: -310, mate: null }]]),
    );

    // A late upload extends the record: the evals no longer describe it.
    const extended = await applyXiangqiBroadcastBoardUpdate({
      ...partial,
      moves: fullBoard.moves.slice(0, 4),
    });
    assert.equal(extended.ok ? extended.status : extended.kind, 'extended');
    assert.equal(await getGameAnalysis(`broadcast:${fullBoard.id}`, 'engine@1', 12), null);
    assert.equal((await nextUnanalysedXiangqiBroadcastBoard(query))?.id, fullBoard.id);
  });

  test('an end date only ever moves later, in the column and the payload together', async () => {
    const pack = await fixturePack();
    await importXiangqiBroadcastPack({ tour: pack.tour, rounds: pack.rounds, boards: [] });

    // The fixture ends 2025-09-27; dpxq extending a league to its next stage.
    assert.equal(
      await extendXiangqiBroadcastTourEndsAt('2025-wxc-sample', '2025-11-30T23:59:59+08:00'),
      true,
    );
    const moved = await getXiangqiBroadcastTour('2025-wxc-sample');
    assert.equal(moved?.endsAt, '2025-11-30T23:59:59+08:00');
    const [listed] = await listXiangqiBroadcastTourSourcesOn(getPool());
    assert.equal(listed?.endsAt, '2025-11-30T15:59:59.000Z');

    // Earlier is refused, so a row dpxq shortened by mistake cannot cut polling.
    assert.equal(
      await extendXiangqiBroadcastTourEndsAt('2025-wxc-sample', '2025-10-01T23:59:59+08:00'),
      false,
    );
    assert.equal(
      (await getXiangqiBroadcastTour('2025-wxc-sample'))?.endsAt,
      '2025-11-30T23:59:59+08:00',
    );
  });

  test('a sibling seed inserts its complete auto schedule once without changing an existing tour', async () => {
    const tour: XiangqiBroadcastTour = {
      schema: 'mistboard.xiangqi.broadcast.v1',
      slug: '2026-world-xiangqi-open-women',
      name: '2026年第五届世界象棋公开赛 女子团体',
      location: 'Singapore',
      sourceUrl: 'mistboard-discover://dpxq-tour?tour=12820&tourSlug=2026-world-xiangqi-open-women',
      startsAt: '2026-11-10T00:00:00+08:00',
      endsAt: '2026-11-15T23:59:59+08:00',
    };
    const seed = {
      tour,
      parentSlug: '2026-world-xiangqi-open',
      tourId: '12820',
      pollMode: 'auto' as const,
      pollIntervalMs: 45_000,
    };
    const inserted = await Promise.all([
      seedXiangqiBroadcastSiblingTourOn(getPool(), seed),
      seedXiangqiBroadcastSiblingTourOn(getPool(), seed),
    ]);
    assert.equal(inserted.filter(Boolean).length, 1);
    const stored = await getXiangqiBroadcastTour(tour.slug);
    assert.equal(stored?.pollMode, 'auto');
    assert.equal(stored?.pollIntervalMs, 45_000);
    assert.equal(stored?.location, tour.location);
    assert.equal(stored?.startsAt, tour.startsAt);
    assert.equal(stored?.endsAt, tour.endsAt);
    assert.equal(stored?.nameEn, translateXiangqiEventName(tour.name));
    const listed = (await listXiangqiBroadcastTourSourcesOn(getPool())).find(
      (item) => item.slug === tour.slug,
    );
    assert.equal(listed?.location, tour.location);
    assert.equal(listed?.pollIntervalMs, 45_000);

    await setXiangqiBroadcastTourSchedule(tour.slug, { pollMode: 'off', pollIntervalMs: 60_000 });
    assert.equal(await seedXiangqiBroadcastSiblingTourOn(getPool(), seed), false);
    assert.equal((await getXiangqiBroadcastTour(tour.slug))?.pollMode, 'off');
    assert.equal((await getXiangqiBroadcastTour(tour.slug))?.pollIntervalMs, 60_000);
  });

  test('nested manifests are rejected as malformed manifest entries', async () => {
    const nested = {
      schema: 'mistboard.xiangqi.broadcast.manifest.v1',
      sources: [{ url: 'https://fixture.invalid/inner.json' }],
    };
    const result = await pollXiangqiBroadcastSourceOnce({
      sourceUrl: 'https://fixture.invalid/manifest.json',
      sourcePolicy: FIXTURE_SOURCE_POLICY,
      fetchImpl: multiSourceFetch({
        'https://fixture.invalid/manifest.json': nested,
        'https://fixture.invalid/inner.json': nested,
      }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.ok ? '' : result.kind, 'source_malformed');
    const logs = await listXiangqiBroadcastSyncLogs({});
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.kind, 'source_malformed');
  });
});
