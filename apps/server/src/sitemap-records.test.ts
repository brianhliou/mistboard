import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSeedPuzzleRegistry } from '@mistboard/game/puzzle-seed';
import { CRAWLER_HISTORICAL_GAME } from './crawler-content-fixtures.js';
import { crawlerDataPageSources } from './data-page-fixtures.js';
import { close, getPool, init } from './persistence-db.js';
import {
  type HistoricalXiangqiGame,
  listHistoricalSitemapGames,
} from './persistence-historical-xiangqi.js';
import { discoverablePuzzles, getPuzzleStore } from './puzzle-store.js';
import {
  type ArchiveSitemapSources,
  archiveSitemapEntries,
  bodyMeetsSitemapFloor,
  dataListingLastmod,
  datedServerBodies,
  puzzleContentDate,
} from './sitemap-records.js';

test('server-body dates require an actual body above its contract floor', async () => {
  const date = new Date('2026-10-01');
  const dates = await datedServerBodies(
    [
      { path: '/coach', lastmod: date },
      { path: '/forum', lastmod: date },
      { path: '/stats', lastmod: null },
      { path: '/about', lastmod: date },
    ],
    async (path) =>
      path === '/forum'
        ? '<main><h1>Forum</h1></main>'
        : `<main><h1>Coaches</h1><p>Find a coach to study with. Every coach listed here holds a verified xiangqi or chess title.</p><p>${'Real public record. '.repeat(70)}</p></main>`,
  );
  assert.deepEqual([...dates], [['/coach', '2026-10-01']]);
  assert.equal(bodyMeetsSitemapFloor('/coach', `<p>${'long '.repeat(200)}</p>`), false); // Planted missing heading.
  assert.equal(bodyMeetsSitemapFloor('/coach', '<h1>Short</h1>'), false); // Planted sparse directory.
});

test('server sitemap floors count CJK in every locale and enforce the weighted baseline', () => {
  for (const [path, heading] of [
    ['/zh-hans/study', '全部研习'],
    ['/zh-hant/study', '全部研習'],
    ['/study', 'All studies'],
  ] as const) {
    for (const char of ['象', '𠀀', 'カ']) {
      assert.equal(
        bodyMeetsSitemapFloor(path, `<h1>${heading}</h1><p>${char.repeat(74)}</p>`),
        true,
        `${path}: ${char}`,
      );
      // Planted sparse body: weighting must not waive the absolute floor.
      assert.equal(
        bodyMeetsSitemapFloor(path, `<h1>${heading}</h1><p>${char.repeat(60)}</p>`),
        false,
        `${path}: short ${char}`,
      );
    }
    assert.equal(
      bodyMeetsSitemapFloor(path, `<h1>${heading}</h1><p>${'a'.repeat(80)}</p>`),
      false,
      `${path}: Latin letters count once`,
    );
  }
  // Planted regression: the recorded 736 minimum is below 60% of the 1236 baseline.
  const body = (chars: number) => `<h1>Learn xiangqi</h1><p>${'a'.repeat(chars - 13)}</p>`;
  assert.equal(bodyMeetsSitemapFloor('/learn/xiangqi', body(740)), false);
  assert.equal(bodyMeetsSitemapFloor('/learn/xiangqi', body(741)), true);
});

function game(
  id: string,
  visibility: HistoricalXiangqiGame['visibility'] = 'public',
): HistoricalXiangqiGame {
  return {
    ...CRAWLER_HISTORICAL_GAME,
    id,
    visibility,
    contentSha256: 'fixture',
    redPlayerId: null,
    blackPlayerId: null,
    plyCount: CRAWLER_HISTORICAL_GAME.moves.length,
    moves: [...CRAWLER_HISTORICAL_GAME.moves],
    tags: {},
    qualityFlags: [],
    indexedAt: null,
    createdAt: new Date('2026-09-01'),
    updatedAt: new Date('2026-10-01'),
  };
}

