// Go room state for the live tenant (#1231, slice 4): the kernel's GoState
// plus the room's status and the scoring agreement. The kernel owns legality,
// captures, ko and superko; this file owns what happens after two passes.
//
// Scoring: the second pass carries the server's dead-stone proposal (stamped
// by the server, so replay reads the same set back). Either seat may then
// toggle a group, which clears both acceptances; when both seats accept, the
// area score is final. An accept names the marking it agrees to and is refused
// when the table has changed since, so a marking switched under a click is
// never agreed.
//
// Either seat may resume play instead, which keeps the kernel's turn (the
// player who would have moved after the passes). That happens once a game:
// after it, the next two passes end the game on the server's count, with no
// second round of marking. A player the count wrongs captures the dead stones
// before passing, and a player who only disputes to stall runs out of ways to.
//
// Scoring has a turn of its own, `status.turn`: the seat that owes an answer,
// whose clock runs. It starts with the kernel's turn, and any accept or toggle
// hands it to the other seat unless that seat has already accepted. A clock
// that runs out there loses nothing: the server plays `settle`, and its own
// proposal is the count. So waiting gains nothing, and nobody can mark the
// other side's living stones dead and sit on it.
//
// Every seat-specific move carries `by`, stamped by the server: in scoring
// both seats may act, and the tenant's applyMove sees only state and move.

import { estimateGoDeadStones, goBotSeed } from './go-bot.js';
import type { AbortReason } from './types.js';
import {
  checkGoMove,
  createGoState,
  finalizeGo,
  GO_DEFAULT_KOMI,
  type GoBoardSize,
  type GoColor,
  type GoMoveRejection,
  type GoScore,
  type GoState,
  getGoLegalPoints,
  goResultString,
  parseGoPoint,
  parseGoPosition,
  playGoMove,
  replayGoMoves,
  resumeGoPlay,
  scoreGo,
} from './variants-go.js';

/** The only board this slice serves. */
export const GO_ROOM_SIZE: GoBoardSize = 9;

export type GoRoomEndReason = 'score' | 'timeout' | 'resignation' | 'abandonment';

export type GoRoomStatus =
  | { readonly type: 'playing'; readonly turn: GoColor }
  | { readonly type: 'finished'; readonly winner: GoColor | null; readonly reason: GoRoomEndReason }
  | { readonly type: 'aborted'; readonly reason: AbortReason };

export type GoScoringState = {
  /** Stones marked dead, ascending. */
  readonly dead: readonly number[];
  readonly accepted: { readonly black: boolean; readonly white: boolean };
  /** The server's own count, which `settle` scores. */
  readonly proposal: readonly number[];
};

export type GoRoomMove =
  | { readonly type: 'place'; readonly point: number }
  /** `dead` is the server's proposal, present only on the pass that ends play. */
  | { readonly type: 'pass'; readonly dead?: readonly number[] }
  | { readonly type: 'toggle-dead'; readonly point: number; readonly by?: GoColor }
  /** `dead` is the marking agreed to. Always on a client's accept and on a
   * logged one; a server-side caller may leave it out and means the table. */
  | { readonly type: 'accept'; readonly by?: GoColor; readonly dead?: readonly number[] }
  | { readonly type: 'resume'; readonly by?: GoColor }
  /** The server's: score its own proposal, whatever is marked. Never parsed
   *  from a client message. */
  | { readonly type: 'settle' };

export type GoRoomState = {
  readonly id: string;
  readonly go: GoState;
  /** Stays 'playing' through the scoring phase: the game is not over yet. */
  readonly status: GoRoomStatus;
  /** Full-move number from 1, counted from stones and passes only. */
  readonly moveNumber: number;
  readonly lastMove?: GoRoomMove;
  readonly scoring: GoScoringState | null;
  /** `go.moves.length` when play resumed. Set once: the next two passes end
   *  the game on the server's count. */
  readonly resumedAt?: number;
};

/** GoState as it crosses the wire: the history map does not survive JSON. */
export type GoWireGame = Omit<GoState, 'history'>;

export type GoPlayerView = Omit<GoRoomState, 'go'> & {
  readonly game: GoWireGame;
  readonly perspective: GoColor;
  readonly spectator: boolean;
  /** Points the viewer may place on now; [] when it is not their turn. */
  readonly legalPoints: readonly number[];
  /** The area count for the current dead set, in scoring. */
  readonly score: GoScore | null;
};

export function isGoColor(value: unknown): value is GoColor {
  return value === 'black' || value === 'white';
}

function other(color: GoColor): GoColor {
  return color === 'black' ? 'white' : 'black';
}

function moveNumberFor(go: GoState): number {
  return 1 + Math.floor(go.moves.length / 2);
}

