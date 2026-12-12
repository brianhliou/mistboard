// The launch switch (a spec's publicSurface in packages/game game-specs.ts)
// decides whether a playtest variant is public. This file holds the web lists to
// it: the variant's public surface, its rules page, the leaderboard and profile
// rating rows, for the switch as it stands and with Xiangqi Mahjong's switch
// flipped on. /stats has no per-variant breakdown since 2026-12-02. The server half is
// apps/server/src/launch-switch.test.ts.

import type * as Game from '@mistboard/game';
import {
  CANONICAL_VARIANT_ORDER,
  deriveLaunchLists,
  GAME_SPECS,
  isPublicGameSpec,
  publicSpecPredicate,
  XIANGQI_MAHJONG_SPEC_ID,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';

const XMJ = XIANGQI_MAHJONG_SPEC_ID;
const XMJ_RULES_SLUG = 'xiangqi-mahjong-32';

/** Every web surface's answer to "is XMJ listed publicly?", read from freshly
 *  imported modules so a mocked switch reaches them. */
async function xmjListedOnWeb(): Promise<Record<string, boolean>> {
  const surfaces = await import('./variant-public-surfaces.js');
  const variants = await import('./variants.js');
  return {
    'public surface': surfaces.variantPublicSurfaceEnabled(XMJ),
    'rules page listed and indexed': surfaces.rulesSlugPublicSurfaceEnabled(XMJ_RULES_SLUG),
    leaderboard: variants.leaderboardVariants.some((v) => v.gameSpecId === XMJ),
    'profile rating card': variants.profileRatingVariants.some((v) => v.gameSpecId === XMJ),
  };
}

function everyValue(record: Record<string, boolean>, value: boolean): Record<string, boolean> {
  return Object.fromEntries(Object.keys(record).map((key) => [key, value]));
}

afterEach(() => {
  vi.doUnmock('@mistboard/game');
  vi.resetModules();
});

describe('launch switch on the web', () => {
  it('XMJ is public on every web surface', async () => {
    expect(isPublicGameSpec(XMJ)).toBe(true);
    const listed = await xmjListedOnWeb();
    expect(listed).toEqual(everyValue(listed, true));
  });

  it('every web surface agrees with the switch as it stands', async () => {
    const listed = await xmjListedOnWeb();
    expect(listed).toEqual(everyValue(listed, isPublicGameSpec(XMJ)));
  });

  it('flipping the XMJ switch lists it on every web surface', async () => {
    const isPublic = publicSpecPredicate(
      GAME_SPECS.map((spec) =>
        spec.id === XMJ ? { ...spec, publicSurface: 'casual' as const } : spec,
      ),
    );
    const lists = deriveLaunchLists(isPublic);
    expect(lists.canonicalVariantOrder.filter((id) => id !== XMJ)).toEqual(
      CANONICAL_VARIANT_ORDER.filter((id) => id !== XMJ),
    );
    vi.resetModules();
    vi.doMock('@mistboard/game', async (importOriginal) => {
      const actual = await importOriginal<typeof Game>();
      return {
        ...actual,
        isPublicGameSpec: (id: string | null | undefined) => id != null && isPublic(id),
        CANONICAL_VARIANT_ORDER: lists.canonicalVariantOrder,
        CORRESPONDENCE_ELIGIBLE_SPEC_IDS: lists.correspondenceEligible,
        CORRESPONDENCE_ALLOWLISTED_SPEC_IDS: lists.correspondenceAllowlisted,
        ALLOWLISTED_PLAYTEST_SPEC_IDS: lists.allowlisted,
      };
    });
    const listed = await xmjListedOnWeb();
    expect(listed).toEqual(everyValue(listed, true));
  });
});

async function mockGomokuSurface(surface: 'hidden' | 'casual') {
  const isPublic = publicSpecPredicate(
    GAME_SPECS.map((spec) => (spec.id === 'gomoku' ? { ...spec, publicSurface: surface } : spec)),
  );
  const lists = deriveLaunchLists(isPublic);
  vi.resetModules();
  vi.doMock('@mistboard/game', async (importOriginal) => {
    const actual = await importOriginal<typeof Game>();
    return {
      ...actual,
      isPublicGameSpec: (id: string | null | undefined) => id != null && isPublic(id),
      CANONICAL_VARIANT_ORDER: lists.canonicalVariantOrder,
      CORRESPONDENCE_ELIGIBLE_SPEC_IDS: lists.correspondenceEligible,
      CORRESPONDENCE_ALLOWLISTED_SPEC_IDS: lists.correspondenceAllowlisted,
      ALLOWLISTED_PLAYTEST_SPEC_IDS: lists.allowlisted,
    };
  });
}

it.each(['hidden', 'casual'] as const)(
  'Gomoku rating definition follows publicSurface %s without a runtime flag change',
  async (surface) => {
    await mockGomokuSurface(surface);
    const registry = await import('./variants.js');
    expect(registry.VARIANTS.find((variant) => variant.id === 'gomoku')).toBeDefined();
    for (const grid of [registry.leaderboardVariants, registry.profileRatingVariants]) {
      expect(grid.some((variant) => variant.id === 'gomoku')).toBe(surface === 'casual');
    }
  },
);

it.each(['hidden', 'casual'] as const)('Gomoku title follows publicSurface %s', async (surface) => {
  await mockGomokuSurface(surface);
  const page = await import('./champions-page.js');
  expect(page.TITLES.some((title) => title.gameId === 'gomoku')).toBe(surface === 'casual');
  expect(page.buildChampions('en').querySelector('[data-game="gomoku"]') !== null).toBe(
    surface === 'casual',
  );
});

it.each(['hidden', 'casual'] as const)(
  'Gomoku flair picker follows publicSurface %s without invalidating existing wearers',
  async (surface) => {
    await mockGomokuSurface(surface);
    const flair = await import('./flair.js');
    expect(flair.isFlairKey('variant-gomoku')).toBe(true);
    expect(flair.flairOfferedInPicker('variant-gomoku')).toBe(surface === 'casual');
    for (const key of ['variant-dark-chess', 'variant-atomic-xiangqi']) {
      expect(flair.isFlairKey(key)).toBe(true);
      expect(flair.buildFlairIcon(key).querySelector('.flair-mask')).not.toBeNull();
    }
    expect(flair.flairOfferedInPicker('variant-dark-chess')).toBe(true);
    expect(flair.flairOfferedInPicker('variant-atomic-xiangqi')).toBe(false);
  },
);

async function chineseCheckersListedOnWeb() {
  const surfaces = await import('./variant-public-surfaces.js');
  const variants = await import('./variants.js');
  const game = await import('@mistboard/game');
  return {
    public: surfaces.variantPublicSurfaceEnabled('chinese-checkers'),
    rules: surfaces.rulesSlugPublicSurfaceEnabled('chinese-checkers'),
    indexable: !surfaces.articleIsNoindex({ kind: 'rules', slug: 'chinese-checkers' }),
    leaderboard: variants.leaderboardVariants.some((v) => v.gameSpecId === 'chinese-checkers'),
    profile: variants.profileRatingVariants.some((v) => v.gameSpecId === 'chinese-checkers'),
    shelf: game.CANONICAL_VARIANT_ORDER.includes('chinese-checkers'),
  };
}

it('Chinese Checkers is launched: public, rated, on the shelf and correspondence-eligible (#1232)', async () => {
  vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
  const game = await import('@mistboard/game');
  expect(game.gameSpecForId('chinese-checkers')).toMatchObject({
    publicSurface: 'casual',
    runtimeStatus: 'live',
    rated: true,
  });
  expect(game.isCorrespondenceRatedSpec('chinese-checkers')).toBe(true);
  expect(game.CORRESPONDENCE_ELIGIBLE_SPEC_IDS).toContain('chinese-checkers');
  expect(game.FLAG_GATED_STUDY_SPEC_IDS).not.toContain('chinese-checkers');
  const listed = await chineseCheckersListedOnWeb();
  expect(listed).toEqual(everyValue(listed, true));
  // The flair key joins the picker with the switch.
  const flair = await import('./flair.js');
  expect(flair.isFlairKey('variant-chinese-checkers')).toBe(true);
  expect(flair.flairOfferedInPicker('variant-chinese-checkers')).toBe(true);
  vi.unstubAllEnvs();
});

it('hiding Chinese Checkers removes every public web listing again', async () => {
  const isPublic = publicSpecPredicate(
    GAME_SPECS.map((spec) =>
      spec.id === 'chinese-checkers' ? { ...spec, publicSurface: 'hidden' as const } : spec,
    ),
  );
  const lists = deriveLaunchLists(isPublic);
  vi.resetModules();
  vi.doMock('@mistboard/game', async (importOriginal) => ({
    ...(await importOriginal<typeof Game>()),
    isPublicGameSpec: (id: string | null | undefined) => id != null && isPublic(id),
    CANONICAL_VARIANT_ORDER: lists.canonicalVariantOrder,
  }));
  const listed = await chineseCheckersListedOnWeb();
  expect(listed).toEqual(everyValue(listed, false));
});

async function goListedOnWeb() {
  const surfaces = await import('./variant-public-surfaces.js');
  const variants = await import('./variants.js');
  const game = await import('@mistboard/game');
  return {
    public: surfaces.variantPublicSurfaceEnabled('go'),
    rules: surfaces.rulesSlugPublicSurfaceEnabled('go'),
    indexable: !surfaces.articleIsNoindex({ kind: 'rules', slug: 'go' }),
    leaderboard: variants.leaderboardVariants.some((v) => v.gameSpecId === 'go'),
    profile: variants.profileRatingVariants.some((v) => v.gameSpecId === 'go'),
    shelf: game.CANONICAL_VARIANT_ORDER.includes('go'),
  };
}

it('Go is launched: public, rated, on the shelf and correspondence-eligible (#1231)', async () => {
  vi.stubEnv('VITE_GO_ENABLED', 'true');
  const game = await import('@mistboard/game');
  expect(game.gameSpecForId('go')).toMatchObject({
    publicSurface: 'casual',
    runtimeStatus: 'live',
    rated: true,
  });
  expect(game.isCorrespondenceRatedSpec('go')).toBe(true);
  expect(game.CORRESPONDENCE_ELIGIBLE_SPEC_IDS).toContain('go');
  expect(game.ADMIN_ONLY_STUDY_SPEC_IDS).not.toContain('go');
  const listed = await goListedOnWeb();
  expect(listed).toEqual(everyValue(listed, true));
  const flair = await import('./flair.js');
  expect(flair.isFlairKey('variant-go')).toBe(true);
  expect(flair.flairOfferedInPicker('variant-go')).toBe(true);
  vi.unstubAllEnvs();
});

it('hiding Go removes every public web listing again', async () => {
  const isPublic = publicSpecPredicate(
    GAME_SPECS.map((spec) =>
      spec.id === 'go' ? { ...spec, publicSurface: 'hidden' as const } : spec,
    ),
  );
  const lists = deriveLaunchLists(isPublic);
  vi.resetModules();
  vi.doMock('@mistboard/game', async (importOriginal) => ({
    ...(await importOriginal<typeof Game>()),
    isPublicGameSpec: (id: string | null | undefined) => id != null && isPublic(id),
    CANONICAL_VARIANT_ORDER: lists.canonicalVariantOrder,
  }));
  const listed = await goListedOnWeb();
  expect(listed).toEqual(everyValue(listed, false));
});

async function gomokuListedOnWeb() {
  const surfaces = await import('./variant-public-surfaces.js');
  const variants = await import('./variants.js');
  const game = await import('@mistboard/game');
  return {
    public: surfaces.variantPublicSurfaceEnabled('gomoku'),
    rules: surfaces.rulesSlugPublicSurfaceEnabled('gomoku'),
    leaderboard: variants.leaderboardVariants.some((v) => v.gameSpecId === 'gomoku'),
    profile: variants.profileRatingVariants.some((v) => v.gameSpecId === 'gomoku'),
    shelf: game.CANONICAL_VARIANT_ORDER.includes('gomoku'),
  };
}

it('Gomoku is public with rated live play and rated or casual correspondence', async () => {
  const game = await import('@mistboard/game');
  expect(game.gameSpecForId('gomoku')).toMatchObject({ publicSurface: 'casual', rated: true });
  const listed = await gomokuListedOnWeb();
  expect(listed).toEqual(everyValue(listed, true));
  expect(game.CORRESPONDENCE_ELIGIBLE_SPEC_IDS).toContain('gomoku');
  expect(game.isCorrespondenceRatedSpec('gomoku')).toBe(true);
});

it('a hidden Gomoku switch removes every public listing again', async () => {
  await mockGomokuSurface('hidden');
  const listed = await gomokuListedOnWeb();
  expect(listed).toEqual(everyValue(listed, false));
});

async function threeKingdomsListedOnWeb() {
  const surfaces = await import('./variant-public-surfaces.js');
  const game = await import('@mistboard/game');
  return {
    public: surfaces.variantPublicSurfaceEnabled('three-kingdoms-banqi'),
    rules: surfaces.rulesSlugPublicSurfaceEnabled('three-kingdoms-banqi'),
    indexable: !surfaces.articleIsNoindex({ kind: 'rules', slug: 'three-kingdoms-banqi' }),
    shelf: game.CANONICAL_VARIANT_ORDER.includes('three-kingdoms-banqi'),
  };
}

it('Three Kingdoms Banqi is launched and rated, live and by correspondence', async () => {
  const game = await import('@mistboard/game');
  expect(game.gameSpecForId('three-kingdoms-banqi')).toMatchObject({ publicSurface: 'casual' });
  expect(game.gameSpecForId('three-kingdoms-banqi').rated).toBe(true);
  expect(game.ratingPoolForSpec('three-kingdoms-banqi')).toBe('three_kingdoms_banqi');
  expect(game.isCorrespondenceRatedSpec('three-kingdoms-banqi')).toBe(true);
  const listed = await threeKingdomsListedOnWeb();
  expect(listed).toEqual(everyValue(listed, true));
  // Correspondence follows launch (#1002 built it), rated or casual since 2026-12-01.
  expect(game.CORRESPONDENCE_ELIGIBLE_SPEC_IDS).toContain('three-kingdoms-banqi');
});

it('hiding Three Kingdoms Banqi removes every public web listing again', async () => {
  vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'false');
  const isPublic = publicSpecPredicate(
    GAME_SPECS.map((spec) =>
      spec.id === 'three-kingdoms-banqi' ? { ...spec, publicSurface: 'hidden' as const } : spec,
    ),
  );
  const lists = deriveLaunchLists(isPublic);
  vi.resetModules();
  vi.doMock('@mistboard/game', async (importOriginal) => ({
    ...(await importOriginal<typeof Game>()),
    isPublicGameSpec: (id: string | null | undefined) => id != null && isPublic(id),
    CANONICAL_VARIANT_ORDER: lists.canonicalVariantOrder,
  }));
  const listed = await threeKingdomsListedOnWeb();
  expect(listed).toEqual(everyValue(listed, false));
  vi.unstubAllEnvs();
});

it('Fanfanqi launches public casual play and search listings without rating or correspondence listings', async () => {
  const game = await import('@mistboard/game');
  const surfaces = await import('./variant-public-surfaces.js');
  const variants = await import('./variants.js');
  const id = game.FFQ_BANQI_SPEC_ID;
  expect(game.gameSpecForId(id)).toMatchObject({ publicSurface: 'casual', runtimeStatus: 'live' });
  expect(surfaces.variantPublicSurfaceEnabled(id)).toBe(true);
  expect(surfaces.rulesHrefForGameSpec(id)).toBe('/rules/fanfanqi');
  expect(surfaces.articleIsNoindex({ kind: 'rules', slug: 'fanfanqi' })).toBe(false);
  expect(game.CANONICAL_VARIANT_ORDER).toContain(id);
  for (const rated of [variants.leaderboardVariants, variants.profileRatingVariants]) {
    expect(rated.some((variant) => variant.gameSpecId === id)).toBe(false);
  }
  expect(game.CORRESPONDENCE_ELIGIBLE_SPEC_IDS).not.toContain(id);
  expect(game.CORRESPONDENCE_ALLOWLISTED_SPEC_IDS).not.toContain(id);
});
