import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  botLadderRungForEngine,
  CHINESE_CHECKERS_SPEC_ID,
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  DAYS_PER_MOVE_OPTIONS,
  exportFormatsForVariant,
  FFQ_BANQI_SPEC_ID,
  GAME_SPECS,
  type GameSpecId,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  hasStartFen,
  isAdminOnlyStudySpecId,
  isFlagGatedStudySpecId,
  isPublicGameSpec,
  isRetiredGameSpec,
  MAHJONG_SPEC_ID,
  maybeGameSpecForId,
  nextBotLadderRung,
  RETIRED_GAME_SPEC_IDS,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_ONLY_ANALYSIS_VARIANT_IDS,
  ANALYSIS_VARIANTS,
  LOCALIZED_ANALYSIS_VARIANT_IDS,
} from './analysis-catalog.js';
import { articles } from './articles-data.js';
import { mountDevelopers } from './developers-page.js';
import { EDITOR_VARIANT_IDS } from './editor/editor-catalog.js';
import { EMBED_ANALYSIS_VARIANTS, embedAnalysisVariant } from './embed/embed-analysis.js';
import { scoreChartSeatNames } from './embed/embed-score-chart.js';
import { embedScoreSeatColors } from './embed/embed-score-seat-colors.js';
import { CHAPTER_EMBED_VARIANTS } from './embed/embed-study-page.js';
import { ffqBanqiEnabled } from './feature-flags.js';
import { isFlipSeatVariant, seatInkForVariant } from './flip-seat-ink.js';
import {
  firstMoverColorName,
  secondMoverColorName,
  VARIANT_NAME_KEYS,
  variantDisplayLabel,
  variantNameKeyForSpecId,
} from './game-display.js';
import { LANDING_BOT_GAME_SPEC_IDS } from './landing-bot-policy.js';
import {
  enabledLandingVariantGameSpecs,
  type LandingRoomSetup,
  landingVariantSupportsPve,
  roomCreationGameSpecId,
  roomCreationRequestBody,
  variantLabelForGameSpec,
} from './landing-play.js';
import { panelPersonPaces } from './landing-play-panel.js';
import { buildReviewMeta } from './review/game-review-meta.js';
import {
  embedRendererKindForVariant,
  showcaseRendererKindForSpec,
  specIdForShowcaseVariant,
} from './showcase-dispatch.js';
import { setResolvedAdmin } from './signed-in-state.js';
import { buildStudyVariantSelect, STUDY_VARIANTS } from './study-catalog.js';
import {
  gameSpecIdFromRulesSlug,
  rulesHrefForGameSpec,
  rulesSlugForGameSpec,
} from './variant-public-surfaces.js';
import { SEAT_NAMING, seatsNamePlayers } from './variant-seat-label.js';
import {
  finishedGameHref,
  legacyGameRouteForRoomId,
  webVariantTenantForSpecId,
  webVariantTenants,
} from './variant-tenant/registry.js';
import { roomMarkerId } from './variant-tenant/room-chrome.js';
import {
  leaderboardVariants,
  profileRatingVariants,
  VARIANT_MINI_BY_GAME_SPEC,
  VARIANTS,
  variantMiniIdForGameSpec,
} from './variants.js';
import { WATCH_CHANNEL_MINI_IDS } from './watch-channel-markers.js';
import { mountChineseCheckersWatchReplay } from './watch-chinese-checkers-replay.js';
import { mountGoWatchReplay } from './watch-go-replay.js';
import { mountGomokuWatchReplay } from './watch-gomoku-replay.js';

vi.mock('./watch-go-replay.js', () => ({ mountGoWatchReplay: vi.fn() }));
vi.mock('./watch-gomoku-replay.js', () => ({ mountGomokuWatchReplay: vi.fn() }));
vi.mock('./watch-chinese-checkers-replay.js', () => ({
  mountChineseCheckersWatchReplay: vi.fn(),
}));

