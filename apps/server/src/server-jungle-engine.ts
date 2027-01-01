/**
 * Built-in Jungle (Dou Shou Qi) PvE loop.
 *
 * Jungle is perfect-information and deterministic with a ~20 branching factor, so
 * the bot is a plain depth-limited alpha-beta search over the rules kernel — no
 * Python, no Fairy-Stockfish (FSF has no Dou Shou Qi variant). These tiers run
 * IN-PROCESS and inject moves through the same tenant append+broadcast path as a
 * human move.
 */

import {
  applyJungleMove,
  createInitialJungleState,
  getJungleLegalMoves,
  isJungleLegalMove,
  JUNGLE_DENS,
  type JUNGLE_SPEC_ID,
  type JungleColor,
  type JungleGameState,
  type JungleMove,
  type JunglePieceRole,
  type JungleSquare,
  jungleClassicalSeed,
  jungleCoordOf,
  jungleRepSeedFens,
  jungleTrapOwner,
  oppositeJungleColor,
} from '@mistboard/game';
import { sendEngineAlertNotification } from './engine-alert-email.js';
import {
  buildEngineDecisionRecord,
  type EngineMoveAttempt,
  reportEngineFallback,
  reportEngineMoveOk,
  resolveValidatedEngineMove,
} from './engine-move-guard.js';
import { createReplyTurn, replyPace, replyPacePayload } from './engine-reply-pacing.js';
import { liveBotMoveTime } from './engine-time-budget.js';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import {
  JUNGLE_PLAYABLE_MISTY_TIERS,
  JUNGLE_RUST_ENGINE_VERSION,
  jungleClassicalBinaryAvailable,
  jungleEngineBinaryAvailable,
  jungleLiveEngineMove,
  jungleRustEngineEnabled,
  jungleRustTierFor,
} from './jungle-engine.js';
import {
  engineUciToJungleMove,
  jungleMoveToEngineUci,
  jungleStateToEngineFen,
} from './jungle-fen.js';
import {
  KATAGO_JUNGLE_ENGINE_ID,
  KATAGO_JUNGLE_ENGINE_VERSION,
  type KatagoJungleEval,
  katagoJungleAvailable,
  katagoJungleLiveEngineMove,
  katagoJungleTierFor,
} from './jungle-katago-engine.js';
import { katagoDecisionRecord } from './jungle-katago-monitor.js';
import { logger } from './obs.js';
import type { UciEval } from './uci-engine-harness.js';
import {
  buildLiveEngineDecisionPayload,
  queueEngineDecision,
  queueFailClosedEngineDecision,
} from './variant-tenant/engine-decisions.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';
import { tenantClockRemainingMs } from './variant-tenant/runtime.js';
import type { TenantRoomEvent } from './variant-tenant/tenant.js';
import type { TenantLiveRoom } from './variant-tenant/ws.js';

// Engine-move boundary (see engine-move-guard.ts) for the Rust path.
const CLOCK_SAFETY_MS = 1_000;
const MIN_MOVETIME_MS = 50;
const ENGINE_MOVE_MAX_ATTEMPTS = 2;

export const JUNGLE_ENGINE_VERSION = '0.1.0';

// Seven classical Misty levels. The existing full-strength id remains L7;
// legacy L1/L3 stay retired so persisted games keep their original budgets.
// Recognition includes every historical id; create-time admission also checks
// the binary's skill capability for the six new ids. KataGo stays separate.
export const JUNGLE_PLAYABLE_ENGINE_ID = 'misty-jungle-level-2';
/** Every id a new room may take, strongest first (the web picker mirrors this). */
export const JUNGLE_PLAYABLE_ENGINE_IDS: readonly string[] = [
  KATAGO_JUNGLE_ENGINE_ID,
  ...[...JUNGLE_PLAYABLE_MISTY_TIERS].reverse().map((tier) => tier.id),
];
export const JUNGLE_RETIRED_ENGINE_IDS: readonly string[] = [
  'misty-jungle-level-1',
  'misty-jungle-level-3',
];

type JungleEngineRoom = TenantLiveRoom<
  'jungle',
  JungleColor,
  JungleMove,
  JungleGameState,
  typeof JUNGLE_SPEC_ID
