/**
 * Server-side PikaJieQi loop for Jieqi (揭棋) PvE.
 *
 * Tier-B: jieqi is driven by a Pikafish-jieqi UCI subprocess (jieqi-engine.ts),
 * the same shape as the Fairy-Stockfish xiangqi ladder — NOT the hidden-info
 * Misty engine-worker. Unlike xiangqi (perfect info, replayed from move history),
 * jieqi has hidden identities, so we hand the engine a redacted current-position
 * FEN built by jieqi-fen.ts from canonical state. Engine moves are injected
 * through the same append+broadcast path as human moves, so clocks, persistence,
 * reconnect, and review stay event-sourced.
 *
 * The engine SEAT is whichever projection.seats slot holds an engine clientId
 * (jieqi-engine.ts owns the id set); no dedicated room field, so it survives
 * hydration. The room types come from the generic tenant runtime, kept local to
 * avoid an import cycle with server-ws-jieqi.ts.
 */

import {
  getJieqiLegalMoves,
  isJieqiLegalMove,
  type JieqiAdjudicationRule,
  type JieqiColor,
  type JieqiGameState,
  type JieqiMove,
  jieqiEngineWindow,
} from '@mistboard/game';
import {
  buildEngineDecisionRecord,
  reportEngineFallback,
  reportEngineMoveOk,
  resolveValidatedEngineMove,
} from './engine-move-guard.js';
import { createReplyTurn, replyPace, replyPacePayload } from './engine-reply-pacing.js';
import {
  type BotTimeRule,
  botTimeRule,
  budgetForMove,
  effectiveTimeRule,
  liveBotMoveTime,
} from './engine-time-budget.js';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { guardJieqiRuleEnding, type JieqiDrawGuardResult } from './jieqi-draw-guard.js';
import {
  isJieqiEngineClientId,
  JIEQI_ENGINE_VERSION,
  jieqiEngineTierFor,
  jieqiEngineVersion,
  jieqiLiveEngineMove,
  pikafishJieqiWarmSessionStats,
} from './jieqi-engine.js';
import {
  jieqiMoveToPikafishUci,
  jieqiStateToPikafishFen,
  pikafishUciToJieqiMove,
} from './jieqi-fen.js';
import type { JieqiEvent, JieqiSpecId } from './jieqi-runtime.js';
import { jieqiTenant } from './jieqi-tenant.js';
import { logger } from './obs.js';
import type { UciEval } from './uci-engine-harness.js';
import {
  buildLiveEngineDecisionPayload,
  queueEngineDecision,
  queueFailClosedEngineDecision,
} from './variant-tenant/engine-decisions.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';
import {
  applyTenantEvent,
  replayTenantEvents,
  tenantClockRemainingMs,
} from './variant-tenant/runtime.js';
import type { TenantRoomEvent } from './variant-tenant/tenant.js';
import type { TenantLiveRoom } from './variant-tenant/ws.js';

const CLOCK_SAFETY_MS = 1_000;
const MIN_MOVETIME_MS = 50;

// Bounded retries before failing closed (see engine-move-guard.ts).
const ENGINE_MOVE_MAX_ATTEMPTS = 2;

type JieqiEngineRoom = TenantLiveRoom<'jieqi', JieqiColor, JieqiMove, JieqiGameState, JieqiSpecId>;
type JieqiEngineContext = TenantLifecycleContext<
  JieqiColor,
  JieqiMove,
  JieqiGameState,
  JieqiSpecId,
  JieqiEngineRoom
>;

function jieqiEngineSeatCount(room: JieqiEngineRoom): number {
  return (['red', 'black'] as const).filter((seat) =>
    isJieqiEngineClientId(room.projection.seats[seat]),
  ).length;
}

export function jieqiEngineSeatFor(room: JieqiEngineRoom): JieqiColor | null {
  for (const seat of ['red', 'black'] as const) {
    if (isJieqiEngineClientId(room.projection.seats[seat])) return seat;
  }
  return null;
}

function bothSeatsFilled(room: JieqiEngineRoom): boolean {
  return Boolean(room.projection.seats.red && room.projection.seats.black);
}

