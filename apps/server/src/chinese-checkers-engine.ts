// Server-side replies for the Chinese checkers bot (#1232). The search runs in
// a worker thread (chinese-checkers-bot-worker.ts), through the engine registry
// (@mistboard/game chineseCheckersEngines), so the engine the level table names
// for a level is the one that plays it; each level's node budget
// bounds it (level 8, the largest, about 0.7 s a move), with a 2 s backstop.
import {
  CHINESE_CHECKERS_BOT_BACKSTOP_MS,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  chineseCheckersEngineLevel,
  chineseCheckersKernelState,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { chineseCheckersBotSearchWorker } from './chinese-checkers-bot-worker.js';
import {
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
  isChineseCheckersEngineClientId,
} from './chinese-checkers-tenant.js';
import { LOW_CLOCK, lowClockOverheadMs, turnAllowanceMs } from './engine-low-clock.js';
import {
  createReplyTurn,
  PACING,
  pacingClockReserveMs,
  type ReplyPaceInput,
  replyPace,
} from './engine-reply-pacing.js';
import { engineErrorText, reportEngineTrouble } from './engine-trouble-alert.js';
import { engineRetryDelayMs, writeEngineEvent } from './engine-write-backoff.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';
import { tenantClockRemainingMs } from './variant-tenant/runtime.js';

export type ChineseCheckersMoveProvider = (
  state: ChineseCheckersRoomState,
  level: number,
  seed: number,
  /** The most the search may take; undefined with no clock on the bot. */
  timeMs?: number,
) => Promise<ChineseCheckersMove | null>;

export type ChineseCheckersEngineContext = TenantLifecycleContext<
  ChineseCheckersSide,
  ChineseCheckersMove,
  ChineseCheckersRoomState,
  'chinese-checkers',
  ChineseCheckersRuntimeRoom
>;
type EngineRoom = ChineseCheckersRuntimeRoom & { stopping?: boolean };

/**
 * The bot's reply waits on the shared pacing every first-party bot uses
 * (engine-reply-pacing.ts, #389/#1062): a short beat, a thinking pause scaled
 * by the clock and the number of legal moves, none on a short clock, and none
 * in correspondence or between two engines. With shared pacing switched off
 * (MISTBOARD_BOT_PACING), a reply still waits this beat, so the player sees
 * their own marble land before the bot's moves; it shrinks with the bot's
 * clock below `FALLBACK_FULL_CLOCK_MS` and is gone under the pacing low-clock
 * line.
 */
export const CHINESE_CHECKERS_FALLBACK_BEAT_MS = 800;
const FALLBACK_FULL_CLOCK_MS = 60_000;

export type ChineseCheckersReplyPaceInput = Omit<ReplyPaceInput, 'variant' | 'cp' | 'mate'>;
export type ChineseCheckersReplyPacer = (input: ChineseCheckersReplyPaceInput) => number;

/** How long a found move is held before it goes out, in ms. Pure: the clock is the input. */
export const chineseCheckersReplyWaitMs: ChineseCheckersReplyPacer = (input) => {
  // The search reports a heuristic score, not centipawns, so the eval-based
  // rules (decided game, level game) read no eval.
  const pace = replyPace({ ...input, variant: 'chinese-checkers', cp: null, mate: null });
  if (pace.reason !== 'off') return pace.waitMs;
  let beatMs = CHINESE_CHECKERS_FALLBACK_BEAT_MS;
  let usableMs = Number.POSITIVE_INFINITY;
  if (input.remainingMs !== null) {
    const leftMs = input.remainingMs - input.computeMs;
    if (leftMs < PACING.lowClockMs) return 0;
    beatMs *= Math.min(1, leftMs / FALLBACK_FULL_CLOCK_MS);
    usableMs = Math.max(0, leftMs - pacingClockReserveMs(input.initialMs));
  }
  return Math.round(Math.max(0, Math.min(beatMs - input.computeMs, usableMs)));
};

/**
 * The most one search may take: the turn's share of the bot's clock
 * (turnAllowanceMs, as for every other bot), so the top level searches less as
 * its clock runs down and never flags (#1485). Its position budget usually ends
 * it first. Undefined with no clock on the bot, where the 2 s backstop stands.
 */
export function chineseCheckersSearchMs(
  input: Omit<ChineseCheckersReplyPaceInput, 'computeMs'>,
): number | undefined {
  const { remainingMs, initialMs, incrementMs, ply, legalCount } = input;
  if (remainingMs === null || !initialMs || input.correspondence) return undefined;
  const variant = 'chinese-checkers';
  const shareMs =
    turnAllowanceMs({ variant, ply, legalCount, initialMs, remainingMs, incrementMs }) -
    lowClockOverheadMs(variant);
  return Math.round(
    Math.min(CHINESE_CHECKERS_BOT_BACKSTOP_MS, Math.max(LOW_CLOCK.searchMs, shareMs)),
  );
}

export const workerMoveProvider: ChineseCheckersMoveProvider = async (state, level, seed, timeMs) =>
  (
    await chineseCheckersBotSearchWorker.search(
      chineseCheckersKernelState(state),
      level,
      seed,
      timeMs,
    )
  ).move;

/** A stable per-ply seed, so a game's bot choices replay from its room id. */
export function chineseCheckersReplySeed(roomId: string, ply: number): number {
  let hash = 2166136261;
  for (let i = 0; i < roomId.length; i += 1)
    hash = Math.imul(hash ^ roomId.charCodeAt(i), 16777619);
  return (Math.imul(hash ^ ply, 2654435761) >>> 0) & 0x7fffffff;
}

const thinking = new WeakSet<ChineseCheckersRuntimeRoom>();

function engineSeat(room: ChineseCheckersRuntimeRoom): ChineseCheckersSide | null {
  for (const seat of chineseCheckersTenant.colors)
    if (isChineseCheckersEngineClientId(room.projection.seats[seat])) return seat;
  return null;
}

function engineToMove(room: EngineRoom, seat: ChineseCheckersSide): boolean {
  const { state, seats, clock } = room.projection;
  return (
    !room.stopping &&
    !room.projection.paused &&
    !room.rated &&
    !room.projection.rated &&
    state.status.type === 'playing' &&
    state.status.turn === seat &&
    Boolean(seats.red && seats.blue) &&
    (!clock || tenantClockRemainingMs(clock, seat, Date.now()) > 0)
  );
}

export function scheduleChineseCheckersEngineMove(
  ctx: ChineseCheckersEngineContext,
  room: ChineseCheckersRuntimeRoom,
  provider: ChineseCheckersMoveProvider = workerMoveProvider,
  pacer: ChineseCheckersReplyPacer = chineseCheckersReplyWaitMs,
): void {
  const seat = engineSeat(room);
  if (room.engineTimer || thinking.has(room) || seat === null || !engineToMove(room, seat)) return;
  // At once, unless the bot's last move write failed: then it backs off (#1396).
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void playChineseCheckersEngineMoveIfReady(ctx, room, provider, pacer).catch((error: Error) => {
      reportEngineTrouble({
        kind: 'chinese_checkers_engine_move_failure',
        variant: 'chinese-checkers',
        effect: 'bot-stuck',
        roomId: room.id,
        error: engineErrorText(error),
      });
    });
  }, engineRetryDelayMs(room));
  room.engineTimer.unref();
}

