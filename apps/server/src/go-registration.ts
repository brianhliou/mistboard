/**
 * Go 9x9 rooms against the bot (#1231). An admin playtest (go-access.ts):
 * casual, bot only. A finished game reviews at /go/game/:id, admin only
 * like the room (routes/go-games.ts). No lobby, no correspondence, no export,
 * no share card and no TV channel; each is its own later decision.
 */
import { GO_SPEC_ID, type GoColor, type RoomTimeControl } from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { goEnabled } from './feature-flags.js';
import { goAdmits } from './go-access.js';
import {
  type GoEvent,
  type GoRuntimeRoom,
  goBotEngineId,
  goTenant,
  isGoEngineClientId,
} from './go-tenant.js';
import * as persistence from './persistence.js';
import { writeJson } from './routes/lib.js';
import { scheduleGoBotMove } from './server-go-bots.js';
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

export const goRooms = new Map<string, GoRuntimeRoom>();
export const goWs = createTenantWsRuntime(goTenant, {
  scheduleEngineMove: (ctx, room) => scheduleGoBotMove(ctx, room),
});
type LiveRoom = TenantLiveRoom<
  'go',
  GoColor,
  import('@mistboard/game').GoRoomMove,
  import('@mistboard/game').GoRoomState,
  typeof goTenant.gameSpecId
>;

export async function createGoRoom(
  timeControl: RoomTimeControl | undefined,
  creatorPreference: GoColor | 'random' | undefined,
  engine: TenantRoomEngineSeat<GoColor>,
) {
  if (!isGoEngineClientId(engine.engineId) || !goTenant.rules.isColor(engine.seat))
    throw new Error('go: invalid engine seat');
  const created = await createTenantLiveRoom(
    goTenant,
    {
      rooms: goRooms,
      isRoomIdTaken: (roomId) => variantTenantRoomIdTaken(roomId, goTenant.kind),
      appendRoomEvent: (roomId, seq, event: GoEvent) =>
        persistence.appendRoomEvent(roomId, seq, event),
      isPersistenceEnabled: persistence.isInitialized,
      recordPersistenceError: (roomId, seq, eventType, err) =>
        recordTenantPersistenceError(goTenant, roomId, seq, eventType, err),
    },
    {
      timeControl,
      creatorPreference,
      engine: { engineId: engine.engineId, seat: engine.seat },
      rated: false,
    },
  );
  if (!created.ok && created.error === 'disabled')
    return { ok: false as const, error: 'go_disabled' as const };
  return created;
}

const route = createTenantRoomsRoute<
  TenantRoomCreateBaseContext & { createGoRoom: typeof createGoRoom },
  GoColor | 'random',
  GoColor
>({
  gameSpecId: GO_SPEC_ID,
  errorPrefix: 'go',
  hasDisabledFlag: true,
  admits: goAdmits,
  preferredColors: ['black', 'white', 'random'],
  engine: {
    kind: 'seated',
    defaultEngineId: goBotEngineId(1),
    isEngineClientId: isGoEngineClientId,
    seats: ['black', 'white'],
  },
  createRoom: (ctx, { timeControl, preferredColor, engine }) => {
    // The seated route admits PvP too; handleGoCreate refuses it before here.
    if (!engine) throw new Error('go: a room needs the bot seat');
    return ctx.createGoRoom(timeControl, preferredColor, engine);
  },
});

/** Bot play only: a room between people is a later surface, refused for now. */
export async function handleGoCreate(...args: Parameters<typeof route.handleCreate>) {
  const [, response, body, accountUser] = args;
  // Only an admitted account learns the surface is missing; anyone else gets
  // the disabled answer from the route, like any unknown room request.
  if (goAdmits(accountUser ?? null) && body.mode !== 'pve') {
    writeJson(response, 501, { error: 'go_unsupported_surface' });
    return;
  }
  return route.handleCreate(...args);
}

registerVariantTenant({
  kind: goTenant.kind,
  gameSpecId: goTenant.gameSpecId,
  roomIdPrefix: goTenant.roomIdPrefix,
  // Admin only, like the room: go-http.ts answers everyone else 404 first.
  reviewRouteBase: '/go/game',
  // No share card while Go has no public surface; a card is refused anyway.
  card: null,
  isEngineClientId: isGoEngineClientId,
  engineDisplayName: (clientId) =>
    isGoEngineClientId(clientId) ? (goTenant.engine?.displayName(clientId) ?? null) : null,
  ownsSpecRouting: true,
  replays: tenantReplayCheck(goTenant),
  errorPrefix: 'go',
  enabled: goEnabled,
  admitsConnection: goAdmits,
  rooms: goRooms as unknown as ReadonlyMap<string, TenantManagedRoom>,
  activeGameCount: () => countActiveTenantGames(goRooms.values(), goTenant),
  getOrLoadRoom: (roomId) =>
    getOrLoadTenantRoom(goTenant, goRooms, roomId) as Promise<TenantManagedRoom | null>,
  attachWebSocket: (ctx, socket, request, room) =>
    goWs.handleConnection(ctx, socket, request, room as unknown as LiveRoom),
  clearRuntimeTimers: (room) => clearTenantRuntimeTimers(room as unknown as LiveRoom),
  pauseOnShutdown: (at) =>
    pauseTenantRoomsOnShutdown(goTenant, goRooms.values(), goWs.lifecycleCtx, at),
  clearRooms: () => goRooms.clear(),
  http: {
    matchesCreateRequest: route.matchesCreateRequest,
    // The rooms dispatcher resolves the account only for a rated request, so the
    // admin gate reads the session itself, as Three Kingdoms banqi does.
    handleCreate: async (ctx, request, response, body, accountUser) =>
      handleGoCreate(
        { ...ctx, createGoRoom },
        response,
        body,
        accountUser ?? (await currentAccountUser(request)),
      ),
  },
  lobby: null,
  sweepDueDeadline: null,
  createCorrespondenceGameForSeek: null,
});
