import { internalBanqiMoveProvider } from './banqi-internal-provider.js';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { internalEngineTestFor } from './internal-engine-test.js';
/**
 * Server-side MistyBanqi loop for Banqi (半棋) PvE.
 *
 * Tier-B: banqi is driven by our `banqi-engine` UCI subprocess (banqi-engine.ts), the
 * same shape as jieqi/xiangqi — NOT the hidden-info Misty engine-worker. Banqi has
 * hidden piece IDENTITIES, so we hand the engine a redacted current-position FEN built
 * by banqi-fen.ts from canonical state. Engine moves are injected through the same
 * append+broadcast path as human moves, so clocks, persistence, reconnect, and review
 * stay event-sourced.
 *
 * The engine SEAT is whichever projection.seats slot holds an engine clientId
 * (banqi-engine.ts owns the id set); no dedicated room field, so it survives hydration.
 * Mirrors server-jieqi-engine.ts.
 */

import { randomUUID } from 'node:crypto';
import {
  type BanqiGameState,
  type BanqiMove,
  type BanqiSeat,
  banqiNoProgressLimitOf,
  getBanqiForbiddenChaseMoves,
  getBanqiLegalMoves,
  isBanqiLegalMove,
} from '@mistboard/game';
import {
  BANQI_ENGINE_VERSION,
  banqiEngineTierFor,
  banqiLiveEngineMove,
  banqiNoiseSeed,
  isBanqiEngineClientId,
} from './banqi-engine.js';
import { banqiMoveToEngineUci, banqiStateToEngineFen, engineUciToBanqiMove } from './banqi-fen.js';
import { type BanqiProviderRequest, buildBanqiProviderRequest } from './banqi-provider-protocol.js';
import type { BanqiEvent, BanqiSpecId } from './banqi-runtime.js';
import { banqiTenant } from './banqi-tenant.js';
import {
  buildEngineDecisionRecord,
  reportEngineFallback,
  reportEngineMoveOk,
  resolveValidatedEngineMove,
} from './engine-move-guard.js';
import { createReplyTurn, replyPace, replyPacePayload } from './engine-reply-pacing.js';
import { liveBotMoveTime } from './engine-time-budget.js';
import { logger } from './obs.js';
import type { UciEval } from './uci-engine-harness.js';
import {
  buildLiveEngineDecisionPayload,
  queueEngineDecision,
  queueFailClosedEngineDecision,
} from './variant-tenant/engine-decisions.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';
import { replayTenantEvents, tenantClockRemainingMs } from './variant-tenant/runtime.js';
import type { TenantRoomEvent } from './variant-tenant/tenant.js';
import type { TenantLiveRoom } from './variant-tenant/ws.js';

const CLOCK_SAFETY_MS = 1_000;
const MIN_MOVETIME_MS = 50;

// Bounded retries before failing closed (see engine-move-guard.ts).
const ENGINE_MOVE_MAX_ATTEMPTS = 2;

type BanqiEngineRoom = TenantLiveRoom<'banqi', BanqiSeat, BanqiMove, BanqiGameState, BanqiSpecId>;
type BanqiEngineContext = TenantLifecycleContext<
  BanqiSeat,
  BanqiMove,
  BanqiGameState,
  BanqiSpecId,
  BanqiEngineRoom
>;

export function banqiEngineSeatFor(room: BanqiEngineRoom): BanqiSeat | null {
  for (const seat of ['red', 'black'] as const) {
    if (isBanqiEngineClientId(room.projection.seats[seat])) return seat;
  }
  return null;
}

function bothSeatsFilled(room: BanqiEngineRoom): boolean {
  return Boolean(room.projection.seats.red && room.projection.seats.black);
}

function engineToMove(room: BanqiEngineRoom, seat: BanqiSeat): boolean {
  const status = room.projection.state.status;
  // A paused room is not the engine's turn: a search that lands (or fails)
  // after the shutdown pause must neither move nor resign. The resume
  // reschedules the engine, which searches again on the restored room.
  if (room.projection.paused) return false;
  return status.type === 'playing' && status.turn === seat && bothSeatsFilled(room);
}

