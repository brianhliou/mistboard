import { canonicalVariantOrderIndex, type GameSpecId } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHostCard,
  buildHostLauncher,
  fetchHostInfo,
  type HostInfo,
  renderSharedOpenSeeks,
} from './correspondence.js';
import { buildGamesSeekCard } from './current-games.js';

// The /correspondence "Play the host" card (2026-10-23): one button that starts a
// casual game against the site owner, from GET/POST /api/correspondence/host.
function info(overrides: Partial<HostInfo> = {}): HostInfo {
  return {
    host: { handle: 'brianhliou', displayName: 'brianhliou' },
    daysPerMove: 2,
    gameSpecIds: ['xiangqi', 'jieqi'],
    limits: { perVariant: 1, total: 15 },
    signedIn: true,
    isHost: false,
    activeSpecsWithYou: [],
    canPlay: true,
    reason: null,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('correspondence host card', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names the host and the terms', () => {
    const card = buildHostCard(info());
    expect(card.querySelector('h2')?.textContent).toBe('Play Brian H. Liou');
    expect(card.textContent).toContain('A casual game at 2 days per move.');
    expect(card.querySelector('button[type="submit"]')?.textContent).toBe('Play Brian H. Liou');
    // The offer makes no claim about who builds the site (2026-12-08).
    expect(card.textContent).not.toMatch(/builds/);
  });

  // A casual game with the host: the pace and the reminder, not "Miss one and
  // you lose the game" (still true, but the deadline email warns first).
  it('states the deadline as a reminder, not a forfeit warning', () => {
    const notice = buildHostCard(info()).querySelector('.correspondence-deadline-notice');
    expect(notice?.textContent).toBe(
      "You'll have 2 days for each move. We'll email you a reminder before time runs out.",
    );
  });

  it('offers only the variants the server says the host plays', () => {
    const card = buildHostCard(info({ gameSpecIds: ['jieqi', 'not-a-variant'] }));
    const options = [...card.querySelectorAll('option')].map((option) => option.value);
    expect(options).toEqual(['jieqi']);
    // A single variant needs no picker.
    expect(card.querySelector('select')?.closest('[hidden]')).not.toBeNull();
    // The form is Post a seek's: the Play a game rows, tiles and side pieces.
    expect(
      card.querySelector('form.correspondence-seek-form .landing-setup-accordion'),
    ).not.toBeNull();
    expect(card.querySelector('button[type="submit"]')?.className).toBe('landing-setup-start');
  });

  it('posts the variant and side, then opens the game', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(201, { roomId: 'r1', url: '/xiangqi/r1', rated: false }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const navigate = vi.fn();
    const card = buildHostCard(info(), { navigate });
    [...card.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((button) => button.dataset.value === 'second')
      ?.click();
    card.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/correspondence/host');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ gameSpecId: 'xiangqi', side: 'second' });
    expect(navigate).toHaveBeenCalledWith('/xiangqi/r1');
  });

  it('filters out variants already active with the host and reports host_spec_active on submit', async () => {
    const filtered = buildHostCard(info({ activeSpecsWithYou: ['xiangqi'] }));
    const options = [...filtered.querySelectorAll('option')].map((option) => option.value);
    expect(options).toEqual(['jieqi']);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(409, { error: 'host_spec_active', gameSpecId: 'xiangqi' })),
    );
    const card = buildHostCard(info());
    card.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    const status = card.querySelector<HTMLElement>('.correspondence-form-status');
    expect(status?.hidden).toBe(false);
    expect(status?.textContent).toBe(
      'You already have an active Xiangqi game with brianhliou. Finish it to start another.',
    );
    expect(card.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  });

  it('opens already refused when all host variants are active with the player', () => {
    const card = buildHostCard(
      info({
        activeSpecsWithYou: ['xiangqi', 'jieqi'],
        canPlay: false,
        reason: 'host_spec_active',
      }),
    );
    expect(card.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    expect(card.querySelector('.correspondence-form-status')?.textContent).toBe(
      'You already have a game going with brianhliou in every variant he plays. Finish one to start another.',
    );
  });

  it('opens already refused when GET says the host is full', () => {
    const card = buildHostCard(info({ canPlay: false, reason: 'host_full' }));
    expect(card.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    expect(card.querySelector('.correspondence-form-status')?.textContent).toBe(
      'brianhliou has 15 games going, the most at once. Try again in a few days.',
    );
  });

  it('signed out, the card is the offer and a sign-in link, no form', () => {
    const card = buildHostCard(info({ signedIn: false }));
    expect(card.querySelector('form')).toBeNull();
    const link = card.querySelector<HTMLAnchorElement>('a.correspondence-host-signin');
    expect(link?.textContent).toBe('Sign in to play');
    expect(link?.getAttribute('href')).toContain('/account');
  });

  it('the host sees a note, not a button', () => {
    const card = buildHostCard(info({ isHost: true, canPlay: false }));
    expect(card.querySelector('form')).toBeNull();
    expect(card.textContent).toContain('This is you.');
  });

  it('is absent while the server answers 404', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(404, { error: 'host_disabled' })),
    );
    expect(await fetchHostInfo()).toBeNull();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    expect(await fetchHostInfo()).toBeNull();
  });
});

