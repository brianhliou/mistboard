/**
 * Low-clock mode: the part of a bot's clock kept back so it can finish a long
 * game on its cheapest moves (Decided 2026-12-13: a bot never loses on time,
 * even a long game at 30+0).
 *
 * Each move reserves what the rest of a long game costs at the cheapest move
 * the engine can make: `remaining bot moves x (cheapest search + the move's
 * measured overhead)`. Above the reserve the bot spends the bank over it on
 * CLOCK_RULE as before. At or under it the bot is in low-clock mode: no phase
 * raise and the cheapest search (`go depth 1` where the provider can send it),
 * so the reserve lasts the game out.
 *
 * The reply hold (engine-reply-pacing.ts) comes out of the same turn: search,
 * overhead and hold together stay within `turnAllowanceMs`, the cheapest move
 * plus a share of the bank over the reserve, so the hold shrinks with the bank
 * instead of riding on top of it (Decided 2026-12-13: keep the simulated
 * thinking at fast clocks). Only in the emergency band, a clock that covers
 * fewer than `emergencyMoves` cheapest moves, is there no hold at all.
 *
 * Kept free of imports so the allocator and the pacing module can both use it.
 */

export const LOW_CLOCK = {
  /** Bot moves a game is budgeted for: 300 bot moves is a 600-ply game. */
  horizonMoves: 300,
  /**
   * The same for 9x9 Go: the longest of 47 live bot games to 2026-12-26 ran 173
   * plies (72 at the median), so 200 plies.
   */
  goHorizonMoves: 100,
  /** The reserve never covers fewer bot moves than this, however long the game ran. */
  minMoves: 20,
  /**
   * Nor more than this share of the starting clock, so a short clock still
   * thinks with most of its time: 40% is 12 s of 30+0 and 6 s of 15+0.
   */
  maxShareOfInitial: 0.4,
  /** The cheapest search handed to an engine that has no depth-1 form. */
  searchMs: 10,
  /** The turn's share of the bank over the reserve: CLOCK_RULE.movesToGo and incrementFraction. */
  movesToGo: 30,
  incrementFraction: 0.8,
  /** No reply hold once the clock covers fewer than this many cheapest moves. */
  emergencyMoves: 20,
} as const;

/**
 * Wall time one low-clock move costs beyond its search, by how the engine is
 * served. Measured 2026-12-13 on the dev Mac, end to end through the live
 * provider, first call excluded:
 * - warm UCI session (Pikafish, Fairy-Stockfish, jqe): provider 0-4 ms over the
 *   movetime; prod xiangqi game xq_7fe6c5c9 measured 15-25 ms per move for the
 *   whole server turn, so 25.
 * - a Misty process started per move (banqi, Jungle, Flip Jungle): spawn, `uci`,
 *   position, `go`, bestmove in 26-28 ms (jungle-flip-engine, p90 27.7), so 30.
 * - Rapfi, started per move with its net: 54 ms p50, 56 p90 at a 10 ms
 *   `timeout_turn` through `gomokuLiveEngineMove`, so 60 (RAPFI_MOVE_OVERHEAD_MS).
 * - KataGo Jungle on the loaded process: KATAGO_JUNGLE_MIN_MOVE_MS (850), its
 *   two minimum stages; it has no cheaper move.
 * - KataGo Go: a few visits of its net, whatever the search cap. Prod's full
 *   searches average 240 ms at levels 1 to 3 (2,063 moves to 2026-12-26), so 230;
 *   level 8's larger net is timed at 480 (engine-move-cost.ts), so 470.
 * - Xiangqi Mahjong: its search takes no time limit. 12 ms mean, 83 p99 and 94 at
 *   most over 758 decisions on the dev Mac (2026-12-26); 140 leaves the server
 *   ten times the mean and covers its slowest here.
 */
export const LOW_CLOCK_OVERHEAD_MS = {
  warmUci: 25,
  freshMisty: 30,
  rapfi: 60,
  katagoJungle: 850,
  katagoGo: 230,
  katagoGoTop: 470,
  xmj: 140,
} as const;

const FRESH_MISTY_VARIANTS: ReadonlySet<string> = new Set([
  'banqi',
  'ffq-banqi',
  'three-kingdoms-banqi',
  'jungle',
  'jungle-flip',
]);

/**
 * Rapfi's candidate levels return no move on a very short search (measured
 * 2026-12-13, native Rapfi: L1 fails at 10, 25 and 30 ms; L1 and L4 answer at
 * 35 and 40 ms), so 40 with a margin.
 */
