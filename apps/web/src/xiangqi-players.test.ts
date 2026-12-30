import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureLocaleCatalog } from './i18n/catalog.js';
import {
  currentSeason,
  displayName,
  indexFilterFromSearch,
  indexSearchFromFilter,
  latestPoints,
  matchesFilter,
  matchesQuery,
  mountXiangqiPlayer,
  mountXiangqiPlayersIndex,
  mountXiangqiTeam,
  mountXiangqiTeamsIndex,
  playerGroup,
  playerTitle,
  recordText,
  scorePercent,
  sortPlayers,
  sortTeams,
  teamKey,
  teamStrength,
  teamsOf,
} from './xiangqi-players.js';

function player(input: {
  name: string;
  nameEn?: string | null;
  games: number;
  wins?: number;
  draws?: number;
}) {
  const wins = input.wins ?? 0;
  const draws = input.draws ?? 0;
  return {
    slug: (input.nameEn ?? input.name).toLowerCase().replace(/\s+/g, '-'),
    name: input.name,
    nameEn: input.nameEn ?? null,
    federation: null,
    federationEn: null,
    games: input.games,
    wins,
    draws,
    losses: input.games - wins - draws,
    events: [],
    firstPlayedOn: null,
    lastPlayedOn: null,
  };
}

describe('player pages', () => {
  it.each([
    ['en', 'Puzzles from this player'],
    ['zh-Hans', '这位棋手的习题'],
    ['zh-Hant', '這位棋手的習題'],
  ] as const)('links to player-scoped training in %s', async (locale, label) => {
    await ensureLocaleCatalog(locale);
    const previousPath = window.location.pathname;
    window.history.replaceState(
      null,
      '',
      locale === 'en' ? '/' : `/${locale.toLowerCase()}/players`,
    );
    const fixture = { ...player({ name: 'Fixture Player', games: 2 }), puzzleCount: 1 };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ player: fixture, boards: [] }))),
    );
    try {
      const root = document.createElement('div');
      await mountXiangqiPlayer(root, fixture.slug);
      const link = root.querySelector<HTMLAnchorElement>(
        '.xqp-header-actions a[href="/puzzles?player=fixture-player"]',
      );
      expect(link?.textContent).toBe(label);
      expect(link?.classList.contains('xqb-link')).toBe(true);
    } finally {
      window.history.replaceState(null, '', previousPath);
      vi.unstubAllGlobals();
    }
  });

  it('omits player training when the server reports zero puzzles without fetching puzzles', async () => {
    const fixture = { ...player({ name: 'Fixture Player', games: 2 }), puzzleCount: 0 };
    const fetcher = vi.fn(
      async () => new Response(JSON.stringify({ player: fixture, boards: [] })),
    );
    vi.stubGlobal('fetch', fetcher);
    try {
      const root = document.createElement('div');
      await mountXiangqiPlayer(root, fixture.slug);
      expect(root.querySelector('a[href="/puzzles?player=fixture-player"]')).toBeNull();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith('/api/xiangqi/players/fixture-player');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows both scripts of a name, once', () => {
    expect(displayName({ name: '尹昇', nameEn: 'Yin Sheng' })).toBe('Yin Sheng 尹昇');
    expect(displayName({ name: '尹昇', nameEn: null })).toBe('尹昇');
    expect(displayName({ name: 'Red Master', nameEn: 'Red Master' })).toBe('Red Master');
  });

  it('scores a win as one and a draw as a half', () => {
    expect(recordText({ wins: 11, draws: 20, losses: 0 })).toBe('11-20-0');
    expect(scorePercent({ games: 31, wins: 11, draws: 20 })).toBe(68);
    expect(scorePercent({ games: 0, wins: 0, draws: 0 })).toBe(0);
  });

  it('sorts by games, by score, or by name', () => {
    const players = [
      player({ name: '甲', nameEn: 'Jia', games: 10, wins: 2, draws: 8 }),
      player({ name: '乙', nameEn: 'Yi', games: 4, wins: 4 }),
      player({ name: '丙', nameEn: 'Bing', games: 10, wins: 5, draws: 5 }),
    ];
    expect(sortPlayers(players, 'games').map((p) => p.slug)).toEqual(['bing', 'jia', 'yi']);
    expect(sortPlayers(players, 'score').map((p) => p.slug)).toEqual(['yi', 'bing', 'jia']);
    expect(sortPlayers(players, 'name').map((p) => p.slug)).toEqual(['bing', 'jia', 'yi']);
  });

  it('matches a search in either script or by team', () => {
    const p = {
      ...player({ name: '尹昇', nameEn: 'Yin Sheng', games: 1 }),
      federationEn: 'Zhejiang',
    };
    expect(matchesQuery(p, 'yin')).toBe(true);
    expect(matchesQuery(p, '昇')).toBe(true);
    expect(matchesQuery(p, 'zhe')).toBe(true);
    expect(matchesQuery(p, 'wang')).toBe(false);
    expect(matchesQuery(p, '  ')).toBe(true);
  });

  it('titles a player from the authored profile, else the last official list', () => {
    expect(playerTitle({ slug: 'yin-sheng', name: '尹昇' })).toBe('NM');
    expect(playerTitle({ slug: 'he-wenzhe', name: '何文哲' })).toBe('NM');
    // A life ban hides the tag: the ruling may have revoked the grade.
    expect(playerTitle({ slug: 'wang-tianyi', name: '王天一' })).toBe(null);
    expect(playerTitle({ slug: 'nobody', name: '无名' })).toBe(null);
  });

  it('leads with the CXA points list, then the last rating, then games', () => {
    expect(latestPoints('孟繁睿')).toEqual({ points: 3105, rank: 1 });
    expect(latestPoints('无名')).toBe(null);
    const players = [
      player({ name: '无名', nameEn: 'Nobody', games: 40 }),
      player({ name: '王天一', nameEn: 'Wang Tianyi', games: 2 }),
      player({ name: '孟辰', nameEn: 'Meng Chen', games: 5 }),
      player({ name: '孟繁睿', nameEn: 'Meng Fanrui', games: 3 }),
    ];
    // Points first; a player off the points list falls to the rating, then games.
    expect(sortPlayers(players, 'points')[0]?.name).toBe('孟繁睿');
    expect(sortPlayers(players, 'points')[1]?.name).toBe('孟辰');
    expect(sortPlayers(players, 'points').at(-1)?.name).toBe('无名');
    // The women's list is its own ranking: its leader (2775) sorts after the
    // men's list, not between two men with fewer points.
    const mixed = [
      player({ name: '李沁', nameEn: 'Li Qin', games: 0 }),
      player({ name: '曹岩磊', nameEn: 'Cao Yanlei', games: 30 }),
    ];
    expect(sortPlayers(mixed, 'points').map((p) => p.name)).toEqual(['曹岩磊', '李沁']);
    expect(sortPlayers(players, 'rating')[0]?.name).toBe('王天一');
  });

  it('groups players into teams by their latest team, keyed by the English name', () => {
    const on = (name: string, federation: string, federationEn: string | null, games: number) => ({
      ...player({ name, games, wins: games }),
      federation,
      federationEn,
    });
    const players = [
      on('孟繁睿', '河北队', 'Hebei Team', 10),
      on('孟辰', '上海队', 'Shanghai Team', 4),
      on('甲', '河北队', 'Hebei Team', 6),
      on('乙', '某队', null, 1),
      { ...player({ name: '丙', games: 2 }) },
    ];
    expect(teamKey({ federation: '河北队', federationEn: 'Hebei Team' })).toBe('hebei');
    expect(teamKey({ federation: '某队', federationEn: null })).toBe('某队');
    expect(teamKey({ federation: null, federationEn: null })).toBe(null);
    const teams = teamsOf(players);
    expect(teams.map((t) => t.key)).toEqual(['hebei', 'shanghai-team', '某队']);
    const hebei = teams[0]!;
    expect(hebei.players.map((p) => p.name)).toEqual(['孟繁睿', '甲']);
    expect(hebei.games).toBe(16);
    // Only 孟繁睿 is on the points list; the rest add nothing.
    expect(teamStrength(hebei)).toBe(3105);
    expect(teamStrength({ players: [players[0]!, players[1]!] })).toBe(3105 + 2980);
    expect(teamStrength(teams[2]!)).toBe(null);
    expect(sortTeams(teams, 'players').map((t) => t.key)[0]).toBe('hebei');
    expect(sortTeams(teams, 'strength').map((t) => t.key)).toEqual([
      'hebei',
      'shanghai-team',
      '某队',
    ]);
  });

  // #458: one club was a team page per name its events printed.
  it('lists a club once under every name its events print, and finds it by any of them', async () => {
    const on = (name: string, federation: string, federationEn: string) => ({
      ...player({ name, games: 2, wins: 1 }),
      federation,
      federationEn,
    });
    const players = [
      on('甲', '河北', 'Hebei'),
      on('乙', '河北队', 'Hebei Team'),
      on('丙', '河北省体育局棋牌运动中心', 'Hebei Sports Bureau Board Games Centre'),
      on('丁', '上海金外滩象棋队', 'Shanghai Jinwaitan Xiangqi Team'),
      on('戊', '上海', 'Shanghai'),
    ];
    expect(teamsOf(players, 'en').map((t) => [t.nameEn, t.players.length, t.games])).toEqual([
      ['Hebei', 3, 6],
      ['Shanghai Jinwaitan Xiangqi Team', 1, 2],
      ['Shanghai', 1, 2],
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ players }))),
    );
    try {
      const index = document.createElement('div');
      await mountXiangqiTeamsIndex(index);
      const search = index.querySelector<HTMLInputElement>('.xqp-search')!;
      search.value = 'sports bureau';
      search.dispatchEvent(new Event('input'));
      expect(
        [...index.querySelectorAll('.xqp-row .xqp-name-link')].map((a) => a.textContent),
      ).toEqual(['Hebei']);

      // An old link opens the merged team under its one URL.
      window.history.replaceState(null, '', '/players/teams/hebei-team');
      const team = document.createElement('div');
      await mountXiangqiTeam(team, 'hebei-team');
      expect(team.querySelectorAll('.xqp-row')).toHaveLength(3);
      expect(window.location.pathname).toBe('/players/teams/hebei');
    } finally {
      window.history.replaceState(null, '', '/');
      vi.unstubAllGlobals();
    }
  });

  // #605: one Taiwan team whatever federation name the source printed, named
  // by locale, and a Taiwan player's name in the characters they write.
  it('puts every Taiwan federation name on one team, named by locale', () => {
    const on = (name: string, federation: string, federationEn: string) => ({
      ...player({ name, games: 2, wins: 1 }),
      federation,
      federationEn,
    });
    const players = [
      on('赵奕帆', '台湾', 'Taiwan'),
      on('洪旭增', '中华台北', 'Chinese Taipei'),
      on('林友轩', '中国台北', 'Chinese Taipei'),
      on('孟繁睿', '河北队', 'Hebei Team'),
    ];
    const en = teamsOf(players, 'en');
    expect(en.map((t) => [t.key, t.players.length])).toEqual([
      ['taiwan', 3],
      ['hebei', 1],
    ]);
    expect(en[0]).toMatchObject({ name: '台灣', nameEn: 'Taiwan', games: 6 });
    expect(teamsOf(players, 'zh-Hant')[0]?.name).toBe('台灣');
    expect(teamsOf(players, 'zh-Hans')[0]?.name).toBe('中华台北');
    expect(teamKey({ federation: '中华台北', federationEn: 'Chinese Taipei' })).toBe('taiwan');
  });

  it('names a Taiwan player in traditional characters', () => {
    const chao = {
      ...player({ name: '赵奕帆', nameEn: 'Chao Yi-fan', games: 1 }),
      nameOwn: '趙奕帆',
    };
    expect(displayName(chao)).toBe('Chao Yi-fan 趙奕帆');
    expect(displayName({ name: '赵奕帆', nameEn: null, nameOwn: '趙奕帆' })).toBe('趙奕帆');
    expect(matchesQuery(chao, '趙')).toBe(true);
    expect(matchesQuery(chao, '赵')).toBe(true);
  });

  it('reads the CXA points under the CXA spelling of a name', () => {
    // The points list prints 粱妍婷; the archive prints 梁妍婷.
    expect(latestPoints('梁妍婷')).toEqual({ points: 1198, rank: 7 });
  });

  it('files a player as men or women from the list, else from the events', () => {
    const event = (tourSlug: string, tourName: string) => ({ tourSlug, tourName });
    expect(playerGroup({ name: '孟繁睿', events: [] })).toBe('men');
    expect(
      playerGroup({
        name: '某人',
        events: [event('2026-womens-xiangqi-team-championship', '2026年全国象棋女子团体赛')],
      }),
    ).toBe('women');
    expect(
      playerGroup({ name: '某人', events: [event('2026-xiangqi-league', '全国象棋男子甲级联赛')] }),
    ).toBe('men');
    expect(playerGroup({ name: '某人', events: [event('2026-shanghai-cup', '上海杯')] })).toBe(
      null,
    );
  });

  it('filters the index by title, list and season, and keeps it in the URL', () => {
    const meng = {
      ...player({ name: '孟繁睿', nameEn: 'Meng Fanrui', games: 4 }),
      federation: '河北队',
      federationEn: 'Hebei Team',
      lastPlayedOn: '2026-09-18',
    };
    const listed = {
      ...player({ name: '何文哲', nameEn: 'He Wenzhe', games: 0 }),
      cxaOnly: true,
    };
    expect(currentSeason([meng, listed])).toBe('2026');
    expect(matchesFilter(listed, { title: 'NM' })).toBe(true);
    // His grade is listed only by an aggregator, so he carries no tag
    // (players/player-title.ts) and reads as untitled.
    expect(matchesFilter(meng, { title: 'NM' })).toBe(false);
    expect(matchesFilter(meng, { title: 'GM' })).toBe(false);
    expect(matchesFilter(meng, { title: 'none', group: 'men' })).toBe(true);
    expect(matchesFilter(meng, { group: 'women' })).toBe(false);
    expect(matchesFilter(meng, { season: '2026' })).toBe(true);
    expect(matchesFilter(listed, { season: '2026' })).toBe(false);
    const search = indexSearchFromFilter({
      title: 'NM',
      group: 'women',
      season: '2026',
    });
    expect(search).toBe('?title=NM&list=women&active=2026');
    expect(indexFilterFromSearch(search)).toEqual({
      title: 'NM',
      group: 'women',
      season: '2026',
    });
    expect(indexFilterFromSearch('?title=IM')).toEqual({ title: 'IM' });
    expect(indexFilterFromSearch('?title=CM&list=other&active=soon')).toEqual({});
  });

  it('sorts a player with no games below every scored player', () => {
    const listed = {
      ...player({ name: '何文哲', nameEn: 'He Wenzhe', games: 0 }),
      cxaOnly: true,
    };
    const loser = player({ name: '乙', nameEn: 'Yi', games: 2 });
    expect(sortPlayers([listed, loser], 'score').map((p) => p.name)).toEqual(['乙', '何文哲']);
  });
});