// The signed-in page shows the offer as a tile; its form opens in a dialog
// (2026-10-23: the two full-width forms filled the first screen).
describe('correspondence host tile', () => {
  it('names the host by full name and opens the form in a dialog', () => {
    const { tile } = buildHostLauncher(info());
    expect(tile.querySelector('h2')?.textContent).toBe('Play Brian H. Liou');
    expect(tile.textContent).toContain('A casual game at 2 days per move.');
    expect(tile.classList.contains('is-secondary')).toBe(true);
    expect(tile.textContent).not.toMatch(/builds/);
    expect(tile.querySelector('img.correspondence-host-photo')).not.toBeNull();
    const dialog = tile.querySelector('dialog');
    expect(dialog?.open).toBe(false);
    tile.querySelector<HTMLButtonElement>(':scope > .correspondence-btn')?.click();
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelector('form')).not.toBeNull();
  });

  it('says why on the tile, button off, when the host is full', () => {
    const { tile } = buildHostLauncher(info({ canPlay: false, reason: 'host_full' }));
    expect(tile.querySelector<HTMLButtonElement>(':scope > .correspondence-btn')?.disabled).toBe(
      true,
    );
    expect(tile.querySelector('.correspondence-launcher-text')?.textContent).toContain(
      'brianhliou has 15 games going',
    );
  });

  it('tells the host it is them, button off', () => {
    const { tile } = buildHostLauncher(info({ isHost: true, canPlay: false }));
    expect(tile.querySelector<HTMLButtonElement>(':scope > .correspondence-btn')?.disabled).toBe(
      true,
    );
    expect(tile.textContent).toContain('This is you.');
  });
});

describe('correspondence host card order', () => {
  it('lists the host variants in the canonical shelf order, whatever order the server sends', () => {
    const card = buildHostCard(
      info({ gameSpecIds: ['dark-chess', 'duck-xiangqi', 'three-kingdoms-banqi', 'xiangqi'] }),
    );
    const options = [...card.querySelectorAll('option')].map((option) => option.value);
    const sorted = [...options].sort(
      (a, b) =>
        canonicalVariantOrderIndex(a as GameSpecId) - canonicalVariantOrderIndex(b as GameSpecId),
    );
    expect(options).toHaveLength(4);
    expect(options).toEqual(sorted);
  });
});

