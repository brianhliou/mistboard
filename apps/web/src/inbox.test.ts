import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('fitComposerInput', () => {
  function textarea(scrollHeight: number): HTMLTextAreaElement {
    const input = document.createElement('textarea');
    Object.defineProperty(input, 'scrollHeight', { configurable: true, value: scrollHeight });
    Object.defineProperty(input, 'offsetHeight', { configurable: true, value: 56 });
    Object.defineProperty(input, 'clientHeight', { configurable: true, value: 54 });
    return input;
  }

  it('keeps one line as a pill with no scrollbar', async () => {
    const { fitComposerInput } = await import('./inbox.js');
    const input = textarea(54);
    fitComposerInput(input);
    expect(input.style.height).toBe('56px');
    expect(input.classList.contains('is-multiline')).toBe(false);
    expect(input.style.overflowY).toBe('hidden');
  });

  it('grows with a multi-line message and drops the pill shape', async () => {
    const { fitComposerInput } = await import('./inbox.js');
    const input = textarea(140);
    fitComposerInput(input);
    expect(input.style.height).toBe('142px');
    expect(input.classList.contains('is-multiline')).toBe(true);
    expect(input.style.overflowY).toBe('hidden');
  });

  it('caps the height and scrolls past it', async () => {
    const { fitComposerInput } = await import('./inbox.js');
    const input = textarea(600);
    fitComposerInput(input);
    expect(input.style.height).toBe('220px');
    expect(input.style.overflowY).toBe('auto');
  });
});

describe('formatDay', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes today the same way as earlier days', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 8, 6, 23));
    const { formatDay } = await import('./inbox.js');
    const today = formatDay(new Date(2026, 11, 8, 6, 23).toISOString(), 'en');
    const earlier = formatDay(new Date(2026, 11, 6, 20, 51).toISOString(), 'en');
    expect(earlier).toBe('Dec 6, 2026');
    expect(today).toBe('Dec 8, 2026');
  });
});

