// Flag-gated, unlaunched Chinese checkers rooms (#1232): casual games against
// the bot, and games between two people started from an invite link (the room
// URL; the second visitor takes the open seat), a Find opponent seek or a named
// live challenge (the lobby block below), casual or rated. A finished game has a
// review page (/chinese-checkers/game/:id) and a JSON export, both refused
// while the flag is off. A finished game has a share card (/og/game/:id.png),
// drawn by the review board's renderer and also refused while the flag is off.
// Correspondence seeks and named correspondence challenges may be rated too
// (restricted while the spec is hidden: the flag alone admits them). Bot games
// are never rated. Rated games write the chinese_checkers pool, which stays off
// every public rating surface while the spec is hidden (PRIVATE_RATING_POOLS).
// The TV channel below is listed only once the spec is public
// (LISTED_ONLY_WHEN_PUBLIC in watch-channels.ts) and only while the flag is on;
// until then the hidden spec keeps every game off the lists and off TV.
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  formatChineseCheckersMove,
  gameSpecForId,
  type RoomTimeControl,
} from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { scheduleChineseCheckersEngineMove } from './chinese-checkers-engine.js';
import {
  type ChineseCheckersEvent,
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
  isChineseCheckersEngineClientId,
  isChineseCheckersPlayableEngineClientId,
} from './chinese-checkers-tenant.js';
import { chineseCheckersEnabled } from './feature-flags.js';
import { tenantExportBinding } from './game-export-tenant.js';
import * as persistence from './persistence.js';
import { isAllowedFullTimeControl, writeJson } from './routes/lib.js';
import { tenantCorrespondenceBinding } from './variant-tenant/correspondence.js';
import { recordTenantPersistenceError } from './variant-tenant/events.js';
import { getOrLoadTenantRoom } from './variant-tenant/hydration.js';
import { pauseTenantRoomsOnShutdown } from './variant-tenant/lifecycle.js';
import {
  registerVariantTenant,
  type TenantManagedRoom,
  variantTenantRoomIdTaken,
} from './variant-tenant/registry.js';
import { createTenantLiveRoom, type TenantRoomEngineSeat } from './variant-tenant/room-factory.js';
import {
  createTenantRoomsRoute,
  type TenantRoomCreateBaseContext,
} from './variant-tenant/rooms-route.js';
import {
  countActiveTenantGames,
  isTenantEventLog,
  replayTenantEvents,
  tenantReplayCheck,
} from './variant-tenant/runtime.js';
import {
  clearTenantRuntimeTimers,
  createTenantWsRuntime,
  type TenantLiveRoom,
} from './variant-tenant/ws.js';

/** The flag alone admits: there is no admin playtest bypass for an unlaunched game. */
export function chineseCheckersAdmits(): boolean {
  return chineseCheckersEnabled();
}

export const chineseCheckersRooms = new Map<string, ChineseCheckersRuntimeRoom>();
export const chineseCheckersWs = createTenantWsRuntime(chineseCheckersTenant, {
  scheduleEngineMove: (ctx, room) => scheduleChineseCheckersEngineMove(ctx, room),
});
type LiveRoom = TenantLiveRoom<
  'chinese-checkers',
  ChineseCheckersSide,
  ChineseCheckersMove,
  ChineseCheckersRoomState,
  typeof chineseCheckersTenant.gameSpecId
>;

export async function createChineseCheckersRoom(
  timeControl?: RoomTimeControl,
  creatorPreference?: ChineseCheckersSide | 'random',
  engine?: TenantRoomEngineSeat<ChineseCheckersSide>,
  rated = false,
) {
  if (!chineseCheckersEnabled())
    return { ok: false as const, error: 'chinese_checkers_disabled' as const };
  // No engine: an invite room, whose second seat the friend takes by link. A
  // new bot room takes only a playable level (1 to 7); level 8 is reserved.
  if (
    engine &&
    (!isChineseCheckersPlayableEngineClientId(engine.engineId) ||
      !chineseCheckersTenant.rules.isColor(engine.seat))
  )
    throw new Error('chinese-checkers: invalid engine seat');
  const created = await createTenantLiveRoom(
    chineseCheckersTenant,
    {
      rooms: chineseCheckersRooms,
      isRoomIdTaken: (roomId) => variantTenantRoomIdTaken(roomId, chineseCheckersTenant.kind),
      appendRoomEvent: (roomId, seq, event: ChineseCheckersEvent) =>
        persistence.appendRoomEvent(roomId, seq, event),
      isPersistenceEnabled: persistence.isInitialized,
      recordPersistenceError: (roomId, seq, eventType, err) =>
        recordTenantPersistenceError(chineseCheckersTenant, roomId, seq, eventType, err),
    },
    {
      timeControl,
      creatorPreference,
      engine: engine ? { engineId: engine.engineId, seat: engine.seat } : undefined,
      // A bot game is never rated; a game between people only when asked
      // (the rooms route and the lobby gate the request).
      rated: engine ? false : rated,
    },
  );
  if (!created.ok && created.error === 'disabled')
    return { ok: false as const, error: 'chinese_checkers_disabled' as const };
  return created;
}

