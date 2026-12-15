/**
 * Web-side VariantTenant registry — the routing/config mirror of
 * apps/server/src/variant-tenant/registry.ts. Each tenant registers its page
 * routing (postgame route, optional self-contained live client), review-URL
 * base, watch-replay mount, and landing configuration, so main.ts /
 * live-room-bootstrap / landing / game-meta / watch-route dispatch without
 * per-variant branches. Chess is deliberately NOT registered: a registry miss
 * is the chess fallback until the P2 chess migration.
 *
 * Bundle discipline: this module is imported by the entry chunk, so it may
 * hold only config and dynamic-import closures. Static hooks for tenants that
 * ride the chess live shell live in ./live-shell.ts (imported only by the
 * live-room chunk).
 */

import type { GameSpecId, TimeControlId } from '@mistboard/game';
import { CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS } from '@mistboard/game/chinese-checkers-levels';
import { FFQ_BANQI_DEFAULT_ENGINE_ID } from '@mistboard/game/ffq-banqi-levels';
import {
  ATOMIC_XIANGQI_SPEC_ID,
  BANQI_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  FORTRESS_XIANGQI_SPEC_ID,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  isPublicGameSpec,
  isRetiredGameSpec,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  legacyLiveRoomForGameSpec,
  MAHJONG_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from '@mistboard/game/game-specs';
import {
  GO_BOT_FAMILY_NAME,
  GO_BOT_LEVELS,
  goBotDisplayName,
  goBotEngineId,
} from '@mistboard/game/go-bot-levels';
import { JUNGLE_CLASSICAL_POLICIES } from '@mistboard/game/jungle-classical-levels';
import { variantDefaultTimeControl } from '@mistboard/game/time-controls';
import {
  atomicXiangqiEnabled,
  chineseCheckersEnabled,
  correspondenceEnabled,
  crazyhouseXiangqiEnabled,
  darkXiangqiEnabled,
  duckXiangqiEnabled,
  ffqBanqiEnabled,
  fortressXiangqiEnabled,
  goEnabled,
  gomokuEnabled,
  jieqiEnabled,
  jqeEnabled,
  jungleEnabled,
  jungleFlipEnabled,
  mahjongEnabled,
  xiangqiEnabled,
  xiangqiMahjongEnabled,
} from '../feature-flags.js';
import { ffqBanqiEngineOptions, ffqBanqiOffered } from '../ffq-banqi-access.js';
import { goOffered } from '../go-access.js';
import { gomokuOffered } from '../gomoku-access.js';
import type { I18nKey } from '../i18n/catalog.js';
import { JIEQI_FIRST_GAME_ENGINE_ID, XIANGQI_FIRST_GAME_ENGINE_ID } from '../landing-bot-policy.js';
import type { GameMeta, ReplayHandle } from '../replay.js';
import { notifyRuntimeEngineRostersChanged } from '../runtime-engine-rosters.js';
import { hasLikelyVariantGrant } from '../signed-in-state.js';
import {
  threeKingdomsBanqiEngineOptions,
  threeKingdomsBanqiOffered,
} from '../three-kingdoms-banqi-access.js';

export type WebTenantEngineOption = {
  id: string;
  name: string;
  familyName: string;
  /** A named strength above the numbered levels, localized in setup. */
  levelLabelKey?: I18nKey;
  kind: string;
};

// Landing play-menu configuration. Mirrors the per-variant rows of the old
// LANDING_GAME_SPEC_CAPABILITIES table plus the picker/menu gates around it.
export type WebTenantLandingConfig = {
  capabilities: {
    firstColor: 'white' | 'red' | 'black';
    firstGlyph: string;
    firstLabel: string;
    glyphClass?: string;
    neutralGlyphColor?: boolean;
    pickerLabel?: string;
    secondColor: 'white' | 'red' | 'black';
    secondGlyph: string;
    secondLabel: string;
    supportsRated: boolean;
    supportsTimeControl: boolean;
  };
  // Casual time-control presets the picker offers (rated is globally 3+2).
  //
  // OFFERING a pace is not DEFAULTING to it. Every variant offers 10+5 so a
  // player who wants a long game can ask for one; which pace is preselected is
  // VARIANT_DEFAULT_TIME_CONTROLS in @mistboard/game, and only the two variants
  // with measured evidence (xiangqi, jieqi) opt out of the house 3+2 there.
  // Widening this list costs a chip of UI and removes nothing; the usual
  // objection, matchmaking-pool fragmentation, does not apply at this repo's
  // PvP volume (9 human-vs-human games in the 2.5 months to 2026-09-01).
  timePresetIds: readonly TimeControlId[];
  // Whether the variant appears in normal play-menu entry points.
  offerInMenu(): boolean;
  // Restricted playtests can offer only supported entry modes. Omitted keeps
  // the usual picker behavior (including disabled cards for missing bots).
  modes?: readonly ('pvp' | 'pve' | 'lobby')[];
  // Whether a ?play deep link may select the variant (soft-launch links can be
  // live while the menu entry is still hidden).
  acceptsDeepLink(): boolean;
  // PvE engine picker entries; omit when the variant has no PvE surface wired
  // into the landing engine section.
  engineOptions?: readonly WebTenantEngineOption[];
  defaultEngineId?: string;
  // Suppress the create-game color/side picker for variants where the server
  // should always assign a side.
  hideColorPicker?: boolean;
};

export type WebVariantTenant = {
  gameSpecId: GameSpecId;
  // Pre-rename aliases still seen in persisted game records and deep links.
  legacyGameSpecIds?: readonly string[];
  roomIdPrefix: string;
  enabled(): boolean;
  // Tab title: the variant's catalog name, so a zh visitor's tab reads 象棋.
  pageTitleKey: I18nKey;
  // Post-game review route base ('/dark-xiangqi/game'); also the route main.ts
  // matches for the postgame mount. Tenants without their own postgame surface
  // (dark-chess correspondence reviews at the legacy /game/:id) omit both.
  gameRouteBase?: string;
  mountPostgame?(root: HTMLElement, roomId: string): Promise<unknown>;
  // Review-link base for finished-game cards (game-meta). Only tenants whose
  // games are linked from shared surfaces set it; others keep the legacy
  // /game/:id link those surfaces always produced.
  reviewRouteBase?: string;
  // A finished game opens at its own room (/room/:id), which hydrates the
  // finished match: for a table whose room client draws the final position for
  // a visitor. It outranks gameRouteBase as the finished game's link; a review
  // page, when the tenant has one, is reached from the room. The server
  // registration carries the same flag (crosstableReviewUrl);
  // variant-registry-sync.test.ts holds the two.
  finishedGameOpensRoom?: true;
  // The live room is gated by the server alone: /room/<prefix>* routes to
  // loadLiveRoomClient even while enabled() is false, because enabled() reads a
  // client hint (the admin flag from /api/auth/me) that a fresh page load does
  // not have yet. The room's WebSocket refuses whoever the server would not
  // seat (close 1008), and the room client shows that refusal.
  liveRoomServerGated?: true;
  // Self-contained live-room client. Resolves to the bootstrap
  // function so callers can preload the chunk before swapping the URL/DOM.
  // Tenants without one ride the chess live shell (live.ts) and register
  // hooks in ./live-shell.ts instead.
  loadLiveRoomClient?(): Promise<() => unknown>;
  watch?: {
    family: string;
    mountReplay(
      root: HTMLElement,
      roomId: string,
      options: {
        autoplay: boolean;
        metadataByRoomId: Record<string, GameMeta>;
        // Homepage showcase mode: a single compact board that hands off at
        // game-end so the outer cycler can advance to the next pooled game.
        // Watch omits both (full TV chrome, loops the single game).
        compact?: boolean;
        // Compact only: the side to show the game from (the game embed's
        // ?pov=). Absent, the showcase picks a side itself.
        pov?: 'white' | 'truth' | 'black';
        // Compact only: turn the board over from the way `pov` orients it,
        // keeping the view `pov` chose (the embed card's flip).
        flipped?: boolean;
        onGameEnd?: () => void;
        // Player names for the compact seats (first = red/first-mover, second =
        // black), keyed by room id — the tenant postgames carry no names.
        namesByRoomId?: Record<string, { first: string; second: string }>;
        // Fires on every ply change (autoplay tick / manual jump / loop reset).
        // The /watch right rail uses it to sync its move list + scrubber.
        onPlyChange?: (ply: number, maxPly: number) => void;
        // LIVE-follow mode (homepage TV): suppress end-of-game marks at the
        // final known ply and keep the side to move active. Paired with
        // loadPostgameOverride, which serves the /api/watch/live payload in
        // place of the finished-game endpoint ({ ok: false } falls back to it).
        live?: boolean;
        loadPostgameOverride?: (
          roomId: string,
        ) => Promise<{ ok: true; postgame: unknown } | { ok: false }>;
        // Delayed air (homepage TV channel): wall ms the game's start went on
        // air; autoplay joins the broadcast at the ply it is on now.
        airStartMs?: number;
      },
    ): Promise<ReplayHandle>;
  };
  landing?: WebTenantLandingConfig;
};

const XIANGQI_CAPABILITIES_BASE = {
  firstColor: 'red',
  firstGlyph: '帥',
  firstLabel: 'Red',
  glyphClass: 'xiangqi',
  secondColor: 'black',
  secondGlyph: '將',
  secondLabel: 'Black',
} as const;

const alwaysEnabled = () => true;

// Offered only to an account the server would actually seat: the build flag
// plus, while the spec is a hidden playtest, a grant named on /api/auth/me
// (admins hold every one). Turning the flag on alone would put a door in every
// visitor's play menu that their account cannot open, and they would land as a
// spectator at an empty table with nothing explaining why. Once the spec's
// launch switch (publicSurface) is on, the server drops it from the allowlist
// and the flag alone decides.
const playtestOffered = (enabled: () => boolean, gameSpecId: GameSpecId) => (): boolean =>
  enabled() &&
  !isRetiredGameSpec(gameSpecId) &&
  (isPublicGameSpec(gameSpecId) || hasLikelyVariantGrant(gameSpecId));
const mahjongOffered = playtestOffered(mahjongEnabled, MAHJONG_SPEC_ID);
// Xiangqi mahjong is gated the same way, on its own flag and its own grant.
const xiangqiMahjongOffered = playtestOffered(xiangqiMahjongEnabled, XIANGQI_MAHJONG_SPEC_ID);

// Retired/hidden from the play-menu picker (2026-07-03 xiangqi pivot,
// project_xiangqi_pivot_track). Discoverability only: acceptsDeepLink stays live
// so existing games + physical/kids deep links keep working, and the live client
// + postgame gates (their own feature-flag helpers) are untouched.
const hiddenFromMenu = () => false;
// A variant that is no longer reachable from anywhere in the UI: not in the
// picker, and no longer nameable in a play deep link. Distinct from
// hiddenFromMenu (still linkable) and from a flag (still reachable in the lab).
const retiredDeepLink = () => false;

// The jqe slot (2026-10-16), one rung under AB-JChess since AB-JChess-20261031
// took the top back, offered only in a VITE_JQE_ENABLED
// build. The server holds the engine behind MISTBOARD_JQE_ENABLED until its author's
// OK, so both flags turn on together.
const JIEQI_JQE_ENGINE_OPTION: WebTenantEngineOption = {
  id: 'jqe-jieqi',
  name: 'jqe',
  familyName: 'jqe',
  kind: 'container',
};

// The jieqi ladder (2026-09-29), strongest first: the AB-JChess slot (2026-10), jqe
// when enabled, Pikafish (level 8, full strength), then Pikafish Level 7..1,
// Stockfish's Skill Level applied server-side (apps/server/src/jieqi-engine.ts).
// Hand mirror of JIEQI_PLAYABLE_ENGINES; parity is asserted by
// variant-registry-sync.test.ts. Level 4 is the default, as on the other rated ladders.
const JIEQI_LADDER_ENGINE_OPTIONS: readonly WebTenantEngineOption[] = [
  {
    id: 'ab-jchess-jieqi',
    name: 'AB-JChess',
    familyName: 'AB-JChess',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-strongest',
    // Numbered like the rungs below it: with AB-JChess above, a bare
    // "Pikafish" read as a different engine rather than Level 8.
    name: 'Pikafish Level 8',
    familyName: 'Pikafish',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-level-7',
    name: 'Pikafish Level 7',
    familyName: 'Pikafish',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-level-6',
    name: 'Pikafish Level 6',
    familyName: 'Pikafish',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-level-5',
    name: 'Pikafish Level 5',
    familyName: 'Pikafish',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-level-4',
    name: 'Pikafish Level 4',
    familyName: 'Pikafish',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-level-3',
    name: 'Pikafish Level 3',
    familyName: 'Pikafish',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-level-2',
    name: 'Pikafish Level 2',
    familyName: 'Pikafish',
    kind: 'container',
  },
  {
    id: 'pikafish-jieqi-level-1',
    name: 'Pikafish Level 1',
    familyName: 'Pikafish',
    kind: 'container',
  },
];

export function jieqiEngineOptions(withJqe = jqeEnabled()): readonly WebTenantEngineOption[] {
  if (!withJqe) return JIEQI_LADDER_ENGINE_OPTIONS;
  const [abJchess, ...below] = JIEQI_LADDER_ENGINE_OPTIONS;
  return [abJchess!, JIEQI_JQE_ENGINE_OPTION, ...below];
}

let jungleRuntimeEngineIds: ReadonlySet<string> | null = null;

export function setJungleEngineOptions(engines: readonly WebTenantEngineOption[]): void {
  const ids = new Set(engines.map((engine) => engine.id));
  if (
    jungleRuntimeEngineIds &&
    ids.size === jungleRuntimeEngineIds.size &&
    [...ids].every((id) => jungleRuntimeEngineIds!.has(id))
  )
    return;
  jungleRuntimeEngineIds = ids;
  notifyRuntimeEngineRostersChanged();
}

export function jungleEngineOptions(
  available: ReadonlySet<string> | null = jungleRuntimeEngineIds,
): readonly WebTenantEngineOption[] {
  const all: WebTenantEngineOption[] = [
    { id: 'katago-jungle', name: 'KataGo', familyName: 'KataGo', kind: 'container' },
    ...[...JUNGLE_CLASSICAL_POLICIES].reverse().map(
      (tier): WebTenantEngineOption => ({
        id: tier.id,
        name: `Misty Level ${tier.level}`,
        familyName: 'Misty',
        kind: 'container',
      }),
    ),
  ];
  return all.filter((engine) => available === null || available.has(engine.id));
}

let jungleFlipNeuralEngineAvailable = false;

/** Runtime confirmation only: a build flag cannot know whether the private net exists. */
export function setJungleFlipEngineOptions(engines: readonly WebTenantEngineOption[]): void {
  const withNet = engines.some((engine) => engine.id === 'misty-jungle-flip-level-8');
  if (withNet === jungleFlipNeuralEngineAvailable) return;
  jungleFlipNeuralEngineAvailable = withNet;
  notifyRuntimeEngineRostersChanged();
}

export function jungleFlipEngineOptions(
  withNet = jungleFlipNeuralEngineAvailable,
): readonly WebTenantEngineOption[] {
  return [8, 7, 6, 5, 4, 3, 2, 1]
    .filter((level) => level !== 8 || withNet)
    .map((level) => ({
      id: level === 7 ? 'misty-jungle-flip' : `misty-jungle-flip-level-${level}`,
      name: `Misty Level ${level}`,
      familyName: 'Misty',
      kind: 'container',
    }));
}

// Every tenant block, retired ones included (see WEB_VARIANT_TENANTS below).
// Deleting a retired variant's block is its own later commit
// (docs-private/variant-retirement-plan.md, #396).
const ALL_WEB_VARIANT_TENANTS: readonly WebVariantTenant[] = [
  {
    gameSpecId: FFQ_BANQI_SPEC_ID,
    roomIdPrefix: 'ffq_',
    // A cold authorized room load does not have its admin hint yet. The HTTP
    // shell and socket enforce the account check before any state is sent.
    enabled: ffqBanqiEnabled,
    pageTitleKey: 'variant.ffqBanqi.name',
    loadLiveRoomClient: () =>
      import('../live-ffq-banqi.js').then(
        ({ bootstrapFFQBanqiLiveRoom }) => bootstrapFFQBanqiLiveRoom,
      ),
    gameRouteBase: '/ffq-banqi/game',
    reviewRouteBase: '/ffq-banqi/game',
    mountPostgame: (root, roomId) =>
      import('../live-ffq-banqi-postgame.js').then(({ mountFFQBanqiPostgame }) =>
        mountFFQBanqiPostgame(root, roomId),
      ),
    // The finished-game replay /games cards and /watch draw: the server's masked
    // public postgame read, unflipped pieces face-down (watch-ffq-banqi-replay.ts).
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-ffq-banqi-replay.js').then(({ mountFFQBanqiWatchReplay }) =>
          mountFFQBanqiWatchReplay(root, roomId, options),
        ),
    },
    // Spectators use the room; the server enforces admission and masked views.
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated in its own pool since 2026-12-12: PvP between signed-in
        // accounts on the presets below; bot games stay casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      offerInMenu: ffqBanqiOffered,
      acceptsDeepLink: ffqBanqiOffered,
      get modes() {
        return isPublicGameSpec(FFQ_BANQI_SPEC_ID)
          ? (['pvp', 'pve', 'lobby'] as const)
          : (['pvp', 'pve'] as const);
      },
      get engineOptions() {
        return ffqBanqiEngineOptions();
      },
      get defaultEngineId() {
        const options = ffqBanqiEngineOptions();
        return (
          options?.find((engine) => engine.id === FFQ_BANQI_DEFAULT_ENGINE_ID)?.id ??
          options?.[0]?.id
        );
      },
    },
  },
  {
    gameSpecId: GOMOKU_SPEC_ID,
    roomIdPrefix: 'gmk_',
    enabled: gomokuOffered,
    liveRoomServerGated: true,
    pageTitleKey: 'variant.gomoku.name',
    gameRouteBase: '/gomoku/game',
    reviewRouteBase: '/gomoku/game',
    mountPostgame: (root, roomId) =>
      import('../gomoku-postgame.js').then(({ mountGomokuPostgame }) =>
        mountGomokuPostgame(root, roomId),
      ),
    loadLiveRoomClient: () =>
      import('../live-gomoku.js').then(({ bootstrapGomokuLiveRoom }) => bootstrapGomokuLiveRoom),
    watch: {
      family: 'gomoku',
      mountReplay: (root, roomId, options) =>
        import('../watch-gomoku-replay.js').then(({ mountGomokuWatchReplay }) =>
          mountGomokuWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        firstColor: 'black',
        firstGlyph: '●',
        firstLabel: 'Black',
        glyphClass: 'stone',
        secondColor: 'white',
        secondGlyph: '○',
        secondLabel: 'White',
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      engineOptions: [
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((level) => ({
          id: `rapfi-level-${level}`,
          name: `Rapfi Level ${level}`,
          familyName: 'Rapfi',
          kind: 'browser',
        })),
      ],
      defaultEngineId: 'rapfi-level-1',
      // The picker stays unlisted. Admins have the same ?play deep-link door
      // as Three Kingdoms banqi, for a friend room or the browser bot.
      offerInMenu: gomokuEnabled,
      acceptsDeepLink: gomokuOffered,
    },
  },
  {
    // Go 9x9 (#1231): against the bot, or between two people by
    // invite link, Find opponent (?play=lobby) or a named challenge, casual or
    // rated (two signed-in people at a rated pace; a bot game never rates). A
    // finished game reviews at /go/game/:id (go-postgame.ts). VITE_GO_ENABLED
    // is the kill switch: with it off only admins are offered Go (go-access.ts),
    // and the server makes the same call on the real account.
    gameSpecId: GO_SPEC_ID,
    roomIdPrefix: 'go_',
    enabled: goOffered,
    liveRoomServerGated: true,
    gameRouteBase: '/go/game',
    reviewRouteBase: '/go/game',
    mountPostgame: (root, roomId) =>
      import('../go-postgame.js').then(({ mountGoPostgame }) => mountGoPostgame(root, roomId)),
    watch: {
      family: 'go',
      mountReplay: (root, roomId, options) =>
        import('../watch-go-replay.js').then(({ mountGoWatchReplay }) =>
          mountGoWatchReplay(root, roomId, options),
        ),
    },
    pageTitleKey: 'variant.go.name',
    loadLiveRoomClient: () =>
      import('../live-go.js').then(({ bootstrapGoLiveRoom }) => bootstrapGoLiveRoom),
    landing: {
      capabilities: {
        firstColor: 'black',
        firstGlyph: '●',
        firstLabel: 'Black',
        glyphClass: 'stone',
        secondColor: 'white',
        secondGlyph: '○',
        secondLabel: 'White',
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // Find opponent only with the build flag, never on the admin hint alone:
      // the server's lobby admits Go only while MISTBOARD_GO_ENABLED is on, so
      // an admin on a flag-off build is offered the bot and friend games only.
      get modes(): readonly ('pvp' | 'pve' | 'lobby')[] {
        return goEnabled() ? ['pvp', 'pve', 'lobby'] : ['pvp', 'pve'];
      },
      // The bot runs on the server (a worker thread beside the room).
      engineOptions: GO_BOT_LEVELS.map((level) => ({
        id: goBotEngineId(level),
        name: goBotDisplayName(level),
        familyName: GO_BOT_FAMILY_NAME,
        kind: 'container',
      })),
      defaultEngineId: goBotEngineId(1),
      offerInMenu: goOffered,
      acceptsDeepLink: goOffered,
    },
  },
  {
    // Chinese checkers (#1232), launched 2026-12-09: rooms against the server's
    // bot, or between two people by invite link (?play=friend), Find opponent
    // (?play=lobby) or a named challenge, behind
    // MISTBOARD_CHINESE_CHECKERS_ENABLED (server) and
    // VITE_CHINESE_CHECKERS_ENABLED (this build; dev.mjs mirrors the server one).
    // A finished game opens its review at /chinese-checkers/game/:id: the stored
    // server analysis grades each move and draws the advantage chart, and the
    // review saves to a study. Its watch replay draws /watch, the homepage viewer,
    // the /games cards, the correspondence inbox and game embeds (which carry the
    // same move marks); the server lists
    // its channel only once the spec is public. The play menus offer it only
    // while the build flag is on.
    gameSpecId: CHINESE_CHECKERS_SPEC_ID,
    roomIdPrefix: 'ccp_',
    enabled: chineseCheckersEnabled,
    liveRoomServerGated: true,
    gameRouteBase: '/chinese-checkers/game',
    reviewRouteBase: '/chinese-checkers/game',
    pageTitleKey: 'live.chineseCheckersTitle',
    mountPostgame: (root, roomId) =>
      import('../chinese-checkers-postgame.js').then(({ mountChineseCheckersPostgame }) =>
        mountChineseCheckersPostgame(root, roomId),
      ),
    loadLiveRoomClient: () =>
      import('../live-chinese-checkers.js').then(
        ({ bootstrapChineseCheckersLiveRoom }) => bootstrapChineseCheckersLiveRoom,
      ),
    watch: {
      family: 'chinese-checkers',
      mountReplay: (root, roomId, options) =>
        import('../watch-chinese-checkers-replay.js').then(({ mountChineseCheckersWatchReplay }) =>
          mountChineseCheckersWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        // The setup's seat slots; the room seats red and blue, and the request
        // body turns the picker's second slot into blue.
        firstColor: 'red',
        firstGlyph: '●',
        firstLabel: 'Red',
        glyphClass: 'marble',
        secondColor: 'black',
        secondGlyph: '●',
        secondLabel: 'Blue',
        // Rated between two signed-in accounts (#1232); bot games never rate.
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // Find opponent seeks and friend games (invite link or a named
      // challenge), casual or rated.
      modes: ['pve', 'pvp', 'lobby'],
      // Levels 1 to 7; level 8 is reserved for a future bot and not offered.
      engineOptions: CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS.map((level) => ({
        id: `chinese-checkers-level-${level}`,
        name: `Misty Level ${level}`,
        familyName: 'Bot',
        kind: 'container',
      })),
      defaultEngineId: 'chinese-checkers-level-1',
      // Offered in the play menus while the build flag is on, as Go is to
      // admins: the correspondence start form, the setup's Correspondence pace
      // and the profile challenge list all key on this.
      offerInMenu: chineseCheckersEnabled,
      acceptsDeepLink: chineseCheckersEnabled,
    },
  },
  {
    // Dark-chess correspondence rooms (server registration: correspondence
    // create flow). Deliberately capability-free: no loadLiveRoomClient (rooms
    // ride the chess live shell, which speaks the tenant wire since P2), no
    // postgame route (finished games review at the legacy /game/:id like every
    // dark-chess game), no landing config (the correspondence picker is its own
    // flag-gated surface, not a variant-picker row). enabled() only matters to
    // routing branches that never fire without those capabilities, so a stale
    // flag cannot strand a live room.
    gameSpecId: DARK_CHESS_SPEC_ID,
    roomIdPrefix: 'dchx_',
    enabled: correspondenceEnabled,
    pageTitleKey: 'variant.darkChess.name',
  },
  {
    // Standard Xiangqi (9x10, open information). Self-contained live client on
    // the socket-client + chrome stack, no fog. Ships flag-off: xiangqiEnabled
    // gates the live client routing, the picker, and deep links together, and
    // the server gates room creation independently (MISTBOARD_XIANGQI_ENABLED).
    gameSpecId: XIANGQI_SPEC_ID,
    roomIdPrefix: 'xq_',
    enabled: xiangqiEnabled,
    pageTitleKey: 'variant.xiangqi.name',
    gameRouteBase: '/xiangqi/game',
    mountPostgame: (root, roomId) =>
      import('../xiangqi-postgame.js').then(({ mountXiangqiPostgame }) =>
        mountXiangqiPostgame(root, roomId),
      ),
    reviewRouteBase: '/xiangqi/game',
    loadLiveRoomClient: () =>
      import('../live-xiangqi.js').then(
        ({ bootstrapXiangqiLiveRoom }) =>
          () =>
            bootstrapXiangqiLiveRoom(),
      ),
    // Mistboard TV channel; renders in the 'xiangqi' family (intersection
    // board). Watch-route dispatch keys on the channel spec id, not the family.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-xiangqi-replay.js').then(({ mountXiangqiWatchReplay }) =>
          mountXiangqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated live-but-quiet (#151): the toggle stays disabled until the
        // server's MISTBOARD_RATED_ENABLED mirror flips it on for signed-in
        // players; games are account-gated again at game end.
        supportsRated: true,
        supportsTimeControl: true,
      },
      // Deliberate ladder: guests flagged 36% of xiangqi games at 3+2 (n=22,
      // measured 2026-09-01) while signed-in players flagged none, so the
      // preselected pace moves up two rungs. 3+2 stays on offer.
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      offerInMenu: xiangqiEnabled,
      acceptsDeepLink: xiangqiEnabled,
      // Standard-Xiangqi public profiles, ordered strongest-first. FSF supplies
      // the human difficulty ladder; Pikafish is a separate elite challenge.
      // Hand-maintained mirror of XIANGQI_PUBLIC_ENGINES (apps/server/src/
      // xiangqi-engine-catalog.ts); parity is asserted by
      // variant-registry-sync.test.ts. The retired amateur/strong/strongest ids
      // and hidden Pikafish rungs stay server-resolvable for history and EvE.
      engineOptions: [
        {
          id: 'pikafish-xiangqi-level-8',
          name: 'Pikafish',
          familyName: 'Pikafish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-8',
          name: 'Fairy-Stockfish Level 8',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-7',
          name: 'Fairy-Stockfish Level 7',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-6',
          name: 'Fairy-Stockfish Level 6',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-5',
          name: 'Fairy-Stockfish Level 5',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-4',
          name: 'Fairy-Stockfish Level 4',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-3',
          name: 'Fairy-Stockfish Level 3',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-2',
          name: 'Fairy-Stockfish Level 2',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        {
          id: 'fairy-stockfish-xiangqi-level-1',
          name: 'Fairy-Stockfish Level 1',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
        // Below the ladder: plays the worst move it finds (XIANGQI_PICKER_ENGINES).
        {
          id: 'fairy-stockfish-xiangqi-worst',
          name: 'General Blunder',
          familyName: 'Fairy-Stockfish',
          kind: 'container',
        },
      ],
      // A device with no remembered xiangqi engine is a newcomer: the same
      // first-game rung the homepage offers (landing-bot-policy).
      defaultEngineId: XIANGQI_FIRST_GAME_ENGINE_ID,
    },
  },
  {
    gameSpecId: DARK_XIANGQI_SPEC_ID,
    roomIdPrefix: 'dxq_',
    enabled: alwaysEnabled,
    pageTitleKey: 'variant.darkXiangqi.name',
    gameRouteBase: '/dark-xiangqi/game',
    mountPostgame: (root, roomId) =>
      import('../dark-xiangqi-postgame.js').then(({ mountDarkXiangqiPostgame }) =>
        mountDarkXiangqiPostgame(root, roomId),
      ),
    // Self-contained live client on the socket-client + chrome stack.
    loadLiveRoomClient: () =>
      import('../live-dark-xiangqi.js').then(
        ({ bootstrapDarkXiangqiLiveRoom }) =>
          () =>
            bootstrapDarkXiangqiLiveRoom(),
      ),
    // Mistboard TV channel. Renders in the 'xiangqi' family (intersection board)
    // like the other xiangqi tenants; watch-route dispatch keys on the channel's
    // spec id, not the family, so they never collide on the same renderer.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-dark-xiangqi-replay.js').then(({ mountDarkXiangqiWatchReplay }) =>
          mountDarkXiangqiWatchReplay(root, roomId, options),
        ),
    },
    // Live client runs on the socket-client + chrome stack, so a menu-created
    // dxq_ room is playable. PvE uses the private belief bot via the
    // server-defaulted engine id; do not send a public engine id in the create
    // payload.
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated lobby seeks (2026-10-02) and rated friend rooms (2026-10-03); PvE stays casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      engineOptions: [
        {
          id: 'python-fdx-v1.1',
          name: 'Misty',
          familyName: 'Misty',
          kind: 'fog-xiangqi',
        },
      ],
      defaultEngineId: 'python-fdx-v1.1',
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      offerInMenu: alwaysEnabled,
      acceptsDeepLink: darkXiangqiEnabled,
    },
  },
  {
    // Identity-hidden jieqi (9x10). A self-contained live client on the
    // socket-client + chrome stack (no fog: positions are public, only piece
    // identities are hidden).
    gameSpecId: JIEQI_SPEC_ID,
    roomIdPrefix: 'jq_',
    enabled: alwaysEnabled,
    pageTitleKey: 'variant.jieqi.name',
    gameRouteBase: '/jieqi/game',
    mountPostgame: (root, roomId) =>
      import('../live-jieqi-postgame.js').then(({ mountJieqiPostgame }) =>
        mountJieqiPostgame(root, roomId),
      ),
    reviewRouteBase: '/jieqi/game',
    loadLiveRoomClient: () =>
      import('../live-jieqi.js').then(
        ({ bootstrapJieqiLiveRoom }) =>
          () =>
            bootstrapJieqiLiveRoom(),
      ),
    // Renders in the 'xiangqi' family (intersection board) like Dark Mini
    // Xiangqi, but watch-route dispatch keys on the channel's spec id, not the
    // family, so the two never collide on the same renderer.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-jieqi-replay.js').then(({ mountJieqiWatchReplay }) =>
          mountJieqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated opened 2026-08-28. Everything it needs was already in place: the
        // `jieqi` rating pool exists, the leaderboard serves that bucket, and the
        // server's rated switch is on in prod. This flag was the only thing shut.
        // It opens rated Find opponent and rated friend rooms for signed-in
        // players; PvE stays unrated regardless (bot games never rate).
        supportsRated: true,
        supportsTimeControl: true,
      },
      // Deliberate ladder: the worst surface measured. Guests flagged 32% of
      // jieqi games at 3+2 and abandoned another 24% (n=37, 2026-09-01), for a
      // 44% rate of reaching any real result; signed-in players flagged none.
      // Hidden piece identities make every move a re-read of the board.
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      offerInMenu: alwaysEnabled,
      acceptsDeepLink: jieqiEnabled,
      // The jieqi ladder, strongest first: jieqiEngineOptions() above.
      engineOptions: jieqiEngineOptions(),
      // A device with no remembered jieqi engine is a newcomer: the same
      // first-game rung the homepage offers (landing-bot-policy).
      defaultEngineId: JIEQI_FIRST_GAME_ENGINE_ID,
    },
  },
  {
    // Banqi (8x4 Chinese Dark Chess). Symmetric-information: a face-down tile
    // carries no colour or identity to anyone (the deal is the only hidden
    // state, hidden from both seats equally). A self-contained live client on
    // the socket-client + chrome stack, with no fog.
    gameSpecId: BANQI_SPEC_ID,
    roomIdPrefix: 'bq_',
    enabled: alwaysEnabled,
    pageTitleKey: 'variant.banqi.name',
    gameRouteBase: '/banqi/game',
    mountPostgame: (root, roomId) =>
      import('../live-banqi-postgame.js').then(({ mountBanqiPostgame }) =>
        mountBanqiPostgame(root, roomId),
      ),
    reviewRouteBase: '/banqi/game',
    loadLiveRoomClient: () =>
      import('../live-banqi.js').then(
        ({ bootstrapBanqiLiveRoom }) =>
          () =>
            bootstrapBanqiLiveRoom(),
      ),
    // Banqi renders its own 8×4 SVG board; the watch-route dispatch keys on the
    // channel's spec id (not family), so this never collides with the other
    // 'xiangqi'-family SVG tenants on the same renderer.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-banqi-replay.js').then(({ mountBanqiWatchReplay }) =>
          mountBanqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        firstColor: 'red',
        firstGlyph: '1',
        firstLabel: 'First',
        glyphClass: 'banqi-seat',
        neutralGlyphColor: true,
        pickerLabel: 'Move order',
        secondColor: 'black',
        secondGlyph: '2',
        secondLabel: 'Second',
        // Rated lobby seeks (2026-10-02) and rated friend rooms (2026-10-03); PvE stays casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      offerInMenu: alwaysEnabled,
      acceptsDeepLink: alwaysEnabled,
      // Hand mirror of BANQI_PLAYABLE_ENGINES; strongest first. L7 keeps its stored id.
      engineOptions: [8, 7, 6, 5, 4, 3, 2, 1].map((level) => ({
        id: level === 7 ? 'misty-banqi' : `misty-banqi-level-${level}`,
        name: `Misty Level ${level}`,
        familyName: 'Misty',
        kind: 'container',
      })),
      defaultEngineId: 'misty-banqi-level-4',
    },
  },
  {
    // Jungle / Dou Shou Qi (斗兽棋). Perfect-information 7×9 animal-rank game; a
    // self-contained live client on the socket-client + chrome stack (no fog, no
    // hidden identity). PvP-only at first (no bot wired).
    gameSpecId: JUNGLE_SPEC_ID,
    roomIdPrefix: 'jgl_',
    enabled: jungleEnabled,
    pageTitleKey: 'variant.jungle.name',
    gameRouteBase: '/jungle/game',
    mountPostgame: (root, roomId) =>
      import('../live-jungle-postgame.js').then(({ mountJunglePostgame }) =>
        mountJunglePostgame(root, roomId),
      ),
    reviewRouteBase: '/jungle/game',
    loadLiveRoomClient: () =>
      import('../live-jungle.js').then(
        ({ bootstrapJungleLiveRoom }) =>
          () =>
            bootstrapJungleLiveRoom(),
      ),
    // Mistboard TV dispatch keys on the channel's spec id, so the 'jungle' family
    // never collides with the other SVG tenants on the shared grid renderer.
    watch: {
      family: 'jungle',
      mountReplay: (root, roomId, options) =>
        import('../watch-jungle-replay.js').then(({ mountJungleWatchReplay }) =>
          mountJungleWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        firstColor: 'red',
        firstGlyph: '象',
        firstLabel: 'Red',
        glyphClass: 'jungle',
        // Internal id stays 'black'; the Jungle family brands its navy side
        // "Blue" (see variant-seat-label.ts), so the picker/seat label reads Blue.
        secondColor: 'black',
        secondGlyph: '象',
        secondLabel: 'Blue',
        // Rated lobby seeks (2026-10-02) and rated friend rooms (2026-10-03); PvE stays casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      offerInMenu: jungleEnabled,
      acceptsDeepLink: jungleEnabled,
      // One classical Misty ladder, with KataGo kept as a separate opponent.
      get engineOptions() {
        return jungleEngineOptions();
      },
      get defaultEngineId() {
        return jungleEngineOptions().some(
          (engine) => engine.id === 'misty-jungle-classical-level-4',
        )
          ? 'misty-jungle-classical-level-4'
          : 'misty-jungle-level-2';
      },
    },
  },
  {
    // Flip Jungle (翻翻兽棋). Symmetric hidden-identity 4×4 flip animal chess; a
    // self-contained live client on the socket-client + chrome stack (no fog; the deal
    // is hidden from both seats equally). PvP-only at launch (no bot).
    gameSpecId: JUNGLE_FLIP_SPEC_ID,
    roomIdPrefix: 'jgf_',
    enabled: jungleFlipEnabled,
    pageTitleKey: 'variant.jungleFlip.name',
    gameRouteBase: '/jungle-flip/game',
    mountPostgame: (root, roomId) =>
      import('../live-jungle-flip-postgame.js').then(({ mountJungleFlipPostgame }) =>
        mountJungleFlipPostgame(root, roomId),
      ),
    reviewRouteBase: '/jungle-flip/game',
    loadLiveRoomClient: () =>
      import('../live-jungle-flip.js').then(
        ({ bootstrapJungleFlipLiveRoom }) =>
          () =>
            bootstrapJungleFlipLiveRoom(),
      ),
    watch: {
      family: 'jungle',
      mountReplay: (root, roomId, options) =>
        import('../watch-jungle-flip-replay.js').then(({ mountJungleFlipWatchReplay }) =>
          mountJungleFlipWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      // Ink binds on the opening flip, so the picker offers move-order (First/Second),
      // not a colour choice — same as banqi.
      capabilities: {
        firstColor: 'red',
        firstGlyph: '1',
        firstLabel: 'First',
        glyphClass: 'banqi-seat',
        neutralGlyphColor: true,
        pickerLabel: 'Move order',
        secondColor: 'black',
        secondGlyph: '2',
        secondLabel: 'Second',
        // Rated lobby seeks (2026-10-02) and rated friend rooms (2026-10-03); PvE stays casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      offerInMenu: jungleFlipEnabled,
      acceptsDeepLink: jungleFlipEnabled,
      // Hand mirror of JUNGLE_FLIP_PLAYABLE_ENGINES; L8 requires the runtime roster.
      get engineOptions() {
        return jungleFlipEngineOptions();
      },
      defaultEngineId: 'misty-jungle-flip-level-4',
    },
  },
  {
    // Fortress Xiangqi (open 7x8 xiangqi-with-a-pocket): faithful movement + the
    // Treasure + crazyhouse drops + the chasing rule. Self-contained live client
    // on the socket-client + chrome stack with the 7x8 corner-palace SVG board.
    // Postgame/watch surfaces are deferred; hidden until launch.
    gameSpecId: FORTRESS_XIANGQI_SPEC_ID,
    roomIdPrefix: 'fxq_',
    enabled: fortressXiangqiEnabled,
    pageTitleKey: 'variant.fortressXiangqi.name',
    gameRouteBase: '/fortress-xiangqi/game',
    mountPostgame: (root, roomId) =>
      import('../fortress-xiangqi-postgame.js').then(({ mountFortressXiangqiPostgame }) =>
        mountFortressXiangqiPostgame(root, roomId),
      ),
    reviewRouteBase: '/fortress-xiangqi/game',
    loadLiveRoomClient: () =>
      import('../live-fortress-xiangqi.js').then(
        ({ bootstrapFortressXiangqiLiveRoom }) =>
          () =>
            bootstrapFortressXiangqiLiveRoom(),
      ),
    // Mistboard TV channel. Renders in the 'xiangqi' family; watch-route dispatch
    // keys on the channel's spec id, not the family, so it never collides with
    // the other xiangqi tenants on the same renderer.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-fortress-xiangqi-replay.js').then(({ mountFortressXiangqiWatchReplay }) =>
          mountFortressXiangqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated lobby seeks (2026-10-02) and rated friend rooms (2026-10-03); PvE stays casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // Retired 2026-10-11: no menu entry and no deep link; the block stays for
      // replays and for games already in progress.
      offerInMenu: hiddenFromMenu,
      acceptsDeepLink: retiredDeepLink,
      // Eight-level ladder (bot-consolidation 2026-07-21) mirroring the
      // standard-xiangqi FSF bots, ordered strongest-first like the xiangqi
      // picker. The retired amateur/strong/very-strong ids stay
      // server-resolvable for history.
      engineOptions: [8, 7, 6, 5, 4, 3, 2, 1].map((level) => ({
        id: `fairy-stockfish-fortress-xiangqi-level-${level}`,
        name: `Fairy-Stockfish Level ${level}`,
        familyName: 'Fairy-Stockfish',
        kind: 'container',
      })),
      defaultEngineId: 'fairy-stockfish-fortress-xiangqi-level-4',
    },
  },
  {
    // Duck Xiangqi: standard 9x10 xiangqi plus Duck Chess's shared, uncapturable
    // duck, which both players move — one placement at the end of every turn.
    // Hidden until launch: no menu entry and no deep link. PvE against the
    // Fairy-Stockfish ladder is wired, so a hand-built create request gets a
    // bot; the variant is simply not offered anywhere yet.
    // Rules engine: packages/game/src/variants-duck-xiangqi.ts.
    gameSpecId: DUCK_XIANGQI_SPEC_ID,
    roomIdPrefix: 'dkx_',
    enabled: duckXiangqiEnabled,
    pageTitleKey: 'variant.duckXiangqi.name',
    loadLiveRoomClient: () =>
      import('../live-duck-xiangqi.js').then(
        ({ bootstrapDuckXiangqiLiveRoom }) =>
          () =>
            bootstrapDuckXiangqiLiveRoom(),
      ),
    gameRouteBase: '/duck-xiangqi/game',
    reviewRouteBase: '/duck-xiangqi/game',
    mountPostgame: (root, roomId) =>
      import('../duck-xiangqi-postgame.js').then(({ mountDuckXiangqiPostgame }) =>
        mountDuckXiangqiPostgame(root, roomId),
      ),
    // Mistboard TV channel; renders in the 'xiangqi' family (intersection
    // board). Watch-route dispatch keys on the channel spec id, not the family.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-duck-xiangqi-replay.js').then(({ mountDuckXiangqiWatchReplay }) =>
          mountDuckXiangqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated lobby seeks (2026-10-02) and rated friend rooms (2026-10-03); PvE stays casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      // Every preset, 1+1 included (decided 2026-11-06). A turn here is a move
      // plus a duck placement, so 1+1 is very fast; 5+5 stays the preselected default
      // (VARIANT_DEFAULT_TIME_CONTROLS in @mistboard/game).
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // Both gated on the SAME predicate. The conformance test checks exactly
      // this, because gating the menu and the deep link on neighbouring flags
      // has shipped twice.
      offerInMenu: duckXiangqiEnabled,
      acceptsDeepLink: duckXiangqiEnabled,
      // Eight-level Fairy-Stockfish ladder on the patched duck binary, ordered
      // strongest-first like the other xiangqi pickers. Node-anchored and
      // classical: the node budgets are lower than the fortress ladder's at the
      // same level because the branching factor here is ~2,554 at the root, so a
      // given budget buys far less depth.
      engineOptions: [8, 7, 6, 5, 4, 3, 2, 1].map((level) => ({
        id: `fairy-stockfish-duck-xiangqi-level-${level}`,
        name: `Fairy-Stockfish Level ${level}`,
        familyName: 'Fairy-Stockfish',
        kind: 'container',
      })),
      defaultEngineId: 'fairy-stockfish-duck-xiangqi-level-4',
    },
  },
  {
    // Atomic Xiangqi: standard 9x10 xiangqi, and a capture is an explosion (the
    // capturer, the target and the four orthogonal neighbours; soldiers survive;
    // a cannon's shot takes only its target; a blast threat on the general is
    // check for the repetition law). Rules engine:
    // packages/game/src/variants-atomic-xiangqi.ts.
    //
    // Launched 2026-09-17; unlisted 2026-10-06 while the rules are reworked:
    // off the play menu, but deep links still open setup (the blog post's
    // "play the computer" link) and finished games still replay.
    gameSpecId: ATOMIC_XIANGQI_SPEC_ID,
    roomIdPrefix: 'axq_',
    enabled: atomicXiangqiEnabled,
    pageTitleKey: 'variant.atomicXiangqi.name',
    loadLiveRoomClient: () =>
      import('../live-atomic-xiangqi.js').then(
        ({ bootstrapAtomicXiangqiLiveRoom }) =>
          () =>
            bootstrapAtomicXiangqiLiveRoom(),
      ),
    gameRouteBase: '/atomic-xiangqi/game',
    reviewRouteBase: '/atomic-xiangqi/game',
    mountPostgame: (root, roomId) =>
      import('../atomic-xiangqi-postgame.js').then(({ mountAtomicXiangqiPostgame }) =>
        mountAtomicXiangqiPostgame(root, roomId),
      ),
    // Mistboard TV channel; renders in the 'xiangqi' family (intersection
    // board), with the explosion on each capture.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-atomic-xiangqi-replay.js').then(({ mountAtomicXiangqiWatchReplay }) =>
          mountAtomicXiangqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated matchmaking for signed-in players, the jieqi terms: the
        // atomic_xiangqi pool is in the user_ratings CHECK (migration 147) and
        // the lobby seek and friend rooms forward the flag. PvE stays unrated
        // regardless (bot games never rate).
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // Retired 2026-10-11 after five days unlisted: no deep link either.
      offerInMenu: hiddenFromMenu,
      acceptsDeepLink: retiredDeepLink,
      // Eight-level Fairy-Stockfish ladder on the patched atomic binary, ordered
      // strongest-first like the other xiangqi pickers.
      engineOptions: [8, 7, 6, 5, 4, 3, 2, 1].map((level) => ({
        id: `fairy-stockfish-atomic-xiangqi-level-${level}`,
        name: `Fairy-Stockfish Level ${level}`,
        familyName: 'Fairy-Stockfish',
        kind: 'container',
      })),
      defaultEngineId: 'fairy-stockfish-atomic-xiangqi-level-4',
    },
  },
  {
    // Crazyhouse Xiangqi: standard 9x10 xiangqi, and a captured piece joins the
    // capturer's hand to be dropped back (on a point it could stand on, never
    // giving check). Rules engine: packages/game/src/variants-crazyhouse-xiangqi.ts.
    //
    // Launched: in the play menu like every other xiangqi tenant.
    gameSpecId: CRAZYHOUSE_XIANGQI_SPEC_ID,
    roomIdPrefix: 'chx_',
    enabled: crazyhouseXiangqiEnabled,
    pageTitleKey: 'variant.crazyhouseXiangqi.name',
    loadLiveRoomClient: () =>
      import('../live-crazyhouse-xiangqi.js').then(
        ({ bootstrapCrazyhouseXiangqiLiveRoom }) =>
          () =>
            bootstrapCrazyhouseXiangqiLiveRoom(),
      ),
    gameRouteBase: '/crazyhouse-xiangqi/game',
    reviewRouteBase: '/crazyhouse-xiangqi/game',
    mountPostgame: (root, roomId) =>
      import('../crazyhouse-xiangqi-postgame.js').then(({ mountCrazyhouseXiangqiPostgame }) =>
        mountCrazyhouseXiangqiPostgame(root, roomId),
      ),
    // Mistboard TV channel; renders in the 'xiangqi' family (intersection
    // board), with both hands flanking it.
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-crazyhouse-xiangqi-replay.js').then(
          ({ mountCrazyhouseXiangqiWatchReplay }) =>
            mountCrazyhouseXiangqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      capabilities: {
        ...XIANGQI_CAPABILITIES_BASE,
        // Rated lobby seeks (2026-10-02) and rated friend rooms (2026-10-03); PvE stays casual.
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // Both on the SAME predicate (the conformance test checks the pair).
      offerInMenu: crazyhouseXiangqiEnabled,
      acceptsDeepLink: crazyhouseXiangqiEnabled,
      // Eight-level Fairy-Stockfish ladder on the stock binary, ordered
      // strongest-first like the other xiangqi pickers.
      engineOptions: [8, 7, 6, 5, 4, 3, 2, 1].map((level) => ({
        id: `fairy-stockfish-crazyhouse-xiangqi-level-${level}`,
        name: `Fairy-Stockfish Level ${level}`,
        familyName: 'Fairy-Stockfish',
        kind: 'container',
      })),
      defaultEngineId: 'fairy-stockfish-crazyhouse-xiangqi-level-4',
    },
  },
  {
    // Hong Kong mahjong. Four seats, concealed hands, and the only variant here
    // where a discard asks three other players a question at once.
    //
    // PvE only, and that is the point rather than a gap: a table needs four
    // players, and this exists so one person can sit down against three bots and
    // tell us whether the faan table is right. Gated twice, by this flag and by
    // the server's per-account allowlist, because the hand mathematics is proven
    // against an independent implementation and the SCORING is not proven at all.
    gameSpecId: MAHJONG_SPEC_ID,
    roomIdPrefix: 'mj_',
    enabled: mahjongEnabled,
    pageTitleKey: 'variant.mahjong.name',
    loadLiveRoomClient: () =>
      import('../live-mahjong.js').then(
        ({ bootstrapMahjongLiveRoom }) =>
          () =>
            bootstrapMahjongLiveRoom(),
      ),
    landing: {
      capabilities: {
        // The picker's two-sided vocabulary does not fit a table of four. East
        // and South stand in for "first" and "second" so the control renders;
        // the seat a player actually gets is chosen on the create call.
        firstColor: 'red',
        firstGlyph: '東',
        firstLabel: 'East',
        secondColor: 'black',
        secondGlyph: '南',
        secondLabel: 'South',
        neutralGlyphColor: true,
        supportsRated: false,
        supportsTimeControl: true,
      },
      timePresetIds: ['5m5', '10m5'],
      // Both on the SAME predicate, deliberately. Gating the menu and the deep
      // link on neighbouring flags has shipped broken twice, and the conformance
      // test checks exactly this pair.
      offerInMenu: mahjongOffered,
      acceptsDeepLink: mahjongOffered,
      // Exactly one option, and it must exist: the dialog carries a single
      // global engine id and sends it for whichever variant is selected, so a
      // variant with no options of its own inherits the CHESS default and asks
      // the server for Misty. That is a 503 and a dead Start button.
      //
      // Three seats are filled, not one. This names the opponent rather than
      // offering a choice, because there is no ladder to choose from.
      engineOptions: [
        {
          id: 'mahjong-efficiency',
          name: 'Mahjong bot',
          familyName: 'Mistboard',
          kind: 'container',
        },
      ],
      defaultEngineId: 'mahjong-efficiency',
      // No seat to give away: the server seats the other three itself.
      hideColorPicker: true,
    },
  },
  {
    // Xiangqi mahjong (象棋麻將): 32 tiles, two players, a hand of five.
    //
    // Gated like Hong Kong mahjong: the build flag plus the server's
    // per-account allowlist. Against the bot, a friend room, or Find opponent
    // (rated at 5+5; the rated unit is the whole four-hand match). The lobby
    // lists its seeks only to granted accounts. On TV (and the live listings)
    // only once the spec is public: the server gates the channel on
    // publicSurface (watch-channels.ts listedOnSurface).
    gameSpecId: XIANGQI_MAHJONG_SPEC_ID,
    roomIdPrefix: 'xmj_',
    enabled: xiangqiMahjongEnabled,
    pageTitleKey: 'variant.xiangqiMahjong.name',
    // A finished match opens at its own room, which shows the final hand with
    // every tile face up and never the walls (server xiangqi-mahjong-pvp.test.ts);
    // profile rows, the bell and the database link there (finishedGameOpensRoom
    // wins over gameRouteBase in finishedGameHref). The room's Review button
    // opens the review page below: every hand of the match, move by move, both
    // hands and each draw face up. Its API answers only for a finished match
    // (server routes/xiangqi-mahjong-games.ts); no engine, no discard advice.
    finishedGameOpensRoom: true,
    gameRouteBase: '/xiangqi-mahjong/game',
    mountPostgame: (root, roomId) =>
      import('../xiangqi-mahjong-postgame.js').then(({ mountXiangqiMahjongPostgame }) =>
        mountXiangqiMahjongPostgame(root, roomId),
      ),
    loadLiveRoomClient: () =>
      import('../live-xiangqi-mahjong.js').then(
        ({ bootstrapXiangqiMahjongLiveRoom }) =>
          () =>
            bootstrapXiangqiMahjongLiveRoom(),
      ),
    // Mistboard TV: the room's table at each recorded view, spectator views
    // while live, with the hand-by-hand log and the points in the rail.
    watch: {
      family: 'mahjong',
      mountReplay: (root, roomId, options) =>
        import('../watch-xiangqi-mahjong-replay.js').then(({ mountXiangqiMahjongWatchReplay }) =>
          mountXiangqiMahjongWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      // Move order, as banqi (#1054): the choice is who deals the first hand,
      // and the deal alternates every hand after it. First seats the creator
      // east and Second west, and east deals first; Random draws the dealer.
      // The bot and friend requests map red/black to east/west
      // (landing-play.ts roomCreationRequestBody). The lobby assigns seats.
      capabilities: {
        firstColor: 'red',
        firstGlyph: '1',
        firstLabel: 'First',
        glyphClass: 'banqi-seat',
        neutralGlyphColor: true,
        pickerLabel: 'Move order',
        secondColor: 'black',
        secondGlyph: '2',
        secondLabel: 'Second',
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // One predicate for both, as for Hong Kong mahjong.
      offerInMenu: xiangqiMahjongOffered,
      acceptsDeepLink: xiangqiMahjongOffered,
      // Exactly one option: the dialog sends one global engine id, and a
      // variant with no option of its own would ask the server for Misty.
      engineOptions: [
        {
          id: 'misty-xiangqi-mahjong',
          name: 'Misty',
          familyName: 'Misty',
          kind: 'container',
        },
      ],
      defaultEngineId: 'misty-xiangqi-mahjong',
    },
  },
  {
    // Public Three Kingdoms Banqi. Play respects the build-time gate;
    // the server independently admits sockets and creates. Rated human PvP.
    gameSpecId: THREE_KINGDOMS_BANQI_SPEC_ID,
    roomIdPrefix: 'tkb_',
    enabled: threeKingdomsBanqiOffered,
    // /room/tkb_* loads this client whatever the admin hint says; the server's
    // WebSocket door enforces the runtime gate and its admin fallback.
    liveRoomServerGated: true,
    pageTitleKey: 'variant.threeKingdomsBanqi.name',
    gameRouteBase: '/three-kingdoms-banqi/game',
    mountPostgame: (root, roomId) =>
      import('../live-three-kingdoms-banqi-postgame.js').then(
        ({ mountThreeKingdomsBanqiPostgame }) => mountThreeKingdomsBanqiPostgame(root, roomId),
      ),
    reviewRouteBase: '/three-kingdoms-banqi/game',
    loadLiveRoomClient: () =>
      import('../live-three-kingdoms-banqi.js').then(
        ({ bootstrapThreeKingdomsBanqiLiveRoom }) =>
          () =>
            bootstrapThreeKingdomsBanqiLiveRoom(),
      ),
    watch: {
      family: 'xiangqi',
      mountReplay: (root, roomId, options) =>
        import('../watch-three-kingdoms-banqi-replay.js').then(
          ({ mountThreeKingdomsBanqiWatchReplay }) =>
            mountThreeKingdomsBanqiWatchReplay(root, roomId, options),
        ),
    },
    landing: {
      // Ink binds on the opening flip, so the picker offers move order, as banqi.
      capabilities: {
        firstColor: 'red',
        firstGlyph: '1',
        firstLabel: 'First',
        glyphClass: 'banqi-seat',
        neutralGlyphColor: true,
        pickerLabel: 'Move order',
        secondColor: 'black',
        secondGlyph: '2',
        secondLabel: 'Second',
        supportsRated: true,
        supportsTimeControl: true,
      },
      timePresetIds: ['1m1', '3m2', '5m5', '10m5', '30m20'],
      // One predicate for both (the conformance test checks the pair). It is
      // read per call, never at module load, because the admin answer arrives
      // with /api/auth/me after the registry is built.
      offerInMenu: threeKingdomsBanqiOffered,
      acceptsDeepLink: threeKingdomsBanqiOffered,
      // Runtime tiers come from the gated playable API, never build-time
      // guesses about binaries or nets. Default to L4, as in banqi, then the
      // first available level; L1 works even without a binary.
      get engineOptions() {
        return threeKingdomsBanqiEngineOptions();
      },
      get defaultEngineId() {
        const options = threeKingdomsBanqiEngineOptions();
        return (
          options?.find((engine) => engine.id === 'misty-three-kingdoms-banqi-level-4')?.id ??
          options?.[0]?.id
        );
      },
    },
  },
];

// A retired spec's block stays registered (2026-10-11, Fortress and Atomic
// Xiangqi): its routes are how a finished game replays and a game in progress
// finishes. Retirement shows up as offerInMenu and acceptsDeepLink returning
// false, and the server refuses a new game with 410 retired_game_spec.
const WEB_VARIANT_TENANTS: readonly WebVariantTenant[] = ALL_WEB_VARIANT_TENANTS;

export function webVariantTenants(): readonly WebVariantTenant[] {
  return WEB_VARIANT_TENANTS;
}

export function webVariantTenantForRoomId(roomId: string): WebVariantTenant | null {
  return WEB_VARIANT_TENANTS.find((tenant) => roomId.startsWith(tenant.roomIdPrefix)) ?? null;
}

// Spec-id lookup, accepting legacy aliases (persisted records and deep links
// can still carry a pre-rename id).
export function webVariantTenantForSpecId(value: string | null): WebVariantTenant | null {
  if (!value) return null;
  return (
    WEB_VARIANT_TENANTS.find(
      (tenant) => tenant.gameSpecId === value || tenant.legacyGameSpecIds?.includes(value),
    ) ?? null
  );
}

/**
 * Whether the play menu offers this spec to this viewer: the build flag, and for
 * an allowlisted spec the account's grant (hasLikelyVariantGrant). The
 * correspondence pickers use it to add a playtest variant only for granted
 * accounts, on the same predicate as the menu.
 */
export function webVariantOfferedInMenu(gameSpecId: string): boolean {
  return webVariantTenantForSpecId(gameSpecId)?.landing?.offerInMenu() === true;
}

// A finished game's page: the tenant's postgame route (room-id prefix first,
// spec id as a fallback for legacy aliases); for a table whose finished room is
// its page (Xiangqi Mahjong), the room, which hydrates the finished match and
// shows every hand; else the dark-chess /game/:id surface. Shared by the
// profile game rows, the bell's "game ended" rows, the database and the
// featured-game cards.
export function finishedGameHref(roomId: string, gameSpecId: string | null): string {
  const tenant = webVariantTenantForRoomId(roomId) ?? webVariantTenantForSpecId(gameSpecId);
  const id = encodeURIComponent(roomId);
  // A table whose room is its finished page links the room even when it also
  // has a review page (Xiangqi Mahjong: the room's Review button opens it).
  if (tenant?.finishedGameOpensRoom) return `/room/${id}`;
  const routeBase = tenant?.gameRouteBase ?? tenant?.reviewRouteBase ?? null;
  if (routeBase) return `${routeBase}/${id}`;
  return `/game/${id}`;
}

// What the legacy /game/:id route does with a room id. That page is the chess
// shell, which reads only the chess stack's event log and 403s
// (game_not_public) on any tenant's, so a tenant game never mounts it: it goes
// to the tenant's own finished-game page (postgame route, or the room for a
// table whose finished room is its page), or reads as not found when the
// tenant has none (Hong Kong mahjong) or its build flag is off. Only an id with
// no tenant (a bare Fog Chess room) or a chess-stack tenant (dark-chess
// correspondence, dchx_) mounts the shell. Fail-closed: a new tenant lands on
// not found until it names a page, never on the chess shell.
export type LegacyGameRoute =
  | { kind: 'chess' }
  | { kind: 'redirect'; href: string }
  | { kind: 'not-found' };

export function legacyGameRouteForRoomId(roomId: string): LegacyGameRoute {
  const tenant = webVariantTenantForRoomId(roomId);
  if (!tenant || legacyLiveRoomForGameSpec(tenant.gameSpecId)) return { kind: 'chess' };
  if (!tenant.enabled()) return { kind: 'not-found' };
  const id = encodeURIComponent(roomId);
  if (tenant.finishedGameOpensRoom) return { kind: 'redirect', href: `/room/${id}` };
  if (tenant.gameRouteBase && tenant.mountPostgame) {
    return { kind: 'redirect', href: `${tenant.gameRouteBase}/${id}` };
  }
  return { kind: 'not-found' };
}

/**
 * The pace a variant's picker preselects. A thin re-export of the shared policy
 * in @mistboard/game, which the SERVER also applies when a bot-id create omits
 * a time control — one table, so the chip and the create route cannot drift.
 *
 * Preselection only: the rest of the variant's ladder stays on offer, and a
 * player's stored preference outranks it.
 */
export function defaultTimePresetForSpec(gameSpecId: string | null): TimeControlId {
  return variantDefaultTimeControl(gameSpecId ?? '').id;
}
