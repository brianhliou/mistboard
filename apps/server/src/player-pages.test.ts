import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type {
  XiangqiPlayerBoardRecord,
  XiangqiPlayerRecord,
} from './persistence-xiangqi-players.js';
import {
  bothScripts,
  PLAYERS_FRESH_MS,
  type PlayerPageSources,
  parsePlayerRoute,
  playerCardContent,
  playerCardPath,
  playerDescription,
  playerIndexCache,
  playerPageFor,
  playerPageTitle,
  playerSitemapEntries,
  RENAMED_PLAYER_SLUGS,
  renamedPlayerSlug,
  renderPlayerBody,
  teamPageTitle,
  teamsOf,
} from './player-pages.js';
import {
  EMPTY_PLAYER_REFERENCE,
  type PlayerReference,
  readPlayerReference,
} from './player-reference.js';
import { SEO_TITLE_MAX, seoTextLength } from './seo-meta-length.js';

for (const count of [0, 1])
  test(`player crawler body links only with discoverable puzzles: ${count}`, () => {
    const body = renderPlayerBody(
      {
        slug: 'fixture-player',
        name: 'Fixture Player',
        nameEn: null,
        federation: null,
        federationEn: null,
        games: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        events: [],
        firstPlayedOn: null,
        lastPlayedOn: null,
      },
      [],
      EMPTY_PLAYER_REFERENCE,
      count,
    );
    assert.equal(body.includes('href="/puzzles?player=fixture-player"'), count > 0);
    if (count > 0)
      assert.match(body, /href="\/puzzles\?player=fixture-player">Puzzles from this player<\/a>/);
  });

function player(overrides: Partial<XiangqiPlayerRecord>): XiangqiPlayerRecord {
  return {
    slug: 'meng-fanrui',
    name: '孟繁睿',
    nameEn: 'Meng Fanrui',
    federation: '浙江',
    federationEn: 'Zhejiang',
    games: 12,
    wins: 6,
    draws: 5,
    losses: 1,
    events: [
      {
        tourSlug: '2026-xiangqi-league',
        tourName: '2026年全国象棋甲级联赛',
        tourNameEn: '2026 National Xiangqi League',
        level: 'A',
        games: 12,
        wins: 6,
        draws: 5,
        losses: 1,
        firstPlayedOn: '2026-04-01',
        lastPlayedOn: '2026-09-20',
      },
    ],
    firstPlayedOn: '2026-04-01',
    lastPlayedOn: '2026-09-20',
    ...overrides,
  };
}

const MENG = player({});
const YIN = player({
  slug: 'yin-sheng',
  name: '尹昇',
  nameEn: 'Yin Sheng',
  games: 1,
  wins: 1,
  draws: 0,
  losses: 0,
  lastPlayedOn: '2026-09-22',
});
const NO_TEAM = player({
  slug: 'lone',
  name: '独行',
  nameEn: null,
  federation: null,
  federationEn: null,
  lastPlayedOn: null,
});

const REFERENCE: PlayerReference = {
  points: {
    孟繁睿: { points: 3105, rank: 1, group: 'men', of: 50, listDate: '2025-12-28' },
  },
  ratings: {
    孟繁睿: { rating: 2650, rank: 3, of: 151, listLabel: '2023-09-30' },
    尹昇: { rating: 2510, rank: 40, of: 151, listLabel: '2023-09-30' },
  },
  titlesByName: { 孟繁睿: 'GM' },
  titlesBySlug: { 'yin-sheng': 'NM' },
  sanctions: {},
};

const BOARD: XiangqiPlayerBoardRecord = {
  boardId: 'b-1',
  tourSlug: '2026-xiangqi-league',
  tourName: '2026年全国象棋甲级联赛',
  tourNameEn: '2026 National Xiangqi League',
  roundId: 'r-9',
  roundName: 'Round 9',
  playedOn: '2026-09-20',
  colour: 'black',
  opponent: { name: '尹昇', nameEn: 'Yin Sheng', slug: 'yin-sheng' },
  result: '0-1',
  outcome: 'win',
  plyCount: 81,
  sourceUrl: null,
  opening: null,
};

function sources(boards: XiangqiPlayerBoardRecord[] = [BOARD]): PlayerPageSources {
  return {
    listPlayers: async () => [MENG, YIN, NO_TEAM],
    listBoards: async (p) => (p.slug === 'meng-fanrui' ? boards : []),
    reference: async () => REFERENCE,
  };
}