// Async seeks and challenges admit on the flag (correspondence-access.ts, the
// default branch reads the registration's enabled), and the factory refuses
// while it is off: the tenant's own enabled is always true. A seek may be rated
// (isCorrespondenceRatedSpec admits the spec), writing its own pool.
const chineseCheckersCorrespondence = tenantCorrespondenceBinding(
  { ...chineseCheckersTenant, enabled: chineseCheckersEnabled },
  {
    factoryContext: () => ({
      rooms: chineseCheckersRooms,
      isRoomIdTaken: (roomId) => variantTenantRoomIdTaken(roomId, chineseCheckersTenant.kind),
      appendRoomEvent: persistence.appendRoomEvent,
      isPersistenceEnabled: persistence.isInitialized,
      recordPersistenceError: (roomId, seq, eventType, err) =>
        recordTenantPersistenceError(chineseCheckersTenant, roomId, seq, eventType, err),
    }),
    getOrLoadRoom: (roomId) =>
      getOrLoadTenantRoom(chineseCheckersTenant, chineseCheckersRooms, roomId),
    lifecycleCtx: chineseCheckersWs.lifecycleCtx,
  },
);

const route = createTenantRoomsRoute<
  TenantRoomCreateBaseContext & { createChineseCheckersRoom: typeof createChineseCheckersRoom },
  ChineseCheckersSide | 'random',
  ChineseCheckersSide
>({
  gameSpecId: CHINESE_CHECKERS_SPEC_ID,
  errorPrefix: 'chinese_checkers',
  hasDisabledFlag: true,
  admits: chineseCheckersAdmits,
  preferredColors: ['red', 'blue', 'random'],
  engine: {
    kind: 'seated',
    defaultEngineId: 'chinese-checkers-level-1',
    // New games only: level 8 is refused with invalid_engine, while a room
    // recorded against it still loads through the tenant's wider check.
    isEngineClientId: isChineseCheckersPlayableEngineClientId,
    seats: ['red', 'blue'],
  },
  createRoom: (ctx, { timeControl, preferredColor, engine, rated }) =>
    ctx.createChineseCheckersRoom(timeControl, preferredColor, engine, rated),
});

export async function handleChineseCheckersCreate(...args: Parameters<typeof route.handleCreate>) {
  const [, response, body] = args;
  // A room created here is real time, against the bot or by invite: no
  // correspondence invite room and no rules options. A correspondence game
  // starts from a seek or a challenge instead. A rated request goes through the
  // route's shared rated gate (PvP only, signed in, a rated pace).
  if ((body.mode !== 'pve' && body.mode !== 'pvp') || body.daysPerMove !== undefined) {
    writeJson(response, chineseCheckersEnabled() ? 501 : 404, {
      error: chineseCheckersEnabled()
        ? 'chinese_checkers_unsupported_surface'
        : 'chinese_checkers_disabled',
    });
    return;
  }
  return route.handleCreate(...args);
}

// No notation standard exists for the game: a ply is its two hole names.
const chineseCheckersExport = tenantExportBinding(chineseCheckersTenant, {
  gameRouteBase: '/chinese-checkers/game',
  uci: (move) => formatChineseCheckersMove(move),
});

