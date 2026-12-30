import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The hover card learns presence only from the surface that opens it, so the
// test records what this page passes (the card itself has its own tests).
const attachUserCardSpy = vi.hoisted(() => vi.fn(() => () => {}));
vi.mock('./user-card.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./user-card.js')>()),
  attachUserCard: attachUserCardSpy,
}));

type FollowingEntry = {
  handle: string;
  displayName: string;
  title?: string | null;
  flair?: string | null;
  createdAt: string;
  bestRating: { variant: string; eloRating: number; provisional: boolean } | null;
  gamesTotal: number;
  lastSeenAt: string | null;
  record: { wins: number; draws: number; losses: number } | null;
  lastGameAt: string | null;
};

type OnlineEntry = {
  handle: string;
  displayName: string;
  title?: string | null;
  flair?: string | null;
  rating: FollowingEntry['bestRating'];
  playing: boolean;
  roomUrl: string | null;
};

type YourMoveEntry = {
  roomUrl: string;
  gameSpecId: string;
  opponentName: string;
  opponentHandle: string | null;
  opponentFlair: string | null;
  dueAt: string;
};

type RecentEntry = {
  handle: string;
  displayName: string;
  title?: string | null;
  flair?: string | null;
  games: number;
  lastGameAt: string;
};

const SIGNED_IN = {
  user: { id: 'u1', handle: 'me', displayName: 'Me', accountRole: 'player' },
};

// One clock read for every entry: the page sorts by last seen, so two reads a
// millisecond apart would swap the rows.
const SEEN_TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

const entry = (over: Partial<FollowingEntry> = {}): FollowingEntry => ({
  handle: 'conan',
  displayName: 'Conan_The_Barbarian8',
  createdAt: '2026-07-01T00:00:00Z',
  bestRating: { variant: 'fog', eloRating: 2903, provisional: false },
  gamesTotal: 42,
  lastSeenAt: SEEN_TWO_HOURS_AGO,
  record: null,
  lastGameAt: null,
  ...over,
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

type FollowerEntry = {
  handle: string | null;
  displayName: string;
  title?: string | null;
  createdAt: string;
};

function stubFetch(opts: {
  signedIn?: boolean;
  entries?: FollowingEntry[];
  total?: number;
  followers?: FollowerEntry[];
  followersTotal?: number;
  online?: OnlineEntry[];
  yourMove?: YourMoveEntry[];
  recent?: RecentEntry[];
  onFollowPost?: (url: string) => void;
  onFollowersFetch?: (url: string) => void;
  onDelete?: (url: string) => void;
}): void {
  const signedIn = opts.signedIn ?? true;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/auth/me')) {
      return Promise.resolve(json(signedIn ? SIGNED_IN : { user: null }));
    }
    if (init?.method === 'POST' && url.includes('/follow')) {
      opts.onFollowPost?.(url);
      return Promise.resolve(json({ relation: { following: true, blocked: false } }));
    }
    if (init?.method === 'DELETE' && url.includes('/follow')) {
      opts.onDelete?.(url);
      return Promise.resolve(json({ relation: { following: false, blocked: false } }));
    }
    if (url.includes('/api/relations/followers')) {
      opts.onFollowersFetch?.(url);
      const followers = opts.followers ?? [];
      return Promise.resolve(
        json({ entries: followers, total: opts.followersTotal ?? followers.length }),
      );
    }
    if (url.includes('/api/relations/friends')) {
      const following = opts.entries ?? [];
      return Promise.resolve(
        json({
          following,
          total: opts.total ?? following.length,
          yourMove: opts.yourMove ?? [],
          recentOpponents: opts.recent ?? [],
        }),
      );
    }
    if (url.includes('/api/relations/online-following')) {
      const players = opts.online ?? [];
      return Promise.resolve(json({ players, count: players.length, yourMoveCount: 0 }));
    }
    return Promise.resolve(json({}, 404));
  });
}

async function mount(): Promise<HTMLElement> {
  vi.resetModules();
  const root = document.createElement('div');
  document.body.append(root);
  const { mountFollowing } = await import('./following.js');
  await mountFollowing(root);
  return root;
}

