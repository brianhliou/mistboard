import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  replayXiangqiBroadcastBoard,
  type XiangqiBroadcastBoard,
  type XiangqiBroadcastRound,
  type XiangqiBroadcastTour,
} from '@mistboard/game';
import {
  broadcastDiscoveryFixture,
  seedBroadcastDiscoveryFixture,
} from '../broadcast-discovery-test-support.js';
import type { StoredXiangqiBroadcastBoard, XiangqiBroadcastIndexBoard } from '../persistence.js';
import { getPool } from '../persistence-db.js';
import { definePersistenceTests } from '../persistence-test-support.js';
import { importXiangqiBroadcastPack } from '../persistence-xiangqi-broadcasts.js';
import { staleWhileRevalidate } from '../stale-while-revalidate.js';
import { broadcastLiveEvaluator } from '../xiangqi-broadcast-live-eval.js';
import {
  BOARD_EXPORT_LIMIT,
  manualXiangqiBroadcastPollForApi,
  manualXiangqiBroadcastSourceImportForApi,
  ROUND_API_LIMIT,
  resetBoardExportLimiterForTests,
  resetRoundApiLimiterForTests,
  tryHandle,
  type XiangqiBroadcastApiPersistence,
  xiangqiBroadcastBoardExportForApi,
  xiangqiBroadcastBoardForApi,
  xiangqiBroadcastBoardStreamForApi,
  xiangqiBroadcastHomeIndex,
  xiangqiBroadcastIndexForApi,
  xiangqiBroadcastOpsIndexForApi,
  xiangqiBroadcastRoundForApi,
  xiangqiBroadcastRoundStreamForApi,
  xiangqiBroadcastScheduleUpdateForApi,
  xiangqiBroadcastTourForApi,
} from './xiangqi-broadcasts.js';

const FIXTURE_DIR = new URL(
  '../../../../packages/game/fixtures/xiangqi-broadcast/2025-wxc-sample/',
  import.meta.url,
);

function readJson<T>(relative: string): T {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relative, FIXTURE_DIR)), 'utf-8')) as T;
}

const tour = readJson<XiangqiBroadcastTour>('tour.json');
const rounds = readJson<XiangqiBroadcastRound[]>('rounds.json');
const board = readJson<XiangqiBroadcastBoard[]>('boards.json')[0]!;
const replay = replayXiangqiBroadcastBoard(board);
assert.equal(replay.ok, true);
if (!replay.ok) throw new Error('fixture replay failed');

