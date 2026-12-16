import { afterEach, describe, expect, it, vi } from 'vitest';

const openChallengeDialog = vi.fn();
vi.mock('./challenge-dialog.js', () => ({ openChallengeDialog }));

const { buildRecentOpponents, mountCorrespondence, parseRecentOpponents } = await import(
  './correspondence.js'
);

// #1058: the signed-in page reads in order of urgency. Challenges for you, then
// your move, then games waiting on the opponent, then your own open seeks and
// recent opponents, and only then the cards that start a new game.

const future = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

function game(roomId: string, isYourMove: boolean) {
  return {
    roomId,
    url: `/room/${roomId}`,
    gameSpecId: 'xiangqi',
    mySeat: 'red',
    isYourMove,
    opponentName: 'Alice',
    opponentHandle: 'alice',
    dueAt: future(2),
  };
}

const responses: Record<string, unknown> = {
  '/api/correspondence/games': {
    games: [game('move-1', true), game('wait-1', false)],
    yourMoveCount: 1,
  },
  '/api/correspondence/seeks/incoming': {
    challenges: [
      {
        id: 'in-1',
        gameSpecId: 'xiangqi',
        daysPerMove: 3,
        preferredColor: 'random',
        rated: false,
        challengerName: 'Bob',
        challengerHandle: 'bob',
        createdAt: new Date().toISOString(),
        expiresAt: future(10),
      },
    ],
  },
  '/api/correspondence/seeks/mine': {
    limit: 6,
    seeks: [
      {
        id: 'mine-1',
        gameSpecId: 'xiangqi',
        daysPerMove: 3,
        preferredColor: 'random',
        rated: false,
        visibility: 'public',
        targetName: null,
        challengeUrl: null,
        expiresAt: future(10),
      },
    ],
  },
  '/api/correspondence/opponents/recent': {
    opponents: [
      { handle: 'alice', displayName: 'Alice' },
      { handle: 'carol', displayName: 'Carol' },
    ],
  },
  '/api/correspondence/seeks': { seeks: [] },
};

function stubFetch(overrides: Record<string, unknown> = {}): void {
  const table = { ...responses, ...overrides };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input);
      const path = url.split('?')[0] ?? url;
      const body = table[path];
      return body === undefined
        ? new Response('{}', { status: 404 })
        : new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