describe('following page', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
    window.history.replaceState(null, '', '/following');
    document.body.replaceChildren();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows a sign-in prompt for an anonymous visitor instead of rows', async () => {
    stubFetch({ signedIn: false, entries: [entry()] });
    const root = await mount();
    expect(root.querySelector('.following-table')).toBeNull();
    const prompt = root.querySelector('.following-signed-out');
    expect(prompt).not.toBeNull();
    expect(prompt?.querySelector('h1')?.textContent).toBe('Sign in to see your friends');
    const cta = prompt?.querySelector<HTMLAnchorElement>('.following-sign-in');
    expect(cta?.getAttribute('href')).toContain('/account?tab=login');
  });

  it('renders a row per followed player with rating, record, last game and last-active', async () => {
    stubFetch({
      entries: [
        entry({
          handle: 'newbie',
          displayName: 'Newbie',
          bestRating: { variant: 'fog', eloRating: 1500, provisional: true },
          gamesTotal: 0,
          lastSeenAt: null,
        }),
        entry({
          record: { wins: 3, draws: 1, losses: 2 },
          lastGameAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
        }),
      ],
    });
    const root = await mount();
    expect(root.querySelector('h1')?.textContent).toBe('Friends');
    const rows = [...root.querySelectorAll('.following-row')];
    expect(rows).toHaveLength(2);

    // Most recently active first; never seen last.
    const names = rows.map((row) => row.querySelector('.following-player-name')?.textContent);
    expect(names).toEqual(['Conan_The_Barbarian8', 'Newbie']);
    expect(rows[0]?.querySelector('.following-player-link')?.getAttribute('href')).toBe('/@/conan');

    expect(rows[0]?.querySelector('.following-rating')?.textContent).toMatch(/^2903\b/);
    expect(rows[1]?.querySelector('.following-rating')?.textContent).toMatch(/^1500\?/);
    expect(rows[0]?.querySelector('.following-record-text')?.textContent).toBe('3 · 1 · 2');
    expect(rows[0]?.querySelectorAll('.following-record-bar > span')).toHaveLength(3);
    // The record opens the rivalry page (#1428); no record, no link.
    expect(rows[0]?.querySelector('.following-record-link')?.getAttribute('href')).toBe(
      '/@/me/vs/conan?from=friends',
    );
    expect(rows[1]?.querySelector('.following-record-link')).toBeNull();
    expect(rows[0]?.querySelector('.following-last-game')?.textContent).toBe('3 days ago');
    expect(rows[1]?.querySelector('.following-record')?.textContent).toBe('–');
    expect(rows[1]?.querySelector('.following-last-game')?.textContent).toBe('–');
    expect(rows[0]?.querySelector('.following-last-seen')?.textContent).toBe('2 hours ago');
    // NULL last-seen renders the quiet fallback, never an error.
    expect(rows[1]?.querySelector('.following-last-seen')?.textContent).toBe('a while ago');
    // Not online: the row's action is Challenge.
    expect(rows[0]?.querySelector('.friends-nav-challenge')?.textContent).toBe('Challenge');

    expect(root.querySelector('.following-sub')?.textContent).toBe('2 players');
  });

  it('shows online friends as cards with Watch, and marks their rows online', async () => {
    stubFetch({
      entries: [entry(), entry({ handle: 'zed', displayName: 'Zed' })],
      online: [
        {
          handle: 'zed',
          displayName: 'Zed',
          rating: null,
          playing: true,
          roomUrl: '/room/z1',
        },
      ],
    });
    const root = await mount();
    const cards = [...root.querySelectorAll<HTMLElement>('.following-online-card')];
    expect(cards.map((card) => card.dataset.handle)).toEqual(['zed']);
    expect(cards[0]?.querySelector('.friends-nav-watch')?.getAttribute('href')).toBe('/room/z1');
    expect(cards[0]?.querySelector('.friends-nav-dot')).not.toBeNull();
    const zedRow = root.querySelector<HTMLElement>('.following-row[data-handle="zed"]');
    expect(zedRow?.hasAttribute('data-online')).toBe(true);
    expect(zedRow?.querySelector('.following-last-seen')?.textContent).toBe('Online');
    expect(zedRow?.querySelector('.friends-nav-watch')?.getAttribute('href')).toBe('/room/z1');
  });

  it('tells the hover card which friends are online', async () => {
    attachUserCardSpy.mockClear();
    stubFetch({
      entries: [entry(), entry({ handle: 'zed', displayName: 'Zed' })],
      online: [
        { handle: 'zed', displayName: 'Zed', rating: null, playing: true, roomUrl: '/room/z1' },
      ],
    });
    await mount();
    const liveFor = (handle: string) =>
      attachUserCardSpy.mock.calls
        .filter((call) => (call as unknown[])[1] === handle)
        .map((call) => (call as unknown[])[2]);
    expect(liveFor('zed').length).toBeGreaterThan(1);
    for (const live of liveFor('zed')) expect(live).toEqual({ online: true, playing: true });
    const others = attachUserCardSpy.mock.calls.filter((call) => (call as unknown[])[1] !== 'zed');
    expect(others.length).toBeGreaterThan(0);
    for (const call of others) expect((call as unknown[])[2]).toEqual({});
  });

  it('lists friend correspondence games waiting on your move', async () => {
    stubFetch({
      entries: [entry()],
      yourMove: [
        {
          roomUrl: '/room/c1',
          gameSpecId: 'xiangqi',
          opponentName: 'Conan',
          opponentHandle: 'conan',
          opponentFlair: null,
          dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
        {
          roomUrl: 'https://evil.example/room/x',
          gameSpecId: 'xiangqi',
          opponentName: 'Bad',
          opponentHandle: 'bad',
          opponentFlair: null,
          dueAt: new Date().toISOString(),
        },
      ],
    });
    const root = await mount();
    const rows = [...root.querySelectorAll('.following-your-move-row')];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector('.following-play')?.getAttribute('href')).toBe('/room/c1');
    expect(rows[0]?.querySelector('.following-player-name')?.textContent).toBe('Conan');
  });

  it('filters the list by handle or name as you type', async () => {
    stubFetch({
      entries: [entry(), entry({ handle: 'zed', displayName: 'Zed Alpha' })],
    });
    const root = await mount();
    const search = root.querySelector<HTMLInputElement>('.following-search')!;
    const visible = () =>
      [...root.querySelectorAll<HTMLElement>('.following-row')]
        .filter((row) => !row.hidden)
        .map((row) => row.dataset.handle);

    search.value = 'ALPHA';
    search.dispatchEvent(new Event('input'));
    expect(visible()).toEqual(['zed']);

    search.value = 'con';
    search.dispatchEvent(new Event('input'));
    expect(visible()).toEqual(['conan']);

    search.value = 'nobody';
    search.dispatchEvent(new Event('input'));
    expect(visible()).toEqual([]);
    const none = root.querySelector<HTMLElement>('.following-no-matches');
    expect(none?.hidden).toBe(false);
    expect(none?.textContent).toContain('nobody');

    search.value = '';
    search.dispatchEvent(new Event('input'));
    expect(visible()).toHaveLength(2);
    expect(none?.hidden).toBe(true);
  });

  it('draws a flair in the avatar disc, else the first letter', async () => {
    const { FLAIR_KEYS } = await import('./flair.js');
    stubFetch({
      entries: [entry({ flair: FLAIR_KEYS[0] }), entry({ handle: 'zed', displayName: 'zed' })],
    });
    const root = await mount();
    const [conan, zed] = [...root.querySelectorAll<HTMLElement>('.following-row .friend-avatar')];
    expect(conan?.querySelector('.flair')).not.toBeNull();
    expect(zed?.textContent).toBe('Z');
  });

  it('badges a titled player inside the name link, before the name', async () => {
    stubFetch({ entries: [entry({ title: 'xgm' }), entry({ handle: 'plain', title: null })] });
    const root = await mount();
    const rows = [...root.querySelectorAll('.following-row')];

    const badge = rows[0]?.querySelector('.following-player-link .title-badge');
    expect(badge?.textContent).toBe('XGM');
    expect(badge?.getAttribute('title')).toBe('Xiangqi Grandmaster');
    // Badge precedes the name, so the row reads "XGM Conan_The_Barbarian8".
    expect(rows[0]?.querySelector('.following-player-link')?.firstElementChild).toBe(badge);
    // An untitled player gets no badge and no empty node in its place.
    expect(rows[1]?.querySelector('.title-badge')).toBeNull();
  });

  it('renders a dash when a player has no rated pool yet', async () => {
    stubFetch({ entries: [entry({ bestRating: null })] });
    const root = await mount();
    expect(root.querySelector('.following-rating')?.textContent).toBe('–');
  });

  it('shows the empty state when the viewer follows nobody', async () => {
    stubFetch({ entries: [] });
    const root = await mount();
    expect(root.querySelector('.following-table')).toBeNull();
    expect(root.querySelector('.following-empty')?.textContent).toContain(
      'not following anyone yet',
    );
  });

  it('keeps Unfollow in the ··· menu, unfollows via DELETE and removes the row', async () => {
    const deletes: string[] = [];
    stubFetch({ entries: [entry()], onDelete: (url) => deletes.push(url) });
    const root = await mount();

    const menu = root.querySelector<HTMLElement>('.following-more-menu')!;
    const toggle = root.querySelector<HTMLButtonElement>('.following-more-toggle')!;
    expect(menu.hidden).toBe(true);
    expect(menu.querySelector('.following-menu-link')?.getAttribute('href')).toBe(
      '/@/me/vs/conan?from=friends',
    );
    toggle.click();
    expect(menu.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    menu.querySelector<HTMLButtonElement>('.following-unfollow')?.click();
    await flushDom();

    expect(deletes).toEqual(['/api/users/conan/follow']);
    expect(root.querySelector('.following-row')).toBeNull();
    expect(root.querySelector('.following-empty')).not.toBeNull();
  });
});

