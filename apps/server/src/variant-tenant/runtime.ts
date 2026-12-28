import { internalEngineTestFor, isInternalEngineTest } from '../internal-engine-test.js';
/**
 * Generic event-sourced live-room runtime over a VariantTenant.
 *
 * One implementation of the room event model, projection replay, clock
 * arithmetic, event-log validation, and the per-seat snapshot payload. The
 * tenant supplies rules, redaction policy, and color/spec identity; this
 * module never inspects variant state beyond the TenantGameStateLike slice
 * and never builds variant status objects (rules.finish / rules.abort do).
 *
 * Wire-parity contract: for a migrated tenant the snapshot payload and
 * per-seat client events must be deep-equal to its pre-migration stack —
 * pinned by that tenant's golden wire fixture (e.g.
 * dark-xiangqi-golden-wire.test.ts).
 */

import type { ClockPolicyKind, RoomPairing, RoomTimeControl } from '@mistboard/game';
import {
  clockPolicyKindFor,
  isAbortReason,
  isRetiredGameSpec,
  isRoomPairing,
  lagCreditForMove,
  lagQuotaAfterCredit,
  maybeGameSpecForId,
} from '@mistboard/game';
import { countDeployGatingRooms, resumablePveRoomPredicate } from '../deploy-gate.js';
import {
  firstPartyBotForEngine,
  firstPartyBotForId,
  type LiveSeatProfile,
  liveSeatEngineName,
  liveSeatProfileIdentity,
} from '../first-party-bots.js';
import { cachedSeatChampions } from '../persistence-leaderboards.js';
import { roomViewPolicy } from '../server-policy.js';
import {
  guardTenantReplay,
  noteReplayableTenantGame,
  noteUnreplayableTenantGame,
  UnreplayableTenantGameError,
} from './replay-guard.js';
import type {
  TenantClientEvent,
  TenantClockState,
  TenantEndReason,
  TenantGameStateLike,
  TenantGameStatus,
  TenantPauseReason,
  TenantProjection,
  TenantResumeReason,
  TenantRoomEvent,
  TenantRuntimeRoom,
  TenantSeat,
  TenantSnapshotClient,
  VariantTenant,
} from './tenant.js';
import {
  assertForfeitPolicy,
  forfeitWinnerOf,
  isTenantAdjudicationReason,
  isTenantGameOrigin,
  lastSeat,
  TENANT_SERVER_ONLY_EVENT_TYPES,
  tenantSeatMayAct,
  tenantTurnOrder,
} from './tenant.js';
import { tenantUndoFor } from './undo.js';

export type TenantRoomCreation<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string = string,
> =
  | { ok: true; room: TenantRuntimeRoom<Kind, C, M, State, Spec> }
  | { ok: false; error: 'disabled' };

export type TenantRoomHydration<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string = string,
> =
  | { ok: true; room: TenantRuntimeRoom<Kind, C, M, State, Spec> }
  | { ok: false; error: 'empty_event_log' | 'invalid_event_log' | 'unreplayable_event_log' };

export function isTenantRoomId(tenant: { roomIdPrefix: string }, roomId: string): boolean {
  return roomId.startsWith(tenant.roomIdPrefix);
}

export function createTenantClock<C extends string>(
  tenant: { colors: readonly C[] },
  initialMs: number,
  incrementMs: number,
): TenantClockState<C> {
  const remainingMs = {} as Record<C, number>;
  for (const color of [...tenant.colors].sort()) remainingMs[color] = initialMs;
  return {
    activeColor: null,
    incrementMs,
    initialMs,
    remainingMs,
    runningSince: null,
  };
}

export function nextTenantClockForMove<C extends string>(
  tenant: { colors: readonly C[]; armsClockOnFirstMove?: boolean },
  clock: TenantClockState<C> | undefined,
  at: number,
  movedColor: C,
  prevMoveNumber: number,
  nextStatus: TenantGameStatus<C>,
  policy: ClockPolicyKind = 'live',
  // The tenant's clockOwner answer for the state after the move; undefined
  // for a tenant without the hook, which keeps the turn-driven path below.
  nextOwner?: C | null,
  // The tenant's clockInterlude answer for the states before and after the move.
  interlude: { before: boolean; after: boolean } = { before: false, after: false },
  // The tenant's clockRunsFrom answer: when that owner's clock starts. Never
  // before `at`; absent means at once.
  ownerRunsFrom?: number,
  // The move event's lagCreditMs (#1411). Undefined charges exactly as before.
  lagCreditMs?: number,
): TenantClockState<C> | undefined {
  if (!clock) return clock;
  // Re-clamped against the cap, the quota and the elapsed time, so replaying a
  // stored credit gives back the same value and a forged one gains no more.
  const credit =
    lagCreditMs === undefined
      ? undefined
      : lagCreditForMove(clock, movedColor, at, lagCreditMs, policy);
  const charged = credit === undefined ? clock : withLagQuotaAfterCredit(clock, movedColor, credit);
  // The mover is charged up to `at - credit`; credit never exceeds the elapsed
  // time, so that is never before runningSince.
  const chargedAt = at - (credit ?? 0);
  if (nextOwner !== undefined) {
    const next = nextOwnerDrivenClock(
      tenant,
      charged,
      at,
      movedColor,
      prevMoveNumber,
      nextStatus,
      policy,
      nextOwner,
      !interlude.before,
      Math.max(at, ownerRunsFrom ?? at),
      chargedAt,
    );
    if (interlude.after) {
      return interlude.before ? next : { ...next, heldMs: next.remainingMs };
    }
    if (!interlude.before) return next;
    const { heldMs, ...rest } = next;
    return heldMs && nextStatus.type === 'playing' ? { ...rest, remainingMs: heldMs } : rest;
  }
  if (clock.activeColor === null && clock.runningSince === null) {
    const remainingMs = {
      ...clock.remainingMs,
      [movedColor]: clock.remainingMs[movedColor] + clock.incrementMs,
    };
    // Arms once the LAST seat has completed the first go-around. For two seats
    // that is the second mover.
    //
    // `prevMoveNumber === 1` is a two-seat proxy for "everyone has had a go",
    // and it is not one anywhere else. Mahjong counts a move per ACTION rather
    // than per turn (draw, discard, claim, pass), so no move-number threshold
    // marks the first go-around at all: the condition was never true and the
    // clock never started. A tenant whose clock should run from the opening
    // move says so instead.
    const armsNow = tenant.armsClockOnFirstMove
      ? prevMoveNumber === 0
      : movedColor === lastSeat(tenant) && prevMoveNumber === 1;
    if (armsNow && nextStatus.type === 'playing') {
      return { ...clock, activeColor: nextStatus.turn, remainingMs, runningSince: at };
    }
    return { ...clock, remainingMs };
  }
  if (clock.activeColor !== movedColor || clock.runningSince === null) return clock;
  const remaining = Math.max(0, tenantClockRemainingMs(clock, movedColor, chargedAt));
  const nextActiveColor = nextStatus.type === 'playing' ? nextStatus.turn : null;
  // A game-ending move keeps the spent value under both policies; the
  // days-per-move reset only matters when the mover will move again.
  const moverNextMs =
    nextStatus.type !== 'playing'
      ? remaining
      : policy === 'days-per-move'
        ? clock.initialMs
        : remaining + clock.incrementMs;
  return {
    ...charged,
    activeColor: nextActiveColor,
    remainingMs: {
      ...clock.remainingMs,
      [movedColor]: moverNextMs,
    },
    runningSince: nextActiveColor ? at : null,
  };
}

/**
 * Owner-driven clock: the seat on the clock is whoever the tenant says, and any
 * move settles the running seat's time.
 *
 * Paused is `activeColor: null` with `runningSince` set: nobody is charged
 * (remaining-time reads key on activeColor) and the clock still reads as
 * armed, so the chrome does not fall back to its pre-game shape mid-hand. The
 * increment lands when the running seat's own move hands the clock on, so a
 * turn made of several actions (draw, then discard) earns it once.
 *
 * `runsFrom` (at or after `at`) is when a new owner starts paying: a
 * `runningSince` in the future charges nothing until then (every
 * remaining-time read clamps the elapsed time at zero), which is how a seat
 * that cannot answer yet is kept off its own clock without a second event.
 */
