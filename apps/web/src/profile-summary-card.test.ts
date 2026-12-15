import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachUserCard,
  type BotSummaryProfile,
  buildBotSummaryCard,
  buildUserCard,
  HIDE_DELAY_MS,
  type UserCardProfile,
} from './profile-summary-card.js';
import { setResolvedViewerHandle } from './signed-in-state.js';
import { profileRatingVariants } from './variants.js';

// A variant guaranteed to be on the profile surface (dark chess leads the list),
// so the rating tile renders with a mini-board icon.
const ratedVariant = profileRatingVariants[0].id;

function profile(overrides: Partial<UserCardProfile> = {}): UserCardProfile {
  return {
    isViewer: false,
    relation: { following: false, blocked: false },
    user: {
      handle: 'conan',
      displayName: 'Conan_The_Barbarian8',
      accountRole: 'player',
      createdAt: '2025-08-01T00:00:00.000Z',
    },
    ratings: [
      {
        variant: ratedVariant,
        timeClass: 'blitz',
        eloRating: 2903,
        ratedGamesPlayed: 120,
        totalGamesPlayed: 200,
        provisional: false,
      },
    ],
    gamesTotal: 587,
    ...overrides,
  };
}

describe('profile summary cards', () => {
  it.each([
    ['brianhliou', 'admin', true, ['Admin', 'Founder']],
    ['another-admin', 'admin', false, ['Admin']],
    ['player', 'player', false, []],
  ] as const)(
    'shows the assigned badges on the card for %s',
    (handle, accountRole, isFounder, labels) => {
      const card = buildUserCard(
        profile({
          user: {
            handle,
            displayName: handle,
            accountRole,
            isFounder,
            createdAt: '2026-01-01T00:00:00Z',
          },
        }),
      );
      expect(
        [...card.querySelectorAll('.profile-summary-card-badge')].map((badge) => badge.textContent),
      ).toEqual(labels);
      expect(
        card.querySelector('.profile-role-founder')?.previousElementSibling?.textContent ?? null,
      ).toBe(isFounder ? 'Admin' : null);
    },
  );

  it('renders the name as a profile link', () => {
    const card = buildUserCard(profile());
    const name = card.querySelector('.profile-summary-card-name') as HTMLAnchorElement;
    expect(name.textContent).toBe('Conan_The_Barbarian8');
    expect(name.getAttribute('href')).toBe('/@/conan');
  });

  it('shows a rated variant tile with its Elo', () => {
    const card = buildUserCard(profile());
    const value = card.querySelector('.profile-summary-card-rating-value');
    expect(value?.textContent).toBe('2903');
    expect(card.querySelector('.profile-summary-card-rating-icon .variant-marker')).not.toBeNull();
  });

  it('marks a provisional rating with a "?"', () => {
    const card = buildUserCard(
      profile({
        ratings: [
          {
            variant: ratedVariant,
            timeClass: 'blitz',
            eloRating: 1500,
            ratedGamesPlayed: 3,
            totalGamesPlayed: 3,
            provisional: true,
          },
        ],
      }),
    );
    expect(card.querySelector('.profile-summary-card-rating-value')?.textContent).toBe('1500?');
  });

  it('omits the rating grid when the player has no rated variant', () => {
    const card = buildUserCard(profile({ ratings: [] }));
    expect(card.querySelector('.profile-summary-card-ratings')).toBeNull();
  });

  it('renders Follow + Message actions for a non-viewer', () => {
    const card = buildUserCard(profile());
    const actions = [...card.querySelectorAll('.profile-summary-card-action')].map(
      (el) => el.textContent,
    );
    expect(actions).toContain('Follow');
    expect(actions).toContain('Message');
  });

  it('shows Unfollow when already following', () => {
    const card = buildUserCard(profile({ relation: { following: true, blocked: false } }));
    const actions = [...card.querySelectorAll('.profile-summary-card-action')].map(
      (el) => el.textContent,
    );
    expect(actions).toContain('Unfollow');
  });

  it('hides actions on the viewer’s own card', () => {
    const card = buildUserCard(profile({ isViewer: true, relation: null }));
    expect(card.querySelector('.profile-summary-card-actions')).toBeNull();
  });

  it('renders a presence dot only when online', () => {
    expect(
      buildUserCard(profile(), { online: true }).querySelector('.profile-summary-card-dot'),
    ).not.toBeNull();
    expect(
      buildUserCard(profile(), { online: false }).querySelector('.profile-summary-card-dot'),
    ).toBeNull();
  });

  it('leads with the player avatar, the presence dot on it and the flair inside it', () => {
    const base = profile().user;
    const card = buildUserCard(profile({ user: { ...base, flair: 'zodiac-ox' } }), {
      online: true,
    });
    const avatar = card.querySelector<HTMLElement>('.profile-summary-card-header > .player-avatar');
    expect(avatar?.dataset.avatarKind).toBe('zodiac');
    expect(avatar?.style.getPropertyValue('--player-avatar-size')).toBe('40px');
    expect(avatar?.querySelector('.profile-summary-card-dot')).not.toBeNull();
    // Not repeated beside the name.
    expect(card.querySelectorAll('.flair')).toHaveLength(1);
  });

  it("carries no link to the flair picker, on your own card or anyone else's", () => {
    const base = profile().user;
    const cards = [
      buildUserCard(profile({ isViewer: true, relation: null }), {}, 'en'),
      buildUserCard(profile()),
      buildUserCard(
        profile({ isViewer: true, relation: null, user: { ...base, flair: 'zodiac-ox' } }),
      ),
    ];
    // Your own card with no flair shows your initial in the disc, and nothing else.
    expect(cards[0]?.querySelector<HTMLElement>('.player-avatar')?.textContent).toBe('C');
    for (const card of cards) {
      expect(card.querySelector('a[href*="#flair"]')).toBeNull();
      expect(card.textContent).not.toContain('Pick your flair');
    }
  });

  it('shows the game count in the footer', () => {
    const card = buildUserCard(profile());
    expect(card.querySelector('.profile-summary-card-footer')?.textContent).toContain('587');
  });

  it('renders bots through the same card shell with a bot-only action fork', () => {
    const bot: BotSummaryProfile = {
      id: 'misty',
      displayName: 'Misty',
      bio: 'Searches hidden positions.',
      ownerType: 'system',
      defaultGameSpecId: 'dark-chess',
      activeEngineId: 'misty-v1',
      supportedGameSpecIds: ['dark-chess'],
      playOptions: [{ gameSpecId: 'dark-chess', engineId: 'misty-v1', playable: true }],
      gamesTotal: 12,
      record: { games: 12, wins: 8, losses: 3, draws: 1 },
      rating: {
        gameSpecId: 'dark-chess',
        timeClass: 'blitz',
        rating: 1812,
        games: 12,
        provisional: false,
      },
    };

    const card = buildBotSummaryCard(bot);

    expect(card.className).toBe('profile-summary-card');
    expect(card.dataset.subjectKind).toBe('bot');
    expect(card.querySelector<HTMLAnchorElement>('.profile-summary-card-name')?.pathname).toBe(
      '/bot/misty',
    );
    expect(card.querySelector('.profile-summary-card-rating-value')?.textContent).toBe('1,812');
    // Its one variant is its one action: the primary "Play Fog Chess", not a bare chip.
    const play = card.querySelector('button.profile-summary-card-action');
    expect(play?.textContent).toBe('Play Fog Chess');
    expect(play?.classList.contains('profile-summary-card-action-primary')).toBe(true);
    expect(card.querySelector('.profile-summary-card-footer')?.textContent).toContain('8-3-1');
  });

  it('shows only the build of a multi-pin engine version, keeping the rest on hover', () => {
    const bot: BotSummaryProfile = {
      id: 'pikafish-xiangqi',
      displayName: 'Pikafish',
      bio: 'Open source.',
      ownerType: 'system',
      defaultGameSpecId: 'xiangqi',
      activeEngineId: 'pikafish-xiangqi',
      supportedGameSpecIds: ['xiangqi'],
      playOptions: [
        {
          gameSpecId: 'xiangqi',
          engineId: 'pikafish-xiangqi',
          playable: true,
          version: '6a59ee2f · cc0-790609318c02 · xiangqi-c07e94a5c7cb',
        },
      ],
      gamesTotal: 0,
      record: { games: 0, wins: 0, losses: 0, draws: 0 },
      rating: null,
    };
    const card = buildBotSummaryCard(bot);

    const version = card.querySelector<HTMLElement>('.profile-summary-card-version');
    expect(version?.textContent).toBe('Version 6a59ee2f');
    expect(version?.title).toContain('cc0-790609318c02');
  });
});