function engineToMove(room: JieqiEngineRoom, seat: JieqiColor): boolean {
  const status = room.projection.state.status;
  // A paused room is not the engine's turn: a search that lands (or fails)
  // after the shutdown pause must neither move nor resign. The resume
  // reschedules the engine, which searches again on the restored room.
  if (
    room.stopping ||
    room.projection.paused ||
    room.projection.timeControl?.daysPerMove !== undefined
  )
    return false;
  return status.type === 'playing' && status.turn === seat && bothSeatsFilled(room);
}

// Build the repetition WINDOW for PikaJieQi: the redacted FEN at the last irreversible
// move (capture OR reveal) plus the quiet plies since, sent as `position fen <ws> moves
// <...>` so pikafish's is_repeated() (gated on pliesFromNull>=4) activates and honors the
// xiangqi repetition / perpetual-check / perpetual-chase rules. The window must contain NO
// reveal: a reveal flips a dark piece to an identity the engine cannot replay from a UCI
// move (and noCaptureClock only resets on capture, not reveal), so we detect both here by
// replaying move-by-move — capture = target occupied, reveal = moving piece faceDown.
// Within a window every piece's revealed-ness is constant, so the window-start redacted FEN
// plus the quiet moves leak no hidden identity and replay cleanly. Empty window => FEN only.
// A game that ran past a third occurrence sends a later start (jieqiEngineWindow): handed
// the whole window, the engine would call the position finished and return no move.
// `moves` is only the slice the engine replays; `gameMoves` is the whole game, and
// the decision record needs BOTH. Reporting the window as the game's history is how
// a twelve-ply game paged as a two-ply one on 2026-09-02.
function jieqiEngineRepWindow(
  room: JieqiEngineRoom,
  seat: JieqiColor,
): {
  fen: string;
  moves: string[];
  gameMoves: string[];
} {
  return jieqiEngineWindowFromEvents(room.events as readonly JieqiEvent[], seat, () =>
    jieqiStateToPikafishFen(room.projection.state, { viewer: seat }),
  );
}

/** The same window from an event log alone: the live room and the EvE loop (the
 *  jieqi EvE adapter) share it, so a rated bot sees exactly what a served one does.
 *  `fallbackFen` covers a log without its room-created event. */
export function jieqiEngineWindowFromEvents(
  events: readonly JieqiEvent[],
  seat: JieqiColor,
  fallbackFen: () => string,
): {
  fen: string;
  moves: string[];
  gameMoves: string[];
} {
  const gameMoves: string[] = [];
  for (const event of events) {
    if (event.type === 'move-played') gameMoves.push(jieqiMoveToPikafishUci(event.move));
  }
  const created = events[0];
  if (created?.type !== 'room-created') {
    return { fen: fallbackFen(), moves: [], gameMoves };
  }
  let proj = replayTenantEvents(jieqiTenant, [created]);
  let startState = proj.state;
  let windowMoves: JieqiMove[] = [];
  for (const event of events.slice(1)) {
    if (event.type !== 'move-played') {
      proj = applyTenantEvent(jieqiTenant, proj, event);
      continue;
    }
    const board = proj.state.board;
    const irreversible = board[event.move.from]?.faceDown === true || board[event.move.to] != null;
    proj = applyTenantEvent(jieqiTenant, proj, event);
    if (irreversible) {
      startState = proj.state;
      windowMoves = [];
    } else {
      windowMoves.push(event.move);
    }
  }
  const window = jieqiEngineWindow(startState, windowMoves, proj.state);
  return {
    // The engine's seat is the viewer: its own pool must not carry what the
    // human captured from it face-down (jieqi-fen.ts, redaction argument).
    fen: jieqiStateToPikafishFen(window.start, { viewer: seat }),
    moves: window.moves.map(jieqiMoveToPikafishUci),
    gameMoves,
  };
}