// Build the repetition WINDOW the engine needs to detect threefold from GAME history: the
// redacted FEN at the last irreversible move (capture/flip) plus the quiet plies since.
// `noProgressClock` counts exactly those quiet plies, so the last K move-played events are
// the window (a flip/capture would have reset the clock to 0); replaying the event prefix
// before them yields the window-start state. Empty window (clock 0) => current FEN only,
// i.e. prior behavior. The replayed moves are all quiet, which the engine replays safely.
// `moves` is only the slice the engine replays; `gameMoves` is the whole game, and
// the decision record needs BOTH. Reporting the window as the game's history is how
// a twelve-ply game paged as a two-ply one on 2026-09-02.
function banqiEngineRepWindow(room: BanqiEngineRoom): {
  fen: string;
  moves: string[];
  gameMoves: string[];
} {
  const state = room.projection.state;
  const moveEvents = (room.events as readonly BanqiEvent[]).filter(
    (e): e is Extract<BanqiEvent, { type: 'move-played' }> => e.type === 'move-played',
  );
  const gameMoves = moveEvents.map((e) => banqiMoveToEngineUci(e.move));
  const k = state.noProgressClock;
  if (k <= 0 || k >= moveEvents.length) {
    return { fen: banqiStateToEngineFen(state), moves: [], gameMoves };
  }
  const firstWindowed = moveEvents[moveEvents.length - k]!;
  const cutoff = room.events.indexOf(firstWindowed);
  const startState = replayTenantEvents(banqiTenant, room.events.slice(0, cutoff)).state;
  return {
    fen: banqiStateToEngineFen(startState),
    moves: gameMoves.slice(moveEvents.length - k),
    gameMoves,
  };
}

export function scheduleBanqiEngineMove(ctx: BanqiEngineContext, room: BanqiEngineRoom): void {
  if (room.engineTimer) return;
  const seat = banqiEngineSeatFor(room);
  if (seat === null || !engineToMove(room, seat)) return;
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void playBanqiEngineMoveIfReady(ctx, room).catch((err) => {
      reportEngineTrouble({
        kind: 'banqi_engine_move_failure',
        variant: 'banqi',
        effect: 'bot-stuck',
        roomId: room.id,
        error: engineErrorText(err),
      });
    });
  }, 0);
  room.engineTimer.unref();
}

/**
 * The move provider returns the whole search summary, not just the move, so the
 * decision artifact can record what the engine actually did. Tests inject a stub.
 */
export type BanqiEngineMoveProvider = ((
  engineId: string,
  fen: string,
  opts: {
    nodes?: number;
    movetimeCapMs?: number;
    moves?: readonly string[];
    searchMoves?: readonly string[];
    noProgressLimit: number;
    seed?: string;
  },
  request?: BanqiProviderRequest,
) => Promise<UciEval>) & { failurePolicy?: 'fail-closed'; engineVersion?: string };

// Capture preference for the chase fallback below (most valuable target first).
const FALLBACK_CAPTURE_ORDER = [
  'general',
  'advisor',
  'cannon',
  'elephant',
  'chariot',
  'horse',
  'soldier',
] as const;

/**
 * The move the bot plays when the engine keeps choosing a move the 長捉 (perpetual
 * chase) rule forbids, i.e. a MistyBanqi build that ignores `searchmoves`. Resigning
 * there would hand a chased player a win the rule never meant to award, so this picks
 * a legal move instead: the most valuable capture, else a quiet board move, else a
 * flip. Crude on purpose; it only runs on that version skew, and it reads nothing
 * hidden (flips are chosen blind, like any flip).
 */
export function banqiChaseFallbackMove(state: BanqiGameState): BanqiMove | null {
  const legal = getBanqiLegalMoves(state);
  const captures = legal.filter((m) => m.from !== m.to && state.board[m.to]);
  for (const role of FALLBACK_CAPTURE_ORDER) {
    const hit = captures.find((m) => state.board[m.to]?.role === role);
    if (hit) return hit;
  }
  return legal.find((m) => m.from !== m.to) ?? legal[0] ?? null;
}

