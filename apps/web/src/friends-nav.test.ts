import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const trackMock = vi.hoisted(() => vi.fn());
vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  track: trackMock,
}));

type Friend = {
  handle: string;
  displayName: string;
  title: string | null;
  flair?: string | null;
  rating: { variant: string; eloRating: number; provisional: boolean } | null;
  playing: boolean;
  roomUrl: string | null;
  game?: {
    gameSpecId: string;
    timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null;
  } | null;
  record?: { wins: number; draws: number; losses: number } | null;
};

// What the full online-following read answers beside the players.
type Extras = {
  yourMoveCount?: number;
  lastSeen?: { handle: string; displayName: string; lastSeenAt: string } | null;
  recentOpponents?: Array<{
    handle: string;
    displayName: string;
    title?: string | null;
    flair?: string | null;
    games: number;
    lastGameAt: string;
  }>;
};

const friend = (over: Partial<Friend> = {}): Friend => ({
  handle: 'conan',
  displayName: 'Conan',
  title: null,
  rating: null,
  playing: false,
  roomUrl: null,
  ...over,
});

const ONLINE = '/api/relations/online-following';
let fetchedUrls: string[] = [];
let followPosts: string[] = [];

// Route fetch by URL: auth resolves signed in; the summary read answers the
// count; every other call (the bell's counts) answers empty.
function stubFetch(friends: Friend[] | 'fail', extras: Extras = {}): void {
  fetchedUrls = [];
  followPosts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (init?.method === 'POST' && url.endsWith('/follow')) {
        followPosts.push(url);
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (url.includes(ONLINE)) {
        if (friends === 'fail') return { ok: false, status: 500, json: async () => ({}) };
        if (url.includes('summary=1')) {
          return { ok: true, status: 200, json: async () => ({ count: friends.length }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ players: friends, count: friends.length, ...extras }),
        };
      }
      if (url.includes('/api/auth/me')) {
        return { ok: true, status: 200, json: async () => ({ user: testUser('me') }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }),
  );
}

// Full list reads only; the header's summary read (the badge count) is apart.
const onlineFetches = () =>
  fetchedUrls.filter((url) => url.includes(ONLINE) && !url.includes('summary=1')).length;
const summaryFetches = () =>
  fetchedUrls.filter((url) => url.includes(ONLINE) && url.includes('summary=1')).length;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

type Modules = {
  accountNav: typeof import('./account-nav.js');
  shell: typeof import('./site-shell.js');
  notifications: typeof import('./notification-nav.js');
};

async function load(): Promise<Modules> {
  return {
    accountNav: await import('./account-nav.js'),
    shell: await import('./site-shell.js'),
    notifications: await import('./notification-nav.js'),
  };
}

function testUser(handle: string) {
  return {
    id: `user-${handle}`,
    email: `${handle}@example.com`,
    emailVerified: true,
    handle,
    handleChangedAt: null,
    displayName: handle,
    displayNameChangedAt: null,
    profileVisibility: 'public' as const,
    accountRole: 'player' as const,
    locale: null,
  };
}

// A signed-in desktop bar with the bell mounted, as main.ts sets it up.
async function signedInBar(friends: Friend[] | 'fail', extras: Extras = {}): Promise<Modules> {
  stubFetch(friends, extras);
  const modules = await load();
  modules.notifications.registerNotificationSource({ read: () => ({ count: 0, entries: [] }) });
  document.body.append(modules.shell.buildNav('en'));
  modules.accountNav.setAccountNavUser(testUser('me') as never);
  await flush();
  return modules;
}

function trigger(): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>('[data-friends-nav] .friends-nav-trigger');
  if (!el) throw new Error('no Friends trigger');
  return el;
}

async function openPanel(): Promise<HTMLElement> {
  trigger().click();
  await flush();
  return document.querySelector<HTMLElement>('[data-friends-nav] .friends-nav-panel')!;
}

