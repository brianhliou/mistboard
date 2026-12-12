import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeaturedGame } from './game-display.js';
import { ensureLocaleCatalog, loadAppI18nDomains } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import { buildProfilePage, mountProfile } from './profile.js';
import { buildProfileHeader, buildProfileStrip } from './profile-header.js';
import type {
  ProfileBucketRating,
  ProfilePuzzleModes,
  ProfilePuzzleRating,
  UserProfile,
} from './profile-model.js';
import { buildProfileRail, profilePuzzleModeRows } from './profile-rail.js';

// The profile page's frame (#1383): the rail of games, the header, the strip
// of counts and buttons, and how the page looks for a player with nothing yet.

const DASH = '–';

function rating(
  variant: ProfileBucketRating['variant'],
  games: number,
  elo: number | null = null,
  overrides: Partial<ProfileBucketRating> = {},
): ProfileBucketRating {
  return {
    variant,
    timeClass: 'blitz',
    eloRating: elo,
    ratedGamesPlayed: elo == null ? 0 : games,
    totalGamesPlayed: games,
    provisional: false,
    ...overrides,
  };
}

function puzzle(overrides: Partial<ProfilePuzzleRating> = {}): ProfilePuzzleRating {
  return {
    variant: 'xiangqi',
    rating: 1520,
    provisional: false,
    solved: 12,
    attempts: 15,
    ...overrides,
  };
}

function game(overrides: Partial<FeaturedGame> = {}): FeaturedGame {
  return {
    roomId: 'room-1',
    variant: 'xiangqi',
    mode: 'pvp',
    rated: false,
    result: 'red-wins',
    termination: 'resignation',
    plyCount: 20,
    whiteName: 'Alice',
    blackName: 'Bob',
    corpusId: null,
    endedAt: '2026-10-01T12:00:00.000Z',
    participants: [],
    playerColor: 'red',
    ...overrides,
  } as FeaturedGame;
}

function profile(
  overrides: Partial<Omit<UserProfile, 'user'>> & { user?: Partial<UserProfile['user']> } = {},
): UserProfile {
  const { user, ...rest } = overrides;
  return {
    isViewer: false,
    relation: null,
    ratings: [],
    activity: [],
    puzzleRatings: [],
    achievements: [],
    games: [],
    gamesTotal: 0,
    ...rest,
    user: {
      handle: 'alice',
      displayName: 'Alice',
      profileVisibility: 'public',
      accountRole: 'player',
      createdAt: '2026-01-01T00:00:00.000Z',
      ...user,
    },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// Every read the page makes answers "nothing yet"; the requests are recorded.
function mockReads(): URL[] {
  const requests: URL[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input), 'http://localhost');
    requests.push(url);
    if (url.pathname.endsWith('/activity')) return json({ days: [], nextBefore: null });
    return json({ points: [], players: [], games: [], total: 0 });
  });
  return requests;
}

const rows = (root: ParentNode, selector = '.pf-row') => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const rowName = (row: Element) =>
  row.querySelector('.pf-row-name')?.firstChild?.textContent?.trim() ?? '';
const rowValue = (row: Element | null | undefined) =>
  row?.querySelector('.pf-row-stats b')?.textContent;
const actions = (root: ParentNode, menu = false) =>
  rows(root, menu ? '.pf-menu-item' : '.pf-action').map((action) => action.dataset.action);

beforeAll(async () => {
  await loadAppI18nDomains();
  await Promise.all([ensureLocaleCatalog('zh-Hans'), ensureLocaleCatalog('zh-Hant')]);
});

