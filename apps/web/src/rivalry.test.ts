import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { hasAppTranslation, type I18nKey, loadAppI18nDomains, t } from './i18n/catalog.js';
import { EN_COMMUNITY } from './i18n/catalogs/community.js';
import { hydrateProfileRivalry } from './profile-header.js';
import {
  buildRivalryPage,
  mountRivalry,
  type Rivalry,
  type RivalryGame,
  type RivalryPlayer,
  rivalryChartPoints,
  rivalryHeadlineText,
  rivalryHref,
  rivalryViewerLine,
} from './rivalry.js';
import { rivalryEntryFrom } from './rivalry-link.js';

const { trackRivalryViewedMock } = vi.hoisted(() => ({ trackRivalryViewedMock: vi.fn() }));
vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  trackRivalryViewed: trackRivalryViewedMock,
}));

beforeAll(async () => {
  await loadAppI18nDomains();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function game(i: number, outcome: RivalryGame['outcome'], variant = 'xiangqi'): RivalryGame {
  return {
    roomId: `xq_${i}`,
    variant,
    timeClass: 'blitz',
    outcome,
    endedAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
    plies: 40 + i,
    aSeat: i % 2 ? 'white' : 'black',
    reviewUrl: `/xiangqi/game/xq_${i}`,
    accuracy: null,
  };
}

function rivalry(outcomes: RivalryGame['outcome'][], extra: Partial<Rivalry> = {}): Rivalry {
  const oldest = outcomes.map((outcome, i) => game(i, outcome));
  let diff = 0;
  const series = oldest.map((g) => {
    if (g.outcome === 'a') diff += 1;
    if (g.outcome === 'b') diff -= 1;
    return { endedAt: g.endedAt, diff };
  });
  const score = {
    a: outcomes.filter((o) => o === 'a').length,
    b: outcomes.filter((o) => o === 'b').length,
    draws: outcomes.filter((o) => o === 'draw').length,
    total: outcomes.length,
  };
  return {
    players: [
      { handle: 'ana', displayName: 'Ana', title: null, flair: null },
      { handle: 'bo', displayName: 'Bo', title: null, flair: null },
    ],
    viewerSide: null,
    score,
    firstGameAt: oldest[0]?.endedAt ?? null,
    lastGameAt: oldest.at(-1)?.endedAt ?? null,
    games: [...oldest].reverse(),
    series,
    byVariant: [],
    byClock: [],
    openings: [],
    firstMistake: null,
    moments: [],
    topGames: [],
    milestones: {
      games: outcomes.length,
      variants: 1,
      firstGameAt: oldest[0]?.endedAt ?? null,
      longestStreak: { a: 1, b: 1 },
      currentStreak: null,
      marks: [],
    },
    headline: null,
    ...extra,
  };
}

describe('rivalry page', () => {
  it('shows the empty state and nothing else when they have no game', () => {
    const page = buildRivalryPage(rivalry([]), 'en');
    expect(page.querySelector('.rivalry-empty')?.textContent).toContain(
      t('rivalry.noGames', {}, 'en'),
    );
    expect(page.querySelector('.rivalry-chart')).toBeNull();
    expect(page.querySelector('.rivalry-cards')).toBeNull();
    expect(page.querySelector('.rivalry-games')).toBeNull();
    expect(page.querySelector('.rivalry-score-line')?.textContent).toBe('0:0');
  });

  it('under five games keeps the score, chart and list and says when cards come', () => {
    const page = buildRivalryPage(rivalry(['a', 'b', 'a']), 'en');
    expect(page.querySelector('.rivalry-small')?.textContent).toBe(
      t('rivalry.smallSample', {}, 'en'),
    );
    expect(page.querySelector('.rivalry-chart svg polyline')).not.toBeNull();
    expect(page.querySelector('.rivalry-cards')).toBeNull();
    expect(page.querySelectorAll('.rivalry-game')).toHaveLength(3);
    expect(page.querySelector('.rivalry-since')?.textContent).toContain('3 games since');
  });

  it('lays out every card, moment and list the read carries', () => {
    const outcomes: RivalryGame['outcome'][] = [];
    for (let i = 0; i < 14; i += 1) outcomes.push(i % 3 === 0 ? 'b' : i % 5 === 0 ? 'draw' : 'a');
    const base = rivalry(outcomes);
    const data = rivalry(outcomes, {
      byVariant: [{ key: 'xiangqi', ...base.score }],
      byClock: [{ key: 'blitz', ...base.score }],
      openings: [{ opening: 'central-cannon', red: 'a', a: 4, b: 1, draws: 0, total: 5 }],
      firstMistake: { games: 6, a: 18.4, b: null, aClean: 1, bClean: 6 },
      moments: [
        {
          kind: 'swing',
          roomId: 'xq_3',
          variant: 'xiangqi',
          endedAt: base.games[0]!.endedAt,
          outcome: 'a',
          aSeat: 'white',
          ply: 21,
          move: 11,
          by: 'a',
          value: 640,
          reviewUrl: '/xiangqi/game/xq_3?ply=21',
          board: null,
        },
        {
          kind: 'longest',
          roomId: 'xq_9',
          variant: 'xiangqi',
          endedAt: base.games[0]!.endedAt,
          outcome: 'draw',
          aSeat: 'black',
          ply: 180,
          move: 90,
          by: null,
          value: null,
          reviewUrl: '/xiangqi/game/xq_9',
          board: null,
        },
      ],
      topGames: [
        {
          roomId: 'xq_4',
          variant: 'xiangqi',
          endedAt: base.games[0]!.endedAt,
          outcome: 'a',
          accuracy: { a: 91.2, b: 88.6 },
          reviewUrl: '/xiangqi/game/xq_4',
        },
      ],
      headline: { kind: 'lead', who: 'a', margin: 3 },
    });
    const page = buildRivalryPage(data, 'en');
    expect(page.querySelector('.rivalry-small')).toBeNull();
    const cardTitles = [...page.querySelectorAll('.rivalry-card-title')].map((n) => n.textContent);
    expect(cardTitles).toEqual([
      t('rivalry.cardOpenings', {}, 'en'),
      t('rivalry.cardFirstMistake', {}, 'en'),
      t('rivalry.cardClock', {}, 'en'),
      t('rivalry.cardVariant', {}, 'en'),
    ]);
    expect(page.textContent).toContain('Central Cannon, Ana on red');
    expect(page.textContent).toContain('Move 18 on average');
    expect(page.textContent).toContain('No mistakes found');
    const moments = [...page.querySelectorAll<HTMLAnchorElement>('a.rivalry-moment')];
    expect(moments.map((m) => m.getAttribute('href'))).toEqual([
      '/xiangqi/game/xq_3?ply=21',
      '/xiangqi/game/xq_9',
    ]);
    expect(moments[0]!.textContent).toContain(
      'Ana let 640 points of winning chances slip on move 11.',
    );
    expect(page.querySelector('.rivalry-top-game-acc')?.textContent).toBe('91% / 89%');
    expect(page.querySelector('.rivalry-headline')?.textContent).toBe('Ana leads by 3.');
    // Twelve rows show; the rest wait behind the button.
    const rows = [...page.querySelectorAll<HTMLElement>('.rivalry-game')];
    expect(rows).toHaveLength(14);
    expect(rows.filter((row) => !row.hidden)).toHaveLength(12);
    page.querySelector<HTMLButtonElement>('.rivalry-more')!.click();
    expect(rows.filter((row) => !row.hidden)).toHaveLength(14);
  });

  it('offers Challenge only to one of the two players', () => {
    const neutral = buildRivalryPage(rivalry(['a']), 'en');
    expect(neutral.querySelector('.rivalry-btn-primary')).toBeNull();
    expect(neutral.querySelector('.rivalry-btn')?.textContent).toBe(t('rivalry.share', {}, 'en'));
    const mine = buildRivalryPage(rivalry(['a'], { viewerSide: 'b' }), 'en');
    expect(mine.querySelector('.rivalry-btn-primary')?.textContent).toBe(
      t('challenge.button', {}, 'en'),
    );
    expect(mine.querySelector('.rivalry-player-b .rivalry-you')).not.toBeNull();
  });
});

describe('rivalry copy', () => {
  it('speaks in the viewer voice when the viewer is one of the two', () => {
    const base = rivalry(['a', 'a', 'b']);
    const split = { kind: 'clock-split', slow: 'a', fast: 'b' } as const;
    expect(rivalryHeadlineText({ ...base, headline: split }, 'en')).toBe(
      'Ana wins the long games. Bo wins the fast ones.',
    );
    expect(rivalryHeadlineText({ ...base, headline: split, viewerSide: 'a' }, 'en')).toBe(
      'You win the long games. Bo wins the fast ones.',
    );
    expect(rivalryHeadlineText({ ...base, headline: split, viewerSide: 'b' }, 'en')).toBe(
      'You win the fast games. Ana wins the long ones.',
    );
    expect(
      rivalryHeadlineText(
        { ...base, headline: { kind: 'streak', who: 'b', length: 4 }, viewerSide: 'a' },
        'en',
      ),
    ).toBe('Bo has won the last 4 games.');
    expect(rivalryHeadlineText({ ...base, headline: null }, 'en')).toBeNull();
  });

  it('reads the score from the viewer side', () => {
    const base = rivalry(['a', 'a', 'b', 'draw']);
    expect(rivalryViewerLine({ ...base, viewerSide: 'a' }, 'en')).toBe('You lead Bo 2 : 1');
    expect(rivalryViewerLine({ ...base, viewerSide: 'b' }, 'en')).toBe('You trail Ana 1 : 2');
    expect(rivalryViewerLine({ ...base, viewerSide: null }, 'en')).toBeNull();
    expect(rivalryViewerLine({ ...rivalry([]), viewerSide: 'a' }, 'en')).toBeNull();
    expect(rivalryViewerLine({ ...rivalry(['a', 'b']), viewerSide: 'a' }, 'en')).toBe(
      'You and Bo are level 1 : 1',
    );
  });

  it('starts the running score at level and scales to the widest lead', () => {
    const { points, aPeak, bPeak, zeroY } = rivalryChartPoints([
      { diff: 1 },
      { diff: 2 },
      { diff: -1 },
    ]);
    expect(points).toHaveLength(4);
    expect(points[0]).toEqual([0, zeroY]);
    expect(aPeak).toBe(2);
    expect(bPeak).toBe(1);
    expect(points[2]![1]).toBeLessThan(zeroY);
    expect(points[3]![1]).toBeGreaterThan(zeroY);
  });

  it('scales each side to its own peak, so a side that barely led takes little room', () => {
    const { points, zeroY } = rivalryChartPoints([{ diff: -1 }, { diff: 2 }, { diff: 4 }]);
    // 160 high, 8 padding: lead +4 at the top edge, -1 at the bottom edge.
    expect(Math.min(...points.map(([, y]) => y))).toBe(8);
    expect(Math.max(...points.map(([, y]) => y))).toBe(152);
    // Four fifths of the height sits above the zero line.
    expect(zeroY).toBeCloseTo(8 + (144 * 4) / 5, 1);
  });

  it('gives a side that never led no room and no label', () => {
    const { bPeak, zeroY } = rivalryChartPoints([{ diff: 1 }, { diff: 2 }]);
    expect(bPeak).toBe(0);
    expect(zeroY).toBe(152);
  });

  it('builds the page link from both handles', () => {
    expect(rivalryHref('ana', 'b o')).toBe('/@/ana/vs/b%20o');
  });

  it('tags each entry link with its from, and reads only known ones back', () => {
    for (const from of ['friends', 'profile', 'card', 'postgame'] as const) {
      expect(rivalryHref('ana', 'bo', from)).toBe(`/@/ana/vs/bo?from=${from}`);
      expect(rivalryEntryFrom(from)).toBe(from);
    }
    expect(rivalryEntryFrom(null)).toBe('direct');
    expect(rivalryEntryFrom('')).toBe('direct');
    expect(rivalryEntryFrom('evil')).toBe('direct');
  });

  it('has every key in both Chinese catalogs and no em dash in English', () => {
    const keys = Object.keys(EN_COMMUNITY).filter((key) => key.startsWith('rivalry.'));
    expect(keys.length).toBeGreaterThan(40);
    for (const key of keys) {
      expect(EN_COMMUNITY[key as keyof typeof EN_COMMUNITY]).not.toContain('—');
      expect(hasAppTranslation('zh-Hans', key as I18nKey), key).toBe(true);
      expect(hasAppTranslation('zh-Hant', key as I18nKey), key).toBe(true);
    }
  });
});

describe('mountRivalry', () => {
  afterEach(() => {
    trackRivalryViewedMock.mockClear();
    window.history.replaceState(null, '', '/');
  });

  const stubRead = (read: Rivalry) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ rivalry: read }), { status: 200 })),
    );

  it('sends rivalry_viewed once with its entry point and strips from off the address', async () => {
    window.history.replaceState(null, '', '/@/ana/vs/bo?from=friends&x=1#games');
    stubRead(rivalry(['a', 'b', 'draw'], { viewerSide: 'a' }));
    const replace = vi.spyOn(window.history, 'replaceState');
    await mountRivalry(document.createElement('div'), 'ana', 'bo');
    expect(trackRivalryViewedMock).toHaveBeenCalledTimes(1);
    expect(trackRivalryViewedMock).toHaveBeenCalledWith({
      from: 'friends',
      viewer_is_player: true,
      signed_in: true,
      total_games: 3,
    });
    expect(replace).toHaveBeenCalledTimes(1);
    expect(`${location.pathname}${location.search}${location.hash}`).toBe('/@/ana/vs/bo?x=1#games');
  });

  it('calls a link with no from direct and leaves the address alone', async () => {
    window.history.replaceState(null, '', '/@/ana/vs/bo');
    stubRead(rivalry(['a']));
    const replace = vi.spyOn(window.history, 'replaceState');
    await mountRivalry(document.createElement('div'), 'ana', 'bo');
    expect(trackRivalryViewedMock).toHaveBeenCalledWith({
      from: 'direct',
      viewer_is_player: false,
      signed_in: false,
      total_games: 1,
    });
    expect(replace).not.toHaveBeenCalled();
  });

  it('strips an unknown from and counts it direct; sends nothing when the page is not found', async () => {
    window.history.replaceState(null, '', '/@/ana/vs/ghost?from=evil');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"not_found"}', { status: 404 })),
    );
    await mountRivalry(document.createElement('div'), 'ana', 'ghost');
    expect(location.search).toBe('');
    expect(trackRivalryViewedMock).not.toHaveBeenCalled();
  });

  it('shares the page address without the from it was opened with', async () => {
    window.history.replaceState(null, '', '/@/ana/vs/bo?from=card');
    stubRead(rivalry(['a']));
    const share = vi.fn(async (_data: { url: string }) => {});
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    try {
      const root = document.createElement('div');
      await mountRivalry(root, 'ana', 'bo');
      const button = [...root.querySelectorAll<HTMLButtonElement>('.rivalry-btn')].find(
        (b) => b.textContent === t('rivalry.share', {}, 'en'),
      )!;
      button.click();
    } finally {
      delete (navigator as { share?: unknown }).share;
    }
    const url = new URL(share.mock.calls[0]![0].url);
    expect(url.pathname).toBe('/@/ana/vs/bo');
    expect(url.searchParams.has('from')).toBe(false);
  });

  it('says not found on a 404', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"not_found"}', { status: 404 })),
    );
    const root = document.createElement('div');
    await mountRivalry(root, 'ana', 'ghost');
    expect(root.textContent).toContain(t('profile.notFoundTitle', {}, 'en'));
  });

  it('renders the page from the read', async () => {
    const fetchMock = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify({ rivalry: rivalry(['a', 'b']) }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const root = document.createElement('div');
    await mountRivalry(root, 'ana', 'bo');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/users/ana/vs/bo');
    expect(root.querySelector('.rivalry-score-line')?.textContent).toBe('1:1');
    expect(document.title).toContain('Ana vs Bo');
  });
});