describe('rights note', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const RIGHTS_TEXT = 'Corrections or rights requests: contact us.';

  const zhejiang = {
    ...player({ name: '尹昇', nameEn: 'Yin Sheng', games: 0 }),
    federation: '浙江',
    federationEn: 'Zhejiang',
  };

  function stubPlayersApi(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        const body = url.endsWith('/api/xiangqi/players')
          ? { players: [zhejiang] }
          : { player: zhejiang, boards: [] };
        return { ok: true, status: 200, json: async () => body } as Response;
      }),
    );
  }

  function note(root: HTMLElement): HTMLElement {
    const notes = root.querySelectorAll<HTMLElement>('.xqb-rights-note');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toBe(RIGHTS_TEXT);
    expect(notes[0]?.querySelector('a')?.textContent).toBe('contact us');
    return notes[0]!;
  }

  it('ends a player page with a contact link about that player page', async () => {
    stubPlayersApi();
    const root = document.createElement('div');
    await mountXiangqiPlayer(root, 'yin-sheng');
    expect(note(root).querySelector('a')?.getAttribute('href')).toBe(
      '/contact?about=%2Fplayers%2Fyin-sheng',
    );
    // At the foot of the page's column, after every section.
    expect(root.querySelector('.xqp-column')?.lastElementChild?.className).toBe('xqb-rights-note');
  });

  it('ends a team page with a contact link about that team page', async () => {
    stubPlayersApi();
    const key = teamKey(zhejiang);
    if (!key) throw new Error('fixture has no team key');
    const root = document.createElement('div');
    await mountXiangqiTeam(root, key);
    expect(note(root).querySelector('a')?.getAttribute('href')).toBe(
      `/contact?about=${encodeURIComponent(`/players/teams/${key}`)}`,
    );
  });

  it('leaves the players and teams indexes without one', async () => {
    stubPlayersApi();
    const players = document.createElement('div');
    await mountXiangqiPlayersIndex(players);
    expect(players.querySelector('.xqp-board')).not.toBeNull();
    expect(players.querySelector('.xqb-rights-note')).toBeNull();

    const teams = document.createElement('div');
    await mountXiangqiTeamsIndex(teams);
    expect(teams.querySelector('.xqp-board')).not.toBeNull();
    expect(teams.querySelector('.xqb-rights-note')).toBeNull();
  });
});