beforeEach(() => {
  window.history.replaceState(null, '', '/@/alice');
  document.body.replaceChildren();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('an account with no games', () => {
  it('keeps the shape of every other profile: dimmed games, a puzzles dash, an empty chart', async () => {
    mockReads();
    const page = buildProfilePage(profile(), 'en');
    document.body.append(page);

    for (const item of ['.pf-row', '.pf-chip']) {
      const list = rows(page, item);
      expect(list.map((row) => row.dataset.entry)).toEqual([
        'xiangqi',
        'jieqi',
        'banqi',
        'puzzles',
      ]);
      expect(list.every((row) => row.classList.contains(`${item.slice(1)}-empty`))).toBe(true);
      // Nothing to open for a game never played, so those three are not buttons.
      expect(list.slice(0, 3).some((row) => row.matches('button, a'))).toBe(false);
      expect(list[3]?.getAttribute('href')).toBe('/puzzles');
    }
    expect(rows(page).map(rowName)).toEqual(['Xiangqi', 'Jieqi', 'Banqi', 'Puzzles']);
    expect(rows(page).map(rowValue)).toEqual([DASH, DASH, DASH, DASH]);
    expect(page.querySelector('.pf-rail-more, .pf-chip-more')).toBeNull();

    const chart = page.querySelector('.pf-chart')!;
    expect(chart.querySelector('.pf-chart-empty')?.textContent).toBe('No rating history yet');
    expect(
      [...chart.querySelectorAll('.pf-chart-value')].map((label) => label.textContent),
    ).toEqual(['1300', '1400', '1500', '1600', '1700']);
    expect(chart.querySelector('.pf-chart-line, .pf-chart-dot')).toBeNull();
    expect(
      page.querySelector('.pf-range:not([hidden])')?.closest('.pf-ranges:not([hidden])'),
    ).toBeFalsy();
    expect(page.querySelector('.pf-chart-name')?.textContent).toBe('');

    expect(page.querySelector('.pf-latest')).toBeNull();
    await vi.waitFor(() =>
      expect(page.querySelector('.pf-activity-note')?.textContent).toBe('No activity yet.'),
    );
  });

  it.each([
    ['zh-Hans', '暂无评分历史'],
    ['zh-Hant', '尚無評分歷史'],
  ] as const)('says the chart is empty in %s', (locale: Locale, text) => {
    mockReads();
    const page = buildProfilePage(profile(), locale);
    expect(page.querySelector('.pf-chart-empty')?.textContent).toBe(text);
  });
});

describe('a player with games but no puzzles', () => {
  it('lists only the games played, and keeps the puzzles row with a dash', () => {
    mockReads();
    const page = buildProfilePage(
      profile({
        ratings: [rating('jieqi', 5), rating('xiangqi', 9, 1612)],
        puzzleModes: { storm: { best: 0, runs: 0 }, streak: { best: 0, runs: 0 } },
        puzzleStreak: { current: 0, best: 0 },
        games: [game()],
        gamesTotal: 14,
      }),
      'en',
    );
    expect(rows(page).map((row) => row.dataset.entry)).toEqual(['xiangqi', 'jieqi', 'puzzles']);
    expect(rows(page).map(rowValue)).toEqual(['1612', undefined, DASH]);
    expect(page.querySelector('.pf-row[data-variant="jieqi"]')?.textContent).toContain('5 games');
    const puzzles = page.querySelector<HTMLElement>('.pf-row[data-entry="puzzles"]')!;
    expect(puzzles.getAttribute('href')).toBe('/puzzles');
    expect(puzzles.title).toContain('No puzzles yet');
    expect(puzzles.classList.contains('pf-row-empty')).toBe(true);
    expect(rows(page).filter((row) => row.classList.contains('pf-row-empty'))).toEqual([puzzles]);
    expect(page.querySelector('.pf-latest')).not.toBeNull();
    // The chart offers the one rating this player has.
    expect(page.querySelector('.pf-chart-name')?.textContent).toBe('Xiangqi');
  });

  it('draws the dashes for a payload that carries no puzzle fields at all', () => {
    mockReads();
    const bare = profile({ ratings: [rating('xiangqi', 1)], gamesTotal: 1 });
    delete bare.puzzleRatings;
    delete bare.activity;
    const page = buildProfilePage(bare, 'en');
    expect(rows(page).map((row) => row.dataset.entry)).toEqual(['xiangqi', 'puzzles']);
  });
});

describe('profile rail', () => {
  const rail = (
    opts: Partial<Parameters<typeof buildProfileRail>[0]> = {},
  ): ReturnType<typeof buildProfileRail> =>
    buildProfileRail({
      ratings: [],
      activity: [],
      puzzleRatings: [],
      puzzleModes: null,
      puzzleStreak: null,
      locale: 'en',
      onVariant: () => {},
      onPuzzles: () => {},
      ...opts,
    });

  it('puts rated games first, then casual ones, each by games played', () => {
    const built = rail({
      ratings: [
        rating('crazyhouse_xiangqi', 3, 1520),
        rating('fog', 5),
        rating('xiangqi', 40, 1700),
        rating('jieqi', 2),
        rating('banqi', 0),
      ],
      activity: [{ variant: 'ffq-banqi', totalGamesPlayed: 23, wins: 12, draws: 3, losses: 8 }],
    });
    expect(rows(built.rail).map((row) => row.dataset.entry)).toEqual([
      'xiangqi',
      'crazyhouse_xiangqi',
      'ffq-banqi',
      'fog',
      'jieqi',
      'puzzles',
    ]);
    const fog = built.rail.querySelector('.pf-row[data-variant="fog"]');
    expect(fog?.textContent).toContain('5 games');
    expect(built.rail.textContent).not.toContain('1500');
  });

  it('leads with the live pace a game is played at most', () => {
    const built = rail({
      ratings: [
        rating('xiangqi', 2, 1490, { timeClass: 'bullet' }),
        rating('xiangqi', 12, 1625, { timeClass: 'rapid' }),
        rating('xiangqi', 30, 1800, { timeClass: 'correspondence' }),
      ],
    });
    const row = built.rail.querySelector('.pf-row[data-variant="xiangqi"]')!;
    expect(rowValue(row)).toBe('1625');
    expect(row.querySelector('.pf-row-pace')?.textContent).toBe('Rapid');
  });

  it('folds the tail of casual games behind one line, and opens it', () => {
    const variants = [
      'xiangqi',
      'jieqi',
      'banqi',
      'jungle_flip',
      'fog',
      'crazyhouse_xiangqi',
      'jungle',
      'dark_xiangqi',
      'duck_xiangqi',
    ] as const;
    const built = rail({ ratings: variants.map((variant, i) => rating(variant, 20 - i)) });
    const played = rows(built.rail).filter((row) => row.dataset.variant);
    expect(played.length).toBe(variants.length);
    const more = built.rail.querySelector<HTMLButtonElement>('.pf-rail-more')!;
    const hidden = played.filter((row) => row.closest('[hidden]'));
    expect(more.textContent).toBe(`${hidden.length} more games`);
    expect(hidden.length).toBeGreaterThan(0);
    more.click();
    expect(played.filter((row) => row.closest('[hidden]'))).toEqual([]);
  });

  it('hands a clicked row to the page and marks the one charted', () => {
    const onVariant = vi.fn();
    const onPuzzles = vi.fn();
    const built = rail({
      ratings: [rating('xiangqi', 4, 1600), rating('jieqi', 3)],
      puzzleRatings: [puzzle()],
      onVariant,
      onPuzzles,
    });
    built.rail.querySelector<HTMLButtonElement>('.pf-row[data-variant="jieqi"]')!.click();
    expect(onVariant).toHaveBeenCalledWith('jieqi');
    built.rail.querySelector<HTMLButtonElement>('.pf-row[data-entry^="puzzles"]')!.click();
    expect(onPuzzles).toHaveBeenCalledWith('xiangqi');
    built.select('jieqi');
    const pressed = () =>
      [...built.rail.children, ...built.chips.children]
        .flatMap((node) => [
          ...node.parentElement!.querySelectorAll<HTMLElement>('[aria-pressed="true"]'),
        ])
        .map((row) => row.dataset.entry);
    expect(new Set(pressed())).toEqual(new Set(['jieqi']));
    built.select('puzzles-xiangqi');
    expect(new Set(pressed())).toEqual(new Set(['puzzles-xiangqi']));
  });

  it('says the solving streak on the puzzles row', () => {
    const streak = (current: number, best: number) =>
      rail({
        puzzleRatings: [puzzle()],
        puzzleStreak: { current, best },
      }).rail.querySelector<HTMLElement>('.pf-row[data-entry^="puzzles"]')!;
    const live = streak(3, 9);
    expect(rowName(live)).toBe('Puzzles');
    expect(rowValue(live)).toBe('1520');
    expect(live.title).toContain('3 days streak · best 9 days');
    expect(live.querySelector('.ui-icon-puzzle-rating')).not.toBeNull();
    expect(streak(0, 4).title).toContain('best streak 4 days');
    expect(streak(0, 0).title).not.toContain('streak');
  });

  it('shows Puzzle Storm and Puzzle Streak only once each has been played', () => {
    const entries = (modes: ProfilePuzzleModes | null) =>
      rows(rail({ ratings: [rating('xiangqi', 1)], puzzleModes: modes }).rail).map(
        (row) => [row.dataset.entry, rowValue(row)] as const,
      );
    expect(entries(null)).toEqual([
      ['xiangqi', undefined],
      ['puzzles', DASH],
    ]);
    expect(entries({ storm: { best: 21, runs: 4 }, streak: { best: 0, runs: 0 } })).toEqual([
      ['xiangqi', undefined],
      ['puzzles', DASH],
      ['storm', '21'],
    ]);
    expect(
      entries({ storm: { best: 21, runs: 4 }, streak: { best: 8, runs: 2 } }).map(([key]) => key),
    ).toEqual(['xiangqi', 'puzzles', 'storm', 'streak']);
  });

  it('names the rows in traditional Chinese', () => {
    const built = rail({ ratings: [rating('crazyhouse_xiangqi', 6, 1520)], locale: 'zh-Hant' });
    const row = built.rail.querySelector('.pf-row[data-variant="crazyhouse_xiangqi"]')!;
    expect(row.textContent).toContain('瘋狂屋象棋');
    expect(rowValue(row)).toBe('1520');
  });
});

describe('puzzle mode scores', () => {
  const modes: ProfilePuzzleModes = {
    storm: { best: 21, runs: 4 },
    streak: { best: 0, runs: 0 },
  };

  it('gives a best and its runs, and no score for a mode never played', () => {
    const [storm, streak] = profilePuzzleModeRows(modes, 'en');
    expect(storm).toMatchObject({ id: 'storm', name: 'Puzzle Storm', score: 21 });
    expect(streak).toMatchObject({ id: 'streak', name: 'Puzzle Streak', score: null });
    expect(profilePuzzleModeRows(null, 'en')).toEqual([]);
  });

  it.each([
    ['zh-Hans', ['限时解题', '连续解题']],
    ['zh-Hant', ['限時解題', '連續解題']],
  ] as const)('uses the published names in %s', (locale: Locale, names) => {
    expect(profilePuzzleModeRows(modes, locale).map((row) => row.name)).toEqual(names);
  });
});

describe('profile header', () => {
  it('shows admin before founder, and neither to an ordinary player', () => {
    const header = buildProfileHeader(
      profile({ user: { accountRole: 'admin', isFounder: true } }),
      'en',
    );
    expect(rows(header, '.pf-tag-admin, .pf-tag-founder').map((tag) => tag.textContent)).toEqual([
      'Admin',
      'Founder',
    ]);
    const plain = buildProfileHeader(profile(), 'en');
    expect(plain.querySelector('.pf-tag, .pf-badges')).toBeNull();
    expect(plain.querySelector('.pf-handle')?.textContent).toBe('alice');
  });

  it.each([
    ['en', 'Founder'],
    ['zh-Hans', '创始人'],
    ['zh-Hant', '創辦人'],
  ] as const)('names the founder in %s', (locale: Locale, label) => {
    const header = buildProfileHeader(profile({ user: { isFounder: true } }), locale);
    expect(header.querySelector('.pf-tag-founder')?.textContent).toBe(label);
  });

  it('links the patron mark to the patron page', () => {
    const header = buildProfileHeader(
      profile({ user: { patronSince: '2026-08-01T00:00:00.000Z' } }),
      'en',
    );
    const mark = header.querySelector('a.pf-patron');
    expect(mark?.getAttribute('href')).toBe('/patron');
    expect(mark?.querySelector('.profile-patron-icon')?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('profile strip', () => {
  const visitor = { following: false, blocked: false };

  it('gives the owner their own tools, and title work only when titled', () => {
    const strip = buildProfileStrip(profile({ isViewer: true }), { onSavedGames: () => {} }, 'en');
    expect(actions(strip)).toEqual(['edit', 'following', 'more']);
    expect(actions(strip, true)).toEqual(['puzzle-dashboard', 'saved-games', 'search-games']);
    const titled = buildProfileStrip(
      profile({ isViewer: true, user: { title: 'xgm' } }),
      { onSavedGames: () => {} },
      'en',
    );
    expect(actions(titled, true)).toContain('coach');
  });

  it('gives a signed-in visitor challenge, message and follow, with the rest under More', () => {
    const strip = buildProfileStrip(profile({ relation: visitor }), {}, 'en');
    expect(actions(strip)).toEqual(['challenge', 'message', 'follow', 'more']);
    expect(actions(strip, true)).toEqual(['search-games', 'block', 'report']);
    expect(strip.querySelector('[data-action="report"]')?.textContent).toBe('Report player');
    expect(strip.querySelector('[data-action="report"]')?.getAttribute('href')).toBe(
      '/report?username=alice',
    );
    const menu = strip.querySelector<HTMLElement>('.pf-menu')!;
    expect(menu.hidden).toBe(true);
    strip.querySelector<HTMLButtonElement>('[data-action="more"]')!.click();
    expect(menu.hidden).toBe(false);
  });

  it('leaves a blocked player only the ways to unblock and report', () => {
    const strip = buildProfileStrip(
      profile({ relation: { following: false, blocked: true } }),
      {},
      'en',
    );
    const offered = [...actions(strip), ...actions(strip, true)].filter((id) => id !== 'more');
    expect(offered).toEqual(['block', 'report']);
    expect(strip.querySelector('[data-action="block"]')?.textContent).toBe('Unblock');
  });

  it('offers a signed-out visitor no buttons', () => {
    expect(buildProfileStrip(profile(), {}, 'en').querySelector('.pf-actions')).toBeNull();
  });

  it('counts public studies and forum posts, each leading to that list', () => {
    const strip = buildProfileStrip(profile({ studiesCount: 1, forumPostsCount: 38 }), {}, 'en');
    const counts = rows(strip, '.pf-count').map((count) => count.textContent);
    expect(counts.some((text) => /1.*Study/.test(text ?? ''))).toBe(true);
    expect(counts.some((text) => /38.*Forum posts/.test(text ?? ''))).toBe(true);
    const handle = profile().user.handle;
    expect(
      [...strip.querySelectorAll('a.pf-count')].map((count) => count.getAttribute('href')),
    ).toEqual([`/study?q=user%3A${handle}`, `/forum?q=user%3A${handle}`]);
  });
});

describe('what a visitor’s page reads', () => {
  it('never asks for follows or private puzzle attempts', async () => {
    const requests = mockReads();
    const answered = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input), 'http://localhost').pathname.endsWith('/profile')) {
        return json({ profile: profile({ puzzleRatings: [puzzle()], relation: null }) });
      }
      return answered(input, init);
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountProfile(root, 'alice');
    await vi.waitFor(() =>
      expect(requests.some((url) => url.pathname.endsWith('/puzzle-rating-history'))).toBe(true),
    );
    await vi.waitFor(() =>
      expect(requests.some((url) => url.pathname === '/api/users/alice/activity')).toBe(true),
    );
    expect(requests.filter((url) => url.pathname.startsWith('/api/relations/'))).toEqual([]);
    expect(requests.filter((url) => url.pathname === '/api/puzzles/history')).toEqual([]);
  });
});