describe('hydrateProfileRivalry (#1389)', () => {
  const score = (a: number, b: number, viewerSide: 'a' | 'b' | null) => ({
    players: [
      { handle: 'ana', displayName: 'Ana', title: null, flair: null },
      { handle: 'bo', displayName: 'Bo', title: null, flair: null },
    ] as [RivalryPlayer, RivalryPlayer],
    viewerSide,
    score: { a, b, draws: 1, total: a + b + 1 },
    firstGameAt: null,
    lastGameAt: null,
  });

  it("shows a signed-in visitor's record against the player, linking to their games", async () => {
    const strip = document.createElement('div');
    strip.className = 'pf-strip pf-strip-empty';
    const calls: string[] = [];
    await hydrateProfileRivalry(
      strip,
      'bo',
      Promise.resolve({ handle: 'ana' }),
      'en',
      async (h, o) => {
        calls.push(`${h}/${o}`);
        return score(13, 9, 'a');
      },
    );
    expect(calls).toEqual(['ana/bo']);
    const line = strip.querySelector('.pf-rivalry');
    expect(line?.querySelector('.pf-rivalry-label')).toBeNull();
    const link = line?.querySelector<HTMLAnchorElement>('.pf-rivalry-link');
    expect(link?.textContent).toBe('You lead Bo 13 : 9');
    expect(link?.getAttribute('href')).toBe('/@/ana/vs/bo?from=profile');
    expect(strip.classList.contains('pf-strip-empty')).toBe(false);
  });

  it('says they have not played yet when the score is empty', async () => {
    const strip = document.createElement('div');
    await hydrateProfileRivalry(
      strip,
      'bo',
      Promise.resolve({ handle: 'ana' }),
      'en',
      async () => ({
        ...score(0, 0, 'a'),
        score: { a: 0, b: 0, draws: 0, total: 0 },
      }),
    );
    expect(strip.querySelector('.pf-rivalry-none')?.textContent).toBe(
      'You have not played each other yet',
    );
    expect(strip.querySelector('.pf-rivalry-link')).toBeNull();
  });

  it('adds nothing for a guest, the owner, a non-player or a failed read', async () => {
    const loader = vi.fn(async () => score(1, 0, 'a'));
    for (const viewer of [Promise.resolve(null), Promise.resolve({ handle: 'Bo' })]) {
      const strip = document.createElement('div');
      await hydrateProfileRivalry(strip, 'bo', viewer, 'en', loader);
      expect(strip.childElementCount).toBe(0);
    }
    expect(loader).not.toHaveBeenCalled();
    for (const read of [null, score(1, 0, null)]) {
      const strip = document.createElement('div');
      await hydrateProfileRivalry(
        strip,
        'bo',
        Promise.resolve({ handle: 'ana' }),
        'en',
        async () => read,
      );
      expect(strip.childElementCount).toBe(0);
    }
  });
});
