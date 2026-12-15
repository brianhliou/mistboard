/** FFQ live and correspondence share play admission, separate from insider reads. */
import {
  type BanqiColor,
  FFQ_BANQI_DEFAULT_ENGINE_ID,
  FFQ_BANQI_SPEC_ID,
  ffqBanqiStateToFen,
  type RoomTimeControl,
} from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { ffqBanqiEnabled } from './feature-flags.js';
import { ffqBanqiAdmits, isFFQBanqiRequest } from './ffq-banqi-access.js';
import {
  ffqBanqiEngineAvailable,
  isFFQBanqiEngineClientId,
  isFFQBanqiLadderEngineId,
} from './ffq-banqi-engine.js';
import { ffqBanqiExport } from './ffq-banqi-game-export.js';
import { type FFQBanqiRuntimeRoom, ffqBanqiTenant } from './ffq-banqi-tenant.js';
import { tenantCardBinding } from './game-card-tenant.js';
import { gateGameSpecRequest } from './game-spec-request-gate.js';
import * as persistence from './persistence.js';
import { isAllowedFullTimeControl, writeJson } from './routes/lib.js';
import { resolveBotRoomRequest } from './routes/rooms.js';
import { scheduleFFQBanqiEngineMove } from './server-ffq-banqi-engine.js';
import { tenantCorrespondenceBinding } from './variant-tenant/correspondence.js';
import { recordTenantPersistenceError } from './variant-tenant/events.js';
import { getOrLoadTenantRoom } from './variant-tenant/hydration.js';
import { pauseTenantRoomsOnShutdown } from './variant-tenant/lifecycle.js';
import {
  registerVariantTenant,
  type TenantCreateHttpContext,
  type TenantManagedRoom,
  variantTenantRoomIdTaken,
} from './variant-tenant/registry.js';
import { createTenantLiveRoom } from './variant-tenant/room-factory.js';
import { createTenantRoomsRoute } from './variant-tenant/rooms-route.js';
import { countActiveTenantGames, tenantReplayCheck } from './variant-tenant/runtime.js';
import { clearTenantRuntimeTimers, createTenantWsRuntime } from './variant-tenant/ws.js';

export const ffqBanqiRooms = new Map<string, FFQBanqiRuntimeRoom>();
export const ffqBanqiWs = createTenantWsRuntime(ffqBanqiTenant, {
  scheduleEngineMove: scheduleFFQBanqiEngineMove,
});

export async function createFFQBanqiRoom(
  accountUser: Pick<persistence.UserAccount, 'accountRole'> | null,
  timeControl?: RoomTimeControl,
  creatorPreference?: BanqiColor | 'random',
  engine?: { engineId: string; seat: BanqiColor; botId?: string },
  rated = false,
) {
  if (!ffqBanqiAdmits(accountUser)) {
    return { ok: false, error: 'ffq_banqi_disabled' } as const;
  }
  if (engine && !isFFQBanqiLadderEngineId(engine.engineId))
    return { ok: false, error: 'invalid_engine' } as const;
  if (engine && !ffqBanqiEngineAvailable(engine.engineId))
    return { ok: false, error: 'ffq_banqi_engine_disabled' } as const;
  return createTenantLiveRoom(
    ffqBanqiTenant,
    {
      rooms: ffqBanqiRooms,
      isRoomIdTaken: (id) => variantTenantRoomIdTaken(id, ffqBanqiTenant.kind),
      appendRoomEvent: persistence.appendRoomEvent,
      isPersistenceEnabled: persistence.isInitialized,
      recordPersistenceError: (id, seq, type, err) =>
        recordTenantPersistenceError(ffqBanqiTenant, id, seq, type, err),
    },
    // Rated in its own pool since 2026-12-12. A bot game is never rated; a game
    // between people only when asked for, through the route's rated gate.
    { timeControl, creatorPreference, engine, rated: engine ? false : rated },
  );
}

export function getOrLoadFFQBanqiRoom(roomId: string) {
  return getOrLoadTenantRoom(ffqBanqiTenant, ffqBanqiRooms, roomId);
}

// Native engines and public bot profiles share the same factory. A rated
// request goes through the route's shared rated gate (PvP only, signed in, a
// rated pace).
const route = createTenantRoomsRoute<
  TenantCreateHttpContext & { accountUser: persistence.UserAccount | null },
  BanqiColor | 'random',
  BanqiColor
>({
  gameSpecId: FFQ_BANQI_SPEC_ID,
  errorPrefix: 'ffq_banqi',
  hasDisabledFlag: true,
  admits: ffqBanqiAdmits,
  preferredColors: ['red', 'black', 'random'],
  engine: {
    kind: 'seated',
    defaultEngineId: FFQ_BANQI_DEFAULT_ENGINE_ID,
    // A new game seats the current ladder only; a retired rung (#1331) is a 400.
    isEngineClientId: isFFQBanqiLadderEngineId,
    heldEngineError: (id) =>
      isFFQBanqiLadderEngineId(id) && !ffqBanqiEngineAvailable(id)
        ? 'ffq_banqi_engine_disabled'
        : undefined,
    seats: ['red', 'black'],
  },
  createRoom: (ctx, { timeControl, preferredColor, engine, rated }) =>
    createFFQBanqiRoom(ctx.accountUser, timeControl, preferredColor, engine, rated),
});