export async function playBanqiEngineMoveIfReady(
  ctx: BanqiEngineContext,
  room: BanqiEngineRoom,
  moveProvider?: BanqiEngineMoveProvider,
): Promise<void> {
  const seat = banqiEngineSeatFor(room);
  if (seat === null || !engineToMove(room, seat)) return;
  const engineId = room.projection.seats[seat]!;
  const turn = createReplyTurn(
    room,
    () =>
      engineToMove(room, seat) &&
      room.projection.seats[seat] === engineId &&
      (!room.projection.clock ||
        tenantClockRemainingMs(room.projection.clock, seat, ctx.now?.() ?? Date.now()) > 0),
  );
  const internal = internalEngineTestFor(room.events);
  moveProvider = internal
    ? internalBanqiMoveProvider(internal)
    : (moveProvider ?? banqiLiveEngineMove);
  const tier = internal
    ? { nodes: internal.nodes, movetimeCapMs: internal.budgetMs }
    : banqiEngineTierFor(engineId);
  if (!tier) return;

  const now = ctx.now?.() ?? Date.now();
  const clock = room.projection.clock;
  const remainingMs = clock ? tenantClockRemainingMs(clock, seat, now) : null;
  const incrementMs = clock?.incrementMs ?? 0;
  const startedAt = Date.now();
  if (remainingMs !== null && remainingMs <= 0) return;

  const { fen, moves, gameMoves } = banqiEngineRepWindow(room);
  // 長捉 rule: when it takes a move away, restrict the engine's root to the moves
  // still legal. Engine-side legality knows nothing of the rule, so without this the
  // engine would pick the forbidden repeat, the kernel would refuse it, and the
  // bot would resign below.
  const state = room.projection.state;
  const forbidden = getBanqiForbiddenChaseMoves(state);
  const searchMoves =
    forbidden.length > 0 ? getBanqiLegalMoves(state).map(banqiMoveToEngineUci) : undefined;
  // Strength = the tier's NODE budget; this movetime is the latency CEILING + a
  // clock-aware time-pressure guard (shared allocator). Existing ceiling preserved —
  // behavior-neutral for untimed play; adds increment awareness + graceful shrink
  // when timed. Replaces the old naive min(cap, remaining - safety) clamp.
  const paceInput = {
    variant: 'banqi',
    initialMs: clock?.initialMs,
    correspondence: room.projection.timeControl?.daysPerMove !== undefined,
    roomId: room.id,
    ply: state.ply,
    legalCount: getBanqiLegalMoves(room.projection.state).length,
    remainingMs,
    incrementMs,
    engineVsEngine: (['red', 'black'] as const).every((color) =>
      isBanqiEngineClientId(room.projection.seats[color]),
    ),
  };
  const budgetInput = {
    ...paceInput,
    engineId,
    ceilingMs: tier.movetimeCapMs,
    flatReserveMs: CLOCK_SAFETY_MS,
    floorMs: MIN_MOVETIME_MS,
  };
  let { movetimeMs: movetimeCapMs } = liveBotMoveTime(budgetInput);
  if (movetimeCapMs <= 0 || !turn.current()) return;

  // Engine-move boundary contract (see engine-move-guard.ts): bounded retries,
  // validate every output against the kernel, FAIL CLOSED (resign + page) rather
  // than silently substituting a threat-blind legal move.
  const strictProvider = moveProvider.failurePolicy === 'fail-closed';
  const engineVersion = strictProvider
    ? (moveProvider.engineVersion ?? 'unversioned-external')
    : BANQI_ENGINE_VERSION;
  let lastSearch: UciEval | null = null;
  let budgetExhausted = false;
  const {
    chosen: validated,
    attempts,
    aborted,
  } = await resolveValidatedEngineMove<BanqiMove>({
    maxAttempts: strictProvider ? 1 : ENGINE_MOVE_MAX_ATTEMPTS,
    requestMove: async () => {
      movetimeCapMs = liveBotMoveTime({
        ...budgetInput,
        waitedMs: Date.now() - startedAt,
      }).movetimeMs;
      if (movetimeCapMs <= 0) {
        budgetExhausted = true;
        return null;
      }
      const providerRequest = strictProvider
        ? buildBanqiProviderRequest({
            state,
            requestId: randomUUID(),
            engineId,
            nowMs: Date.now(),
            budgetMs: movetimeCapMs,
            remainingMs:
              remainingMs === null ? null : Math.max(0, remainingMs - (Date.now() - startedAt)),
            incrementMs,
            nodes: tier.nodes,
            repetitionWindow: { fen, moves },
          })
        : undefined;
      const search = await moveProvider(
        engineId,
        fen,
        {
          nodes: tier.nodes,
          movetimeCapMs,
          moves,
          searchMoves,
          // The game's own draw limit (60, or 40 for a room created before 2026-10-17):
          // without it the engine assumes 40 and plays the last 20 plies as already drawn.
          noProgressLimit: banqiNoProgressLimitOf(state),
          seed: banqiNoiseSeed(room.id),
        },
        providerRequest,
      );
      lastSearch = search;
      return search.best;
    },
    validate: (uci) => {
      const parsed = engineUciToBanqiMove(uci);
      return parsed && isBanqiLegalMove(room.projection.state, parsed) ? parsed : null;
    },
    stillOnTurn: () => !budgetExhausted && turn.current(),
    onReject: ({ attempt, maxAttempts, uci, reason, error }) =>
      logger.warn(
        {
          kind: 'banqi_engine_move_rejected',
          room_id: room.id,
          engine_id: engineId,
          attempt,
          max_attempts: maxAttempts,
          uci,
          reject_reason: reason,
          error,
        },
        'Banqi engine output rejected by kernel; retrying',
      ),
  });
  if (aborted || !turn.current()) return;

  let chosen = validated;
  if (chosen === null && forbidden.length > 0 && !strictProvider) {
    const forbiddenUci = new Set(forbidden.map(banqiMoveToEngineUci));
    if (attempts.length > 0 && attempts.every((a) => a.uci !== null && forbiddenUci.has(a.uci))) {
      chosen = banqiChaseFallbackMove(state);
      reportEngineTrouble({
        kind: 'banqi_engine_chase_fallback',
        variant: 'banqi',
        effect: 'weaker-answer',
        roomId: room.id,
        engineId,
        error: 'the engine ignored its move filter and chose a chase move the 長捉 rule forbids',
        detail: {
          rejected: [...forbiddenUci],
          played: chosen ? banqiMoveToEngineUci(chosen) : null,
        },
      });
    }
  }

  if (chosen === null) {
    // FAIL CLOSED: capture a complete replayable record, page, and resign. Banqi
    // is perfect-information at decision time (only future flips are hidden), so
    // a move the kernel rejects is a bug, not fog.
    const record = buildEngineDecisionRecord({
      variant: 'banqi',
      roomId: room.id,
      engineId,
      engineVersion,
      movetimeMs: movetimeCapMs,
      tier: { nodes: tier.nodes, movetimeMs: tier.movetimeCapMs },
      ply: gameMoves.length,
      toMove: seat,
      inCheck: false,
      fen,
      history: gameMoves,
      engineWindow: moves,
      legalUci: getBanqiLegalMoves(room.projection.state).map(banqiMoveToEngineUci),
      attempts,
    });
    reportEngineFallback(record, 'banqi_engine_failed_closed', 'Banqi');
    queueFailClosedEngineDecision(room, record);
    const resign: TenantRoomEvent<BanqiSeat, BanqiMove, BanqiSpecId> = {
      type: 'seat-resigned',
      at: Date.now(),
      roomId: room.id,
      color: seat,
    };
    const seq = await ctx.appendEvent(room, resign);
    ctx.broadcastEventAppended(room, resign, seq);
    return;
  }

  reportEngineMoveOk();
  const thinkTimeMs = Date.now() - startedAt;
  const search = lastSearch as UciEval | null;
  const pace = replyPace({
    ...paceInput,
    cp: search?.cp ?? null,
    mate: search?.mate ?? null,
    computeMs: thinkTimeMs,
  });
  if (!(await turn.wait(pace.waitMs)) || !turn.current()) return;

  const event: TenantRoomEvent<BanqiSeat, BanqiMove, BanqiSpecId> = {
    type: 'move-played',
    at: Date.now(),
    roomId: room.id,
    color: seat,
    move: chosen,
  };
  // Queue BEFORE the append: if this move ends the game, the tenant event writer
  // records the game end and flushes the queue inside that same append, and a
  // decision queued afterwards would never be written.
  queueEngineDecision(room, {
    ...buildLiveEngineDecisionPayload({
      variant: 'banqi',
      roomId: room.id,
      engineId,
      engineVersion,
      seat,
      ply: gameMoves.length,
      budgetMs: movetimeCapMs,
      remainingMs,
      incrementMs,
      tier: { nodes: tier.nodes, movetimeMs: tier.movetimeCapMs },
      search: lastSearch,
      thinkTimeMs,
      attempts,
      move: banqiMoveToEngineUci(chosen),
      fen,
      legalCount: getBanqiLegalMoves(room.projection.state).length,
    }),
    ...replyPacePayload(pace),
  });
  const seq = await ctx.appendEvent(room, event);
  ctx.broadcastEventAppended(room, event, seq);
}
