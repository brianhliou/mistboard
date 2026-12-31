import assert from 'node:assert/strict';
import test from 'node:test';
import { SITEMAP_SLICE_MS } from './loop-yield.js';
import type { PublicStudySummary, StudyWithChapters } from './persistence.js';
import type { XiangqiPlayerRecord } from './persistence-xiangqi-players.js';
import { playerPageFor, teamHref } from './player-pages.js';
import { EMPTY_PLAYER_REFERENCE } from './player-reference.js';
import {
  type BroadcastSectionSources,
  broadcastSectionEntries,
  type PlayerSectionSources,
  playerSectionEntries,
  type SitemapPageVerdict,
  type StudySectionSources,
  studySitemapEntries,
} from './server-static-pages.js';
import { SITEMAP_RECHECK_MS, sitemapVerdictCache } from './sitemap-verdicts.js';

test('a verdict is reused until its version moves, and a full walk drops keys it did not visit', async () => {
  const cache = sitemapVerdictCache<string>();
  const computed: string[] = [];
  const walkOver = async (versions: Record<string, string>) => {
    const walk = cache.walk();
    const values: Record<string, string> = {};
    for (const [key, version] of Object.entries(versions))
      values[key] = await walk.judge(key, version, async () => {
        computed.push(key);
        return `${key}@${version}`;
      });
    walk.finish();
    return values;
  };
  await walkOver({ a: '1', b: '1', c: '1' });
  assert.deepEqual(computed, ['a', 'b', 'c']);
  computed.length = 0;
  assert.deepEqual(await walkOver({ a: '1', b: '1', c: '1' }), {
    a: 'a@1',
    b: 'b@1',
    c: 'c@1',
  });
  assert.deepEqual(computed, []);
  assert.deepEqual(await walkOver({ a: '1', b: '2' }), { a: 'a@1', b: 'b@2' });
  assert.deepEqual(computed, ['b']);
  assert.equal(cache.size, 2);
});

test('a walk that fails part way keeps the verdicts it never reached', async () => {
  const cache = sitemapVerdictCache<boolean>();
  const first = cache.walk();
  for (const key of ['a', 'b']) await first.judge(key, '1', async () => true);
  first.finish();
  const broken = cache.walk();
  await assert.rejects(
    broken.judge('a', '2', async () => {
      throw new Error('render failed');
    }),
  );
  assert.equal(cache.size, 2);
  let computed = 0;
  const next = cache.walk();
  await next.judge('b', '1', async () => {
    computed += 1;
    return true;
  });
  assert.equal(computed, 0);
});

test('a section with a recheck judges every key again within the window, never all at once', async () => {
  let clock = 0;
  const cache = sitemapVerdictCache<boolean>({
    recheckMs: SITEMAP_RECHECK_MS,
    now: () => clock,
  });
  const keys = Array.from({ length: 200 }, (_, index) => `/players/p${index}`);
  const walkAt = async (at: number) => {
    clock = at;
    const walk = cache.walk();
    let computed = 0;
    for (const key of keys)
      await walk.judge(key, 'same', async () => {
        computed += 1;
        return true;
      });
    walk.finish();
    return computed;
  };
  assert.equal(await walkAt(0), 200);
  assert.equal(await walkAt(SITEMAP_RECHECK_MS / 2 - 1), 0);
  const halfHour = 30 * 60_000;
  const perRefresh: number[] = [];
  for (let at = SITEMAP_RECHECK_MS / 2; at <= SITEMAP_RECHECK_MS; at += halfHour)
    perRefresh.push(await walkAt(at));
  assert.equal(
    perRefresh.reduce((sum, count) => sum + count, 0),
    200,
  );
  assert.ok(Math.max(...perRefresh) < 100, `rechecks bunched: ${perRefresh.join(',')}`);
});

