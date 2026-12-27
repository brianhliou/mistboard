/**
 * Generic WebSocket live-room runtime over a VariantTenant.
 *
 * createTenantWsRuntime(tenant) binds the event writer, lifecycle timers,
 * broadcast fan-out, and connection/message handling into one per-tenant
 * bundle (the callback-injection init pattern: the writer re-arms lifecycle
 * timers after every append, and the timers append through the writer).
 * Adapters instantiate the bundle once at module scope and re-export the
 * bound functions under their existing per-variant names.
 *
 * Per-seat redaction on the wire happens in exactly two places, both tenant
 * hooks: visibility.clientEventFor for event-appended deltas and
 * visibility.viewForClient inside the snapshot payload. Terminal positions
 * fall back to full snapshots so endgame reveals stay tenant policy.
 */

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { clockPolicyKindFor, lagCreditForMove } from '@mistboard/game';
import type { WebSocket } from 'ws';
import { currentAccountUser } from '../account-session.js';
import { logger, wsCounters } from '../obs.js';
import { mayPlayVariant } from '../persistence.js';
import { refreshSeatChampions } from '../persistence-leaderboards.js';
import { ratedSeatPairsTwoExcluded } from '../rated-stats-excluded.js';
import {
  adminDebugTokenFromProtocolHeader,
  canObserveRoom,
  isAdminDebugToken,
  isProductionLikeRuntime,
  parseNetworkClientId,
  recordMessageTimestamp,
  seatTokenFromProtocolHeader,
} from '../server-policy.js';
import {
  isKnownClientMessageType,
  parseClientMessage,
  socketClosedDuringJoin,
} from '../server-ws-messages.js';
import { rememberExcludedDevice } from '../stats-excluded-device.js';
import { guardClientMessage, WS_INTERNAL_ERROR_FRAME } from '../ws-message-guard.js';
import {
  appendTenantEvent,
  appendTenantSeatAssigned,
  recordTenantPersistenceError,
  type TenantEventWriterContext,
  TenantRoomResyncedError,
  undoTenantMove,
} from './events.js';
import {
  clearTenantResumeTimer,
  clearTenantRuntimeTimers,
  resumeTenantRoom,
  scheduleTenantLifecycleTimers,
  type TenantLifecycleContext,
} from './lifecycle.js';
import { registerTenantPauseRecovery } from './pause-recovery.js';
import {
  cancelTenantRematch,
  declineTenantRematch,
  finalizeTenantRematchIfReady,
  maybeReplayTenantRematchRedirect,
  offerTenantRematch,
  type TenantRematchContext,
} from './rematch.js';
import { registeredTenantRematchContext } from './rematch-context.js';
import {
  expireTenantClock,
  type TenantSnapshotPayload,
  tenantClockRemainingMs,
  tenantLiveHistoryExtras,
  tenantPlyAtEventIndex,
  tenantRoomMode,
  tenantRoomOffersRematch,
  tenantSnapshotPayload,
} from './runtime.js';
import {
  assignTenantSeat,
  displaceOlderTenantSeatClients,
  rollbackTenantSeatAssignment,
} from './seat-session.js';
import type {
  TenantGameStateLike,
  TenantRoomEvent,
  TenantRuntimeRoom,
  TenantSeat,
  VariantTenant,
} from './tenant.js';
import { TENANT_SERVER_ONLY_EVENT_TYPES, tenantSeatMayAct } from './tenant.js';

// WebSocket close reason for a visitor with no seat at a live game whose class
// shows spectators nothing while it is played (room-chrome.ts reads it).
export const TENANT_LIVE_GAME_NO_SEAT_REASON = 'live game, no seat';

// The seat refusal a sign-in fixes in a correspondence room (seat-session.ts).
const CORRESPONDENCE_ACCOUNT_REASON = 'correspondence requires account';

export type TenantLiveClient<C extends string> = {
  debugRequested: false;
  displaced: boolean;
  id: string;
  messageTimestamps: number[];
  roomId: string;
  // A debug-authorized spectator (dev / admin token) joins full rooms with seat
  // 'spectator'; handleMessage keeps them read-only. Normal players hold a color.
  seat: TenantSeat<C>;
  seatTokenHash?: string;
  socket: WebSocket;
  solo: false;
  userId?: string | null;
};

export type TenantLiveRoom<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string = string,
> = Omit<TenantRuntimeRoom<Kind, C, M, State, Spec>, 'clients'> & {
  clients: Set<TenantLiveClient<C>>;
  // The shutdown lifecycle sets this before persisting the pause.
  stopping?: boolean;
};