function nextOwnerDrivenClock<C extends string>(
  tenant: { colors: readonly C[]; armsClockOnFirstMove?: boolean },
  clock: TenantClockState<C>,
  at: number,
  movedColor: C,
  prevMoveNumber: number,
  nextStatus: TenantGameStatus<C>,
  policy: ClockPolicyKind,
  nextOwner: C | null,
  earnsTime: boolean,
  runsFrom: number,
  // When the running seat stops paying: `at`, less any lag credit (#1411).
  chargedAt: number = at,
): TenantClockState<C> {
  const playing = nextStatus.type === 'playing';
  const owner = playing ? nextOwner : null;
  const ownerSince = owner === null ? at : runsFrom;
  if (clock.activeColor === null && clock.runningSince === null) {
    const remainingMs = {
      ...clock.remainingMs,
      [movedColor]: clock.remainingMs[movedColor] + clock.incrementMs,
    };
    const armsNow = tenant.armsClockOnFirstMove
      ? prevMoveNumber === 0
      : movedColor === lastSeat(tenant) && prevMoveNumber === 1;
    if (armsNow && playing) {
      return { ...clock, activeColor: owner, remainingMs, runningSince: ownerSince };
    }
    return { ...clock, remainingMs };
  }
  const remainingMs = { ...clock.remainingMs };
  const running = clock.activeColor;
  if (running !== null && clock.runningSince !== null) {
    const spent = Math.max(
      0,
      tenantClockRemainingMs(clock, running, running === movedColor ? chargedAt : at),
    );
    const handsOn = running === movedColor && owner !== running;
    remainingMs[running] =
      handsOn && playing && earnsTime
        ? policy === 'days-per-move'
          ? clock.initialMs
          : spent + clock.incrementMs
        : spent;
  }
  return {
    ...clock,
    activeColor: owner,
    remainingMs,
    runningSince: playing ? ownerSince : null,
  };
}

function withLagQuotaAfterCredit<C extends string>(
  clock: TenantClockState<C>,
  movedColor: C,
  credit: number,
): TenantClockState<C> {
  return { ...clock, lagQuotaMs: lagQuotaAfterCredit(clock, movedColor, credit) };
}

export function expireTenantClock<C extends string>(
  clock: TenantClockState<C> | undefined,
  at: number,
  color: C,
): TenantClockState<C> | undefined {
  if (!clock) return clock;
  return {
    ...clock,
    activeColor: null,
    remainingMs: {
      ...clock.remainingMs,
      [color]: Math.max(0, tenantClockRemainingMs(clock, color, at)),
    },
    runningSince: null,
  };
}

/** Resolve an expiry request only once it reaches the serialized event writer. */
export function tenantClockExpiryEventFor<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  projection: TenantProjection<C, State, Spec>,
  expiry: Extract<TenantRoomEvent<C, M, Spec>, { type: 'clock-expired' }>,
): TenantRoomEvent<C, M, Spec> | null {
  const clock = projection.clock;
  if (
    expiry.roomId !== projection.roomId ||
    projection.state.status.type !== 'playing' ||
    projection.paused ||
    !clock ||
    clock.activeColor !== expiry.color ||
    clock.runningSince === null ||
    expiry.at < clock.runningSince ||
    tenantClockRemainingMs(clock, expiry.color, expiry.at) > 0
  )
    return null;
  const move = tenant.rules.clockExpiryMove?.(projection.state, expiry.color, expiry.at);
  if (
    move != null &&
    tenantSeatMayAct(tenant, projection.state, expiry.color) &&
    tenant.rules.isLegalMove(projection.state, move)
  ) {
    return { type: 'move-played', at: expiry.at, roomId: expiry.roomId, color: expiry.color, move };
  }
  return { ...expiry, clock: expireTenantClock(clock, expiry.at, expiry.color)! };
}

export function freezeTenantClock<C extends string>(
  clock: TenantClockState<C> | undefined,
  at: number,
): TenantClockState<C> | undefined {
  if (!clock) return clock;
  if (clock.activeColor === null && clock.runningSince === null) return clock;
  const active = clock.activeColor;
  const remainingMs = { ...clock.remainingMs };
  if (active) remainingMs[active] = Math.max(0, tenantClockRemainingMs(clock, active, at));
  return {
    ...clock,
    activeColor: null,
    remainingMs,
    runningSince: null,
  };
}

export function tenantClockRemainingMs<C extends string>(
  clock: TenantClockState<C>,
  color: C,
  at: number,
): number {
  const remaining = clock.remainingMs[color];
  if (clock.activeColor !== color || clock.runningSince === null) return remaining;
  return Math.max(0, remaining - Math.max(0, at - clock.runningSince));
}

export function createTenantRuntimeRoom<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  roomId: string,
  options: {
    creatorPreference?: C | 'random';
    now?: number;
    internalEngineTest?: import('../internal-engine-test.js').InternalEngineTest;
    pveBotId?: string;
    engineBotIds?: Partial<Record<C, string>>;
    rated?: boolean;
    timeControl?: RoomTimeControl;
    lobbyMatch?: boolean;
    // How the two people were paired (#1229); the factory passes it for PvP only.
    pairing?: RoomPairing;
    // The creator named a seat (not Random); handed to rules.createSetup.
    sideChosen?: boolean;
  } = {},
): TenantRoomCreation<Kind, C, M, State, Spec> {
  // A tenant with more than two seats that has not said what a forfeit does
  // would hang the first room where a connection dropped. Fail on the first
  // room rather than discovering it mid-game.
  assertForfeitPolicy(tenant);
  if (!tenant.enabled()) return { ok: false, error: 'disabled' };
  // The backstop for a retired spec: every path that starts a game (rooms,
  // lobby matches, correspondence, rematches, bot-vs-bot) comes through here,
  // while a game in progress rehydrates through createTenantRuntimeRoomFromEvents
  // and is untouched. The routes answer 410 before they get this far.
  if (isRetiredGameSpec(tenant.gameSpecId)) return { ok: false, error: 'disabled' };

  const now = options.now ?? Date.now();
  const setup = tenant.rules.createSetup?.({
    timeControl: options.timeControl,
    ...(options.sideChosen ? { sideChosen: true } : {}),
  });
  const events: TenantRoomEvent<C, M, Spec>[] = [
    {
      type: 'room-created',
      at: now,
      roomId,
      gameSpecId: tenant.gameSpecId,
      ...(options.creatorPreference ? { creatorPreference: options.creatorPreference } : {}),
      ...(options.internalEngineTest ? { internalEngineTest: options.internalEngineTest } : {}),
      ...(options.pveBotId ? { pveBotId: options.pveBotId } : {}),
      ...(options.engineBotIds && Object.keys(options.engineBotIds).length > 0
        ? { engineBotIds: options.engineBotIds }
        : {}),
      ...(options.rated ? { rated: true } : {}),
      ...(options.timeControl ? { timeControl: options.timeControl } : {}),
      ...(setup !== undefined ? { setup } : {}),
      ...(options.lobbyMatch ? { lobbyMatch: true } : {}),
      ...(options.pairing ? { pairing: options.pairing } : {}),
    },
  ];
  if (options.timeControl) {
    events.push({
      type: 'clock-started',
      at: now,
      roomId,
      clock: createTenantClock(
        tenant,
        options.timeControl.initialMs,
        options.timeControl.incrementMs,
      ),
    });
  }
  const hydrated = createTenantRuntimeRoomFromEvents(tenant, events);
  if (!hydrated.ok) throw new Error(`failed to create ${tenant.kind} room: ${hydrated.error}`);
  return { ok: true, room: hydrated.room };
}

