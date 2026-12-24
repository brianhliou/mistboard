import {
  XIANGQI_BROADCAST_SCHEMA,
  type XiangqiBroadcastBoard,
  type XiangqiBroadcastRound,
  type XiangqiBroadcastTour,
  type XiangqiMove,
  xiangqiBroadcastRoundStart,
} from '@mistboard/game';
import * as persistence from '../persistence.js';
import { getPool } from '../persistence-db.js';
import { assert, definePersistenceTests, test } from '../persistence-test-support.js';
import { roundNumberFromRoundId } from '../xiangqi-broadcast-discovery.js';
import { finalXiangqiBoardView } from '../xiangqi-broadcast-serving.js';
import {
  createXiangqiBroadcastIndexReader,
  xiangqiBroadcastHomeIndex,
  xiangqiBroadcastIndexForApi,
} from './xiangqi-broadcasts.js';

// #1477: the public index used to read every round's boards whole and every
// tour's whole sync log, one query per round and per tour. The batch reads
// must serve the same JSON, so the implementation before the fix is kept here,
// verbatim but for reading persistence directly, as the oracle.

async function legacyXiangqiBroadcastIndex() {
  const tours = (await persistence.listXiangqiBroadcastTours()).filter((tour) => tour.listed);
  const entries = await Promise.all(
    tours.map(async (tour) => {
      const [rounds, syncLogs] = await Promise.all([
        persistence.listXiangqiBroadcastRounds(tour.slug),
        persistence.listXiangqiBroadcastSyncLogs({ tourSlug: tour.slug }),
      ]);
      const boardsByRound = await Promise.all(
        rounds.map((round) => persistence.listXiangqiBroadcastBoards(round.id)),
      );
      const boards = boardsByRound.flat();
      return {
        tour,
        roundCount: rounds.length,
        boardCount: boards.length,
        liveBoardCount: boards.filter((board) => board.status === 'live').length,
        completeBoardCount: boards.filter((board) => board.status === 'complete').length,
        recordedBoardCount: boards.filter(
          (board) => board.status === 'complete' && board.plyCount > 0,
        ).length,
        scheduledBoardCount: boards.filter((board) => board.status === 'scheduled').length,
        totalPlies: boards.reduce((sum, board) => sum + board.plyCount, 0),
        updatedAt: legacyLatestDate([
          tour.updatedAt,
          ...rounds.map((round) => round.updatedAt),
          ...boards.map((board) => board.updatedAt),
        ]),
        featuredBoard: legacyFeaturedBoard(boards),
        ...legacyRoundStatus(rounds, boardsByRound),
        players: legacyPlayers(boards),
        lastSyncLog: syncLogs[0]
          ? {
              severity: syncLogs[0].severity,
              kind: syncLogs[0].kind,
              createdAt: syncLogs[0].createdAt,
            }
          : null,
      };
    }),
  );
  return { tours: entries };
}

function legacyLatestDate(values: Date[]): Date | null {
  let latest: Date | null = null;
  for (const value of values) {
    if (!latest || value.getTime() > latest.getTime()) latest = value;
  }
  return latest;
}

function legacyRoundStatus(
  rounds: readonly persistence.StoredXiangqiBroadcastRound[],
  boardsByRound: readonly (readonly persistence.StoredXiangqiBroadcastBoard[])[],
) {
  const now = Date.now();
  const ordered = rounds
    .map((round, index) => ({ round, boards: boardsByRound[index] ?? [], index }))
    .sort(
      (a, b) =>
        (roundNumberFromRoundId(a.round.id) ?? a.index) -
          (roundNumberFromRoundId(b.round.id) ?? b.index) || a.index - b.index,
    );
  const summary = (entry: (typeof ordered)[number]) => ({
    id: entry.round.id,
    name: entry.round.name,
    ...(entry.round.nameEn ? { nameEn: entry.round.nameEn } : {}),
    startsAt:
      xiangqiBroadcastRoundStart(
        entry.boards.map((board) => board.details?.playedAt),
        entry.round.startsAt,
      ) ?? null,
    live: entry.boards.some((board) => board.status === 'live'),
  });
  const withGames = ordered.filter((entry) => entry.boards.length > 0);
  const latest = withGames[withGames.length - 1];
  const next = ordered.find(
    (entry) =>
      entry.boards.length === 0 &&
      entry.round.startsAt !== undefined &&
      Date.parse(entry.round.startsAt) > now,
  );
  return {
    latestRound: latest ? summary(latest) : null,
    nextRound: next ? summary(next) : null,
  };
}