describe('Chinese checkers renderer integration', () => {
  // Launched: the channel is documented while the flag is on; the flag stays
  // its kill switch, and a spec flipped back to hidden drops it either way.
  it('documents the launched Chinese checkers TV channel while its flag is on', () => {
    const spec = maybeGameSpecForId(CHINESE_CHECKERS_SPEC_ID)!;
    const original = spec.publicSurface;
    try {
      expect(original).toBe('casual');
      for (const surface of ['hidden', 'casual'] as const) {
        spec.publicSurface = surface;
        for (const enabled of ['false', 'true']) {
          vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', enabled);
          const root = document.createElement('div');
          mountDevelopers(root);
          expect(root.textContent?.includes('chinese-checkers'), `${surface}, ${enabled}`).toBe(
            surface === 'casual' && enabled === 'true',
          );
        }
      }
    } finally {
      spec.publicSurface = original;
      vi.unstubAllEnvs();
    }
  });

  it('resolves showcase and game embeds to Chinese checkers, not the chess fallback', () => {
    expect(showcaseRendererKindForSpec(CHINESE_CHECKERS_SPEC_ID)).toBe(CHINESE_CHECKERS_SPEC_ID);
    expect(showcaseRendererKindForSpec(CHINESE_CHECKERS_SPEC_ID)).not.toBe('chess');
    expect(embedRendererKindForVariant(CHINESE_CHECKERS_SPEC_ID)).toBe(CHINESE_CHECKERS_SPEC_ID);
    expect(specIdForShowcaseVariant(CHINESE_CHECKERS_SPEC_ID)).toBe(CHINESE_CHECKERS_SPEC_ID);
    expect(WATCH_CHANNEL_MINI_IDS[CHINESE_CHECKERS_SPEC_ID]).toBe(CHINESE_CHECKERS_SPEC_ID);
  });

  // Studies (#1232): eligible, rooted at a kernel position, launched (so
  // offered whatever the flag says and no longer flag-gated on the server),
  // never admin-only.
  it('offers launched Chinese checkers studies without a flag gate', () => {
    expect(STUDY_VARIANTS.map((variant) => variant.id)).toContain(CHINESE_CHECKERS_SPEC_ID);
    expect(isAdminOnlyStudySpecId(CHINESE_CHECKERS_SPEC_ID)).toBe(false);
    expect(isFlagGatedStudySpecId(CHINESE_CHECKERS_SPEC_ID)).toBe(false);
    expect(hasStartFen(CHINESE_CHECKERS_SPEC_ID)).toBe(true);
    const offered = (isAdmin: boolean) =>
      [...buildStudyVariantSelect('variant', 'xiangqi', () => isAdmin).options].map(
        (option) => option.value,
      );
    try {
      for (const flag of ['false', 'true']) {
        vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', flag);
        expect(offered(false), `flag ${flag}`).toContain(CHINESE_CHECKERS_SPEC_ID);
        expect(offered(true), `flag ${flag}`).toContain(CHINESE_CHECKERS_SPEC_ID);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('loads the Chinese checkers watch renderer with compact/embed options intact', async () => {
    const root = document.createElement('div');
    const options = {
      compact: true,
      autoplay: false,
      pov: 'black' as const,
      flipped: true,
      metadataByRoomId: {},
    };
    const watch = webVariantTenantForSpecId(CHINESE_CHECKERS_SPEC_ID)?.watch;
    expect(watch?.family).toBe(CHINESE_CHECKERS_SPEC_ID);
    await watch?.mountReplay(root, 'ccp_test', options);
    expect(mountChineseCheckersWatchReplay).toHaveBeenCalledWith(root, 'ccp_test', options);
  });
});

describe('Go renderer integration', () => {
  it('documents the Go TV channel only once launched, while its flag is on', () => {
    const spec = maybeGameSpecForId(GO_SPEC_ID)!;
    const original = spec.publicSurface;
    const documented = () => {
      const root = document.createElement('div');
      mountDevelopers(root);
      // Whole ids only: "go" is inside "gomoku" and inside ordinary words.
      return [...root.querySelectorAll('code, pre, li, p')].some(
        (node) =>
          /chinese-checkers|jungle-flip/.test(node.textContent ?? '') &&
          (node.textContent ?? '').split(/[^\w-]+/).includes('go'),
      );
    };
    try {
      expect(original).toBe('hidden');
      for (const surface of ['hidden', 'casual'] as const) {
        spec.publicSurface = surface;
        for (const enabled of ['false', 'true']) {
          vi.stubEnv('VITE_GO_ENABLED', enabled);
          expect(documented(), `${surface}, ${enabled}`).toBe(
            surface === 'casual' && enabled === 'true',
          );
        }
      }
    } finally {
      spec.publicSurface = original;
      vi.unstubAllEnvs();
    }
  });

  it('resolves showcase and game embeds to Go, not the chess fallback', () => {
    expect(showcaseRendererKindForSpec(GO_SPEC_ID)).toBe(GO_SPEC_ID);
    expect(embedRendererKindForVariant(GO_SPEC_ID)).toBe(GO_SPEC_ID);
    expect(specIdForShowcaseVariant(GO_SPEC_ID)).toBe(GO_SPEC_ID);
    expect(WATCH_CHANNEL_MINI_IDS[GO_SPEC_ID]).toBe(GO_SPEC_ID);
  });

  it('loads the Go watch renderer with compact/embed options intact', async () => {
    const root = document.createElement('div');
    const options = {
      compact: true,
      autoplay: false,
      pov: 'black' as const,
      flipped: true,
      metadataByRoomId: {},
    };
    const watch = webVariantTenantForSpecId(GO_SPEC_ID)?.watch;
    expect(watch?.family).toBe(GO_SPEC_ID);
    await watch?.mountReplay(root, 'go_test', options);
    expect(mountGoWatchReplay).toHaveBeenCalledWith(root, 'go_test', options);
  });
});

describe('Gomoku renderer integration', () => {
  it('documents the Gomoku TV channel only when public and enabled', () => {
    const spec = maybeGameSpecForId('gomoku')!;
    const original = spec.publicSurface;
    try {
      for (const surface of ['hidden', 'casual'] as const) {
        spec.publicSurface = surface;
        for (const enabled of ['false', 'true']) {
          vi.stubEnv('VITE_GOMOKU_ENABLED', enabled);
          const root = document.createElement('div');
          mountDevelopers(root);
          expect(root.textContent?.includes('gomoku')).toBe(
            surface === 'casual' && enabled === 'true',
          );
        }
      }
    } finally {
      spec.publicSurface = original;
      vi.unstubAllEnvs();
    }
  });

  it('resolves showcase and game embeds to Gomoku', () => {
    expect(showcaseRendererKindForSpec('gomoku')).toBe('gomoku');
    expect(embedRendererKindForVariant('gomoku')).toBe('gomoku');
    expect(specIdForShowcaseVariant('gomoku')).toBe('gomoku');
  });

  it('loads the Gomoku watch renderer with compact/embed options intact', async () => {
    const root = document.createElement('div');
    const options = {
      compact: true,
      autoplay: false,
      pov: 'black' as const,
      metadataByRoomId: {},
    };
    const watch = webVariantTenantForSpecId('gomoku')?.watch;
    expect(watch?.family).toBe('gomoku');
    await watch?.mountReplay(root, 'gmk_test', options);
    expect(mountGomokuWatchReplay).toHaveBeenCalledWith(root, 'gmk_test', options);
  });
});

// Variant-wiring conformance. Adding a variant touches ~12 scattered sites; the
// create-request builders are the ones that fail SILENTLY when missed —
// roomCreationGameSpecId defaults any spec it does not list to dark chess, so a
// variant added to the picker but not the builders creates a dark-chess game
// (the invite-friend regression). This guards every present + future variant
// that the picker can offer.
//
// Every tenant currently offered in normal play-menu entry points must
// round-trip through both builders to itself.

const pickerTenants = webVariantTenants().filter((tenant) => tenant.landing?.offerInMenu());

function setupFor(gameSpecId: LandingRoomSetup['gameSpecId']): LandingRoomSetup {
  return {
    gameSpecId,
    rated: false,
    timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    preferredColor: 'random',
  };
}

describe('Chinese variant names', () => {
  it.each([
    { language: 'zh-CN', locale: 'zh-Hans', flipName: '翻翻兽棋', jungleName: '斗兽棋' },
    { language: 'zh-TW', locale: 'zh-Hant', flipName: '翻翻獸棋', jungleName: '鬥獸棋' },
  ] as const)(
    'names jungle-flip in $language while preserving Jungle',
    ({ locale, flipName, jungleName }) => {
      expect(variantLabelForGameSpec('jungle-flip', locale)).toBe(flipName);
      expect(variantLabelForGameSpec('jungle', locale)).toBe(jungleName);
    },
  );
});

describe('variant create-request conformance', () => {
  it('preserves the eight browser Rapfi choices and both human colours in hidden setup', () => {
    expect(landingVariantSupportsPve(GOMOKU_SPEC_ID)).toBe(true);
    for (const preferredColor of ['black', 'white'] as const) {
      for (const level of [1, 2, 3, 4, 5, 6, 7, 8]) {
        expect(
          roomCreationRequestBody(
            'pve',
            {
              ...setupFor(GOMOKU_SPEC_ID),
              preferredColor,
            },
            `rapfi-level-${level}`,
          ),
        ).toMatchObject({
          gameSpecId: GOMOKU_SPEC_ID,
          preferredColor,
          engineId: `rapfi-level-${level}`,
          mode: 'pve',
          rated: false,
        });
      }
    }
  });
  it('preserves Gomoku setup ids, colors and rated PvP while keeping PvE casual', () => {
    for (const mode of ['pvp', 'pve'] as const) {
      for (const preferredColor of ['black', 'white', 'random'] as const) {
        const setup = { ...setupFor(GOMOKU_SPEC_ID), rated: true, preferredColor };
        expect(roomCreationGameSpecId(setup)).toBe('gomoku');
        expect(roomCreationRequestBody(mode, setup)).toMatchObject({
          gameSpecId: 'gomoku',
          mode,
          rated: mode === 'pvp',
          preferredColor,
        });
      }
    }
  });

  it('has at least one selectable picker variant to check', () => {
    expect(pickerTenants.length).toBeGreaterThan(0);
  });

  it('every picker variant resolves to its OWN gameSpecId (no dark-chess fallthrough)', () => {
    for (const tenant of pickerTenants) {
      const resolved = roomCreationGameSpecId(setupFor(tenant.gameSpecId as never));
      expect(
        resolved,
        `${tenant.gameSpecId}: roomCreationGameSpecId fell through to a different spec`,
      ).toBe(tenant.gameSpecId);
    }
  });

  it('every picker variant POSTs a body carrying its own gameSpecId', () => {
    for (const tenant of pickerTenants) {
      const body = roomCreationRequestBody('pvp', setupFor(tenant.gameSpecId as never));
      expect(
        body.gameSpecId,
        `${tenant.gameSpecId}: roomCreationRequestBody dropped/changed the spec`,
      ).toBe(tenant.gameSpecId);
    }
  });
});

// Retired variants (Fortress and Atomic Xiangqi, 2026-10-11) leave the picker
// and the correspondence list, but a stale request for one must still carry its
// own id, so the server answers 410 retired_game_spec instead of the builder
// quietly turning it into a dark-chess game.
describe('retired variant conformance', () => {
  it('no picker variant and no correspondence variant is retired', () => {
    for (const tenant of pickerTenants) {
      expect(isRetiredGameSpec(tenant.gameSpecId), tenant.gameSpecId).toBe(false);
    }
    for (const id of CORRESPONDENCE_ELIGIBLE_SPEC_IDS) {
      expect(isRetiredGameSpec(id), id).toBe(false);
    }
  });

  it('a retired spec still resolves to itself, never to dark chess', () => {
    for (const id of RETIRED_GAME_SPEC_IDS) {
      expect(roomCreationGameSpecId(setupFor(id as never)), id).toBe(id);
      expect(roomCreationRequestBody('pvp', setupFor(id as never)).gameSpecId, id).toBe(id);
    }
  });
});

// Correspondence on every variant (2026-10-02). The picker offers a variant's
// days-per-move paces only when it is on the shared eligible list, so a variant
// added to the menu without joining that list silently gets real time only.
// Mahjong (four seats) is the deliberate exception.
describe('variant correspondence conformance', () => {
  it('every picker variant offers every days-per-move pace, casual, signed in', () => {
    for (const tenant of pickerTenants) {
      if (tenant.gameSpecId === MAHJONG_SPEC_ID) continue;
      if (tenant.gameSpecId === XIANGQI_MAHJONG_SPEC_ID) continue;
      if (tenant.gameSpecId === FFQ_BANQI_SPEC_ID) continue;
      expect(CORRESPONDENCE_ELIGIBLE_SPEC_IDS, tenant.gameSpecId).toContain(tenant.gameSpecId);
      const days = panelPersonPaces(tenant.gameSpecId as never, 'casual', true).filter(
        (pace) => pace.kind === 'days',
      );
      expect(days.length, `${tenant.gameSpecId}: days-per-move paces`).toBe(
        DAYS_PER_MOVE_OPTIONS.length,
      );
    }
  });

  it('every eligible variant has a web tenant or is Fog Chess on the chess shell', () => {
    const webSpecs = new Set(webVariantTenants().map((tenant) => tenant.gameSpecId));
    for (const specId of CORRESPONDENCE_ELIGIBLE_SPEC_IDS) {
      expect(webSpecs.has(specId), `${specId}: no web tenant draws its room`).toBe(true);
    }
  });
});

// The level medals on a profile and the "Challenge Level N" prompt after a win
// both read BOT_LADDERS (packages/game/src/bot-ladders.ts), and nothing else
// tells a launch that its variant is missing there: Chinese checkers launched
// without either. So every bot a launched variant offers is a rung, or is named
// here as off the ladder on purpose.
const OFF_LADDER_ENGINE_IDS: ReadonlySet<string> = new Set([
  // The worst-move bot: beating it is no step up.
  'fairy-stockfish-xiangqi-worst',
]);

function launchedBotsWithoutRung(
  rungFor: (gameSpecId: string, engineId: string) => unknown = botLadderRungForEngine,
): string[] {
  return webVariantTenants()
    .filter(
      (tenant) => isPublicGameSpec(tenant.gameSpecId) && !isRetiredGameSpec(tenant.gameSpecId),
    )
    .flatMap((tenant) =>
      (tenant.landing?.engineOptions ?? [])
        .filter((option) => !OFF_LADDER_ENGINE_IDS.has(option.id))
        .filter((option) => !rungFor(tenant.gameSpecId, option.id))
        .map((option) => `${tenant.gameSpecId}: ${option.id}`),
    );
}

describe('bot ladder conformance', () => {
  it('gives every bot a launched variant offers a medal rung', () => {
    expect(launchedBotsWithoutRung()).toEqual([]);
  });

  it('names every level of a launched variant left out of the ladders', () => {
    const missing = launchedBotsWithoutRung((gameSpecId, engineId) =>
      gameSpecId === CHINESE_CHECKERS_SPEC_ID ? null : botLadderRungForEngine(gameSpecId, engineId),
    );
    expect(missing).toHaveLength(7);
    expect(missing.every((entry) => entry.startsWith('chinese-checkers: '))).toBe(true);
  });

  it('offers no next level on a hidden variant', () => {
    const options = webVariantTenantForSpecId(GO_SPEC_ID)?.landing?.engineOptions ?? [];
    expect(options).toHaveLength(8);
    expect(options.map((option) => nextBotLadderRung(GO_SPEC_ID, option.id))).toEqual(
      options.map(() => null),
    );
  });

  it.each([[CHINESE_CHECKERS_SPEC_ID, 7]] as const)(
    'climbs %s one level at a time to level %i',
    (gameSpecId, top) => {
      const options = webVariantTenantForSpecId(gameSpecId)?.landing?.engineOptions ?? [];
      const steps = options.map((option) => {
        const step = nextBotLadderRung(gameSpecId, option.id);
        return [step?.current.rung, step?.current.name, step?.next?.rung ?? null];
      });
      steps.sort((a, b) => Number(a[0]) - Number(b[0]));
      expect(steps).toEqual(
        Array.from({ length: top }, (_, index) => [
          index + 1,
          `Bot Level ${index + 1}`,
          index + 1 === top ? null : index + 2,
        ]),
      );
    },
  );
});

// Variant identity markers (2026-10-08). The duck room's meta card showed a 🦆
// emoji, and the Atomic and Crazyhouse rooms the plain xiangqi marker, because
// each tenant and postgame page hand-picked its icon (a free-text glyph or a
// marker id) while every other surface derived it from the spec. Both cards now
// take only the spec and look the marker up in variants.ts; these pin that.
describe('variant marker conformance', () => {
  // HK mahjong is behind a flag and never shown as a variant: no marker, no icon.
  // FFQ also stays without a public rating row in its admin test.
  const markedTenants = webVariantTenants().filter(
    (tenant) =>
      tenant.gameSpecId !== MAHJONG_SPEC_ID &&
      tenant.gameSpecId !== FFQ_BANQI_SPEC_ID &&
      tenant.gameSpecId !== GOMOKU_SPEC_ID,
  );

  it('marks Xiangqi Mahjong with its own tile marker', () => {
    expect(markedTenants.map((tenant) => tenant.gameSpecId)).toContain(XIANGQI_MAHJONG_SPEC_ID);
    expect(variantMiniIdForGameSpec(XIANGQI_MAHJONG_SPEC_ID)).toBe('xiangqi-mahjong');
  });

  it('every tenant room resolves its OWN spec marker', () => {
    expect(markedTenants.length).toBeGreaterThan(0);
    for (const tenant of markedTenants) {
      const expected = variantMiniIdForGameSpec(tenant.gameSpecId);
      expect(expected, `${tenant.gameSpecId}: no variant marker`).not.toBeNull();
      expect(roomMarkerId(tenant.gameSpecId), tenant.gameSpecId).toBe(expected);
    }
  });

  it('every tenant review card draws its spec marker and no text glyph', () => {
    for (const tenant of markedTenants) {
      const { metaCard } = buildReviewMeta({
        gameSpecId: tenant.gameSpecId as GameSpecId,
        variantName: tenant.gameSpecId,
        status: '',
        game: { roomId: 'test_room' },
      });
      const icon = metaCard.querySelector('.game-meta-card__icon');
      const marker = icon?.querySelector('[data-variant-marker-id]');
      expect(marker?.getAttribute('data-variant-marker-id'), tenant.gameSpecId).toBe(
        variantMiniIdForGameSpec(tenant.gameSpecId),
      );
      expect(icon?.textContent, `${tenant.gameSpecId}: glyph text in the icon box`).toBe('');
    }
  });

  it('no meta-card caller hands in a free-text glyph or a hand-picked marker', () => {
    // The types already refuse `glyph`/`metaGlyph`/`metaMarkerId`; this catches a
    // cast or a spread that brings one back, and any emoji on those keys.
    const srcDir = dirname(fileURLToPath(import.meta.url));
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(path);
          continue;
        }
        if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue;
        const source = readFileSync(path, 'utf8');
        if (/\bmeta(Glyph|MarkerId)\??\s*:/.test(source))
          offenders.push(`${path}: metaGlyph/metaMarkerId`);
        for (const match of source.matchAll(
          /\b(?:buildReviewMeta|createGameMetaCard)\(\{([\s\S]*?)\n\s*\}\)/g,
        )) {
          const body = match[1] ?? '';
          if (/^\s*glyph\s*:/m.test(body)) offenders.push(`${path}: glyph on a meta card`);
          if (/\p{Extended_Pictographic}/u.test(body))
            offenders.push(`${path}: emoji in a meta card`);
        }
      }
    };
    walk(srcDir);
    expect(offenders).toEqual([]);
  });
});

// Finished-game links (2026-10-15, Xiangqi Mahjong launch prep). Profile rows,
// the bell, the database and featured cards all link a finished game. The
// legacy /game/:id page reads only the chess-shell event log, so a tenant with
// its own room client linked there is a dead page: Xiangqi Mahjong has no
// postgame route and fell through to it. A tenant links its room when it says
// its finished room is the page (the server suite pins what that shows a
// visitor; Xiangqi Mahjong's room then offers its review page), else its
// postgame route, else /game/:id. Hong Kong mahjong still has no finished-game
// page, and the server marks its rows unavailable.
describe('finished-game link conformance', () => {
  it('every tenant links a finished game to a page that mounts it', () => {
    for (const tenant of webVariantTenants()) {
      const roomId = `${tenant.roomIdPrefix}finished1`;
      const routeBase = tenant.gameRouteBase ?? tenant.reviewRouteBase;
      const expected = tenant.finishedGameOpensRoom
        ? `/room/${roomId}`
        : routeBase
          ? `${routeBase}/${roomId}`
          : `/game/${roomId}`;
      expect(finishedGameHref(roomId, tenant.gameSpecId), tenant.gameSpecId).toBe(expected);
      if (tenant.finishedGameOpensRoom) {
        expect(tenant.loadLiveRoomClient, `${tenant.gameSpecId}: no room client`).toBeDefined();
      }
    }
    expect(finishedGameHref('xmj_finished1', XIANGQI_MAHJONG_SPEC_ID)).toBe('/room/xmj_finished1');
  });
});

// The legacy /game/:id route (2026-10-16). It is the chess shell, which 403s
// on a tenant's event log ("Page failed to load"). A hand-typed /game/xmj_...
// mounted it because the redirect only knew postgame routes. Every tenant id
// now goes to its finished-game page or reads as not found; only the chess
// stack mounts the shell.
describe('legacy /game/:id route conformance', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('never mounts the chess shell for a tenant game', () => {
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'true');
    vi.stubEnv('VITE_MAHJONG_ENABLED', 'true');
    for (const tenant of webVariantTenants()) {
      const roomId = `${tenant.roomIdPrefix}finished1`;
      const route = legacyGameRouteForRoomId(roomId);
      if (tenant.gameSpecId === 'dark-chess') {
        expect(route, tenant.gameSpecId).toEqual({ kind: 'chess' });
        continue;
      }
      expect(route.kind, tenant.gameSpecId).not.toBe('chess');
      if (route.kind === 'redirect' && tenant.enabled()) {
        expect(route.href, tenant.gameSpecId).toBe(finishedGameHref(roomId, tenant.gameSpecId));
      }
    }
    expect(legacyGameRouteForRoomId('xmj_finished1')).toEqual({
      kind: 'redirect',
      href: '/room/xmj_finished1',
    });
    // Hong Kong mahjong has no finished-game page at all.
    expect(legacyGameRouteForRoomId('mj_finished1')).toEqual({ kind: 'not-found' });
    // A bare Fog Chess room id is what the route is for.
    expect(legacyGameRouteForRoomId('abc123')).toEqual({ kind: 'chess' });
  });

  it('reads a flagged-off tenant as not found rather than the chess shell', () => {
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'false');
    expect(legacyGameRouteForRoomId('xmj_finished1')).toEqual({ kind: 'not-found' });
  });
});

