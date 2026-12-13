import type { ClockState, Color, GameStatus } from './types.js';

export const defaultClockInitialMs = 5 * 60 * 1000;
export const defaultClockIncrementMs = 0;

// Clock policy: how the clock transitions when a move completes. 'live' is
// Fischer deduct-plus-increment; 'days-per-move' is correspondence semantics —
// the mover's allowance resets to the full per-move budget (initialMs) after
// every completed move, with no banking. The policy is selected per room from
// the persisted RoomTimeControl (presence of daysPerMove), never per variant
// or tenant, so replay and hydration re-derive it from the event log alone.
export type ClockPolicyKind = 'live' | 'days-per-move';

// Structural parameter (not RoomTimeControl) because events.ts imports this
// module — importing the type back would be a cycle.
export function clockPolicyKindFor(
  timeControl: { daysPerMove?: number } | null | undefined,
): ClockPolicyKind {
  return timeControl?.daysPerMove ? 'days-per-move' : 'live';
}

export function createClock(
  _at: number,
  initialMs = defaultClockInitialMs,
  incrementMs = defaultClockIncrementMs,
): ClockState {
  // Starts frozen: neither clock ticks until both players have played their
  // first move. The clock is armed (see armClockOnFirstMoves) when black
  // completes the first full move.
  return {
    activeColor: null,
    incrementMs,
    initialMs,
    remainingMs: {
      black: initialMs,
      white: initialMs,
    },
    runningSince: null,
  };
}

// Pre-arm clock progression for the first two plies. While the clock is frozen
// (before both first moves), no time is spent, but the mover is granted their
// increment (increment-from-move-1). Black's first move (moveNumber 1 -> 2)
// arms the clock so the side to move begins ticking normally.
export function armClockOnFirstMoves(
  clock: ClockState | undefined,
  at: number,
  movedColor: Color,
  prevMoveNumber: number,
  nextStatus: GameStatus,
): ClockState | undefined {
  if (!clock) return clock;
  const remainingMs = {
    ...clock.remainingMs,
    [movedColor]: clock.remainingMs[movedColor] + clock.incrementMs,
  };
  const armsNow = movedColor === 'black' && prevMoveNumber === 1;
  if (armsNow && nextStatus.type === 'playing') {
    return { ...clock, activeColor: nextStatus.turn, remainingMs, runningSince: at };
  }
  return { ...clock, remainingMs };
}

export function isClockFrozenPregame(clock: ClockState | undefined): boolean {
  return !!clock && clock.activeColor === null && clock.runningSince === null;
}

// Lag compensation (#1411), Lichess-style. A human move in a live timed game
// may carry the client's smoothed round trip (`lagMs` on the move message): the
// player lost one leg seeing the opponent's move and the other sending their
// own. The server credits back
//   min(reported lag, perMoveCapMs, the mover's quota, time elapsed on the move)
// and stores the credit on the move event (`lagCreditMs`), so replay and
// reconnect reproduce the same clock. The quota is per seat and lives on the
// clock state (`lagQuotaMs`); it starts at quotaInitialMs, and every credited
// move spends the credit and earns quotaGainPerMoveMs, holding at most
// quotaMaxMs. A modified client claiming 10 s gains at most the quota.
export const LAG_COMPENSATION = {
  perMoveCapMs: 1000,
  quotaInitialMs: 1000,
  quotaGainPerMoveMs: 500,
  quotaMaxMs: 3000,
} as const;

/** The clock fields lag compensation reads; both the chess-stack ClockState and
 *  the tenant clock satisfy it. */
export type LagCompensatedClock<C extends string> = {
  activeColor: C | null;
  runningSince: number | null;
  lagQuotaMs?: Partial<Record<C, number>>;
};

/** A reported lag as a whole number of ms; anything unusable (missing,
 *  negative, NaN, a string) is 0. */
export function sanitizeReportedLagMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function lagQuotaMsFor<C extends string>(clock: LagCompensatedClock<C>, color: C): number {
  const stored = clock.lagQuotaMs?.[color];
  if (typeof stored !== 'number' || !Number.isFinite(stored)) {
    return LAG_COMPENSATION.quotaInitialMs;
  }
  return Math.max(0, Math.min(LAG_COMPENSATION.quotaMaxMs, stored));
}

/**
 * The lag credit a move earns, or undefined when the move takes no part in lag
 * compensation (no clock, the mover's clock is not running, a non-live clock
 * policy, or no usable reported lag). The server calls it with the client's
 * reported lag and stores the result on the event; the clock transition calls
 * it again with the stored credit, which re-clamps to the same value, so an
 * event log can never grant more than the cap, quota and elapsed time allow.
 * Engine moves never pass a lag, so they never get a credit.
 */
