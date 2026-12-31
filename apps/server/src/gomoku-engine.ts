import {
  type GomokuColor,
  type GomokuMove,
  type GomokuRoomState,
  parseGomokuMove,
  parseRapfiOutput,
  RAPFI_LEVELS,
  RAPFI_STRONGEST,
  type RapfiLevel,
  type RapfiPosition,
  rapfiGameSeed,
  rapfiLevelRequest,
  rapfiPlySeed,
  rapfiStrongestRequest,
  selectRapfiMove,
} from '@mistboard/game';
import { LOW_CLOCK_OVERHEAD_MS } from './engine-low-clock.js';
import { resolveValidatedEngineMove } from './engine-move-guard.js';
import { createReplyTurn, replyPace, replyPacePayload } from './engine-reply-pacing.js';
import { liveBotMoveTime, longClockCeilingCapMs } from './engine-time-budget.js';
import { attemptErrorText, engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { engineRetryDelayMs, writeEngineEvent } from './engine-write-backoff.js';
import {
  GOMOKU_ANALYSIS_HASH_BYTES,
  type GomokuAnalysisOptions,
  RapfiSession,
  RapfiTimeoutError,
} from './gomoku-analysis.js';
import { type GomokuRuntimeRoom, gomokuTenant, isGomokuEngineClientId } from './gomoku-tenant.js';
import { logger } from './obs.js';
import type { UciEval } from './uci-engine-harness.js';
import { UciEnginePool, withEngineProcess } from './uci-engine-harness.js';
import {
  buildLiveEngineDecisionPayload,
  queueEngineDecision,
} from './variant-tenant/engine-decisions.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';
import { tenantClockRemainingMs } from './variant-tenant/runtime.js';

/**
 * Wall time a live Rapfi move costs beyond its search (process start, net load,
 * I/O): measured 54 ms p50, 56 ms p90 through `gomokuLiveEngineMove` at a 10 ms
 * `timeout_turn` (2026-12-13, dev Mac); was an unmeasured 300.
 */
export const RAPFI_MOVE_OVERHEAD_MS = LOW_CLOCK_OVERHEAD_MS.rapfi;

/** First attempt's START watchdog. START answers in about 30 ms locally. */
export const RAPFI_START_TIMEOUT_MS = 5_000;
/**
 * A retry's START watchdog, cut to the bot's clock (`rapfiRetryStartTimeoutMs`).
 * On prod a fresh process sometimes sat past 5 s at START and both attempts
 * failed, ending the game (#1454); a retry gives the new process longer.
 */
export const RAPFI_RETRY_START_TIMEOUT_MS = 10_000;
/** A retry runs only with at least this much START watchdog left on the clock. */
export const RAPFI_MIN_RETRY_START_TIMEOUT_MS = 500;
/** The third attempt follows only a hung attempt; an error or bad move gets one retry. */
const RAPFI_MAX_ATTEMPTS = 3;

export type RapfiMovePhase = 'spawn' | 'start' | 'search';
const RAPFI_PHASE_LABEL: Record<RapfiMovePhase, string> = {
  spawn: 'process spawn',
  start: 'START handshake',
  search: 'search',
};

/** A live move's failure, naming the phase it stopped in and the attempt's wall time. */
export class RapfiMoveError extends Error {
  readonly hung: boolean;
  constructor(
    readonly phase: RapfiMovePhase,
    readonly elapsedMs: number,
    cause: Error,
  ) {
    const hung = cause instanceof RapfiTimeoutError;
    super(
      hung
        ? `Rapfi ${RAPFI_PHASE_LABEL[phase]} timed out after ${elapsedMs} ms`
        : `${cause.message} (${RAPFI_PHASE_LABEL[phase]}, after ${elapsedMs} ms)`,
      { cause },
    );
    this.name = 'RapfiMoveError';
    this.hung = hung;
  }
}

/**
 * A retry's START watchdog: the longer retry wait, cut to what the bot's clock
 * has left after the retry's search and per-move overhead, so a retry that hangs
 * at START is killed before the clock runs out. Null means no time for a retry:
 * the move fails closed. An untimed game (`leftMs` null) gets the full wait.
 */
export function rapfiRetryStartTimeoutMs(leftMs: number | null, movetimeMs: number): number | null {
  if (leftMs === null) return RAPFI_RETRY_START_TIMEOUT_MS;
  const roomMs = Math.floor(leftMs - movetimeMs - RAPFI_MOVE_OVERHEAD_MS);
  return roomMs >= RAPFI_MIN_RETRY_START_TIMEOUT_MS
    ? Math.min(RAPFI_RETRY_START_TIMEOUT_MS, roomMs)
    : null;
}

// All live Gomoku rooms share this cap. A slot is held until the child is reaped;
// withEngineProcess also accounts for it in the server-wide physical process cap.
const livePool = new UciEnginePool({
  name: 'rapfi-gomoku-pve',
  maxProcessesEnvVar: 'RAPFI_MAX_PROCESSES',
  queueTimeoutEnvVar: 'RAPFI_QUEUE_TIMEOUT_MS',
  // Four single-threaded 32 MB searches leave room under the shared physical
  // cap. Allow several Level 8 waves, including cold startup and child reaping,
  // rather than shedding valid queued turns at the harness's 5 s default.
  defaultMaxProcesses: 4,
  defaultQueueTimeoutMs: 30_000,
  queueTimeoutMessage: 'Rapfi PvE pool timed out',
});

type MoveOptions = GomokuAnalysisOptions & {
  isCurrent?: () => boolean;
  /** Clock-aware ceiling; the chosen tier's node/selection policy is unchanged. */
  movetimeMs?: number;
  /** START watchdog; a retry passes a longer one. `timeoutMs` overrides it. */
  startTimeoutMs?: number;
  /** Offline calibration supplies its recorded game seed; rooms derive it from id. */
  gameSeed?: number;
  /** Observe the successful native search without changing its commands or choice. */
  onSearch?: (search: { move: GomokuMove; lines: string[]; elapsedMs: number }) => void;
};
export type GomokuMoveProvider = (
  state: GomokuRoomState,
  engineId: string,
  options: MoveOptions,
) => Promise<GomokuMove | null>;
type GomokuEngineRoom = GomokuRuntimeRoom & { stopping?: boolean };
export type GomokuEngineContext = TenantLifecycleContext<
  GomokuColor,
  GomokuMove,
  GomokuRoomState,
  'gomoku',
  GomokuRuntimeRoom
>;

function rapfiTier(engineId: string): { level?: RapfiLevel; nodes?: number; timeMs: number } {
  if (!isGomokuEngineClientId(engineId)) throw new Error('Unknown Rapfi engine');
  return engineId === 'rapfi-strongest'
    ? RAPFI_STRONGEST
    : RAPFI_LEVELS.find((tier) => engineId === `rapfi-level-${tier.level}`)!;
}

export async function gomokuLiveEngineMove(
  state: GomokuRoomState,
  engineId: string,
  options: MoveOptions = {},
): Promise<GomokuMove | null> {
  const tier = rapfiTier(engineId);
  if (state.status.type !== 'playing') return null;
  const position: RapfiPosition = {
    turn: state.status.turn === 'black' ? 1 : 2,
    stones: state.board.flatMap((color, index) =>
      color
        ? [
            {
              x: index % 15,
              y: Math.floor(index / 15),
              player: color === 'black' ? (1 as const) : (2 as const),
            },
          ]
        : [],
    ),
  };
  const request =
    tier.level === undefined
      ? rapfiStrongestRequest(position)
      : rapfiLevelRequest(
          position,
          tier.level,
          rapfiPlySeed(options.gameSeed ?? rapfiGameSeed(state.id), state.ply),
        );
  // The top three rungs may think past their tier's time at a long clock (engine-time-budget.ts).
  const searchMs = Math.min(
    longClockCeilingCapMs(engineId, request.timeMs),
    Math.max(1, Math.floor(options.movetimeMs ?? request.timeMs)),
  );
  const release = await livePool.acquire();
  try {
    return await withEngineProcess(async (track) => {
      // A queued room may have paused, ended or taken back the searched turn.
      if (options.isCurrent && !options.isCurrent()) return null;
      // Wall clock, as the bot's game clock reads it.
      const started = Date.now();
      // 'spawn' until the OS reports the child running, then START, then search.
      let phase: RapfiMovePhase = 'spawn';
      const watched = async (reply: Promise<string[]>) => {
        try {
          return await reply;
        } catch (error) {
          throw new RapfiMoveError(
            phase,
            Date.now() - started,
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      };
      // A new process every call, retries included: the pool is only a count.
      const session = new RapfiSession(options, (child) => {
        track(child);
        child.once('spawn', () => {
          if (phase === 'spawn') phase = 'start';
        });
      });
      try {
        await watched(
          session.exchange(
            ['START 15'],
            (line) => line.trim() === 'OK',
            options.timeoutMs ?? options.startTimeoutMs ?? RAPFI_START_TIMEOUT_MS,
          ),
        );
        phase = 'search';
        const output = await watched(
          session.exchange(
            [
              'INFO thread_num 1',
              `INFO max_memory ${GOMOKU_ANALYSIS_HASH_BYTES}`,
              ...request.lines
                .slice(1)
                .map((line) =>
                  line.startsWith('INFO timeout_turn ') ? `INFO timeout_turn ${searchMs}` : line,
                ),
            ],
            (line) => /^\d+,\d+$/.test(line.trim()),
            // Each move starts a fresh process; Rapfi loads its net on the first
            // search. The engine's time budget does not cover cold startup.
            options.timeoutMs ?? searchMs + 2_000,
          ),
        );
        // Require a valid final move even when structured candidates choose it.
        const [x, y] = output.at(-1)!.trim().split(',').map(Number);
        const raw = parseGomokuMove(`${String.fromCharCode(97 + x!)}${y! + 1}`);
        if (!raw || !gomokuTenant.rules.isLegalMove(state, raw))
          throw new Error('Rapfi returned an illegal placement');
        const selected = request.choice
          ? selectRapfiMove(position, parseRapfiOutput(output), request.choice)
          : { x: x!, y: y! };
        const move = parseGomokuMove(`${String.fromCharCode(97 + selected.x)}${selected.y + 1}`);
        if (!move || !gomokuTenant.rules.isLegalMove(state, move))
          throw new Error('Rapfi returned an illegal placement');
        options.onSearch?.({ move, lines: output, elapsedMs: Date.now() - started });
        return move;
      } finally {
        // No parked network or hash memory between turns, including failures.
        await session.close();
      }
    });
  } finally {
    release();
  }
}

const thinking = new WeakSet<GomokuRuntimeRoom>();

function engineSeat(room: GomokuRuntimeRoom): GomokuColor | null {
  for (const seat of gomokuTenant.colors)
    if (isGomokuEngineClientId(room.projection.seats[seat])) return seat;
  return null;
}

function engineToMove(room: GomokuEngineRoom, seat: GomokuColor): boolean {
  const { state, seats, clock } = room.projection;
  return (
    !room.stopping &&
    !room.projection.paused &&
    !room.rated &&
    !room.projection.rated &&
    state.status.type === 'playing' &&
    state.status.turn === seat &&
    Boolean(seats.black && seats.white) &&
    (!clock || tenantClockRemainingMs(clock, seat, Date.now()) > 0)
  );
}

export function scheduleGomokuEngineMove(
  ctx: GomokuEngineContext,
  room: GomokuRuntimeRoom,
  provider: GomokuMoveProvider = gomokuLiveEngineMove,
): void {
  const seat = engineSeat(room);
  if (room.engineTimer || thinking.has(room) || seat === null || !engineToMove(room, seat)) return;
  // At once, unless the bot's last move write failed: then it backs off (#1396).
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void playGomokuEngineMoveIfReady(ctx, room, provider).catch((error: Error) => {
      reportEngineTrouble({
        kind: 'gomoku_engine_move_failure',
        variant: 'gomoku',
        effect: 'bot-stuck',
        roomId: room.id,
        error: engineErrorText(error),
      });
    });
  }, engineRetryDelayMs(room));
  room.engineTimer.unref();
}

export async function playGomokuEngineMoveIfReady(
  ctx: GomokuEngineContext,
  room: GomokuRuntimeRoom,
  provider: GomokuMoveProvider = gomokuLiveEngineMove,
): Promise<void> {
  const seat = engineSeat(room);
  if (thinking.has(room) || seat === null || !engineToMove(room, seat)) return;
  const state = room.projection.state;
  const engineId = room.projection.seats[seat]!;
  // Reconnects append seat-assigned without changing the searched position.
  // Compare the turn/ply/board so metadata cannot repeatedly discard replies.
  const samePosition = () =>
    room.projection.state.ply === state.ply &&
    room.projection.state.board.every((color, index) => color === state.board[index]);
  const turn = createReplyTurn(
    room,
    () => engineToMove(room, seat) && room.projection.seats[seat] === engineId,
    samePosition,
  );
  const isCurrent = turn.current;
  const startedAt = Date.now();
  const clock = room.projection.clock;
  const remainingMs = clock ? tenantClockRemainingMs(clock, seat, Date.now()) : null;
  const tier = rapfiTier(engineId);
  const paceInput = {
    variant: 'gomoku',
    initialMs: clock?.initialMs,
    correspondence: room.projection.timeControl?.daysPerMove !== undefined,
    roomId: room.id,
    ply: state.ply,
    // The bot only moves while playing, where every empty point is legal.
    legalCount: state.board.filter((point) => point === null).length,
    remainingMs,
    incrementMs: clock?.incrementMs ?? 0,
    engineVsEngine: gomokuTenant.colors.every((color) =>
      isGomokuEngineClientId(room.projection.seats[color]),
    ),
  };
  const budgetInput = {
    ...paceInput,
    engineId,
    ceilingMs: tier.timeMs,
    flatReserveMs: 1_000,
    floorMs: 50,
    // A fresh Rapfi process per move: start-up and net load cost about 60 ms of
    // wall time beyond the search (engine-low-clock.ts), so a fast clock spends that too.
    moveOverheadMs: RAPFI_MOVE_OVERHEAD_MS,
  };
  let movetimeMs = liveBotMoveTime(budgetInput).movetimeMs;
  if (movetimeMs <= 0 || !isCurrent()) return;
  let budgetExhausted = false;
  let lastSearch: UciEval | null = null;
  // The first attempt keeps the provider's START watchdog; a retry sets its own.
  let startTimeoutMs: number | undefined;
  let lastFailure: RapfiMoveError | null = null;
  thinking.add(room);
  try {
    const {
      chosen: move,
      aborted,
      attempts,
    } = await resolveValidatedEngineMove<GomokuMove>({
      maxAttempts: RAPFI_MAX_ATTEMPTS,
      // Each retry spawns a fresh process (gomokuLiveEngineMove). Its START
      // watchdog is cut to the clock the bot has left, as the search budget is
      // (liveBotMoveTime over the time already spent), so a retry cannot run the
      // clock out; with no time left for one the move fails closed now (#1454).
      shouldRetry: (attempts) => {
        const waitedMs = Date.now() - startedAt;
        const nextMovetimeMs = liveBotMoveTime({ ...budgetInput, waitedMs }).movetimeMs;
        // An empty clock: requestMove skips the turn as before and the clock ends the game.
        if (nextMovetimeMs <= 0) return true;
        if (attempts.length >= 2 && !lastFailure?.hung) return false;
        const timeoutMs = rapfiRetryStartTimeoutMs(
          remainingMs === null ? null : remainingMs - waitedMs,
          nextMovetimeMs,
        );
        if (timeoutMs === null) return false;
        startTimeoutMs = timeoutMs;
        return true;
      },
      requestMove: async () => {
        lastFailure = null;
        movetimeMs = liveBotMoveTime({
          ...budgetInput,
          waitedMs: Date.now() - startedAt,
        }).movetimeMs;
        if (movetimeMs <= 0) {
          budgetExhausted = true;
          return null;
        }
        try {
          return (
            (
              await provider(state, engineId, {
                isCurrent,
                movetimeMs,
                ...(startTimeoutMs === undefined ? {} : { startTimeoutMs }),
                onSearch: ({ move, lines }) => {
                  const chosen = parseRapfiOutput(lines).find(
                    (candidate) =>
                      String.fromCharCode(97 + candidate.move.x) + (candidate.move.y + 1) ===
                      move.to,
                  );
                  if (chosen)
                    lastSearch = {
                      best: move.to,
                      cp: chosen.forcedFive ? null : chosen.eval,
                      mate: chosen.forcedFive
                        ? (chosen.forcedFive.result === 'win' ? 1 : -1) *
                          Math.max(1, Math.ceil(chosen.forcedFive.plies / 2))
                        : null,
                      depth: chosen.depth,
                      nodes: chosen.totalNodes,
                      timeMs: chosen.timeMs,
                      pv: chosen.pv.map(
                        (point) => `${String.fromCharCode(97 + point.x)}${point.y + 1}`,
                      ),
                    };
                },
              })
            )?.to ?? null
          );
        } catch (error) {
          if (error instanceof RapfiMoveError) lastFailure = error;
          throw error;
        }
      },
      validate: (to) => {
        const candidate = parseGomokuMove(to);
        return candidate && gomokuTenant.rules.isLegalMove(state, candidate) ? candidate : null;
      },
      stillOnTurn: () => !budgetExhausted && isCurrent(),
      onReject: ({ attempt, reason, error }) =>
        logger.warn(
          {
            kind: 'gomoku_engine_move_rejected',
            room_id: room.id,
            attempt,
            reason,
            error,
            // Where a failed attempt stopped (spawn, start, search) and its wall time.
            phase: lastFailure?.phase ?? null,
            elapsed_ms: lastFailure?.elapsedMs ?? null,
            start_timeout_ms: startTimeoutMs ?? RAPFI_START_TIMEOUT_MS,
          },
          'Rapfi move rejected',
        ),
    });
    if (aborted) return;
    // Drain writes queued while awaiting the previous tail too. The stale-turn
    // check and enqueue below must follow every earlier pause/move/resignation.
    let writes: Promise<void>;
    do {
      writes = room.pendingWrites;
      await writes;
    } while (writes !== room.pendingWrites);
    if (!isCurrent()) return;
    // Engine forfeits use the shared engineFailureAbort summary path. Unlike
    // seat-resigned, they are excluded from results and ratings, even after the
    // pregame game-aborted window has closed. Never award an infrastructure win.

    const thinkTimeMs = Date.now() - startedAt;
    const search = lastSearch as UciEval | null;
    const pace = replyPace({
      ...paceInput,
      cp: search?.cp ?? null,
      mate: search?.mate ?? null,
      computeMs: thinkTimeMs,
      ...(move === null ? { enabled: false } : {}),
    });
    if (!(await turn.wait(pace.waitMs))) return;
    do {
      writes = room.pendingWrites;
      await writes;
    } while (writes !== room.pendingWrites);
    if (!isCurrent()) return;
    const event = move
      ? { type: 'move-played' as const, at: Date.now(), roomId: room.id, color: seat, move }
      : { type: 'seat-forfeited' as const, at: Date.now(), roomId: room.id, color: seat };
    if (!move)
      reportEngineTrouble({
        kind: 'gomoku_engine_failed_closed',
        variant: 'gomoku',
        effect: 'game-ended',
        roomId: room.id,
        engineId,
        ply: state.ply,
        error: attemptErrorText(attempts),
      });
    queueEngineDecision(room, {
      ...buildLiveEngineDecisionPayload({
        variant: 'gomoku',
        roomId: room.id,
        engineId,
        engineVersion: gomokuTenant.engine!.engineVersion!(engineId)!,
        seat,
        ply: state.ply,
        budgetMs: movetimeMs,
        remainingMs,
        incrementMs: paceInput.incrementMs,
        tier: { nodes: tier.nodes, movetimeMs: tier.timeMs },
        search: lastSearch,
        thinkTimeMs,
        attempts,
        move: move?.to ?? null,
        legalCount: paceInput.legalCount,
      }),
      ...replyPacePayload(pace),
    });
    const seq = await writeEngineEvent(room, () => ctx.appendEvent(room, event));
    if (seq >= 0) ctx.broadcastEventAppended(room, event, seq);
  } finally {
    thinking.delete(room);
    // Pause/resume/undo can change the turn while a search is in flight.
    // Their scheduler saw `thinking`; arrange the current turn after cleanup.
    // Room disposal cancels the reply turn and must never restart its scheduler.
    if (!turn.cancelled()) scheduleGomokuEngineMove(ctx, room, provider);
  }
}