/** The komi of every room created before the room-created event carried one
 *  (2026-12-09): those logs have no setup and were played at 7.5. */
export const GO_ROOM_LEGACY_KOMI = 7.5;

/** A room's setup, logged on its room-created event: the komi it is played at,
 *  so a later change of the default never rescores a game already played. */
export type GoRoomSetup = { readonly komi: number };

/** The setup a new room is created with. */
export function goRoomSetup(): GoRoomSetup {
  return { komi: GO_DEFAULT_KOMI };
}

/** The komi a logged setup names: the legacy 7.5 for a log with none, and a
 *  throw for a setup that is not one (the replay guard turns that into an
 *  unreplayable game, never a silent default). */
export function goRoomKomiFromSetup(setup: unknown): number {
  if (setup === undefined) return GO_ROOM_LEGACY_KOMI;
  const komi =
    typeof setup === 'object' && setup !== null && 'komi' in setup ? setup.komi : undefined;
  if (typeof komi !== 'number' || !Number.isFinite(komi) || !Number.isInteger(komi * 2))
    throw new Error('go: invalid room setup');
  return komi;
}

export function createGoRoomState(id: string, komi: number = GO_DEFAULT_KOMI): GoRoomState {
  const go = createGoState({ size: GO_ROOM_SIZE, komi });
  return {
    id,
    go,
    status: { type: 'playing', turn: go.turn },
    moveNumber: 1,
    scoring: null,
  };
}

