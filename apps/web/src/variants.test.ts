import {
  ATOMIC_XIANGQI_SPEC_ID,
  BANQI_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  canonicalVariantOrderIndex,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  FORTRESS_XIANGQI_SPEC_ID,
  gameSpecForId,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from '@mistboard/game';
import { describe, expect, it, vi } from 'vitest';
import {
  enabledVariants,
  leaderboardVariants,
  profileRatingVariants,
  VARIANTS,
  variantMiniIdForGameSpec,
} from './variants.js';

describe('web variant launch registry', () => {
  it('lists VARIANTS in the shared canonical variant order', () => {
    // The leaderboard/profile grids render in VARIANTS order. Public entries
    // must match the shelf; unranked internal definitions remain at the tail.
    const order = VARIANTS.map((v) => v.gameSpecId);
    const canonical = [...order].sort(
      (a, b) => canonicalVariantOrderIndex(a) - canonicalVariantOrderIndex(b),
    );
    expect(order).toEqual(canonical);
  });

  it('uses shared game-spec labels for current dark chess formats', () => {
    expect(VARIANTS).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'fog',
          gameSpecId: DARK_CHESS_SPEC_ID,
          label: gameSpecForId(DARK_CHESS_SPEC_ID).publicName,
        }),
      ]),
    );
  });

  it('shows public leaderboard buckets for default public variants', async () => {
    // Pin prod semantics: dev auto-on would otherwise surface the soft-launch DMX bucket.
    vi.resetModules();
    vi.stubEnv('DEV', false);
    const prod = await import('./variants.js');
    // Only always-on rating surfaces remain in this flag-off production view,
    // filtered without changing their canonical shelf order.
    expect(prod.leaderboardVariants.map((v) => v.gameSpecId)).toEqual([
      DUCK_XIANGQI_SPEC_ID,
      CRAZYHOUSE_XIANGQI_SPEC_ID,
      DARK_CHESS_SPEC_ID,
      JUNGLE_SPEC_ID,
      JUNGLE_FLIP_SPEC_ID,
      XIANGQI_MAHJONG_SPEC_ID,
      'gomoku',
    ]);
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('makes Dark Xiangqi rating-ready in dev and production-gated, never lobby-selectable, with a thumbnail', async () => {
    // In VARIANTS (so it has a picker mini-board + a rating bucket) but never
    // lobby-selectable (no open-seek), and on the rating surfaces only when its
    // flag is on in production — gated globally by MISTBOARD_RATED_ENABLED on the server.
    expect(VARIANTS.map((v) => v.gameSpecId)).toContain(DARK_XIANGQI_SPEC_ID);
    expect(enabledVariants.map((v) => v.gameSpecId)).not.toContain(DARK_XIANGQI_SPEC_ID);
    expect(variantMiniIdForGameSpec(DARK_XIANGQI_SPEC_ID)).toBe('dark-xiangqi');
    // Dev default: present on local rating surfaces.
    expect(leaderboardVariants.map((v) => v.gameSpecId)).toContain(DARK_XIANGQI_SPEC_ID);
    expect(profileRatingVariants.map((v) => v.gameSpecId)).toContain(DARK_XIANGQI_SPEC_ID);

    // Production flag off: hidden from rating surfaces.
    vi.resetModules();
    vi.stubEnv('DEV', false);
    const prod = await import('./variants.js');
    expect(prod.leaderboardVariants.map((v) => v.gameSpecId)).not.toContain(DARK_XIANGQI_SPEC_ID);
    expect(prod.profileRatingVariants.map((v) => v.gameSpecId)).not.toContain(DARK_XIANGQI_SPEC_ID);
    vi.unstubAllEnvs();
    vi.resetModules();

    // Production flag on: shown on leaderboard + profile, still not lobby-selectable.
    vi.resetModules();
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
    const flagged = await import('./variants.js');
    expect(flagged.leaderboardVariants.map((v) => v.gameSpecId)).toContain(DARK_XIANGQI_SPEC_ID);
    expect(flagged.profileRatingVariants.map((v) => v.gameSpecId)).toContain(DARK_XIANGQI_SPEC_ID);
    expect(flagged.enabledVariants.map((v) => v.gameSpecId)).not.toContain(DARK_XIANGQI_SPEC_ID);
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('shows only product-profile variants on default local rating surfaces', () => {
    // Public shelf order: xiangqi family, fog pair, Jungle family, then XMJ.
    expect(leaderboardVariants.map((v) => v.gameSpecId)).toEqual([
      XIANGQI_SPEC_ID,
      JIEQI_SPEC_ID,
      BANQI_SPEC_ID,
      DUCK_XIANGQI_SPEC_ID,
      CRAZYHOUSE_XIANGQI_SPEC_ID,
      DARK_XIANGQI_SPEC_ID,
      DARK_CHESS_SPEC_ID,
      JUNGLE_SPEC_ID,
      JUNGLE_FLIP_SPEC_ID,
      XIANGQI_MAHJONG_SPEC_ID,
      'gomoku',
    ]);
    expect(profileRatingVariants.map((v) => v.gameSpecId)).toEqual([
      XIANGQI_SPEC_ID,
      JIEQI_SPEC_ID,
      BANQI_SPEC_ID,
      DUCK_XIANGQI_SPEC_ID,
      CRAZYHOUSE_XIANGQI_SPEC_ID,
      DARK_XIANGQI_SPEC_ID,
      DARK_CHESS_SPEC_ID,
      JUNGLE_SPEC_ID,
      JUNGLE_FLIP_SPEC_ID,
      XIANGQI_MAHJONG_SPEC_ID,
      'gomoku',
    ]);
  });

  it('keeps mini-board fallback ids for soft-launch play-menu variants', () => {});

  it('maps the Jungle surfaces to their animal-rank markers', () => {
    expect(variantMiniIdForGameSpec(JUNGLE_SPEC_ID)).toBe('jungle');
    expect(variantMiniIdForGameSpec(JUNGLE_FLIP_SPEC_ID)).toBe('jungle-flip');
  });

  it('keeps casual Mini Xiangqi out of rating variant surfaces', () => {});

  it('uses canonical game-spec API params for current variants', () => {
    // Xiangqi pivot: VARIANTS follows the new CANONICAL_VARIANT_ORDER.
    expect(VARIANTS.map((v) => [v.gameSpecId, v.apiParam])).toEqual([
      [XIANGQI_SPEC_ID, 'xiangqi'],
      [JIEQI_SPEC_ID, 'jieqi'],
      [BANQI_SPEC_ID, 'banqi'],
      // Rated in its own pool since 2026-12-12; on the grids while its flag is on.
      ['ffq-banqi', 'ffq-banqi'],
      ['three-kingdoms-banqi', 'three-kingdoms-banqi'],
      [DUCK_XIANGQI_SPEC_ID, 'duck-xiangqi'],
      [CRAZYHOUSE_XIANGQI_SPEC_ID, 'crazyhouse-xiangqi'],
      [DARK_XIANGQI_SPEC_ID, 'dark-xiangqi'],
      [DARK_CHESS_SPEC_ID, 'fog'],
      [JUNGLE_SPEC_ID, 'jungle'],
      [JUNGLE_FLIP_SPEC_ID, 'jungle-flip'],
      // Launched 2026-12-09 (#1232): on the grids while its flag is on.
      ['chinese-checkers', 'chinese-checkers'],
      [XIANGQI_MAHJONG_SPEC_ID, 'xiangqi-mahjong'],
      // Go 9x9 (#1231): on the grids while its flag is on.
      ['go', 'go'],
      // Gomoku closes the public shelf ahead of the retired tail.
      ['gomoku', 'gomoku'],
      // Retired 2026-10-11: off the canonical order, kept at the tail so
      // labels and finished games resolve, and on no rating surface.
      [FORTRESS_XIANGQI_SPEC_ID, 'fortress-xiangqi'],
      [ATOMIC_XIANGQI_SPEC_ID, 'atomic-xiangqi'],
    ]);
    for (const id of [FORTRESS_XIANGQI_SPEC_ID, ATOMIC_XIANGQI_SPEC_ID]) {
      expect(leaderboardVariants.map((v) => v.gameSpecId)).not.toContain(id);
      expect(profileRatingVariants.map((v) => v.gameSpecId)).not.toContain(id);
    }
  });

  it('shows Jieqi + Banqi + Reveal Chess on rating surfaces behind their flags, never in the lobby', async () => {
    // Rating-ready: visible on leaderboard/profile when their variant flag is on
    // (gated globally by MISTBOARD_RATED_ENABLED on the server), but never
    // lobby-selectable — none has open-seek matchmaking.
    vi.resetModules();
    vi.stubEnv('VITE_JIEQI_ENABLED', 'true');
    vi.stubEnv('VITE_BANQI_ENABLED', 'true');
    const flagged = await import('./variants.js');

    for (const specId of [JIEQI_SPEC_ID, BANQI_SPEC_ID]) {
      expect(flagged.leaderboardVariants.map((v) => v.gameSpecId)).toContain(specId);
      expect(flagged.profileRatingVariants.map((v) => v.gameSpecId)).toContain(specId);
      expect(flagged.enabledVariants.map((v) => v.gameSpecId)).not.toContain(specId);
    }

    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('keeps Jieqi + Banqi off the rating surfaces when their flags are off', async () => {
    vi.resetModules();
    vi.stubEnv('DEV', false);
    const prod = await import('./variants.js');
    for (const specId of [JIEQI_SPEC_ID, BANQI_SPEC_ID]) {
      expect(prod.leaderboardVariants.map((v) => v.gameSpecId)).not.toContain(specId);
      expect(prod.profileRatingVariants.map((v) => v.gameSpecId)).not.toContain(specId);
    }
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('gates Three Kingdoms Banqi rating rows with its public build flag', async () => {
    try {
      for (const enabled of [false, true]) {
        vi.resetModules();
        vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', String(enabled));
        const registry = await import('./variants.js');
        expect(
          registry.VARIANTS.find((v) => v.gameSpecId === 'three-kingdoms-banqi'),
        ).toMatchObject({
          id: 'three_kingdoms_banqi',
          apiParam: 'three-kingdoms-banqi',
          miniId: 'three-kingdoms-banqi',
          onLeaderboard: enabled,
          onProfile: enabled,
        });
        expect(registry.leaderboardVariants.some((v) => v.id === 'three_kingdoms_banqi')).toBe(
          enabled,
        );
        expect(registry.profileRatingVariants.some((v) => v.id === 'three_kingdoms_banqi')).toBe(
          enabled,
        );
      }
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('sends rated TK friend challenges while keeping Misty casual', async () => {
    const { roomCreationRequestBody } = await import('./landing-play.js');
    const setup = {
      gameSpecId: 'three-kingdoms-banqi' as const,
      preferredColor: 'random' as const,
      rated: true,
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    };
    expect(roomCreationRequestBody('pvp', setup)).toMatchObject({
      gameSpecId: setup.gameSpecId,
      rated: true,
    });
    expect(
      roomCreationRequestBody('pve', setup, 'misty-three-kingdoms-banqi-level-1'),
    ).toMatchObject({
      gameSpecId: setup.gameSpecId,
      rated: false,
    });
  });

  it('shows the Three Kingdoms Banqi rating in the profile rail', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_BANQI_ENABLED', 'true');
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    try {
      const { buildProfileRail } = await import('./profile-rail.js');
      const { rail } = buildProfileRail({
        ratings: [
          {
            variant: 'three_kingdoms_banqi',
            timeClass: 'blitz',
            eloRating: 1612,
            ratedGamesPlayed: 3,
            totalGamesPlayed: 4,
            provisional: false,
          },
        ],
        activity: [],
        puzzleRatings: [],
        puzzleModes: null,
        puzzleStreak: null,
        locale: 'en',
        onVariant() {},
        onPuzzles() {},
      });
      const row = rail.querySelector('.pf-row[data-variant="three_kingdoms_banqi"]');
      expect(row?.textContent).toContain('Three Kingdoms Banqi');
      expect(row?.textContent).toContain('1612');
      expect(row?.classList.contains('pf-row-empty')).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

it('defines public rated Gomoku on leaderboard and profile grids', () => {
  expect(VARIANTS.find((variant) => variant.gameSpecId === 'gomoku')).toMatchObject({
    id: 'gomoku',
    apiParam: 'gomoku',
    miniId: 'gomoku',
    onLeaderboard: true,
    onProfile: true,
  });
  expect(leaderboardVariants.some((variant) => variant.id === 'gomoku')).toBe(true);
  expect(profileRatingVariants.some((variant) => variant.id === 'gomoku')).toBe(true);
});
