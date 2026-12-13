import { afterEach, describe, expect, it, vi } from 'vitest';
// The server cannot import the web bundle, so two of its dispatch surfaces
// hand-maintain per-variant entries that must mirror the web tenant registry:
// the SPA fallback allowlist (server-policy.ts isClientRoute) and the tenant
// registry populated by register-tenants.ts. These tests import the server
// source directly (same pattern as articles-meta-sync.test.ts) so a new
// variant that misses either surface fails here instead of shipping 404s on
// postgame refreshes or create requests that silently fall through to the
// chess stack. When this test landed it caught five tenants whose game routes
// were missing from isClientRoute (fortress-xiangqi and four since-deleted
// tenants).
import { isClientRoute, isReviewShellRoute } from '../../server/src/server-policy.js';
// Side-effect import: populates the server tenant registry exactly like
// apps/server/src/index.ts (and registry.test.ts) do.
import '../../server/src/variant-tenant/register-tenants.js';
import {
  BOT_DEFAULT_TIME_CONTROL_ID,
  defaultEngineTimeControl,
  ENGINE_FLOORED_GAME_SPEC_IDS,
  FFQ_BANQI_SPEC_ID,
  GOMOKU_SPEC_ID,
  isAllowedEngineTimeControl,
  isRetiredGameSpec,
  maybeGameSpecForId,
  RETIRED_GAME_SPEC_IDS,
  TIME_CONTROLS,
  VARIANT_DEFAULT_GAME_SPEC_IDS,
  variantDefaultTimeControl,
} from '@mistboard/game';
import { BANQI_PLAYABLE_ENGINES } from '../../server/src/banqi-engine.js';
import { crosstableReviewUrl } from '../../server/src/crosstable.js';
import { JIEQI_JQE_ENGINE_ID, JIEQI_PLAYABLE_ENGINES } from '../../server/src/jieqi-engine.js';
import { JUNGLE_FLIP_PLAYABLE_ENGINES } from '../../server/src/jungle-flip-engine.js';
import {
  JUNGLE_PLAYABLE_ENGINE_IDS,
  jungleEngineDisplayName,
} from '../../server/src/server-jungle-engine.js';
import { registeredVariantTenants } from '../../server/src/variant-tenant/registry.js';
import {
  XIANGQI_DEFAULT_ENGINE_ID,
  XIANGQI_PICKER_ENGINES,
  XIANGQI_PUBLIC_ENGINES,
} from '../../server/src/xiangqi-engine-catalog.js';
import type { FeaturedGame } from './game-display.js';
import { reviewUrlForGame } from './game-meta.js';
import { landingBotOffer } from './landing-bot-policy.js';
import {
  jieqiEngineOptions,
  jungleEngineOptions,
  jungleFlipEngineOptions,
  setJungleEngineOptions,
  webVariantTenants,
} from './variant-tenant/registry.js';
import { VARIANTS } from './variants.js';
import { boardAspectForSpec, hasBoardAspect } from './watch-board-aspect.js';
import { WATCH_CHANNEL_MINI_IDS } from './watch-channel-markers.js';

const SAMPLE_ROOM_SUFFIX = 'abc123';

describe('Banqi engine picker mirror', () => {
  it('keeps the historical id at L7 and the NNUE id at L8, with L4 selected by default', () => {
    const landing = webVariantTenants().find((tenant) => tenant.gameSpecId === 'banqi')!.landing!;
    expect(landing.engineOptions?.map(({ id, name }) => ({ id, name }))).toEqual(
      [...BANQI_PLAYABLE_ENGINES].reverse().map((tier) => ({
        id: tier.id,
        name: `Misty Level ${tier.level}`,
      })),
    );
    expect(landing.engineOptions?.slice(0, 2).map((tier) => tier.id)).toEqual([
      'misty-banqi-level-8',
      'misty-banqi',
    ]);
    expect(landing.defaultEngineId).toBe('misty-banqi-level-4');
  });
});

describe('Jungle runtime level availability', () => {
  it('keeps the existing Misty default on an older binary and never picks KataGo as fallback', () => {
    const all = jungleEngineOptions(null);
    const tenant = webVariantTenants().find((item) => item.gameSpecId === 'jungle')!;
    try {
      setJungleEngineOptions(
        all.filter((engine) => !engine.id.startsWith('misty-jungle-classical-')),
      );
      expect((tenant.landing!.engineOptions ?? []).map((engine) => engine.id)).toEqual([
        'katago-jungle',
        'misty-jungle-level-2',
      ]);
      expect(tenant.landing!.defaultEngineId).toBe('misty-jungle-level-2');
      setJungleEngineOptions(all);
      expect(tenant.landing!.defaultEngineId).toBe('misty-jungle-classical-level-4');
    } finally {
      setJungleEngineOptions(all);
    }
  });
});