registerVariantTenant({
  kind: ffqBanqiTenant.kind,
  gameSpecId: ffqBanqiTenant.gameSpecId,
  roomIdPrefix: ffqBanqiTenant.roomIdPrefix,
  ownsSpecRouting: true,
  isEngineClientId: isFFQBanqiEngineClientId,
  engineDisplayName: (id) => ffqBanqiTenant.engine?.displayName(id) ?? null,
  replays: tenantReplayCheck(ffqBanqiTenant),
  errorPrefix: 'ffq_banqi',
  enabled: ffqBanqiEnabled,
  admitsConnection: ffqBanqiAdmits,
  rooms: ffqBanqiRooms as unknown as ReadonlyMap<string, TenantManagedRoom>,
  activeGameCount: () => countActiveTenantGames(ffqBanqiRooms.values(), ffqBanqiTenant),
  getOrLoadRoom: (id) => getOrLoadFFQBanqiRoom(id) as Promise<TenantManagedRoom | null>,
  attachWebSocket: async (ctx, socket, request, room) => {
    // Also guard direct attaches; the outer resolver gates before hydration.
    const account = await currentAccountUser(request);
    if (!ffqBanqiAdmits(account)) {
      socket.close(1008, 'game spec disabled');
      return;
    }
    await ffqBanqiWs.handleConnection(
      ctx,
      socket,
      request,
      room as unknown as Parameters<typeof ffqBanqiWs.handleConnection>[3],
    );
  },
  clearRuntimeTimers: (room) => clearTenantRuntimeTimers(room as unknown as FFQBanqiRuntimeRoom),
  pauseOnShutdown: (at) =>
    pauseTenantRoomsOnShutdown(ffqBanqiTenant, ffqBanqiRooms.values(), ffqBanqiWs.lifecycleCtx, at),
  clearRooms: () => ffqBanqiRooms.clear(),
  http: {
    matchesCreateRequest: isFFQBanqiRequest,
    handleCreate: async (ctx, request, response, body, accountUser) => {
      const account = accountUser ?? (await currentAccountUser(request));
      const gate = gateGameSpecRequest(body, account);
      if (gate.type === 'reject') {
        writeJson(response, gate.httpStatus, { error: gate.error });
        return;
      }
      if (!isFFQBanqiRequest(body)) {
        writeJson(response, 404, { error: 'unknown_game_spec' });
        return;
      }
      if ([body.gameSpecId, body.variant].some((id) => id != null && id !== FFQ_BANQI_SPEC_ID)) {
        writeJson(response, 404, { error: 'unknown_game_spec' });
        return;
      }
      const resolved = await resolveBotRoomRequest(response, {
        ...body,
        gameSpecId: FFQ_BANQI_SPEC_ID,
        // The FFQ route validates its own native tier selection below. The
        // shared bot resolver only selects the profile's default engine.
        ...(body.botId !== undefined ? { engineId: undefined } : {}),
      });
      if (!resolved) return;
      await route.handleCreate(
        { ...ctx, accountUser: account },
        response,
        {
          ...resolved,
          ...(body.botId !== undefined && body.engineId !== undefined
            ? { engineId: body.engineId }
            : {}),
        },
        account,
      );
    },
  },
  watch: {
    channelId: FFQ_BANQI_SPEC_ID,
    family: 'xiangqi',
    label: 'Fanfanqi',
    legacyVariants: [FFQ_BANQI_SPEC_ID],
  },
  get lobby() {
    if (!ffqBanqiAdmits(null)) return null;
    return {
      // Find opponent and live challenges, casual or rated, on the offered
      // presets only (no custom clocks).
      supportsRated: true,
      allowsTimeControl: (timeControl: RoomTimeControl) =>
        timeControl.daysPerMove === undefined && isAllowedFullTimeControl(timeControl),
      createRoom: async (timeControl: RoomTimeControl | undefined, rated?: boolean) => {
        const created = await createFFQBanqiRoom(null, timeControl, 'random', undefined, rated);
        if (!created.ok) throw new Error(`ffq_banqi_room_create_failed:${created.error}`);
        return { id: created.room.id, region: 'global' };
      },
    };
  },
  reviewRouteBase: '/ffq-banqi/game',
  export: ffqBanqiExport,
  // The share card stays closed (#1118); the profile games list draws the final
  // position. Its FEN is written from the masked observer view, so a tile still
  // face down at the end has neither a side nor a role.
  card: null,
  profileCard: tenantCardBinding(ffqBanqiTenant, {
    variant: 'ffq-banqi',
    analysis: null,
    fen: ffqBanqiStateToFen,
  }),
  ...tenantCorrespondenceBinding(
    { ...ffqBanqiTenant, enabled: ffqBanqiEnabled },
    {
      factoryContext: () => ({
        rooms: ffqBanqiRooms,
        isRoomIdTaken: (id) => variantTenantRoomIdTaken(id, ffqBanqiTenant.kind),
        appendRoomEvent: persistence.appendRoomEvent,
        isPersistenceEnabled: persistence.isInitialized,
        recordPersistenceError: (id, seq, type, err) =>
          recordTenantPersistenceError(ffqBanqiTenant, id, seq, type, err),
      }),
      getOrLoadRoom: getOrLoadFFQBanqiRoom,
      lifecycleCtx: ffqBanqiWs.lifecycleCtx,
      seatBoard: true,
    },
  ),
});