describe('followers tab', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
    window.history.replaceState(null, '', '/following?tab=followers');
    document.body.replaceChildren();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const follower = (over: Partial<FollowerEntry> = {}): FollowerEntry => ({
    handle: 'conan',
    displayName: 'Conan',
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    ...over,
  });

  it('lists who follows the viewer, linking only linkable profiles', async () => {
    const fetched: string[] = [];
    stubFetch({
      followers: [follower(), follower({ handle: null, displayName: 'Quiet One', title: 'xgm' })],
      onFollowersFetch: (url) => fetched.push(url),
    });
    const root = await mount();

    expect(fetched).toEqual(['/api/relations/followers?offset=0&limit=50']);
    const rows = [...root.querySelectorAll('.follower-row')];
    expect(rows.map((row) => row.querySelector('.following-player-name')?.textContent)).toEqual([
      'Conan',
      'Quiet One',
    ]);
    expect(rows[0]?.querySelector('a.following-player-link')?.getAttribute('href')).toBe(
      '/@/conan',
    );
    // A private follower: named (with their title), but no link anywhere in the row.
    expect(rows[1]?.querySelector('a')).toBeNull();
    expect(rows[1]?.querySelector('.title-badge')?.textContent).toBe('XGM');
    expect(rows[0]?.querySelector('.follower-since')?.textContent).toBe('3 hours ago');
    expect(rows[1]?.querySelector('.friend-avatar')?.textContent).toBe('Q');
    // Followers carry no unfollow button: that action belongs to the Following tab.
    expect(root.querySelector('.following-unfollow')).toBeNull();
    expect(root.querySelector('.following-sub')?.textContent).toBe('2 players');
  });

  it('marks the Followers tab current and links all three tabs', async () => {
    stubFetch({ followers: [follower()] });
    const root = await mount();
    const tabs = [...root.querySelectorAll<HTMLAnchorElement>('.following-tab')];
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute('href')])).toEqual([
      ['Following', '/following'],
      ['Followers', '/following?tab=followers'],
      ['Recent opponents', '/following?tab=recent'],
    ]);
    expect(tabs[1]?.getAttribute('aria-current')).toBe('page');
    expect(tabs[0]?.hasAttribute('aria-current')).toBe(false);
  });

  it('shows the followers empty state', async () => {
    stubFetch({ followers: [] });
    const root = await mount();
    expect(root.querySelector('.following-table')).toBeNull();
    expect(root.querySelector('.following-empty')?.textContent).toBe('Nobody follows you yet.');
  });

  it('pages further followers on Load more', async () => {
    const fetched: string[] = [];
    stubFetch({
      followers: [follower()],
      followersTotal: 2,
      onFollowersFetch: (url) => fetched.push(url),
    });
    const root = await mount();
    root.querySelector<HTMLButtonElement>('.following-load-more')?.click();
    await flushDom();
    expect(fetched[1]).toBe('/api/relations/followers?offset=1&limit=50');
  });

  it('keeps the Following tab as the default view', async () => {
    window.history.replaceState(null, '', '/following');
    const fetched: string[] = [];
    stubFetch({ entries: [entry()], onFollowersFetch: (url) => fetched.push(url) });
    const root = await mount();
    expect(fetched).toEqual([]);
    expect(root.querySelectorAll('.following-row')).toHaveLength(1);
    expect(root.querySelector('.following-tab[aria-current="page"]')?.textContent).toBe(
      'Following',
    );
  });
});