/** A stable 32-bit seed for a room, so the dead-stone proposal replays. */
export function goRoomSeed(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The server's dead-stone proposal for a game that just entered scoring. */
export function proposeGoDeadStones(roomId: string, go: GoState): number[] {
  return estimateGoDeadStones(go, { seed: goBotSeed(goRoomSeed(roomId), go.moves.length) });
}

function groupAt(go: GoState, point: number): number[] {
  const color = go.board[point];
  if (!color) return [];
  const { size, board } = go;
  const seen = new Set<number>([point]);
  const stack = [point];
  while (stack.length) {
    const p = stack.pop()!;
    const col = p % size;
    const neighbours = [p - size, p + size];
    if (col > 0) neighbours.push(p - 1);
    if (col < size - 1) neighbours.push(p + 1);
    for (const q of neighbours) {
      if (q < 0 || q >= board.length || seen.has(q) || board[q] !== color) continue;
      seen.add(q);
      stack.push(q);
    }
  }
  return [...seen];
}

/** Toggle the group under `point`: a dead stone revives its group, a live one kills it. */
export function toggleGoRoomDead(
  go: GoState,
  dead: readonly number[],
  point: number,
): number[] | null {
  if (!go.board[point]) return null;
  const next = new Set(dead);
  const revive = next.has(point);
  for (const q of groupAt(go, point)) {
    if (revive) next.delete(q);
    else next.add(q);
  }
  return [...next].sort((a, b) => a - b);
}

function validDead(go: GoState, dead: unknown): dead is readonly number[] {
  return (
    Array.isArray(dead) &&
    dead.every((p) => Number.isInteger(p) && p >= 0 && p < go.board.length && go.board[p]) &&
    scoreGo(go, dead as number[]).ok
  );
}

function sameDead(a: readonly number[], b: readonly number[]): boolean {
  const marked = new Set(a);
  return marked.size === b.length && b.every((point) => marked.has(point));
}

/** Whether `seat` may act now: in play the kernel's turn decides, in scoring both seats may. */
export function goRoomSeatMayAct(state: GoRoomState, seat: GoColor): boolean {
  if (state.status.type !== 'playing') return false;
  if (state.go.phase === 'scoring') return true;
  return state.go.turn === seat;
}

/** The clock runs for the seat to move in play, and in scoring for the seat
 *  that owes an answer. */
export function goRoomClockOwner(state: GoRoomState): GoColor | null {
  return state.status.type === 'playing' ? state.status.turn : null;
}

/** What a run-out clock plays instead of losing: in scoring, the server's count. */
export function goRoomClockExpiryMove(state: GoRoomState): GoRoomMove | null {
  return state.status.type === 'playing' && state.go.phase === 'scoring'
    ? { type: 'settle' }
    : null;
}

/**
 * Apply one move. Returns the same state object when the move is refused, so
 * callers can test legality by identity (the Gomoku room's convention).
 */
export function applyGoRoomMove(state: GoRoomState, move: GoRoomMove): GoRoomState {
  if (state.status.type !== 'playing') return state;
  const { go } = state;
  if (go.phase === 'play') {
    if (move.type === 'place') {
      const played = playGoMove(go, { type: 'place', point: move.point });
      if (!played.ok) return state;
      return playedState(state, played.state, move, null);
    }
    if (move.type === 'pass') {
      const played = playGoMove(go, { type: 'pass' });
      if (!played.ok) return state;
      if (played.state.phase !== 'scoring') {
        if (move.dead !== undefined) return state;
        return playedState(state, played.state, move, null);
      }
      // The pass that ends play must carry the proposal.
      if (!validDead(played.state, move.dead)) return state;
      const dead = [...move.dead].sort((a, b) => a - b);
      const scoring = { dead, accepted: { black: false, white: false }, proposal: dead };
      const ended = playedState(state, played.state, move, scoring);
      if (state.resumedAt === undefined) return ended;
      // Play already resumed once, so this count is final.
      const finished = finishedByScore(ended, move, scoring);
      return finished === ended ? state : finished;
    }
    return state;
  }
  if (go.phase !== 'scoring' || !state.scoring || move.type === 'place' || move.type === 'pass')
    return state;
  if (move.type === 'settle') {
    return finishedByScore(state, move, { ...state.scoring, dead: state.scoring.proposal });
  }
  if (!isGoColor(move.by)) return state;
  if (move.type === 'toggle-dead') {
    const dead = toggleGoRoomDead(go, state.scoring.dead, move.point);
    if (!dead) return state;
    return {
      ...state,
      status: { type: 'playing', turn: other(move.by) },
      lastMove: move,
      scoring: { ...state.scoring, dead, accepted: { black: false, white: false } },
    };
  }
  if (move.type === 'resume') {
    const resumed = resumeGoPlay(go);
    if (!resumed.ok) return state;
    return {
      ...state,
      go: resumed.state,
      status: { type: 'playing', turn: resumed.state.turn },
      lastMove: move,
      scoring: null,
      resumedAt: resumed.state.moves.length,
    };
  }
  if (move.type === 'accept') {
    if (state.scoring.accepted[move.by]) return state;
    if (move.dead !== undefined && !sameDead(move.dead, state.scoring.dead)) return state;
    const accepted = { ...state.scoring.accepted, [move.by]: true };
    if (!accepted[other(move.by)]) {
      return {
        ...state,
        status: { type: 'playing', turn: other(move.by) },
        lastMove: move,
        scoring: { ...state.scoring, accepted },
      };
    }
    return finishedByScore(state, move, { ...state.scoring, accepted });
  }
  return state;
}

/** Scoring ends on `scoring.dead`; the same state when that set does not score. */
function finishedByScore(
  state: GoRoomState,
  move: GoRoomMove,
  scoring: GoScoringState,
): GoRoomState {
  const finished = finalizeGo(state.go, scoring.dead);
  if (!finished.ok || !finished.state.result) return state;
  return {
    ...state,
    go: finished.state,
    status: { type: 'finished', winner: finished.state.result.winner, reason: 'score' },
    lastMove: move,
    scoring,
  };
}

function playedState(
  state: GoRoomState,
  go: GoState,
  move: GoRoomMove,
  scoring: GoScoringState | null,
): GoRoomState {
  return {
    ...state,
    go,
    status: { type: 'playing', turn: go.turn },
    moveNumber: moveNumberFor(go),
    lastMove: move,
    scoring,
  };
}

export type GoRoomRejection = {
  readonly type: 'forbidden';
  readonly point: number;
  readonly reason: GoMoveRejection;
} | null;

/** Why a placement was refused, for a notice to the mover; null for other refusals. */
export function goRoomRejection(state: GoRoomState, move: GoRoomMove): GoRoomRejection {
  if (move.type !== 'place' || state.status.type !== 'playing' || state.go.phase !== 'play')
    return null;
  const check = checkGoMove(state.go, { type: 'place', point: move.point });
  return check.ok ? null : { type: 'forbidden', point: move.point, reason: check.reason };
}

export type GoRoomCanonicalOptions = {
  /** A dead set read elsewhere (the server's engine) for the position play
   * ends in, or null. Used only when valid there; the estimate otherwise. */
  readonly engineDead?: (ended: GoState) => readonly number[] | null;
};

/** The proposal stamped on the pass that ends play in `ended`. */
function proposalFor(roomId: string, ended: GoState, options: GoRoomCanonicalOptions): number[] {
  const read = options.engineDead?.(ended) ?? null;
  if (read !== null && validDead(ended, read)) return [...new Set(read)].sort((a, b) => a - b);
  return proposeGoDeadStones(roomId, ended);
}

/**
 * Resolve a parsed move for `seat` into the exact move to log: stamps `by` on
 * scoring moves and the dead-stone proposal on the pass that ends play.
 * Null when the move is refused. The proposal is logged with the pass, so a
 * replay applies it and never asks the estimate or an engine again.
 */
export function canonicalGoRoomMove(
  state: GoRoomState,
  move: GoRoomMove,
  seat: GoColor,
  options: GoRoomCanonicalOptions = {},
): GoRoomMove | null {
  if (!goRoomSeatMayAct(state, seat)) return null;
  let resolved: GoRoomMove;
  if (move.type === 'place') resolved = { type: 'place', point: move.point };
  else if (move.type === 'pass') {
    const played = state.go.phase === 'play' ? playGoMove(state.go, { type: 'pass' }) : null;
    resolved =
      played?.ok && played.state.phase === 'scoring'
        ? { type: 'pass', dead: proposalFor(state.id, played.state, options) }
        : { type: 'pass' };
  } else if (move.type === 'toggle-dead')
    resolved = { type: 'toggle-dead', point: move.point, by: seat };
  else if (move.type === 'settle') resolved = { type: 'settle' };
  else if (move.type === 'accept')
    resolved = { type: 'accept', by: seat, dead: move.dead ?? state.scoring?.dead ?? [] };
  else resolved = { type: 'resume', by: seat };
  return applyGoRoomMove(state, resolved) === state ? null : resolved;
}

function isPointList(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length <= GO_ROOM_SIZE * GO_ROOM_SIZE &&
    value.every((point) => Number.isInteger(point))
  );
}

