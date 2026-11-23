// Server-side replies for the Chinese checkers bot (#1232). The search runs in
// a worker thread (chinese-checkers-bot-worker.ts); each level's node budget
// bounds it (level 8, the largest, about 0.7 s a move), with a 2 s backstop.
import {
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  chineseCheckersEngineLevel,
  chineseCheckersKernelState,
} from '@mistboard/game';
import { chineseCheckersBotSearchWorker } from './chinese-checkers-bot-worker.js';
import {
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
  isChineseCheckersEngineClientId,
} from './chinese-checkers-tenant.js';
import { createReplyTurn } from './engine-reply-pacing.js';
import { logger } from './obs.js';
import type { TenantLifecycleContext } from './variant-tenant/lifecycle.js';
import { tenantClockRemainingMs } from './variant-tenant/runtime.js';

export type ChineseCheckersMoveProvider = (
  state: ChineseCheckersRoomState,
  level: number,
  seed: number,
) => Promise<ChineseCheckersMove | null>;

export type ChineseCheckersEngineContext = TenantLifecycleContext<
  ChineseCheckersSide,
  ChineseCheckersMove,
  ChineseCheckersRoomState,
  'chinese-checkers',
  ChineseCheckersRuntimeRoom
>;
type EngineRoom = ChineseCheckersRuntimeRoom & { stopping?: boolean };

/** A fast reply still waits this long, so the bot's move reads as a move. */
export const CHINESE_CHECKERS_MIN_REPLY_MS = 350;

export const workerMoveProvider: ChineseCheckersMoveProvider = async (state, level, seed) =>
  (await chineseCheckersBotSearchWorker.search(chineseCheckersKernelState(state), level, seed))
    .move;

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
): void {
  const seat = engineSeat(room);
  if (room.engineTimer || thinking.has(room) || seat === null || !engineToMove(room, seat)) return;
  room.engineTimer = setTimeout(() => {
    room.engineTimer = null;
    void playChineseCheckersEngineMoveIfReady(ctx, room, provider).catch((error: Error) => {
      logger.error(
        { kind: 'chinese_checkers_engine_move_failure', room_id: room.id, error: error.message },
        'Chinese checkers engine move failure',
      );
    });
  }, 0);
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
  thinking.add(room);
  try {
    let move: ChineseCheckersMove | null = null;
    try {
      const candidate = await provider(state, level, chineseCheckersReplySeed(room.id, state.ply));
      // The searcher mirrors the kernel; the referee still checks every reply.
      move =
        candidate && chineseCheckersTenant.rules.isLegalMove(state, candidate) ? candidate : null;
      if (candidate && !move)
        logger.warn(
          { kind: 'chinese_checkers_engine_move_rejected', room_id: room.id, ply: state.ply },
          'Chinese checkers bot returned an illegal move',
        );
    } catch (error) {
      logger.warn(
        {
          kind: 'chinese_checkers_engine_search_failed',
          room_id: room.id,
          error: (error as Error).message,
        },
        'Chinese checkers bot search failed',
      );
    }
    await drainWrites(room);
    if (!turn.current()) return;
    if (!(await turn.wait(CHINESE_CHECKERS_MIN_REPLY_MS - (Date.now() - startedAt)))) return;
    await drainWrites(room);
    if (!turn.current()) return;
    // An engine that cannot answer forfeits through the engine-failure path
    // (engineFailureAbort): recorded as a failure, never a win for the human.
    const event = move
      ? { type: 'move-played' as const, at: Date.now(), roomId: room.id, color: seat, move }
      : { type: 'seat-forfeited' as const, at: Date.now(), roomId: room.id, color: seat };
    const seq = await ctx.appendEvent(room, event);
    if (seq >= 0) ctx.broadcastEventAppended(room, event, seq);
  } finally {
    thinking.delete(room);
    if (!turn.cancelled()) scheduleChineseCheckersEngineMove(ctx, room, provider);
  }
}
