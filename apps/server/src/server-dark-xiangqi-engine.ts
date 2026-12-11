/**
 * Server-side engine-move loop for full Dark Xiangqi PvE.
 *
 * Mirrors the DMX loop: build a redacted 9x10 EngineTurnRequest, ask the
 * internal engine worker, then append the returned move through the normal
 * tenant event path so clients, clocks, persistence, and lifecycle timers stay
 * on the same code path as human moves.
 */

import {
  type EngineTurnResponse,
  getLegalMoves as getXiangqiLegalMoves,
  type XiangqiColor,
} from '@mistboard/game';
import type { DarkXiangqiEvent } from './dark-xiangqi-runtime.js';
import { sendEngineAlertNotification } from './engine-alert-email.js';
import {
  classifyKnownEngineFailure,
  isTimeoutish,
  type KnownEngineFailure,
  knownEngineFailureOf,
} from './engine-known-failures.js';
import {
  buildEngineDecisionRecord,
  reportEngineMoveOk,
  reportObservedFallback,
} from './engine-move-guard.js';
import { buildXiangqiEngineTurnRequest } from './engine-protocol/build-xiangqi.js';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { isDarkXiangqiEngineClientId, loadEngine } from './engines/registry.js';
import { engineCounters, logger } from './obs.js';
import type { DarkXiangqiLiveRoom } from './server-dark-xiangqi-types.js';
import {
  liveEngineReservationForSeat,
  requestLiveEngineTurnWithRenewal,
} from './server-live-engine-reservations.js';
import { queueEngineDecision } from './variant-tenant/engine-decisions.js';
import { tenantClockRemainingMs } from './variant-tenant/runtime.js';

const ENGINE_SECRET = process.env.MISTBOARD_ENGINE_SECRET ?? 'mistboard-dev-engine-secret';
const DEFAULT_TIMEOUT_MS = 60_000;
const BUDGET_SAFETY_MS = 1_500;
const PROCESS_OVERHEAD_MS = 1_500;
const CLOCK_GRACE_MS = 2_000;
const MAX_TIMEOUT_MS = 60_000;

export type DarkXiangqiEngineContext = {
  appendEvent(room: DarkXiangqiLiveRoom, event: DarkXiangqiEvent): Promise<number>;
  broadcastEventAppended(room: DarkXiangqiLiveRoom, event: DarkXiangqiEvent, seq: number): void;
  now?(): number;
};

export function darkXiangqiEngineSeatFor(room: DarkXiangqiLiveRoom): XiangqiColor | null {
  for (const seat of ['red', 'black'] as const) {
    if (isDarkXiangqiEngineClientId(room.projection.seats[seat])) return seat;
  }
  return null;
}

function bothSeatsFilled(room: DarkXiangqiLiveRoom): boolean {
  return Boolean(room.projection.seats.red && room.projection.seats.black);
}

function engineToMove(room: DarkXiangqiLiveRoom, seat: XiangqiColor): boolean {
  const status = room.projection.state.status;
  return status.type === 'playing' && status.turn === seat && bothSeatsFilled(room);
}

function movePly(room: DarkXiangqiLiveRoom): number {
  return room.events.reduce((n, e) => (e.type === 'move-played' ? n + 1 : n), 0);
}

const thinking = new WeakSet<DarkXiangqiLiveRoom>();

export function scheduleDarkXiangqiEngineMove(
  ctx: DarkXiangqiEngineContext,
  room: DarkXiangqiLiveRoom,
): void {
  if (room.engineTimer || thinking.has(room)) return;
  const seat = darkXiangqiEngineSeatFor(room);
  if (seat === null || !engineToMove(room, seat)) return;
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void playDarkXiangqiEngineMoveIfReady(ctx, room).catch((err) => {
      reportEngineTrouble({
        kind: 'dxq_engine_move_failure',
        variant: 'dark-xiangqi',
        effect: 'bot-stuck',
        roomId: room.id,
        error: engineErrorText(err),
      });
    });
  }, 0);
  room.engineTimer.unref();
}