const storedBoard: StoredXiangqiBroadcastBoard = {
  ...board,
  plyCount: replay.plies,
  finalStatus: replay.finalStatus,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const storedTour = {
  listed: true,
  ...tour,
  pollMode: 'auto' as const,
  pollEnabled: false,
  pollIntervalMs: 30_000,
  createdAt: new Date(0),
  updatedAt: new Date(1_000),
};

type IndexBatchReads = Pick<
  XiangqiBroadcastApiPersistence,
  | 'listXiangqiBroadcastTourVersions'
  | 'listXiangqiBroadcastRoundsForTours'
  | 'listXiangqiBroadcastIndexBoards'
  | 'listXiangqiBroadcastBoardMoves'
  | 'listLatestXiangqiBroadcastSyncLogs'
>;

/** The index's batch reads answered from a fake's per-tour and per-round
 *  reads, so a test that overrides `listXiangqiBroadcastBoards` (say) moves
 *  the index too. */
function indexBatchReadsFrom(
  fake: Omit<XiangqiBroadcastApiPersistence, keyof IndexBatchReads>,
): IndexBatchReads {
  const allBoards = async () => {
    const tours = await fake.listXiangqiBroadcastTours({ includeUnlisted: true });
    const rounds = (
      await Promise.all(tours.map((tour) => fake.listXiangqiBroadcastRounds(tour.slug)))
    ).flat();
    return (
      await Promise.all(rounds.map((round) => fake.listXiangqiBroadcastBoards(round.id)))
    ).flat();
  };
  return {
    listXiangqiBroadcastTourVersions: async () => new Map(),
    listXiangqiBroadcastRoundsForTours: async (slugs) =>
      new Map(
        await Promise.all(
          slugs.map(async (slug) => [slug, await fake.listXiangqiBroadcastRounds(slug)] as const),
        ),
      ),
    listXiangqiBroadcastIndexBoards: async (slugs) => {
      const byRound = new Map<string, XiangqiBroadcastIndexBoard[]>();
      for (const slug of slugs) {
        for (const round of await fake.listXiangqiBroadcastRounds(slug)) {
          const boards = await fake.listXiangqiBroadcastBoards(round.id);
          byRound.set(
            round.id,
            boards.map((stored) => ({ ...stored, playedAt: stored.details?.playedAt ?? null })),
          );
        }
      }
      return byRound;
    },
    listXiangqiBroadcastBoardMoves: async (ids) => {
      const wanted = new Set(ids);
      return new Map(
        (await allBoards())
          .filter((stored) => wanted.has(stored.id))
          .map((stored) => [stored.id, stored.moves] as const),
      );
    },
    listLatestXiangqiBroadcastSyncLogs: async (slugs) => {
      const latest = new Map<
        string,
        { severity: 'info' | 'warning' | 'error'; kind: string; createdAt: Date }
      >();
      for (const slug of slugs) {
        const log = (await fake.listXiangqiBroadcastSyncLogs({ tourSlug: slug }))[0];
        if (log)
          latest.set(slug, { severity: log.severity, kind: log.kind, createdAt: log.createdAt });
      }
      return latest;
    },
  };
}

function deps(
  overrides: Partial<XiangqiBroadcastApiPersistence> = {},
): XiangqiBroadcastApiPersistence {
  const fake = perItemDeps(overrides);
  return { ...indexBatchReadsFrom(fake), ...fake };
}

function perItemDeps(
  overrides: Partial<XiangqiBroadcastApiPersistence>,
): Omit<XiangqiBroadcastApiPersistence, keyof IndexBatchReads> & Partial<IndexBatchReads> {
  return {
    listXiangqiBroadcastTours: async () => [storedTour],
    getXiangqiBroadcastTour: async (slug) => (slug === tour.slug ? storedTour : null),
    listXiangqiBroadcastRounds: async (tourSlug) =>
      tourSlug === tour.slug
        ? rounds.map((round) => ({ ...round, createdAt: new Date(0), updatedAt: new Date(2_000) }))
        : [],
    listXiangqiBroadcastBoards: async (roundId) => (roundId === board.roundId ? [storedBoard] : []),
    getXiangqiBroadcastBoard: async (boardId) => (boardId === board.id ? storedBoard : null),
    listXiangqiBroadcastSyncLogs: async (input) =>
      input.tourSlug === tour.slug
        ? [
            {
              id: 1,
              tourSlug: tour.slug,
              roundId: null,
              boardId: null,
              sourceBoardId: null,
              severity: 'info',
              kind: 'poll_ok',
              message: 'source snapshot imported',
              payload: {},
              createdAt: new Date(3_000),
            },
          ]
        : [],
    recordXiangqiBroadcastSyncLog: async () => {},
    setXiangqiBroadcastTourSchedule: async (slug, schedule) =>
      slug === tour.slug
        ? {
            slug,
            sourceUrl: tour.sourceUrl ?? null,
            pollMode: schedule.pollMode,
            pollIntervalMs: schedule.pollIntervalMs,
            startsAt: tour.startsAt ?? null,
            endsAt: tour.endsAt ?? null,
          }
        : null,
    ...overrides,
  };
}

test('the tour API serves the device credit only when the event has one', async () => {
  const deviceCredit = { name: 'Recording Clock', url: 'https://device.example' };
  const persistence = deps({
    getXiangqiBroadcastTour: async () => ({ ...storedTour, deviceCredit }),
  });
  const served = await xiangqiBroadcastTourForApi(tour.slug, persistence);
  assert.deepEqual(served?.tour.deviceCredit, deviceCredit);
  // The event page's "Game records" line names the device (#1107).
  assert.deepEqual(served?.recordsSource, {
    host: 'device.example',
    href: 'https://device.example',
    name: 'Recording Clock',
  });
  const plain = await xiangqiBroadcastTourForApi(tour.slug, deps());
  assert.equal(Object.hasOwn(plain!.tour, 'deviceCredit'), false);
  assert.notEqual(plain?.recordsSource?.name, 'Recording Clock');
});

test('homepage/feed and live-card discovery omit every field of an unlisted event; ops retains it', async () => {
  const { tours, sources } = broadcastDiscoveryFixture();
  const persistence = deps({
    listXiangqiBroadcastTours: async () => tours,
    getXiangqiBroadcastTour: sources.getTour,
    listXiangqiBroadcastRounds: sources.listRounds,
    listXiangqiBroadcastBoards: sources.listBoards,
    getXiangqiBroadcastBoard: sources.getBoard,
    listXiangqiBroadcastSyncLogs: async () => [],
  });
  const index = await xiangqiBroadcastIndexForApi(persistence);
  assert.deepEqual(
    index.tours.map((entry) => entry.tour.slug),
    [tours[0]!.slug],
  );
  assert.equal(index.tours[0]?.liveBoardCount, 1);
  assert.ok(!JSON.stringify(index).includes(tours[1]!.slug));
  assert.ok(!JSON.stringify(index).includes('Unlisted opponent'));
  const ops = await xiangqiBroadcastOpsIndexForApi(persistence);
  assert.equal(ops.tours.length, 2);

  assert.ok(await xiangqiBroadcastTourForApi(tours[1]!.slug, persistence));
  const hiddenRound = (await sources.listRounds(tours[1]!.slug))[0]!;
  assert.ok(await xiangqiBroadcastRoundForApi(tours[1]!.slug, hiddenRound.id, persistence));
  assert.ok(await xiangqiBroadcastRoundStreamForApi(tours[1]!.slug, hiddenRound.id, persistence));
  for (const board of await sources.listBoards(hiddenRound.id)) {
    assert.ok(await xiangqiBroadcastBoardForApi(board.id, persistence));
    assert.ok(await xiangqiBroadcastBoardStreamForApi(board.id, persistence));
    assert.deepEqual(
      (await xiangqiBroadcastBoardExportForApi(board.id, persistence))?.moves,
      board.moves,
    );
  }
});

definePersistenceTests('broadcast direct API discovery', () => {
  test('unlisted tour, round, board, export and SSE reads still work by direct link', async (t) => {
    t.mock.method(broadcastLiveEvaluator, 'cached', () => ({
      ply: 1,
      nodes: 1,
      depth: 1,
      cp: 0,
      mate: null,
      lines: [],
    }));
    const { tours, rounds, boards } = await seedBroadcastDiscoveryFixture();
    const hidden = tours[1]!;
    const hiddenBoards = boards.filter((board) => board.tourSlug === hidden.slug);
    const paths = [
      `/api/xiangqi/broadcasts/${hidden.slug}`,
      `/api/xiangqi/broadcasts/${hidden.slug}/rounds/${rounds[1]!.id}`,
      `/api/xiangqi/broadcasts/${hidden.slug}/rounds/${rounds[1]!.id}/events`,
      ...hiddenBoards.flatMap((board) => [
        `/api/xiangqi/broadcasts/boards/${board.id}`,
        `/api/xiangqi/broadcasts/boards/${board.id}/export`,
        `/api/xiangqi/broadcasts/boards/${board.id}/events`,
      ]),
    ];
    for (const path of paths) {
      const response = captureResponse();
      const emitter = new EventEmitter();
      const request = Object.assign(emitter, { method: 'GET', headers: {}, socket: {} });
      assert.equal(
        await tryHandle(
          emptyCtx(),
          request as IncomingMessage,
          response,
          path,
          new URL(path, 'http://test.local'),
        ),
        true,
      );
      emitter.emit('close');
      assert.equal(response.statusCode, 200, path);
      assert.ok(response.body.includes(hidden.slug), path);
    }
  });

  test('a settled round and its finished games answer 204; anything live still streams (#1479)', async (t) => {
    t.mock.method(broadcastLiveEvaluator, 'cached', () => null);
    const fixture = broadcastDiscoveryFixture();
    const slug = '2020-settled-fixture-cup';
    const settledTour = {
      ...fixture.tours[0]!,
      slug,
      startsAt: '2020-01-01T00:00:00Z',
      endsAt: '2020-01-05T00:00:00Z',
    };
    // Round 1 still has a live board (a record the source never closed); round
    // 2 is all complete.
    const settledRounds = [1, 2].map((n) => ({
      ...fixture.rounds[0]!,
      id: `${slug}-r0${n}`,
      tourSlug: slug,
    }));
    const template = fixture.boards.filter((entry) => entry.roundId === fixture.rounds[0]!.id);
    const settledBoards = [
      ...template.map((entry) => ({
        ...entry,
        id: `${slug}-r01-${entry.sourceBoardId}`,
        tourSlug: slug,
        roundId: settledRounds[0]!.id,
      })),
      {
        ...template.find((entry) => entry.status === 'complete')!,
        id: `${slug}-r02-complete`,
        sourceBoardId: 'r02-complete',
        tourSlug: slug,
        roundId: settledRounds[1]!.id,
      },
    ];
    await importXiangqiBroadcastPack({
      tour: settledTour,
      rounds: settledRounds,
      boards: settledBoards,
    });
    await getPool().query(
      `UPDATE xiangqi_broadcast_tours SET created_at = '2020-01-01T00:00:00Z' WHERE slug = $1`,
      [slug],
    );
    const expected: [string, number][] = [
      [`/api/xiangqi/broadcasts/${slug}/rounds/${slug}-r02/events`, 204],
      [`/api/xiangqi/broadcasts/boards/${slug}-r02-complete/events`, 204],
      [`/api/xiangqi/broadcasts/boards/${slug}-r01-complete/events`, 204],
      [`/api/xiangqi/broadcasts/${slug}/rounds/${slug}-r01/events`, 200],
      [`/api/xiangqi/broadcasts/boards/${slug}-r01-live/events`, 200],
    ];
    for (const [path, status] of expected) {
      const response = captureResponse();
      const emitter = new EventEmitter();
      const request = Object.assign(emitter, { method: 'GET', headers: {}, socket: {} });
      assert.equal(
        await tryHandle(
          emptyCtx(),
          request as IncomingMessage,
          response,
          path,
          new URL(path, 'http://test.local'),
        ),
        true,
      );
      emitter.emit('close');
      assert.equal(response.statusCode, status, path);
      if (status === 204) assert.equal(response.body, '', path);
      else assert.match(response.headers['content-type'] as string, /text\/event-stream/, path);
    }
  });
});

test('a settled event says its finished round and game are final; live or forced-on ones are not (#1479)', async () => {
  // The fixture event ended 2025-09-27 and was seeded at the epoch: its late
  // tail's sixty-day cap is long past, and its one board is complete.
  assert.equal((await xiangqiBroadcastRoundForApi(tour.slug, board.roundId, deps()))?.final, true);
  assert.equal((await xiangqiBroadcastBoardForApi(board.id, deps()))?.final, true);

  const liveBoard: StoredXiangqiBroadcastBoard = { ...storedBoard, status: 'live', result: '*' };
  let tourReads = 0;
  const live = deps({
    listXiangqiBroadcastBoards: async (roundId) => (roundId === board.roundId ? [liveBoard] : []),
    getXiangqiBroadcastBoard: async (boardId) => (boardId === board.id ? liveBoard : null),
    getXiangqiBroadcastTour: async (slug) => {
      tourReads += 1;
      return slug === tour.slug ? storedTour : null;
    },
  });
  assert.equal((await xiangqiBroadcastRoundForApi(tour.slug, board.roundId, live))?.final, false);
  tourReads = 0;
  assert.equal((await xiangqiBroadcastBoardForApi(board.id, live))?.final, false);
  assert.equal(tourReads, 0, 'a live game reads what it did before');

  const recentEnd = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  for (const [label, override] of [
    ['an operator forced polling on', { pollMode: 'on' as const }],
    ['the event ended yesterday', { endsAt: recentEnd }],
    ['the event is undated', { startsAt: undefined, endsAt: undefined }],
  ] as const) {
    const persistence = deps({
      getXiangqiBroadcastTour: async () => ({ ...storedTour, ...override }),
    });
    assert.equal(
      (await xiangqiBroadcastRoundForApi(tour.slug, board.roundId, persistence))?.final,
      false,
      label,
    );
    assert.equal((await xiangqiBroadcastBoardForApi(board.id, persistence))?.final, false, label);
  }
});

test('broadcast index API summarizes tournaments and sync status', async () => {
  const payload = await xiangqiBroadcastIndexForApi(deps());

  assert.equal(payload.tours.length, 1);
  const entry = payload.tours[0]!;
  assert.equal(entry.tour.slug, tour.slug);
  assert.equal(entry.roundCount, 1);
  assert.equal(entry.boardCount, 1);
  assert.equal(entry.liveBoardCount, 0);
  assert.equal(entry.completeBoardCount, 1);
  assert.equal(entry.recordedBoardCount, 1);
  assert.equal(entry.scheduledBoardCount, 0);
  assert.equal(entry.totalPlies, board.moves.length);
  assert.deepEqual(entry.updatedAt, new Date(2_000));
  assert.equal(entry.lastSyncLog?.kind, 'poll_ok');
  assert.equal(Object.hasOwn(entry.lastSyncLog ?? {}, 'payload'), false);
  assert.equal(Object.hasOwn(entry.lastSyncLog ?? {}, 'message'), false);
});

// #1477: each tour's featured game is replayed to its final position. Done for
// every tour in one go, that held the event loop for half a second.
test('the broadcast index gives the event loop back between tours', async () => {
  const count = 20;
  const slugs = Array.from({ length: count }, (_, i) => `${tour.slug}-${i}`);
  const roundId = (slug: string) => `${slug}-round`;
  const stamps = { createdAt: new Date(0), updatedAt: new Date(2_000) };
  const fake = deps({
    listXiangqiBroadcastTours: async () => slugs.map((slug) => ({ ...storedTour, slug })),
    listXiangqiBroadcastRounds: async (slug) => [
      { ...rounds[0]!, ...stamps, id: roundId(slug), tourSlug: slug },
    ],
    listXiangqiBroadcastBoards: async (id) => [{ ...storedBoard, id: `${id}-b1`, roundId: id }],
  });
  // The fakes do no I/O, so every turn counted here is one the index gave up.
  let turns = 0;
  let running = true;
  const tick = () => {
    turns += 1;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  const payload = await xiangqiBroadcastIndexForApi(fake);
  running = false;
  assert.equal(payload.tours.filter((entry) => entry.featuredBoard).length, count);
  assert.ok(turns >= count - 1, `${turns} turns for ${count} tours`);
});

test('the homepage view of the broadcast index keeps only what its cards read', async () => {
  const full = await xiangqiBroadcastIndexForApi(deps());
  const home = xiangqiBroadcastHomeIndex(full);
  assert.deepEqual(home, {
    tours: [
      {
        tour: {
          slug: tour.slug,
          name: tour.name,
          nameEn: tour.nameEn,
          startsAt: tour.startsAt,
          endsAt: tour.endsAt,
        },
        boardCount: 1,
        liveBoardCount: 0,
        recordedBoardCount: 1,
      },
    ],
  });
  // The heavy fields the ops page and /broadcast read stay out.
  const serialized = JSON.stringify(home);
  for (const field of ['featuredBoard', 'players', 'lastSyncLog', 'rounds']) {
    assert.equal(serialized.includes(`"${field}"`), false, field);
  }
  assert.ok(JSON.stringify(full).includes('"featuredBoard"'));
});

test('broadcast index does not count a result without moves as a recorded game', async () => {
  // dpxq's 2026 women's league published six results and no moves; the
  // homepage spotlit it as "6 games" and opened on empty boards.
  const payload = await xiangqiBroadcastIndexForApi(
    deps({
      listXiangqiBroadcastBoards: async (roundId) =>
        roundId === board.roundId ? [{ ...storedBoard, plyCount: 0 }] : [],
    }),
  );
  const entry = payload.tours[0]!;
  assert.equal(entry.completeBoardCount, 1);
  assert.equal(entry.recordedBoardCount, 0);
});

test('broadcast ops API exposes source and operator sync log detail', async () => {
  const payload = await xiangqiBroadcastOpsIndexForApi(deps());

  assert.equal(payload.tours.length, 1);
  const entry = payload.tours[0]!;
  assert.equal(entry.tour.slug, tour.slug);
  assert.equal(entry.sourceUrl, tour.sourceUrl ?? null);
  assert.equal(entry.boardCount, 1);
  assert.equal(entry.sourceHealth.state, 'ok');
  assert.equal(entry.sourceHealth.lastKind, 'poll_ok');
  assert.equal(entry.sourceHealth.buckets.successfulPolls, 1);
  assert.equal(entry.syncLogs.length, 1);
  assert.equal(entry.syncLogs[0]?.kind, 'poll_ok');
  assert.equal(entry.syncLogs[0]?.message, 'source snapshot imported');
  assert.equal(Object.hasOwn(entry.syncLogs[0] ?? {}, 'payload'), false);
});

test('broadcast ops API derives source health buckets from sync logs', async () => {
  const payload = await xiangqiBroadcastOpsIndexForApi(
    deps({
      listXiangqiBroadcastSyncLogs: async () => [
        {
          id: 7,
          tourSlug: tour.slug,
          roundId: null,
          boardId: null,
          sourceBoardId: null,
          severity: 'error',
          kind: 'source_timeout',
          message: 'source timed out after 1000ms',
          payload: { sourceUrl: tour.sourceUrl },
          createdAt: new Date(7_000),
        },
        {
          id: 6,
          tourSlug: tour.slug,
          roundId: null,
          boardId: null,
          sourceBoardId: null,
          severity: 'error',
          kind: 'source_malformed',
          message: 'source.boards must be an array',
          payload: {},
          createdAt: new Date(6_000),
        },
        {
          id: 5,
          tourSlug: tour.slug,
          roundId: null,
          boardId: board.id,
          sourceBoardId: board.sourceBoardId ?? null,
          severity: 'error',
          kind: 'illegal_move',
          message: 'illegal move in source board',
          payload: {},
          createdAt: new Date(5_000),
        },
        {
          id: 4,
          tourSlug: tour.slug,
          roundId: null,
          boardId: null,
          sourceBoardId: null,
          severity: 'error',
          kind: 'source_disallowed',
          message: 'source URL host is not allowed',
          payload: {},
          createdAt: new Date(4_000),
        },
        {
          id: 3,
          tourSlug: tour.slug,
          roundId: null,
          boardId: null,
          sourceBoardId: null,
          severity: 'error',
          kind: 'manual_poll_failed',
          message: 'source answered HTTP 500',
          payload: {},
          createdAt: new Date(3_000),
        },
        {
          id: 2,
          tourSlug: tour.slug,
          roundId: null,
          boardId: board.id,
          sourceBoardId: board.sourceBoardId ?? null,
          severity: 'info',
          kind: 'corrected',
          message: 'source correction applied',
          payload: {},
          createdAt: new Date(2_000),
        },
        {
          id: 1,
          tourSlug: tour.slug,
          roundId: null,
          boardId: null,
          sourceBoardId: null,
          severity: 'info',
          kind: 'manual_poll_ok',
          message: 'manual source poll completed',
          payload: {},
          createdAt: new Date(1_000),
        },
      ],
    }),
  );

  const health = payload.tours[0]?.sourceHealth;
  assert.equal(health?.state, 'error');
  assert.equal(health?.label, 'Source needs attention');
  assert.equal(health?.lastKind, 'source_timeout');
  assert.equal(health?.lastMessage, 'source timed out after 1000ms');
  assert.deepEqual(health?.checkedAt, new Date(7_000));
  assert.deepEqual(health?.buckets, {
    successfulPolls: 1,
    fetchFailures: 1,
    parseFailures: 1,
    dataFailures: 1,
    configFailures: 1,
    operatorFailures: 1,
    corrections: 1,
  });
  assert.equal(Object.hasOwn(payload.tours[0]?.syncLogs[0] ?? {}, 'payload'), false);
});

test('manual broadcast poll uses configured tour source and records operator result', async () => {
  const recorded: unknown[] = [];
  const result = await manualXiangqiBroadcastPollForApi(
    tour.slug,
    { allowCorrection: true, dryRun: false, timeoutMs: 750 },
    deps({
      recordXiangqiBroadcastSyncLog: async (input) => {
        recorded.push(input);
      },
    }),
    async (input) => ({
      ok: true,
      sourceUrl: input.sourceUrl,
      dryRun: false,
      tourSlug: tour.slug,
      roundsImported: 1,
      boardsSeen: 3,
      boardsFailed: 1,
      sourcesSeen: 1,
      sourcesFailed: 0,
      updates: [],
      sources: [],
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.result.sourceUrl : '', tour.sourceUrl);
  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0], {
    tourSlug: tour.slug,
    severity: 'warning',
    kind: 'manual_poll_ok',
    message: 'manual source poll completed',
    payload: {
      sourceUrl: tour.sourceUrl,
      roundsImported: 1,
      boardsSeen: 3,
      boardsFailed: 1,
      sourcesSeen: 1,
      sourcesFailed: 0,
      allowCorrection: true,
    },
  });
});

test('manual broadcast poll dry run previews without recording sync logs', async () => {
  const recorded: unknown[] = [];
  const pollInputs: Array<{ dryRun?: boolean }> = [];
  const result = await manualXiangqiBroadcastPollForApi(
    tour.slug,
    { allowCorrection: false, dryRun: true, timeoutMs: 750 },
    deps({
      recordXiangqiBroadcastSyncLog: async (input) => {
        recorded.push(input);
      },
    }),
    async (input) => {
      pollInputs.push({ dryRun: input.dryRun });
      return {
        ok: true,
        sourceUrl: input.sourceUrl,
        dryRun: true,
        tourSlug: tour.slug,
        roundsImported: 1,
        boardsSeen: 3,
        boardsFailed: 0,
        sourcesSeen: 1,
        sourcesFailed: 0,
        updates: [],
        sources: [],
      };
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.result.dryRun : false, true);
  assert.deepEqual(pollInputs, [{ dryRun: true }]);
  assert.deepEqual(recorded, []);
});

test('manual broadcast poll dry run failure skips the operator failure log', async () => {
  const recorded: unknown[] = [];
  const result = await manualXiangqiBroadcastPollForApi(
    tour.slug,
    { allowCorrection: false, dryRun: true, timeoutMs: 750 },
    deps({
      recordXiangqiBroadcastSyncLog: async (input) => {
        recorded.push(input);
      },
    }),
    async (input) => ({
      ok: false,
      sourceUrl: input.sourceUrl,
      dryRun: true,
      kind: 'source_http_error',
      message: 'source answered HTTP 500',
    }),
  );

  assert.equal(result.ok, false);
  assert.equal(result.ok ? 0 : result.status, 502);
  assert.deepEqual(recorded, []);
});

test('manual broadcast poll reports missing source before polling', async () => {
  const result = await manualXiangqiBroadcastPollForApi(
    tour.slug,
    { allowCorrection: false, dryRun: false, timeoutMs: 5_000 },
    deps({
      getXiangqiBroadcastTour: async (slug) =>
        slug === tour.slug ? { ...storedTour, sourceUrl: undefined } : null,
    }),
    async () => {
      throw new Error('poller should not run');
    },
  );

  assert.deepEqual(result, { ok: false, status: 400, error: 'missing_source_url' });
});

test('manual broadcast poll records tour-scoped source failures', async () => {
  const recorded: unknown[] = [];
  const result = await manualXiangqiBroadcastPollForApi(
    tour.slug,
    { allowCorrection: false, dryRun: false, timeoutMs: 1_000 },
    deps({
      recordXiangqiBroadcastSyncLog: async (input) => {
        recorded.push(input);
      },
    }),
    async (input) => ({
      ok: false,
      sourceUrl: input.sourceUrl,
      dryRun: false,
      kind: 'source_http_error',
      message: 'source answered HTTP 500',
    }),
  );

  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.status, 502);
  assert.deepEqual(recorded, [
    {
      tourSlug: tour.slug,
      severity: 'error',
      kind: 'manual_poll_failed',
      message: 'source answered HTTP 500',
      payload: {
        sourceUrl: tour.sourceUrl,
        errorKind: 'source_http_error',
        allowCorrection: false,
      },
    },
  ]);
});

test('manual broadcast poll reports disallowed source as a configuration error', async () => {
  const recorded: unknown[] = [];
  const result = await manualXiangqiBroadcastPollForApi(
    tour.slug,
    { allowCorrection: false, dryRun: false, timeoutMs: 1_000 },
    deps({
      recordXiangqiBroadcastSyncLog: async (input) => {
        recorded.push(input);
      },
    }),
    async (input) => ({
      ok: false,
      sourceUrl: input.sourceUrl,
      dryRun: false,
      kind: 'source_disallowed',
      message: 'source URL host is not allowed',
    }),
  );

  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.status, 400);
  assert.equal(result.ok ? '' : result.error, 'source_disallowed');
  assert.deepEqual(recorded, [
    {
      tourSlug: tour.slug,
      severity: 'error',
      kind: 'manual_poll_failed',
      message: 'source URL host is not allowed',
      payload: {
        sourceUrl: tour.sourceUrl,
        errorKind: 'source_disallowed',
        allowCorrection: false,
      },
    },
  ]);
});

test('manual source import polls an arbitrary URL and records the result', async () => {
  const recorded: unknown[] = [];
  const result = await manualXiangqiBroadcastSourceImportForApi(
    'https://fixture.invalid/new-event.html',
    { allowCorrection: false, dryRun: false, timeoutMs: 5_000 },
    deps({
      recordXiangqiBroadcastSyncLog: async (input) => {
        recorded.push(input);
      },
    }),
    async (input) => ({
      ok: true,
      sourceUrl: input.sourceUrl,
      dryRun: false,
      tourSlug: 'new-event',
      roundsImported: 2,
      boardsSeen: 4,
      boardsFailed: 0,
      sourcesSeen: 2,
      sourcesFailed: 0,
      updates: [],
      sources: [],
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.result.tourSlug : '', 'new-event');
  assert.equal(recorded.length, 1);
  assert.equal((recorded[0] as { kind: string }).kind, 'manual_poll_ok');
  assert.equal((recorded[0] as { tourSlug: string }).tourSlug, 'new-event');
});

test('manual source import dry run records nothing and rejects bad URLs', async () => {
  const recorded: unknown[] = [];
  const dry = await manualXiangqiBroadcastSourceImportForApi(
    'https://fixture.invalid/new-event.html',
    { allowCorrection: false, dryRun: true, timeoutMs: 5_000 },
    deps({
      recordXiangqiBroadcastSyncLog: async (input) => {
        recorded.push(input);
      },
    }),
    async (input) => ({
      ok: true,
      sourceUrl: input.sourceUrl,
      dryRun: true,
      tourSlug: 'new-event',
      roundsImported: 1,
      boardsSeen: 2,
      boardsFailed: 0,
      sourcesSeen: 1,
      sourcesFailed: 0,
      updates: [],
      sources: [],
    }),
  );
  assert.equal(dry.ok, true);
  assert.deepEqual(recorded, []);

  const missing = await manualXiangqiBroadcastSourceImportForApi(
    undefined,
    { allowCorrection: false, dryRun: false, timeoutMs: 5_000 },
    deps(),
    async () => {
      throw new Error('poller should not run');
    },
  );
  assert.deepEqual(missing, { ok: false, status: 400, error: 'invalid_source_url' });

  const oversized = await manualXiangqiBroadcastSourceImportForApi(
    `https://fixture.invalid/${'x'.repeat(2048)}`,
    { allowCorrection: false, dryRun: false, timeoutMs: 5_000 },
    deps(),
    async () => {
      throw new Error('poller should not run');
    },
  );
  assert.deepEqual(oversized, { ok: false, status: 400, error: 'invalid_source_url' });
});

test('schedule update validates input and persists the clamped schedule', async () => {
  const saved: unknown[] = [];
  const saving = deps({
    setXiangqiBroadcastTourSchedule: async (slug, schedule) => {
      saved.push({ slug, ...schedule });
      return {
        slug,
        sourceUrl: tour.sourceUrl ?? null,
        pollMode: schedule.pollMode,
        pollIntervalMs: schedule.pollIntervalMs,
        startsAt: tour.startsAt ?? null,
        endsAt: tour.endsAt ?? null,
      };
    },
  });
  // The fixture event ran 2025-09-21..27; the day after it ended sits inside
  // the auto window, a month later outside it.
  const dayAfter = Date.parse('2025-09-28T00:00:00Z');
  const monthAfter = Date.parse('2025-10-28T00:00:00Z');

  const result = await xiangqiBroadcastScheduleUpdateForApi(
    tour.slug,
    { mode: 'on', intervalMs: 1_000 },
    saving,
    monthAfter,
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.schedule.pollMode, 'on');
  assert.equal(result.schedule.pollEnabled, true);
  assert.equal(result.schedule.pollIntervalMs, 5_000);
  assert.equal(result.schedule.pollState.reason, 'on');
  assert.deepEqual(saved, [{ slug: tour.slug, pollMode: 'on', pollIntervalMs: 5_000 }]);

  const autoInside = await xiangqiBroadcastScheduleUpdateForApi(
    tour.slug,
    { mode: 'auto' },
    saving,
    dayAfter,
  );
  assert.equal(autoInside.ok && autoInside.schedule.pollEnabled, true);
  assert.equal(autoInside.ok && autoInside.schedule.pollState.reason, 'auto-open');
  const autoAfter = await xiangqiBroadcastScheduleUpdateForApi(
    tour.slug,
    { mode: 'auto' },
    saving,
    monthAfter,
  );
  assert.equal(autoAfter.ok && autoAfter.schedule.pollEnabled, false);
  assert.equal(autoAfter.ok && autoAfter.schedule.pollState.reason, 'auto-closed');

  // An older console still sends the boolean: true is on, false is off.
  saved.length = 0;
  await xiangqiBroadcastScheduleUpdateForApi(tour.slug, { enabled: false }, saving);
  assert.deepEqual(saved, [{ slug: tour.slug, pollMode: 'off', pollIntervalMs: 30_000 }]);

  const badBody = await xiangqiBroadcastScheduleUpdateForApi(tour.slug, { enabled: 'yes' }, deps());
  assert.deepEqual(badBody, { ok: false, status: 400, error: 'invalid_schedule' });
  const badMode = await xiangqiBroadcastScheduleUpdateForApi(tour.slug, { mode: 'always' }, deps());
  assert.deepEqual(badMode, { ok: false, status: 400, error: 'invalid_schedule' });

  const badInterval = await xiangqiBroadcastScheduleUpdateForApi(
    tour.slug,
    { enabled: true, intervalMs: 'fast' },
    deps(),
  );
  assert.deepEqual(badInterval, { ok: false, status: 400, error: 'invalid_schedule' });

  const unknownTour = await xiangqiBroadcastScheduleUpdateForApi(
    'missing-tour',
    { enabled: false },
    deps(),
  );
  assert.deepEqual(unknownTour, { ok: false, status: 404, error: 'broadcast_not_found' });

  const sourceless = deps({
    getXiangqiBroadcastTour: async (slug) =>
      slug === tour.slug ? { ...storedTour, sourceUrl: undefined } : null,
  });
  const noSource = await xiangqiBroadcastScheduleUpdateForApi(
    tour.slug,
    { mode: 'on' },
    sourceless,
  );
  assert.deepEqual(noSource, { ok: false, status: 400, error: 'missing_source_url' });
  // Auto is the default and needs no source: it just never polls.
  const autoNoSource = await xiangqiBroadcastScheduleUpdateForApi(
    tour.slug,
    { mode: 'auto' },
    sourceless,
  );
  assert.equal(autoNoSource.ok, true);
});

test('ops index reports each tour mode and whether it polls now', async () => {
  const index = await xiangqiBroadcastOpsIndexForApi(deps());
  const schedule = index.tours[0]?.schedule;
  assert.ok(schedule);
  assert.equal(schedule.pollMode, 'auto');
  // The 2025 fixture event is long past, so auto does not poll it.
  assert.equal(schedule.pollEnabled, false);
  assert.equal(schedule.pollState.reason, 'auto-closed');
  assert.equal(schedule.pollState.opensAt, '2025-09-20T12:00:00.000Z');
  assert.equal(schedule.pollState.closesAt, '2025-10-04T00:00:00.000Z');
});

test('broadcast index API features the latest live board, else the latest complete one', async () => {
  // Fixture has a single complete board: it is the featured pick, shipped as a
  // final position with no move list and no legal moves.
  const completeOnly = await xiangqiBroadcastIndexForApi(deps());
  const featured = completeOnly.tours[0]?.featuredBoard;
  assert.ok(featured);
  assert.equal(featured.id, board.id);
  assert.equal(featured.status, 'complete');
  assert.equal(Object.hasOwn(featured, 'moves'), false);
  assert.ok(Object.keys(featured.view.board).length > 0);
  assert.deepEqual(featured.view.legalMoves, []);

  // A live board beats the complete one regardless of update recency ordering
  // among complete boards.
  const liveBoard: StoredXiangqiBroadcastBoard = {
    ...storedBoard,
    id: `${board.id}-live`,
    boardNumber: board.boardNumber + 1,
    status: 'live',
    result: '*',
    moves: storedBoard.moves.slice(0, 4),
    plyCount: 4,
    updatedAt: new Date(5_000),
  };
  const withLive = await xiangqiBroadcastIndexForApi(
    deps({
      listXiangqiBroadcastBoards: async (roundId) =>
        roundId === board.roundId ? [storedBoard, liveBoard] : [],
    }),
  );
  assert.equal(withLive.tours[0]?.featuredBoard?.id, liveBoard.id);
  assert.equal(withLive.tours[0]?.featuredBoard?.status, 'live');
  assert.equal(withLive.tours[0]?.featuredBoard?.plyCount, 4);
});

test('broadcast index API omits the featured board when nothing is live or complete', async () => {
  const scheduledBoard: StoredXiangqiBroadcastBoard = {
    ...storedBoard,
    status: 'scheduled',
    result: '*',
    moves: [],
    plyCount: 0,
  };
  const payload = await xiangqiBroadcastIndexForApi(
    deps({
      listXiangqiBroadcastBoards: async (roundId) =>
        roundId === board.roundId ? [scheduledBoard] : [],
    }),
  );
  assert.equal(payload.tours[0]?.featuredBoard, null);
});

test('broadcast tour API returns tour detail with rounds', async () => {
  const payload = await xiangqiBroadcastTourForApi(tour.slug, deps());

  assert.ok(payload);
  assert.equal(payload.tour.slug, tour.slug);
  assert.equal(payload.rounds.length, 1);
  assert.equal(payload.rounds[0]?.id, 'men-r1');
});

test('broadcast tour API credits the records source, which the payload has no boards for', async () => {
  // The tour payload carries rounds, not boards, so a client cannot derive this
  // for itself. Without it the tour PAGE credited nobody while every round page
  // did -- on a tour whose games all came from one volunteer archive, and on the
  // page an outside link points at.
  const sourced = await xiangqiBroadcastTourForApi(
    tour.slug,
    deps({
      listXiangqiBroadcastBoards: async (roundId) =>
        roundId === board.roundId
          ? [
              {
                ...storedBoard,
                sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_142519.html',
              },
            ]
          : [],
    }),
  );
  assert.ok(sourced);
  assert.deepEqual(sourced.recordsSource, { host: 'dpxq.com', href: 'http://www.dpxq.com' });

  // Boards with no provenance credit nobody, rather than crediting us.
  const unsourced = await xiangqiBroadcastTourForApi(tour.slug, deps());
  assert.equal(unsourced?.recordsSource, null);

  // #541: a tour relayed from a known dpxq tour credits that tour's own page.
  const dpxqTour = await xiangqiBroadcastTourForApi(
    tour.slug,
    deps({
      getXiangqiBroadcastTour: async (slug) =>
        slug === tour.slug
          ? {
              ...storedTour,
              sourceUrl: `mistboard-discover://dpxq-tour?tour=12524&tourSlug=${tour.slug}`,
            }
          : null,
      listXiangqiBroadcastBoards: async (roundId) =>
        roundId === board.roundId
          ? [{ ...storedBoard, sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_142519.html' }]
          : [],
    }),
  );
  assert.deepEqual(dpxqTour?.recordsSource, {
    host: 'dpxq.com',
    href: 'http://www.dpxq.com/hldcg/tour_12524.html',
  });
});

test('broadcast tour API rounds carry board status counts for status icons', async () => {
  const payload = await xiangqiBroadcastTourForApi(tour.slug, deps());

  assert.ok(payload);
  assert.equal(payload.rounds[0]?.boardCount, 1);
  assert.equal(payload.rounds[0]?.completeBoardCount, 1);
  assert.equal(payload.rounds[0]?.liveBoardCount, 0);
  assert.equal(payload.rounds[0]?.scheduledBoardCount, 0);
  assert.equal(payload.rounds[0]?.recordedBoardCount, storedBoard.plyCount > 0 ? 1 : 0);

  // A results-only board (no plies) is a board but not a recorded game, so the
  // tour page does not open on a round of empty boards.
  const resultsOnly = await xiangqiBroadcastTourForApi(
    tour.slug,
    deps({
      listXiangqiBroadcastBoards: async (roundId) =>
        roundId === board.roundId ? [{ ...storedBoard, moves: [], plyCount: 0 }] : [],
    }),
  );
  assert.equal(resultsOnly?.rounds[0]?.boardCount, 1);
  assert.equal(resultsOnly?.rounds[0]?.recordedBoardCount, 0);
});

test('broadcast round API returns only boards under the requested round', async () => {
  const payload = await xiangqiBroadcastRoundForApi(tour.slug, 'men-r1', deps());

  assert.ok(payload);
  assert.equal(payload.round.id, 'men-r1');
  assert.equal(payload.boards.length, 1);
  assert.equal(payload.boards[0]?.id, board.id);
});

test('broadcast round API gives a finished board its stored final eval for the gauge', async () => {
  const asked: string[][] = [];
  const payload = await xiangqiBroadcastRoundForApi(
    tour.slug,
    'men-r1',
    deps({
      listXiangqiBroadcastFinalEvals: async (ids) => {
        asked.push([...ids]);
        return new Map([[board.id, { cp: -135, mate: null }]]);
      },
    }),
  );
  assert.ok(payload);
  assert.deepEqual(asked, [[board.id]]);
  const [row] = payload.boards;
  assert.deepEqual(row && 'evaluation' in row ? row.evaluation : null, {
    cp: -135,
    mate: null,
    source: 'analysis',
  });

  // Not analysed yet: no gauge rather than a zero that reads as level.
  const bare = await xiangqiBroadcastRoundForApi(
    tour.slug,
    'men-r1',
    deps({ listXiangqiBroadcastFinalEvals: async () => new Map() }),
  );
  assert.equal(bare?.boards[0] && 'evaluation' in bare.boards[0], false);
});

test('broadcast round API gives a board with no moves no gauge, even with a stored analysis', async () => {
  // A record withheld after it was once replayed keeps its old analysis row.
  const held = {
    ...storedBoard,
    moves: [],
    plyCount: 0,
    recordWithheld: 'ambiguous' as const,
  };
  const payload = await xiangqiBroadcastRoundForApi(
    tour.slug,
    'men-r1',
    deps({
      listXiangqiBroadcastBoards: async () => [held],
      listXiangqiBroadcastFinalEvals: async () => new Map([[board.id, { cp: 300, mate: null }]]),
    }),
  );
  const [row] = payload?.boards ?? [];
  assert.equal(row && 'evaluation' in row, false);
  assert.equal(row?.recordWithheld, 'ambiguous');
});

test('broadcast round API gives a live board the live engine read', async () => {
  const live = { ...storedBoard, status: 'live' as const, result: '*' as const };
  const payload = await xiangqiBroadcastRoundForApi(
    tour.slug,
    'men-r1',
    deps({ listXiangqiBroadcastBoards: async () => [live] }),
    (boardId, plyCount) =>
      boardId === live.id && plyCount === live.plyCount
        ? { ply: plyCount, nodes: 1, depth: 10, cp: 40, mate: null, lines: [] }
        : null,
  );
  const [row] = payload?.boards ?? [];
  assert.deepEqual(row && 'evaluation' in row ? row.evaluation : null, {
    cp: 40,
    mate: null,
    source: 'live',
  });
});

test('broadcast round API lists sibling rounds with stats for the round switcher', async () => {
  const payload = await xiangqiBroadcastRoundForApi(tour.slug, 'men-r1', deps());

  assert.ok(payload);
  assert.equal(payload.rounds.length, 1);
  assert.equal(payload.rounds[0]?.id, 'men-r1');
  assert.equal(payload.rounds[0]?.boardCount, 1);
  assert.equal(payload.rounds[0]?.completeBoardCount, 1);
});

test('broadcast round stream includes a stable version for reconnect comparisons', async () => {
  const payload = await xiangqiBroadcastRoundStreamForApi(tour.slug, 'men-r1', deps());

  assert.ok(payload);
  assert.equal(payload.payload.round.id, 'men-r1');
  assert.match(payload.version, /2025-wxc-sample-men-r1-b01/);
  assert.match(payload.version, /complete/);
});

test('broadcast board API builds replay-compatible timeline and history', async () => {
  const payload = await xiangqiBroadcastBoardForApi(board.id, deps());

  assert.ok(payload);
  assert.equal(payload.board.id, board.id);
  assert.equal(payload.board.plyCount, board.moves.length);
  assert.equal(payload.timeline.length, board.moves.length);
  assert.equal(payload.timeline[0]?.color, 'red');
  assert.equal(payload.timeline[1]?.color, 'black');
  assert.equal(payload.history.truth.length, board.moves.length + 1);
  assert.deepEqual(payload.timeline[0]?.move, board.moves[0]);
  assert.equal(payload.views.truth.id, board.id);
  assert.deepEqual(payload.board.updatedAt, storedBoard.updatedAt);
});

// The stored rows hold the whole tournament record because ingestion replays
// past the kernel's own repetition and progress-clock draws (an arbiter decides
// those in real play). The serving side has to resume the same way: until
// 2026-09-20 it threw "moves after terminal state" and 52 of 376 prod boards
// answered 500 while the featured thumbnail silently froze at the auto-draw.
for (const [file, reason, expectedStatus] of [
  ['repetition.json', 'repetition', { type: 'finished', winner: null, reason: 'agreement' }],
  [
    'progress-clock.json',
    'progress-clock',
    { type: 'finished', winner: 'red', reason: 'resignation' },
  ],
] as const) {
  test(`broadcast board API replays a real game that ran past the kernel's ${reason} draw`, async () => {
    const record = readJson<XiangqiBroadcastBoard>(`../arbiter-adjudicated/${file}`);
    const ingest = replayXiangqiBroadcastBoard(record, { continuePastAdjudicatedDraw: true });
    assert.equal(ingest.ok, true, ingest.ok ? undefined : ingest.reason);
    if (!ingest.ok) return;
    assert.ok(ingest.adjudications.length > 0, 'fixture must actually trip the auto-draw');
    const stored: StoredXiangqiBroadcastBoard = {
      ...record,
      roundId: board.roundId,
      plyCount: ingest.plies,
      finalStatus: ingest.finalStatus,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const persisted = deps({
      getXiangqiBroadcastBoard: async (boardId) => (boardId === record.id ? stored : null),
      listXiangqiBroadcastBoards: async (roundId) => (roundId === board.roundId ? [stored] : []),
    });

    const payload = await xiangqiBroadcastBoardForApi(record.id, persisted);
    assert.ok(payload);
    assert.equal(payload.timeline.length, record.moves.length);
    assert.equal(payload.history.truth.length, record.moves.length + 1);
    assert.deepEqual(payload.state.status, expectedStatus);

    // The thumbnail path resumes too: the featured position is the last ply,
    // not the position the kernel called a draw on.
    const lastPly = payload.history.truth[record.moves.length]!.view.board;
    const index = await xiangqiBroadcastIndexForApi(persisted);
    const featured = index.tours[0]?.featuredBoard;
    assert.ok(featured);
    assert.equal(featured.id, record.id);
    assert.deepEqual(featured.view.board, lastPly);
  });
}

test('broadcast board stream version changes when persisted state changes', async () => {
  const first = await xiangqiBroadcastBoardStreamForApi(board.id, deps());
  const updatedBoard = {
    ...storedBoard,
    moves: storedBoard.moves.slice(0, 2),
    plyCount: 2,
    updatedAt: new Date(10_000),
  };
  const next = await xiangqiBroadcastBoardStreamForApi(
    board.id,
    deps({
      getXiangqiBroadcastBoard: async (boardId) => (boardId === board.id ? updatedBoard : null),
    }),
  );

  assert.ok(first);
  assert.ok(next);
  assert.notEqual(first.version, next.version);
  assert.equal(next.payload.timeline.length, 2);
});

test('broadcast board payload carries the live eval only for a live board, and it bumps the stream version', async () => {
  const liveBoard: StoredXiangqiBroadcastBoard = {
    ...storedBoard,
    status: 'live',
    result: '*',
    moves: storedBoard.moves.slice(0, 2),
    plyCount: 2,
  };
  const liveDeps = deps({
    getXiangqiBroadcastBoard: async (boardId) => (boardId === board.id ? liveBoard : null),
  });
  const evaluation = {
    ply: 2,
    nodes: 300_000,
    depth: 14,
    cp: 35,
    mate: null,
    lines: [{ move: 'b1c3', cp: 35, mate: null, pv: ['b1c3', 'b10c8'] }],
  };
  const lookups: Array<[string, number]> = [];
  const lookup = (boardId: string, plyCount: number) => {
    lookups.push([boardId, plyCount]);
    return plyCount === 2 ? evaluation : null;
  };

  // Nothing cached yet: no field, and the version does not mention an eval.
  const before = await xiangqiBroadcastBoardStreamForApi(board.id, liveDeps, () => null);
  assert.ok(before);
  assert.equal(Object.hasOwn(before.payload, 'liveEval'), false);

  // The eval lands for the same persisted state: the payload carries it and
  // the version moves, so the stream pushes it on its own.
  const after = await xiangqiBroadcastBoardStreamForApi(board.id, liveDeps, lookup);
  assert.ok(after);
  assert.deepEqual(lookups, [[board.id, 2]]);
  assert.deepEqual(after.payload.liveEval, evaluation);
  assert.notEqual(after.version, before.version);
  assert.equal(after.payload.timeline.length, 2);

  // A finished board never asks the cache, whatever it holds.
  const complete = await xiangqiBroadcastBoardForApi(board.id, deps(), () => evaluation);
  assert.ok(complete);
  assert.equal(Object.hasOwn(complete, 'liveEval'), false);
});

test('broadcast board export returns canonical coordinate JSON', async () => {
  const payload = await xiangqiBroadcastBoardExportForApi(board.id, deps());

  assert.ok(payload);
  assert.equal(payload.schema, board.schema);
  assert.equal(payload.id, board.id);
  assert.deepEqual(payload.moves, board.moves);
});

test('broadcast APIs return null for unknown records', async () => {
  assert.equal(await xiangqiBroadcastTourForApi('missing', deps()), null);
  assert.equal(await xiangqiBroadcastRoundForApi(tour.slug, 'missing', deps()), null);
  assert.equal(await xiangqiBroadcastBoardForApi('missing', deps()), null);
  assert.equal(await xiangqiBroadcastBoardExportForApi('missing', deps()), null);
});

test('one address looping over board exports gets a 429 past the budget; another does not', async () => {
  resetBoardExportLimiterForTests();
  const exportStatus = async (boardId: string, remoteAddress: string) => {
    const response = captureResponse();
    const path = `/api/xiangqi/broadcasts/boards/${boardId}/export`;
    await tryHandle(
      emptyCtx(),
      { method: 'GET', headers: {}, socket: { remoteAddress } } as unknown as IncomingMessage,
      response,
      path,
      new URL(`http://test.local${path}`),
    );
    return response.statusCode;
  };
  for (let index = 0; index < BOARD_EXPORT_LIMIT; index += 1) {
    assert.notEqual(await exportStatus(`tour-r01-b${index}`, '203.0.113.9'), 429);
  }
  assert.equal(await exportStatus('tour-r01-bnext', '203.0.113.9'), 429);
  assert.notEqual(await exportStatus('tour-r01-b0', '203.0.113.10'), 429);
  resetBoardExportLimiterForTests();
});

test('one address looping over round payloads gets a 429 past the budget; another does not', async () => {
  resetRoundApiLimiterForTests();
  const roundStatus = async (roundId: string, remoteAddress: string) => {
    const response = captureResponse();
    const path = `/api/xiangqi/broadcasts/some-tour/rounds/${roundId}`;
    await tryHandle(
      emptyCtx(),
      { method: 'GET', headers: {}, socket: { remoteAddress } } as unknown as IncomingMessage,
      response,
      path,
      new URL(`http://test.local${path}`),
    );
    return response.statusCode;
  };
  for (let index = 0; index < ROUND_API_LIMIT; index += 1) {
    assert.notEqual(await roundStatus(`r${index}`, '203.0.113.9'), 429);
  }
  assert.equal(await roundStatus('rnext', '203.0.113.9'), 429);
  assert.notEqual(await roundStatus('r0', '203.0.113.10'), 429);
  resetRoundApiLimiterForTests();
});

test('admin broadcast ops route requires admin before persistence in production', async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const response = captureResponse();
    const handled = await tryHandle(
      emptyCtx(),
      { method: 'GET', headers: {} } as IncomingMessage,
      response,
      '/api/admin/xiangqi/broadcasts',
      new URL('http://test.local/api/admin/xiangqi/broadcasts'),
    );

    assert.equal(handled, true);
    assert.equal(response.statusCode, 403);
    assert.deepEqual(JSON.parse(response.body), { error: 'admin_required' });
  } finally {
    if (previousNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = previousNodeEnv;
    }
  }
});

function emptyCtx() {
  return {
    rooms: new Map(),
    lobbyTickets: new Map(),
    lobbyQueue: [],
    databaseRequired: false,
    pveBuiltinEngineClientId: 'random-engine',
    annotationsFile: '',
    liveClockInitialMs: 60_000,
    liveClockIncrementMs: 0,
    createRoom: async () => {
      throw new Error('unused');
    },
    reserveLiveEngineSeat: async () => null,
    releaseLiveEngineReservation: () => {},
    abandonRoom: async () => ({ ok: false, error: 'not_found' as const }),
    inMemoryGameSummary: () => null,
    refusesCreate: () => false,
    drainDeadlineMs: () => null,
    activeGameCount: () => 0,
  };
}

type ResponseCapture = {
  statusCode: number;
  headers: Record<string, string | string[]>;
  body: string;
};

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: '',
    setHeader(name: string, value: string | string[]) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    on() {
      return this;
    },
    writeHead(statusCode: number, headers: Record<string, string | string[]> = {}) {
      this.statusCode = statusCode;
      this.headers = { ...this.headers, ...headers };
      return this;
    },
    end(chunk?: string) {
      if (chunk) this.body += chunk;
      return this;
    },
    write(chunk: string) {
      this.body += chunk;
      return true;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}

test('broadcast index cache: fresh served as is, stale served at once while one refresh runs', async () => {
  let clock = 0;
  let loads = 0;
  let release: (() => void) | null = null;
  let fail = false;
  const read = staleWhileRevalidate(
    async () => {
      loads += 1;
      const n = loads;
      if (fail) throw new Error('db down');
      if (n === 2) await new Promise<void>((resolve) => (release = resolve));
      return n;
    },
    { freshMs: 15_000, staleMs: 600_000, now: () => clock },
  );
  assert.equal(await read(), 1);
  clock = 10_000;
  assert.equal(await read(), 1, 'fresh: no second load');
  assert.equal(loads, 1);
  clock = 20_000;
  // Stale: the old value comes back without waiting on the slow refresh, and
  // a second stale read joins that refresh instead of starting another.
  assert.equal(await read(), 1);
  assert.equal(await read(), 1);
  assert.equal(loads, 2);
  release!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await read(), 2);
  // Past the stale window the caller waits, and a failure does not stick.
  clock = 1_000_000;
  fail = true;
  await assert.rejects(read(), /db down/);
  fail = false;
  assert.equal(await read(), 4);
});