export function createTenantRuntimeRoomFromEvents<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  events: readonly TenantRoomEvent<C, M, Spec>[],
  replayed?: TenantProjection<C, State, Spec>,
): TenantRoomHydration<Kind, C, M, State, Spec> {
  if (events.length === 0) return { ok: false, error: 'empty_event_log' };
  if (!isTenantEventLog(tenant, events)) return { ok: false, error: 'invalid_event_log' };
  let projection: TenantProjection<C, State, Spec>;
  try {
    projection = replayed ?? replayTenantEvents(tenant, events);
  } catch (err) {
    // A log the current rules refuse (replay-guard.ts): the room is gone, not
    // a server fault, so hydration answers like any other unloadable log.
    if (err instanceof UnreplayableTenantGameError) {
      return { ok: false, error: 'unreplayable_event_log' };
    }
    throw err;
  }
  const first = events[0]!;
  const pveBotId = first.type === 'room-created' ? (first.pveBotId ?? null) : null;
  return {
    ok: true,
    room: {
      kind: tenant.kind,
      id: first.roomId,
      clients: new Set(),
      events: [...events],
      projection,
      gameSpecId: tenant.gameSpecId,
      rated: projection.rated,
      abortTimer: null,
      abortDeadline: null,
      abortPhase: null,
      clockTimer: null,
      forfeitTimer: null,
      actionTimer: null,
      forfeitDeadline: null,
      forfeitSeat: null,
      gameEndRecorded:
        projection.state.status.type === 'finished' || projection.state.status.type === 'aborted',
      pendingWrites: Promise.resolve(),
      seatTokens: {},
      rematch: { offers: {} },
      engineTimer: null,
      engineReservationId: null,
      engineReservationIds: {},
      engineBotIds: first.type === 'room-created' ? { ...first.engineBotIds } : {},
      pveBotId,
    },
  };
}

// Event types whose apply step has a REJECTION semantic: each guards on status
// or turn and returns the projection unchanged when it refuses. For these, an
// unchanged projection means "not part of the game" and the event must not be
// recorded. Everything else (and any type added later that this list does not
// know about) is appended unconditionally, so a new informational event cannot
// be silently dropped by an identity check it was never designed for.
const REJECTABLE_EVENT_TYPES = new Set([
  'move-played',
  'clock-started',
  'clock-expired',
  'seat-resigned',
  'game-aborted',
  'seat-forfeited',
  'game-adjudicated',
  'game-tournament-capped',
  'clock-paused',
  'clock-resumed',
  'draw-offered',
  'draw-declined',
  'draw-agreed',
]);

// After a declined draw offer, the offerer's own moves before it may offer
// again (#530). Lichess counts 20 plies, which is ten of your own moves.
export const DRAW_OFFER_COOLDOWN_MOVES = 10;

/**
 * Did the projection accept this event? Only meaningful for the types above.
 *
 * This exists because room.events and room.projection could disagree. The
 * projection drops an out-of-turn move; the event array kept it anyway, and the
 * event array is what the engine adapter replays into Fairy-Stockfish. On
 * 2026-09-03 a double-submitted move in a Fortress room made those two differ by
 * three plies, FSF searched a stale position, proposed a move illegal in the real
 * one, and the guard resigned the bot's seat.
 */
export function tenantEventWasAccepted<C extends string, M, Spec extends string>(
  before: unknown,
  after: unknown,
  event: TenantRoomEvent<C, M, Spec>,
): boolean {
  if (!REJECTABLE_EVENT_TYPES.has(event.type)) return true;
  return after !== before;
}

export function appendTenantRuntimeEvent<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  event: TenantRoomEvent<C, M, Spec>,
): number {
  // Apply BEFORE pushing: a rejected event is not part of the game and must not
  // enter room.events, which is the history the engine adapter replays.
  const next = applyTenantEvent(tenant, room.projection, event);
  if (!tenantEventWasAccepted(room.projection, next, event)) return -1;
  room.events.push(event);
  room.projection = next;
  return room.events.length - 1;
}

export function replayTenantEvents<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  events: readonly TenantRoomEvent<C, M, Spec>[],
): TenantProjection<C, State, Spec> {
  const first = events[0];
  const firstRoomId = first?.roomId ?? 'unknown-room';
  // Seed from the room-created event rather than from nothing.
  //
  // The seed used to be built with no arguments past the room id, which called
  // createInitialState with `setup` undefined on every replay, for every
  // tenant. Tenants whose setup is server-secret (a jieqi deal, a mahjong wall)
  // therefore dealt a whole throwaway game before the event carrying the real
  // one was applied a line later. Harmless where a tenant tolerates a missing
  // setup, fatal where it refuses one, and wasted work in both cases.
  // The replay boundary: a stored log the current rules refuse (a variant's
  // rules changed under an old game) becomes UnreplayableTenantGameError, which
  // every read surface treats as "no such game" (replay-guard.ts). The seed is
  // inside it too: a setup the current rules refuse (an 8-hand mahjong wall
  // after the match became 6) is the same kind of old game, and outside the
  // guard its throw 500'd the whole /watch feed.
  return guardTenantReplay(tenant.kind, first?.roomId, () => {
    const seed =
      first?.type === 'room-created'
        ? initialTenantProjection(
            tenant,
            first.roomId,
            first.timeControl,
            first.creatorPreference,
            first.rated === true,
            first.setup,
          )
        : initialTenantProjection(tenant, firstRoomId);
    return events.reduce((projection, event) => {
      const next = applyTenantEvent(tenant, projection, event);
      // Most kernels refuse an illegal move by returning the state they were
      // given, so an old log would replay "successfully" with moves missing and
      // never reach its end. The live path records legal moves only, so a stored
      // move the kernel refuses means the rules changed under the game. (A
      // projection handed back untouched is the stray double submit, not this.)
      if (event.type === 'move-played' && next !== projection && next.state === projection.state) {
        throw new Error(`stored move refused at move ${projection.state.moveNumber}`);
      }
      return next;
    }, seed);
  });
}

/**
 * Does this stored log still replay under the tenant's current rules? The
 * check list and picker surfaces run before they show a game
 * (VariantTenantRegistration.replays, replayable-games.ts). A log that fails
 * the schema check counts as not replayable too: no read surface can open it.
 */
export function tenantReplayCheck<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
): (events: readonly unknown[], roomId: string) => boolean {
  return (events, roomId) => {
    if (!isTenantEventLog(tenant, events, roomId)) {
      noteUnreplayableTenantGame(tenant.kind, roomId, new Error('invalid event log'));
      return false;
    }
    try {
      replayTenantEvents(tenant, events);
    } catch (err) {
      if (err instanceof UnreplayableTenantGameError) return false;
      throw err;
    }
    noteReplayableTenantGame(roomId);
    return true;
  };
}

/**
 * Finish a game whose loser is known. Throws when the tenant has no answer,
 * which assertForfeitPolicy makes unreachable by refusing to register such a
 * tenant at all. Belt and braces: the alternative is a silently hung room.
 */
function finishByForfeit<C extends string, State>(
  tenant: {
    kind: string;
    colors: readonly C[];
    oppositeColor(color: C): C;
    forfeitWinner?(color: C): C | null;
    rules: {
      finish(state: State, winner: C, reason: TenantEndReason): State;
      finishNoWinner?(state: State, reason: TenantEndReason): State;
    };
  },
  state: State,
  forfeiting: C,
  reason: TenantEndReason,
): State {
  const winner = forfeitWinnerOf(tenant, forfeiting);
  if (winner === null && tenant.rules.finishNoWinner) {
    // A table of four has no "other player" to hand the game to. The hand ends
    // with nobody winning, which is a real outcome here rather than an error.
    return tenant.rules.finishNoWinner(state, reason);
  }
  if (winner === null) {
    throw new Error(
      `tenant ${tenant.kind}: ${reason} by ${forfeiting} has no winner and no abort path`,
    );
  }
  return tenant.rules.finish(state, winner, reason);
}