test('player routes parse the four shapes, trailing slash and encoded slugs', () => {
  assert.deepEqual(parsePlayerRoute('/players'), { kind: 'index' });
  assert.deepEqual(parsePlayerRoute('/players/'), { kind: 'index' });
  assert.deepEqual(parsePlayerRoute('/players/teams'), { kind: 'teams' });
  assert.deepEqual(parsePlayerRoute('/players/teams/zhejiang'), {
    kind: 'team',
    key: 'zhejiang',
  });
  assert.deepEqual(parsePlayerRoute('/players/meng-fanrui'), {
    kind: 'player',
    slug: 'meng-fanrui',
  });
  assert.deepEqual(parsePlayerRoute(`/players/${encodeURIComponent('独行')}`), {
    kind: 'player',
    slug: '独行',
  });
  assert.equal(parsePlayerRoute('/players/%E0%A4%A'), null);
  assert.equal(parsePlayerRoute('/player'), null);
  assert.equal(parsePlayerRoute('/players/a/b'), null);
  assert.equal(parsePlayerRoute('/broadcast/xiangqi'), null);
});

test('a player page names the player in both scripts, the standing and the record', async () => {
  const page = await playerPageFor('/players/meng-fanrui', sources());
  assert.ok(page?.meta);
  assert.equal(page.meta.title, 'Meng Fanrui (孟繁睿) · Xiangqi player · Mistboard');
  assert.equal(
    page.meta.description,
    'Xiangqi grandmaster for Zhejiang. CXA points 3,105, #1 of 50 men (2025-12-28 list). 12 games in the Mistboard archive (6 wins, 5 draws, 1 loss).',
  );
  assert.equal(page.meta.urlPath, '/players/meng-fanrui');
  assert.match(page.meta.imagePath ?? '', /^\/og\/player\/meng-fanrui\.png\?v=4&k=[0-9a-f]{12}$/);
  assert.doesNotMatch(page.meta.description, /—/);
  // The body a crawler reads: both scripts, the team link, the list lines, the
  // game as a link and the opponent's page.
  const body = page.body ?? '';
  assert.match(
    body,
    /<h1><abbr title="Grandmaster">GM<\/abbr> Meng Fanrui <span lang="zh">孟繁睿<\/span><\/h1>/,
  );
  assert.match(
    body,
    /<a href="\/players\/teams\/zhejiang">Zhejiang <span lang="zh">浙江<\/span><\/a>/,
  );
  assert.match(body, /CXA points 3,105, #1 of 50 men/);
  assert.match(body, /Last CXA rating 2,650 \(#3 of 151, 2023-09-30 list\)/);
  assert.match(body, /<a href="\/broadcast\/xiangqi\/board\/b-1">0-1, won<\/a>/);
  assert.match(body, /<a href="\/players\/yin-sheng">Yin Sheng<\/a> vs Meng Fanrui \(black\)/);
  assert.match(
    body,
    /<a href="\/broadcast\/xiangqi\/2026-xiangqi-league">2026 National Xiangqi League<\/a>/,
  );
});

// #1314: the index and each player page answer under /zh-hans and /zh-hant
// with a Chinese head and the English page's body; the teams pages do not.
test('the player index and a player page have Chinese URLs with a Chinese head', async () => {
  for (const [prefix, lang, points] of [
    ['/zh-hans', 'zh-Hans', '象协竞赛积分第 1 名'],
    ['/zh-hant', 'zh-Hant', '象協競賽積分第 1 名'],
  ] as const) {
    const index = await playerPageFor(`${prefix}/players`, sources());
    assert.equal(index?.meta?.urlPath, `${prefix}/players`);
    assert.equal(index?.meta?.localeGroup, '/players');
    assert.equal(index?.meta?.htmlLang, lang);
    assert.match(index?.meta?.title ?? '', /^象棋棋手 · 象[协協]/u);
    assert.match(index?.meta?.description ?? '', /共 3 名棋手/u);
    assert.equal(index?.body, (await playerPageFor('/players', sources()))?.body);

    const page = await playerPageFor(`${prefix}/players/meng-fanrui`, sources());
    assert.ok(page?.meta);
    assert.equal(page.meta.title, '孟繁睿 · 象棋棋手 | Mistboard');
    assert.equal(page.meta.urlPath, `${prefix}/players/meng-fanrui`);
    assert.equal(page.meta.localeGroup, '/players/meng-fanrui');
    assert.equal(page.meta.htmlLang, lang);
    assert.match(page.meta.description, new RegExp(points, 'u'));
    assert.match(page.meta.description, /12 [盘盤][对對]局（6[胜勝]5和1[负負]）/u);
    assert.ok(page.meta.description.length >= 60, page.meta.description);
    assert.doesNotMatch(`${page.meta.title}${page.meta.description}`, /—/);
    assert.ok(page.body?.includes('孟繁睿'));

    assert.equal(await playerPageFor(`${prefix}/players/teams`, sources()), null);
    assert.equal(await playerPageFor(`${prefix}/players/teams/zhejiang`, sources()), null);
    assert.deepEqual(await playerPageFor(`${prefix}/players/nobody`, sources()), {
      noindex: true,
    });
  }
  const english = await playerPageFor('/players/meng-fanrui', sources());
  assert.equal(english?.meta?.localeGroup, '/players/meng-fanrui');
  assert.equal(english?.meta?.htmlLang, undefined);
});

// #605: Taiwan was split by whichever federation name a source printed, and its
// players' names rendered in the sources' simplified characters.
test('Taiwan is one team, and a Taiwan player is named in traditional characters', async () => {
  const chao = player({
    slug: 'chao-yi-fan',
    name: '赵奕帆',
    nameEn: 'Chao Yi-fan',
    nameOwn: '趙奕帆',
    federation: '台湾',
    federationEn: 'Taiwan',
  });
  const hong = player({
    slug: 'hong-xuzeng',
    name: '洪旭增',
    nameEn: 'Hong Xuzeng',
    federation: '中华台北',
    federationEn: 'Chinese Taipei',
  });
  const lin = player({
    slug: 'lin-youxuan',
    name: '林友轩',
    nameEn: 'Lin Youxuan',
    federation: '中国台北',
    federationEn: 'Chinese Taipei',
  });
  const taiwan: PlayerPageSources = {
    listPlayers: async () => [MENG, chao, hong, lin],
    listBoards: async () => [],
    reference: async () => REFERENCE,
  };
  const teams = teamsOf([MENG, chao, hong, lin]);
  assert.deepEqual(
    teams.map((t) => [t.key, t.players.length]),
    [
      ['zhejiang', 1],
      ['taiwan', 3],
    ],
  );
  const team = await playerPageFor('/players/teams/taiwan', taiwan);
  assert.equal(team?.meta?.title, 'Taiwan (台灣) · Xiangqi team · Mistboard');
  assert.match(team?.body ?? '', /Chao Yi-fan <span lang="zh">趙奕帆<\/span>/);
  assert.deepEqual(await playerPageFor('/players/teams/chinese-taipei', taiwan), {
    noindex: true,
  });
  const page = await playerPageFor('/players/chao-yi-fan', taiwan);
  assert.equal(page?.meta?.title, 'Chao Yi-fan (趙奕帆) · Xiangqi player · Mistboard');
  assert.match(page?.meta?.description ?? '', /^Xiangqi player for Taiwan\./);
  assert.match(page?.body ?? '', /<h1>Chao Yi-fan <span lang="zh">趙奕帆<\/span><\/h1>/);
  assert.match(
    page?.body ?? '',
    /<a href="\/players\/teams\/taiwan">Taiwan <span lang="zh">台灣<\/span><\/a>/,
  );
  assert.doesNotMatch(page?.body ?? '', /赵奕帆/);
  const hongPage = await playerPageFor('/players/hong-xuzeng', taiwan);
  assert.match(hongPage?.meta?.description ?? '', /^Xiangqi player for Taiwan\./);
});

test('a player off the points list falls back to the closed rating; an authored title wins', () => {
  assert.equal(
    playerDescription(YIN, REFERENCE),
    'Xiangqi national master for Zhejiang. Last CXA rating 2,510 (#40 of 151, 2023-09-30 list). 1 game in the Mistboard archive (1 win, 0 draws, 0 losses).',
  );
  assert.equal(
    playerDescription(NO_TEAM, EMPTY_PLAYER_REFERENCE),
    'Xiangqi player. 12 games in the Mistboard archive (6 wins, 5 draws, 1 loss).',
  );
  // A CXA-listed player we have not relayed: no zero record.
  assert.equal(
    playerDescription(
      { ...NO_TEAM, games: 0, wins: 0, draws: 0, losses: 0 },
      EMPTY_PLAYER_REFERENCE,
    ),
    'Xiangqi player. No games in the Mistboard archive yet.',
  );
});

test('the card URL changes when the card content does, and only then', () => {
  const content = playerCardContent(MENG, [BOARD], REFERENCE);
  assert.deepEqual(content, {
    title: ['Meng Fanrui'],
    subtitle: 'CXA #1 · 3,105 points',
    boardId: 'b-1',
    plies: 81,
  });
  const path = playerCardPath('meng-fanrui', content);
  assert.equal(path, playerCardPath('meng-fanrui', playerCardContent(MENG, [BOARD], REFERENCE)));
  const newGame = playerCardContent(MENG, [{ ...BOARD, boardId: 'b-2' }, BOARD], REFERENCE);
  assert.notEqual(playerCardPath('meng-fanrui', newGame), path);
  const newList = playerCardContent(MENG, [BOARD], {
    ...REFERENCE,
    points: { 孟繁睿: { points: 3200, rank: 1, group: 'men', of: 50, listDate: '2026-06-30' } },
  });
  assert.notEqual(playerCardPath('meng-fanrui', newList), path);
  // Off the list, the team; no team, the game count.
  assert.equal(playerCardContent(YIN, [], REFERENCE).subtitle, 'Zhejiang');
  assert.equal(playerCardContent(NO_TEAM, [], REFERENCE).subtitle, '12 games');
  assert.deepEqual(playerCardContent(NO_TEAM, [], REFERENCE).title, ['Xiangqi player']);
});

test('an unknown player or team keeps the generic meta and is noindex', async () => {
  assert.deepEqual(await playerPageFor('/players/nobody', sources()), { noindex: true });
  assert.deepEqual(await playerPageFor('/players/teams/nowhere', sources()), { noindex: true });
  assert.equal(await playerPageFor('/bots', sources()), null);
});

test('a renamed player slug redirects to its corrected slug once the archive carries it', async () => {
  assert.deepEqual(RENAMED_PLAYER_SLUGS, { 'fan-zhi': 'fan-chi', 'lien-quoc': 'lien-the-quoc' });
  const fanChi = player({ slug: 'fan-chi', name: '范志', nameEn: 'Fan Chi' });
  const lien = player({ slug: 'lien-the-quoc', name: '廖建国', nameEn: 'Lien The Quoc' });
  const corrected: PlayerPageSources = {
    listPlayers: async () => [MENG, fanChi, lien],
    listBoards: async () => [],
    reference: async () => REFERENCE,
  };
  assert.deepEqual(await playerPageFor('/players/fan-zhi', corrected), {
    redirect: '/players/fan-chi',
  });
  assert.deepEqual(await playerPageFor('/players/lien-quoc/', corrected), {
    redirect: '/players/lien-the-quoc',
  });
  assert.equal(
    (await playerPageFor('/players/fan-chi', corrected))?.meta?.urlPath,
    '/players/fan-chi',
  );
  // The sitemap names only the slugs the archive now builds.
  const paths = playerSitemapEntries([MENG, fanChi, lien]).map((entry) => entry.path);
  assert.ok(paths.includes('/players/fan-chi') && paths.includes('/players/lien-the-quoc'));
  assert.ok(!paths.includes('/players/fan-zhi') && !paths.includes('/players/lien-quoc'));

  // Before the stored names change, the old slug is still the page, and the
  // new slug, naming nobody yet, is an ordinary unknown.
  const fanZhi = player({ slug: 'fan-zhi', name: '范志', nameEn: 'Fan Zhi' });
  assert.equal(renamedPlayerSlug('fan-zhi', [fanZhi]), null);
  assert.equal(renamedPlayerSlug('fan-zhi', [MENG]), null);
  assert.equal(renamedPlayerSlug('meng-fanrui', [MENG]), null);
  assert.equal(renamedPlayerSlug('constructor', [MENG]), null);
  const before: PlayerPageSources = { ...corrected, listPlayers: async () => [MENG, fanZhi] };
  assert.equal(
    (await playerPageFor('/players/fan-zhi', before))?.meta?.urlPath,
    '/players/fan-zhi',
  );
  assert.deepEqual(await playerPageFor('/players/fan-chi', before), { noindex: true });
});

test('the index, the teams index and a team page each carry their own meta and links', async () => {
  const index = await playerPageFor('/players', sources());
  assert.equal(index?.meta?.title, 'Xiangqi players · CXA points and games · Mistboard');
  assert.match(
    index?.meta?.description ?? '',
    /3 players with their current CXA tournament points/,
  );
  // Ordered by standing: points first, then the closed rating.
  const body = index?.body ?? '';
  assert.ok(body.indexOf('/players/meng-fanrui') < body.indexOf('/players/yin-sheng'));
  assert.match(body, /<a href="\/players\/lone"><span lang="zh">独行<\/span><\/a>/);

  const teams = await playerPageFor('/players/teams', sources());
  assert.equal(teams?.meta?.title, 'Xiangqi teams · Mistboard');
  assert.match(
    teams?.body ?? '',
    /<a href="\/players\/teams\/zhejiang">Zhejiang <span lang="zh">浙江<\/span><\/a> · 2 players · 13 games/,
  );

  const team = await playerPageFor('/players/teams/zhejiang', sources());
  assert.equal(team?.meta?.title, 'Zhejiang (浙江) · Xiangqi team · Mistboard');
  assert.equal(team?.meta?.urlPath, '/players/teams/zhejiang');
  assert.equal(
    team?.meta?.description,
    'Xiangqi team: 2 players and 13 games in the Mistboard archive (7 wins, 5 draws, 1 loss). Players include Meng Fanrui and Yin Sheng.',
  );
  assert.equal(team?.meta?.imagePath, undefined);
});

test('the players sitemap lists every page, dated from its latest game', () => {
  const entries = playerSitemapEntries([MENG, YIN, NO_TEAM]);
  assert.deepEqual(entries, [
    { path: '/players', lastmod: '2026-09-22' },
    { path: '/players/teams', lastmod: '2026-09-22' },
    { path: '/players/meng-fanrui', lastmod: '2026-09-20' },
    { path: '/players/yin-sheng', lastmod: '2026-09-22' },
    { path: '/players/lone', lastmod: undefined },
    { path: '/players/teams/zhejiang', lastmod: '2026-09-22' },
  ]);
  assert.equal(teamsOf([NO_TEAM]).length, 0);
});

test('the reference file is read from dist, and a missing one reads as empty', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mistboard-players-ref-'));
  assert.deepEqual(await readPlayerReference(dir), EMPTY_PLAYER_REFERENCE);
  const other = await mkdtemp(join(tmpdir(), 'mistboard-players-ref-'));
  await writeFile(join(other, 'players-reference.json'), JSON.stringify(REFERENCE), 'utf-8');
  assert.deepEqual(await readPlayerReference(other), REFERENCE);
  const broken = await mkdtemp(join(tmpdir(), 'mistboard-players-ref-'));
  await writeFile(join(broken, 'players-reference.json'), '{nope', 'utf-8');
  assert.deepEqual(await readPlayerReference(broken), EMPTY_PLAYER_REFERENCE);
});

test('a card for a player with no games and no team leads with the last rating, never "0 games"', () => {
  const unrelayed = { ...NO_TEAM, name: '尹昇', games: 0, wins: 0, draws: 0, losses: 0 };
  assert.equal(
    playerCardContent(unrelayed, [], REFERENCE).subtitle,
    'CXA rating 2,510 · #40 (2023)',
  );
  assert.equal(playerCardContent(unrelayed, [], EMPTY_PLAYER_REFERENCE).subtitle, 'Xiangqi player');
});

test('a player the match-fixing rulings named carries the ruling in the description', () => {
  const withRuling = {
    ...REFERENCE,
    sanctions: {
      孟繁睿:
        'Banned for 6 months by the Chinese Xiangqi Association in the 2024 to 2026 match-fixing case.',
    },
  };
  assert.match(
    playerDescription(MENG, withRuling),
    / Banned for 6 months by the Chinese Xiangqi Association in the 2024 to 2026 match-fixing case\.$/,
  );
  assert.doesNotMatch(playerDescription(MENG, REFERENCE), /match-fixing/);
});

test('person names select a page script and keep the non-Chinese own form', () => {
  const person = { name: '赵奕帆', nameOwn: '趙奕帆', nameEn: 'Chao Yi-fan' };
  assert.equal(bothScripts(person, 'zh-Hans'), '赵奕帆');
  assert.equal(bothScripts(person, 'zh-Hant'), '趙奕帆');
  assert.equal(bothScripts(person), 'Chao Yi-fan (趙奕帆)');
});

// The longest team and player names on the 2026-12-08 prod crawl, 143 and
// 109 wide as titles (#1351).
test('a long team or player title drops the Chinese name, then its parenthetical', () => {
  const xinjiang = {
    name: '新疆生产建设兵团文化体育广电和旅游局',
    nameEn: 'Xinjiang Production and Construction Corps Culture, Sports and Tourism Bureau',
  };
  const cases: Array<[string, string]> = [
    [
      teamPageTitle(xinjiang),
      'Xinjiang Production and Construction Corps… · Xiangqi team · Mistboard',
    ],
    [
      teamPageTitle({
        name: '重庆市棋牌运动管理中心（重庆星源玻璃队）',
        nameEn: 'Chongqing Board Games Centre (Chongqing Xingyuan Glass Team)',
      }),
      'Chongqing Board Games Centre · Xiangqi team · Mistboard',
    ],
    [
      teamPageTitle({
        name: '广东东湖棋院祥云队',
        nameEn: 'Guangdong Donghu Chess Academy Xiangyun Team',
      }),
      'Guangdong Donghu Chess Academy Xiangyun · Xiangqi team · Mistboard',
    ],
    [
      teamPageTitle({ name: '浙江', nameEn: 'Zhejiang' }),
      'Zhejiang (浙江) · Xiangqi team · Mistboard',
    ],
    [
      playerPageTitle({
        name: '科扎亚·阿布·贾乌德 Kozhaya Abou Jaoude',
        nameEn: 'Kezhaya Abu Jiawude Kozhaya Abou Jaoude',
      }),
      'Kezhaya Abu Jiawude Kozhaya Abou Jaoude · Xiangqi player · Mistboard',
    ],
    [
      playerPageTitle({ name: '孟繁睿', nameEn: 'Meng Fanrui' }),
      'Meng Fanrui (孟繁睿) · Xiangqi player · Mistboard',
    ],
  ];
  for (const [title, expected] of cases) {
    assert.equal(title, expected);
    assert.ok(seoTextLength(title) <= SEO_TITLE_MAX, title);
  }
  // Planted failure: the untrimmed title is far over the ceiling.
  assert.ok(
    seoTextLength(`${xinjiang.nameEn} (${xinjiang.name}) · Xiangqi team · Mistboard`) >
      SEO_TITLE_MAX,
  );
});

// #1347: the index used to be rebuilt inside the request whenever a 60 s TTL
// lapsed (18-46 s on prod), and a failed read emptied it. Only the first read
// may wait; after that the last good index comes back at once.
test('player index: a stale read returns the last index while the refresh is pending, and a failed refresh keeps it', async () => {
  let clock = 0;
  let loads = 0;
  const refresh: { release?: (players: XiangqiPlayerRecord[]) => void } = {};
  let fail = false;
  const first = [player({})];
  const second = [player({}), player({ slug: 'new-player', name: '新人', nameEn: 'New Player' })];
  const read = playerIndexCache(
    () => {
      loads += 1;
      if (fail) return Promise.reject(new Error('db down'));
      if (loads === 1) return Promise.resolve(first);
      return new Promise<XiangqiPlayerRecord[]>((resolve) => {
        refresh.release = resolve;
      });
    },
    () => clock,
  );
  assert.equal(await read(), first);
  assert.equal(loads, 1);

  // Past the fresh window: the old index comes back without waiting on the
  // refresh, which is still pending, and a second read joins that refresh.
  clock = PLAYERS_FRESH_MS + 1;
  const pending = Symbol('pending');
  const stale = await Promise.race([
    read(),
    new Promise<symbol>((resolve) => setImmediate(() => resolve(pending))),
  ]);
  assert.equal(stale, first);
  assert.equal(await read(), first);
  assert.equal(loads, 2, 'one refresh, not one per read');
  assert.ok(refresh.release, 'the refresh is running');
  refresh.release(second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await read(), second);

  // Hours later a refresh fails: the reader still gets the last good index,
  // not an error and not an empty list.
  clock += 10 * 60 * 60_000;
  fail = true;
  assert.equal(await read(), second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(loads, 3);
  assert.equal(await read(), second, 'a failed refresh does not wipe the index');
  assert.equal(loads, 4, 'and the next read retries it');
});