// Finished-game review conformance (2026-11-28). Duck Xiangqi's finished game
// rendered a snapshot replay (a plain MOVES list over mountReviewLayout, no
// tree, variations, clocks or crosstable) for weeks after its tree-review
// bundle existed, because the only check was that the tenant HAD a
// mountPostgame. This reads what the hook actually loads: the postgame module
// named in the hook itself, then the review bundle that module mounts, which
// must be a tree review (mountTreeReview). A tenant outside that shape names
// its reason here.
describe('finished-game review conformance', () => {
  const NO_TREE_REVIEW: Partial<Record<string, string>> = {
    'dark-chess': 'chess stack: a finished Fog Chess game opens the chess shell, not a tenant page',
    [MAHJONG_SPEC_ID]: 'Hong Kong mahjong has no finished-game page (flagged off)',
    [XIANGQI_MAHJONG_SPEC_ID]:
      'a match of hands, not a move tree: its own match review, reached from the room',
  };
  const srcDir = dirname(fileURLToPath(import.meta.url));

  /**
   * The module the tenant's mountPostgame hook dynamically imports, read off the
   * hook itself: `import('../x-postgame.js')` in source, which the test runner
   * rewrites to an import of '/src/x-postgame.ts'.
   */
  function postgameModule(mountPostgame: (...args: never[]) => unknown): string | null {
    const match = String(mountPostgame).match(/['"](?:\.\.\/|\/src\/)([\w-]+)\.(?:js|ts)['"]/);
    return match?.[1] ?? null;
  }

  it('every board variant postgame mounts its tree review', () => {
    const checked: string[] = [];
    const offenders: string[] = [];
    for (const tenant of webVariantTenants()) {
      const exemption = NO_TREE_REVIEW[tenant.gameSpecId];
      if (exemption) continue;
      const id = tenant.gameSpecId;
      checked.push(id);
      if (!tenant.mountPostgame) {
        offenders.push(`${id}: no postgame page`);
        continue;
      }
      const moduleName = postgameModule(tenant.mountPostgame);
      if (!moduleName) {
        offenders.push(`${id}: mountPostgame names no module`);
        continue;
      }
      const source = readFileSync(join(srcDir, `${moduleName}.ts`), 'utf8');
      // The snapshot fallback: a flat move list straight into the layout.
      if (/\bmountReviewLayout\(/.test(source)) {
        offenders.push(`${id}: ${moduleName} calls mountReviewLayout directly`);
      }
      const bundles = [
        ...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/review\/([\w-]+-review)\.js'/g),
      ].flatMap((match) =>
        [...(match[1] ?? '').matchAll(/\b(mount\w+Review)\b/g)].map((name) => ({
          fn: name[1] ?? '',
          bundle: match[2] ?? '',
        })),
      );
      const mounted = bundles.filter(({ fn }) => new RegExp(`\\b${fn}\\(`).test(source));
      if (mounted.length === 0) offenders.push(`${id}: ${moduleName} mounts no review bundle`);
      for (const { bundle } of mounted) {
        const bundleSource = readFileSync(join(srcDir, 'review', `${bundle}.ts`), 'utf8');
        if (!/\bmountTreeReview\(/.test(bundleSource)) {
          offenders.push(`${id}: ${bundle} is not a tree review`);
        }
      }
    }
    expect(offenders).toEqual([]);
    expect(checked).toContain('duck-xiangqi');
    expect(checked.length).toBeGreaterThan(10);
  });

  // The spectator chat (2026-12-02, #1232 playtest). Chinese checkers' review
  // page turned its chat off with `spectatorChat: false` while every other
  // board variant's page carried it, and nothing failed. A tree-review page
  // takes the meta card's `details` (the chat panel) into its review mount and
  // never switches the chat off, unless it names its reason here.
  const NO_SPECTATOR_CHAT: Partial<Record<string, string>> = {
    [FFQ_BANQI_SPEC_ID]: 'a private game: its HTTP boundary closes chat and favorites',
  };

  it('every board variant review page carries the spectator chat', () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const tenant of webVariantTenants()) {
      const id = tenant.gameSpecId;
      if (NO_TREE_REVIEW[id] || NO_SPECTATOR_CHAT[id] || !tenant.mountPostgame) continue;
      const moduleName = postgameModule(tenant.mountPostgame);
      if (!moduleName) continue;
      checked += 1;
      const source = readFileSync(join(srcDir, `${moduleName}.ts`), 'utf8');
      if (/\bspectatorChat\s*:\s*false\b/.test(source)) {
        offenders.push(`${id}: ${moduleName} turns the spectator chat off`);
      }
      if (!/\{[^}]*\bdetails\b[^}]*\}\s*=\s*buildReviewMeta\(/.test(source)) {
        offenders.push(`${id}: ${moduleName} does not take the meta card's details`);
      } else if (!/^\s*details(?:,|\s*:)/m.test(source)) {
        offenders.push(`${id}: ${moduleName} does not pass details to its review`);
      }
    }
    expect(offenders).toEqual([]);
    expect(checked).toBeGreaterThan(10);
  });

  it('every exemption names a registered tenant', () => {
    const ids = new Set(webVariantTenants().map((tenant) => tenant.gameSpecId));
    for (const id of Object.keys(NO_TREE_REVIEW)) expect(ids, id).toContain(id);
    for (const id of Object.keys(NO_SPECTATOR_CHAT)) expect(ids, id).toContain(id);
  });
});

describe('rules link conformance', () => {
  // A meta card, a review page and a rules page's play button all link a variant
  // to rulesHrefForGameSpec. A variant whose rules page has a different slug
  // must say so (RULES_GAME_SPEC_BY_SLUG), or the link 404s the day it goes
  // public. Future specs reserve metadata before they have a page; live hidden
  // playtests still need rules. `chess` is study-only: /rules/chess is the primer.
  it('every live variant links to a rules page that exists and points back', () => {
    const rulesSlugs = new Set(articles.filter((a) => a.kind === 'rules').map((a) => a.slug));
    for (const spec of GAME_SPECS) {
      if (isRetiredGameSpec(spec.id) || spec.id === 'chess' || spec.id === GOMOKU_SPEC_ID) continue;
      const slug = rulesSlugForGameSpec(spec.id);
      expect(rulesSlugs.has(slug), `${spec.id}: no /rules/${slug}`).toBe(true);
      expect(gameSpecIdFromRulesSlug(slug), slug).toBe(spec.id);
    }
    expect(rulesSlugForGameSpec(XIANGQI_MAHJONG_SPEC_ID)).toBe('xiangqi-mahjong-32');
  });
});

describe('FFQ banqi canonical web metadata', () => {
  it.each(['variants.ts', 'variant-seat-label.ts', 'game-display.ts', 'embed/embed-analysis.ts'])(
    'keeps %s exhaustive over canonical GameSpecId without registration bypasses',
    (file) => {
      // A literal union can mask a missing canonical registration. Once registered,
      // FFQ must use the same typed maps and metadata lookup as every other spec.
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).toMatch(/\bRecord\s*<\s*GameSpecId\s*,/);
      expect(source).not.toMatch(/===\s*['"]ffq-banqi['"]/);
    },
  );

  it('keys every dispatch map exactly by the registered game specs', () => {
    const ids = GAME_SPECS.map((spec) => spec.id).sort();
    expect(ids).toContain(FFQ_BANQI_SPEC_ID);
    for (const map of [
      VARIANT_MINI_BY_GAME_SPEC,
      SEAT_NAMING,
      VARIANT_NAME_KEYS,
      EMBED_ANALYSIS_VARIANTS,
    ]) {
      expect(Object.keys(map).sort()).toEqual(ids);
    }
  });

  it('uses FFQ banqi canonical name metadata without borrowing the Banqi name', () => {
    expect(VARIANT_NAME_KEYS).toHaveProperty('ffq-banqi', 'variant.ffqBanqi.name');
    expect(variantNameKeyForSpecId('ffq-banqi')).toBe('variant.ffqBanqi.name');
    expect(variantDisplayLabel(FFQ_BANQI_SPEC_ID)).toBe('Fanfanqi');
  });

  // Launched 2026-11-15: finished games are listed on /games and TV, which draw
  // them through the tenant's watch replay (the masked public postgame read).
  it('links FFQ finished games to review, registers the watch replay and lists record downloads', () => {
    const tenant = webVariantTenantForSpecId(FFQ_BANQI_SPEC_ID);
    expect(tenant?.gameRouteBase).toBe('/ffq-banqi/game');
    expect(tenant?.reviewRouteBase).toBe('/ffq-banqi/game');
    expect(tenant?.watch?.family).toBe('xiangqi');
    expect(exportFormatsForVariant(FFQ_BANQI_SPEC_ID)).toEqual(['pgn', 'json']);
    expect(finishedGameHref('ffq_finished', FFQ_BANQI_SPEC_ID)).toBe(
      '/ffq-banqi/game/ffq_finished',
    );
  });

  it('offers Three Kingdoms Banqi downloads on its finished review page', () => {
    // The export is the masked public record (server three-kingdoms-banqi-game-export.ts).
    expect(exportFormatsForVariant(THREE_KINGDOMS_BANQI_SPEC_ID)).toEqual(['pgn', 'json']);
    expect(webVariantTenantForSpecId(THREE_KINGDOMS_BANQI_SPEC_ID)?.reviewRouteBase).toBe(
      '/three-kingdoms-banqi/game',
    );
  });

  it('keeps FFQ banqi fixed Red/Black seats after canonical registration', () => {
    expect(SEAT_NAMING).toHaveProperty('ffq-banqi', 'seat-word');
    expect(seatsNamePlayers('ffq-banqi')).toBe(false);
    expect(isFlipSeatVariant('ffq-banqi')).toBe(false);
    expect(firstMoverColorName('ffq-banqi')).toBe('Red');
    expect(secondMoverColorName('ffq-banqi')).toBe('Black');
    // A Banqi-style firstColor must not swap the fixed FFQ seats.
    expect(seatInkForVariant('ffq-banqi', 'red', 'black')).toBe('red');
    expect(seatInkForVariant('ffq-banqi', 'black', 'black')).toBe('black');
  });

  // TV and /games use the watch replay registered above; only the
  // finished-game embed card stays closed.
  it('maps cached public FFQ analysis while finished-game embed cards stay closed', () => {
    expect(EMBED_ANALYSIS_VARIANTS['ffq-banqi']).toMatchObject({ route: 'ffq-banqi' });
    expect(embedAnalysisVariant('ffq-banqi')).not.toBeNull();
    expect(embedRendererKindForVariant('ffq-banqi')).toBeNull();
  });

  it('supports rated play, rules, the analysis board and board editor and observed study embeds without open correspondence or game embeds', () => {
    const id = 'ffq-banqi';
    expect(variantMiniIdForGameSpec(id)).toBe(id);
    // Rated in its own pool since 2026-12-12: a VARIANTS row, on the ladders and
    // profiles while the spec is public and its flag is on.
    expect(VARIANTS.map((variant) => variant.gameSpecId)).toContain(id);
    const ratedOpen = isPublicGameSpec(id) && ffqBanqiEnabled();
    expect((LANDING_BOT_GAME_SPEC_IDS as readonly string[]).includes(id)).toBe(
      isPublicGameSpec(id) && maybeGameSpecForId(id)?.runtimeStatus === 'live',
    );
    // Correspondence stays tenant-gated, off the open list.
    expect(CORRESPONDENCE_ELIGIBLE_SPEC_IDS as readonly string[]).not.toContain(id);
    expect(leaderboardVariants.map((variant) => variant.gameSpecId).includes(id)).toBe(ratedOpen);
    expect(profileRatingVariants.map((variant) => variant.gameSpecId).includes(id)).toBe(ratedOpen);
    // Registered channel identity is available before the server lists it.
    expect(WATCH_CHANNEL_MINI_IDS[id]).toBe(id);
    // The analysis board (#1300) and the board editor (#1372) carry the deal in the link.
    expect(ANALYSIS_VARIANTS.map((variant) => variant.id)).toContain(id);
    expect(EDITOR_VARIANT_IDS as readonly string[]).toContain(id);
    expect(STUDY_VARIANTS.map((variant) => variant.id)).toContain(id);
    expect(rulesHrefForGameSpec(id)).toBe(isPublicGameSpec(id) ? '/rules/fanfanqi' : null);
    expect(rulesSlugForGameSpec(id)).toBe('fanfanqi');
    expect(articles.find((article) => article.slug === 'fanfanqi')).toMatchObject({
      kind: 'rules',
      status: 'published',
    });
    expect(embedRendererKindForVariant(id)).toBeNull();
  });
});

describe('Gomoku launch capabilities and deliberate exclusions', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['false', 'true'])('gates localized play-menu entries on flag %s', (flag) => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', flag);
    for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
      const entries = enabledLandingVariantGameSpecs('pvp', locale).filter(
        (entry) => entry.gameSpecId === GOMOKU_SPEC_ID,
      );
      expect(entries).toEqual(
        flag === 'true'
          ? [{ gameSpecId: GOMOKU_SPEC_ID, label: locale === 'en' ? 'Gomoku' : '五子棋' }]
          : [],
      );
    }
  });

  it('offers public play, ratings, analysis, the board editor and studies', () => {
    expect(isPublicGameSpec(GOMOKU_SPEC_ID)).toBe(true);
    const tenant = webVariantTenants().find((tenant) => tenant.gameSpecId === GOMOKU_SPEC_ID);
    expect(tenant?.landing?.offerInMenu()).toBe(false);
    expect(tenant?.landing?.engineOptions).toHaveLength(8);
    expect(tenant?.landing?.capabilities.supportsRated).toBe(true);
    expect(VARIANTS.map((variant) => variant.gameSpecId)).toContain(GOMOKU_SPEC_ID);
    expect(leaderboardVariants.map((variant) => variant.gameSpecId)).toContain(GOMOKU_SPEC_ID);
    expect(profileRatingVariants.map((variant) => variant.gameSpecId)).toContain(GOMOKU_SPEC_ID);
    expect(LANDING_BOT_GAME_SPEC_IDS).toContain(GOMOKU_SPEC_ID);
    expect(ANALYSIS_VARIANTS.map((variant) => variant.id)).toContain(GOMOKU_SPEC_ID);
    expect(EDITOR_VARIANT_IDS).toContain(GOMOKU_SPEC_ID);
    expect(STUDY_VARIANTS.map((variant) => variant.id)).toContain(GOMOKU_SPEC_ID);
    expect(isAdminOnlyStudySpecId(GOMOKU_SPEC_ID)).toBe(false);
    expect(
      [...buildStudyVariantSelect('variant', 'xiangqi', () => false).options].map(
        (option) => option.value,
      ),
    ).toContain(GOMOKU_SPEC_ID);
    expect(EMBED_ANALYSIS_VARIANTS[GOMOKU_SPEC_ID]).toBeNull();
    expect(embedRendererKindForVariant(GOMOKU_SPEC_ID)).toBe('gomoku');
    expect(variantMiniIdForGameSpec(GOMOKU_SPEC_ID)).toBe('gomoku');
  });
});

