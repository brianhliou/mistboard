/**
 * The bot seat at a xiangqi mahjong table.
 *
 * The bot is a pure function in @mistboard/game (xiangqi-mahjong-bot-search.ts) that
 * reads only its own player view, so it cannot see the opponent's tiles or the
 * walls. This module owns only WHEN it acts: on a short timer, so a human sees
 * a discard land before the table answers it.
 */

import type { XIANGQI_MAHJONG_SPEC_ID } from '@mistboard/game';
import {
  applyXmjMove,
  XMJ_SEATS,
  type XmjMove,
  type XmjRoomState,
  type XmjSeat,
  xmjAnswerAt,
  xmjBotAction,
  xmjClaimAnswerEarliestAt,
  xmjIsLegalMove,
  xmjSearchBotAction,
  xmjSeatMayAct,
  xmjViewFor,
} from '@mistboard/game';
import { turnAllowanceMs } from './engine-low-clock.js';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';
import { tenantClockRemainingMs } from './variant-tenant/runtime.js';
import type { TenantRuntimeRoom } from './variant-tenant/tenant.js';
import { xmjBotSearchWorker } from './xiangqi-mahjong-bot-search-worker.js';

/** The clientId the bot seat holds. Also what marks the seat as non-human. */
export const XMJ_BOT_CLIENT_ID = 'misty-xiangqi-mahjong';
/**
 * The public bot fronting the seat: the room's pveBotId when the create names
 * none. A bot id, never the engine id: the finished seat is stored under it,
 * and /bot/misty counts only its own id (migration 178 moved the rows stored
 * under the engine id before 2026-10-28).
 */
export const XMJ_BOT_ID = 'misty';
/** The id before the misty-<variant> rename; games stored under it still replay. */
const XMJ_LEGACY_BOT_CLIENT_ID = 'xiangqi-mahjong-bot';

export function isXmjBotClientId(clientId: string | undefined): boolean {
  return clientId === XMJ_BOT_CLIENT_ID || clientId === XMJ_LEGACY_BOT_CLIENT_ID;
}

/**
 * The wait before a discard, so a human sees the table settle first. The search
 * runs inside it (mean 12 ms, 94 ms at most over 758 decisions on the dev Mac,
 * 2026-12-26), so the wait is nearly all of what a move costs.
 */
export const XMJ_BOT_THINK_MS = 700;
/** The runtime fires a pending action this long after its deadline (lifecycle.ts). */
const RUNTIME_SETTLE_LAG_MS = 25;

/**
 * How long the bot waits before acting. As the claimant it answers when the
 * claim pause ends, at the moment the runtime would pass for a seat with
 * nothing to claim, so a bot's claim, its pass and its empty hand all settle
 * the window at the same time.
 *
 * On its own clock it waits no longer than the turn's share of that clock
 * (turnAllowanceMs, the rule every other bot's reply is held to), so the wait
 * shrinks as the clock runs down (#1485). The share never goes under one
 * cheapest move, which is longer than the search: the wait is read off the
 * clock alone, and never shows how hard the bot found its own hand.
 */
export function xmjBotDelayMs(
  state: XmjRoomState,
  now: number,
  clock: XmjBotClock | null = null,
): number {
  const earliest = xmjClaimAnswerEarliestAt(state);
  if (earliest !== null) return Math.max(0, earliest - now) + RUNTIME_SETTLE_LAG_MS;
  if (clock === null) return XMJ_BOT_THINK_MS;
  const shareMs = turnAllowanceMs({
    variant: 'xiangqi-mahjong',
    // A match keeps no ply count, so the bot saves for a long one throughout.
    ply: 0,
    legalCount: 0,
    ...clock,
  });
  return Math.round(Math.min(XMJ_BOT_THINK_MS, shareMs));
}

/** The bot's clock while it is the one running. */
export type XmjBotClock = { remainingMs: number; incrementMs: number; initialMs: number };

/** Null when the bot's wait costs it nothing: untimed, or the clock is not on it. */
function xmjBotClock(room: XmjRuntimeRoomForBots, seat: XmjSeat, now: number): XmjBotClock | null {
  const clock = room.projection.clock;
  if (!clock || clock.activeColor !== seat || room.projection.state.correspondence) return null;
  return {
    remainingMs: tenantClockRemainingMs(clock, seat, now),
    incrementMs: clock.incrementMs,
    initialMs: clock.initialMs,
  };
}

type XmjRuntimeRoomForBots = TenantRuntimeRoom<
  'xiangqi-mahjong',
  XmjSeat,
  XmjMove,
  XmjRoomState,
  typeof XIANGQI_MAHJONG_SPEC_ID
> & { stopping?: boolean };

function botSeats(room: XmjRuntimeRoomForBots): XmjSeat[] {
  return XMJ_SEATS.filter((seat) => room.projection.seats[seat] === XMJ_BOT_CLIENT_ID);
}