function legacyPlayers(boards: readonly persistence.StoredXiangqiBroadcastBoard[]) {
  const seen = new Map<string, { name: string; nameEn?: string; title?: string }>();
  for (const board of boards) {
    for (const player of [board.red, board.black]) {
      if (seen.has(player.name) || seen.size >= 96) continue;
      seen.set(player.name, {
        name: player.name,
        ...(player.nameEn ? { nameEn: player.nameEn } : {}),
        ...(player.title ? { title: player.title } : {}),
      });
    }
  }
  return [...seen.values()];
}

function legacyFeaturedBoard(boards: persistence.StoredXiangqiBroadcastBoard[]) {
  const live = boards.filter((board) => board.status === 'live');
  const complete = boards.filter((board) => board.status === 'complete');
  const played = complete.filter((board) => board.plyCount > 0);
  const pool = live.length > 0 ? live : played.length > 0 ? played : complete;
  if (pool.length === 0) return null;
  const pick = pool.reduce((best, board) =>
    board.updatedAt.getTime() > best.updatedAt.getTime() ? board : best,
  );
  return {
    id: pick.id,
    roundId: pick.roundId,
    boardNumber: pick.boardNumber,
    red: pick.red,
    black: pick.black,
    status: pick.status,
    result: pick.result,
    plyCount: pick.plyCount,
    updatedAt: pick.updatedAt,
    view: finalXiangqiBoardView(pick),
  };
}

// Legal opening plies (the 2025 WXC sample's first game); a prefix of any
// length replays.
const OPENING: XiangqiMove[] = [
  { from: 'h3', to: 'e3' },
  { from: 'h8', to: 'e8' },
  { from: 'b1', to: 'c3' },
  { from: 'b10', to: 'c8' },
  { from: 'i1', to: 'i2' },
  { from: 'i10', to: 'i9' },
  { from: 'a4', to: 'a5' },
  { from: 'a7', to: 'a6' },
];

type BoardSeed = {
  n: number;
  status: XiangqiBroadcastBoard['status'];
  result: XiangqiBroadcastBoard['result'];
  plies: number;
  red: XiangqiBroadcastBoard['red'];
  black: XiangqiBroadcastBoard['black'];
  playedAt?: string;
};

type RoundSeed = {
  id: string;
  name: string;
  nameEn?: string;
  startsAt?: string;
  boards: BoardSeed[];
};

async function seedTour(input: {
  slug: string;
  listed: boolean;
  startsAt: string;
  rounds: RoundSeed[];
}) {
  const tour: XiangqiBroadcastTour = {
    schema: XIANGQI_BROADCAST_SCHEMA,
    slug: input.slug,
    name: `${input.slug} name`,
    nameEn: `${input.slug} English`,
    startsAt: input.startsAt,
    endsAt: '2026-12-31T00:00:00Z',
  };
  const rounds: XiangqiBroadcastRound[] = input.rounds.map((round) => ({
    schema: XIANGQI_BROADCAST_SCHEMA,
    id: round.id,
    tourSlug: input.slug,
    name: round.name,
    ...(round.nameEn ? { nameEn: round.nameEn } : {}),
    ...(round.startsAt ? { startsAt: round.startsAt } : {}),
  }));
  const boards: XiangqiBroadcastBoard[] = input.rounds.flatMap((round) =>
    round.boards.map((seed) => ({
      schema: XIANGQI_BROADCAST_SCHEMA,
      id: `${round.id}-b${String(seed.n).padStart(2, '0')}`,
      tourSlug: input.slug,
      roundId: round.id,
      sourceBoardId: `${round.id}-${seed.n}`,
      boardNumber: seed.n,
      red: seed.red,
      black: seed.black,
      status: seed.status,
      result: seed.result,
      moves: OPENING.slice(0, seed.plies),
      ...(seed.playedAt ? { details: { playedAt: seed.playedAt } } : {}),
    })),
  );
  const imported = await persistence.importXiangqiBroadcastPack({ tour, rounds, boards });
  assert.deepEqual(imported.errors, [], input.slug);
  assert.equal(imported.boardsImported, boards.length, input.slug);
  await getPool().query('UPDATE xiangqi_broadcast_tours SET listed = $2 WHERE slug = $1', [
    input.slug,
    input.listed,
  ]);
}