// Go 9x9 (#1231) is launched behind its kill switch: with the flag off the menu,
// setup dialog and deep link offer it to an admin only, and it has no analysis
// board or editor. Planted: the admin row proves the
// entry exists, so the empty rows for a guest and a player are not vacuous.
describe('Go 9x9 kill switch and deliberate exclusions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setResolvedAdmin(undefined);
  });

  const goEntries = () =>
    enabledLandingVariantGameSpecs('pve', 'en').filter((entry) => entry.gameSpecId === GO_SPEC_ID);

  it.each([
    ['signed out', undefined, false],
    ['a player', false, false],
    ['an admin', true, true],
  ] as const)('offers Go to %s: %s', (_who, admin, offered) => {
    vi.stubEnv('VITE_GO_ENABLED', 'false');
    // Signed out resolves to no admin hint (the test has no stored hint).
    setResolvedAdmin(admin ?? false);
    const landing = webVariantTenantForSpecId(GO_SPEC_ID)?.landing;
    expect(landing?.offerInMenu()).toBe(offered);
    expect(landing?.acceptsDeepLink()).toBe(offered);
    expect(goEntries()).toHaveLength(offered ? 1 : 0);
  });

  it('the dev flag offers Go to a player', () => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    setResolvedAdmin(false);
    expect(webVariantTenantForSpecId(GO_SPEC_ID)?.landing?.offerInMenu()).toBe(true);
  });

  // The page itself is the server's to refuse (routes/go-games.ts): a visitor
  // who is not an admin gets the 404 an unknown game gets.
  it('links a finished game to its review page, not back to the room', () => {
    const tenant = webVariantTenantForSpecId(GO_SPEC_ID);
    expect(tenant?.gameRouteBase).toBe('/go/game');
    expect(tenant?.reviewRouteBase).toBe('/go/game');
    expect(tenant?.mountPostgame).toBeDefined();
    expect(tenant?.finishedGameOpensRoom).toBeUndefined();
    expect(finishedGameHref('go_done', GO_SPEC_ID)).toBe('/go/game/go_done');
  });

  it('names the bot once, as the server does, and leaves every public surface off', () => {
    const options = webVariantTenantForSpecId(GO_SPEC_ID)?.landing?.engineOptions ?? [];
    expect(options.map((option) => option.name)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((level) => `Go Bot Level ${level}`),
    );
    expect(new Set(options.map((option) => option.familyName))).toEqual(new Set(['Go Bot']));
    expect(isPublicGameSpec(GO_SPEC_ID)).toBe(false);
    expect(leaderboardVariants.map((variant) => variant.gameSpecId)).not.toContain(GO_SPEC_ID);
    expect(profileRatingVariants.map((variant) => variant.gameSpecId)).not.toContain(GO_SPEC_ID);
    expect(LANDING_BOT_GAME_SPEC_IDS).not.toContain(GO_SPEC_ID);
    expect(ANALYSIS_VARIANTS.map((variant) => variant.id)).not.toContain(GO_SPEC_ID);
    expect(EDITOR_VARIANT_IDS).not.toContain(GO_SPEC_ID);
    expect(CORRESPONDENCE_ELIGIBLE_SPEC_IDS).not.toContain(GO_SPEC_ID);
    expect(rulesHrefForGameSpec(GO_SPEC_ID)).toBeNull();
  });
});

