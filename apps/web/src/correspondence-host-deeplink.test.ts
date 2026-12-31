import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostInfo as Info } from './correspondence-host.js';
import { hostDeepLinkGame, parseHostDeepLink } from './correspondence-host.js';
import type { AuthUser } from './site-shell.js';

vi.mock('./challenge-dialog.js', () => ({ openChallengeDialog: vi.fn() }));

const { mountCorrespondence } = await import('./correspondence.js');
const { setInlineSignInFormLoaderForTest } = await import('./inline-sign-in.js');

// /correspondence?play=host&game=<id> (2026-12-08): another site's "Play me"
// tiles open the Play Brian window with that game picked. An id the host does not
// offer is ignored, never mapped to another variant.
function info(overrides: Partial<Info> = {}): Info {
  return {
    host: { handle: 'brianhliou', displayName: 'brianhliou' },
    daysPerMove: 2,
    gameSpecIds: ['xiangqi', 'jieqi'],
    limits: { perPlayer: 2, total: 30 },
    signedIn: true,
    isHost: false,
    canPlay: true,
    reason: null,
    ...overrides,
  };
}

const hostWindow = (): HTMLElement | null => document.querySelector('.play-host-dialog');
const pickedGame = (): string | undefined =>
  hostWindow()?.querySelector<HTMLElement>('.play-host-game.selected')?.dataset.gameSpec;
function closeHostWindow(): void {
  document.querySelector<HTMLButtonElement>('.play-host-close')?.click();
}

describe('parseHostDeepLink', () => {
  it('reads play=host and the game, beside other params', () => {
    expect(parseHostDeepLink('?play=host&game=jieqi')).toEqual({ gameSpecId: 'jieqi' });
    expect(parseHostDeepLink('?utm_source=blog&play=host&utm_medium=referral&game=jieqi')).toEqual({
      gameSpecId: 'jieqi',
    });
    expect(parseHostDeepLink('?play=host')).toEqual({ gameSpecId: null });
    expect(parseHostDeepLink('?play=host&game=')).toEqual({ gameSpecId: null });
  });

  it('is null unless the link asks for the host', () => {
    expect(parseHostDeepLink('')).toBeNull();
    expect(parseHostDeepLink('?game=jieqi')).toBeNull();
    expect(parseHostDeepLink('?play=computer&game=jieqi')).toBeNull();
    expect(parseHostDeepLink('?utm_source=blog')).toBeNull();
  });
});

describe('hostDeepLinkGame', () => {
  it('keeps only a game the card offers', () => {
    expect(hostDeepLinkGame('jieqi', ['xiangqi', 'jieqi'])).toBe('jieqi');
    expect(hostDeepLinkGame('banqi', ['xiangqi', 'jieqi'])).toBeNull();
    expect(hostDeepLinkGame('not-a-variant', ['xiangqi', 'jieqi'])).toBeNull();
    expect(hostDeepLinkGame(null, ['xiangqi'])).toBeNull();
  });
});

// The page: the link points at the host's card or tile and opens the Play Brian
// window on its game, signed in or out, once.
let signedIn = false;

function stubFetch(hostOverrides: Record<string, unknown> = {}): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input);
      const path = url.split('?')[0] ?? url;
      if (path === '/api/correspondence/games') {
        return signedIn
          ? new Response(JSON.stringify({ games: [], yourMoveCount: 0 }), { status: 200 })
          : new Response('{}', { status: 401 });
      }
      if (path === '/api/correspondence/seeks')
        return new Response(JSON.stringify({ seeks: [] }), { status: 200 });
      if (path === '/api/correspondence/host')
        return new Response(
          JSON.stringify({ enabled: true, ...info({ signedIn }), ...hostOverrides }),
          { status: 200 },
        );
      return new Response('{}', { status: 404 });
    }),
  );
}

function stubSignInForm(
  _source: unknown,
  onAuth: (user: AuthUser) => void,
  onSession: (user: AuthUser) => void,
): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'stub-sign-in';
  button.addEventListener('click', () => {
    const user = { id: 'user-inline', handle: 'inline' } as AuthUser;
    signedIn = true;
    onSession(user);
    onAuth(user);
  });
  return button;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(): Promise<HTMLElement> {
  const root = document.createElement('div');
  document.body.append(root);
  await mountCorrespondence(root);
  await settle();
  return root;
}