registerVariantTenant({
  kind: chineseCheckersTenant.kind,
  gameSpecId: chineseCheckersTenant.gameSpecId,
  roomIdPrefix: chineseCheckersTenant.roomIdPrefix,
  reviewRouteBase: '/chinese-checkers/game',
  // The watch channel and its live frame (routes/chinese-checkers-games.ts):
  // absent while the flag is off, unlisted while the spec is hidden.
  watch: {
    channelId: 'chinese-checkers',
    family: 'chinese-checkers',
    label: gameSpecForId(CHINESE_CHECKERS_SPEC_ID).publicName,
    legacyVariants: ['chinese-checkers'],
  },
  export: {
    gameRouteBase: chineseCheckersExport.gameRouteBase,
    // Flag off: the export route answers game_not_public, as Gomoku's does.
    finishedGame: (events, roomId) =>
      chineseCheckersEnabled() ? chineseCheckersExport.finishedGame(events, roomId) : null,
  },
  // The share card draws the final position. Flag off, it has no position, and
  // the PNG route redirects without loading the game (cardEnabled), never
  // serving a PNG cached while the flag was on.
  card: {
    layout: 'chinese-checkers',
    variant: CHINESE_CHECKERS_SPEC_ID,
    // The English name alone, like every card but Gomoku's: a card cannot know
    // its reader's language.
    label: gameSpecForId(CHINESE_CHECKERS_SPEC_ID).publicName,
    finalPosition: (events, roomId) => {
      if (!chineseCheckersEnabled() || !isTenantEventLog(chineseCheckersTenant, events, roomId))
        return null;
      // The card route checks the stored log replays (storedGameReplays) first.
      const { state } = replayTenantEvents(chineseCheckersTenant, events);
      if (state.status.type !== 'finished') return null;
      return {
        board: state.board,
        piecesPerSide: state.rules.piecesPerSide,
        lastMovePath: state.lastMove?.path ?? null,
      };
    },
  },
  isEngineClientId: isChineseCheckersEngineClientId,
  engineDisplayName: (clientId) =>
    isChineseCheckersEngineClientId(clientId)
      ? chineseCheckersTenant.engine!.displayName(clientId)
      : null,
  ownsSpecRouting: true,
  replays: tenantReplayCheck(chineseCheckersTenant),
  errorPrefix: 'chinese_checkers',
  enabled: chineseCheckersEnabled,
  admitsConnection: chineseCheckersAdmits,
  rooms: chineseCheckersRooms as unknown as ReadonlyMap<string, TenantManagedRoom>,
  activeGameCount: () =>
    countActiveTenantGames(chineseCheckersRooms.values(), chineseCheckersTenant),
  getOrLoadRoom: (roomId) =>
    getOrLoadTenantRoom(
      chineseCheckersTenant,
      chineseCheckersRooms,
      roomId,
    ) as Promise<TenantManagedRoom | null>,
  attachWebSocket: (ctx, socket, request, room) =>
    chineseCheckersWs.handleConnection(ctx, socket, request, room as unknown as LiveRoom),
  clearRuntimeTimers: (room) => clearTenantRuntimeTimers(room as unknown as LiveRoom),
  pauseOnShutdown: (at) =>
    pauseTenantRoomsOnShutdown(
      chineseCheckersTenant,
      chineseCheckersRooms.values(),
      chineseCheckersWs.lifecycleCtx,
      at,
    ),
  clearRooms: () => chineseCheckersRooms.clear(),
  // Find opponent and named live challenges, casual or rated, at the full
  // real-time pace list, random first seat. A rematch between two people opens
  // its room here too (the rematch swaps seats anyway).
  lobby: {
    supportsRated: true,
    allowsTimeControl: isAllowedFullTimeControl,
    createRoom: async (timeControl, rated) => {
      const created = await createChineseCheckersRoom(timeControl, 'random', undefined, rated);
      if (!created.ok) throw new Error(`chinese_checkers_room_create_failed:${created.error}`);
      return { id: created.room.id, region: 'global' };
    },
  },
  ...chineseCheckersCorrespondence,
  http: {
    matchesCreateRequest: route.matchesCreateRequest,
    handleCreate: async (ctx, request, response, body, accountUser) =>
      handleChineseCheckersCreate(
        { ...ctx, createChineseCheckersRoom },
        response,
        body,
        accountUser ?? (await currentAccountUser(request)),
      ),
  },
});