// Launch-playbook rule 3: a surface a variant is left off is left off on
// purpose and pinned, so it fails closed. Xiangqi Mahjong has no position an
// editor or study can hold (hands are concealed tiles, not a board). Its
// analysis board (#1300) deals its own hand face up for one reader playing both
// seats, admin-only, and reads no game: no finished game or review links to it,
// so no wall is exposed (xiangqi-mahjong-analysis-links.test.ts). Its TV channel exists (spectators see only the public table; server
// xiangqi-mahjong-spectate.test.ts) but is listed only once the spec is public
// (server xiangqi-mahjong-listing.test.ts). Adding it to any of these is a
// product decision: change the pin with it. Its homepage bot (Misty) and its web rating-grid row are in, each behind
// the same gate as the variant itself; pinned below.
// Chinese checkers (#1232): its finished game links its own review page, and the census above checks that page is a tree review.
describe('Chinese checkers finished-game link', () => {
  it('links a finished game to its review page, not the room', () => {
    const tenant = webVariantTenants().find((each) => each.gameSpecId === CHINESE_CHECKERS_SPEC_ID);
    expect(tenant?.gameRouteBase).toBe('/chinese-checkers/game');
    expect(tenant?.reviewRouteBase).toBe('/chinese-checkers/game');
    expect(tenant?.mountPostgame).toBeDefined();
    expect(tenant?.finishedGameOpensRoom).toBeUndefined();
    expect(finishedGameHref('ccp_done', CHINESE_CHECKERS_SPEC_ID)).toBe(
      '/chinese-checkers/game/ccp_done',
    );
    // An escaped id stays one path segment.
    expect(finishedGameHref('ccp_a/b', CHINESE_CHECKERS_SPEC_ID)).toBe(
      '/chinese-checkers/game/ccp_a%2Fb',
    );
  });
});

