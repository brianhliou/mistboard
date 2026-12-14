import { describe, expect, it } from 'vitest';
import {
  type BotSummaryProfile,
  buildBotSummaryCard,
  buildUserCard,
  type UserCardProfile,
} from './profile-summary-card.js';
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
    expect(card.querySelector('.profile-summary-card-pick-flair')).toBeNull();
  });

  it('offers your own card, with no flair yet, a way to pick one', () => {
    const own = buildUserCard(profile({ isViewer: true, relation: null }), {}, 'en');
    const pick = own.querySelector<HTMLAnchorElement>('.profile-summary-card-pick-flair');
    expect(pick?.getAttribute('href')).toBe('/account/settings#flair');
    expect(pick?.textContent).toBe('Pick your flair');
    expect(own.querySelector<HTMLElement>('.player-avatar')?.textContent).toBe('C');
    // Never on someone else's card, and not once you have one.
    expect(buildUserCard(profile()).querySelector('.profile-summary-card-pick-flair')).toBeNull();
    const base = profile().user;
    const withFlair = buildUserCard(
      profile({ isViewer: true, relation: null, user: { ...base, flair: 'zodiac-ox' } }),
    );
    expect(withFlair.querySelector('.profile-summary-card-pick-flair')).toBeNull();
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
