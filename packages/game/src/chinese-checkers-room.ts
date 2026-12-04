// Live-room wrapper around the Chinese checkers kernel (#1232): the shape the
// server's generic tenant runtime reads (status with `turn`, moveNumber,
// lastMove) and the player view a client renders. One rule set, the kernel
// defaults, except the starting-corner deadline, which a game takes from its
// setup stamp (a game recorded before the stamp has none). Perfect
// information, so the view hides nothing but the repetition table, which is
// bookkeeping the client never needs.
import type { AbortReason } from './types.js';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersRejection,
  type ChineseCheckersRules,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  type ChineseCheckersStatus,
  chineseCheckersMovePath,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
  parseChineseCheckersPosition,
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

/**
 * The levels a player is offered and a new game may be started against. Level 8
 * stays a known engine id (a game recorded against it still loads, names its
 * bot and replays; analysis and the rating ladder keep its config) but is
 * reserved for a future network bot: decided 2026-12-03, as today it is the
 * same search as level 7 (#1232).
 */
export const CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS = [
  1, 2, 3, 4, 5, 6, 7,
] as const satisfies readonly ChineseCheckersEngineLevel[];
export const CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS: readonly ChineseCheckersEngineId[] =
  CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS.map(
    (level) => `chinese-checkers-level-${level}` as const,
  );
const PLAYABLE_ENGINE_ID_SET: ReadonlySet<string> = new Set(CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS);

/** Whether a new game may be started against this engine id. */
export function isChineseCheckersPlayableEngineId(
  id: string | null | undefined,
): id is ChineseCheckersEngineId {
  return typeof id === 'string' && PLAYABLE_ENGINE_ID_SET.has(id);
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

/** A new room at the start. The rules are required: a replay builds from the
 *  rules the game was played under (its served `rules` or setup stamp), never
 *  from today's defaults. */
export function createChineseCheckersRoomState(
  id: string,
  rules: ChineseCheckersRules,
): ChineseCheckersRoomState {
  const initial = createChineseCheckersGame(rules);
  return { ...initial, id, moveNumber: 1, lastMove: null, status: roomStatus(initial) };
}

/** A room state at a hand-set position (a study chapter's root): the kernel
 *  position string read back, Red or Blue to move, no last move, under the
 *  current rules unless others are given (its deadline counts from the root).
 *  Null for a string the kernel refuses. */
export function chineseCheckersRoomStateFromPosition(
  id: string,
  position: string,
  rules: ChineseCheckersRules = CHINESE_CHECKERS_DEFAULT_RULES,
): ChineseCheckersRoomState | null {
  const parsed = parseChineseCheckersPosition(position, rules);
  if (!parsed.ok) return null;
  const state = parsed.state;
  return {
    ...state,
    id,
    moveNumber: 1 + Math.floor(state.ply / 2),
    lastMove: null,
    status: roomStatus(state),
  };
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
              status.reason === 'home-deadline' ||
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