async function seedLog(tourSlug: string, kind: string, createdAt: string, severity = 'info') {
  await getPool().query(
    `INSERT INTO xiangqi_broadcast_sync_logs (tour_slug, severity, kind, message, created_at)
     VALUES ($1, $2, $3, 'fixture log', $4)`,
    [tourSlug, severity, kind, createdAt],
  );
}

const player = (name: string, extra: Partial<XiangqiBroadcastBoard['red']> = {}) => ({
  name,
  ...extra,
});

async function seedIndexFixture() {
  await seedTour({
    slug: 'idx-open',
    listed: true,
    startsAt: '2026-12-01T01:00:00Z',
    rounds: [
      {
        id: 'idx-open-r02',
        name: 'Round 2',
        nameEn: 'Round 2',
        startsAt: '2026-12-02T01:00:00Z',
        boards: [
          // Live beats every complete board for the thumbnail.
          { n: 1, status: 'live', result: '*', plies: 5, red: player('甲'), black: player('乙') },
          {
            n: 2,
            status: 'scheduled',
            result: '*',
            plies: 0,
            red: player('丙'),
            black: player('丁'),
          },
        ],
      },
      {
        id: 'idx-open-r01',
        name: 'Round 1',
        startsAt: '2026-12-01T01:00:00Z',
        boards: [
          {
            n: 2,
            status: 'complete',
            result: '0-1',
            plies: 4,
            red: player('丙', { nameEn: 'Bing', title: 'GM' }),
            black: player('甲'),
            playedAt: '2026-12-01T09:30:00+08:00',
          },
          {
            n: 1,
            status: 'complete',
            result: '1-0',
            plies: 8,
            red: player('乙', { nameEn: 'Yi' }),
            black: player('戊', { title: 'IM' }),
            playedAt: '2026-12-01T09:00:00+08:00',
          },
          // A results-only row: counted, never recorded or featured.
          {
            n: 3,
            status: 'complete',
            result: '1/2-1/2',
            plies: 0,
            red: player('己'),
            black: player('庚'),
          },
        ],
      },
      // Seeded in the future with no games: the card's next round.
      { id: 'idx-open-r03', name: 'Round 3', startsAt: '2099-01-01T01:00:00Z', boards: [] },
      // Named, never scheduled, no number in its id.
      { id: 'idx-open-final', name: 'Final', boards: [] },
    ],
  });
  await seedTour({
    slug: 'idx-results',
    listed: true,
    startsAt: '2026-11-01T01:00:00Z',
    rounds: [
      {
        id: 'idx-results-r01',
        name: 'Round 1',
        boards: [
          // Only results: the featured board falls back to a 0-ply complete one.
          {
            n: 1,
            status: 'complete',
            result: '1-0',
            plies: 0,
            red: player('辛'),
            black: player('壬'),
          },
          {
            n: 2,
            status: 'complete',
            result: '0-1',
            plies: 0,
            red: player('癸'),
            black: player('辛'),
          },
        ],
      },
    ],
  });
  await seedTour({ slug: 'idx-empty', listed: true, startsAt: '2026-10-01T01:00:00Z', rounds: [] });
  await seedTour({
    slug: 'idx-hidden',
    listed: false,
    startsAt: '2026-12-05T01:00:00Z',
    rounds: [
      {
        id: 'idx-hidden-r01',
        name: 'Round 1',
        boards: [
          {
            n: 1,
            status: 'live',
            result: '*',
            plies: 2,
            red: player('Hidden'),
            black: player('Nope'),
          },
        ],
      },
    ],
  });
  // The live board moved last; one complete board is older than the other.
  await getPool().query(`UPDATE xiangqi_broadcast_boards SET updated_at = $2 WHERE id = $1`, [
    'idx-open-r01-b01',
    '2026-12-01T03:00:00Z',
  ]);
  await getPool().query(`UPDATE xiangqi_broadcast_boards SET updated_at = $2 WHERE id = $1`, [
    'idx-open-r02-b01',
    '2026-12-02T03:00:00Z',
  ]);
  await seedLog('idx-open', 'poll_ok', '2026-12-02T01:00:00Z');
  // Two logs at the same instant: the higher id is the newest.
  await seedLog('idx-open', 'fetch_failed', '2026-12-02T02:00:00Z', 'error');
  await seedLog('idx-open', 'poll_ok', '2026-12-02T02:00:00Z');
  await seedLog('idx-open', 'poll_ok', '2026-12-01T02:00:00Z');
  await seedLog('idx-results', 'parse_failed', '2026-11-01T02:00:00Z', 'warning');
  await seedLog('idx-hidden', 'poll_ok', '2026-12-06T02:00:00Z');
  // idx-empty has no logs.
}