function playerRecord(slug: string, nameEn: string, games: number): XiangqiPlayerRecord {
  return {
    slug,
    name: nameEn,
    nameEn,
    federation: '浙江',
    federationEn: 'Zhejiang',
    games,
    wins: games,
    draws: 0,
    losses: 0,
    events: [
      {
        tourSlug: '2026-xiangqi-league',
        tourName: '2026年全国象棋甲级联赛',
        tourNameEn: '2026 National Xiangqi League',
        level: 'A',
        games,
        wins: games,
        draws: 0,
        losses: 0,
        firstPlayedOn: '2026-04-01',
        lastPlayedOn: '2026-09-20',
      },
    ],
    firstPlayedOn: '2026-04-01',
    lastPlayedOn: '2026-09-20',
  };
}

// #1453: every refresh rendered every player page to re-test its floor.
test('a player sitemap refresh renders only the pages whose version moved', async () => {
  let players = [
    playerRecord('meng-fanrui', 'Meng Fanrui', 12),
    playerRecord('yin-sheng', 'Yin Sheng', 3),
    playerRecord('wang-tianyi', 'Wang Tianyi', 7),
  ];
  let puzzleCounts = new Map<string, number>();
  const rendered: string[] = [];
  const sources: PlayerSectionSources = {
    players: async () => players,
    puzzleCounts: async () => puzzleCounts,
    page: async (path) => {
      rendered.push(path);
      return playerPageFor(path, {
        listPlayers: async () => players,
        listBoards: async () => [],
        reference: async () => EMPTY_PLAYER_REFERENCE,
        puzzleCount: async (slug) => puzzleCounts.get(slug) ?? 0,
      });
    },
  };
  const verdicts = sitemapVerdictCache<SitemapPageVerdict>({ recheckMs: SITEMAP_RECHECK_MS });
  const uncached = () =>
    playerSectionEntries(sitemapVerdictCache<SitemapPageVerdict>(), {
      ...sources,
      page: (path) => sources.page(path).finally(() => rendered.pop()),
    });

  const first = await playerSectionEntries(verdicts, sources);
  const team = teamHref('zhejiang');
  assert.deepEqual(
    new Set(rendered),
    new Set([
      '/players',
      '/players/teams',
      '/players/meng-fanrui',
      '/players/yin-sheng',
      '/players/wang-tianyi',
      team,
    ]),
  );
  assert.ok(
    first.some((entry) => entry.path === '/players/meng-fanrui'),
    'fixture player pages meet the floor',
  );

  rendered.length = 0;
  const second = await playerSectionEntries(verdicts, sources);
  assert.deepEqual(rendered, [], 'nothing changed, so nothing renders');
  assert.deepEqual(second, first);

  // A puzzle tagged to one player changes only that player's body.
  puzzleCounts = new Map([['yin-sheng', 2]]);
  const third = await playerSectionEntries(verdicts, sources);
  assert.deepEqual(rendered, ['/players/yin-sheng']);
  assert.deepEqual(third, await uncached());

  // A new game moves the player's record, and with it the indexes and the team.
  rendered.length = 0;
  players = players.map((p) => (p.slug === 'wang-tianyi' ? { ...p, games: 8, wins: 8 } : p));
  const fourth = await playerSectionEntries(verdicts, sources);
  assert.deepEqual(
    new Set(rendered),
    new Set(['/players', '/players/teams', '/players/wang-tianyi', team]),
  );
  assert.deepEqual(fourth, await uncached());

  // A player who leaves the index leaves the cache.
  rendered.length = 0;
  const before = verdicts.size;
  players = players.filter((p) => p.slug !== 'yin-sheng');
  await playerSectionEntries(verdicts, sources);
  assert.equal(verdicts.size, before - 1);
});

function studySummary(id: string, updatedAt: Date): PublicStudySummary {
  return {
    id,
    ownerId: 'u1',
    slug: null,
    ownerHandle: 'owner',
    ownerDisplayName: 'Owner',
    name: 'Compositions',
    description: 'Classical compositions.',
    i18n: {},
    visibility: 'public',
    featuredAt: null,
    createdAt: updatedAt,
    updatedAt,
    chapterCount: 1,
    chapterPreview: [],
    chapterNames: ['Seven Stars'],
    previewBoard: null,
    likeCount: 0,
  } as unknown as PublicStudySummary;
}