test('historical archive pages use record lastmod and exclude planted private and sparse records', async () => {
  const seen: string[] = [];
  const sources: ArchiveSitemapSources = {
    historical: async (afterId) => {
      seen.push(afterId);
      return afterId
        ? []
        : [
            game('a'),
            game('b', 'private'),
            game('c', 'unlisted'),
            {
              ...game('d'),
              redNameRaw: '',
              blackNameRaw: '',
              eventName: null,
              playedOn: null,
              moves: [],
            },
          ];
    },
    puzzleDates: async () => new Map(),
    puzzles: getPuzzleStore,
  };
  assert.deepEqual(await archiveSitemapEntries('historical', sources), [
    { path: '/historical-xiangqi/game/a', lastmod: '2026-10-01' },
  ]);
  assert.deepEqual(seen, ['', 'd']);
  await assert.rejects(
    archiveSitemapEntries('historical', { ...sources, historical: async () => [game('a')] }),
    /cursor did not advance/,
  );
});

test('puzzle archive uses the discoverable serving set and omits undated or withheld records', async () => {
  const store = await getPuzzleStore();
  const puzzle = loadSeedPuzzleRegistry('xiangqi')[0]!;
  const jungle = loadSeedPuzzleRegistry('jungle')[0]!;
  const sources: ArchiveSitemapSources = {
    historical: async () => [],
    puzzles: async () => store,
    puzzleDates: async () =>
      new Map([
        [puzzle.id, new Date('2026-10-03')],
        [jungle.id, new Date('2026-10-04')],
        ['withheld-not-in-store', new Date('2026-10-05')],
      ]),
  };
  assert.deepEqual(await archiveSitemapEntries('puzzles', sources), [
    { path: `/puzzles/${puzzle.id}`, lastmod: '2026-10-03' },
  ]);
  assert.deepEqual(
    await archiveSitemapEntries('puzzles', { ...sources, puzzleDates: async () => new Map() }),
    [],
  );
});

test('historical sitemap reads only public rows in bounded cursor pages without sockets', async (t) => {
  init('postgres://unused:unused@127.0.0.1/unused');
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  t.mock.method(getPool(), 'query', async (sql: string, values: unknown[]) => {
    queries.push({ sql, values });
    return { rows: [] };
  });
  try {
    assert.deepEqual(await listHistoricalSitemapGames('after', 9000), []);
    assert.match(queries[0]!.sql, /WHERE visibility = 'public' AND id > \$1 ORDER BY id LIMIT \$2/);
    assert.deepEqual(queries[0]!.values, ['after', 500]);
    assert.deepEqual(await listHistoricalSitemapGames('', -1), []);
    assert.deepEqual(queries[1]!.values, ['', 1]);
    assert.deepEqual(await archiveSitemapEntries('historical', undefined, 'cache-fixture'), []);
    assert.deepEqual(await archiveSitemapEntries('historical', undefined, 'cache-fixture'), []);
    assert.equal(queries.length, 3, 'repeat requests share the archive read');
  } finally {
    await close();
  }
});

test('seed puzzle dates follow source content changes and mined dates follow the record', () => {
  const created = new Date('2026-10-01');
  assert.equal(
    puzzleContentDate('seed', created, '2026-10-04')?.toISOString().slice(0, 10),
    '2026-10-04',
  );
  assert.equal(
    puzzleContentDate('seed', created, '2026-09-01')?.toISOString().slice(0, 10),
    '2026-10-01',
  );
  assert.equal(puzzleContentDate('seed', created), null);
  assert.equal(puzzleContentDate('seed', created, 'deploy-now'), null);
  assert.equal(puzzleContentDate('mined', created), created);
});