function hostInfo(isHost: boolean) {
  return {
    enabled: true,
    host: { handle: 'brianhliou', displayName: 'Brian H. Liou' },
    daysPerMove: 3,
    gameSpecIds: ['xiangqi', 'jieqi'],
    limits: { perVariant: 1, total: 15 },
    signedIn: true,
    isHost,
    activeSpecsWithYou: [],
    canPlay: !isHost,
    reason: null,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function headings(root: HTMLElement): string[] {
  return [
    ...root.querySelectorAll<HTMLElement>(
      ':is(.correspondence-main, .correspondence-start-row) > section:not([hidden]) h2',
    ),
  ].map((h) => h.textContent?.trim() ?? '');
}

describe('correspondence page order (#1058)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    openChallengeDialog.mockReset();
    document.body.replaceChildren();
  });

  it('puts challenges for you, your move and waiting before your seeks and the create cards', async () => {
    stubFetch();
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();

    const order = headings(root).map((text) => text.replace(/\d+$/, '').trim());
    const at = (prefix: string): number => order.findIndex((text) => text.startsWith(prefix));
    expect(order.length).toBeGreaterThanOrEqual(5);
    const incoming = at('Challenges for you');
    expect(incoming).toBe(0);
    expect(at('Your move')).toBeGreaterThan(incoming);
    expect(at('Waiting on opponent')).toBeGreaterThan(at('Your move'));
    expect(at('Your open seeks')).toBeGreaterThan(at('Waiting on opponent'));
    expect(at('Recent opponents')).toBeGreaterThan(at('Your open seeks'));
    expect(at('Recent opponents')).toBeGreaterThan(at('Waiting on opponent'));

    // The create cards come after every list, inside the main column, with
    // Recent opponents as a lighter row under them (decided 2026-12-13).
    const main = root.querySelector('.correspondence-main');
    const row = main?.querySelector(':scope > .correspondence-start-row');
    const recent = row?.querySelector(':scope > .correspondence-recent-opponents');
    const launchers = row?.querySelector('.correspondence-launchers');
    const ownSeeks = main?.querySelector('.correspondence-own-seeks');
    expect(row).not.toBeNull();
    expect(recent).not.toBeNull();
    expect(launchers).not.toBeNull();
    expect(ownSeeks).not.toBeNull();
    const position = ownSeeks?.compareDocumentPosition(launchers as Node) ?? 0;
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const under = launchers?.compareDocumentPosition(recent as Node) ?? 0;
    expect(under & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws Post a seek as the primary action and Play the host as the secondary one', async () => {
    stubFetch({ '/api/correspondence/host': hostInfo(false) });
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    const tiles = [...root.querySelectorAll<HTMLElement>('.correspondence-launchers > section')];
    expect(tiles.map((tile) => tile.querySelector('h2')?.textContent)).toEqual([
      'Post a seek',
      'Play Brian H. Liou',
    ]);
    expect(tiles[0]?.classList.contains('is-primary')).toBe(true);
    expect(tiles[1]?.classList.contains('is-secondary')).toBe(true);
    const buttons = tiles.map((tile) =>
      tile.querySelector<HTMLButtonElement>(':scope > .correspondence-btn'),
    );
    expect(buttons[0]?.classList.contains('is-secondary')).toBe(false);
    expect(buttons[1]?.classList.contains('is-secondary')).toBe(true);
  });

  // The host sees the page every player sees, the Play tile greyed with its
  // button off (decided 2026-12-13).
  it('shows the host the Play tile too, greyed with its button off', async () => {
    stubFetch({ '/api/correspondence/host': hostInfo(true) });
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    const tiles = [...root.querySelectorAll<HTMLElement>('.correspondence-launchers > section')];
    expect(tiles.map((tile) => tile.querySelector('h2')?.textContent)).toEqual([
      'Post a seek',
      'Play Brian H. Liou',
    ]);
    const play = tiles[1];
    expect(play?.classList.contains('is-disabled')).toBe(true);
    expect(play?.querySelector<HTMLButtonElement>(':scope > .correspondence-btn')?.disabled).toBe(
      true,
    );
    expect(play?.textContent).toContain('This is you.');
    expect(tiles[0]?.classList.contains('is-disabled')).toBe(false);
    expect(
      tiles[0]?.querySelector<HTMLButtonElement>(':scope > .correspondence-btn')?.disabled,
    ).toBe(false);
  });

  it("lists player seeks before the founder's standing seeks, under their own label", async () => {
    const seek = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      gameSpecId: 'xiangqi',
      daysPerMove: 3,
      preferredColor: 'random',
      rated: false,
      creatorName: id,
      creatorHandle: id,
      createdAt: new Date().toISOString(),
      isMine: false,
      ...extra,
    });
    stubFetch({
      // The server pins standing seeks first.
      '/api/correspondence/seeks': {
        seeks: [
          seek('host-standing:xiangqi', {
            creatorName: 'brianhliou',
            creatorHandle: 'brianhliou',
            isHostStanding: true,
            unavailableReason: 'host_spec_active',
          }),
          seek('host-standing:jieqi', {
            gameSpecId: 'jieqi',
            creatorName: 'brianhliou',
            creatorHandle: 'brianhliou',
            isHostStanding: true,
          }),
          seek('riverhorse'),
        ],
      },
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    const section = [...root.querySelectorAll<HTMLElement>('.correspondence-main > section')].find(
      (el) => el.querySelector('h2')?.textContent?.startsWith('Open seeks'),
    );
    expect(section).toBeDefined();
    const ids = [...(section?.querySelectorAll<HTMLElement>('[data-seek-id]') ?? [])].map(
      (card) => card.dataset.seekId,
    );
    expect(ids).toEqual(['riverhorse', 'host-standing:jieqi', 'host-standing:xiangqi']);
    // From players and its grid, then Always open and the standing seeks in
    // their own grid: two labelled groups under Open seeks.
    const kids = [...(section?.children ?? [])];
    const heads = [
      ...(section?.querySelectorAll<HTMLElement>('.correspondence-seek-group-head') ?? []),
    ];
    expect(heads.map((head) => head.querySelector('h3')?.textContent)).toEqual([
      'From players',
      'Always open',
    ]);
    const label = heads[1];
    expect(label?.textContent).toContain('Standing seeks from the founder');
    const playerGrid = kids.find((el) => el.querySelector('[data-seek-id="riverhorse"]'));
    const standingGrid = kids.find((el) =>
      el.querySelector('[data-seek-id="host-standing:jieqi"]'),
    );
    expect(heads[0]?.nextElementSibling).toBe(playerGrid);
    expect(playerGrid?.nextElementSibling).toBe(label);
    expect(label?.nextElementSibling).toBe(standingGrid);
    // Standing cards keep full strength; only the one this player cannot take
    // is greyed.
    expect(
      standingGrid?.querySelector('[data-seek-id="host-standing:jieqi"]')?.classList,
    ).not.toContain('is-unavailable');
    expect(
      standingGrid?.querySelector('[data-seek-id="host-standing:xiangqi"]')?.classList,
    ).toContain('is-unavailable');
  });

  it('keeps the standing group and its label when no player has a seek open', async () => {
    stubFetch({
      '/api/correspondence/seeks': {
        seeks: [
          {
            id: 'host-standing:xiangqi',
            gameSpecId: 'xiangqi',
            daysPerMove: 3,
            preferredColor: 'random',
            rated: false,
            creatorName: 'brianhliou',
            creatorHandle: 'brianhliou',
            createdAt: new Date().toISOString(),
            isMine: false,
            isHostStanding: true,
          },
        ],
      },
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    // No player seeks: From players says so, Always open follows with its cards.
    const heads = [...root.querySelectorAll<HTMLElement>('.correspondence-seek-group-head')];
    expect(heads[0]?.textContent).toBe('From playersNone open right now');
    const label = heads[1];
    expect(label?.textContent).toContain('Always open');
    expect(
      label?.nextElementSibling?.querySelector('[data-seek-id="host-standing:xiangqi"]'),
    ).not.toBeNull();
  });

  it('says "Your open seeks" once, as the heading, on a posted seek', async () => {
    stubFetch();
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    const seekCard = root.querySelector('.correspondence-own-seeks');
    expect(seekCard?.querySelector('h2')?.textContent).toBe('Your open seeks');
    const text = seekCard?.textContent ?? '';
    expect(text.split('Your open seeks').length - 1).toBe(1);
    expect(text).not.toContain('Waiting for an opponent');
    expect(text).toContain('Open seek');
  });

  it('with no games, puts the create cards (Post a seek) above the open seeks and no empty line', async () => {
    stubFetch({
      '/api/correspondence/games': { games: [], yourMoveCount: 0 },
      '/api/correspondence/seeks/incoming': { challenges: [] },
      '/api/correspondence/seeks/mine': { limit: 6, seeks: [] },
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    expect(root.querySelector('.correspondence-empty')).toBeNull();
    expect(root.textContent).not.toContain('No games yet');
    const main = root.querySelector('.correspondence-main');
    const seeks = [...(main?.children ?? [])].find((el) =>
      el.querySelector('h2')?.textContent?.startsWith('Open seeks'),
    );
    const row = main?.querySelector(':scope > .correspondence-start-row');
    expect(row?.querySelector('.correspondence-launchers')?.textContent).toContain('Post a seek');
    expect(row?.nextElementSibling).toBe(seeks);
  });

  it('with games, keeps the open seeks below the create cards', async () => {
    stubFetch();
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    const main = root.querySelector('.correspondence-main');
    const kids = [...(main?.children ?? [])];
    const seeks = kids.findIndex((el) =>
      el.querySelector('h2')?.textContent?.startsWith('Open seeks'),
    );
    expect(seeks).toBeGreaterThanOrEqual(0);
    const row = kids.findIndex((el) => el.classList.contains('correspondence-start-row'));
    expect(seeks).toBeGreaterThan(row);
  });

  it('hides Recent opponents when there are none', async () => {
    stubFetch({ '/api/correspondence/opponents/recent': { opponents: [] } });
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    expect(root.querySelector<HTMLElement>('.correspondence-recent-opponents')?.hidden).toBe(true);
  });
});

// 2026-11-11: signed out, the page opens on a compact strip (headline, pitch,
// one fact line, the two account buttons) and no board, so the games in play
// sit right under it at the fold.
describe('signed-out header strip', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function stubSignedOut(): void {
    const inPlay = {
      roomId: 'corr-1',
      gameSpecId: 'xiangqi',
      channelId: null,
      composition: 'pvp',
      observe: 'open',
      players: [
        { seat: 'red', name: 'Ann' },
        { seat: 'black', name: 'Ben' },
      ],
      ply: 10,
      rated: false,
      startedAt: null,
      lastActivityAt: null,
      timeControl: { initialMs: 0, incrementMs: 0, daysPerMove: 3 },
      timeClass: 'correspondence',
      clock: null,
      deadline: null,
      url: '/room/corr-1',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(typeof input === 'object' && 'url' in input ? input.url : input);
        const path = url.split('?')[0] ?? url;
        if (path === '/api/correspondence/games') return new Response('{}', { status: 401 });
        if (path === '/api/games/current') {
          return new Response(JSON.stringify({ channel: 'all', channels: [], games: [inPlay] }), {
            status: 200,
          });
        }
        if (path === '/api/correspondence/seeks') {
          return new Response(JSON.stringify({ seeks: [] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }),
    );
  }

  it('is copy and two buttons with no board, then the post card, then the games in play', async () => {
    stubSignedOut();
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();

    const hero = root.querySelector<HTMLElement>('.is-signed-out > .correspondence-hero');
    expect(hero).not.toBeNull();
    expect(hero?.querySelector('h1')?.textContent).toBeTruthy();
    expect(hero?.querySelector('.correspondence-hero-pitch')?.textContent).toBeTruthy();
    // One fact line, not a row of pills.
    const facts = hero?.querySelectorAll('.correspondence-hero-facts') ?? [];
    expect(facts.length).toBe(1);
    expect(facts[0]?.tagName).toBe('P');
    expect(facts[0]?.textContent?.split(' · ').length).toBe(3);
    // The buttons sit beside the copy, not inside it.
    const actions = hero?.querySelector(':scope > .correspondence-signedout-actions');
    expect([...(actions?.querySelectorAll('a') ?? [])].map((a) => a.className)).toEqual([
      'correspondence-btn',
      'correspondence-ghost',
    ]);
    expect(hero?.querySelector('figure, svg, .current-game-board')).toBeNull();
    // The ways to start a game follow the strip, then the games grid.
    const offers = hero?.nextElementSibling;
    expect(offers?.className).toBe('correspondence-offers');
    expect(offers?.nextElementSibling?.classList.contains('correspondence-showcase')).toBe(true);
    // Each game in progress is a /games Playing now card (2026-11-24).
    const cards = root.querySelectorAll<HTMLElement>(
      '.correspondence-showcase .current-game-card.is-slim',
    );
    expect(cards).toHaveLength(1);
    expect(
      [...(cards[0]?.children ?? [])]
        .filter((el) => !el.classList.contains('current-game-open'))
        .map((el) => el.className.split(' ')[0]),
    ).toEqual([
      'current-game-seat',
      'current-game-board',
      'current-game-seat',
      'current-game-meta',
    ]);
  });
});

describe('recent opponents (#1058)', () => {
  afterEach(() => openChallengeDialog.mockReset());

  it('keeps only entries with a handle and falls back to the handle for a name', () => {
    expect(
      parseRecentOpponents({
        opponents: [
          { handle: 'alice', displayName: 'Alice' },
          { handle: '', displayName: 'Nobody' },
          { displayName: 'No handle' },
          { handle: 'bob' },
        ],
      }),
    ).toEqual([
      { handle: 'alice', displayName: 'Alice' },
      { handle: 'bob', displayName: 'bob' },
    ]);
    expect(parseRecentOpponents(null)).toEqual([]);
  });

  it('opens the challenge dialog prefilled with that player', () => {
    const host = document.createElement('section');
    host.append(...buildRecentOpponents([{ handle: 'alice', displayName: 'Alice' }]));
    expect(host.querySelector('h2')?.textContent).toContain('Recent opponents');
    const button = host.querySelector<HTMLButtonElement>('.correspondence-recent-challenge');
    expect(button?.textContent).toBe('Challenge');
    button?.click();
    expect(openChallengeDialog).toHaveBeenCalledWith({ handle: 'alice', displayName: 'Alice' });
  });
});

// 2026-12-02: the homepage Correspondence tab's signed-out New seek signs in
// and returns to /correspondence?new=1, which opens the post dialog once.
describe('correspondence page ?new=1', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
  });

  const seekDialog = (root: HTMLElement): HTMLDialogElement | null =>
    root.querySelector<HTMLDialogElement>(
      '.correspondence-launchers dialog.correspondence-dialog--setup',
    );

  it('opens the post-a-seek dialog when signed in, and drops the param', async () => {
    history.replaceState(null, '', '/correspondence?new=1#top');
    stubFetch();
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    const dialog = seekDialog(root);
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelector('form.correspondence-seek-form')).not.toBeNull();
    expect(`${location.pathname}${location.search}${location.hash}`).toBe('/correspondence#top');
  });

  it('leaves the dialog shut without the param', async () => {
    history.replaceState(null, '', '/correspondence');
    stubFetch();
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    expect(seekDialog(root)?.open).toBe(false);
  });

  it('is ignored signed out: the page shows its account buttons, no dialog', async () => {
    history.replaceState(null, '', '/correspondence?new=1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(typeof input === 'object' && 'url' in input ? input.url : input);
        const path = url.split('?')[0] ?? url;
        if (path === '/api/correspondence/games') return new Response('{}', { status: 401 });
        if (path === '/api/correspondence/seeks') return Response.json({ seeks: [] });
        if (path === '/api/games/current') return Response.json({ games: [] });
        return new Response('{}', { status: 404 });
      }),
    );
    const root = document.createElement('div');
    document.body.append(root);
    await mountCorrespondence(root);
    await settle();
    expect(root.querySelector('.correspondence-shell.is-signed-out')).not.toBeNull();
    expect(root.querySelector('dialog[open]')).toBeNull();
    expect(
      [...root.querySelectorAll('.correspondence-hero .correspondence-signedout-actions a')].map(
        (el) => el.textContent,
      ),
    ).toEqual(['Create an account', 'Sign in']);
  });
});