>;
type JungleEngineContext = TenantLifecycleContext<
  JungleColor,
  JungleMove,
  JungleGameState,
  typeof JUNGLE_SPEC_ID,
  JungleEngineRoom
>;

export type JungleEngineTier = {
  id: string;
  name: string;
  version: string;
  depth: number;
  // Easy tiers don't always pick the best move: choose the Nth move within
  // `softPickWindow` of the best score (0/0 = always best).
  softPickRank: number;
  softPickWindow: number;
};

// Every jungle engine id that has ever been seated, playable or retired — this is the
// HISTORICAL set, not a menu (see JUNGLE_PLAYABLE_ENGINE_ID above). These depths drive
// the in-process TS search, which serves only when MISTBOARD_JUNGLE_RUST_ENGINE is off
// (dev); production runs the Rust binary's node budgets in jungle-engine.ts.
//
// The playable tier searches one ply deeper than it used to: with the ladder gone there
// is no rung above it to leave room for, and the whole point of collapsing to one bot is
// that the one bot is the strongest one. The retired tiers keep the depths they shipped
// with, so a legacy room that somehow resumes plays as it originally did.
export const JUNGLE_ENGINE_TIERS: readonly JungleEngineTier[] = [
  ...JUNGLE_PLAYABLE_MISTY_TIERS.filter((tier) => tier.level !== 7).map((tier) => ({
    id: tier.id,
    name: `Misty Level ${tier.level}`,
    version: JUNGLE_RUST_ENGINE_VERSION,
    depth: 0,
    softPickRank: 0,
    softPickWindow: 0,
  })),
  {
    id: 'misty-jungle-level-1',
    name: 'Misty Jungle level 1',
    version: JUNGLE_ENGINE_VERSION,
    depth: 2,
    softPickRank: 2,
    softPickWindow: 60,
  },
  {
    id: JUNGLE_PLAYABLE_ENGINE_ID,
    name: 'Misty',
    version: JUNGLE_ENGINE_VERSION,
    depth: 4,
    softPickRank: 0,
    softPickWindow: 0,
  },
  {
    id: 'misty-jungle-level-3',
    name: 'Misty Jungle level 3',
    version: JUNGLE_ENGINE_VERSION,
    depth: 4,
    softPickRank: 0,
    softPickWindow: 0,
  },
];

const ENGINE_BY_ID = new Map(JUNGLE_ENGINE_TIERS.map((tier) => [tier.id, tier]));

// Overall piece strength. The rat is boosted well above its rank-1 floor: it kills
// the elephant and swims, so it carries outsized tactical weight.
const PIECE_VALUES: Record<JunglePieceRole, number> = {
  rat: 65,
  cat: 22,
  dog: 30,
  wolf: 40,
  leopard: 50,
  tiger: 75,
  lion: 90,
  elephant: 100,
};

const WIN = 1_000_000;
// Search-node ceiling per move; alpha-beta + capture ordering stays far below this
// at the shipped depths, but it bounds any pathological branch so a turn can't hang.
const NODE_CAP = 150_000;

export function jungleEngineTierFor(engineId: string | undefined): JungleEngineTier | null {
  if (!engineId) return null;
  return ENGINE_BY_ID.get(engineId) ?? null;
}

export const KATAGO_JUNGLE_DISPLAY_NAME = 'KataGo';

export function jungleEngineDisplayName(engineId: string): string {
  if (engineId === KATAGO_JUNGLE_ENGINE_ID) return KATAGO_JUNGLE_DISPLAY_NAME;
  const level = jungleRustTierFor(engineId)?.level;
  if (level) return `Misty Level ${level}`;
  return jungleEngineTierFor(engineId)?.name ?? engineId;
}

export function jungleEngineVersion(engineId: string | undefined): string | null {
  if (engineId === KATAGO_JUNGLE_ENGINE_ID) return KATAGO_JUNGLE_ENGINE_VERSION;
  return isJungleEngineClientId(engineId) ? JUNGLE_ENGINE_VERSION : null;
}

