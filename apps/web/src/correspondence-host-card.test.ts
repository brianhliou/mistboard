import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHostCard,
  buildHostLauncher,
  fetchHostInfo,
  type HostInfo,
  renderOpenSeeks,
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

const pageContext = () => ({
  signedIn: true,
  isConnected: () => true,
  handles: [],
  tickers: [],
});

function closeHostWindow(): void {
  document.querySelector<HTMLButtonElement>('.play-host-close')?.click();
  document.body.replaceChildren();
}

describe('correspondence host card', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is the offer, and its button opens the Play Brian window', async () => {
    const card = buildHostCard(info({ signedIn: false }), { preselect: 'jieqi' });
    document.body.append(card);
    expect(card.querySelector('h2')?.textContent).toBe('Play Brian H. Liou');
    expect(card.querySelector('form, select, dialog')).toBeNull();
    card.querySelector<HTMLButtonElement>('button')!.click();
    const window_ = document.querySelector('.play-host-dialog')!;
    expect(window_.querySelector<HTMLElement>('.play-host-game.selected')?.dataset.gameSpec).toBe(
      'jieqi',
    );
    closeHostWindow();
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
  it('names the host and the pace, and opens the same window', () => {
    const { tile } = buildHostLauncher(info());
    document.body.append(tile);
    expect(tile.querySelector('h2')?.textContent).toBe('Play Brian H. Liou');
    expect(tile.textContent).toContain('A casual game at 2 days per move.');
    expect(tile.classList.contains('is-secondary')).toBe(true);
    expect(tile.querySelector('img.correspondence-host-photo')).not.toBeNull();
    expect(tile.querySelector('dialog')).toBeNull();
    tile.querySelector<HTMLButtonElement>(':scope > .correspondence-btn')?.click();
    expect(document.querySelectorAll('.play-host-dialog')).toHaveLength(1);
    // A second press never stacks a second window.
    tile.querySelector<HTMLButtonElement>(':scope > .correspondence-btn')?.click();
    expect(document.querySelectorAll('.play-host-dialog')).toHaveLength(1);
    closeHostWindow();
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

describe('standing host seeks on open seeks surfaces', () => {
  it('renders user seeks first and standing host seeks after, with disabled self-view for the host', () => {
    const host = document.createElement('section');
    renderOpenSeeks(pageContext(), host, {
      status: 'ok',
      seeks: [
        {
          id: 'user-seek-1',
          gameSpecId: 'xiangqi',
          daysPerMove: 3,
          preferredColor: 'random',
          createdAt: '2026-12-01T00:00:00Z',
          creatorName: 'Ann',
          creatorHandle: 'ann',
          isMine: false,
        },
        {
          id: 'host-standing:xiangqi',
          gameSpecId: 'xiangqi',
          daysPerMove: 2,
          preferredColor: 'random',
          createdAt: '2026-12-01T00:00:00Z',
          creatorName: 'Brian',
          creatorHandle: 'brianhliou-dev',
          isMine: true,
          isHostStanding: true,
        },
        {
          id: 'host-standing:jieqi',
          gameSpecId: 'jieqi',
          daysPerMove: 2,
          preferredColor: 'random',
          createdAt: '2026-12-01T00:00:00Z',
          creatorName: 'Brian',
          creatorHandle: 'brianhliou-dev',
          isMine: false,
          isHostStanding: true,
        },
      ],
    });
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
      preferredColor: 'random',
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

// Standing seeks follow the player seeks under their own label (2026-12-16).
describe('standing host seeks under Open seeks', () => {
  const feed = {
    status: 'ok' as const,
    seeks: [
      {
        id: 'user-seek-1',
        gameSpecId: 'jieqi',
        daysPerMove: 3,
        preferredColor: 'random' as const,
        createdAt: '2026-12-01T00:00:00Z',
        creatorName: 'Ann',
        creatorHandle: 'ann',
        isMine: false,
      },
      {
        id: 'host-standing:xiangqi',
        gameSpecId: 'xiangqi',
        daysPerMove: 2,
        preferredColor: 'random' as const,
        createdAt: '2026-12-01T00:00:00Z',
        creatorName: 'Brian',
        creatorHandle: 'brianhliou',
        isMine: false,
        isHostStanding: true,
      },
    ],
  };

  it('labels both groups', () => {
    const host = document.createElement('section');
    renderOpenSeeks(pageContext(), host, feed);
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
    renderOpenSeeks(pageContext(), host, {
      status: 'ok',
      seeks: feed.seeks.filter((seek) => seek.isHostStanding === true),
    });
    const heads = [...host.querySelectorAll('.correspondence-seek-group-head')].map(
      (h) => h.textContent,
    );
    expect(heads[0]).toBe('From playersNone open right now');
    expect(heads[1]).toContain('Always open');
    expect(host.querySelectorAll('.correspondence-seek-grid')).toHaveLength(1);
  });
});