describe('Flip Jungle engine picker mirror', () => {
  it('keeps historical classical L7 and neural L8 separate, with L4 selected by default', () => {
    for (const withNet of [false, true]) {
      expect(jungleFlipEngineOptions(withNet).map(({ id, name }) => ({ id, name }))).toEqual(
        [...JUNGLE_FLIP_PLAYABLE_ENGINES]
          .filter((tier) => tier.level !== 8 || withNet)
          .reverse()
          .map((tier) => ({ id: tier.id, name: `Misty Level ${tier.level}` })),
      );
    }
    expect(
      webVariantTenants().find((tenant) => tenant.gameSpecId === 'jungle-flip')!.landing!
        .defaultEngineId,
    ).toBe('misty-jungle-flip-level-4');
  });
});

describe('FFQ banqi launch preparation', () => {
  it('registers live and review clients alongside server discovery metadata', () => {
    const web = webVariantTenants().find((tenant) => tenant.gameSpecId === 'ffq-banqi');
    expect(web?.roomIdPrefix).toBe('ffq_');
    expect(web?.loadLiveRoomClient).toBeTypeOf('function');
    expect(web?.watch?.mountReplay).toBeTypeOf('function');
    expect(web?.gameRouteBase).toBe('/ffq-banqi/game');
    expect(web?.mountPostgame).toBeTypeOf('function');
    const server = registeredVariantTenants().find((tenant) => tenant.gameSpecId === 'ffq-banqi');
    expect(server).toMatchObject({
      roomIdPrefix: 'ffq_',
      watch: { channelId: 'ffq-banqi', family: 'xiangqi' },
      export: { gameRouteBase: '/ffq-banqi/game', finishedGame: expect.any(Function) },
      card: null,
    });
    expect(server?.admitsConnection).toBeTypeOf('function');
    expect(server?.reviewRouteBase).toBe('/ffq-banqi/game');
  });

  it('offers a rated live lobby (2026-12-12) and follows admission in hidden and launched states', () => {
    const spec = maybeGameSpecForId(FFQ_BANQI_SPEC_ID)!;
    const original = spec.publicSurface;
    const web = webVariantTenants().find((tenant) => tenant.gameSpecId === FFQ_BANQI_SPEC_ID)!;
    const server = registeredVariantTenants().find(
      (tenant) => tenant.gameSpecId === FFQ_BANQI_SPEC_ID,
    )!;
    try {
      for (const surface of ['hidden', 'casual'] as const) {
        spec.publicSurface = surface;
        for (const flag of ['false', 'true']) {
          vi.stubEnv('VITE_FFQ_BANQI_ENABLED', flag);
          vi.stubEnv('MISTBOARD_FFQ_BANQI_ENABLED', flag);
          expect(web.enabled()).toBe(flag === 'true');
          expect(web.landing?.capabilities.supportsRated).toBe(true);
          expect(server.lobby !== null).toBe(surface === 'casual' && flag === 'true');
          if (server.lobby) {
            expect(server.lobby.supportsRated).toBe(web.landing?.capabilities.supportsRated);
            expect(server.lobby.allowsTimeControl?.({ initialMs: 300000, incrementMs: 5000 })).toBe(
              true,
            );
            expect(
              server.lobby.allowsTimeControl?.({ daysPerMove: 3, initialMs: 0, incrementMs: 0 }),
            ).toBe(false);
          }
          expect(web.landing?.modes?.includes('lobby')).toBe(surface === 'casual');
        }
      }
    } finally {
      spec.publicSurface = original;
      vi.unstubAllEnvs();
    }
  });

  it('serves only the owned game shell; HTTP authorization precedes shell dispatch', () => {
    expect(isClientRoute('/ffq-banqi/game/ffq_reserved')).toBe(true);
    expect(isClientRoute('/ffq-banqi/review/ffq_reserved')).toBe(false);
  });
});