function studyRecord(summary: PublicStudySummary): StudyWithChapters {
  return {
    ...summary,
    description: 'Classical compositions from the old manuals, set out move by move. '.repeat(8),
    chapters: [
      {
        id: `${summary.id}-c1`,
        studyId: summary.id,
        ordinal: 0,
        name: 'Seven Stars',
        i18n: {},
        variant: 'xiangqi',
        orientation: 'red',
        root: { version: 1, root: { children: [] } },
        tags: {},
        denorm: {},
        version: 0,
        gamebook: false,
        practice: false,
        practiceGoal: null,
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
      },
    ],
  } as unknown as StudyWithChapters;
}

test('a study sitemap refresh reads and renders only the studies whose version moved', async () => {
  const at = new Date('2026-12-01T00:00:00Z');
  const summaries = ['S1', 'S2', 'S3'].map((id) => studySummary(id, at));
  let chapterVersions = new Map(summaries.map((s) => [s.id, `1:${at.toISOString()}`]));
  const read: string[] = [];
  const sources: StudySectionSources = {
    studies: async () => summaries,
    chapterVersions: async () => chapterVersions,
    study: async (id) => {
      read.push(id);
      const summary = summaries.find((s) => s.id === id);
      return summary ? studyRecord(summary) : null;
    },
  };
  const verdicts = sitemapVerdictCache<boolean>();
  const first = await studySitemapEntries(verdicts, sources);
  assert.deepEqual(read, ['S1', 'S2', 'S3']);
  // Each study is listed in all three languages, dated from its own row.
  assert.deepEqual(
    first.map((entry) => entry.path),
    ['S1', 'S2', 'S3'].flatMap((id) => [
      `/study/${id}`,
      `/zh-hans/study/${id}`,
      `/zh-hant/study/${id}`,
    ]),
  );
  assert.ok(first.every((entry) => entry.lastmod === '2026-12-01' && entry.alternates));

  read.length = 0;
  assert.deepEqual(await studySitemapEntries(verdicts, sources), first);
  assert.deepEqual(read, []);

  // A renamed chapter moves only that chapter's updated_at.
  chapterVersions = new Map(chapterVersions).set('S2', '1:2026-12-02T00:00:00.000Z');
  assert.deepEqual(await studySitemapEntries(verdicts, sources), first);
  assert.deepEqual(read, ['S2']);
});

type MoveNode = { uci: string; annotations?: unknown; children: MoveNode[] };

/** One study whose opened chapter holds a legal line with a variation. */
function studyWithMoves(description: string, line: MoveNode[]): StudyWithChapters {
  const study = studyRecord(studySummary('S1', new Date('2026-12-01T00:00:00Z')));
  const chapter = study.chapters[0]!;
  return {
    ...study,
    description,
    chapters: [{ ...chapter, root: { version: 1, root: { children: line } } as never }],
  };
}

function oneStudySources(study: StudyWithChapters): StudySectionSources {
  return {
    studies: async () => [studySummary(study.id, study.updatedAt)],
    chapterVersions: async () => new Map([[study.id, '1']]),
    study: async () => study,
  };
}

const PROSE = 'Classical compositions from the old manuals, set out move by move. '.repeat(8);

// #1447: labelling the opened chapter replays the game once per variation, up
// to 0.2 s a language on prod-sized studies, and the entry needs none of it.
test('a study whose prose meets the floor is listed without replaying its moves', async () => {
  let moveReads = 0;
  const node = (uci: string, children: MoveNode[] = []): MoveNode => ({
    get uci() {
      moveReads += 1;
      return uci;
    },
    children,
  });
  const line = [node('h3e3', [node('h10g8')]), node('b3e3')];
  const rich = await studySitemapEntries(
    sitemapVerdictCache<boolean>(),
    oneStudySources(studyWithMoves(PROSE, line)),
  );
  assert.equal(rich.length, 3);
  assert.equal(moveReads, 0);
});