describe('recent opponents tab', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
    window.history.replaceState(null, '', '/following?tab=recent');
    document.body.replaceChildren();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('lists recent opponents you do not follow, each with Follow', async () => {
    const posts: string[] = [];
    stubFetch({
      recent: [
        {
          handle: 'bo',
          displayName: 'Bo',
          games: 4,
          lastGameAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
      onFollowPost: (url) => posts.push(url),
    });
    const root = await mount();
    expect(root.querySelector('.following-tab[aria-current="page"]')?.textContent).toBe(
      'Recent opponents',
    );
    const row = root.querySelector<HTMLElement>('.recent-row')!;
    expect(row.querySelector('.following-player-name')?.textContent).toBe('Bo');
    expect(row.querySelector('.following-games')?.textContent).toBe('4');
    expect(row.querySelector('.following-games a')?.getAttribute('href')).toBe(
      '/@/me/vs/bo?from=friends',
    );
    expect(row.querySelector('.following-last-game')?.textContent).toBe('2 days ago');
    const follow = row.querySelector<HTMLButtonElement>('.friends-nav-follow')!;
    follow.click();
    await flushDom();
    expect(posts).toEqual(['/api/users/bo/follow']);
    expect(follow.textContent).toBe('Following');
  });

  it('says so when there are none', async () => {
    stubFetch({ recent: [] });
    const root = await mount();
    expect(root.querySelector('.following-empty')?.textContent).toBe(
      'No recent opponents you do not already follow.',
    );
  });
});

describe('sortByLastActive', () => {
  it('puts the most recently active first, never-seen last, ties by handle', async () => {
    const { sortByLastActive } = await import('./following.js');
    const sorted = sortByLastActive([
      { handle: 'never', lastSeenAt: null },
      { handle: 'old', lastSeenAt: '2026-01-01T00:00:00Z' },
      { handle: 'b-new', lastSeenAt: '2026-12-01T00:00:00Z' },
      { handle: 'a-new', lastSeenAt: '2026-12-01T00:00:00Z' },
      { handle: 'garbled', lastSeenAt: 'not a date' },
    ]);
    expect(sorted.map((row) => row.handle)).toEqual(['a-new', 'b-new', 'old', 'garbled', 'never']);
  });
});

describe('friends nav gating', () => {
  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
    window.history.replaceState(null, '', '/');
    document.body.replaceChildren();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // Select by href, not by "the first signed-in-only link": Correspondence is
  // also signed-in-only and renders ahead of Friends, so a positional query
  // silently starts asserting against the wrong link.
  function friendsLink(): HTMLAnchorElement | null {
    return document.querySelector<HTMLAnchorElement>('[data-signed-in-only][href="/following"]');
  }

  it('points Friends at /following and hides it before any sign-in', async () => {
    const { buildNav } = await import('./site-shell.js');
    document.body.append(buildNav());
    const link = friendsLink();
    expect(link?.getAttribute('href')).toBe('/following');
    expect(link?.textContent).toBe('Friends');
    expect(link?.hidden).toBe(true);
  });

  it('reveals Friends when auth resolves signed in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(SIGNED_IN)),
    );
    const { initializeAccountNav } = await import('./account-nav.js');
    const { buildNav } = await import('./site-shell.js');

    document.body.append(buildNav());
    expect(friendsLink()?.hidden).toBe(true);

    initializeAccountNav();
    await flushDom();
    expect(friendsLink()?.hidden).toBe(false);
  });

  it('paints Friends visible from the signed-in hint, then hides it if auth resolves signed out', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ user: null })),
    );
    const { writeSignedInHint } = await import('./signed-in-state.js');
    writeSignedInHint(true);

    const { buildNav } = await import('./site-shell.js');
    const { initializeAccountNav } = await import('./account-nav.js');

    // The stale hint paints the link visible immediately (no reveal jank for
    // returning signed-in users)...
    document.body.append(buildNav());
    expect(friendsLink()?.hidden).toBe(false);

    // ...and the authoritative signed-out resolution hides it again.
    initializeAccountNav();
    await flushDom();
    expect(friendsLink()?.hidden).toBe(true);
  });
});

async function flushDom(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  } as Storage;
}