async function countPoolQueries<T>(
  run: () => Promise<T>,
): Promise<{ value: T; queries: number; rows: number }> {
  const pool = getPool();
  const original = pool.query;
  let queries = 0;
  let rows = 0;
  pool.query = (async (...args: Parameters<typeof original>) => {
    queries += 1;
    const result = await (
      original as unknown as (...a: unknown[]) => Promise<{ rows: unknown[] }>
    ).apply(pool, args);
    rows += result.rows.length;
    return result;
  }) as unknown as typeof original;
  try {
    return { value: await run(), queries, rows };
  } finally {
    pool.query = original;
  }
}

definePersistenceTests('xiangqi broadcast index batch reads', () => {
  test('the index and its home view serve the same JSON as the per-round reads did', async () => {
    await seedIndexFixture();
    const before = await legacyXiangqiBroadcastIndex();
    const after = await xiangqiBroadcastIndexForApi();
    assert.equal(JSON.stringify(after), JSON.stringify(before));
    assert.deepEqual(after, before);
    assert.equal(
      JSON.stringify(xiangqiBroadcastHomeIndex(after)),
      JSON.stringify(xiangqiBroadcastHomeIndex(before)),
    );

    // The fixture reaches the cases it is for.
    const bySlug = new Map(after.tours.map((entry) => [entry.tour.slug, entry]));
    assert.deepEqual([...bySlug.keys()], ['idx-open', 'idx-results', 'idx-empty']);
    const open = bySlug.get('idx-open')!;
    assert.equal(open.featuredBoard?.id, 'idx-open-r02-b01');
    assert.equal(open.featuredBoard?.plyCount, 5);
    assert.equal(open.lastSyncLog?.kind, 'poll_ok');
    assert.equal(open.lastSyncLog?.severity, 'info');
    assert.equal(open.recordedBoardCount, 2);
    assert.equal(open.nextRound?.id, 'idx-open-r03');
    assert.equal(open.latestRound?.id, 'idx-open-r02');
    assert.equal(bySlug.get('idx-results')?.featuredBoard?.plyCount, 0);
    assert.equal(bySlug.get('idx-results')?.lastSyncLog?.severity, 'warning');
    assert.equal(bySlug.get('idx-empty')?.lastSyncLog, null);
    assert.equal(bySlug.get('idx-empty')?.featuredBoard, null);
    assert.ok(!JSON.stringify(after).includes('Hidden'));
  });

  test('a rebuild makes the same few queries whatever the number of tours and rounds', async () => {
    await seedTour({
      slug: 'idx-solo',
      listed: true,
      startsAt: '2026-12-01T01:00:00Z',
      rounds: [
        {
          id: 'idx-solo-r01',
          name: 'Round 1',
          boards: [
            {
              n: 1,
              status: 'complete',
              result: '1-0',
              plies: 3,
              red: player('A'),
              black: player('B'),
            },
          ],
        },
      ],
    });
    await seedLog('idx-solo', 'poll_ok', '2026-12-01T02:00:00Z');
    const small = await countPoolQueries(() => xiangqiBroadcastIndexForApi());
    assert.equal(small.value.tours.length, 1);

    await seedIndexFixture();
    const large = await countPoolQueries(() => xiangqiBroadcastIndexForApi());
    assert.equal(large.value.tours.length, 4);
    // Tours, versions, latest logs, rounds, boards, featured moves.
    assert.ok(large.queries <= 6, `index rebuild made ${large.queries} queries`);
    assert.equal(large.queries, small.queries);
  });

  test('a read after nothing changed loads no rounds, boards or moves', async () => {
    await seedIndexFixture();
    const read = createXiangqiBroadcastIndexReader();
    const first = await read();
    const again = await countPoolQueries(read);
    assert.equal(JSON.stringify(again.value), JSON.stringify(first));
    assert.equal(JSON.stringify(again.value), JSON.stringify(await legacyXiangqiBroadcastIndex()));
    // Tours, versions, latest logs: at most a row per listed tour in each.
    assert.equal(again.queries, 3);
    assert.ok(again.rows <= 3 * first.tours.length, `read ${again.rows} rows`);
    // The replayed position is the kept one, not a second replay.
    assert.equal(again.value.tours[0]?.featuredBoard, first.tours[0]?.featuredBoard);
    assert.ok(first.tours[0]?.featuredBoard);
  });

  test('every kind of change shows in the next read, and only its tour is read again', async () => {
    await seedIndexFixture();
    const read = createXiangqiBroadcastIndexReader();
    let last = await read();
    const changes: [name: string, sql: string][] = [
      [
        'a live board gains a move',
        `UPDATE xiangqi_broadcast_boards
            SET ply_count = 6, updated_at = now(),
                payload = jsonb_set(payload, '{moves}', payload->'moves' || '[{"from":"i10","to":"i9"}]')
          WHERE id = 'idx-open-r02-b01'`,
      ],
      [
        'a write that leaves updated_at alone',
        `UPDATE xiangqi_broadcast_boards
            SET status = 'complete', result = '1-0',
                payload = payload || '{"status":"complete","result":"1-0"}'
          WHERE id = 'idx-open-r02-b01'`,
      ],
      [
        'a write stamped before the newest one',
        `UPDATE xiangqi_broadcast_boards
            SET status = 'live', updated_at = '2026-11-01T00:00:00Z',
                payload = payload || '{"status":"live"}'
          WHERE id = 'idx-open-r02-b02'`,
      ],
      ['a board is removed', `DELETE FROM xiangqi_broadcast_boards WHERE id = 'idx-open-r02-b02'`],
      [
        'a round is renamed',
        `UPDATE xiangqi_broadcast_rounds
            SET name = 'Final', payload = jsonb_set(payload, '{name}', '"Final"')
          WHERE id = 'idx-open-r02'`,
      ],
      [
        'the next round is removed',
        `DELETE FROM xiangqi_broadcast_rounds WHERE id = 'idx-open-r03'`,
      ],
    ];
    for (const [name, sql] of changes) {
      const changed = await getPool().query(sql);
      assert.equal(changed.rowCount, 1, name);
      const next = await read();
      assert.equal(JSON.stringify(next), JSON.stringify(await legacyXiangqiBroadcastIndex()), name);
      const entry = (index: typeof next, slug: string) =>
        index.tours.find((candidate) => candidate.tour.slug === slug)!;
      assert.notDeepEqual(entry(next, 'idx-open'), entry(last, 'idx-open'), name);
      assert.equal(
        entry(next, 'idx-results').featuredBoard,
        entry(last, 'idx-results').featuredBoard,
        `${name}: an unchanged tour was summarised again`,
      );
      last = next;
    }

    // What the versions do not cover is read every time.
    await seedLog('idx-open', 'fetch_failed', '2026-12-09T02:00:00Z', 'error');
    await getPool().query(
      `UPDATE xiangqi_broadcast_tours SET listed = (slug <> 'idx-results')
        WHERE slug IN ('idx-results', 'idx-hidden')`,
    );
    const next = await read();
    assert.equal(JSON.stringify(next), JSON.stringify(await legacyXiangqiBroadcastIndex()));
    assert.ok(next.tours.some((entry) => entry.tour.slug === 'idx-hidden'));
    assert.ok(!next.tours.some((entry) => entry.tour.slug === 'idx-results'));
    assert.equal(
      next.tours.find((entry) => entry.tour.slug === 'idx-open')?.lastSyncLog?.kind,
      'fetch_failed',
    );
  });
});