/** Synchronous search for offline fixtures/tests only; live rooms use the worker. */
export function xmjBotMove(
  state: XmjRoomState,
  seat: XmjSeat,
  now: number = Date.now(),
): XmjMove | null {
  if (state.status.type !== 'playing') return null;
  if (!xmjSeatMayAct(state, seat)) return null;
  const action = xmjSearchBotAction(xmjViewFor(state, seat), seat);
  if (action === null) return null;
  // An answer to a discard is dated to the end of the pause, as the runtime's
  // pass is, so the move log carries no timing the empty-handed pass lacks.
  const move = { ...action, by: seat, at: xmjAnswerAt(state, now) } as XmjMove;
  return xmjIsLegalMove(state, move) ? move : null;
}

/** The pre-search heuristic: Misty's move when a live search fails, so a game never stalls. */
export function xmjFallbackBotMove(
  state: XmjRoomState,
  seat: XmjSeat,
  now: number = Date.now(),
): XmjMove | null {
  if (!botMayAct(state, seat)) return null;
  const action = xmjBotAction(xmjViewFor(state, seat), seat);
  if (action === null) return null;
  const move = { ...action, by: seat, at: xmjAnswerAt(state, now) } as XmjMove;
  return xmjIsLegalMove(state, move) ? move : null;
}

/** Live decision path: project on the server, search off its event loop. */
export async function xmjBotMoveAsync(
  state: XmjRoomState,
  seat: XmjSeat,
  now: number = Date.now(),
): Promise<XmjMove | null> {
  if (!botMayAct(state, seat)) return null;
  const action = await xmjBotSearchWorker.search(xmjViewFor(state, seat), seat);
  if (action === null) return null;
  const move = { ...action, by: seat, at: xmjAnswerAt(state, now) } as XmjMove;
  return xmjIsLegalMove(state, move) ? move : null;
}

function botMayAct(state: XmjRoomState, seat: XmjSeat): boolean {
  if (state.status.type !== 'playing' || !xmjSeatMayAct(state, seat)) return false;
  const legal = xmjViewFor(state, seat).legal;
  return legal.nextHand || legal.pass || legal.selfDraw || legal.discard.length > 0;
}

// Re-scheduling, even for the same state object, invalidates an in-flight job.
const scheduledSearches = new WeakMap<XmjRuntimeRoomForBots, object>();

/** Schedule one redacted search and paced answer per room, re-armed after events. */
export function scheduleXmjBotMove(
  ctx: TenantLifecycleContext<XmjSeat, XmjMove, XmjRoomState, string, XmjRuntimeRoomForBots>,
  room: XmjRuntimeRoomForBots,
): void {
  if (room.engineTimer) clearTimeout(room.engineTimer);
  room.engineTimer = null;
  const ticket = {};
  scheduledSearches.set(room, ticket);
  if (room.stopping) return;
  const state = room.projection.state;
  const ready = botSeats(room).find((seat) => botMayAct(state, seat));
  if (!ready) return;

  const now = Date.now();
  const delay = xmjBotDelayMs(state, now, xmjBotClock(room, ready, now));
  // Search during the display pause. Catch immediately, including queue/startup
  // failures, so a rejection cannot go unhandled while the timer is waiting.
  const decision = xmjBotMoveAsync(state, ready).then(
    (move) => ({ move, error: null }),
    (error: Error) => ({ move: null, error }),
  );
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void (async () => {
      const result = await decision;
      if (scheduledSearches.get(room) !== ticket || room.projection.state !== state) return;
      if (room.projection.seats[ready] !== XMJ_BOT_CLIENT_ID || room.stopping) return;
      // A failed search (queue full, deadline, worker crash) must not stall the
      // game: Misty plays the heuristic move it played before search.
      if (result.error) {
        reportEngineTrouble({
          kind: 'xiangqi_mahjong_bot_search_fallback',
          variant: 'xiangqi-mahjong',
          effect: 'weaker-answer',
          roomId: room.id,
          detail: { seat: ready },
          error: engineErrorText(result.error),
        });
      }
      const chosen = result.error ? xmjFallbackBotMove(state, ready) : result.move;
      if (chosen === null) return;
      const move = { ...chosen, at: xmjAnswerAt(state, Date.now()) } as XmjMove;
      if (!xmjIsLegalMove(state, move)) return;
      const seq = await ctx.appendEvent(room, {
        type: 'move-played',
        at: Date.now(),
        roomId: room.id,
        color: ready,
        move,
      });
      const event = room.events[seq];
      if (event) ctx.broadcastEventAppended(room, event, seq);
    })().catch((err) => {
      reportEngineTrouble({
        kind: 'xiangqi_mahjong_bot_move_failure',
        variant: 'xiangqi-mahjong',
        effect: 'bot-stuck',
        roomId: room.id,
        detail: { seat: ready },
        error: engineErrorText(err),
      });
    });
  }, delay);
  room.engineTimer.unref();
}

/** Exported for tests: apply the bot's move directly, with no timer. */
export function playXmjBotMove(state: XmjRoomState, seat: XmjSeat): XmjRoomState {
  const move = xmjBotMove(state, seat);
  return move === null ? state : applyXmjMove(state, move);
}