function budgetFor(
  remainingMs: number | null,
  incrementMs: number,
  configuredMs: number,
): { computeBudgetMs: number; watchdogTimeoutMs: number } {
  if (remainingMs === null) {
    return { computeBudgetMs: configuredMs, watchdogTimeoutMs: configuredMs };
  }
  const usable = Math.max(0, remainingMs - BUDGET_SAFETY_MS);
  const perMove = Math.min(usable > 0 ? usable : 50, usable * 0.1 + incrementMs * 0.8 + 250);
  // Liveness bound only — NOT derived from the per-move allocation. Deriving
  // it from perMove + overhead conflated "slow" with "dead" and forfeited
  // seats with minutes still banked (dark-chess 12c8ff99, engine issue #11;
  // the same belief-explosion class hit fdx in July). The engine allocates
  // its own think time; the server bounds a true hang (MAX_TIMEOUT_MS) and
  // clock exhaustion — an engine that overspends flags on its clock instead.
  const watchdogTimeoutMs = Math.max(
    1,
    Math.min(MAX_TIMEOUT_MS, Math.ceil(Math.max(0, remainingMs) + CLOCK_GRACE_MS)),
  );
  return {
    computeBudgetMs: Math.max(1, Math.min(Math.ceil(perMove), watchdogTimeoutMs)),
    watchdogTimeoutMs,
  };
}

export async function playDarkXiangqiEngineMoveIfReady(
  ctx: DarkXiangqiEngineContext,
  room: DarkXiangqiLiveRoom,
): Promise<void> {
  if (thinking.has(room)) return;
  const seat = darkXiangqiEngineSeatFor(room);
  if (seat === null || !engineToMove(room, seat)) return;
  const engineId = room.projection.seats[seat]!;
  const engine = loadEngine(engineId);

  const now = ctx.now?.() ?? Date.now();
  const clock = room.projection.clock;
  const remainingMs = clock ? tenantClockRemainingMs(clock, seat, now) : null;
  const incrementMs = clock?.incrementMs ?? 0;
  if (remainingMs !== null && remainingMs <= 0) return;

  thinking.add(room);
  try {
    const ply = movePly(room);
    const request = buildXiangqiEngineTurnRequest({
      gameId: room.id,
      engineId,
      engineSecret: ENGINE_SECRET,
      engineColor: seat,
      state: room.projection.state,
      events: room.events,
      ply,
      clockRemainingMs: remainingMs,
      incrementMs,
    });
    const { computeBudgetMs, watchdogTimeoutMs } = budgetFor(
      remainingMs,
      incrementMs,
      engine.livePolicy?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );

    let response: EngineTurnResponse;
    const turnStartedAt = Date.now();
    try {
      response = await requestLiveEngineTurnWithRenewal({
        holder: liveEngineReservationForSeat(room, seat),
        request,
        budget: { computeBudgetMs, watchdogTimeoutMs },
        // Re-derive from the clock left now: an outage spends the engine's time.
        rebudget: () =>
          budgetFor(
            remainingMs === null ? null : Math.max(0, remainingMs - (Date.now() - turnStartedAt)),
            incrementMs,
            engine.livePolicy?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          ),
        stillNeeded: () => room.projection.state.status.type === 'playing' && movePly(room) === ply,
      });
    } catch (err) {
      if (movePly(room) !== ply) return;
      const error = (err as Error).message;
      // The worker names a known signature in its 500 body; a web-side transport
      // timeout on a fog turn is the same belief blow-up seen from this side.
      const knownFailure =
        knownEngineFailureOf(err) ??
        classifyKnownEngineFailure({
          gameSpecId: request.gameSpecId,
          timedOut: isTimeoutish(error),
        });
      if (knownFailure) {
        // Data, not a page (engine-known-failures.ts): the fallback counter would
        // fire the critical engine alert.
        engineCounters.recordKnownFailure(knownFailure);
        logger.warn(
          {
            kind: 'dxq_engine_request_failed',
            room_id: room.id,
            engine_id: engineId,
            error,
            known_failure: knownFailure,
          },
          'dxq engine request failed (known signature)',
        );
      } else {
        logger.error(
          { kind: 'dxq_engine_request_failed', room_id: room.id, engine_id: engineId, error },
          'dxq engine request failed',
        );
        engineCounters.recordMove(true);
      }
      await forfeitDarkXiangqiEngine(ctx, room, seat, error, knownFailure);
      return;
    }

    if (!engineToMove(room, seat) || movePly(room) !== ply) return;
    const legal = getXiangqiLegalMoves(room.projection.state);
    const chosen = legal.find((m) => m.from === response.move.from && m.to === response.move.to);
    if (!chosen) {
      // Request already supplies the seat's exact legal moves (`getXiangqiPlayerView`),
      // so an illegal move is always an engine or protocol defect. Fail closed by
      // forfeiting rather than silently playing `legal[0]`.
      const badUci = `${response.move.from}${response.move.to}`;
      reportObservedFallback(
        buildEngineDecisionRecord({
          variant: 'dark-xiangqi',
          roomId: room.id,
          engineId,
          engineVersion: 'internal',
          movetimeMs: computeBudgetMs,
          ply,
          toMove: seat,
          inCheck: false,
          history: [],
          legalUci: legal.map((m) => `${m.from}${m.to}`),
          attempts: [
            {
              attempt: 1,
              uci: badUci,
              error: null,
              reason: 'illegal-move',
            },
          ],
        }),
        'dxq_engine_illegal_move',
        'dxq engine returned an illegal move; forfeiting seat',
      );
      await forfeitDarkXiangqiEngine(ctx, room, seat, `illegal move: ${badUci}`);
      return;
    }
    reportEngineMoveOk();

    queueEngineDecision(room, {
      engineId,
      seat,
      ply,
      // What the SERVER allotted. The engine reports its own self-budget and the
      // time it actually spent inside `diagnostics`; the gap between the three is
      // the whole question when a fog move looks too fast or too slow.
      computeBudgetMs,
      remainingMs,
      incrementMs,
      move: `${chosen.from}${chosen.to}`,
      requestedMove: `${response.move.from}${response.move.to}`,
      fallbackUsed: false,
      legalCount: legal.length,
      // Opaque per-engine telemetry (belief size, iterations, elapsed, decision
      // source, leaf evaluator). Free-form by protocol contract, stored as-is.
      diagnostics: response.diagnostics ?? null,
    });

    const event: DarkXiangqiEvent = {
      type: 'move-played',
      at: Date.now(),
      roomId: room.id,
      color: seat,
      move: chosen,
    };
    const seq = await ctx.appendEvent(room, event);
    ctx.broadcastEventAppended(room, event, seq);
  } finally {
    thinking.delete(room);
  }
}