export type TenantWebSocketContext = {
  wsMessageLimit: number;
  wsMessageWindowMs: number;
  // Latency-sample observability region tag; 'global' when omitted.
  defaultRoomRegion?: string;
};

export type TenantWsRuntime<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string = string,
> = {
  handleConnection(
    ctx: TenantWebSocketContext,
    socket: WebSocket,
    request: IncomingMessage,
    room: TenantLiveRoom<Kind, C, M, State, Spec>,
  ): Promise<void>;
  broadcastEventAppended(
    room: TenantLiveRoom<Kind, C, M, State, Spec>,
    event: TenantRoomEvent<C, M, Spec>,
    seq: number,
  ): void;
  broadcastSnapshot(room: TenantLiveRoom<Kind, C, M, State, Spec>): void;
  sendPayload(client: Pick<TenantLiveClient<C>, 'displaced' | 'socket'>, payload: unknown): void;
  scheduleLifecycleTimers(room: TenantLiveRoom<Kind, C, M, State, Spec>): void;
  transportSnapshotPayload(
    room: TenantLiveRoom<Kind, C, M, State, Spec>,
    client: TenantLiveClient<C>,
  ): TenantSnapshotPayload<C, M, View, Spec>;
  lifecycleCtx: TenantLifecycleContext<C, M, State, Spec, TenantLiveRoom<Kind, C, M, State, Spec>>;
};

/**
 * Abort is open to the side to move until every seat has moved once, unless
 * the tenant has none (userAbort: false: a player saw hidden information, its
 * deal, before moving, so an abort would be a free redeal).
 */
export function tenantSeatMayAbort<C extends string>(
  tenant: { userAbort?: false },
  state: { status: { type: string; turn?: C }; moveNumber: number },
  seat: C,
): boolean {
  if (tenant.userAbort === false) return false;
  const { status } = state;
  return status.type === 'playing' && state.moveNumber < 2 && status.turn === seat;
}

/** Resign opens where abort ends: after the first go-around, or from the start without abort. */
export function tenantSeatMayResign(
  tenant: { userAbort?: false },
  state: { status: { type: string }; moveNumber: number },
): boolean {
  if (state.status.type !== 'playing') return false;
  return state.moveNumber >= 2 || tenant.userAbort === false;
}

