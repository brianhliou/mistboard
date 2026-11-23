// Live-room wrapper around the Chinese checkers kernel (#1232): the shape the
// server's generic tenant runtime reads (status with `turn`, moveNumber,
// lastMove) and the player view a client renders. One rule set: the kernel
// defaults, filled-target win. Perfect information, so the view hides nothing
// but the repetition table, which is bookkeeping the client never needs.
import type { AbortReason } from './types.js';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersRejection,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  type ChineseCheckersStatus,
  chineseCheckersMovePath,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
} from './variants-chinese-checkers.js';

export type ChineseCheckersFinishReason =
  | Extract<ChineseCheckersStatus, { type: 'finished' }>['reason']
  | 'timeout'
  | 'resignation'
  | 'abandonment'
  | 'agreement';

export type ChineseCheckersRoomStatus =
  | { readonly type: 'playing'; readonly turn: ChineseCheckersSide }
  | {
      readonly type: 'finished';
      readonly winner: ChineseCheckersSide | null;
      readonly reason: ChineseCheckersFinishReason;
    }
  | { readonly type: 'aborted'; readonly reason: AbortReason };

/** The last move with the holes it passed through, origin and destination included. */
export type ChineseCheckersLastMove = ChineseCheckersMove & { readonly path: readonly number[] };

export type ChineseCheckersRoomState = Omit<ChineseCheckersState, 'status'> & {
  readonly id: string;
  readonly moveNumber: number;
  readonly lastMove: ChineseCheckersLastMove | null;
  readonly status: ChineseCheckersRoomStatus;
};

export type ChineseCheckersPlayerView = Omit<ChineseCheckersRoomState, 'repetitions'> & {
  readonly perspective: ChineseCheckersSide;
  readonly legalMoves: readonly ChineseCheckersMove[];
};

export const CHINESE_CHECKERS_ENGINE_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type ChineseCheckersEngineLevel = (typeof CHINESE_CHECKERS_ENGINE_LEVELS)[number];
export type ChineseCheckersEngineId = `chinese-checkers-level-${ChineseCheckersEngineLevel}`;
export const CHINESE_CHECKERS_ENGINE_IDS: readonly ChineseCheckersEngineId[] =
  CHINESE_CHECKERS_ENGINE_LEVELS.map((level) => `chinese-checkers-level-${level}` as const);
const ENGINE_ID_SET: ReadonlySet<string> = new Set(CHINESE_CHECKERS_ENGINE_IDS);

export function isChineseCheckersEngineId(
  id: string | null | undefined,
): id is ChineseCheckersEngineId {
  return typeof id === 'string' && ENGINE_ID_SET.has(id);
}

/** The bot level an engine id names, or null for anything else. */
export function chineseCheckersEngineLevel(
  id: string | null | undefined,
): ChineseCheckersEngineLevel | null {
  if (!isChineseCheckersEngineId(id)) return null;
  return Number(id.slice('chinese-checkers-level-'.length)) as ChineseCheckersEngineLevel;
}

export function isChineseCheckersSide(value: unknown): value is ChineseCheckersSide {
  return value === 'red' || value === 'blue';
}

function roomStatus(state: ChineseCheckersState): ChineseCheckersRoomStatus {
  return state.status.type === 'playing' ? { type: 'playing', turn: state.turn } : state.status;
}

export function createChineseCheckersRoomState(id: string): ChineseCheckersRoomState {
  const initial = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  return { ...initial, id, moveNumber: 1, lastMove: null, status: roomStatus(initial) };
}

/** The kernel state behind a room, for the rules and the bot. */
export function chineseCheckersKernelState(state: ChineseCheckersRoomState): ChineseCheckersState {
  const { id: _id, moveNumber: _moveNumber, lastMove: _lastMove, status, ...rest } = state;
  return {
    ...rest,
    status:
      status.type === 'playing'
        ? { type: 'playing' }
        : status.type === 'finished' &&
            (status.reason === 'home' ||
              status.reason === 'no-moves' ||
              status.reason === 'repetition' ||
              status.reason === 'ply-cap')
          ? (status as ChineseCheckersStatus)
          : // A runtime ending (clock, resignation, abort) has no kernel status;
            // a drawn ply cap is the closest "no more moves" the kernel knows.
            { type: 'finished', winner: null, reason: 'ply-cap' },
  };
}

export type ChineseCheckersRoomMoveResult =
  | { readonly ok: true; readonly state: ChineseCheckersRoomState }
  | { readonly ok: false; readonly reason: ChineseCheckersRejection };

export function applyChineseCheckersRoomMove(
  state: ChineseCheckersRoomState,
  move: ChineseCheckersMove,
): ChineseCheckersRoomMoveResult {
  if (state.status.type !== 'playing') return { ok: false, reason: 'game-over' };
  const kernel = chineseCheckersKernelState(state);
  const path = chineseCheckersMovePath(kernel, move);
  const result = applyChineseCheckersMove(kernel, move);
  if (!result.ok) return result;
  const next = result.state;
  return {
    ok: true,
    state: {
      ...next,
      id: state.id,
      moveNumber: 1 + Math.floor(next.ply / 2),
      lastMove: { from: move.from, to: move.to, path: path ?? [move.from, move.to] },
      status: roomStatus(next),
    },
  };
}

export function getChineseCheckersPlayerView(
  state: ChineseCheckersRoomState,
  perspective: ChineseCheckersSide,
  spectator = false,
): ChineseCheckersPlayerView {
  const { repetitions: _repetitions, ...rest } = state;
  return {
    ...rest,
    perspective,
    legalMoves:
      !spectator && state.status.type === 'playing' && state.status.turn === perspective
        ? getChineseCheckersLegalMoves(chineseCheckersKernelState(state))
        : [],
  };
}