export function lagCreditForMove<C extends string>(
  clock: LagCompensatedClock<C> | undefined,
  movedColor: C,
  at: number,
  reportedLagMs: unknown,
  policy: ClockPolicyKind = 'live',
): number | undefined {
  if (!clock || policy !== 'live') return undefined;
  if (clock.activeColor !== movedColor || clock.runningSince === null) return undefined;
  const lag = sanitizeReportedLagMs(reportedLagMs);
  if (lag <= 0) return undefined;
  const elapsed = Math.max(0, at - clock.runningSince);
  return Math.max(
    0,
    Math.min(lag, LAG_COMPENSATION.perMoveCapMs, lagQuotaMsFor(clock, movedColor), elapsed),
  );
}

/** The quota map after `movedColor` was credited `creditMs` on a move. */
export function lagQuotaAfterCredit<C extends string>(
  clock: LagCompensatedClock<C>,
  movedColor: C,
  creditMs: number,
): Partial<Record<C, number>> {
  const next = Math.min(
    LAG_COMPENSATION.quotaMaxMs,
    lagQuotaMsFor(clock, movedColor) - creditMs + LAG_COMPENSATION.quotaGainPerMoveMs,
  );
  return { ...clock.lagQuotaMs, [movedColor]: next } as Partial<Record<C, number>>;
}

export function advanceClock(
  clock: ClockState | undefined,
  at: number,
  movedColor: Color,
  nextStatus: GameStatus,
  policy: ClockPolicyKind = 'live',
  // The move event's lagCreditMs. Undefined (every event before #1411, every
  // engine move) charges exactly as before.
  lagCreditMs?: number,
): ClockState | undefined {
  if (!clock || clock.activeColor !== movedColor || clock.runningSince === null) return clock;

  const credit =
    lagCreditMs === undefined
      ? undefined
      : lagCreditForMove(clock, movedColor, at, lagCreditMs, policy);
  const elapsed = Math.max(0, at - clock.runningSince) - (credit ?? 0);
  const remaining = Math.max(0, clock.remainingMs[movedColor] - elapsed);
  const nextActiveColor = nextStatus.type === 'playing' ? nextStatus.turn : null;
  // A game-ending move keeps the spent value under both policies; the
  // days-per-move reset only matters when the mover will move again.
  const moverNextMs =
    nextStatus.type !== 'playing'
      ? remaining
      : policy === 'days-per-move'
        ? clock.initialMs
        : remaining + clock.incrementMs;

  return {
    ...clock,
    activeColor: nextActiveColor,
    remainingMs: {
      ...clock.remainingMs,
      [movedColor]: moverNextMs,
    },
    runningSince: nextActiveColor ? at : null,
    ...(credit === undefined ? {} : { lagQuotaMs: lagQuotaAfterCredit(clock, movedColor, credit) }),
  };
}

// Single source of truth for the clock transition a move produces. Arms the
// clock on the first full move (frozen-pregame), otherwise advances the active
// clock. Both the live move handlers (room-manager) and the event reducer
// (events) MUST go through this — computing the clock in only one of them lets
// the two diverge (a live handler that just advanceClock()'d never armed the
// clock, so it stayed frozen for the whole game).
export function nextClockForMove(
  clock: ClockState | undefined,
  at: number,
  movedColor: Color,
  prevMoveNumber: number,
  nextStatus: GameStatus,
  policy: ClockPolicyKind = 'live',
  lagCreditMs?: number,
): ClockState | undefined {
  return isClockFrozenPregame(clock)
    ? armClockOnFirstMoves(clock, at, movedColor, prevMoveNumber, nextStatus)
    : advanceClock(clock, at, movedColor, nextStatus, policy, lagCreditMs);
}

export function expireClock(
  clock: ClockState | undefined,
  at: number,
  color: Color,
): ClockState | undefined {
  if (!clock) return clock;
  return {
    ...clock,
    activeColor: null,
    remainingMs: {
      ...clock.remainingMs,
      [color]: Math.max(0, clockRemainingMs(clock, color, at)),
    },
    runningSince: null,
  };
}

export function freezeClock(clock: ClockState | undefined, at: number): ClockState | undefined {
  if (!clock) return clock;
  if (clock.activeColor === null && clock.runningSince === null) return clock;
  const active = clock.activeColor;
  const remainingMs = { ...clock.remainingMs };
  if (active) {
    remainingMs[active] = Math.max(0, clockRemainingMs(clock, active, at));
  }
  return {
    ...clock,
    activeColor: null,
    remainingMs,
    runningSince: null,
  };
}

export function unfreezeClock(
  clock: ClockState | undefined,
  at: number,
  turn: Color,
): ClockState | undefined {
  if (!clock) return clock;
  return {
    ...clock,
    activeColor: turn,
    runningSince: at,
  };
}

export function clockRemainingMs(clock: ClockState, color: Color, at: number): number {
  const remaining = clock.remainingMs[color];
  if (clock.activeColor !== color || clock.runningSince === null) return remaining;
  return Math.max(0, remaining - Math.max(0, at - clock.runningSince));
}