export function scheduleJieqiEngineMove(ctx: JieqiEngineContext, room: JieqiEngineRoom): void {
  if (room.engineTimer) return;
  const seat = jieqiEngineSeatFor(room);
  if (seat === null || !engineToMove(room, seat)) return;
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void playJieqiEngineMoveIfReady(ctx, room).catch((err) => {
      reportEngineTrouble({
        kind: 'jieqi_engine_move_failure',
        variant: 'jieqi',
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
export type JieqiEngineMoveProvider = (
  engineId: string,
  fen: string,
  opts: {
    movetimeMs?: number;
    budgetAfterWait?: (waitedMs: number) => number;
    moves?: readonly string[];
    newGame?: boolean;
    /** The draw guard's re-search: restrict the root to these moves. */
    searchMoves?: readonly string[];
    adjudicationRule?: JieqiAdjudicationRule;
  },
) => Promise<UciEval>;

export type JieqiLiveTurn = {
  variant?: string;
  rule: BotTimeRule;
  engineId: string;
  roomId: string;
  ply: number;
  legalCount: number;
  initialMs: number | null;
  engineVsEngine: boolean;
};

/**
 * One live move's think time: the shared clock allocator under the tier's movetime.
 * `waitedMs` is time the move already spent queued for an engine slot, which came off
 * the bot's clock, so it is taken off the remaining clock before allocating.
 */
export function jieqiLiveMoveBudgetMs(input: {
  ceilingMs: number;
  remainingMs: number | null;
  incrementMs: number;
  waitedMs?: number;
  /**
   * The live turn, when the caller is the live loop: lets a top rung at a short
   * clock run the phase rule (engine-time-budget.ts `liveBotMoveTime`).
   */
  live?: JieqiLiveTurn;
}): number {
  const { ceilingMs, remainingMs, incrementMs, waitedMs = 0, live } = input;
  if (live) {
    return liveBotMoveTime({
      ...live,
      remainingMs,
      incrementMs,
      ceilingMs,
      waitedMs,
      flatReserveMs: CLOCK_SAFETY_MS,
      floorMs: MIN_MOVETIME_MS,
    }).movetimeMs;
  }
  return budgetForMove({
    remainingMs: remainingMs === null ? null : Math.max(0, remainingMs - waitedMs),
    incrementMs,
    ceilingMs,
    reserveMs: CLOCK_SAFETY_MS,
    floorMs: MIN_MOVETIME_MS,
  }).computeBudgetMs;
}

/**
 * The draw guard's re-search budget: half of what the clock allocator would give a
 * fresh move once the first search's time is off the clock. Half, because the
 * re-search is the second search on one turn and runs over a narrowed root.
 */
export function jieqiDrawGuardBudgetMs(input: {
  ceilingMs: number;
  remainingMs: number | null;
  incrementMs: number;
  waitedMs: number;
  live?: JieqiLiveTurn;
}): number {
  const half = Math.floor(jieqiLiveMoveBudgetMs(input) / 2);
  return input.live ? half : Math.max(MIN_MOVETIME_MS, half);
}

export async function playJieqiEngineMoveIfReady(
  ctx: JieqiEngineContext,
  room: JieqiEngineRoom,
  moveProvider: JieqiEngineMoveProvider = jieqiLiveEngineMove,
): Promise<void> {
  const seat = jieqiEngineSeatFor(room);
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
  const tier = jieqiEngineTierFor(engineId);
  if (!tier) return;

  const now = ctx.now?.() ?? Date.now();
  const clock = room.projection.clock;
  const remainingMs = clock ? tenantClockRemainingMs(clock, seat, now) : null;
  const incrementMs = clock?.incrementMs ?? 0;
  if (remainingMs !== null && remainingMs <= 0) return;

  const { fen, moves, gameMoves } = jieqiEngineRepWindow(room, seat);
  // Clock-aware per-move budget (shared allocator). Jieqi's strength anchor is the
  // tier's search DEPTH (set inside jieqiLiveEngineMove); this movetime is the
  // latency ceiling + time-pressure guard. Existing ceiling preserved —
  // behavior-neutral for untimed play; adds increment awareness + graceful shrink.
  // The top rungs at a short clock may run the phase rule instead
  // (MISTBOARD_BOT_TIME_RULE=phase); `live.rule` is what the decision artifact records.
  const live: JieqiLiveTurn = {
    variant: 'jieqi',
    rule: botTimeRule(),
    engineId,
    roomId: room.id,
    ply: gameMoves.length,
    legalCount: getJieqiLegalMoves(room.projection.state).length,
    initialMs: clock?.initialMs ?? null,
    engineVsEngine: jieqiEngineSeatCount(room) === 2,
  };
  const timeRule = effectiveTimeRule({ ...live, incrementMs });
  const budgetInput = { ceilingMs: tier.movetimeMs, remainingMs, incrementMs, live };
  const movetimeMs = jieqiLiveMoveBudgetMs(budgetInput);
  if (movetimeMs <= 0 || !turn.current()) return;

  // Engine-move boundary contract (see engine-move-guard.ts): bounded retries,
  // validate every output against the kernel, FAIL CLOSED (resign + page) rather
  // than silently substituting a threat-blind legal move.
  const startedAt = Date.now();
  const newGame = gameMoves.length <= 1;
  const stateAtTurn = room.projection.state;
  let lastSearch: UciEval | null = null;
  let guard: JieqiDrawGuardResult | null = null;
  const {
    chosen: validated,
    attempts,
    aborted,
  } = await resolveValidatedEngineMove<JieqiMove>({
    maxAttempts: ENGINE_MOVE_MAX_ATTEMPTS,
    requestMove: async () => {
      const elapsedMs = Date.now() - startedAt;
      const budgetAfterWait = (waitedMs: number) =>
        jieqiLiveMoveBudgetMs({ ...budgetInput, waitedMs: elapsedMs + waitedMs });
      const retryBudgetMs = budgetAfterWait(0);
      if (retryBudgetMs <= 0) return null;
      const search = await moveProvider(engineId, fen, {
        movetimeMs: retryBudgetMs,
        budgetAfterWait,
        moves,
        newGame,
        adjudicationRule: stateAtTurn.adjudicationRule,
      });
      lastSearch = search;
      // The engines search under xiangqi's chase rule; ours draws a chase. Keep a
      // bot that scores a win from stepping into a rule draw (jieqi-draw-guard.ts).
      guard = await guardJieqiRuleEnding({
        state: stateAtTurn,
        search,
        research: (searchMoves) => {
          const elapsedMs = Date.now() - startedAt;
          const budget = (waitedMs: number) =>
            jieqiDrawGuardBudgetMs({ ...budgetInput, waitedMs: elapsedMs + waitedMs });
          if (budget(0) <= 0 || !turn.current()) return Promise.resolve(search);
          return moveProvider(engineId, fen, {
            movetimeMs: budget(0),
            budgetAfterWait: budget,
            moves,
            searchMoves,
            adjudicationRule: stateAtTurn.adjudicationRule,
          });
        },
      });
      return guard.best;
    },
    validate: (uci) => {
      const parsed = pikafishUciToJieqiMove(uci);
      return parsed && isJieqiLegalMove(room.projection.state, parsed) ? parsed : null;
    },
    stillOnTurn: turn.current,
    onReject: ({ attempt, maxAttempts, uci, reason, error }) =>
      logger.warn(
        {
          kind: 'jieqi_engine_move_rejected',
          room_id: room.id,
          engine_id: engineId,
          attempt,
          max_attempts: maxAttempts,
          uci,
          reject_reason: reason,
          error,
        },
        'Jieqi engine output rejected by kernel; retrying',
      ),
  });
  if (aborted || !turn.current()) return;

  if (validated === null) {
    // FAIL CLOSED: capture a complete replayable record, page, and resign. Jieqi
    // is perfect-information at decision time (only hidden piece identities, which
    // do not change the current legal-move set), so a rejected move is a bug.
    const record = buildEngineDecisionRecord({
      variant: 'jieqi',
      roomId: room.id,
      engineId,
      engineVersion: jieqiEngineVersion(engineId) ?? JIEQI_ENGINE_VERSION,
      movetimeMs,
      tier: { movetimeMs: tier.movetimeMs },
      ply: gameMoves.length,
      toMove: seat,
      inCheck: false,
      fen,
      history: gameMoves,
      engineWindow: moves,
      legalUci: getJieqiLegalMoves(room.projection.state).map(jieqiMoveToPikafishUci),
      attempts,
    });
    // An engine that never answered at the opening is an infrastructure failure, not
    // a game: void it instead of handing the human a win by "resignation" (#296).
    // The tenant runtime only applies an abort while the full-move number is 1, so
    // the same guard (at most one ply played) is what makes it a real abort here.
    const abortable = record.unreachable && newGame;
    reportEngineFallback(
      record,
      'jieqi_engine_failed_closed',
      'Jieqi',
      abortable ? 'abort' : 'resign',
    );
    // Dropped with the queue on an abort (no games row); kept on a resignation.
    queueFailClosedEngineDecision(room, record);
    const terminal: TenantRoomEvent<JieqiColor, JieqiMove, JieqiSpecId> = abortable
      ? { type: 'game-aborted', at: Date.now(), roomId: room.id, reason: 'engine-unavailable' }
      : { type: 'seat-resigned', at: Date.now(), roomId: room.id, color: seat };
    const seq = await ctx.appendEvent(room, terminal);
    ctx.broadcastEventAppended(room, terminal, seq);
    return;
  }

  reportEngineMoveOk();
  // Assigned inside requestMove, which control-flow narrowing does not follow.
  const drawGuard = guard as JieqiDrawGuardResult | null;
  if (drawGuard?.reason) {
    logger.info(
      {
        kind: 'jieqi_engine_draw_guard',
        room_id: room.id,
        engine_id: engineId,
        ply: gameMoves.length,
        reason: drawGuard.reason,
        replaced: drawGuard.replaced,
        detail: drawGuard.detail,
      },
      'Jieqi draw guard judged the engine move',
    );
  }
  logger.info(
    {
      kind: 'jieqi_engine_move_ok',
      room_id: room.id,
      engine_id: engineId,
      ply: gameMoves.length,
      movetime_ms: movetimeMs,
      elapsed_ms: Date.now() - startedAt,
      attempts: attempts.length,
      warm: pikafishJieqiWarmSessionStats(),
    },
    'Jieqi engine move accepted',
  );

  // Hold the move so the player sees their own land first (#389). The wait is on
  // the bot's clock; anything that ends or pauses the turn meanwhile drops the move.
  // Assigned inside requestMove, which control-flow narrowing does not follow.
  const playedSearch = lastSearch as UciEval | null;
  const legalCount = getJieqiLegalMoves(room.projection.state).length;
  const computeMs = Date.now() - startedAt;
  const pace = replyPace({
    variant: 'jieqi',
    initialMs: clock?.initialMs,
    roomId: room.id,
    ply: gameMoves.length,
    legalCount,
    cp: playedSearch?.cp ?? null,
    mate: playedSearch?.mate ?? null,
    remainingMs,
    incrementMs,
    computeMs,
    engineVsEngine: jieqiEngineSeatCount(room) === 2,
  });
  if (!(await turn.wait(pace.waitMs))) return;

  const event: TenantRoomEvent<JieqiColor, JieqiMove, JieqiSpecId> = {
    type: 'move-played',
    at: Date.now(),
    roomId: room.id,
    color: seat,
    move: validated,
  };
  // Queue BEFORE the append: if this move ends the game, the tenant event writer
  // records the game end and flushes the queue inside that same append, and a
  // decision queued afterwards would never be written. The log line above is
  // live-only and dies with the container; this is the durable copy, and it adds
  // the depth the search reached — the one number that says whether a depth-capped
  // rung is actually searching to its cap.
  queueEngineDecision(room, {
    ...buildLiveEngineDecisionPayload({
      variant: 'jieqi',
      roomId: room.id,
      engineId,
      engineVersion: jieqiEngineVersion(engineId) ?? JIEQI_ENGINE_VERSION,
      seat,
      ply: gameMoves.length,
      budgetMs: movetimeMs,
      remainingMs,
      incrementMs,
      tier: {
        movetimeMs: tier.movetimeMs,
        ...(tier.depth === undefined ? {} : { depth: tier.depth }),
      },
      // The engine's own search: with guard_replaced, `engine_move` is the move the
      // guard turned down and `guard_detail` carries the re-search that replaced it.
      search: lastSearch,
      thinkTimeMs: computeMs,
      attempts,
      move: jieqiMoveToPikafishUci(validated),
      fen,
      legalCount,
      guardReplaced: drawGuard?.replaced ?? false,
      guardReason: drawGuard?.reason ?? null,
      guardDetail: drawGuard?.detail ?? null,
    }),
    ...replyPacePayload(pace),
    time_rule: timeRule,
  });
  const seq = await ctx.appendEvent(room, event);
  ctx.broadcastEventAppended(room, event, seq);
}