describe('correspondence page ?play=host', () => {
  // jsdom has no scrollIntoView; record which element the page scrolls to.
  const scrolledTo: Element[] = [];
  beforeEach(() => {
    scrolledTo.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this);
    };
  });

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    vi.unstubAllGlobals();
    setInlineSignInFormLoaderForTest(null);
    closeHostWindow();
    document.body.replaceChildren();
    signedIn = false;
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['a guest', false, '.correspondence-host'],
    ['a signed-in player', true, '.correspondence-launcher'],
  ])('opens the window on the linked game for %s', async (_label, account, selector) => {
    window.history.replaceState(null, '', '/correspondence?play=host&game=jieqi&utm_source=blog');
    signedIn = account;
    stubFetch();
    const root = await mount();
    await vi.waitFor(() => expect(pickedGame()).toBe('jieqi'));
    await vi.waitFor(() =>
      expect(root.querySelector(`${selector}.is-linked`)).toBe(scrolledTo.at(-1)),
    );
    // Asked for once: a reload or a closed window does not bring it back.
    expect(window.location.search).toBe('?utm_source=blog');
  });

  it.each(['?play=host', '?play=host&game=chess-but-wrong', '?play=host&game=banqi'])(
    'opens on the host’s first game when %s names none he plays',
    async (search) => {
      window.history.replaceState(null, '', `/correspondence${search}`);
      signedIn = true;
      stubFetch();
      await mount();
      await vi.waitFor(() => expect(pickedGame()).toBe('xiangqi'));
    },
  );

  it('a full host only points at the tile, which says why', async () => {
    window.history.replaceState(null, '', '/correspondence?play=host&game=jieqi');
    signedIn = true;
    stubFetch({ canPlay: false, reason: 'host_full' });
    const root = await mount();
    await vi.waitFor(() =>
      expect(root.querySelector('.correspondence-launcher.is-linked')).not.toBeNull(),
    );
    expect(hostWindow()).toBeNull();
  });
});

// Signed out, the host card alone read as a page for playing one person
// (2026-12-10): the post-a-game card for anyone always comes first.
describe('signed-out offers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setInlineSignInFormLoaderForTest(null);
    closeHostWindow();
    document.body.replaceChildren();
    signedIn = false;
    window.history.replaceState(null, '', '/');
  });

  const offerTitles = (root: HTMLElement): (string | null)[] =>
    [...root.querySelectorAll('.is-signed-out > .correspondence-offers > section h2')].map(
      (el) => el.textContent,
    );

  it('leads with playing anyone, then the host', async () => {
    window.history.replaceState(null, '', '/correspondence');
    stubFetch();
    const root = await mount();
    expect(offerTitles(root)).toEqual(['Play anyone', 'Play Brian H. Liou']);
  });

  it('still offers playing anyone when the host offer is off', async () => {
    window.history.replaceState(null, '', '/correspondence');
    stubFetch();
    const base = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) =>
        String(input).startsWith('/api/correspondence/host')
          ? new Response(JSON.stringify({ error: 'host_disabled' }), { status: 404 })
          : base(input),
      ),
    );
    const root = await mount();
    expect(offerTitles(root)).toEqual(['Play anyone']);
  });

  it('signing in from the anyone card opens the post-a-seek dialog', async () => {
    window.history.replaceState(null, '', '/correspondence');
    stubFetch();
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    const root = await mount();
    const signIn = root.querySelector<HTMLAnchorElement>(
      '.correspondence-anyone a.correspondence-host-signin',
    );
    expect(signIn?.getAttribute('href')).toContain(encodeURIComponent('/correspondence?new=1'));
    signIn!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
    document.querySelector<HTMLButtonElement>('.stub-sign-in')!.click();
    await settle();

    expect(root.querySelector('.correspondence-shell.is-signed-out')).toBeNull();
    await vi.waitFor(() =>
      expect(
        root.querySelector<HTMLDialogElement>('dialog[open] form.correspondence-seek-form'),
      ).not.toBeNull(),
    );
    expect(hostWindow()).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('the host card opens the window in place, with no sign-in first', async () => {
    window.history.replaceState(null, '', '/correspondence?utm_source=blog');
    stubFetch();
    const root = await mount();
    root.querySelector<HTMLButtonElement>('.correspondence-host-signin:not(a)')!.click();
    expect(pickedGame()).toBe('xiangqi');
    expect(document.querySelector('.inline-sign-in')).toBeNull();
    expect(window.location.search).toBe('?utm_source=blog');
  });
});