export function createTenantWsRuntime<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  options: {
    // PvE: invoked after connection joins and after every human move, with the
    // bundle's lifecycle ctx, so the engine's move flows through the same
    // append+broadcast path as a human move. No-op when omitted.
    scheduleEngineMove?: (
      ctx: TenantLifecycleContext<C, M, State, Spec, TenantLiveRoom<Kind, C, M, State, Spec>>,
      room: TenantLiveRoom<Kind, C, M, State, Spec>,
    ) => void;
  } = {},
): TenantWsRuntime<Kind, C, M, State, View, Spec> {
  type LiveRoom = TenantLiveRoom<Kind, C, M, State, Spec>;
  type LiveClient = TenantLiveClient<C>;

  // Rematch is on by default for every tenant (tenantRoomOffersRematch says
  // which rooms; tenant.rematch opts a tenant out), built from the registry so
  // no registration has to forward a context (rematch-context.ts).
  function rematchContextFor(
    room: LiveRoom,
  ): TenantRematchContext<Kind, C, M, State, Spec, LiveClient> | null {
    if (!tenantRoomOffersRematch(tenant, room)) return null;
    return registeredTenantRematchContext<Kind, C, M, State, Spec, LiveClient>(
      room.id,
      sendPayload,
    );
  }

  const eventWriterCtx: TenantEventWriterContext<Kind, C, M, State, Spec> = {
    // The room was rebuilt from the store after another process wrote to it:
    // every open seat gets the room as it now stands (a swept result included).
    onRoomResynced: (room) => broadcastSnapshot(room as LiveRoom),
    scheduleLifecycleTimers: (room) => scheduleLifecycleTimers(room as LiveRoom),
    scheduleEngineMove: (room) => scheduleEngineMove(room as LiveRoom),
  };

  const lifecycleCtx: TenantLifecycleContext<C, M, State, Spec, LiveRoom> = {
    appendEvent: (room, event) => appendTenantEvent(tenant, room, event, eventWriterCtx),
    broadcastEventAppended,
  };

  registerTenantPauseRecovery(tenant.kind, async (managedRoom, at, staleAfterMs) => {
    const room = managedRoom as unknown as LiveRoom;
    await room.pendingWrites;
    // The DB selection can race a reconnect, a move, or another shutdown.
    // Recheck canonical state and preserve an already-open reconnect grace.
    if (
      room.stopping ||
      !room.projection.paused ||
      room.projection.paused.at >= at - staleAfterMs ||
      room.projection.state.status.type !== 'playing' ||
      clockPolicyKindFor(room.projection.timeControl) === 'days-per-move' ||
      (room.resumeDeadline != null && room.resumeDeadline > at)
    )
      return false;
    clearTenantResumeTimer(room);
    await resumeTenantRoom(tenant, room, lifecycleCtx, at, 'grace-elapsed');
    return true;
  });

  function scheduleLifecycleTimers(room: LiveRoom): void {
    scheduleTenantLifecycleTimers(tenant, room, lifecycleCtx);
  }

  function scheduleEngineMove(room: LiveRoom): void {
    // A paused game takes no moves, and an engine move refused mid-think reads
    // to the engine loop as a failure it answers by resigning the bot's seat.
    // The resume event runs this again once the clock is back.
    if (room.projection.paused || tenantRoomMode(tenant, room) === 'eve') return;
    options.scheduleEngineMove?.(lifecycleCtx, room);
  }

  async function handleConnection(
    ctx: TenantWebSocketContext,
    socket: WebSocket,
    request: IncomingMessage,
    room: LiveRoom,
  ): Promise<void> {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    // A network id never names an engine, the chess stack's or this tenant's:
    // an engine seat is authorised by its id alone (see parseNetworkClientId).
    const requestedClientId = parseNetworkClientId(url.searchParams.get('client'));
    const clientId =
      requestedClientId && !tenant.engine?.isEngineClientId(requestedClientId)
        ? requestedClientId
        : randomUUID();
    // The browser's durable id; a guest seat is attributed to it at game end.
    const deviceId = parseClientId(url.searchParams.get('device'));
    const accountUser = await currentAccountUser(request);
    await refreshSeatChampions();
    rememberExcludedDevice(deviceId, accountUser);
    const seatToken = seatTokenFromProtocolHeader(request.headers['sec-websocket-protocol']);
    // Allowlist-gated variants (139) ask the grant table before handing out a
    // seat. Non-gated specs short-circuit to true without a query.
    const variantAccessGranted = await mayPlayVariant(accountUser, tenant.gameSpecId);
    // Two stats-excluded accounts never form a rated game; a counted account
    // skips the lookup.
    const ratedPairsTwoExcluded =
      room.rated && (await ratedSeatPairsTwoExcluded(accountUser, room.seatTokens));
    const assignSeat = () =>
      assignTenantSeat(
        tenant,
        room,
        clientId,
        seatToken,
        accountUser,
        deviceId,
        variantAccessGranted,
        ratedPairsTwoExcluded,
      );
    type SeatAssignment = Extract<ReturnType<typeof assignSeat>, { ok: true }>;
    // A refused seat closes the socket (or admits a spectator) and yields null.
    const seatOrRefuse = (): SeatAssignment | null => {
      const assignment = assignSeat();
      if (assignment.ok) return assignment;
      // Spectator admission on a full room, via two independent routes:
      //  - canObserveRoom: the spec hides nothing while live, or the game has
      //    finished, so anyone may watch. This is the same predicate Mistboard TV
      //    consults before broadcasting a live board, so the room URL and TV now
      //    agree instead of the room being blanket-closed. Fog and hidden-identity
      //    are refused here while live and open at completion.
      //  - isDebugViewAuthorized: dev runtime or an admin token, which also reaches
      //    rooms the policy refuses (dev /game-sheet spectates seeded corpus rooms).
      // Every other rejection reason (rated account gates, play lock) still
      // closes fail-closed.
      const policyObservable = canObserveRoom(
        room.projection.state.status.type === 'finished',
        tenant.gameSpecId,
      );
      const observable = policyObservable || isDebugViewAuthorized(request);
      if (assignment.reason === 'private room' && observable) {
        joinAsSpectator(ctx, socket, room, clientId, accountUser?.id ?? null);
        return null;
      }
      // A signed-out friend opening a correspondence invite whose other seat is
      // still empty: refused the seat only for want of an account. Where the
      // policy lets anyone watch, they watch the real board (the class's public
      // spectator view, never a seat's) with the refusal named on the hello, so
      // the room keeps its "Sign in to take your seat" notice beside the board.
      // Signing in and reconnecting takes the seat. The debug bypass does not
      // reach this branch: a sealed class keeps the plain refusal everywhere.
      if (assignment.reason === CORRESPONDENCE_ACCOUNT_REASON && policyObservable) {
        joinAsSpectator(ctx, socket, room, clientId, null, CORRESPONDENCE_ACCOUNT_REASON);
        return null;
      }
      // A full room whose class refuses live spectators (fog, concealed hands)
      // while the game is still being played. 'private room' read to the room
      // page as "this room is not active", which is false and sent the visitor
      // off to create an invite. The reason says only that the game is live and
      // this connection holds no seat: no board, no moves, no seat identities,
      // and no frame at all before the close. An aborted room keeps 'private
      // room', because "not active" is true for it.
      if (assignment.reason === 'private room' && room.projection.state.status.type === 'playing') {
        socket.close(1008, TENANT_LIVE_GAME_NO_SEAT_REASON);
        return null;
      }
      socket.close(1008, assignment.reason);
      return null;
    };
    let assignment = seatOrRefuse();
    if (!assignment) return;

    for (let attempt = 0; ; attempt += 1) {
      try {
        await appendTenantSeatAssigned(
          tenant,
          room,
          {
            event: {
              type: 'seat-assigned',
              at: Date.now(),
              roomId: room.id,
              clientId,
              seat: assignment.seat,
            },
            tokenState: assignment.tokenState,
          },
          eventWriterCtx,
        );
        break;
      } catch (err) {
        rollbackTenantSeatAssignment(room, assignment);
        // Another process had written to this room; the writer rebuilt it from
        // the store. Seat once more against that room (now possibly finished).
        // A second conflict closes: the client backs off rather than spinning.
        if (err instanceof TenantRoomResyncedError && attempt === 0) {
          assignment = seatOrRefuse();
          if (!assignment) return;
          continue;
        }
        recordTenantPersistenceError(
          tenant,
          room.id,
          room.events.length,
          'seat-assigned',
          err as Error,
        );
        socket.close(1011, 'persistence failure');
        return;
      }
    }

    // The socket can close during the awaits above (a reload mid-join): adding
    // it now would leave a dead client counted as a live seat until restart.
    if (socketClosedDuringJoin(socket)) {
      scheduleLifecycleTimers(room);
      broadcastSnapshot(room);
      return;
    }

    const client: LiveClient = {
      debugRequested: false,
      displaced: false,
      id: clientId,
      messageTimestamps: [],
      roomId: room.id,
      seat: assignment.seat,
      seatTokenHash: assignment.seatTokenHash,
      socket,
      solo: false,
      userId: accountUser?.id ?? null,
    };
    room.clients.add(client);
    room.seatsSeen = { ...room.seatsSeen, [assignment.seat]: true };
    displaceOlderTenantSeatClients(room, client);
    scheduleLifecycleTimers(room);

    sendPayload(client, {
      ...transportSnapshotPayload(room, client),
      type: 'hello',
      clientId: client.id,
      ...(assignment.seatToken ? { seatToken: assignment.seatToken } : {}),
      // The seat's own per-ply views, so a reload can step back through a live
      // hidden-info game. Hello only: it never rides a broadcast snapshot
      // (O(plies) views per client per move).
      ...tenantLiveHistoryExtras(tenant, room, client),
    });
    broadcastSnapshot(room);
    // PvE: once the human takes the empty seat, the engine (if it holds the
    // first-mover seat / the side to move) plays its move. No-op for PvP or
    // when it's the human's turn.
    scheduleEngineMove(room);
    // A player reconnecting after a rematch was finalized (while they were
    // offline) still gets routed to the new swapped-color room.
    const rematch = rematchContextFor(room);
    if (rematch) maybeReplayTenantRematchRedirect(rematch, room, client);

    socket.on('message', (raw) => {
      if (
        !recordMessageTimestamp(
          client.messageTimestamps,
          Date.now(),
          ctx.wsMessageLimit,
          ctx.wsMessageWindowMs,
        )
      ) {
        socket.close(1008, 'rate limit');
        return;
      }
      const text = raw.toString();
      void guardClientMessage(
        { runtime: tenant.kind, roomId: room.id, clientId: client.id, raw: text },
        () => handleMessage(ctx, room, client, text),
        () => sendPayload(client, WS_INTERNAL_ERROR_FRAME),
      );
    });

    socket.on('close', () => {
      room.clients.delete(client);
      if (!client.displaced) {
        scheduleLifecycleTimers(room);
        broadcastSnapshot(room);
      }
    });
  }

  // Read-only spectator admission for a debug-authorized viewer on a full room.
  // Deliberately skips everything a seated join does that mutates room state or
  // asserts a seat identity: no seat-assigned event (no token persisted), no
  // displacement (spectators don't own a seat, so they never displace each
  // other or a player), no engine scheduling, no rematch redirect replay. The
  // hello carries no seatToken. handleMessage enforces the read-only contract.
  function joinAsSpectator(
    ctx: TenantWebSocketContext,
    socket: WebSocket,
    room: LiveRoom,
    clientId: string,
    userId: string | null,
    // Why this spectator holds no seat when a sign-in would give it one; the
    // room page keeps its sign-in notice beside the board.
    seatRefusal?: typeof CORRESPONDENCE_ACCOUNT_REASON,
  ): void {
    const client: LiveClient = {
      debugRequested: false,
      displaced: false,
      id: clientId,
      messageTimestamps: [],
      roomId: room.id,
      seat: 'spectator',
      socket,
      solo: false,
      userId,
    };
    room.clients.add(client);

    sendPayload(client, {
      ...transportSnapshotPayload(room, client),
      type: 'hello',
      clientId: client.id,
      ...(seatRefusal ? { seatRefusal } : {}),
      // A live spectator's per-ply public views where the visibility class
      // shows spectators a board (hidden-identity: banqi, flip jungle); never
      // for a 'dark' room (tenantLiveHistoryExtras gates on roomViewPolicy).
      ...tenantLiveHistoryExtras(tenant, room, client),
    });
    // A spectator arriving doesn't change canonical state, but the connected-
    // client count did; keep observers' snapshots consistent.
    broadcastSnapshot(room);

    socket.on('message', (raw) => {
      if (
        !recordMessageTimestamp(
          client.messageTimestamps,
          Date.now(),
          ctx.wsMessageLimit,
          ctx.wsMessageWindowMs,
        )
      ) {
        socket.close(1008, 'rate limit');
        return;
      }
      const text = raw.toString();
      void guardClientMessage(
        { runtime: tenant.kind, roomId: room.id, clientId: client.id, raw: text },
        () => handleMessage(ctx, room, client, text),
        () => sendPayload(client, WS_INTERNAL_ERROR_FRAME),
      );
    });

    socket.on('close', () => {
      room.clients.delete(client);
      broadcastSnapshot(room);
    });
  }

  async function handleMessage(
    ctx: TenantWebSocketContext,
    room: LiveRoom,
    client: LiveClient,
    raw: string,
  ): Promise<void> {
    const message = parseClientMessage(raw);
    if (!message) {
      wsCounters.recordParseFailure();
      return;
    }
    if (!isKnownClientMessageType(message.type)) {
      wsCounters.recordUnknownMessage();
      logger.warn(
        {
          kind: 'ws_unknown_message',
          room_id: room.id,
          client_id: client.id,
          message_type: message.type,
        },
        'ws unknown message',
      );
      return;
    }
    if (message.type === 'ping') {
      sendPayload(client, {
        type: 'pong',
        at: typeof message.at === 'number' ? message.at : Date.now(),
        serverAt: Date.now(),
      });
      return;
    }
    if (message.type === 'latency-sample') {
      if (typeof message.rttMs === 'number' && Number.isFinite(message.rttMs)) {
        const rttMs = Math.max(0, Math.min(60_000, Math.round(message.rttMs)));
        wsCounters.recordLatencySample(ctx.defaultRoomRegion ?? 'global', rttMs);
      }
      return;
    }
    if (message.type === 'snapshot:request') {
      wsCounters.recordSnapshotRequest();
      sendPayload(client, transportSnapshotPayload(room, client));
      return;
    }
    // Read-only guard for debug spectators. Everything above (ping /
    // latency-sample / snapshot:request) is read-only; everything below appends
    // events or asserts a seat identity, so a spectator (no seat) stops here.
    // This is a correctness invariant, not polish: handleResign stamps
    // `color: seat` with no seat validation, so a spectator resign would
    // otherwise append `color:'spectator'` and corrupt the event log. After this
    // guard client.seat narrows to a real color; `seat` threads it downstream.
    if (client.displaced || client.seat === 'spectator') return;
    const seat: C = client.seat;
    if (message.type === 'resign') {
      await handleResign(room, client, seat);
      return;
    }
    if (message.type === 'abort') {
      await handleAbort(room, client, seat);
      return;
    }
    if (message.type === 'rematch:offer') {
      const rematch = rematchContextFor(room);
      if (!rematch) return;
      offerTenantRematch(tenant, rematch, room, client);
      await finalizeTenantRematchIfReady(tenant, rematch, room);
      return;
    }
    if (message.type === 'rematch:cancel') {
      const rematch = rematchContextFor(room);
      if (rematch) cancelTenantRematch(tenant, rematch, room, client);
      return;
    }
    if (message.type === 'rematch:decline') {
      const rematch = rematchContextFor(room);
      if (rematch) declineTenantRematch(tenant, rematch, room, client);
      return;
    }
    if (
      message.type === 'draw:offer' ||
      message.type === 'draw:accept' ||
      message.type === 'draw:decline'
    ) {
      await handleDraw(room, client, seat, message.type);
      return;
    }
    if (message.type === 'undo') {
      await handleUndo(room, client, seat);
      return;
    }
    if (message.type !== 'move') return;
    const move = tenant.rules.moveFromMessage(message);
    if (move === null) return;
    const status = room.projection.state.status;
    if (status.type !== 'playing') return;
    // Paused by a server stop: the clock is frozen until the players are back.
    if (room.projection.paused) {
      sendPayload(client, { type: 'error', reason: 'game_paused' });
      return;
    }
    // No moves until both seats are filled (a fresh room starts in `playing`, so
    // a seated player could otherwise move before the opponent/engine joined).
    for (const color of tenant.colors) {
      if (!room.projection.seats[color]) return;
    }
    // Network clients can only act for their own human seat. Engine seats
    // are server-owned, including clients using the retired delegation flag.
    if (
      message.browserBot === true ||
      tenant.engine?.isEngineClientId(client.id) ||
      tenant.engine?.isEngineClientId(room.projection.seats[seat]) ||
      room.projection.seats[seat] !== client.id
    )
      return;
    const mover = seat;
    if (!tenantSeatMayAct(tenant, room.projection.state, mover)) return;
    // A move that arrives after the mover's flag fell but before the clock
    // timer fired ends the game by expiry instead of landing the move (the
    // chess-stack rule; closes the timer race for every tenant). The guard is
    // synchronous so the un-expired common path keeps its microtask timing.
    const activeClock = room.projection.clock;
    const activeColor = activeClock?.activeColor ?? null;
    if (
      activeClock &&
      activeColor !== null &&
      tenantClockRemainingMs(activeClock, activeColor, Date.now()) <= 0
    ) {
      await expireActiveClock(room, client, activeClock, activeColor);
      return;
    }
    // State-dependent canonicalization (when the tenant defines it) resolves
    // the parsed move to the exact legal-move object to append — e.g.
    // a chess-family tenant re-attaches `promotion` from the legal-move list. It doubles
    // as the legality check: null rejects.
    const canonical = tenant.rules.canonicalMove
      ? tenant.rules.canonicalMove(room.projection.state, move, mover)
      : tenant.rules.isLegalMove(room.projection.state, move)
        ? move
        : null;
    if (canonical === null) {
      // A tenant may turn a rejection into a per-mover signal (a drop bounce).
      // Sent only to this client, so it never leaks to others.
      const rejection = tenant.wire?.rejectionFor?.(room.projection.state, move, mover);
      if (rejection) sendPayload(client, rejection);
      return;
    }
    const at = tenant.rules.moveEventAt?.(canonical, Date.now()) ?? Date.now();
    // Lag compensation (#1411): this path only takes human moves (engine seats
    // were refused above), so a reported round trip may be credited, capped.
    const lagCreditMs = lagCreditForMove(
      room.projection.clock,
      mover,
      at,
      message.lagMs,
      clockPolicyKindFor(room.projection.timeControl),
    );
    const event: TenantRoomEvent<C, M, Spec> = {
      type: 'move-played',
      at,
      roomId: room.id,
      color: mover,
      move: canonical,
      ...(lagCreditMs !== undefined ? { lagCreditMs } : {}),
    };
    let seq: number;
    try {
      seq = await appendTenantEvent(tenant, room, event, eventWriterCtx);
    } catch (err) {
      recordTenantPersistenceError(tenant, room.id, room.events.length, event.type, err as Error);
      client.socket.close(1011, 'persistence failure');
      return;
    }
    if (seq < 0) return; // A concurrent duplicate was rejected by the serialized writer.
    broadcastEventAppended(room, event, seq);
    // No engine scheduling here: the event writer already scheduled it. By now
    // its 0 ms timer has fired, so a second call started a second search of the
    // same position on every human move.
  }

  async function expireActiveClock(
    room: LiveRoom,
    client: LiveClient,
    clock: NonNullable<LiveRoom['projection']['clock']>,
    activeColor: C,
  ): Promise<void> {
    const now = Date.now();
    const expiredClock = expireTenantClock(clock, now, activeColor);
    if (!expiredClock) return;
    const event: TenantRoomEvent<C, M, Spec> = {
      type: 'clock-expired',
      at: now,
      roomId: room.id,
      color: activeColor,
      clock: expiredClock,
    };
    let seq: number;
    try {
      seq = await appendTenantEvent(tenant, room, event, eventWriterCtx);
    } catch (err) {
      recordTenantPersistenceError(tenant, room.id, room.events.length, event.type, err as Error);
      client.socket.close(1011, 'persistence failure');
      return;
    }
    // The writer may refuse a stale expiry (-1) or store a policy move in its
    // place (a declared Xiangqi Mahjong draw is discarded), so broadcast what
    // landed, never the request.
    if (seq < 0) return;
    const appended = room.events[seq];
    if (appended) broadcastEventAppended(room, appended, seq);
  }

  // `seat` is the caller's read-only-guarded color (never 'spectator').
  async function handleResign(room: LiveRoom, client: LiveClient, seat: C): Promise<void> {
    if (!tenantSeatMayResign(tenant, room.projection.state)) return;
    const event: TenantRoomEvent<C, M, Spec> = {
      type: 'seat-resigned',
      at: Date.now(),
      roomId: room.id,
      color: seat,
    };
    let seq: number;
    try {
      seq = await appendTenantEvent(tenant, room, event, eventWriterCtx);
    } catch (err) {
      recordTenantPersistenceError(tenant, room.id, room.events.length, event.type, err as Error);
      client.socket.close(1011, 'persistence failure');
      return;
    }
    broadcastEventAppended(room, event, seq);
  }

  // Draw offers (#530): PvP only, after both sides have moved (before that it is
  // an abort), with both seats taken by people. The reducer holds the rest (one
  // offer at a time, the decline cooldown, answering only the other side's
  // offer), so a replayed log is judged by the same rules. Offering while the
  // opponent's offer is pending is an accept.
  async function handleDraw(
    room: LiveRoom,
    client: LiveClient,
    seat: C,
    kind: 'draw:offer' | 'draw:accept' | 'draw:decline',
  ): Promise<void> {
    if (!tenant.rules.finishDraw) return;
    if (room.projection.state.status.type !== 'playing') return;
    if (room.projection.state.moveNumber < 2) return;
    for (const color of tenant.colors) {
      const clientId = room.projection.seats[color];
      if (!clientId || tenant.engine?.isEngineClientId(clientId)) return;
    }
    const pending = room.projection.drawOffer;
    const crossing = kind === 'draw:offer' && pending !== undefined && pending.from !== seat;
    const base = { at: Date.now(), roomId: room.id, color: seat };
    const event: TenantRoomEvent<C, M, Spec> =
      kind === 'draw:decline'
        ? { type: 'draw-declined', ...base }
        : kind === 'draw:accept' || crossing
          ? { type: 'draw-agreed', ...base }
          : { type: 'draw-offered', ...base };
    let seq: number;
    try {
      seq = await appendTenantEvent(tenant, room, event, eventWriterCtx);
    } catch (err) {
      recordTenantPersistenceError(tenant, room.id, room.events.length, event.type, err as Error);
      client.socket.close(1011, 'persistence failure');
      return;
    }
    if (seq < 0) return;
    broadcastEventAppended(room, event, seq);
  }

  // The game got shorter, which no appended event can say: everyone gets the room
  // whole, with the per-ply views a hidden-info board steps back through.
  async function handleUndo(room: LiveRoom, client: LiveClient, seat: C): Promise<void> {
    try {
      if (!(await undoTenantMove(tenant, room, seat, eventWriterCtx))) return;
    } catch (err) {
      recordTenantPersistenceError(
        tenant,
        room.id,
        room.events.length,
        'position-restored',
        err as Error,
      );
      client.socket.close(1011, 'persistence failure');
      return;
    }
    for (const viewer of room.clients) {
      if (viewer.displaced) continue;
      sendPayload(viewer, {
        ...transportSnapshotPayload(room, viewer),
        ...tenantLiveHistoryExtras(tenant, room, viewer),
      });
    }
  }

  // `seat` is the caller's read-only-guarded color (never 'spectator').
  async function handleAbort(room: LiveRoom, client: LiveClient, seat: C): Promise<void> {
    if (!tenantSeatMayAbort(tenant, room.projection.state, seat)) return;
    const event: TenantRoomEvent<C, M, Spec> = {
      type: 'game-aborted',
      at: Date.now(),
      roomId: room.id,
      reason: 'user-abort',
    };
    let seq: number;
    try {
      seq = await appendTenantEvent(tenant, room, event, eventWriterCtx);
    } catch (err) {
      recordTenantPersistenceError(tenant, room.id, room.events.length, event.type, err as Error);
      client.socket.close(1011, 'persistence failure');
      return;
    }
    broadcastEventAppended(room, event, seq);
  }

  function broadcastEventAppended(
    room: LiveRoom,
    event: TenantRoomEvent<C, M, Spec>,
    seq: number,
  ): void {
    for (const client of room.clients) {
      if (client.displaced) continue;
      const count = tenant.visibility.clientEventCount?.(
        room.projection.state,
        room.events,
        client.seat,
      );
      if (count !== undefined) {
        // Sending even an empty delta leaks the private event's arrival and
        // canonical seq. Release the ordered log and views together instead;
        // snapshots reset the socket client's sequence-gap detector.
        if (seq >= count && event.type === 'move-played') continue;
        const snapshot = transportSnapshotPayload(room, client);
        const clientEvent = TENANT_SERVER_ONLY_EVENT_TYPES.has(event.type)
          ? null
          : tenant.visibility.clientEventFor(
              event,
              client.seat,
              tenantPlyAtEventIndex(room.events, seq),
              room.events.slice(0, count),
            );
        sendPayload(client, {
          ...snapshot,
          ...tenantLiveHistoryExtras(tenant, room, client),
          ...(clientEvent ? { event: clientEvent } : {}),
        });
        continue;
      }
      if (room.projection.state.status.type !== 'playing') {
        sendPayload(client, transportSnapshotPayload(room, client));
        continue;
      }
      const snapshot = transportSnapshotPayload(room, client);
      const { events: _events, ...base } = snapshot;
      // Pause bookkeeping never reaches a client; the frame still carries the
      // snapshot, whose clock is what stops or restarts on screen.
      const clientEvent = TENANT_SERVER_ONLY_EVENT_TYPES.has(event.type)
        ? null
        : tenant.visibility.clientEventFor(
            event,
            client.seat,
            tenantPlyAtEventIndex(room.events, seq),
            room.events,
          );
      sendPayload(client, {
        ...base,
        type: 'event-appended',
        seq,
        ...(clientEvent ? { event: clientEvent } : {}),
      });
    }
  }

  function sendPayload(client: Pick<LiveClient, 'displaced' | 'socket'>, payload: unknown): void {
    if (client.displaced) return;
    try {
      client.socket.send(JSON.stringify(payload));
    } catch {
      /* socket closed */
    }
  }

  function broadcastSnapshot(room: LiveRoom): void {
    for (const client of room.clients) {
      if (client.displaced) continue;
      sendPayload(client, transportSnapshotPayload(room, client));
    }
  }

  function transportSnapshotPayload(room: LiveRoom, client: LiveClient) {
    return tenantSnapshotPayload(tenant, room, {
      id: client.id,
      seat: client.seat,
      solo: false,
    });
  }

  return {
    handleConnection,
    broadcastEventAppended,
    broadcastSnapshot,
    sendPayload,
    scheduleLifecycleTimers,
    transportSnapshotPayload,
    lifecycleCtx,
  };
}

export { clearTenantRuntimeTimers };

// The chess-stack client-id rule (shared with the dark-xiangqi handler it
// replaced): bounded length, URL/log-safe charset. Anything else falls back to
// a server-minted UUID exactly like a missing param.
function parseClientId(value: string | null): string | null {
  if (!value) return null;
  return /^[a-zA-Z0-9:_-]{8,80}$/.test(value) ? value : null;
}

// Mirrors isDebugViewAuthorized in server-ws-connection.ts: non-production
// runtimes always allow (dev /game-sheet spectates seeded corpus rooms);
// production requires a valid admin debug token in the WS subprotocol header.
// Gates the spectator fallback so production stays fail-closed for real users.
function isDebugViewAuthorized(request: IncomingMessage): boolean {
  if (!isProductionLikeRuntime()) return true;
  return isAdminDebugToken(
    adminDebugTokenFromProtocolHeader(request.headers['sec-websocket-protocol']),
  );
}