// "Is this seat an engine?" — true for retired ids too, because finished games still
// carry them. Used by the tenant runtime (replay, mode detection, forfeit exemption).
// The KataGo seat is an engine whether or not this box can run it: a game recorded
// in prod must replay as PvE on a dev box without the net.
export function isJungleEngineClientId(clientId: string | undefined): boolean {
  return clientId === KATAGO_JUNGLE_ENGINE_ID || jungleEngineTierFor(clientId) !== null;
}

// "May a NEW room be created against this id?" — the create-route allowlist. Misty
// always; KataGo only where its assets resolve, so a box without them refuses the
// room (invalid_engine) instead of seating a bot that resigns at its first move. A
// retired id is rejected rather than quietly honoured.
export function isJunglePlayableEngineClientId(clientId: string | undefined): boolean {
  if (clientId === KATAGO_JUNGLE_ENGINE_ID) return katagoJungleAvailable();
  if (JUNGLE_PLAYABLE_MISTY_TIERS.some((tier) => tier.id === clientId && tier.level !== 7)) {
    return jungleClassicalBinaryAvailable();
  }
  return clientId === JUNGLE_PLAYABLE_ENGINE_ID;
}

export function jungleEngineSeatFor(room: JungleEngineRoom): JungleColor | null {
  for (const seat of ['red', 'black'] as const) {
    if (isJungleEngineClientId(room.projection.seats[seat])) return seat;
  }
  return null;
}