describe('web tenant routes <-> server SPA fallback allowlist', () => {
  it('every tenant postgame route serves the SPA shell on direct hits', () => {
    for (const tenant of webVariantTenants()) {
      // Tenants without a postgame surface (dark-chess correspondence) review
      // finished games at the legacy /game/:id, asserted below.
      if (!tenant.gameRouteBase) continue;
      const url = `${tenant.gameRouteBase}/${tenant.roomIdPrefix}${SAMPLE_ROOM_SUFFIX}`;
      expect(
        isClientRoute(url),
        `${tenant.gameSpecId}: ${url} is missing from isClientRoute() (apps/server/src/server-policy.ts), so direct hits and refreshes 404 in production`,
      ).toBe(true);
    }
  });

  it('every tenant review route serves the SPA shell on direct hits', () => {
    for (const tenant of webVariantTenants()) {
      // Tenants without their own reviewRouteBase keep the legacy /game/:id
      // link that shared surfaces (game-meta) always produced.
      const base = tenant.reviewRouteBase ?? '/game';
      const url = `${base}/${tenant.roomIdPrefix}${SAMPLE_ROOM_SUFFIX}`;
      expect(
        isClientRoute(url),
        `${tenant.gameSpecId}: review link ${url} is missing from isClientRoute() (apps/server/src/server-policy.ts)`,
      ).toBe(true);
    }
  });

  it('every tenant postgame and review route is cross-origin isolated', () => {
    // Postgame review mounts the in-browser engine, which needs
    // SharedArrayBuffer and so COOP/COEP; isReviewShellRoute is the server's
    // hand-kept list of documents that get them. The dev server isolates every
    // page, so a route missing here only breaks in prod, where Chrome readers
    // are told the engine cannot run (the broadcast pages, f16f9e2d).
    const missing: string[] = [];
    for (const tenant of webVariantTenants()) {
      const bases = new Set([tenant.gameRouteBase, tenant.reviewRouteBase ?? '/game']);
      for (const base of bases) {
        if (!base) continue;
        const url = `${base}/${tenant.roomIdPrefix}${SAMPLE_ROOM_SUFFIX}`;
        if (!isReviewShellRoute(url)) missing.push(`${tenant.gameSpecId}: ${url}`);
      }
    }
    expect(
      missing,
      `not cross-origin isolated, so the review engine is dead in prod Chrome: add a pattern for these to isReviewShellRoute() in apps/server/src/server-policy.ts\n${missing.join('\n')}`,
    ).toEqual([]);
  });
});