describe('Xiangqi Mahjong deliberate exclusions', () => {
  const XMJ = 'xiangqi-mahjong';

  it('has an admin-only analysis board, and is not an editor or study variant', () => {
    expect(ANALYSIS_VARIANTS.map((variant) => variant.id)).toContain(XMJ);
    expect(ADMIN_ONLY_ANALYSIS_VARIANT_IDS).toEqual([XMJ]);
    expect(LOCALIZED_ANALYSIS_VARIANT_IDS as readonly string[]).not.toContain(XMJ);
    expect(EDITOR_VARIANT_IDS as readonly string[]).not.toContain(XMJ);
    expect(STUDY_VARIANTS.map((variant) => variant.id)).not.toContain(XMJ);
  });

  // The review page (2026-10-16) replays a FINISHED match with every tile face
  // up; it is a replay only, so analysis, editor and study stay out above. The
  // room stays the finished game's link, and its Review button opens this page;
  // the server refuses the page's API for a live match (hidden-info test in
  // apps/server/src/routes/xiangqi-mahjong-games.test.ts).
  it('has a review page for a finished match, reached from its room', () => {
    const tenant = webVariantTenants().find((each) => each.gameSpecId === XMJ);
    expect(tenant?.gameRouteBase).toBe('/xiangqi-mahjong/game');
    expect(tenant?.mountPostgame).toBeDefined();
    expect(tenant?.finishedGameOpensRoom).toBe(true);
    expect(finishedGameHref('xmj_done', XMJ)).toBe('/room/xmj_done');
  });

  it('has a watch channel marker, and no game embed', () => {
    expect(WATCH_CHANNEL_MINI_IDS[XMJ]).toBe(XMJ);
    expect(embedRendererKindForVariant(XMJ)).toBeNull();
  });

  // The shelf lists it, but the Lobby rows, Quick Pairing chip and play panel
  // only draw a variant the play menu offers (landingSeedVariantOffered), which
  // is the allowlist until launch; the server refuses the room the same way.
  it('is on the homepage bot shelf, played by Misty', () => {
    expect(LANDING_BOT_GAME_SPEC_IDS as readonly string[]).toContain(XMJ);
  });

  // The rating-grid row follows the launch switch (XMJ's publicSurface in
  // packages/game/src/game-specs.ts), not the web flag: the flag is on for the
  // allowlisted playtest, while the server keeps the pool off every grid until
  // launch. The pin follows the switch, so launch needs no edit here
  // (launch-switch.test.ts checks every other list against the same switch).
  it('has a VARIANTS row, on the rating grids exactly when the switch is on', () => {
    const launched = isPublicGameSpec(XMJ);
    const row = VARIANTS.find((variant) => variant.gameSpecId === XMJ);
    expect(row?.miniId).toBe('xiangqi-mahjong');
    expect(leaderboardVariants.map((variant) => variant.gameSpecId).includes(XMJ)).toBe(launched);
    expect(profileRatingVariants.map((variant) => variant.gameSpecId).includes(XMJ)).toBe(launched);
  });
});