test('a study short on prose is still judged on its full page', async () => {
  const comment = { comments: [{ text: PROSE.slice(0, 270) }] };
  const list = (study: StudyWithChapters) =>
    studySitemapEntries(sitemapVerdictCache<boolean>(), oneStudySources(study));
  const annotated = [
    {
      uci: 'h3e3',
      annotations: comment,
      children: [{ uci: 'h10g8', annotations: comment, children: [] }],
    },
  ];
  assert.equal((await list(studyWithMoves('', annotated))).length, 3);
  assert.equal((await list(studyWithMoves('', [{ uci: 'h3e3', children: [] }]))).length, 0);
});

test('no two language renders of a study share a loop turn once a slice is spent', async (t) => {
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  let turn = 0;
  let ticking = true;
  const tick = () => {
    turn += 1;
    if (ticking) setImmediate(tick);
  };
  setImmediate(tick);
  // Each language's render reads its own name overlay and costs over a slice.
  const turns = new Map<string, Set<number>>();
  const i18n = new Proxy<Record<string, unknown>>(
    {},
    {
      get: (_target, locale) => {
        clock += SITEMAP_SLICE_MS;
        turns.set(String(locale), (turns.get(String(locale)) ?? new Set()).add(turn));
        return undefined;
      },
    },
  );
  const study = studyWithMoves(PROSE, []);
  const sources: StudySectionSources = {
    ...oneStudySources(study),
    study: async () => ({ ...study, i18n }) as StudyWithChapters,
  };
  const entries = await studySitemapEntries(sitemapVerdictCache<boolean>(), sources);
  ticking = false;
  assert.equal(entries.length, 3);
  assert.deepEqual([...turns.keys()], ['en', 'zh-Hans', 'zh-Hant']);
  const used = [...turns.values()].map((seen) => [...seen]);
  assert.ok(used.every((seen) => seen.length === 1));
  assert.equal(new Set(used.flat()).size, 3);
});

test('a broadcast sitemap refresh renders only the pages of an event that changed', async () => {
  const at = new Date('2026-12-01T00:00:00Z');
  const rounds = [
    { tourSlug: 'cup', roundId: 'cup-r1', lastGameAt: at },
    { tourSlug: 'cup', roundId: 'cup-r2', lastGameAt: at },
    { tourSlug: 'open', roundId: 'open-r1', lastGameAt: at },
  ];
  let tourVersions = new Map([
    ['cup', 'v1'],
    ['open', 'v1'],
  ]);
  const rendered: string[] = [];
  const sources: BroadcastSectionSources = {
    rounds: async () => rounds,
    tourVersions: async () => tourVersions,
    page: async (path) => {
      rendered.push(path);
      return {
        body: `<h1>Xiangqi broadcasts</h1><p>${'Every game of the event, move by move. '.repeat(12)}</p>`,
        meta: { localeGroup: path } as never,
      };
    },
  };
  const verdicts = sitemapVerdictCache<SitemapPageVerdict>();
  const first = await broadcastSectionEntries(verdicts, sources);
  assert.equal(rendered.length, 6);
  assert.equal(first.length, 6);

  rendered.length = 0;
  assert.deepEqual(await broadcastSectionEntries(verdicts, sources), first);
  assert.deepEqual(rendered, []);

  tourVersions = new Map(tourVersions).set('open', 'v2');
  assert.deepEqual(await broadcastSectionEntries(verdicts, sources), first);
  assert.deepEqual(rendered, [
    '/broadcast/xiangqi',
    '/broadcast/xiangqi/open',
    '/broadcast/xiangqi/open/round/open-r1',
  ]);
});