test('data dates include the displayed collections and built file records', async () => {
  const listing = await crawlerDataPageSources().data();
  assert.equal(
    dataListingLastmod({ ...listing, months: [], engineMonths: [], collections: [] }, null),
    null,
  );
  const old = new Date('2000-01-01');
  const first = listing.collections[0]!;
  const changed = {
    ...listing,
    months: [],
    engineMonths: [],
    collections: [
      {
        ...first,
        lastEndedAt: '2026-11-01T00:00:00Z',
        files: [] as (typeof listing.collections)[number]['files'],
      },
    ],
  };
  assert.equal(dataListingLastmod(changed, old)?.toISOString().slice(0, 10), '2026-11-01');
  const file = listing.months[0]!.files[0]!;
  changed.collections[0]!.files.push({
    ...file,
    built: { bytes: 12, sha256: 'fixture', builtAt: '2026-11-03T00:00:00Z' },
  });
  assert.equal(dataListingLastmod(changed, old)?.toISOString().slice(0, 10), '2026-11-03');
});

// #1379: a section rebuild renders every page to check it against the body
// floor, and a render never waits on I/O, so without a yield the whole walk is
// one turn of the event loop. On prod one froze every live game for 11-15 s.
async function loopStalls(build: () => Promise<unknown>) {
  let ticks = 0;
  let last = performance.now();
  let longest = 0;
  let running = true;
  const tick = () => {
    const at = performance.now();
    longest = Math.max(longest, at - last);
    last = at;
    ticks += 1;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  const started = performance.now();
  await build();
  const total = performance.now() - started;
  running = false;
  longest = Math.max(longest, performance.now() - last);
  return { total, longest, ticks };
}

test('a puzzle sitemap rebuild hands the event loop back while it renders (#1379)', async (t) => {
  const store = await getPuzzleStore();
  const seed = discoverablePuzzles(store).filter((puzzle) => puzzle.variant === 'xiangqi');
  const puzzles = Array.from({ length: 1000 }, (_, index) => ({
    ...seed[index % seed.length]!,
    id: `load-${index}`,
  }));
  const dates = new Map(puzzles.map((puzzle) => [puzzle.id, new Date('2026-10-03')]));
  const sources: ArchiveSitemapSources = {
    historical: async () => [],
    puzzles: async () => ({ ...store, puzzles, byId: new Map(puzzles.map((p) => [p.id, p])) }),
    puzzleDates: async () => dates,
  };
  let entries: unknown[] = [];
  const { total, longest, ticks } = await loopStalls(async () => {
    entries = await archiveSitemapEntries('puzzles', sources);
  });
  t.diagnostic(`build ${Math.round(total)} ms, longest stall ${Math.round(longest)} ms`);
  assert.equal(entries.length, puzzles.length, 'every page still meets the floor');
  assert.ok(total > 200, `the build must outlast many slices to test anything (${total} ms)`);
  assert.ok(ticks > 2, `the loop ran ${ticks} times during a ${Math.round(total)} ms build`);
  assert.ok(longest < 150, `the longest synchronous run was ${Math.round(longest)} ms`);
});

test('a historical sitemap rebuild hands the event loop back inside a batch (#1379)', async (t) => {
  const games = Array.from({ length: 500 }, (_, index) =>
    game(`load-${String(index).padStart(4, '0')}`),
  );
  const sources: ArchiveSitemapSources = {
    historical: async (afterId) => (afterId ? [] : games),
    puzzleDates: async () => new Map(),
    puzzles: getPuzzleStore,
  };
  let entries: unknown[] = [];
  const { total, longest, ticks } = await loopStalls(async () => {
    entries = await archiveSitemapEntries('historical', sources);
  });
  t.diagnostic(`build ${Math.round(total)} ms, longest stall ${Math.round(longest)} ms`);
  assert.equal(entries.length, games.length, 'every page still meets the floor');
  assert.ok(total > 50, `the build must outlast several slices to test anything (${total} ms)`);
  assert.ok(ticks > 1, `the loop ran ${ticks} times during a ${Math.round(total)} ms build`);
  assert.ok(longest < 100, `the longest synchronous run was ${Math.round(longest)} ms`);
});
