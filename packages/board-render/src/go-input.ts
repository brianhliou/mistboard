// Pure input helpers for the Go board (#1231, slice 3): pointer to point,
// the tap state machine for both input modes, and dead-group marking in the
// scoring phase. No DOM; the page wires events to goInputStep and renders
// the returned state with renderGoBoardSvg.
//
// Modes:
// - direct: a tap on a legal point plays it;
// - confirm (place-then-confirm): the first tap places a ghost, a second tap
//   on the ghost (or the confirm control) plays it, a tap on another legal
//   point moves the ghost.
// A tap the rules forbid (suicide, ko, superko) plays nothing, clears the
// ghost and marks the point with its reason for a notice.

import type { GoBoardSize, GoColor, GoState } from '@mistboard/game';
import { checkGoMove, parseGoPosition, replayGoMoves } from '@mistboard/game/variants-go';
import { type GoForbiddenReason, goBoardGeometry, goPointSpacingPx } from './go-board.js';
import { clientToViewBox, intersectionPointAt } from './intersection-board.js';

/** The point under a pointer event, or null on the wood margin. */
export function goPointFromClient(
  size: GoBoardSize,
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  coordinates = true,
): number | null {
  const geo = goBoardGeometry(size, coordinates);
  const { x, y } = clientToViewBox(geo, clientX, clientY, rect);
  const hit = intersectionPointAt(geo, x, y);
  return hit ? hit.row * size + hit.col : null;
}

/** Spacing under which a phone tap lands on the wrong point often enough to
 * want a confirm step (about a fingertip's contact patch, see the report). */
export const GO_CONFIRM_SPACING_PX = 32;

/** Whether place-then-confirm should start on for a board drawn this wide. */
export function goConfirmDefault(
  size: GoBoardSize,
  boardWidthPx: number,
  coordinates = true,
): boolean {
  return goPointSpacingPx(size, boardWidthPx, coordinates) < GO_CONFIRM_SPACING_PX;
}

/** The 4-connected same-colour group through `point`, ascending; [] when empty. */
export function goGroupAt(
  board: readonly (GoColor | null)[],
  size: number,
  point: number,
): number[] {
  const color = board[point];
  if (!color) return [];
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
  return [...seen].sort((a, b) => a - b);
}

/** Toggle the whole group under `point` in the dead set: a tap on a stone
 * marked dead revives its group, any other stone kills its group. */
export function toggleGoDeadGroup(
  board: readonly (GoColor | null)[],
  size: number,
  dead: Iterable<number>,
  point: number,
): number[] {
  const next = new Set(dead);
  const group = goGroupAt(board, size, point);
  const revive = next.has(point);
  for (const q of group) {
    if (revive) next.delete(q);
    else next.add(q);
  }
  return [...next].sort((a, b) => a - b);
}

/**
 * Names a repetition the kernel rejects: 'ko' when the tap would retake a
 * single stone just captured (the board would return to the one before the
 * opponent's last move), 'superko' for any longer cycle.
 */
export function classifyGoRepetition(state: GoState, point: number): 'ko' | 'superko' {
  const last = state.moves.at(-1);
  if (last?.type !== 'place' || state.board[point] !== null) return 'superko';
  const start = parseGoPosition(state.root);
  if (!start.ok) return 'superko';
  const before = replayGoMoves(start.state, state.moves.slice(0, -1));
  if (!before.ok) return 'superko';
  const prev = before.state.board;
  for (let q = 0; q < prev.length; q += 1) {
    const changed = prev[q] !== state.board[q];
    const expected = q === last.point || q === point;
    if (changed !== expected) return 'superko';
  }
  return prev[point] === state.turn ? 'ko' : 'superko';
}

export type GoInputMode = 'direct' | 'confirm';

export type GoInputState = {
  readonly mode: GoInputMode;
  /** Pending point in confirm mode. */
  readonly ghost: number | null;
  /** The last forbidden tap and why, until the next interaction. */
  readonly forbidden: { readonly point: number; readonly reason: GoForbiddenReason } | null;
};

export type GoInputEvent =
  | { readonly type: 'tap'; readonly point: number | null }
  | { readonly type: 'confirm' }
  | { readonly type: 'cancel' }
  | { readonly type: 'set-mode'; readonly mode: GoInputMode }
  /** The game moved on (a move landed, the phase changed). */
  | { readonly type: 'position-changed' };

export type GoInputContext = {
  readonly game: GoState;
  /** The viewer may place a stone now (their turn) or mark stones in scoring. */
  readonly canAct: boolean;
  /** Stones marked dead so far in the scoring phase. */
  readonly dead?: Iterable<number>;
};

export type GoInputEffect =
  | { readonly type: 'play'; readonly point: number }
  | { readonly type: 'set-dead'; readonly dead: readonly number[] }
  | { readonly type: 'rejected'; readonly point: number; readonly reason: GoForbiddenReason };

export type GoInputStep = { readonly state: GoInputState; readonly effect: GoInputEffect | null };

export function createGoInputState(mode: GoInputMode): GoInputState {
  return { mode, ghost: null, forbidden: null };
}

const idle = (mode: GoInputMode): GoInputState => createGoInputState(mode);

function attempt(state: GoInputState, ctx: GoInputContext, point: number): GoInputStep {
  const check = checkGoMove(ctx.game, { type: 'place', point });
  if (check.ok) return { state: idle(state.mode), effect: { type: 'play', point } };
  if (check.reason === 'suicide' || check.reason === 'superko') {
    const reason: GoForbiddenReason =
      check.reason === 'suicide' ? 'suicide' : classifyGoRepetition(ctx.game, point);
    return {
      state: { mode: state.mode, ghost: null, forbidden: { point, reason } },
      effect: { type: 'rejected', point, reason },
    };
  }
  // Occupied or off the board: nothing to play, keep the ghost where it was.
  return { state: { ...state, forbidden: null }, effect: null };
}

/** One input event in, the next state and at most one effect out. */
export function goInputStep(
  state: GoInputState,
  event: GoInputEvent,
  ctx: GoInputContext,
): GoInputStep {
  switch (event.type) {
    case 'set-mode':
      return { state: idle(event.mode), effect: null };
    case 'cancel':
    case 'position-changed':
      return { state: idle(state.mode), effect: null };
    case 'confirm':
      if (state.ghost === null || !ctx.canAct || ctx.game.phase !== 'play') {
        return { state: { ...state, forbidden: null }, effect: null };
      }
      return attempt(state, ctx, state.ghost);
    case 'tap': {
      const { point } = event;
      const { game } = ctx;
      if (point === null || !ctx.canAct || point < 0 || point >= game.board.length) {
        return { state: { ...state, forbidden: null }, effect: null };
      }
      if (game.phase === 'scoring') {
        if (!game.board[point]) return { state: idle(state.mode), effect: null };
        return {
          state: idle(state.mode),
          effect: {
            type: 'set-dead',
            dead: toggleGoDeadGroup(game.board, game.size, ctx.dead ?? [], point),
          },
        };
      }
      if (game.phase !== 'play') return { state: idle(state.mode), effect: null };
      if (state.mode === 'direct' || state.ghost === point) return attempt(state, ctx, point);
      if (game.board[point]) return { state: { ...state, forbidden: null }, effect: null };
      // Confirm mode, a new empty point: a forbidden one is refused now, not
      // after a confirm, so the ghost never sits on an illegal point.
      const check = checkGoMove(game, { type: 'place', point });
      if (!check.ok) return attempt(state, ctx, point);
      return { state: { mode: state.mode, ghost: point, forbidden: null }, effect: null };
    }
  }
}