const GOMOKU_SEARCH_MS = 40;

/** The search a low-clock move is given, in ms. */
export function lowClockSearchMs(variant: string | undefined): number {
  return variant === 'gomoku' ? GOMOKU_SEARCH_MS : LOW_CLOCK.searchMs;
}

/** What one low-clock move costs on the clock: its search plus its measured overhead. */
export function lowClockMoveCostMs(variant: string | undefined, engineId?: string): number {
  let overheadMs: number = LOW_CLOCK_OVERHEAD_MS.warmUci;
  if (engineId?.startsWith('katago-')) overheadMs = LOW_CLOCK_OVERHEAD_MS.katagoJungle;
  else if (variant === 'gomoku') overheadMs = LOW_CLOCK_OVERHEAD_MS.rapfi;
  else if (variant === 'go') {
    overheadMs =
      engineId === 'go-bot-level-8'
        ? LOW_CLOCK_OVERHEAD_MS.katagoGoTop
        : LOW_CLOCK_OVERHEAD_MS.katagoGo;
  } else if (variant === 'xiangqi-mahjong') overheadMs = LOW_CLOCK_OVERHEAD_MS.xmj;
  else if (variant !== undefined && FRESH_MISTY_VARIANTS.has(variant)) {
    overheadMs = LOW_CLOCK_OVERHEAD_MS.freshMisty;
  }
  return lowClockSearchMs(variant) + overheadMs;
}

export type LowClockReserveInput = {
  variant?: string;
  engineId?: string;
  /** Plies played before this move. */
  ply: number;
  /** Legal moves now; on a board that fills up (gomoku) it bounds the moves left. */
  legalCount: number;
  /** The game's base clock; null or undefined when untimed. */
  initialMs?: number | null;
};

/** Bot moves the reserve covers from this ply. */
export function lowClockMovesLeft(input: LowClockReserveInput): number {
  const botMovesPlayed = Math.floor(Math.max(0, input.ply) / 2);
  const horizon = input.variant === 'go' ? LOW_CLOCK.goHorizonMoves : LOW_CLOCK.horizonMoves;
  const moves = Math.max(LOW_CLOCK.minMoves, horizon - botMovesPlayed);
  // Every gomoku move fills a point, so the bot has at most half the empty points left.
  if (input.variant === 'gomoku') return Math.min(moves, Math.ceil(input.legalCount / 2));
  return moves;
}

/** The clock kept back for low-clock moves; 0 for an untimed game. */
export function lowClockReserveMs(input: LowClockReserveInput): number {
  if (input.initialMs === null || input.initialMs === undefined || input.initialMs <= 0) return 0;
  const needMs = lowClockMovesLeft(input) * lowClockMoveCostMs(input.variant, input.engineId);
  return Math.round(Math.min(needMs, input.initialMs * LOW_CLOCK.maxShareOfInitial));
}

export type TurnAllowanceInput = LowClockReserveInput & {
  remainingMs: number;
  incrementMs: number;
};

/**
 * The most one turn may take off the clock, search, overhead and reply hold
 * together: the cheapest move (already inside the reserve) plus a 1/30 share of
 * the bank over the reserve and most of the increment. A bot that spends this
 * every move keeps its bank over the reserve, shrinking by 1/30 a move, while
 * the reserve shrinks by one cheapest move: it never reaches the reserve.
 */
export function turnAllowanceMs(input: TurnAllowanceInput): number {
  const overReserveMs = Math.max(0, input.remainingMs - lowClockReserveMs(input));
  return (
    lowClockMoveCostMs(input.variant, input.engineId) +
    overReserveMs / LOW_CLOCK.movesToGo +
    Math.max(0, input.incrementMs) * LOW_CLOCK.incrementFraction
  );
}

/** Under this clock the reply is never held: it covers fewer than `emergencyMoves` cheapest moves. */
export function lowClockEmergencyMs(variant: string | undefined, engineId?: string): number {
  return LOW_CLOCK.emergencyMoves * lowClockMoveCostMs(variant, engineId);
}

/** Wall time a move costs beyond its search, for the variant (LOW_CLOCK_OVERHEAD_MS). */
export function lowClockOverheadMs(variant: string | undefined, engineId?: string): number {
  return lowClockMoveCostMs(variant, engineId) - lowClockSearchMs(variant);
}