describe('web tenant registry <-> server tenant registry parity', () => {
  const webTenants = webVariantTenants();
  const serverTenants = registeredVariantTenants();

  it('web and server registries cover the same game spec ids', () => {
    // Chess itself is deliberately in NEITHER registry (a registry miss IS the
    // chess fallback; see the header comments of both registry files), and the
    // dark-chess correspondence tenant (dchx_) is registered on BOTH sides.
    // Hidden playtests still register both dispatchers; their missing public
    // capabilities and routes are asserted above.
    const webSpecs = new Set<string>(webTenants.map((tenant) => tenant.gameSpecId));
    const serverSpecs = new Set(serverTenants.map((registration) => registration.gameSpecId));
    const missingOnServer = [...webSpecs].filter((id) => !serverSpecs.has(id)).sort();
    const missingOnWeb = [...serverSpecs].filter((id) => !webSpecs.has(id)).sort();
    expect(
      { missingOnServer, missingOnWeb },
      `tenant registries drifted: [${missingOnServer.join(', ')}] need a side-effect import in apps/server/src/variant-tenant/register-tenants.ts; [${missingOnWeb.join(', ')}] need a WEB_VARIANT_TENANTS entry in apps/web/src/variant-tenant/registry.ts`,
    ).toEqual({ missingOnServer: [], missingOnWeb: [] });
  });

  it('web and server tenants agree on roomIdPrefix per spec', () => {
    for (const tenant of webTenants) {
      const serverPrefixes = serverTenants
        .filter((registration) => registration.gameSpecId === tenant.gameSpecId)
        .map((registration) => registration.roomIdPrefix);
      expect(
        serverPrefixes,
        `${tenant.gameSpecId}: web roomIdPrefix '${tenant.roomIdPrefix}' has no matching server registration prefix`,
      ).toContain(tenant.roomIdPrefix);
    }
  });

  it('web rated capability matches the server lobby for every variant', () => {
    // The client decides whether to OFFER a rated seek and the server lobby
    // decides whether one is honoured. Fortress Xiangqi was rated on the server
    // and casual on the web, so nobody could reach its pool; the reverse gives a
    // Rated toggle whose every seek the lobby refuses (501).
    // Fanfanqi's server lobby exists only while its flag is on; read it there.
    vi.stubEnv('MISTBOARD_FFQ_BANQI_ENABLED', 'true');
    try {
      for (const tenant of webTenants) {
        if (!tenant.landing) continue;
        const serverRated = serverTenants
          .filter((registration) => registration.gameSpecId === tenant.gameSpecId)
          .some((registration) => registration.lobby?.supportsRated === true);
        expect(
          tenant.landing.capabilities.supportsRated,
          `${tenant.gameSpecId}: web supportsRated disagrees with the server lobby.supportsRated`,
        ).toBe(serverRated);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('xiangqi picker engine options mirror the server engine catalog', () => {
    // The web engineOptions list is a hand-maintained mirror of the server's
    // XIANGQI_PICKER_ENGINES (apps/server/src/xiangqi-engine-catalog.ts): the
    // ids ride the create payload straight into the server's engine-id gate, so
    // drift means a picker entry that cannot seat an engine. The picker orders
    // strongest-first; the server table orders weakest-first.
    const tenant = webTenants.find((candidate) => candidate.gameSpecId === 'xiangqi');
    expect(tenant?.landing?.engineOptions, 'xiangqi tenant must expose engineOptions').toBeTruthy();
    const options = tenant?.landing?.engineOptions ?? [];
    expect(options.map((option) => ({ id: option.id, name: option.name }))).toEqual(
      [...XIANGQI_PICKER_ENGINES].reverse().map((tier) => ({ id: tier.id, name: tier.name })),
    );
    // The picker's newcomer default is the homepage first-game rung
    // (landing-bot-policy), not the server's fallback for a create request that
    // omits the engine (XIANGQI_DEFAULT_ENGINE_ID, the middle rung). Both must
    // be seats the server can fill.
    expect(tenant?.landing?.defaultEngineId).toBe('fairy-stockfish-xiangqi-level-2');
    const serverIds = XIANGQI_PUBLIC_ENGINES.map((tier) => tier.id);
    expect(serverIds).toContain(tenant?.landing?.defaultEngineId);
    expect(serverIds).toContain(XIANGQI_DEFAULT_ENGINE_ID);
  });

  it('jieqi picker engine options mirror the server ladder', () => {
    // Hand mirror of JIEQI_PLAYABLE_ENGINES (apps/server/src/jieqi-engine.ts),
    // strongest first, each under its tier name. Drift means a picker entry that cannot seat an engine.
    const tenant = webTenants.find((candidate) => candidate.gameSpecId === 'jieqi');
    expect(tenant?.landing?.engineOptions, 'jieqi tenant must expose engineOptions').toBeTruthy();
    const options = tenant?.landing?.engineOptions ?? [];
    const serverLadder = [...JIEQI_PLAYABLE_ENGINES].reverse().map((tier) => ({
      id: tier.id,
      name: tier.name,
    }));
    const pick = (list: readonly { id: string; name: string }[]) =>
      list.map((option) => ({ id: option.id, name: option.name }));
    // This build has VITE_JQE_ENABLED unset: the picker is the ladder without jqe,
    // exactly as before jqe existed, and AB-JChess still tops it.
    expect(pick(options)).toEqual(serverLadder.filter((tier) => tier.id !== JIEQI_JQE_ENGINE_ID));
    expect(options[0]?.id).toBe('ab-jchess-jieqi');
    // With the flag on, jqe sits one rung under AB-JChess and the rest is unchanged.
    expect(pick(jieqiEngineOptions(true))).toEqual(serverLadder);
    expect(jieqiEngineOptions(true)[0]?.id).toBe('ab-jchess-jieqi');
    expect(jieqiEngineOptions(true)[1]).toMatchObject({ id: JIEQI_JQE_ENGINE_ID, name: 'jqe' });
    expect(pick(jieqiEngineOptions(false))).toEqual(pick(options));
    expect(tenant?.landing?.defaultEngineId).toBe('pikafish-jieqi-level-2');
  });

  it('jungle picker engine options mirror the server seats', () => {
    // Hand mirror of JUNGLE_PLAYABLE_ENGINE_IDS (apps/server/src/server-jungle-engine.ts),
    // strongest first: KataGo, then Misty, each under the name its seat shows.
    // Drift means a picker entry the create route refuses.
    const tenant = webTenants.find((candidate) => candidate.gameSpecId === 'jungle');
    const options = tenant?.landing?.engineOptions ?? [];
    expect(options.map((option) => ({ id: option.id, name: option.name }))).toEqual(
      JUNGLE_PLAYABLE_ENGINE_IDS.map((id) => ({ id, name: jungleEngineDisplayName(id) })),
    );
    expect(tenant?.landing?.defaultEngineId).toBe('misty-jungle-classical-level-4');
  });

  it('every server watch channel has a variant marker', () => {
    // The server derives a watch channel from each tenant's `watch` block;
    // /watch and /games draw its marker from WATCH_CHANNEL_MINI_IDS. /games once
    // kept its own copy of that map without duck-xiangqi, so every duck row would
    // have rendered an empty marker slot at launch (aa91538e). Enabled or not:
    // a channel is added before its flag turns on.
    const channelIds = [
      'dark-chess', // DARK_CHESS_CHANNEL, the one channel not derived from a tenant
      ...serverTenants.flatMap((registration) =>
        registration.watch ? [registration.watch.channelId] : [],
      ),
    ];
    expect(channelIds.length, 'expected the server watch channels').toBeGreaterThan(5);
    const missing = channelIds.filter((id) => !(id in WATCH_CHANNEL_MINI_IDS));
    expect(
      missing,
      missing
        .map(
          (id) =>
            `watch channel '${id}' has no marker: add '${id}' to WATCH_CHANNEL_MINI_IDS in apps/web/src/watch-channel-markers.ts`,
        )
        .join('\n'),
    ).toEqual([]);
  });

  it('every server watch channel has a web replay adapter', () => {
    // A channel the server lists but the web cannot mount falls through to the
    // chess replay path, which 404s on the tenant's room ids and shows "Replay
    // feed unavailable". Fanfanqi launched that way on 2026-11-15.
    const missing = serverTenants
      .filter((registration) => registration.watch)
      .filter(
        (registration) =>
          !webVariantTenants().find((tenant) => tenant.gameSpecId === registration.gameSpecId)
            ?.watch,
      )
      .map((registration) => registration.gameSpecId);
    expect(missing).toEqual([]);
  });

  it('every searchable variant links its games where the web mounts them', () => {
    // /games/search rows carry a server-built reviewUrl (crosstableReviewUrl,
    // from the server registry's export.gameRouteBase). The web decides where a
    // game actually mounts (reviewUrlForGame, from its own registry). The search
    // offers exactly the watch-channel variants, so each one's two answers must
    // agree, or a row links to a page that cannot replay it.
    const searchable = [
      { gameSpecId: 'dark-chess', roomIdPrefix: '' },
      ...serverTenants.filter((registration) => registration.watch),
    ];
    expect(searchable.length).toBeGreaterThan(5);
    const drift: string[] = [];
    for (const { gameSpecId, roomIdPrefix } of searchable) {
      const roomId = `${roomIdPrefix}${SAMPLE_ROOM_SUFFIX}`;
      const server = crosstableReviewUrl(roomId, gameSpecId);
      const web = reviewUrlForGame({ roomId, variant: gameSpecId } as FeaturedGame);
      if (server !== web) drift.push(`${gameSpecId}: server ${server} != web ${web}`);
    }
    expect(drift, drift.join('\n')).toEqual([]);
  });

  it('the server marks a game unsupported exactly when the web has no page for it', () => {
    // Profile rows for a variant with no game page are drawn without a link
    // (server replayable-games.ts markUnavailableGames, which asks
    // crosstableReviewUrl). The web is where a page actually mounts: its own
    // postgame (gameRouteBase + mountPostgame), or the chess stack's /game/:id
    // for a spec with a legacy live room. The two must agree for every
    // registered tenant, or a playable game is greyed out or a dead link ships.
    const drift: string[] = [];
    for (const registration of serverTenants) {
      const roomId = `${registration.roomIdPrefix}${SAMPLE_ROOM_SUFFIX}`;
      const serverHasPage = crosstableReviewUrl(roomId, registration.gameSpecId) !== null;
      const web = webTenants.find((tenant) => roomId.startsWith(tenant.roomIdPrefix));
      const webHasPage =
        Boolean(web?.gameRouteBase && web.mountPostgame) ||
        Boolean(web?.finishedGameOpensRoom) ||
        Boolean(maybeGameSpecForId(registration.gameSpecId)?.legacyLiveRoom);
      if (serverHasPage && web?.finishedGameOpensRoom) {
        const server = crosstableReviewUrl(roomId, registration.gameSpecId);
        const href = reviewUrlForGame({ roomId, variant: registration.gameSpecId } as FeaturedGame);
        if (server !== href)
          drift.push(`${registration.gameSpecId}: server ${server} != web ${href}`);
      }
      if (serverHasPage !== webHasPage)
        drift.push(`${registration.gameSpecId}: server ${serverHasPage} != web ${webHasPage}`);
    }
    expect(drift, drift.join('\n')).toEqual([]);
    // Mahjong never had a page for a finished table.
    expect(crosstableReviewUrl(`mj_${SAMPLE_ROOM_SUFFIX}`, 'mahjong')).toBeNull();
    // Xiangqi Mahjong's finished room is its page.
    expect(crosstableReviewUrl(`xmj_${SAMPLE_ROOM_SUFFIX}`, 'xiangqi-mahjong')).toBe(
      `/room/xmj_${SAMPLE_ROOM_SUFFIX}`,
    );
  });

  it('web tenant roomIdPrefixes are unique', () => {
    // Server-side uniqueness is enforced at registration time
    // (registerVariantTenant throws on a cross-kind prefix collision; covered
    // by apps/server/src/variant-tenant/registry.test.ts). WEB_VARIANT_TENANTS
    // is a plain array with no such guard, so assert it here.
    const claimedBy = new Map<string, string>();
    for (const tenant of webTenants) {
      const existing = claimedBy.get(tenant.roomIdPrefix);
      expect(
        existing,
        `roomIdPrefix '${tenant.roomIdPrefix}' claimed by both '${existing}' and '${tenant.gameSpecId}'`,
      ).toBeUndefined();
      claimedBy.set(tenant.roomIdPrefix, tenant.gameSpecId);
    }
  });

  it('every engine-floored variant offers a pace its bot can play', () => {
    // An increment floor narrows the PvE picker and the create route (#283). If
    // none of the variant's own presets clears it, the picker narrows to
    // nothing while the route rejects everything, which strands bot play on
    // that variant entirely.
    for (const gameSpecId of ENGINE_FLOORED_GAME_SPEC_IDS) {
      const tenantLanding = webVariantTenants().find(
        (tenant) => tenant.gameSpecId === gameSpecId,
      )?.landing;
      // Variants with no tenant landing config (fog chess) fall back to every
      // official pace in the picker, 10+5 among them.
      if (!tenantLanding) continue;
      const playable = tenantLanding.timePresetIds.filter((id) => {
        const tc = TIME_CONTROLS.find((candidate) => candidate.id === id);
        return tc !== undefined && isAllowedEngineTimeControl(gameSpecId, tc);
      });
      expect(playable, `${gameSpecId} offers no pace its bot can play`).not.toEqual([]);
    }
  });

  it('every variant offers the bot default pace', () => {
    // Bot games preselect BOT_DEFAULT_TIME_CONTROL_ID in every variant and the
    // server starts an omitted bot pace there, so a variant that does not render
    // it would preselect an invisible control.
    for (const tenant of webVariantTenants()) {
      if (!tenant.landing) continue;
      expect(
        tenant.landing.timePresetIds,
        `${tenant.gameSpecId} does not offer the bot default ${BOT_DEFAULT_TIME_CONTROL_ID}`,
      ).toContain(BOT_DEFAULT_TIME_CONTROL_ID);
    }
  });

  it('every variant default pace is one that variant actually offers', () => {
    // A default only preselects a chip; it does not widen timePresetIds. Naming
    // a pace the picker does not render would preselect an invisible control,
    // and the player would have no way to see or change the pace their game is
    // about to start at. The table now lives in @mistboard/game (the server
    // reads it too), so this is the check that it still agrees with the web
    // tenants' own offers.
    for (const gameSpecId of VARIANT_DEFAULT_GAME_SPEC_IDS) {
      const landing = webVariantTenants().find(
        (tenant) => tenant.gameSpecId === gameSpecId,
      )?.landing;
      // Specs with no tenant landing config fall back to the picker's own set,
      // which holds every official pace, so any default is offered.
      if (!landing) continue;
      expect(
        landing.timePresetIds,
        `${gameSpecId} defaults to ${variantDefaultTimeControl(gameSpecId).id} but does not offer it`,
      ).toContain(variantDefaultTimeControl(gameSpecId).id);
    }
  });

  it('a bot offer advertises the pace its own picker will preselect', () => {
    // The Lobby row and Quick Pairing chip print a clock beside the bot's name;
    // landing-play then opens the setup dialog on the bot default, and the
    // server starts an omitted bot pace at defaultEngineTimeControl. Nothing but
    // this test stops them drifting into advertising one pace and starting
    // another.
    for (const tenant of webVariantTenants()) {
      const offer = landingBotOffer(tenant.gameSpecId);
      if (!offer) continue;
      expect(
        offer.timeControlId,
        `${tenant.gameSpecId} advertises ${offer.timeControlId} for ${offer.botName}`,
      ).toBe(defaultEngineTimeControl(tenant.gameSpecId).id);
    }
  });
});

describe('Gomoku hidden registration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reserves an explicit square for the 15 by 15 watch board', () => {
    expect(hasBoardAspect(GOMOKU_SPEC_ID)).toBe(true);
    expect(boardAspectForSpec(GOMOKU_SPEC_ID)).toBe(1);
  });

  it.each(['false', 'true'])(
    'registers matching casual tenants, only eight offered levels, historical Rapfi and a gated review with flag %s',
    (value) => {
      vi.stubEnv('VITE_GOMOKU_ENABLED', value);
      vi.stubEnv('MISTBOARD_GOMOKU_ENABLED', value);
      expect(maybeGameSpecForId(GOMOKU_SPEC_ID)?.publicSurface).toBe('casual');
      expect(VARIANTS.find((variant) => variant.gameSpecId === GOMOKU_SPEC_ID)).toMatchObject({
        onLeaderboard: true,
        onProfile: true,
      });
      const web = webVariantTenants().find((tenant) => tenant.gameSpecId === GOMOKU_SPEC_ID);
      const server = registeredVariantTenants().find(
        (tenant) => tenant.gameSpecId === GOMOKU_SPEC_ID,
      );
      expect(web?.roomIdPrefix).toBe('gmk_');
      expect(server?.roomIdPrefix).toBe(web?.roomIdPrefix);
      expect(web?.enabled()).toBe(value === 'true');
      expect(server?.enabled()).toBe(value === 'true');
      expect(web?.landing?.offerInMenu()).toBe(value === 'true');
      expect(web?.landing?.acceptsDeepLink()).toBe(value === 'true');
      expect(web?.landing?.capabilities).toMatchObject({
        firstColor: 'black',
        secondColor: 'white',
        supportsRated: true,
      });
      expect(web?.landing?.engineOptions?.map((engine) => engine.id)).toEqual([
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((level) => `rapfi-level-${level}`),
      ]);
      for (const option of web?.landing?.engineOptions ?? []) {
        expect(option.kind).toBe('browser');
        expect(server?.isEngineClientId?.(option.id)).toBe(true);
      }
      expect(web?.landing?.engineOptions?.at(-1)).toMatchObject({
        id: 'rapfi-level-8',
        name: 'Rapfi Level 8',
      });
      // Historical games still recognize the retired engine and its name.
      expect(server?.isEngineClientId?.('rapfi-strongest')).toBe(true);
      expect(server?.engineDisplayName?.('rapfi-strongest')).toBe('Rapfi');
      // Browser choices and server recognition agree on all eight stable ids.
      for (const level of [1, 2, 3, 4, 5, 6, 7, 8]) {
        expect(server?.isEngineClientId?.(`rapfi-level-${level}`)).toBe(true);
        expect(server?.engineDisplayName?.(`rapfi-level-${level}`)).toBe('Rapfi');
      }
      for (const id of ['rapfi-level-0', 'rapfi-level-9', 'rapfi-level-1\n', 'engine:black'])
        expect(server?.isEngineClientId?.(id)).toBe(false);
      expect(web?.landing?.defaultEngineId).toBe('rapfi-level-1');
      expect(server?.lobby?.supportsRated).toBe(true);
      expect(web?.watch?.family).toBe('gomoku');
      expect(server?.watch).toEqual({
        channelId: 'gomoku',
        family: 'gomoku',
        label: 'Gomoku',
        legacyVariants: ['gomoku'],
      });
      for (const option of web?.landing?.engineOptions ?? [])
        expect(server?.engineDisplayName?.(option.id)).toBe('Rapfi');
      expect(server?.engineDisplayName?.('human')).toBeNull();
      expect(landingBotOffer(GOMOKU_SPEC_ID)).toMatchObject({
        botId: 'rapfi-level-1',
        gameSpecId: GOMOKU_SPEC_ID,
        timeControlId: '10m5',
      });
      for (const path of ['/gomoku', '/gomoku/review/test']) {
        expect(isClientRoute(path), path).toBe(false);
      }
      expect(web?.gameRouteBase).toBe('/gomoku/game');
      expect(web?.reviewRouteBase).toBe('/gomoku/game');
      expect(web?.mountPostgame).toBeTypeOf('function');
      expect(server?.reviewRouteBase).toBe('/gomoku/game');
      expect(web?.finishedGameOpensRoom).toBeUndefined();
      expect(server?.finishedGameOpensRoom).toBeUndefined();
      expect(isClientRoute('/gomoku/game/gmk_test')).toBe(true);
      expect(isReviewShellRoute('/gomoku/game/gmk_test')).toBe(true);
      expect(
        reviewUrlForGame({ roomId: 'gmk_test', variant: GOMOKU_SPEC_ID } as FeaturedGame),
      ).toBe('/gomoku/game/gmk_test');
    },
  );
});

// Chinese checkers (#1232): the finished game's review page is a client route
// on both sides of the wire, and every finished-game link points at it.
describe('Chinese checkers finished-game route', () => {
  it('serves /chinese-checkers/game/:id from the review shell on both sides', () => {
    const web = webVariantTenants().find((tenant) => tenant.gameSpecId === 'chinese-checkers');
    const server = registeredVariantTenants().find(
      (tenant) => tenant.gameSpecId === 'chinese-checkers',
    );
    expect(web?.gameRouteBase).toBe('/chinese-checkers/game');
    expect(web?.reviewRouteBase).toBe('/chinese-checkers/game');
    expect(server?.reviewRouteBase).toBe('/chinese-checkers/game');
    expect(server?.export?.gameRouteBase).toBe('/chinese-checkers/game');
    expect(web?.finishedGameOpensRoom).toBeUndefined();
    expect(server?.finishedGameOpensRoom).toBeUndefined();
    expect(isClientRoute('/chinese-checkers/game/ccp_test')).toBe(true);
    expect(isReviewShellRoute('/chinese-checkers/game/ccp_test')).toBe(true);
    expect(crosstableReviewUrl('ccp_test', 'chinese-checkers')).toBe(
      '/chinese-checkers/game/ccp_test',
    );
    expect(
      reviewUrlForGame({ roomId: 'ccp_test', variant: 'chinese-checkers' } as FeaturedGame),
    ).toBe('/chinese-checkers/game/ccp_test');
  });
});

// A variant's play deep link must be gated on its OWN feature flag. Two were
// not: fog xiangqi's `acceptsDeepLink` pointed at darkMiniXiangqiEnabled and
// jieqi's at the drop-mini flag, both flags for unrelated (since deleted)
// variants that were off in production. Neither variant's own flag was even
// imported here, so the entries fell back to whatever was already in scope and
// typechecked cleanly. The effect was invisible: /?play=computer&gameSpecId=…
// silently dropped the visitor on the homepage, so every shared play link for
// two live variants went nowhere and nothing failed.
describe('play deep links are gated on their own variant', () => {
  it('enables a deep link exactly when the variant itself is enabled', () => {
    const mismatched: string[] = [];
    for (const tenant of webVariantTenants()) {
      const landing = tenant.landing;
      if (!landing) continue;
      const deepLink = landing.acceptsDeepLink();
      const offered = landing.offerInMenu();
      // A variant offered in the play menu must also accept its deep link:
      // the menu and the link are the same affordance reached two ways.
      if (offered && !deepLink) {
        mismatched.push(`${tenant.gameSpecId}: offered in menu but refuses deep links`);
      }
    }
    expect(mismatched, mismatched.join('\n')).toEqual([]);
  });
});

// A retired variant (Fortress and Atomic Xiangqi 2026-10-11, Mahjong 2026-11-06) keeps its tenant
// on BOTH sides, so its finished games still have a review page and a server
// that hydrates them, while no web surface offers it and no deep link starts
// one. Dropping it from either registry would 404 every game ever played.
describe('retired variants: replay kept on both sides, play offered on neither', () => {
  it('every retired spec keeps a web and a server tenant', () => {
    expect(RETIRED_GAME_SPEC_IDS.length).toBeGreaterThan(0);
    const webSpecs = new Set<string>(webVariantTenants().map((tenant) => tenant.gameSpecId));
    const serverSpecs = new Set<string>(
      registeredVariantTenants().map((registration) => registration.gameSpecId),
    );
    for (const id of RETIRED_GAME_SPEC_IDS) {
      expect(webSpecs.has(id), `${id}: web tenant`).toBe(true);
      expect(serverSpecs.has(id), `${id}: server tenant`).toBe(true);
      // Mahjong never had a page for a finished table, so it has none to keep.
      if (id === 'mahjong') continue;
      const tenant = webVariantTenants().find((candidate) => candidate.gameSpecId === id);
      expect(tenant?.gameRouteBase, `${id}: postgame route`).toBeTruthy();
      expect(
        isClientRoute(`${tenant?.gameRouteBase}/${tenant?.roomIdPrefix}${SAMPLE_ROOM_SUFFIX}`),
        `${id}: a finished game's page must still serve`,
      ).toBe(true);
    }
  });

  it('no retired spec is offered in the menu or accepts a play deep link', () => {
    for (const tenant of webVariantTenants()) {
      if (!isRetiredGameSpec(tenant.gameSpecId)) continue;
      expect(tenant.landing?.offerInMenu() ?? false, tenant.gameSpecId).toBe(false);
      expect(tenant.landing?.acceptsDeepLink() ?? false, tenant.gameSpecId).toBe(false);
      expect(landingBotOffer(tenant.gameSpecId), tenant.gameSpecId).toBeNull();
    }
  });
});

describe('launched Three Kingdoms Banqi registry parity', () => {
  it('registers its own review and TV board, with a rated lobby', () => {
    const server = registeredVariantTenants().find(
      (tenant) => tenant.gameSpecId === 'three-kingdoms-banqi',
    )!;
    const web = webVariantTenants().find((tenant) => tenant.gameSpecId === 'three-kingdoms-banqi')!;
    expect(maybeGameSpecForId(server.gameSpecId)?.publicSurface).toBe('casual');
    expect(server.lobby?.supportsRated).toBe(true);
    expect(web.landing?.capabilities.supportsRated).toBe(true);
    expect(server.watch?.channelId).toBe('three-kingdoms-banqi');
    expect(web.watch?.family).toBe(server.watch?.family);
    // The export is the masked public record (#1002): flips named, no deal.
    expect(server.export?.gameRouteBase).toBe('/three-kingdoms-banqi/game');
    expect(server.card?.variant).toBe('three-kingdoms-banqi');
    expect(isClientRoute('/three-kingdoms-banqi/game/tkb_launched')).toBe(true);
  });
});