describe('inbox page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-05T21:00:00Z'));
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, '', '/inbox');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('renders a unified searchable thread rail with online status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: testUser('dev-testing') });
        if (url === '/api/players/online') {
          return jsonResponse({ players: [{ handle: 'ana', displayName: 'Ana' }] });
        }
        if (url === '/api/inbox') {
          return jsonResponse({
            threads: [
              thread('ana', 'Ana', 'all good, just bad luck', false),
              thread('dana', 'Dana', 'gg', true),
            ],
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');

    await mountInbox(root, null);

    const search = root.querySelector<HTMLInputElement>('.inbox-search-input');
    expect(search?.placeholder).toBe('Search or start new conversation');
    expect(root.querySelectorAll('.inbox-thread')).toHaveLength(2);
    expect(root.querySelector('.inbox-thread .inbox-presence-online')).not.toBeNull();

    search!.value = 'new_player';
    search!.dispatchEvent(new Event('input', { bubbles: true }));

    expect(root.querySelectorAll('.inbox-thread')).toHaveLength(1);
    expect(root.querySelector<HTMLAnchorElement>('.inbox-thread-new')?.href).toContain(
      '/inbox/new_player',
    );
    expect(root.textContent).toContain('Start a new conversation');
  });

  function stubTwoThreads(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/me') return jsonResponse({ user: testUser('dev-testing') });
      if (url === '/api/players/online') return jsonResponse({ players: [] });
      if (url === '/api/inbox') {
        return jsonResponse({
          threads: [thread('ana', 'Ana', 'gg', true), thread('dana', 'Dana', 'hi', true)],
        });
      }
      if (url === '/api/inbox/ana') {
        return jsonResponse({
          other: { handle: 'ana', displayName: 'Ana' },
          messages: [
            { id: 'm1', fromMe: false, bodyText: 'gg', createdAt: '2026-07-05T20:00:00Z' },
          ],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('opens the newest conversation on a bare /inbox when both panes show', async () => {
    stubTwoThreads();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');

    await mountInbox(root, null);

    expect(root.querySelector('.inbox-bubble-text')?.textContent).toBe('gg');
    expect(root.querySelector('.inbox-thread-active')?.textContent).toContain('Ana');
    expect(root.querySelectorAll('.inbox-thread-unread')).toHaveLength(1);
    expect(window.location.pathname).toBe('/inbox/ana');
  });

  it('keeps a bare /inbox on the list on a phone, and reads nothing', async () => {
    const fetchMock = stubTwoThreads();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');

    await mountInbox(root, null);

    expect(root.querySelector('.inbox-shell')?.classList.contains('inbox-has-convo')).toBe(false);
    expect(root.querySelectorAll('.inbox-thread-unread')).toHaveLength(2);
    expect(window.location.pathname).toBe('/inbox');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain('/api/inbox/ana');
  });

  it('opens your inbox, not "Player not found", at your own address', async () => {
    const fetchMock = stubTwoThreads();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    window.history.replaceState(null, '', '/inbox/Dev-Testing');
    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');

    await mountInbox(root, 'Dev-Testing');

    expect(root.textContent).not.toContain('Player not found');
    expect(root.querySelector('.inbox-bubble-text')?.textContent).toBe('gg');
    expect(window.location.pathname).toBe('/inbox/ana');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(
      '/api/inbox/Dev-Testing',
    );
  });

  it('shows the list at your own address on a phone', async () => {
    stubTwoThreads();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    window.history.replaceState(null, '', '/inbox/dev-testing');
    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');

    await mountInbox(root, 'dev-testing');

    expect(root.querySelector('.inbox-shell')?.classList.contains('inbox-has-convo')).toBe(false);
    expect(root.textContent).not.toContain('Player not found');
    expect(window.location.pathname).toBe('/inbox');
  });

  it('reflects live onlineHandles on the start-new-conversation row', async () => {
    let onlinePlayers = [{ handle: 'New_Player', displayName: 'New Player' }];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: testUser('dev-testing') });
        if (url === '/api/players/online') return jsonResponse({ players: onlinePlayers });
        if (url === '/api/inbox') return jsonResponse({ threads: [] });
        return jsonResponse({}, 404);
      }),
    );

    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');

    await mountInbox(root, null);

    const search = root.querySelector<HTMLInputElement>('.inbox-search-input');
    search!.value = 'new_player';
    search!.dispatchEvent(new Event('input', { bubbles: true }));

    const newRowAvatar = root.querySelector<HTMLElement>(
      '.inbox-thread-new .inbox-presence-avatar',
    );
    expect(newRowAvatar?.classList.contains('inbox-presence-online')).toBe(true);
    expect(newRowAvatar?.getAttribute('aria-label')).toBe('Online');

    onlinePlayers = [];
    await vi.advanceTimersByTimeAsync(30_000);

    expect(newRowAvatar?.classList.contains('inbox-presence-online')).toBe(false);
    expect(newRowAvatar?.getAttribute('aria-label')).toBe('Offline');
  });

  it("draws each player's flair as their avatar, with the online dot on its corner (#1429)", async () => {
    let onlinePlayers: { handle: string; displayName: string; flair?: string | null }[] = [
      { handle: 'ana', displayName: 'Ana', flair: 'zodiac-tiger' },
      { handle: 'New_Player', displayName: 'New Player', flair: 'zodiac-rat' },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: testUser('dev-testing') });
        if (url === '/api/players/online') return jsonResponse({ players: onlinePlayers });
        if (url === '/api/inbox') {
          return jsonResponse({
            threads: [
              thread('ana', 'Ana', 'gg', false, 'zodiac-tiger'),
              thread('dana', 'Dana', 'hi', false, null),
            ],
          });
        }
        if (url === '/api/inbox/ana') {
          return jsonResponse({
            other: { handle: 'ana', displayName: 'Ana', flair: 'zodiac-tiger' },
            messages: [],
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');
    await mountInbox(root, 'ana');

    const rowAvatar = (handle: string) =>
      root.querySelector<HTMLElement>(`.inbox-thread[href="/inbox/${handle}"] .player-avatar`);
    const ana = rowAvatar('ana');
    const dana = rowAvatar('dana');
    const header = root.querySelector<HTMLElement>('.inbox-convo-avatar');

    // Zodiac flair is the animal on its own disc; no flair is the letter.
    expect(ana?.dataset.avatarKind).toBe('zodiac');
    expect(ana?.classList.contains('inbox-presence-avatar')).toBe(true);
    expect(ana?.style.getPropertyValue('--player-avatar-size')).toBe('30px');
    expect(dana?.dataset.avatarKind).toBe('letter');
    expect(dana?.textContent).toBe('D');
    expect(header?.dataset.avatarKind).toBe('zodiac');
    expect(header?.style.getPropertyValue('--player-avatar-size')).toBe('36px');

    // Presence is the shared online dot on the avatar, not a recoloured disc.
    expect(ana?.querySelectorAll(':scope > .friends-nav-dot')).toHaveLength(1);
    expect(header?.querySelectorAll(':scope > .friends-nav-dot')).toHaveLength(1);
    expect(dana?.querySelector('.friends-nav-dot')).toBeNull();
    expect(dana?.getAttribute('aria-label')).toBe('Offline');

    // Ana goes offline: the dot leaves both avatars and the flair stays.
    onlinePlayers = [];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ana?.querySelector('.friends-nav-dot')).toBeNull();
    expect(header?.querySelector('.friends-nav-dot')).toBeNull();
    expect(ana?.classList.contains('inbox-presence-online')).toBe(false);
    expect(ana?.dataset.avatarKind).toBe('zodiac');

    // And comes back: one dot again, never a second.
    onlinePlayers = [{ handle: 'ana', displayName: 'Ana', flair: 'zodiac-tiger' }];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ana?.querySelectorAll(':scope > .friends-nav-dot')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ana?.querySelectorAll(':scope > .friends-nav-dot')).toHaveLength(1);

    // The start-a-conversation row takes the flair from the online list.
    onlinePlayers = [{ handle: 'New_Player', displayName: 'New Player', flair: 'zodiac-rat' }];
    await vi.advanceTimersByTimeAsync(30_000);
    const search = root.querySelector<HTMLInputElement>('.inbox-search-input');
    search!.value = 'new_player';
    search!.dispatchEvent(new Event('input', { bubbles: true }));
    const newRow = root.querySelector<HTMLElement>('.inbox-thread-new .player-avatar');
    expect(newRow?.dataset.avatarKind).toBe('zodiac');
    expect(newRow?.querySelector('.friends-nav-dot')).not.toBeNull();

    // An offline handle with no thread is its first letter.
    search!.value = 'zed';
    search!.dispatchEvent(new Event('input', { bubbles: true }));
    const offlineRow = root.querySelector<HTMLElement>('.inbox-thread-new .player-avatar');
    expect(offlineRow?.dataset.avatarKind).toBe('letter');
    expect(offlineRow?.textContent).toBe('Z');
  });

  it('syncs both the rail and open conversation header on poll, visibilitychange, and incoming messages', async () => {
    let onlinePlayers: { handle: string; displayName: string }[] = [
      { handle: 'Ana', displayName: 'Ana' },
    ];
    let messages = [
      {
        id: 'm1',
        fromMe: false,
        bodyText: 'hello',
        createdAt: '2026-07-05T20:00:00Z',
      },
    ];
    let threadUnread = true;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/me') return jsonResponse({ user: testUser('dev-testing') });
        if (url === '/api/players/online') return jsonResponse({ players: onlinePlayers });
        if (url === '/api/inbox') {
          return jsonResponse({
            threads: [thread('ana', 'Ana', messages.at(-1)?.bodyText ?? '', threadUnread)],
          });
        }
        if (url === '/api/inbox/ana') {
          threadUnread = false;
          return jsonResponse({
            other: { handle: 'ana', displayName: 'Ana' },
            messages,
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');

    await mountInbox(root, 'ana');

    const railAvatar = () =>
      root.querySelector<HTMLElement>('.inbox-thread .inbox-presence-avatar');
    const headerAvatar = () => root.querySelector<HTMLElement>('.inbox-convo-avatar');

    // Opening the unread conversation clears the sidebar unread state too.
    expect(root.querySelector('.inbox-thread-unread')).toBeNull();

    // Initial load: both avatars show online (matched case-insensitively).
    expect(railAvatar()?.classList.contains('inbox-presence-online')).toBe(true);
    expect(headerAvatar()?.classList.contains('inbox-presence-online')).toBe(true);
    expect(headerAvatar()?.getAttribute('aria-label')).toBe('Online');
    expect(railAvatar()?.querySelector('.friends-nav-dot')).not.toBeNull();
    expect(headerAvatar()?.querySelector('.friends-nav-dot')).not.toBeNull();

    // 1. Presence poll: Ana goes offline -> both rail and header update together.
    onlinePlayers = [];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(railAvatar()?.classList.contains('inbox-presence-online')).toBe(false);
    expect(headerAvatar()?.classList.contains('inbox-presence-online')).toBe(false);
    expect(railAvatar()?.getAttribute('aria-label')).toBe('Offline');
    expect(headerAvatar()?.getAttribute('aria-label')).toBe('Offline');
    expect(railAvatar()?.querySelector('.friends-nav-dot')).toBeNull();
    expect(headerAvatar()?.querySelector('.friends-nav-dot')).toBeNull();

    // 2. Returning to a visible tab immediately refreshes both avatars.
    onlinePlayers = [{ handle: 'ana', displayName: 'Ana' }];
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => {
      expect(headerAvatar()?.classList.contains('inbox-presence-online')).toBe(true);
    });
    expect(railAvatar()?.classList.contains('inbox-presence-online')).toBe(true);

    // 3. Incoming message during the 4s conversation poll refreshes presence immediately.
    onlinePlayers = [];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(headerAvatar()?.classList.contains('inbox-presence-online')).toBe(false);

    onlinePlayers = [{ handle: 'ana', displayName: 'Ana' }];
    messages = [
      ...messages,
      {
        id: 'm2',
        fromMe: false,
        bodyText: 'back online!',
        createdAt: '2026-07-05T21:01:00Z',
      },
    ];
    await vi.advanceTimersByTimeAsync(4000);
    await vi.waitFor(() => {
      expect(railAvatar()?.classList.contains('inbox-presence-online')).toBe(true);
      expect(headerAvatar()?.classList.contains('inbox-presence-online')).toBe(true);
    });
  });

  it('keeps the composer focused while a message is in flight, and sends it once', async () => {
    // A tap on send blurred the text field (a phone closed its keyboard) and
    // the finally block focused it again, so the page jumped on every send;
    // Enter during the round trip posted the message a second time.
    let releasePost: (() => void) | undefined;
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: { method?: string }) => {
        const url = String(input);
        if (url === '/api/inbox/ana' && init?.method === 'POST') {
          posts += 1;
          await new Promise<void>((resolve) => {
            releasePost = resolve;
          });
          return jsonResponse({
            message: { id: 'm2', fromMe: true, bodyText: 'hi', createdAt: '2026-07-05T21:00:00Z' },
          });
        }
        if (url === '/api/auth/me') return jsonResponse({ user: testUser('dev-testing') });
        if (url === '/api/players/online') return jsonResponse({ players: [] });
        if (url === '/api/inbox')
          return jsonResponse({ threads: [thread('ana', 'Ana', 'x', false)] });
        if (url === '/api/inbox/ana') {
          return jsonResponse({ other: { handle: 'ana', displayName: 'Ana' }, messages: [] });
        }
        return jsonResponse({}, 404);
      }),
    );

    const { mountInbox } = await import('./inbox.js');
    const root = document.querySelector<HTMLElement>('#app');
    if (!root) throw new Error('missing root');
    await mountInbox(root, 'ana');

    const input = root.querySelector<HTMLTextAreaElement>('.inbox-input');
    const send = root.querySelector<HTMLButtonElement>('.inbox-send');
    if (!input || !send) throw new Error('missing composer');
    expect(send.getAttribute('aria-label')).toBe('Send');
    expect(input.enterKeyHint).toBe('send');
    // Dimmed while there is nothing to send.
    expect(send.getAttribute('aria-disabled')).toBe('true');

    input.focus();
    input.value = 'hi';
    input.dispatchEvent(new Event('input'));
    expect(send.hasAttribute('aria-disabled')).toBe(false);

    // Pressing the button does not move focus off the text field.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    send.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);

    send.click();
    await vi.waitFor(() => expect(releasePost).toBeTypeOf('function'));
    expect(input.disabled).toBe(false);
    expect(send.disabled).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(send.classList.contains('is-sending')).toBe(true);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    send.click();
    expect(posts).toBe(1);

    releasePost?.();
    await vi.waitFor(() => {
      expect(root.querySelectorAll('.inbox-message-mine')).toHaveLength(1);
    });
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(send.classList.contains('is-sending')).toBe(false);
    expect(send.getAttribute('aria-disabled')).toBe('true');
  });

  it('uses a left-edge accent bar instead of a circular dot for unread threads', () => {
    const css = readFileSync(resolve(__dirname, 'inbox.css'), 'utf-8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    expect(css).not.toContain('.inbox-thread-unread .inbox-thread-handle::after');
    expect(css).toContain('.inbox-thread-unread {');
    expect(css).toContain('box-shadow: inset 3px 0 0 var(--site-accent);');
  });
});

function thread(
  handle: string,
  displayName: string,
  lastText: string,
  unread: boolean,
  flair: string | null = null,
) {
  return {
    other: { handle, displayName, flair },
    lastText,
    lastFromMe: false,
    lastAt: '2026-07-05T20:00:00Z',
    unread,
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
    accountRole: 'player',
    locale: null,
    dmPolicy: 'always',
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}
