// Flag-gated, unlaunched Chinese checkers rooms (#1232): casual games against
// the bot only. A finished game has a review page (/chinese-checkers/game/:id)
// and a JSON export, both refused while the flag is off. No lobby,
// correspondence, TV channel or share card is registered, so none of those
// surfaces can reach it, and the hidden spec keeps every game off the lists.
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  formatChineseCheckersMove,
  type RoomTimeControl,
} from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { scheduleChineseCheckersEngineMove } from './chinese-checkers-engine.js';
import {
  type ChineseCheckersEvent,
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
  isChineseCheckersEngineClientId,
} from './chinese-checkers-tenant.js';
import { chineseCheckersEnabled } from './feature-flags.js';
import { tenantExportBinding } from './game-export-tenant.js';
import * as persistence from './persistence.js';
import { writeJson } from './routes/lib.js';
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
import { countActiveTenantGames, tenantReplayCheck } from './variant-tenant/runtime.js';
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
) {
  if (!chineseCheckersEnabled())
    return { ok: false as const, error: 'chinese_checkers_disabled' as const };
  // Bot games only: a room without a bot seat has no way to be filled.
  if (
    !engine ||
    !isChineseCheckersEngineClientId(engine.engineId) ||
    !chineseCheckersTenant.rules.isColor(engine.seat)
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
      engine: { engineId: engine.engineId, seat: engine.seat },
      rated: false,
    },
  );
  if (!created.ok && created.error === 'disabled')
    return { ok: false as const, error: 'chinese_checkers_disabled' as const };
  return created;
}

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
    isEngineClientId: isChineseCheckersEngineClientId,
    seats: ['red', 'blue'],
  },
  createRoom: (ctx, { timeControl, preferredColor, engine }) =>
    ctx.createChineseCheckersRoom(timeControl, preferredColor, engine),
});

export async function handleChineseCheckersCreate(...args: Parameters<typeof route.handleCreate>) {
  const [, response, body] = args;
  // Casual games against the bot are the whole surface: no PvP room, no rated
  // game, no correspondence and no rules options.
  if (body.mode !== 'pve' || body.rated === true || body.daysPerMove !== undefined) {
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
  export: {
    gameRouteBase: chineseCheckersExport.gameRouteBase,
    // Flag off: the export route answers game_not_public, as Gomoku's does.
    finishedGame: (events, roomId) =>
      chineseCheckersEnabled() ? chineseCheckersExport.finishedGame(events, roomId) : null,
  },
  // No share card: no position renderer draws this board, and a card would be
  // a scrapeable image of a game the hidden spec keeps off every list.
  card: null,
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
  // Casual bot games only: no Find opponent, no days-per-move rooms, no seeks.
  lobby: null,
  sweepDueDeadline: null,
  createCorrespondenceGameForSeek: null,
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