export function applyTenantEvent<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  projection: TenantProjection<C, State, Spec>,
  event: TenantRoomEvent<C, M, Spec>,
): TenantProjection<C, State, Spec> {
  if (event.roomId !== projection.roomId) return projection;
  const status: TenantGameStatus<C> = projection.state.status;
  if (event.type === 'room-created') {
    return initialTenantProjection(
      tenant,
      event.roomId,
      event.timeControl,
      event.creatorPreference,
      event.rated === true,
      event.setup,
    );
  }
  if (event.type === 'seat-assigned') {
    return {
      ...projection,
      seats: {
        ...projection.seats,
        [event.seat]: event.clientId,
      },
    };
  }
  if (event.type === 'seat-vacated') {
    if (projection.seats[event.seat] !== event.clientId) return projection;
    const seats = { ...projection.seats };
    delete seats[event.seat];
    return { ...projection, seats };
  }
  if (event.type === 'clock-started') {
    if (status.type === 'finished' || status.type === 'aborted' || projection.clock)
      return projection;
    return { ...projection, clock: event.clock };
  }
  if (event.type === 'move-played') {
    if (status.type !== 'playing') return projection;
    // A paused game takes no moves: its clock is frozen, and a move landing on
    // a frozen clock would read it as not yet armed and never restart it.
    if (projection.paused) return projection;
    // Same predicate the live path uses, so a replayed claim is accepted by
    // exactly the states that accepted it live.
    if (!tenantSeatMayAct(tenant, projection.state, event.color)) return projection;
    const prevMoveNumber = projection.state.moveNumber;
    const nextState = tenant.rules.applyMove(projection.state, event.move);
    return {
      ...drawStateAfterMove(projection, event.color),
      clock:
        event.clock ??
        nextTenantClockForMove(
          tenant.firstMover
            ? { ...tenant, colors: tenantTurnOrder(tenant, projection.state) }
            : tenant,
          projection.clock,
          event.at,
          event.color,
          prevMoveNumber,
          nextState.status,
          clockPolicyKindFor(projection.timeControl),
          tenant.clockOwner ? tenant.clockOwner(nextState) : undefined,
          tenant.clockInterlude
            ? {
                before: tenant.clockInterlude(projection.state),
                after: tenant.clockInterlude(nextState),
              }
            : undefined,
          tenant.clockOwner && tenant.clockRunsFrom
            ? tenant.clockRunsFrom(nextState, event.at, projection.state)
            : undefined,
          event.lagCreditMs,
        ),
      state: nextState,
    };
  }
  // Taken back: the log keeps the row, the game does not have the move.
  if (event.type === 'move-undone') return projection;
  if (event.type === 'position-restored') {
    if (status.type !== 'playing' || projection.paused) return projection;
    return { ...projection, clock: event.clock ?? projection.clock };
  }
  if (event.type === 'clock-expired') {
    if (status.type !== 'playing') return projection;
    return {
      ...projection,
      clock: event.clock,
      state: finishByForfeit(tenant, projection.state, event.color, 'timeout'),
    };
  }
  if (event.type === 'seat-resigned') {
    if (status.type !== 'playing') return projection;
    return {
      ...projection,
      clock: event.clock ?? freezeTenantClock(projection.clock, event.at),
      state: finishByForfeit(tenant, projection.state, event.color, 'resignation'),
    };
  }
  if (event.type === 'game-aborted') {
    if (status.type !== 'playing') return projection;
    // The same window tenantAbortPhaseFor opens (lifecycle.ts): before either
    // seat's first move. A tenant counting from 0 (xiangqi mahjong) is at 0
    // here; `!== 1` refused its abort and left the room playing for good.
    if (projection.state.moveNumber >= 2) return projection;
    return {
      ...projection,
      clock: event.clock ?? freezeTenantClock(projection.clock, event.at),
      state: tenant.rules.abort(projection.state, event.reason),
    };
  }
  if (event.type === 'seat-forfeited') {
    if (status.type !== 'playing') return projection;
    return {
      ...projection,
      clock: event.clock ?? freezeTenantClock(projection.clock, event.at),
      state: finishByForfeit(tenant, projection.state, event.color, 'abandonment'),
    };
  }
  if (event.type === 'game-adjudicated') {
    if (status.type !== 'playing' || !tenant.rules.adjudicate) return projection;
    return {
      ...projection,
      clock: freezeTenantClock(projection.clock, event.at),
      state: tenant.rules.adjudicate(projection.state, event.winner, event.reason),
    };
  }
  if (event.type === 'game-tournament-capped') {
    if (status.type !== 'playing' || !tenant.rules.finishTournamentCap) return projection;
    const { paused: _paused, drawOffer: _offer, drawCooldown: _cooldown, ...rest } = projection;
    return {
      ...rest,
      clock: freezeTenantClock(projection.clock, event.at),
      state: tenant.rules.finishTournamentCap(projection.state),
    };
  }
  if (event.type === 'clock-paused') {
    if (status.type !== 'playing' || projection.paused || !projection.clock) return projection;
    return {
      ...projection,
      clock: event.clock,
      paused: { at: event.at, activeColor: event.activeColor },
    };
  }
  if (event.type === 'clock-resumed') {
    if (status.type !== 'playing' || !projection.paused) return projection;
    const { paused: _paused, ...rest } = projection;
    return { ...rest, clock: event.clock };
  }
  if (
    event.type === 'draw-offered' ||
    event.type === 'draw-declined' ||
    event.type === 'draw-agreed'
  ) {
    const finishDraw = tenant.rules.finishDraw;
    if (status.type !== 'playing' || projection.paused || !finishDraw) return projection;
    const pending = projection.drawOffer;
    const { drawOffer: _offer, ...rest } = projection;
    if (event.type === 'draw-offered') {
      if (pending) return projection;
      if ((projection.drawCooldown?.[event.color] ?? 0) > 0) return projection;
      return { ...projection, drawOffer: { from: event.color } };
    }
    // Answering takes an offer from the other side; your own is not yours to answer.
    if (!pending || pending.from === event.color) return projection;
    if (event.type === 'draw-declined') {
      return {
        ...rest,
        drawCooldown: { ...projection.drawCooldown, [pending.from]: DRAW_OFFER_COOLDOWN_MOVES },
      };
    }
    return {
      ...rest,
      clock: event.clock ?? freezeTenantClock(projection.clock, event.at),
      state: finishDraw(projection.state),
    };
  }
  return projection;
}

// The draw fields after `mover` plays: an offer from the other side lapses (a
// move is the answer), the mover's own offer stands, and the mover's cooldown
// counts down one. Fields with nothing in them are left off, so a game that
// never sees an offer keeps the projection shape it always had.
function drawStateAfterMove<
  C extends string,
  State extends TenantGameStateLike<C>,
  Spec extends string,
>(projection: TenantProjection<C, State, Spec>, mover: C): TenantProjection<C, State, Spec> {
  if (!projection.drawOffer && !projection.drawCooldown) return projection;
  const { drawOffer, drawCooldown, ...rest } = projection;
  const keptOffer = drawOffer?.from === mover ? drawOffer : undefined;
  const cooldown: Partial<Record<C, number>> = { ...drawCooldown };
  const left = (cooldown[mover] ?? 0) - 1;
  if (left > 0) cooldown[mover] = left;
  else delete cooldown[mover];
  return {
    ...rest,
    ...(keptOffer ? { drawOffer: keptOffer } : {}),
    ...(Object.keys(cooldown).length > 0 ? { drawCooldown: cooldown } : {}),
  };
}

/**
 * The pause a server stop appends to a live game, or null when there is
 * nothing to protect: a finished or already-paused game, an untimed one, or a
 * correspondence game (its days-scale deadline is durable and a restart costs
 * it nothing). The clock freezes at `at`; who was on move rides along because
 * the frozen clock drops it.
 */
export function tenantPauseEventFor<C extends string, M, Spec extends string>(
  projection: TenantProjection<C, TenantGameStateLike<C>, Spec>,
  at: number,
  reason: TenantPauseReason,
): Extract<TenantRoomEvent<C, M, Spec>, { type: 'clock-paused' }> | null {
  if (projection.state.status.type !== 'playing' || projection.paused) return null;
  const clock = projection.clock;
  if (!clock) return null;
  if (clockPolicyKindFor(projection.timeControl) === 'days-per-move') return null;
  const frozen = freezeTenantClock(clock, at);
  if (!frozen) return null;
  return {
    type: 'clock-paused',
    at,
    roomId: projection.roomId,
    reason,
    activeColor: clock.activeColor,
    clock: frozen,
  };
}

// The resume that restarts the clock of whoever was on move when it paused.
export function tenantResumeEventFor<C extends string, M, Spec extends string>(
  projection: TenantProjection<C, TenantGameStateLike<C>, Spec>,
  at: number,
  reason: TenantResumeReason,
): Extract<TenantRoomEvent<C, M, Spec>, { type: 'clock-resumed' }> | null {
  const paused = projection.paused;
  if (projection.state.status.type !== 'playing' || !paused || !projection.clock) return null;
  return {
    type: 'clock-resumed',
    at,
    roomId: projection.roomId,
    reason,
    clock: {
      ...projection.clock,
      activeColor: paused.activeColor,
      runningSince: paused.activeColor === null ? null : at,
    },
  };
}