describe('header Friends menu', () => {
  beforeEach(() => {
    vi.resetModules();
    trackMock.mockClear();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '';
  });

  afterEach(async () => {
    // Sign the module instance out so its body observer stops re-mounting
    // into later tests (as account-nav.test.ts does).
    const { setAccountNavUser } = await import('./account-nav.js');
    setAccountNavUser(null);
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('sits immediately left of the bell, signed in only, and reads only the count until opened', async () => {
    const { accountNav } = await signedInBar([friend()]);
    const control = document.querySelector('[data-friends-nav]');
    expect(control).not.toBeNull();
    expect(control?.nextElementSibling?.hasAttribute('data-notification-nav')).toBe(true);
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    // A green count of friends online, from one summary read; no full list
    // and no poll.
    expect(control?.querySelector('.notif-nav-badge')).toBeNull();
    expect(trigger().querySelector('.friends-nav-count')?.textContent).toBe('1');
    expect(trigger().getAttribute('aria-label')).toBe('1 friend online');
    expect(summaryFetches()).toBe(1);
    expect(onlineFetches()).toBe(0);

    accountNav.setAccountNavUser(null);
    expect(document.querySelector('[data-friends-nav]')).toBeNull();
  });

  it('shows no count when nobody is online', async () => {
    await signedInBar([]);
    expect(trigger().querySelector('.friends-nav-count')).toBeNull();
    expect(trigger().getAttribute('aria-label')).toBe('Friends online');
  });

  it('opens on click, fetches then, and lists friends with Watch for one in a game', async () => {
    await signedInBar([
      friend({ handle: 'amy', displayName: 'Amy', title: 'gm' }),
      friend({
        handle: 'zed',
        displayName: 'Zed',
        playing: true,
        roomUrl: '/room/r%201',
        game: { gameSpecId: 'xiangqi', timeControl: { initialMs: 600_000, incrementMs: 5_000 } },
      }),
    ]);
    const panel = await openPanel();
    expect(onlineFetches()).toBe(1);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-friends-nav]')?.classList).toContain('friends-nav-open');
    expect(panel.getAttribute('role')).toBe('menu');
    expect(panel.querySelector('.friends-nav-header')?.textContent).toBe('2 friends online');

    const rows = [...panel.querySelectorAll<HTMLElement>('.friends-nav-row')];
    expect(rows.map((row) => row.querySelector('.friends-nav-name')?.textContent)).toEqual([
      'Amy',
      'Zed',
    ]);
    const amy = rows[0]!.querySelector<HTMLAnchorElement>('.friends-nav-link')!;
    expect(amy.getAttribute('href')).toBe('/@/amy');
    expect(amy.querySelector('.friends-nav-dot')).not.toBeNull();
    expect(amy.querySelector('.title-badge')).not.toBeNull();
    expect(rows[0]!.querySelector('.friends-nav-watch')).toBeNull();
    // Not in a game: one action, Challenge.
    const challenge = rows[0]!.querySelector<HTMLButtonElement>('.friends-nav-challenge');
    expect(challenge?.textContent).toBe('Challenge');
    expect(challenge?.getAttribute('aria-label')).toBe('Challenge Amy');
    expect(rows[0]!.querySelectorAll('.friends-nav-action')).toHaveLength(1);
    // The game they are in, with its pace.
    expect(rows[1]!.querySelector('.friends-nav-activity')?.textContent).toMatch(
      /^Playing .+ · 10\+5$/,
    );
    expect(rows[1]!.querySelector('.friends-nav-challenge')).toBeNull();

    const watch = rows[1]!.querySelector<HTMLAnchorElement>('.friends-nav-watch')!;
    expect(watch.getAttribute('href')).toBe('/room/r%201');
    expect(watch.textContent).toBe('Watch');
    expect(watch.getAttribute('aria-label')).toBe('Watch Zed play');

    const all = panel.querySelector<HTMLAnchorElement>('.friends-nav-all')!;
    expect(all.getAttribute('href')).toBe('/following');
    expect(all.textContent).toBe('All friends');

    expect(trackMock).toHaveBeenCalledWith('friends_menu_opened', { online: 2, surface: 'header' });
    watch.addEventListener('click', (event) => event.preventDefault());
    watch.click();
    expect(trackMock).toHaveBeenCalledWith('friends_watch_clicked', { surface: 'header' });
  });

  it('never links a room that is not a room page', async () => {
    await signedInBar([friend({ playing: true, roomUrl: 'https://evil.example/room/x' })]);
    const panel = await openPanel();
    expect(panel.querySelector('.friends-nav-watch')).toBeNull();
  });

  it('shows the empty state with guidance and the All friends link', async () => {
    await signedInBar([]);
    const panel = await openPanel();
    expect(panel.querySelector('.friends-nav-header')?.textContent).toBe('0 friends online');
    expect(panel.querySelector('.friends-nav-empty-title')?.textContent).toBe('No friends online');
    expect(panel.querySelector('.friends-nav-empty-hint')?.textContent).toContain('Follow players');
    expect(panel.querySelector('.friends-nav-last-seen')).toBeNull();
    expect(panel.querySelector('.friends-nav-recent')).toBeNull();
    expect(panel.querySelector('.friends-nav-your-move')).toBeNull();
    expect(panel.querySelector('.friends-nav-all')?.getAttribute('href')).toBe('/following');
    expect(trackMock).toHaveBeenCalledWith('friends_menu_opened', { online: 0, surface: 'header' });
  });

  it('with nobody online, names who was on last and offers recent opponents to follow', async () => {
    await signedInBar([], {
      lastSeen: {
        handle: 'amy',
        displayName: 'Amy',
        lastSeenAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      },
      recentOpponents: [
        {
          handle: 'bo',
          displayName: 'Bo',
          flair: 'not-a-flair-key',
          games: 3,
          lastGameAt: new Date().toISOString(),
        },
        { handle: 'cy', displayName: 'Cy', games: 1, lastGameAt: new Date().toISOString() },
      ],
    });
    const panel = await openPanel();
    const lastSeen = panel.querySelector('.friends-nav-last-seen');
    expect(lastSeen?.textContent).toBe('Amy was online 3 hours ago');
    expect(lastSeen?.querySelector('a')?.getAttribute('href')).toBe('/@/amy');
    // The guidance hint gives way to the useful lines.
    expect(panel.querySelector('.friends-nav-empty-hint')).toBeNull();

    expect(panel.querySelector('.friends-nav-subhead')?.textContent).toBe('Recent opponents');
    const rows = [...panel.querySelectorAll<HTMLElement>('.friends-nav-recent .friends-nav-row')];
    expect(rows.map((row) => row.querySelector('.friends-nav-name')?.textContent)).toEqual([
      'Bo',
      'Cy',
    ]);
    expect(rows[0]!.querySelector('.friends-nav-activity')?.textContent).toBe('3 games');
    expect(rows[1]!.querySelector('.friends-nav-activity')?.textContent).toBe('1 game');
    // An unknown flair key falls back to the letter disc.
    expect(rows[0]!.querySelector('.friend-avatar-letter')?.textContent).toBe('B');

    const follow = rows[0]!.querySelector<HTMLButtonElement>('.friends-nav-follow')!;
    expect(follow.textContent).toBe('Follow');
    follow.click();
    await flush();
    expect(followPosts).toEqual(['/api/users/bo/follow']);
    expect(follow.textContent).toBe('Following');
    expect(follow.hasAttribute('data-followed')).toBe(true);
    expect(trackMock).toHaveBeenCalledWith('friends_follow_clicked', { surface: 'header' });
  });

  it('counts the friend games waiting on your move in the footer', async () => {
    await signedInBar([friend()], { yourMoveCount: 2 });
    const panel = await openPanel();
    const yourMove = panel.querySelector<HTMLAnchorElement>('.friends-nav-your-move');
    expect(yourMove?.textContent).toBe('Your move in 2 friend games');
    expect(yourMove?.getAttribute('href')).toBe('/correspondence');
  });

  it('puts a flair in the avatar disc, else the first letter', async () => {
    const { FLAIR_KEYS } = await import('./flair.js');
    const flairKey = [...FLAIR_KEYS][0]!;
    await signedInBar([
      friend({ handle: 'amy', displayName: 'amy', flair: flairKey }),
      friend({ handle: 'zed', displayName: 'zed' }),
    ]);
    const panel = await openPanel();
    const [amy, zed] = [...panel.querySelectorAll<HTMLElement>('.friends-nav-row .friend-avatar')];
    expect(amy!.classList).toContain('friend-avatar-flair');
    expect(amy!.querySelector('.flair')).not.toBeNull();
    expect(zed!.classList).toContain('friend-avatar-letter');
    expect(zed!.textContent).toBe('Z');
  });

  it('says so when the list cannot load', async () => {
    await signedInBar('fail');
    const panel = await openPanel();
    expect(panel.querySelector('.friends-nav-note')?.textContent).toBe(
      'Could not load friends. Try again.',
    );
    expect(trackMock).not.toHaveBeenCalledWith('friends_menu_opened', expect.anything());
  });

  it('closes on Escape, on an outside click and on a second click, and refetches on reopen', async () => {
    await signedInBar([friend()]);
    const control = () => document.querySelector('[data-friends-nav]')!;

    await openPanel();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(control().classList).not.toContain('friends-nav-open');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');

    await openPanel();
    document.body.click();
    expect(control().classList).not.toContain('friends-nav-open');

    await openPanel();
    trigger().click();
    expect(control().classList).not.toContain('friends-nav-open');
    expect(onlineFetches()).toBe(3);
  });
});

describe('phone site menu Friends count', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    vi.resetModules();
    trackMock.mockClear();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    document.body.innerHTML = '';
  });

  afterEach(async () => {
    const { closeSiteMenu } = await import('./site-shell.js');
    closeSiteMenu({ restoreFocus: false });
    const { setAccountNavUser } = await import('./account-nav.js');
    setAccountNavUser(null);
    window.matchMedia = originalMatchMedia;
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  async function openPhoneMenu(friends: Friend[]): Promise<HTMLAnchorElement> {
    stubFetch(friends);
    const { accountNav, shell } = await load();
    window.matchMedia = ((query: string) =>
      ({
        matches: query === shell.navPhoneMediaQuery,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      }) as unknown as MediaQueryList) as typeof window.matchMedia;
    accountNav.initializeAccountNav();
    const nav = shell.buildNav('en');
    document.body.append(nav);
    accountNav.setAccountNavUser(testUser('me') as never);
    await flush();
    shell.openSiteMenu(nav.querySelector<HTMLElement>('.site-nav-toggle')!, 'en');
    await flush();
    const link = document.querySelector<HTMLAnchorElement>(
      '#site-menu a.site-menu-link[data-nav-href="/following"]',
    );
    if (!link) throw new Error('no Friends item in the site menu');
    return link;
  }

  it('shows how many friends are online when any are', async () => {
    const link = await openPhoneMenu([friend(), friend({ handle: 'zed' })]);
    expect(link.querySelector('.site-menu-count')?.textContent).toBe('2 online');
    expect(trackMock).toHaveBeenCalledWith('friends_menu_opened', { online: 2, surface: 'menu' });
  });

  it('shows no count when none are', async () => {
    const link = await openPhoneMenu([]);
    expect(link.querySelector('.site-menu-count')).toBeNull();
    expect(link.textContent).toBe('Friends');
  });
});

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}