/** Parse a client message: `to` is a point ("D4"), `action` a non-placement,
 *  `dead` the marking an accept agrees to, without which it agrees to nothing. */
export function goRoomMoveFromMessage(message: {
  to?: unknown;
  action?: unknown;
  dead?: unknown;
}): GoRoomMove | null {
  const point =
    typeof message.to === 'string' ? parseGoPoint(message.to.trim(), GO_ROOM_SIZE) : null;
  if (message.action === undefined) return point === null ? null : { type: 'place', point };
  if (message.action === 'pass') return { type: 'pass' };
  if (message.action === 'accept')
    return isPointList(message.dead) ? { type: 'accept', dead: [...message.dead] } : null;
  if (message.action === 'resume') return { type: 'resume' };
  if (message.action === 'toggle-dead' && point !== null) return { type: 'toggle-dead', point };
  return null;
}

/** A logged move, as read back from the event log. */
export function isGoRoomMove(value: unknown): value is GoRoomMove {
  if (typeof value !== 'object' || value === null) return false;
  const move = value as Record<string, unknown>;
  const pointOk = Number.isInteger(move.point) && (move.point as number) >= 0;
  const byOk = move.by === undefined || isGoColor(move.by);
  switch (move.type) {
    case 'place':
      return pointOk;
    case 'pass':
      return (
        move.dead === undefined || (Array.isArray(move.dead) && move.dead.every(Number.isInteger))
      );
    case 'toggle-dead':
      return pointOk && byOk;
    case 'accept':
      return byOk && (move.dead === undefined || isPointList(move.dead));
    case 'resume':
      return byOk;
    case 'settle':
      return true;
    default:
      return false;
  }
}

export function getGoPlayerView(
  state: GoRoomState,
  perspective: GoColor,
  spectator = false,
): GoPlayerView {
  const { go, ...rest } = state;
  const { history: _history, ...game } = go;
  const scored = state.scoring && go.phase === 'scoring' ? scoreGo(go, state.scoring.dead) : null;
  return {
    ...rest,
    game,
    perspective,
    spectator,
    legalPoints:
      !spectator &&
      state.status.type === 'playing' &&
      go.phase === 'play' &&
      go.turn === perspective
        ? getGoLegalPoints(go)
        : [],
    score: go.result ?? (scored?.ok ? scored.score : null),
  };
}

/** Rebuild a full GoState (history included, for ko and superko) from its wire form. */
export function goGameFromWire(game: GoWireGame): GoState | null {
  const start = parseGoPosition(game.root);
  if (!start.ok) return null;
  const replayed = replayGoMoves(start.state, game.moves);
  if (!replayed.ok) return null;
  return {
    ...replayed.state,
    phase: game.phase,
    consecutivePasses: game.consecutivePasses,
    result: game.result,
  };
}

/** A finished room's ending as SGF writes RE: `B+12.5` / `W+0.5` for the
 *  score both seats accepted (the kernel's finalized result, never a fresh
 *  count), `W+R` for a resignation, `B+T` on time, `W+F` for an abandonment
 *  (SGF's forfeit), `0` for a drawn count. Null for a room still playing or
 *  aborted, which has no result to record. */
export function goRoomSgfResult(state: GoRoomState): string | null {
  const { status } = state;
  if (status.type !== 'finished') return null;
  if (status.reason === 'score') return state.go.result ? goResultString(state.go.result) : null;
  if (status.winner === null) return '0';
  const winner = status.winner === 'black' ? 'B' : 'W';
  const mark = status.reason === 'resignation' ? 'R' : status.reason === 'timeout' ? 'T' : 'F';
  return `${winner}+${mark}`;
}
