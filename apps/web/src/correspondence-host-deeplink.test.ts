import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostDeepLinkGame, parseHostDeepLink } from './correspondence-host.js';
import type { AuthUser } from './site-shell.js';

vi.mock('./challenge-dialog.js', () => ({ openChallengeDialog: vi.fn() }));

const { buildHostCard, buildHostLauncher, mountCorrespondence } = await import(
  './correspondence.js'
);
const { setInlineSignInFormLoaderForTest } = await import('./inline-sign-in.js');

type Info = Parameters<typeof buildHostCard>[0];

// /correspondence?play=host&game=<id> (2026-12-08): another site's "Play me"
// tiles open the host card with that game picked. An id the host does not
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

function pickedVariant(root: ParentNode): string | undefined {
  return root.querySelector<HTMLSelectElement>('select.correspondence-seek-variant-select')?.value;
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

describe('host card preselect', () => {
  it('picks the linked game the host offers', () => {
    const card = buildHostCard(info(), { preselect: 'jieqi' });
    expect(pickedVariant(card)).toBe('jieqi');
    expect(card.querySelector('.landing-variant-row-name')?.textContent).toBe('Jieqi');
  });

  it('ignores a game the host does not offer, or an unknown id', () => {
    // Banqi is a real correspondence variant, but not one this host plays.
    expect(pickedVariant(buildHostCard(info(), { preselect: 'banqi' }))).toBe('xiangqi');
    expect(pickedVariant(buildHostCard(info(), { preselect: 'not-a-variant' }))).toBe('xiangqi');
    expect(pickedVariant(buildHostCard(info()))).toBe('xiangqi');
  });

  it('signed out, the button names the linked game', () => {
    const label = (preselect?: string) =>
      buildHostCard(info({ signedIn: false }), { preselect }).querySelector(
        'a.correspondence-host-signin',
      )?.textContent;
    expect(label('jieqi')).toBe('Sign in to play Jieqi');
    expect(label('not-a-variant')).toBe('Sign in to play');
    expect(label('banqi')).toBe('Sign in to play');
    expect(label()).toBe('Sign in to play');
  });

  it('the signed-in tile carries the pick into its dialog', () => {
    const { tile } = buildHostLauncher(info(), { preselect: 'jieqi' });
    expect(pickedVariant(tile.querySelector('dialog')!)).toBe('jieqi');
  });
});

// The page: signed out, the card is pointed at and its button names the game;
// the inline sign-in redraws the page in place, and the signed-in draw opens the
// host form with the same game picked.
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

function hostDialog(root: HTMLElement): HTMLDialogElement | null {
  return root.querySelector<HTMLDialogElement>(
    '.correspondence-launcher dialog:has(.correspondence-host)',
  );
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
    document.body.replaceChildren();
    signedIn = false;
    window.history.replaceState(null, '', '/');
  });

  it('keeps the linked game through the inline sign-in', async () => {
    window.history.replaceState(null, '', '/correspondence?play=host&game=jieqi&utm_source=blog');
    stubFetch();
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    const root = await mount();

    const card = root.querySelector<HTMLElement>(
      '.correspondence-shell.is-signed-out .correspondence-host',
    );
    const signIn = card?.querySelector<HTMLAnchorElement>('a.correspondence-host-signin');
    expect(signIn?.textContent).toBe('Sign in to play Jieqi');
    await vi.waitFor(() => expect(card?.classList.contains('is-linked')).toBe(true));

    signIn!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
    document.querySelector<HTMLButtonElement>('.stub-sign-in')!.click();
    await settle();

    expect(root.querySelector('.correspondence-shell.is-signed-out')).toBeNull();
    await vi.waitFor(() => expect(hostDialog(root)?.open).toBe(true));
    expect(pickedVariant(hostDialog(root)!)).toBe('jieqi');
    // The redraw lands back on the host tile, not on the seeks above it.
    const tile = hostDialog(root)!.closest('.correspondence-launcher');
    expect(scrolledTo.at(-1)).toBe(tile);
    expect(tile?.classList.contains('is-linked')).toBe(true);
    expect(window.location.search).toContain('play=host');
  });

  it('with no game, signed in, points at the tile and leaves the form closed', async () => {
    window.history.replaceState(null, '', '/correspondence?play=host');
    signedIn = true;
    stubFetch();
    const root = await mount();
    const tile = hostDialog(root)?.closest<HTMLElement>('.correspondence-launcher');
    await vi.waitFor(() => expect(tile?.classList.contains('is-linked')).toBe(true));
    expect(hostDialog(root)?.open).toBe(false);
  });

  it('an unknown game, signed in, leaves the form closed and on its default', async () => {
    window.history.replaceState(null, '', '/correspondence?play=host&game=chess-but-wrong');
    signedIn = true;
    stubFetch();
    const root = await mount();
    await settle();
    expect(hostDialog(root)?.open).toBe(false);
    expect(pickedVariant(hostDialog(root)!)).toBe('xiangqi');
  });

  it('a full host does not open the form', async () => {
    window.history.replaceState(null, '', '/correspondence?play=host&game=jieqi');
    signedIn = true;
    stubFetch({ canPlay: false, reason: 'host_full' });
    const root = await mount();
    await settle();
    expect(hostDialog(root)?.open).toBe(false);
  });
});

// Signed out, the host card alone read as a page for playing one person
// (2026-12-10): the post-a-game card for anyone always comes first.
describe('signed-out offers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setInlineSignInFormLoaderForTest(null);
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
    expect(hostDialog(root)?.open).toBe(false);
    expect(window.location.search).toBe('');
  });

  // #1355: on the plain address, signing in from the host card used to redraw
  // with the host form gone and its tile below the fold.
  it('signing in from the host card on the plain page opens the host dialog', async () => {
    window.history.replaceState(null, '', '/correspondence?utm_source=blog');
    stubFetch();
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    const root = await mount();
    const signIn = root.querySelector<HTMLAnchorElement>(
      '.correspondence-host a.correspondence-host-signin',
    );
    // A full-page sign-in comes back to the same pick.
    expect(signIn?.getAttribute('href')).toContain(
      encodeURIComponent('/correspondence?utm_source=blog&play=host&game=xiangqi'),
    );
    signIn!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
    document.querySelector<HTMLButtonElement>('.stub-sign-in')!.click();
    await settle();

    expect(root.querySelector('.correspondence-shell.is-signed-out')).toBeNull();
    await vi.waitFor(() => expect(hostDialog(root)?.open).toBe(true));
    expect(pickedVariant(hostDialog(root)!)).toBe('xiangqi');
    expect(
      root.querySelector<HTMLDialogElement>('dialog[open]:not(:has(.correspondence-host))'),
    ).toBeNull();
    expect(window.location.search).toBe('?utm_source=blog&play=host&game=xiangqi');
  });

  it('the host card sign-in changes the address only once it succeeds', async () => {
    window.history.replaceState(null, '', '/correspondence');
    stubFetch();
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    const root = await mount();
    root
      .querySelector<HTMLAnchorElement>('.correspondence-host a.correspondence-host-signin')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
    expect(window.location.search).toBe('');
  });
});