// A server that died without running its shutdown (SIGKILL, a crash) leaves a
// live game with no pause, and the whole outage would land on the side to
// move. Found on hydration by the gap since the last event: past the threshold
// it is an outage, not a long think, and the game is paused at the last event.
// Same rule and threshold as the chess stack's applyOrphanRecoveryIfNeeded.
export function tenantOrphanPauseFor<C extends string, M, Spec extends string>(
  projection: TenantProjection<C, TenantGameStateLike<C>, Spec>,
  events: readonly TenantRoomEvent<C, M, Spec>[],
  now: number,
  orphanThresholdMs: number,
): Extract<TenantRoomEvent<C, M, Spec>, { type: 'clock-paused' }> | null {
  const last = events[events.length - 1];
  if (!last || now - last.at < orphanThresholdMs) return null;
  return tenantPauseEventFor<C, M, Spec>(projection, last.at + 1, 'orphaned');
}

// The full per-seat snapshot wire shape. Pinned per tenant by its golden wire
// fixture; key-set changes here are protocol changes for every tenant.
// The CORE per-seat snapshot shape every tenant shares. Variant-specific
// fields (DMX: mode/pveEngineId/rated/forfeitDeadline/rematch; Dark Xiangqi:
// none) come from tenant.wire.snapshotExtras and are spread on top — each
// tenant's full shape is pinned by its golden wire fixture.
export type TenantSnapshotPayload<C extends string, M, View, Spec extends string = string> = {
  type: 'snapshot';
  roomId: string;
  gameSpecId: Spec;
  serverAt: number;
  clients: number;
  seat: TenantSeat<C>;
  solo: boolean;
  abortDeadline: number | null;
  clock: TenantClockState<C> | undefined;
  paused?: true;
  connectedSeats: Record<C, boolean>;
  events: TenantClientEvent<C, M, Spec>[];
  seats: Partial<Record<C, string>>;
  // Public per-seat player names for room chrome: bot/engine display name for
  // engine seats, account displayName/handle for signed-in humans. Guests are
  // OMITTED (clients fall back to the seat label), never a placeholder.
  seatDisplayNames: Partial<Record<C, string>>;
  // Where each of those names links (see tenantSeatProfiles). Same omission
  // rule: a seat with no public page is absent, not null.
  seatProfiles: Partial<Record<C, LiveSeatProfile>>;
  state: View;
  timeControl: RoomTimeControl | undefined;
};

// Resolves the same names tenantParticipant persists, but for the LIVE wire
// (from the in-memory room, before any game record exists). Names are public
// info: every client, spectators included, receives the same map.
export function tenantSeatDisplayNames<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
): Partial<Record<C, string>> {
  const names: Partial<Record<C, string>> = {};
  for (const color of tenant.colors) {
    const clientId = room.projection.seats[color];
    if (clientId && tenant.engine?.isEngineClientId(clientId)) {
      const engine = tenant.engine;
      const internal = internalEngineTestFor(room.events);
      if (internal?.engineId === clientId) {
        names[color] = internal.displayName;
        continue;
      }
      names[color] = liveSeatEngineName(clientId, tenantBotIdForSeat(room, color), () =>
        engine.displayName(clientId),
      );
      continue;
    }
    const token = room.seatTokens[color];
    const name = token?.userDisplayName ?? token?.userHandle;
    if (name) names[color] = name;
  }
  return names;
}

// The linkable profile behind each seat, the companion to tenantSeatDisplayNames.
// It repeats that function's resolution order EXACTLY -- pveBotId first, then the
// engine's bot, then the seat token -- so the name a client renders and the page
// it links to can never come from different sources. A seat with no public page
// (a guest, or an engine with no first-party bot fronting it) is omitted.
export function tenantSeatProfiles<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
): Partial<Record<C, LiveSeatProfile>> {
  const profiles: Partial<Record<C, LiveSeatProfile>> = {};
  for (const color of tenant.colors) {
    const clientId = room.projection.seats[color];
    if (clientId && tenant.engine?.isEngineClientId(clientId)) {
      const botId = tenantBotIdForSeat(room, color);
      const bot = botId ? firstPartyBotForId(botId) : firstPartyBotForEngine(clientId);
      if (bot) profiles[color] = { botId: bot.id };
      continue;
    }
    const token = room.seatTokens[color];
    const handle = token?.userHandle;
    if (clientId && handle && token.userId) {
      profiles[color] = {
        ...liveSeatProfileIdentity(null, handle, null, token),
        champions: cachedSeatChampions(token.userId, handle),
      };
    }
  }
  return profiles;
}

// Project the recipient's durable delivery frontier. Keeping the clock and
// event prefix with the state prevents snapshots and reconnects leaking a
// private action that the live event channel is holding.
export function tenantVisibleRoom<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  client: TenantSnapshotClient<C>,
): TenantRuntimeRoom<Kind, C, M, State, Spec> {
  const count = tenant.visibility.clientEventCount?.(
    room.projection.state,
    room.events,
    client.seat,
  );
  if (count === undefined || count === room.events.length) return room;
  const events = room.events.slice(0, count);
  let projection = replayTenantEvents(tenant, events);
  // Presence and shutdown bookkeeping remain public while a move is held.
  // Re-derive pause/resume clocks from the visible projection so even their
  // stored clock anchors cannot expose a private action's timestamp/owner.
  for (const event of room.events.slice(count)) {
    if (event.type === 'move-played') continue;
    const visible =
      event.type === 'clock-paused'
        ? tenantPauseEventFor<C, M, Spec>(projection, event.at, event.reason)
        : event.type === 'clock-resumed'
          ? tenantResumeEventFor<C, M, Spec>(projection, event.at, event.reason)
          : event;
    if (!visible) continue;
    events.push(visible);
    projection = applyTenantEvent(tenant, projection, visible);
  }
  return { ...room, events, projection };
}

// The board half of a snapshot and the correspondence inbox card.
export function tenantSeatStateView<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  client: TenantSnapshotClient<C>,
): View {
  room = tenantVisibleRoom(tenant, room, client);
  // Board half of the finished-game reveal, paired with the event half in
  // tenantClientEvents. Both consult the same roomViewPolicy so a finished room
  // can never hand out a full move list beside an empty board, which is what a
  // one-sided change produces.
  const reveal = tenantRoomRevealsTruth(tenant, room, client);
  return reveal && tenant.visibility.truthView
    ? tenant.visibility.truthView(room.projection.state, room.events)
    : tenant.visibility.viewForClient(room.projection.state, client, room.events);
}