describe('the hover card', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // The popover is one node for the page, so it stays; the anchors go.
    for (const node of [...document.body.children]) {
      if (!node.classList.contains('profile-summary-card-popover')) node.remove();
    }
  });

  // Each test hovers its own handle: the card and its caches are per page.
  function stubProfile(handle: string): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          profile: profile({
            user: {
              handle,
              displayName: handle,
              accountRole: 'player',
              createdAt: '2026-01-01T00:00:00Z',
            },
          }),
        }),
      ),
    );
  }

  async function hoverOpen(handle: string): Promise<{ anchor: HTMLElement; card: HTMLElement }> {
    const anchor = document.createElement('a');
    document.body.append(anchor);
    attachUserCard(anchor, handle);
    anchor.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(220);
    const card = document.querySelector<HTMLElement>('.profile-summary-card-popover');
    if (!card || card.hidden) throw new Error('the card did not open');
    return { anchor, card };
  }

  it('stays up for 300ms after the pointer leaves the name', async () => {
    vi.useFakeTimers();
    stubProfile('hover-delay');
    const { anchor, card } = await hoverOpen('hover-delay');

    anchor.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(HIDE_DELAY_MS - 1);
    expect(card.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(card.hidden).toBe(true);
    expect(HIDE_DELAY_MS).toBe(300);
  });

  it('stays up when the pointer reaches the card inside the delay', async () => {
    vi.useFakeTimers();
    stubProfile('hover-cross');
    const { anchor, card } = await hoverOpen('hover-cross');

    anchor.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(250);
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(card.hidden).toBe(false);
  });
});