describe('standing host seeks on open seeks surfaces', () => {
  it('renders user seeks first and standing host seeks after, with disabled self-view for the host', () => {
    const host = document.createElement('section');
    renderSharedOpenSeeks(
      host,
      {
        status: 'ok',
        seeks: [
          {
            id: 'user-seek-1',
            gameSpecId: 'xiangqi',
            daysPerMove: 3,
            creatorName: 'Ann',
            creatorHandle: 'ann',
            isMine: false,
          },
          {
            id: 'host-standing:xiangqi',
            gameSpecId: 'xiangqi',
            daysPerMove: 2,
            creatorName: 'Brian',
            creatorHandle: 'brianhliou-dev',
            isMine: true,
            isHostStanding: true,
          },
          {
            id: 'host-standing:jieqi',
            gameSpecId: 'jieqi',
            daysPerMove: 2,
            creatorName: 'Brian',
            creatorHandle: 'brianhliou-dev',
            isMine: false,
            isHostStanding: true,
          },
        ],
      },
      { signedIn: true },
    );
    const cards = [...host.querySelectorAll<HTMLElement>('.current-game-card.is-seek')];
    expect(cards.map((c) => c.dataset.seekId)).toEqual([
      'user-seek-1',
      'host-standing:xiangqi',
      'host-standing:jieqi',
    ]);
    // Host self-view card: visible, distinct class, disabled button, no card overlay link.
    const selfCard = cards[1]!;
    expect(selfCard.classList.contains('is-host-standing')).toBe(true);
    expect(selfCard.querySelector('a.current-game-open')).toBeNull();
    const selfBtn = selfCard.querySelector<HTMLButtonElement>('button.is-host-standing-mine');
    expect(selfBtn?.disabled).toBe(true);
    // Short enough for an Accept-sized slot; the full phrase is its name.
    expect(selfBtn?.textContent).toBe('Yours');
    expect(selfBtn?.getAttribute('aria-label')).toBe('Your standing seek');
    expect(selfBtn?.title).toBe('Your standing seek');
    // Other player sees Accept button on standing host seek.
    const otherBtn = cards[2]!.querySelector<HTMLButtonElement>('button.is-accept');
    expect(otherBtn?.disabled).toBe(false);
    expect(otherBtn?.textContent).toBe('Accept');

    // /games card also renders host self-view standing seek as disabled muted button.
    const gamesSelfCard = buildGamesSeekCard({
      id: 'host-standing:xiangqi',
      gameSpecId: 'xiangqi',
      daysPerMove: 2,
      creatorName: 'Brian',
      creatorHandle: 'brianhliou-dev',
      isMine: true,
      isHostStanding: true,
    });
    expect(gamesSelfCard.classList.contains('is-host-standing')).toBe(true);
    expect(gamesSelfCard.querySelector('a.current-game-open')).toBeNull();
    const gamesSelfBtn = gamesSelfCard.querySelector<HTMLButtonElement>(
      'button.is-host-standing-mine',
    );
    expect(gamesSelfBtn?.disabled).toBe(true);
    expect(gamesSelfBtn?.textContent).toBe('Yours');
    expect(gamesSelfBtn?.getAttribute('aria-label')).toBe('Your standing seek');
  });
});

// The homepage Correspondence tab fits one row of cards, so a second grid
// under the player seeks was cut off by the panel (2026-12-16). There the
// standing seeks share the player seeks' grid; the page keeps Always open.
describe('standing host seeks on the homepage tab', () => {
  const feed = {
    status: 'ok' as const,
    seeks: [
      {
        id: 'user-seek-1',
        gameSpecId: 'jieqi',
        daysPerMove: 3,
        creatorName: 'Ann',
        creatorHandle: 'ann',
        isMine: false,
      },
      {
        id: 'host-standing:xiangqi',
        gameSpecId: 'xiangqi',
        daysPerMove: 2,
        creatorName: 'Brian',
        creatorHandle: 'brianhliou',
        isMine: false,
        isHostStanding: true,
      },
    ],
  };

  it('puts every seek in one grid with no Always open label on the home surface', () => {
    const host = document.createElement('section');
    renderSharedOpenSeeks(host, feed, { signedIn: true, surface: 'home' });
    expect(host.querySelector('.correspondence-seek-group-head')).toBeNull();
    const grids = host.querySelectorAll('.correspondence-seek-grid');
    expect(grids).toHaveLength(1);
    const ids = [...grids[0]!.querySelectorAll<HTMLElement>('.current-game-card.is-seek')].map(
      (card) => card.dataset.seekId,
    );
    expect(ids).toEqual(['user-seek-1', 'host-standing:xiangqi']);
  });

  it('labels both groups under Open seeks on the correspondence page surface', () => {
    const host = document.createElement('section');
    renderSharedOpenSeeks(host, feed, { signedIn: true, surface: 'correspondence' });
    const heads = [...host.querySelectorAll('.correspondence-seek-group-head h3')].map(
      (h) => h.textContent,
    );
    expect(heads).toEqual(['From players', 'Always open']);
    const grids = host.querySelectorAll('.correspondence-seek-grid');
    expect(grids).toHaveLength(2);
    expect(grids[0]!.querySelector('[data-seek-id="user-seek-1"]')).not.toBeNull();
    expect(grids[1]!.querySelector('[data-seek-id="host-standing:xiangqi"]')).not.toBeNull();
  });

  it('says no player seeks are open under From players when only standing seeks are', () => {
    const host = document.createElement('section');
    renderSharedOpenSeeks(
      host,
      { status: 'ok', seeks: feed.seeks.filter((seek) => seek.isHostStanding === true) },
      { signedIn: true, surface: 'correspondence' },
    );
    const heads = [...host.querySelectorAll('.correspondence-seek-group-head')].map(
      (h) => h.textContent,
    );
    expect(heads[0]).toBe('From playersNone open right now');
    expect(heads[1]).toContain('Always open');
    expect(host.querySelectorAll('.correspondence-seek-grid')).toHaveLength(1);
  });
});