async function drainWrites(room: ChineseCheckersRuntimeRoom): Promise<void> {
  let writes: Promise<void>;
  do {
    writes = room.pendingWrites;
    await writes;
  } while (writes !== room.pendingWrites);
}

export async function playChineseCheckersEngineMoveIfReady(
  ctx: ChineseCheckersEngineContext,
  room: ChineseCheckersRuntimeRoom,
  provider: ChineseCheckersMoveProvider = workerMoveProvider,
  pacer: ChineseCheckersReplyPacer = chineseCheckersReplyWaitMs,
): Promise<void> {
  const seat = engineSeat(room);
  if (thinking.has(room) || seat === null || !engineToMove(room, seat)) return;
  const state = room.projection.state;
  const engineId = room.projection.seats[seat]!;
  const level = chineseCheckersEngineLevel(engineId);
  if (level === null) return;
  // Reconnects append seat-assigned without changing the searched position.
  const samePosition = () =>
    room.projection.state.ply === state.ply &&
    room.projection.state.board.every((side, index) => side === state.board[index]);
  const turn = createReplyTurn(
    room,
    () => engineToMove(room, seat) && room.projection.seats[seat] === engineId,
    samePosition,
  );
  const startedAt = Date.now();
  const clock = room.projection.clock;
  const paceInput = {
    initialMs: clock?.initialMs,
    correspondence: room.projection.timeControl?.daysPerMove !== undefined,
    roomId: room.id,
    ply: state.ply,
    legalCount: getChineseCheckersLegalMoves(chineseCheckersKernelState(state)).length,
    // The bot's clock when its turn started; the hold below runs on it.
    remainingMs: clock ? tenantClockRemainingMs(clock, seat, startedAt) : null,
    incrementMs: clock?.incrementMs ?? 0,
    engineVsEngine: chineseCheckersTenant.colors.every((color) =>
      isChineseCheckersEngineClientId(room.projection.seats[color]),
    ),
  };
  thinking.add(room);
  try {
    let move: ChineseCheckersMove | null = null;
    let failure = 'the bot returned no move';
    try {
      const candidate = await provider(
        state,
        level,
        chineseCheckersReplySeed(room.id, state.ply),
        chineseCheckersSearchMs(paceInput),
      );
      // The searcher mirrors the kernel; the referee still checks every reply.
      move =
        candidate && chineseCheckersTenant.rules.isLegalMove(state, candidate) ? candidate : null;
      if (candidate && !move) failure = 'the bot returned an illegal move';
    } catch (error) {
      failure = engineErrorText(error);
    }
    await drainWrites(room);
    if (!turn.current()) return;
    // A forfeit goes out at once; a move waits out its pace.
    const waitMs = move ? pacer({ ...paceInput, computeMs: Date.now() - startedAt }) : 0;
    if (!(await turn.wait(waitMs))) return;
    await drainWrites(room);
    if (!turn.current()) return;
    // An engine that cannot answer forfeits through the engine-failure path
    // (engineFailureAbort): recorded as a failure, never a win for the human.
    const event = move
      ? { type: 'move-played' as const, at: Date.now(), roomId: room.id, color: seat, move }
      : { type: 'seat-forfeited' as const, at: Date.now(), roomId: room.id, color: seat };
    if (!move)
      reportEngineTrouble({
        kind: 'chinese_checkers_engine_failed_closed',
        variant: 'chinese-checkers',
        effect: 'game-ended',
        roomId: room.id,
        engineId,
        ply: state.ply,
        error: failure,
      });
    const seq = await writeEngineEvent(room, () => ctx.appendEvent(room, event));
    if (seq >= 0) ctx.broadcastEventAppended(room, event, seq);
  } finally {
    thinking.delete(room);
    if (!turn.cancelled()) scheduleChineseCheckersEngineMove(ctx, room, provider, pacer);
  }
}