describe('professional player locale fixtures', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
    window.localStorage?.clear();
  });

  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    'renders players, teams, records and filters in %s',
    async (locale) => {
      const english = locale === 'en';
      window.history.replaceState(null, '', `${english ? '' : `/${locale.toLowerCase()}`}/players`);
      const chao = {
        ...player({ name: '赵奕帆', nameEn: 'Chao Yi-fan', games: 1, wins: 1 }),
        nameOwn: '趙奕帆',
        federation: '台湾',
        federationEn: 'Taiwan',
        events: [
          {
            tourSlug: 'test',
            tourName: '测试杯',
            tourNameEn: 'Test Cup',
            level: 'A',
            games: 1,
            wins: 1,
            draws: 0,
            losses: 0,
            firstPlayedOn: '2026-10-01',
            lastPlayedOn: '2026-10-02',
          },
        ],
        firstPlayedOn: '2026-10-01',
        lastPlayedOn: '2026-10-02',
      };
      const missing = { ...player({ name: '无名', nameEn: ' ', games: 0 }), nameOwn: '無名' };
      const board = {
        boardId: 'test-b1',
        tourSlug: 'test',
        tourName: '测试杯',
        tourNameEn: 'Test Cup',
        roundId: 'r1',
        roundName: '第1轮',
        roundNameEn: 'Round 1',
        playedOn: '2026-10-01',
        colour: 'red',
        opponent: { name: '无名', nameEn: null, slug: null },
        result: '1-0',
        outcome: 'win',
        plyCount: 2,
        sourceUrl: null,
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => ({
          ok: true,
          status: 200,
          json: async () =>
            String(input).endsWith('/players')
              ? { players: [chao, missing] }
              : { player: chao, boards: [board] },
        })),
      );
      const root = document.createElement('div');
      await mountXiangqiPlayersIndex(root);
      expect(root.querySelector('h1')?.textContent).toBe(english ? 'Xiangqi players' : '象棋棋手');
      expect(root.querySelector('.xqp-name-link')?.textContent).toContain(
        english ? 'Chao Yi-fan 趙奕帆' : locale === 'zh-Hans' ? '赵奕帆' : '趙奕帆',
      );
      // English falls back to the own-script form; a Chinese page keeps the stored name (#918).
      expect(root.textContent).toContain(english ? '無名' : '无名');
      const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
      search.value = '趙';
      search.dispatchEvent(new Event('input'));
      expect(root.querySelectorAll('.xqp-row')).toHaveLength(1);
      expect(root.querySelector('.xqp-filter-count')?.textContent).toBe(
        english ? '1 player' : '1 位棋手',
      );
      await mountXiangqiTeam(root, 'taiwan');
      expect(root.querySelector('h1')?.textContent).toBe(
        english ? 'Taiwan' : locale === 'zh-Hans' ? '中华台北' : '台灣',
      );
      expect(root.querySelector('.xqp-team-meta')?.textContent).toContain(
        english ? '1 game' : '1 局',
      );
      await mountXiangqiTeamsIndex(root);
      expect(root.querySelector('h1')?.textContent).toBe(
        english ? 'Xiangqi teams' : locale === 'zh-Hans' ? '象棋队伍' : '象棋隊伍',
      );
      await mountXiangqiPlayer(root, chao.slug);
      expect(root.querySelector('.xqp-h1')?.textContent).toContain(
        english ? 'Chao Yi-fan 趙奕帆' : locale === 'zh-Hans' ? '赵奕帆' : '趙奕帆',
      );
      expect(root.querySelector('.xqp-who')?.textContent).toContain(
        english ? 'Chao Yi-fan' : locale === 'zh-Hans' ? '赵奕帆' : '趙奕帆',
      );
      expect(root.querySelector('.xqp-game-meta')?.textContent).toContain(
        english ? 'Test Cup' : '测试杯',
      );
      expect(root.querySelector('.xqp-colour')?.textContent).toBe(
        english ? 'red' : locale === 'zh-Hans' ? '红方' : '紅方',
      );
      expect(root.querySelector('.xqp-event-record')?.textContent).toContain(
        english ? '1 game' : '1 局',
      );
      expect(root.querySelector('.xqp-filters')?.textContent).toContain(
        english ? 'Any opponent' : locale === 'zh-Hans' ? '所有对手' : '所有對手',
      );
    },
  );
});

it('uses the page script while rejecting planted wrong surname forms (#918)', () => {
  for (const [name, hant, wrong] of [
    ['党斐', '党斐', '黨斐'],
    ['于幼华', '于幼華', '於幼華'],
    ['孙勇征', '孫勇征', '孫勇徵'],
    ['赵奕帆', '趙奕帆', '趙奕帆'],
  ]) {
    const p = { ...player({ name: name!, games: 1 }), nameOwn: wrong! };
    expect(displayName(p, 'zh-Hant')).toBe(hant);
    expect(displayName(p, 'zh-Hans')).toBe(name);
    expect(matchesQuery(p, hant!)).toBe(true);
    expect(p.name).toBe(name);
  }
});