export function tenantSnapshotPayload<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  client: TenantSnapshotClient<C>,
): TenantSnapshotPayload<C, M, View, Spec> & Record<string, unknown> {
  room = tenantVisibleRoom(tenant, room, client);
  const state = tenantSeatStateView(tenant, room, client);
  return {
    type: 'snapshot' as const,
    roomId: room.id,
    gameSpecId: room.gameSpecId,
    serverAt: Date.now(),
    clients: room.clients.size,
    seat: client.seat,
    solo: client.solo,
    abortDeadline: room.abortDeadline,
    clock: room.projection.clock,
    connectedSeats: computeTenantConnectedSeats(tenant, room.clients, room.projection.seats),
    events: tenantEventsForClient(tenant, room, client),
    seats: room.projection.seats,
    seatDisplayNames: tenantSeatDisplayNames(tenant, room),
    seatProfiles: tenantSeatProfiles(tenant, room),
    state,
    timeControl: room.projection.timeControl,
    ...(room.projection.paused ? { paused: true } : {}),
    ...(client.seat !== 'spectator' && tenantUndoFor(tenant, room, client.seat)
      ? { canUndo: true }
      : {}),
    // A win after an undo earns no level badge, so the finish says nothing of one.
    ...(room.events.some(({ type }) => type === 'position-restored') ? { usedUndo: true } : {}),
    // Only on lobby rooms, so every invite room's wire (and golden fixture) is
    // unchanged. Tells the client there is no invite link to share.
    ...(tenantRoomIsLobbyMatch(room) ? { lobbyMatch: true } : {}),
    // A room fact for every tenant, so the header reads Rated on each of them.
    // It used to ride only in the snapshotExtras of the tenants that had rated
    // friend rooms first (xiangqi, fortress, duck, atomic, crazyhouse); jieqi,
    // banqi, jungle, flip jungle and Fog Xiangqi rated games, lobby-paired ones
    // included, showed "Casual". Only on rated rooms, so casual wire is unchanged.
    ...(room.rated ? { rated: true } : {}),
    // How the two people were paired (#1229): a room fact with no identity in
    // it, the same for every recipient. Only on rooms that have one, so bot and
    // older rooms' wire (and golden fixtures) are unchanged.
    ...(tenantRoomPairing(room) ? { pairing: tenantRoomPairing(room) } : {}),
    // PvP rematch offers (rematch.ts), for every tenant that rematches, only
    // once the game is over: a reload shows a pending offer, and a live room's
    // wire is unchanged. The flags say which seat offered, nothing else.
    ...(room.projection.state.status.type === 'finished' && tenantRoomOffersRematch(tenant, room)
      ? {
          rematch: {
            offers: tenantRematchOfferFlags(tenant, room),
            finalizedRoomId: room.rematch.finalizedRoomId ?? null,
          },
        }
      : {}),
    // A pending draw offer (#530): which seat offered, nothing else, and only
    // while the game is on, so every other room's wire is unchanged. The draw
    // events themselves never ship (TENANT_SERVER_ONLY_EVENT_TYPES).
    ...(room.projection.state.status.type === 'playing' && room.projection.drawOffer
      ? { drawOffer: { from: room.projection.drawOffer.from } }
      : {}),
    // The seat's own moves left before it may offer again, to that seat only.
    ...tenantDrawCooldownFor(room.projection, client.seat),
    // The plies at which a draw was offered, for the move list's "½?" mark
    // (lichess). Ply counts only, which every viewer already saw live; only
    // when there was an offer, so every other room's wire is unchanged.
    ...tenantDrawOfferPlies(room.events),
    ...(tenant.wire?.snapshotExtras?.(room, client) ?? {}),
  };
}

export function tenantDrawOfferPlies(events: readonly { type: string }[]): {
  drawOfferPlies?: number[];
} {
  const plies: number[] = [];
  let ply = 0;
  for (const event of events) {
    if (event.type === 'move-played') ply += 1;
    else if (event.type === 'draw-offered' && ply > 0 && plies.at(-1) !== ply) plies.push(ply);
  }
  return plies.length > 0 ? { drawOfferPlies: plies } : {};
}

function tenantDrawCooldownFor<C extends string>(
  projection: { drawCooldown?: Partial<Record<C, number>>; state: { status: { type: string } } },
  seat: TenantSeat<C>,
): { drawOfferCooldown?: number } {
  if (seat === 'spectator' || projection.state.status.type !== 'playing') return {};
  const left = projection.drawCooldown?.[seat] ?? 0;
  return left > 0 ? { drawOfferCooldown: left } : {};
}

/**
 * The viewer's own per-ply history for the HELLO frame (visibility.liveHistory),
 * so a reload of a LIVE room can step back through every ply. Empty unless
 * every gate holds:
 *   - the tenant implements liveHistory (hidden-info tenants whose clients
 *     cannot rebuild a live game from their redacted log; absence sends
 *     nothing),
 *   - the viewer is a COLOR seat (ws.ts calls this for a seat only after
 *     assignTenantSeat authenticated the seat token or account) or a spectator
 *     whom the visibility class lets see a live board at all: a 'dark' room's
 *     live spectator is shown nothing (roomViewPolicy), so it gets no history
 *     whatever the hook would return,
 *   - the room is still playing: a finished room reveals truth through the
 *     snapshot (and the client rebuilds from it), an aborted one has nothing
 *     to replay. A tenant that sets liveHistoryWhenFinished (its finished view
 *     cannot rebuild the game either) gets it for a finished room too.
 * Normally hello only: broadcastEventAppended builds a snapshot per
 * client per move, and the history is O(plies) views.
 * A tenant with a delivery frontier also includes it in atomic release frames.
 */
export function tenantLiveHistoryExtras<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  client: TenantSnapshotClient<C>,
): { liveHistory?: Array<{ ply: number; view: View }> } {
  room = tenantVisibleRoom(tenant, room, client);
  const liveHistory = tenant.visibility.liveHistory;
  if (!liveHistory) return {};
  const status = room.projection.state.status.type;
  const finishedToo = tenant.visibility.liveHistoryWhenFinished === true && status === 'finished';
  if (status !== 'playing' && !finishedToo) return {};
  const viewer = client.seat;
  if (viewer === 'spectator') {
    const spec = maybeGameSpecForId(tenant.gameSpecId);
    if (!spec) return {};
    if (roomViewPolicy(spec.visibility, finishedToo, 'spectator', spec.id) === 'nothing') return {};
  } else if (!tenant.colors.includes(viewer)) {
    return {};
  }
  const history = liveHistory(room.events, viewer);
  return history.length > 0 ? { liveHistory: history } : {};
}

/**
 * The generic liveHistory builder: replay the log through the tenant and ask
 * viewForClient, at ply 0 and after every move-played, for the view it would
 * have served this viewer then (the log cut at that event). Hidden-info safe by
 * construction: each entry is a view the same function already served, or
 * would have served, this viewer live; nothing is derived from a later ply.
 * legalMoves are dropped: a scrubbed board takes no input (touching it returns
 * to live, which carries the live legal moves), and they are bytes per ply.
 */
export function tenantPerPlyViews<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  events: readonly TenantRoomEvent<C, M, Spec>[],
  viewer: TenantSeat<C>,
): Array<{ ply: number; view: View }> {
  const created = events[0];
  if (created?.type !== 'room-created') return [];
  const client: TenantSnapshotClient<C> = { id: `ply-view-${viewer}`, seat: viewer, solo: false };
  const withoutLegalMoves = (view: View): View =>
    view && typeof view === 'object' && 'legalMoves' in view
      ? ({ ...view, legalMoves: [] } as View)
      : view;
  let projection = replayTenantEvents(tenant, [created]);
  const history = [
    {
      ply: 0,
      view: withoutLegalMoves(
        tenant.visibility.viewForClient(projection.state, client, events.slice(0, 1)),
      ),
    },
  ];
  for (const [index, event] of events.entries()) {
    if (index === 0) continue;
    projection = applyTenantEvent(tenant, projection, event);
    if (event.type !== 'move-played') continue;
    history.push({
      ply: history.length,
      view: withoutLegalMoves(
        tenant.visibility.viewForClient(projection.state, client, events.slice(0, index + 1)),
      ),
    });
  }
  return history;
}

/** Was this room made by a lobby match? Read off the durable room-created event. */
export function tenantRoomIsLobbyMatch(room: { events: readonly { type: string }[] }): boolean {
  const first = room.events[0] as { type: string; lobbyMatch?: unknown } | undefined;
  return first?.type === 'room-created' && first.lobbyMatch === true;
}

/**
 * How this room paired its two people (#1229), off the durable room-created
 * event. A value that is not a known pairing reads as none (the web reports
 * `unknown`); nothing is inferred from other fields.
 */
export function tenantRoomPairing(room: {
  events: readonly { type: string }[];
}): RoomPairing | undefined {
  const first = room.events[0] as { type: string; pairing?: unknown } | undefined;
  if (first?.type !== 'room-created') return undefined;
  return isRoomPairing(first.pairing) ? first.pairing : undefined;
}

/**
 * Does this room offer the mutual-confirm rematch (rematch.ts)? Every tenant
 * does by default. The exceptions are structural, so a new tenant inherits them:
 * a tenant that opts out (mahjong's table of four, correspondence-only dark
 * chess), a table of more than two (the rematch swaps two seats), a bot game
 * (the engine never offers: the web Rematch button opens a new bot room
 * instead), a correspondence room (#531), and a retired variant, which opens no
 * new rooms (createTenantRuntimeRoom), so its Rematch could only fail.
 */