// Go 9x9 studies (#1231): launched, with a review, an embed board and
// Black-first score-chart seats.
describe('Go 9x9 study surface', () => {
  it('is an admin-only study variant with every study dispatch point joined', () => {
    expect(STUDY_VARIANTS.map((variant) => variant.id)).toContain(GO_SPEC_ID);
    expect(isAdminOnlyStudySpecId(GO_SPEC_ID)).toBe(true);
    const offered = (admin: boolean) =>
      [...buildStudyVariantSelect('variant', 'xiangqi', () => admin).options].map(
        (option) => option.value,
      );
    expect(offered(false)).not.toContain(GO_SPEC_ID);
    expect(offered(true)).toContain(GO_SPEC_ID);
    expect(CHAPTER_EMBED_VARIANTS.has(GO_SPEC_ID)).toBe(true);
    expect(embedScoreSeatColors(GO_SPEC_ID)).toEqual({ red: 'black', black: 'white' });
    expect(scoreChartSeatNames(GO_SPEC_ID)).toEqual({ red: 'Black', black: 'White' });
  });
});

// Launched Three Kingdoms Banqi studies are public alongside the casual game.
describe('Three Kingdoms banqi study surface', () => {
  it('is a launched study variant offered in the public picker', () => {
    expect(STUDY_VARIANTS.map((variant) => variant.id)).toContain(THREE_KINGDOMS_BANQI_SPEC_ID);
    expect(isAdminOnlyStudySpecId(THREE_KINGDOMS_BANQI_SPEC_ID)).toBe(false);
    const offered = [...buildStudyVariantSelect('variant', 'xiangqi', () => false).options].map(
      (option) => option.value,
    );
    expect(offered).toContain(THREE_KINGDOMS_BANQI_SPEC_ID);
  });
});