export function scheduleJungleEngineMove(ctx: JungleEngineContext, room: JungleEngineRoom): void {
  if (room.engineTimer) return;
  const seat = jungleEngineSeatFor(room);
  if (seat === null || !engineToMove(room, seat)) return;
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void playJungleEngineMoveIfReady(ctx, room).catch((err) => {
      reportEngineTrouble({
        kind: 'jungle_engine_move_failure',
        variant: 'jungle',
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
 * decision artifact can record what the Rust engine actually did. Tests inject a
 * stub. The in-process TS search below has no provider: it IS the search.
 */
export type JungleEngineMoveProvider = (
  engineId: string,
  fen: string,
  opts: { nodes?: number; movetimeCapMs?: number; repSeedFens?: readonly string[]; seed?: number },
) => Promise<UciEval>;

/** KataGo's provider: our full-board FEN and the side to move. `setfen` restarts
 *  the engine's no-capture count and holds no history, so it also gets the game
 *  state and every position before it (both required): the engine replays the
 *  moves since the last capture to count repeats (katagoReplayFromHistory), the
 *  repetition guard reads positionCounts, and the engine is told the
 *  progressClock. Tests inject a stub. */
export type KatagoJungleMoveProvider = (
  fen: string,
  mover: JungleColor,
  opts: {
    visits: number;
    movetimeCapMs: number;
    state: JungleGameState;
    history: readonly JungleGameState[];
  },
) => Promise<KatagoJungleEval>;

export async function playJungleEngineMoveIfReady(
  ctx: JungleEngineContext,
  room: JungleEngineRoom,
  moveProvider: JungleEngineMoveProvider = jungleLiveEngineMove,
  katagoProvider: KatagoJungleMoveProvider = katagoJungleLiveEngineMove,
): Promise<void> {
  const seat = jungleEngineSeatFor(room);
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

  const now = ctx.now?.() ?? Date.now();
  const clock = room.projection.clock;
  const remainingMs = clock ? tenantClockRemainingMs(clock, seat, now) : null;
  const incrementMs = clock?.incrementMs ?? 0;
  const startedAt = Date.now();
  if (remainingMs !== null && remainingMs <= 0) return;

  // The KataGo seat has no in-process fallback: its strength is the net. Missing
  // assets on a box that seated it (a broken deploy; the boot check pages first)
  // fail closed exactly like a missing MistyJungle binary.
  const katagoTier = katagoJungleTierFor(engineId);
  if (katagoTier) {
    if (!katagoJungleAvailable()) {
      await failClosedJungleBinaryMissing(ctx, room, seat, engineId);
      return;
    }
    // No other engine stands in for a short clock (Decided 2026-11-25): the move
    // runs on the shared warm process and sizes its stages to the budget. A move
    // that cannot answer retries once, then the seat resigns (engine-move-guard).
    let process: KatagoJungleEval['process'];
    let timing: KatagoJungleEval['katago'];
    await playJungleSearchedEngineMove(
      ctx,
      room,
      seat,
      engineId,
      remainingMs,
      incrementMs,
      turn,
      startedAt,
      {
        engineVersion: KATAGO_JUNGLE_ENGINE_VERSION,
        ceilingMs: katagoTier.movetimeCapMs,
        // The decision artifact's tier_nodes column carries KataGo's VISIT budget.
        tier: { nodes: katagoTier.visits, movetimeMs: katagoTier.movetimeCapMs },
        // Whether the move found the process loaded or had to start it.
        mode: () => process,
        // Queue wait, start, search time and failures, for the readout's
        // shared-process rule (jungle-katago-monitor.ts).
        record: (attempts) => ({ katago: katagoDecisionRecord(timing, process, attempts) }),
        search: async (fen, movetimeCapMs) => {
          process = undefined;
          timing = undefined;
          const result = await katagoProvider(fen, seat, {
            visits: katagoTier.visits,
            movetimeCapMs,
            state: room.projection.state,
            history: jungleStatesForRoom(room),
          });
          process = result.process;
          timing = result.katago;
          return result;
        },
      },
    );
    return;
  }

  const tier = jungleEngineTierFor(engineId);
  if (!tier) return;
  // These levels have no TS substitute: their measured policy lives in Rust.
  if (engineId.startsWith('misty-jungle-classical-') && !jungleRustEngineEnabled()) {
    await failClosedJungleBinaryMissing(ctx, room, seat, engineId);
    return;
  }

  // Rust `jungle-engine` binary is the intended engine when MISTBOARD_JUNGLE_RUST_ENGINE
  // is on. If it is intended but the binary is missing — a broken deploy the boot check
  // (engine-boot-check.ts) should already have alerted on — FAIL CLOSED (alert + resign
  // the engine seat) rather than SILENTLY substituting the weaker in-process TS search.
  // The silent downgrade was a fail-open that hid a missing binary; surfacing it is the
  // point. Routed through the shared fail-closed/observability boundary.
  const rustTier = jungleRustEngineEnabled() ? jungleRustTierFor(engineId) : null;
  if (rustTier) {
    if (!jungleEngineBinaryAvailable()) {
      await failClosedJungleBinaryMissing(ctx, room, seat, engineId);
      return;
    }
    const repSeedFens = jungleRepSeedFensForRoom(room);
    await playJungleSearchedEngineMove(
      ctx,
      room,
      seat,
      engineId,
      remainingMs,
      incrementMs,
      turn,
      startedAt,
      {
        engineVersion: JUNGLE_RUST_ENGINE_VERSION,
        ceilingMs: rustTier.movetimeCapMs,
        tier: { nodes: rustTier.nodes, movetimeMs: rustTier.movetimeCapMs },
        search: (fen, movetimeCapMs) =>
          moveProvider(engineId, fen, {
            nodes: rustTier.nodes,
            movetimeCapMs,
            repSeedFens,
            seed: jungleClassicalSeed(
              room.projection.state.id,
              (room.projection.state.moveNumber - 1) * 2 + (seat === 'black' ? 1 : 0),
              rustTier.level ?? 7,
            ),
          }),
      },
    );
    return;
  }

  // Flag off → the in-process TS engine is the DELIBERATE engine for jungle PvE (a config
  // choice, not a failure fallback). This path retires once jungle is Rust-mandatory in
  // every environment (flag on + binary provisioned).
  const chosen = chooseJungleEngineMove(room.projection.state, tier);
  if (!chosen) {
    reportEngineTrouble({
      kind: 'jungle_engine_no_legal_move',
      variant: 'jungle',
      effect: 'bot-stuck',
      roomId: room.id,
      engineId,
      error: 'the engine found no legal move in a live game',
    });
    return;
  }
  const thinkTimeMs = Date.now() - startedAt;
  const pace = replyPace({
    variant: 'jungle',
    initialMs: clock?.initialMs,
    correspondence: room.projection.timeControl?.daysPerMove !== undefined,
    roomId: room.id,
    ply: room.projection.state.moveNumber,
    legalCount: getJungleLegalMoves(room.projection.state).length,
    cp: null,
    mate: null,
    remainingMs,
    incrementMs,
    computeMs: thinkTimeMs,
    engineVsEngine: (['red', 'black'] as const).every((color) =>
      isJungleEngineClientId(room.projection.seats[color]),
    ),
  });
  if (!(await turn.wait(pace.waitMs)) || !turn.current()) return;

  const event: TenantRoomEvent<JungleColor, JungleMove, typeof JUNGLE_SPEC_ID> = {
    type: 'move-played',
    at: Date.now(),
    roomId: room.id,
    color: seat,
    move: chosen,
  };
  // Queue BEFORE the append (a winning move finishes the game and flushes the
  // queue inside that same append). This path is a synchronous in-process search
  // with NO server time budget, so `movetime_ms` is null and there is no UCI
  // `search` block — which is itself the useful signal: an artifact with a null
  // budget and no search says the TS engine moved, not the Rust binary, and that
  // distinction was previously only visible in a boot-time flag.
  queueEngineDecision(room, {
    ...buildLiveEngineDecisionPayload({
      variant: 'jungle',
      roomId: room.id,
      engineId,
      engineVersion: JUNGLE_ENGINE_VERSION,
      seat,
      ply: room.projection.state.moveNumber,
      budgetMs: null,
      remainingMs,
      incrementMs,
      tier: { depth: tier.depth },
      search: null,
      thinkTimeMs,
      attempts: [],
      move: jungleMoveToEngineUci(chosen),
      legalCount: getJungleLegalMoves(room.projection.state).length,
    }),
    ...replyPacePayload(pace),
  });
  const seq = await ctx.appendEvent(room, event);
  ctx.broadcastEventAppended(room, event, seq);
}

// Fail closed when the intended Rust engine's binary is missing: alert loudly (log +
// critical email) and resign the engine seat, instead of silently substituting the TS
// search. No engine decision record here — we never got far enough to produce a move; the
// alert_kind matches the boot check so both surface under one bucket.
async function failClosedJungleBinaryMissing(
  ctx: JungleEngineContext,
  room: JungleEngineRoom,
  seat: JungleColor,
  engineId: string,
): Promise<void> {
  logger.error(
    { kind: 'jungle_engine_binary_missing', room_id: room.id, engine_id: engineId },
    'Jungle engine intended but its binary or net is missing; failing closed and resigning the engine seat',
  );
  void sendEngineAlertNotification({
    severity: 'critical',
    alert_kind: 'engine_binary_missing',
    variant: 'jungle',
    engine_id: engineId,
    room_id: room.id,
  });
  if (!engineToMove(room, seat)) return;
  // The durable mark the readout counts (queueFailClosedEngineDecision's shape,
  // with no record to build it from).
  queueEngineDecision(room, {
    variant: 'jungle',
    room_id: room.id,
    engine_id: engineId,
    engine_seat: seat,
    to_move: seat,
    ply: room.projection.state.moveNumber,
    move: null,
    failed_closed: true,
    attempts: 0,
    reject_reason: null,
    unreachable: true,
  });
  const resign: TenantRoomEvent<JungleColor, JungleMove, typeof JUNGLE_SPEC_ID> = {
    type: 'seat-resigned',
    at: Date.now(),
    roomId: room.id,
    color: seat,
  };
  const seq = await ctx.appendEvent(room, resign);
  ctx.broadcastEventAppended(room, resign, seq);
}

// One searched engine (the MistyJungle binary or KataGo), not the in-process TS search.
type JungleSearchedEngine = {
  engineVersion: string;
  /** The tier's latency ceiling; the clock can only lower it. */
  ceilingMs: number;
  /** The tier as the decision artifact records it (KataGo's visits ride `nodes`). */
  tier: { nodes: number; movetimeMs: number };
  /** KataGo: 'warm' or 'cold', whether the move reused the shared process. */
  mode?: () => string | undefined;
  /** Extra fields for the decision artifact, read once the attempts are done.
   *  An engine with one also records a failed-closed move. */
  record?: (attempts: readonly EngineMoveAttempt[]) => Record<string, unknown>;
  search(fen: string, movetimeCapMs: number): Promise<UciEval>;
};

// Searched-engine move with the engine-move-guard contract: bounded retries, validate
// every output against the kernel, FAIL CLOSED (resign + page) on an unusable move.
// Jungle is perfect-information, so a kernel-rejected move is a bug, not fog — resign
// (mirrors server-banqi-engine.ts).
async function playJungleSearchedEngineMove(
  ctx: JungleEngineContext,
  room: JungleEngineRoom,
  seat: JungleColor,
  engineId: string,
  remainingMs: number | null,
  incrementMs: number,
  turn: ReturnType<typeof createReplyTurn>,
  startedAt: number,
  engine: JungleSearchedEngine,
): Promise<void> {
  const state = room.projection.state;
  const clock = room.projection.clock;
  const fen = jungleStateToEngineFen(state);
  // Clock-aware per-move budget (shared allocator). Strength = the tier's NODE (or
  // visit) budget; this movetime is the latency ceiling + time-pressure guard.
  const paceInput = {
    variant: 'jungle',
    engineId,
    initialMs: clock?.initialMs,
    correspondence: room.projection.timeControl?.daysPerMove !== undefined,
    roomId: room.id,
    ply: room.projection.state.moveNumber,
    legalCount: getJungleLegalMoves(room.projection.state).length,
    remainingMs,
    incrementMs,
    engineVsEngine: (['red', 'black'] as const).every((color) =>
      isJungleEngineClientId(room.projection.seats[color]),
    ),
  };
  const budgetInput = {
    ...paceInput,
    ceilingMs: engine.ceilingMs,
    flatReserveMs: CLOCK_SAFETY_MS,
    floorMs: MIN_MOVETIME_MS,
  };
  let { movetimeMs: movetimeCapMs } = liveBotMoveTime(budgetInput);
  if (movetimeCapMs <= 0 || !turn.current()) return;

  let lastSearch: UciEval | null = null;
  let budgetExhausted = false;
  const {
    chosen: validated,
    attempts,
    aborted,
  } = await resolveValidatedEngineMove<JungleMove>({
    maxAttempts: ENGINE_MOVE_MAX_ATTEMPTS,
    requestMove: async () => {
      movetimeCapMs = liveBotMoveTime({
        ...budgetInput,
        waitedMs: Date.now() - startedAt,
      }).movetimeMs;
      if (movetimeCapMs <= 0) {
        budgetExhausted = true;
        return null;
      }
      const search = await engine.search(fen, movetimeCapMs);
      lastSearch = search;
      return search.best;
    },
    validate: (uci) => {
      const parsed = engineUciToJungleMove(uci);
      return parsed && isJungleLegalMove(state, parsed) ? parsed : null;
    },
    stillOnTurn: () => !budgetExhausted && turn.current(),
    onReject: ({ attempt, maxAttempts, uci, reason, error }) =>
      logger.warn(
        {
          kind: 'jungle_engine_move_rejected',
          room_id: room.id,
          engine_id: engineId,
          attempt,
          max_attempts: maxAttempts,
          uci,
          reject_reason: reason,
          error,
        },
        'Jungle engine output rejected by kernel; retrying',
      ),
  });
  if (aborted || !turn.current()) return;

  if (validated === null) {
    // FAIL CLOSED: capture a replayable record, page, and resign the engine seat.
    const record = buildEngineDecisionRecord({
      variant: 'jungle',
      roomId: room.id,
      engineId,
      engineVersion: engine.engineVersion,
      movetimeMs: movetimeCapMs,
      tier: engine.tier,
      ply: state.moveNumber,
      toMove: seat,
      inCheck: false,
      fen,
      history: [],
      legalUci: getJungleLegalMoves(state).map(jungleMoveToEngineUci),
      attempts,
    });
    reportEngineFallback(record, 'jungle_engine_failed_closed', 'Jungle');
    if (engine.record) {
      // Durable, so the readout can count resignations the engine caused. Queued
      // before the resignation, whose append ends the game and flushes the queue.
      queueEngineDecision(room, {
        ...buildLiveEngineDecisionPayload({
          variant: 'jungle',
          roomId: room.id,
          engineId,
          engineVersion: engine.engineVersion,
          seat,
          ply: state.moveNumber,
          budgetMs: movetimeCapMs,
          remainingMs,
          incrementMs,
          tier: engine.tier,
          search: lastSearch,
          thinkTimeMs: Date.now() - startedAt,
          attempts,
          move: null,
          fen,
          legalCount: getJungleLegalMoves(state).length,
        }),
        ...(engine.mode?.() ? { mode: engine.mode() } : {}),
        ...engine.record(attempts),
      });
    } else {
      // MistyJungle carries no per-move katago block, so the thin record.
      queueFailClosedEngineDecision(room, record);
    }
    const resign: TenantRoomEvent<JungleColor, JungleMove, typeof JUNGLE_SPEC_ID> = {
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

  const event: TenantRoomEvent<JungleColor, JungleMove, typeof JUNGLE_SPEC_ID> = {
    type: 'move-played',
    at: Date.now(),
    roomId: room.id,
    color: seat,
    move: validated,
  };
  // Queue BEFORE the append: if this move ends the game, the tenant event writer
  // records the game end and flushes the queue inside that same append, and a
  // decision queued afterwards would never be written.
  queueEngineDecision(room, {
    ...buildLiveEngineDecisionPayload({
      variant: 'jungle',
      roomId: room.id,
      engineId,
      engineVersion: engine.engineVersion,
      seat,
      ply: state.moveNumber,
      budgetMs: movetimeCapMs,
      remainingMs,
      incrementMs,
      tier: engine.tier,
      search: lastSearch,
      thinkTimeMs,
      attempts,
      move: jungleMoveToEngineUci(validated),
      fen,
      legalCount: getJungleLegalMoves(state).length,
    }),
    ...(engine.mode?.() ? { mode: engine.mode() } : {}),
    ...(engine.record ? engine.record(attempts) : {}),
    ...replyPacePayload(pace),
  });
  const seq = await ctx.appendEvent(room, event);
  ctx.broadcastEventAppended(room, event, seq);
}

/**
 * Replay the canonical event tape and seed every position already seen twice. The live
 * projection carries counts but not a FEN representative for each digest, so replay is the
 * single source for the engine wire context and matches postgame analysis.
 */
function jungleRepSeedFensForRoom(room: JungleEngineRoom): string[] {
  return jungleRepSeedFens(jungleStatesForRoom(room));
}

/** Every position of the room's game from the canonical event tape, start first. */
function jungleStatesForRoom(room: JungleEngineRoom): JungleGameState[] {
  let state = createInitialJungleState(room.id);
  const states: JungleGameState[] = [state];
  for (const event of room.events) {
    if (event.type !== 'move-played') continue;
    state = applyJungleMove(state, event.move);
    states.push(state);
  }
  return states;
}

export function chooseJungleEngineMove(
  state: JungleGameState,
  tier: JungleEngineTier,
): JungleMove | null {
  if (state.status.type !== 'playing') return null;
  const mover = state.status.turn;
  const budget = { nodes: 0 };
  const candidates = orderedMoves(state, mover)
    .map((move) => {
      const after = applyJungleMove(state, move);
      return {
        move,
        score: -negamax(after, tier.depth - 1, -WIN, WIN, oppositeJungleColor(mover), budget, 1),
      };
    })
    .sort((a, b) => b.score - a.score || moveKey(a.move).localeCompare(moveKey(b.move)));
  if (candidates.length === 0) return null;
  if (isWinningMove(state, candidates[0]!.move, mover)) return candidates[0]!.move;
  if (tier.softPickRank <= 0) return candidates[0]!.move;
  const bestScore = candidates[0]!.score;
  const softPool = candidates.filter((entry) => entry.score >= bestScore - tier.softPickWindow);
  return softPool[Math.min(tier.softPickRank, softPool.length - 1)]?.move ?? candidates[0]!.move;
}

// Negamax with alpha-beta. Returns the value from `mover`'s perspective. `ply` is the
// distance from the root, used for win-distance scoring: a terminal win/loss found
// sooner (smaller `ply`) scores more extreme. Without it every winning line ties at
// WIN-1, so the move ordering's alphabetical tie-break could pick a slower forced win
// over an immediate den entry — the engine would "dawdle" in a won position instead of
// finishing (observed in real PvE games).
function negamax(
  state: JungleGameState,
  depth: number,
  alpha: number,
  beta: number,
  mover: JungleColor,
  budget: { nodes: number },
  ply: number,
): number {
  if (state.status.type === 'finished') {
    if (state.status.winner === mover) return WIN - ply;
    if (state.status.winner === null) return 0;
    return -(WIN - ply);
  }
  if (state.status.type !== 'playing') return 0;
  budget.nodes += 1;
  if (depth <= 0 || budget.nodes > NODE_CAP) return evaluate(state, mover);

  let best = -WIN;
  for (const move of orderedMoves(state, mover)) {
    const value = -negamax(
      applyJungleMove(state, move),
      depth - 1,
      -beta,
      -alpha,
      oppositeJungleColor(mover),
      budget,
      ply + 1,
    );
    if (value > best) best = value;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

// Static evaluation from `perspective`'s side: material + advance-toward-the-enemy-den
// + trap vulnerability. Den distance is the dominant positional driver (the win is a
// race to the opponent's den).
function evaluate(state: JungleGameState, perspective: JungleColor): number {
  const opponent = oppositeJungleColor(perspective);
  const ownDen = jungleCoordOf(JUNGLE_DENS[perspective]);
  const enemyDen = jungleCoordOf(JUNGLE_DENS[opponent]);
  let score = 0;
  for (const [sq, piece] of Object.entries(state.board)) {
    if (!piece) continue;
    const value = PIECE_VALUES[piece.role];
    const { file, rank } = jungleCoordOf(sq as JungleSquare);
    const friendly = piece.color === perspective;
    score += friendly ? value : -value;
    // Advancement: reward our pieces closing on the enemy den, penalise theirs
    // closing on ours. Adjacency to the den is nearly decisive.
    const target = friendly ? enemyDen : ownDen;
    const dist = Math.abs(file - target.file) + Math.abs(rank - target.rank);
    const advance = dist <= 1 ? 200 : (16 - dist) * 1.5;
    score += friendly ? advance : -advance;
    // A piece on the OPPONENT's trap is rank 0 (capturable by anything): risky for us,
    // good when it's their piece sitting in our trap.
    if (jungleTrapOwner(sq as JungleSquare) === (friendly ? opponent : perspective)) {
      score += friendly ? -value * 0.5 : value * 0.5;
    }
  }
  return score;
}

// Captures first (then deterministic key order) so alpha-beta prunes hard.
function orderedMoves(state: JungleGameState, mover: JungleColor): JungleMove[] {
  const moves = getJungleLegalMoves({ ...state, status: { type: 'playing', turn: mover } });
  return moves
    .map((move) => ({ move, cap: state.board[move.to] ? 1 : 0 }))
    .sort((a, b) => b.cap - a.cap || moveKey(a.move).localeCompare(moveKey(b.move)))
    .map((entry) => entry.move);
}

function isWinningMove(state: JungleGameState, move: JungleMove, mover: JungleColor): boolean {
  const after = applyJungleMove(state, move);
  return after.status.type === 'finished' && after.status.winner === mover;
}

function bothSeatsFilled(room: JungleEngineRoom): boolean {
  return Boolean(room.projection.seats.red && room.projection.seats.black);
}

function engineToMove(room: JungleEngineRoom, seat: JungleColor): boolean {
  const status = room.projection.state.status;
  // A paused room is not the engine's turn: a search that lands (or fails)
  // after the shutdown pause must neither move nor resign. The resume
  // reschedules the engine, which searches again on the restored room.
  if (room.projection.paused) return false;
  return status.type === 'playing' && status.turn === seat && bothSeatsFilled(room);
}

function moveKey(move: JungleMove): string {
  return `${move.from}-${move.to}`;
}