async function forfeitDarkXiangqiEngine(
  ctx: DarkXiangqiEngineContext,
  room: DarkXiangqiLiveRoom,
  seat: XiangqiColor,
  reason?: string,
  knownFailure: KnownEngineFailure | null = null,
): Promise<void> {
  if (room.projection.state.status.type !== 'playing') return;
  const event: DarkXiangqiEvent = {
    type: 'seat-forfeited',
    at: Date.now(),
    roomId: room.id,
    color: seat,
  };
  try {
    const seq = await ctx.appendEvent(room, event);
    ctx.broadcastEventAppended(room, event, seq);
    // Page, don't just count: the forfeit's cause was previously only
    // reconstructible by joining adjacent log lines by timestamp. A known
    // signature is the exception: logged with its tag, counted by the caller.
    const logForfeit = knownFailure ? logger.warn : logger.error;
    logForfeit.call(
      logger,
      {
        kind: 'engine_seat_forfeited',
        variant: 'dark-xiangqi',
        room_id: room.id,
        color: seat,
        reason: reason ?? null,
        known_failure: knownFailure,
      },
      'engine seat forfeited',
    );
    if (knownFailure) return;
    void sendEngineAlertNotification({
      severity: 'critical',
      alert_kind: 'engine_seat_forfeited',
      variant: 'dark-xiangqi',
      room_id: room.id,
      color: seat,
      reason: reason ?? undefined,
    }).catch(() => {});
  } catch (err) {
    reportEngineTrouble({
      kind: 'dxq_engine_forfeit_failed',
      variant: 'dark-xiangqi',
      effect: 'bot-stuck',
      roomId: room.id,
      error: engineErrorText(err),
    });
  }
}