export function tenantRoomOffersRematch<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
): boolean {
  if (tenant.rematch) return false;
  if (tenant.colors.length !== 2) return false;
  if (isRetiredGameSpec(tenant.gameSpecId)) return false;
  if (room.projection.timeControl?.daysPerMove !== undefined) return false;
  return tenantPveEngineId(tenant, room) === null;
}

export function tenantRematchOfferFlags<C extends string>(
  tenant: { colors: readonly C[] },
  room: { rematch: { offers: Partial<Record<C, unknown>> } },
): Record<C, boolean> {
  const flags = {} as Record<C, boolean>;
  for (const color of tenant.colors) flags[color] = room.rematch.offers[color] !== undefined;
  return flags;
}

// Every seat but the leaver learns the forfeit deadline, so the "you win in Ns"
// banner never leaks to the leaver itself.
//
// This asked oppositeColor for "the winner" until 2026-09-11, which is a
// question with no answer at a table of four, and mahjong's oppositeColor
// throws rather than inventing one. Asking instead who is NOT leaving gives the
// same answer for two seats and a correct one for four.
export function tenantForfeitDeadlineForClient<C extends string>(
  _tenant: unknown,
  room: { forfeitSeat: C | null; forfeitDeadline: number | null },
  client: { seat: TenantSeat<C> },
): number | null {
  if (room.forfeitSeat === null) return null;
  if (client.seat === 'spectator' || client.seat === room.forfeitSeat) return null;
  return room.forfeitDeadline;
}

export function tenantPveEngineId<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
): string | null {
  if (!tenant.engine) return null;
  for (const seat of tenant.colors) {
    const clientId = room.projection.seats[seat];
    if (tenant.engine.isEngineClientId(clientId)) return clientId ?? null;
  }
  return null;
}

export function tenantBotIdForSeat<C extends string>(
  room: { engineBotIds?: Partial<Record<C, string>>; pveBotId: string | null },
  seat: C,
): string | null {
  // A partial map must not lend the first bot's identity to the other seat.
  return (
    room.engineBotIds?.[seat] ??
    (Object.keys(room.engineBotIds ?? {}).length === 0 ? room.pveBotId : null)
  );
}

export function tenantRoomMode<C extends string>(
  tenant: { colors: readonly C[]; engine?: { isEngineClientId(id: string | undefined): boolean } },
  room: { projection: { seats: Partial<Record<C, string>> } },
): 'pvp' | 'pve' | 'eve' {
  const engines = tenant.colors.filter((seat) =>
    tenant.engine?.isEngineClientId(room.projection.seats[seat]),
  ).length;
  return engines === 0 ? 'pvp' : engines === tenant.colors.length ? 'eve' : 'pve';
}

export function tenantEventsForClient<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  client: TenantSnapshotClient<C>,
): TenantClientEvent<C, M, Spec>[] {
  room = tenantVisibleRoom(tenant, room, client);
  const out: TenantClientEvent<C, M, Spec>[] = [];
  // A finished game hands every client the whole log, unredacted. This is the
  // event half of the same matrix row that opens the board (see
  // docs-private/spectator-visibility-matrix.md); without it a spectator on a
  // finished fog room gets the truth board and an EMPTY move list, because
  // clientEventFor strips every move-played event the viewer did not own.
  //
  // Gated here rather than inside each tenant's clientEventFor because this is
  // the replay path: the whole log is rebuilt for a client on join and on
  // reconnect, so a rule applied only to the live broadcast would be silently
  // wrong exactly here. The runtime is also the layer holding canonical status,
  // which is what the decision has to read.
  const reveal = tenantRoomRevealsTruth(tenant, room, client);
  let ply = 0;
  for (const event of room.events) {
    if (TENANT_SERVER_ONLY_EVENT_TYPES.has(event.type)) continue;
    if (event.type === 'move-played') ply += 1;
    const visible = reveal
      ? ((event.type === 'move-played'
          ? { ...event, ply }
          : revealedNonMoveEvent(event)) as TenantClientEvent<C, M, Spec>)
      : tenant.visibility.clientEventFor(event, client.seat, ply, room.events);
    if (visible) out.push(visible);
  }
  return out;
}

// Revealing a finished game opens the MOVE LOG, not the server's bookkeeping.
// `room-created.setup` is the per-game deal: a crypto secret the tenants strip
// from every client event, and the one field a naive "send the raw log" reveal
// would leak by accident. It stays stripped, because the truth board already
// carries the identities it would have told you. Same information to a reader,
// one less internal field on the wire.
function revealedNonMoveEvent<C extends string, M, Spec extends string>(
  event: TenantRoomEvent<C, M, Spec>,
): TenantRoomEvent<C, M, Spec> {
  if (event.type !== 'room-created' || event.setup === undefined) return event;
  const redacted = { ...event };
  delete redacted.setup;
  return redacted;
}

function tenantRoomRevealsTruth<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  room: TenantRuntimeRoom<Kind, C, M, State, Spec>,
  client: TenantSnapshotClient<C>,
): boolean {
  if (internalEngineTestFor(room.events)) return false;
  const spec = maybeGameSpecForId(tenant.gameSpecId);
  if (!spec) return false;
  // A tenant reveals as a unit or not at all. Requiring truthView here is what
  // keeps the board and the event log in step: without it, a tenant that has
  // not implemented truthView would still get its events unredacted by the
  // policy above and serve a full move list beside a blank board.
  //
  // Perfect-information tenants are unaffected. They implement no truthView and
  // do not need one: viewForClient already returns everything and their
  // clientEventFor passes every event through, so the un-revealed path is
  // already full disclosure for them.
  if (!tenant.visibility.truthView) return false;
  return (
    roomViewPolicy(
      spec.visibility,
      room.projection.state.status.type === 'finished',
      client.seat === 'spectator' ? 'spectator' : 'player',
      spec.id,
    ) === 'truth'
  );
}

export function tenantPlyAtEventIndex(
  events: readonly { type: string }[],
  eventIndex: number,
): number {
  let ply = 0;
  for (let index = 0; index <= eventIndex && index < events.length; index += 1) {
    if (events[index]?.type === 'move-played') ply += 1;
  }
  return ply;
}

export function isTenantEventLog<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  events: readonly unknown[],
  roomId?: string,
): events is readonly TenantRoomEvent<C, M, Spec>[] {
  const firstRoomId = roomId ?? roomIdFromUnknownEvent(events[0]);
  if (!firstRoomId) return false;
  const [created, ...rest] = events;
  if (
    !isTenantEvent(tenant, created, firstRoomId) ||
    created.type !== 'room-created' ||
    !isAcceptedGameSpecId(tenant, created.gameSpecId) ||
    !isFiniteTimestamp(created.at)
  ) {
    return false;
  }
  return rest.every((event) => isTenantEvent(tenant, event, firstRoomId));
}