describe("the hover card's rivalry line (#1428)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setResolvedViewerHandle(undefined);
    for (const node of [...document.body.children]) {
      if (!node.classList.contains('profile-summary-card-popover')) node.remove();
    }
  });

  function rivalry(handle: string, score: { a: number; b: number; draws: number }) {
    return {
      players: [
        { handle: 'ana', displayName: 'Ana', title: null, flair: null },
        { handle, displayName: 'Bo', title: null, flair: null },
      ],
      viewerSide: 'a',
      score: { ...score, total: score.a + score.b + score.draws },
      firstGameAt: null,
      lastGameAt: null,
    };
  }

  // The profile read answers at once; the score read answers when `score`
  // resolves, so a test can land it before or after the card draws.
  function stubReads(handle: string, score: Promise<unknown>) {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/vs/')) return Response.json({ rivalry: await score });
      return Response.json({
        profile: profile({
          user: { handle, displayName: 'Bo', accountRole: 'player', createdAt: '2026-01-01' },
        }),
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    return {
      scoreReads: () => fetchMock.mock.calls.filter(([url]) => url.includes('/vs/')).length,
      fetchMock,
    };
  }

  async function hover(handle: string): Promise<{ anchor: HTMLElement; card: HTMLElement }> {
    const anchor = document.createElement('a');
    document.body.append(anchor);
    attachUserCard(anchor, handle);
    anchor.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(220);
    const card = document.querySelector<HTMLElement>('.profile-summary-card-popover');
    if (!card || card.hidden) throw new Error('the card did not open');
    return { anchor, card };
  }

  async function leave(anchor: HTMLElement, card: HTMLElement): Promise<void> {
    anchor.dispatchEvent(new MouseEvent('mouseleave'));
    card.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(HIDE_DELAY_MS);
  }

  it('draws the line between the actions and the footer, linking to the page', () => {
    const card = buildUserCard(profile(), {}, 'en', {
      text: 'You lead Bo 13 : 9',
      href: '/@/ana/vs/bo',
    });
    const parts = [...card.children].map((child) => child.className);
    expect(parts.slice(-3)).toEqual([
      'profile-summary-card-actions',
      'profile-summary-card-rivalry',
      'profile-summary-card-footer',
    ]);
    const link = card.querySelector<HTMLAnchorElement>('.profile-summary-card-rivalry a');
    expect(link?.textContent).toBe('You lead Bo 13 : 9');
    expect(link?.getAttribute('href')).toBe('/@/ana/vs/bo');
  });

  it('shows a signed-in viewer their record and reads it once per player', async () => {
    vi.useFakeTimers();
    setResolvedViewerHandle('ana');
    const { scoreReads, fetchMock } = stubReads(
      'bo-once',
      Promise.resolve(rivalry('bo-once', { a: 13, b: 9, draws: 0 })),
    );
    const first = await hover('bo-once');
    const link = first.card.querySelector<HTMLAnchorElement>('.profile-summary-card-rivalry a');
    expect(link?.textContent).toBe('You lead Bo 13 : 9');
    expect(link?.getAttribute('href')).toBe('/@/ana/vs/bo-once?from=card');
    expect(fetchMock.mock.calls.find(([url]) => url.includes('/vs/'))?.[0]).toBe(
      '/api/users/ana/vs/bo-once?view=score',
    );

    await leave(first.anchor, first.card);
    const again = await hover('bo-once');
    expect(again.card.querySelector('.profile-summary-card-rivalry')?.textContent).toBe(
      'You lead Bo 13 : 9',
    );
    expect(scoreReads()).toBe(1);
    await leave(again.anchor, again.card);
  });

  it('adds a late line under the actions, leaving them where they were', async () => {
    vi.useFakeTimers();
    setResolvedViewerHandle('ana');
    let land: (value: unknown) => void = () => {};
    stubReads('bo-late', new Promise((resolve) => (land = resolve)));
    const { anchor, card } = await hover('bo-late');
    const actions = card.querySelector('.profile-summary-card-actions');
    expect(actions).not.toBeNull();
    expect(card.querySelector('.profile-summary-card-rivalry')).toBeNull();

    land(rivalry('bo-late', { a: 2, b: 5, draws: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    const line = card.querySelector('.profile-summary-card-rivalry');
    expect(line?.textContent).toBe('You trail Bo 2 : 5');
    expect(line?.previousElementSibling).toBe(actions);
    expect(card.hidden).toBe(false);
    await leave(anchor, card);
  });

  it('shows no line with no games between them', async () => {
    vi.useFakeTimers();
    setResolvedViewerHandle('ana');
    stubReads('bo-none', Promise.resolve(rivalry('bo-none', { a: 0, b: 0, draws: 0 })));
    const { anchor, card } = await hover('bo-none');
    await vi.advanceTimersByTimeAsync(0);
    expect(card.querySelector('.profile-summary-card-rivalry')).toBeNull();
    await leave(anchor, card);
  });

  it('reads no score signed out or on your own card', async () => {
    vi.useFakeTimers();
    const signedOut = stubReads(
      'bo-out',
      Promise.resolve(rivalry('bo-out', { a: 1, b: 0, draws: 0 })),
    );
    setResolvedViewerHandle(null);
    const first = await hover('bo-out');
    expect(first.card.querySelector('.profile-summary-card-rivalry')).toBeNull();
    expect(signedOut.scoreReads()).toBe(0);
    await leave(first.anchor, first.card);

    const own = stubReads('ana', Promise.resolve(rivalry('ana', { a: 1, b: 0, draws: 0 })));
    setResolvedViewerHandle('Ana');
    const self = await hover('ana');
    expect(self.card.querySelector('.profile-summary-card-rivalry')).toBeNull();
    expect(own.scoreReads()).toBe(0);
    await leave(self.anchor, self.card);
  });
});