// Shared review surfaces: when a variant graduates from hidden/admin-only to a
// public surface, its postgame page must not keep leftover private-gate
// suppressions that disable spectator chat or strip the favorite button.
describe('launched variant review pages keep shared chat and favorite surfaces', () => {
  const srcDir = dirname(fileURLToPath(import.meta.url));
  const SUPPRESSION_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
    { label: 'spectatorChat: false', pattern: /\bspectatorChat\s*:\s*false\b/ },
    { label: 'delete favoriteGameId', pattern: /\bdelete\s+\w+\.dataset\.favoriteGameId\b/ },
  ];

  const hiddenPostgameFiles = new Set(
    GAME_SPECS.filter(
      (spec) => spec.runtimeStatus === 'live' && spec.publicSurface === 'hidden',
    ).flatMap((spec) => [`${spec.id}-postgame.ts`, `live-${spec.id}-postgame.ts`]),
  );

  it('no launched postgame page suppresses spectator chat or deletes favoriteGameId', () => {
    const postgameFiles = readdirSync(srcDir).filter(
      (file) => file.endsWith('-postgame.ts') && !file.endsWith('.test.ts'),
    );
    expect(postgameFiles.length).toBeGreaterThan(5);
    const hits: string[] = [];
    for (const file of postgameFiles) {
      if (hiddenPostgameFiles.has(file)) continue;
      const source = readFileSync(join(srcDir, file), 'utf8');
      for (const { label, pattern } of SUPPRESSION_PATTERNS) {
        if (pattern.test(source)) hits.push(`${file}: ${label}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('the suppression check catches planted chat and favorite suppressions', () => {
    for (const { pattern } of SUPPRESSION_PATTERNS) {
      expect(
        pattern.test(
          'buildReviewMeta({ spectatorChat: false }); delete root.dataset.favoriteGameId;',
        ),
      ).toBe(true);
    }
  });
});