export function isTenantEvent<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  value: unknown,
  roomId?: string,
): value is TenantRoomEvent<C, M, Spec> {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Record<string, unknown>;
  if (typeof event.roomId !== 'string') return false;
  if (roomId !== undefined && event.roomId !== roomId) return false;
  if (!isFiniteTimestamp(event.at)) return false;
  if (event.type === 'room-created') {
    return (
      isAcceptedGameSpecId(tenant, event.gameSpecId) &&
      (event.creatorPreference === undefined ||
        event.creatorPreference === 'random' ||
        tenant.rules.isColor(event.creatorPreference)) &&
      (event.pveBotId === undefined || typeof event.pveBotId === 'string') &&
      (event.engineBotIds === undefined ||
        (typeof event.engineBotIds === 'object' &&
          event.engineBotIds !== null &&
          !Array.isArray(event.engineBotIds) &&
          Object.entries(event.engineBotIds).every(
            ([seat, bot]) =>
              tenant.rules.isColor(seat) && typeof bot === 'string' && bot.length > 0,
          ))) &&
      (event.internalEngineTest === undefined ||
        (tenant.gameSpecId === 'banqi' &&
          isInternalEngineTest(event.internalEngineTest) &&
          event.rated !== true &&
          event.engineBotIds === undefined &&
          event.pveBotId === undefined)) &&
      (event.rated === undefined || typeof event.rated === 'boolean') &&
      (event.timeControl === undefined || isRoomTimeControl(event.timeControl)) &&
      (event.origin === undefined || isTenantGameOrigin(event.origin)) &&
      (event.lobbyMatch === undefined || typeof event.lobbyMatch === 'boolean') &&
      // Any string loads: a value this build does not know (one retired later)
      // must not strand a game, and tenantRoomPairing reads it as none.
      (event.pairing === undefined || typeof event.pairing === 'string')
    );
  }
  if (event.type === 'seat-assigned') {
    return typeof event.clientId === 'string' && tenant.rules.isColor(event.seat);
  }
  if (event.type === 'seat-vacated') {
    return (
      tenant.wire?.acceptsSeatVacated === true &&
      typeof event.clientId === 'string' &&
      tenant.rules.isColor(event.seat)
    );
  }
  if (event.type === 'clock-started') {
    return isTenantClockState(tenant, event.clock);
  }
  if (event.type === 'clock-expired') {
    return tenant.rules.isColor(event.color) && isTenantClockState(tenant, event.clock);
  }
  if (event.type === 'position-restored') {
    return (
      tenant.rules.undoAgainstBot === true &&
      tenant.rules.isColor(event.color) &&
      Number.isInteger(event.plies) &&
      (event.plies as number) > 0 &&
      (event.clock === undefined || isTenantClockState(tenant, event.clock))
    );
  }
  if (event.type === 'move-played' || event.type === 'move-undone') {
    return (
      (event.type === 'move-played' || tenant.rules.undoAgainstBot === true) &&
      tenant.rules.isColor(event.color) &&
      tenant.rules.isMove(event.move) &&
      (event.clock === undefined || isTenantClockState(tenant, event.clock))
    );
  }
  if (event.type === 'seat-resigned') {
    return (
      tenant.rules.isColor(event.color) &&
      (event.clock === undefined || isTenantClockState(tenant, event.clock))
    );
  }
  if (event.type === 'game-aborted') {
    return (
      isAbortReason(event.reason) &&
      (event.clock === undefined || isTenantClockState(tenant, event.clock))
    );
  }
  if (event.type === 'seat-forfeited') {
    return (
      tenant.rules.isColor(event.color) &&
      (event.clock === undefined || isTenantClockState(tenant, event.clock))
    );
  }
  if (event.type === 'game-adjudicated') {
    return (
      tenant.rules.adjudicate !== undefined &&
      (event.winner === null || tenant.rules.isColor(event.winner)) &&
      isTenantAdjudicationReason(event.reason)
    );
  }
  if (event.type === 'game-tournament-capped') {
    return tenant.rules.finishTournamentCap !== undefined;
  }
  if (event.type === 'clock-paused') {
    return (
      (event.reason === 'shutdown' || event.reason === 'orphaned') &&
      (event.activeColor === null || tenant.rules.isColor(event.activeColor)) &&
      isTenantClockState(tenant, event.clock)
    );
  }
  if (event.type === 'clock-resumed') {
    return (
      (event.reason === 'players-returned' || event.reason === 'grace-elapsed') &&
      isTenantClockState(tenant, event.clock)
    );
  }
  if (event.type === 'draw-offered' || event.type === 'draw-declined') {
    return tenant.rules.finishDraw !== undefined && tenant.rules.isColor(event.color);
  }
  if (event.type === 'draw-agreed') {
    return (
      tenant.rules.finishDraw !== undefined &&
      tenant.rules.isColor(event.color) &&
      (event.clock === undefined || isTenantClockState(tenant, event.clock))
    );
  }
  return false;
}

function initialTenantProjection<
  Kind extends string,
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  View,
  Spec extends string,
>(
  tenant: VariantTenant<Kind, C, M, State, View, Spec>,
  roomId: string,
  timeControl?: RoomTimeControl,
  creatorPreference?: C | 'random',
  rated = false,
  setup?: unknown,
): TenantProjection<C, State, Spec> {
  return {
    roomId,
    ...(creatorPreference ? { creatorPreference } : {}),
    gameSpecId: tenant.gameSpecId,
    rated,
    state: tenant.rules.createInitialState(roomId, setup),
    seats: {},
    ...(timeControl ? { timeControl } : {}),
  };
}

// Persisted room-created events may carry a pre-rename spec alias
// (wire.legacyGameSpecIds); everything the runtime writes is canonical.
function isAcceptedGameSpecId(
  tenant: { gameSpecId: string; wire?: { legacyGameSpecIds?: readonly string[] } },
  value: unknown,
): boolean {
  if (value === tenant.gameSpecId) return true;
  return typeof value === 'string' && (tenant.wire?.legacyGameSpecIds?.includes(value) ?? false);
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRoomTimeControl(value: unknown): value is RoomTimeControl {
  if (typeof value !== 'object' || value === null) return false;
  const timeControl = value as Partial<Record<keyof RoomTimeControl, unknown>>;
  return (
    typeof timeControl.initialMs === 'number' &&
    Number.isInteger(timeControl.initialMs) &&
    typeof timeControl.incrementMs === 'number' &&
    Number.isInteger(timeControl.incrementMs)
  );
}

export function isTenantClockState<C extends string>(
  tenant: { colors: readonly C[]; rules: { isColor(value: unknown): value is C } },
  value: unknown,
): value is TenantClockState<C> {
  if (typeof value !== 'object' || value === null) return false;
  const clock = value as Partial<TenantClockState<C>>;
  if (!(clock.activeColor === null || tenant.rules.isColor(clock.activeColor))) return false;
  if (typeof clock.initialMs !== 'number' || !Number.isFinite(clock.initialMs)) return false;
  if (typeof clock.incrementMs !== 'number' || !Number.isFinite(clock.incrementMs)) return false;
  if (!(typeof clock.runningSince === 'number' || clock.runningSince === null)) return false;
  if (typeof clock.remainingMs !== 'object' || clock.remainingMs === null) return false;
  const remaining = clock.remainingMs as Partial<Record<C, unknown>>;
  for (const color of tenant.colors) {
    const ms = remaining[color];
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return false;
  }
  return true;
}

// Live in-progress games in a tenant's room map, for the registration's
// activeGameCount binding. Correspondence (days-per-move) rooms are excluded on
// purpose: this count is the deploy drain gate, and a multi-week correspondence
// game must never pin it above zero (its deadline is durable via the sweeper,
// and a mid-deploy reconnect is invisible at days-per-move cadence).
//
// The predicate itself lives in deploy-gate.ts so this half of the gate and the
// chess map agree on what "live" means. They used to disagree: this side
// dropped correspondence and the chess side didn't, so a single chess
// correspondence room could block every deploy forever.
//
// Pass the tenant to stop counting its resumable PvE games (#559): a spec in
// RESUMABLE_PVE_GAME_SPECS whose room has an engine in a seat. Same predicate
// as the registry's census, so the gate and its explanation agree.
export function countActiveTenantGames(
  rooms: Iterable<{
    events?: readonly { at?: number }[];
    projection: {
      state: { status: { type: string } };
      timeControl?: RoomTimeControl;
      seats?: object;
    };
  }>,
  tenant?: Parameters<typeof resumablePveRoomPredicate>[0],
): number {
  return countDeployGatingRooms(
    rooms,
    Date.now(),
    tenant ? resumablePveRoomPredicate(tenant) : undefined,
  );
}

export function computeTenantConnectedSeats<C extends string>(
  tenant: {
    colors: readonly C[];
    engine?: { isEngineClientId(clientId: string | undefined): boolean };
  },
  clients: Iterable<{ seat: TenantSeat<C>; displaced: boolean }>,
  seats: Partial<Record<C, string>> = {},
): Record<C, boolean> {
  const connected = {} as Record<C, boolean>;
  for (const color of tenant.colors) connected[color] = false;
  for (const client of clients) {
    if (client.displaced) continue;
    if (client.seat !== 'spectator') connected[client.seat as C] = true;
  }
  // PvE: the engine seat holds no WS client but is always present — show it as
  // connected so the human doesn't see the engine as "offline".
  if (tenant.engine) {
    for (const seat of tenant.colors) {
      if (tenant.engine.isEngineClientId(seats[seat])) connected[seat] = true;
    }
  }
  return connected;
}

function roomIdFromUnknownEvent(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const roomId = (value as Record<string, unknown>).roomId;
  return typeof roomId === 'string' ? roomId : undefined;
}
