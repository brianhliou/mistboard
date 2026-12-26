// What a bot's cheapest move costs on its clock, and the one rule built on it:
// a bot game is offered only at a clock the bot can play out (#1484).
//
// The web picker and the server's create routes both read this through
// isAllowedEngineTimeControl (time-controls.ts), so neither can offer a clock
// the other refuses. It decides which clocks open; it changes nothing about how
// a bot spends one (apps/server/src/engine-low-clock.ts).
//
// Kept free of imports: a page that only lists clocks loads it.

/**
 * A bot this fast is offered every clock. Nobody moves faster than this for a
 * whole game, so the person's own clock runs out first.
 */
export const ENGINE_SAFE_MOVE_MS = 250;

/** Bot moves a clock has to cover, for a game nothing bounds: 600 plies. */
export const ENGINE_CLOCK_MOVES = 300;

export type EngineMoveCost = {
  /** The cheapest move the engine makes when its clock is nearly out, in ms, as
   *  the clock sees it (search, provider and storage). */
  readonly fastestMs: number;
  /** The most moves the bot can be asked for, where the game bounds it. */
  readonly moves?: number;
};

type EngineMoveCostEntry = EngineMoveCost & { readonly engines: RegExp };

// One entry per way an engine is served. The ids are anchored patterns, and an
// id none of them names has no measured cost: a test over every playable bot
// (apps/server/src/bot-clock-floor.test.ts) fails until it gets one.
//
// "Prod" is move to reply in finished games, 2026-12-14 to 2026-12-26, storage
// included. The low-clock numbers named here are LOW_CLOCK_OVERHEAD_MS in
// engine-low-clock.ts, and that same test holds the two tables together.
const ENGINE_MOVE_COSTS: readonly EngineMoveCostEntry[] = [
  // Two fixed search stages (KATAGO_JUNGLE_MIN_MOVE_MS). Prod with the clock
  // nearly out: 667 ms fastest, 735 median, 786 p90.
  { engines: /^katago-jungle$/, fastestMs: 850 },
  // Prod with the clock nearly out: 115 ms fastest, 134 p10 (misty-jungle). The
  // other Misty boards run the same way, one process a move.
  {
    engines:
      /^misty-(jungle|jungle-classical|jungle-flip|banqi|ffq-banqi|ffq-banqi-classical|three-kingdoms-banqi)(-level-\d+)?$/,
    fastestMs: 135,
  },
  // Rapfi, started for each move with its net: 40 ms search and 60 ms around it
  // (measured 2026-12-13, engine-low-clock.ts).
  { engines: /^rapfi-(level-\d+|strongest)$/, fastestMs: 100 },
  // Go: the network's answer, 240 ms p50 and 364 p95 at level 1 (prod, 1,077
  // moves to 2026-12-26); prod replies sit at 352 to 355 ms. 122 moves is half
  // the 243 plies the bot's own playouts allow a 9x9 game (go-bot.ts, 3 plies a
  // point); the longest live game had 87 bot moves.
  { engines: /^go-bot-level-\d+$/, fastestMs: 360, moves: 122 },
  // Chinese checkers searches a fixed number of positions a level, whatever the
  // clock says, and a game is drawn at 400 plies, 200 a side. Timed 2026-12-26
  // on the dev Mac over full games: levels 1 to 5 under 4 ms, level 6 at most
  // 29, given about four times that for the server. Level 7 (and 8, the same
  // search) reached its 2 s backstop on most moves there, so that is its cost.
  { engines: /^chinese-checkers-level-[1-6]$/, fastestMs: 125, moves: 200 },
  { engines: /^chinese-checkers-level-[78]$/, fastestMs: 2_025, moves: 200 },
  // Warm sessions, one search a move: 25 to 35 ms in prod. A home panel ladder
  // names these by bot (fairy-stockfish-level-4), whatever the variant.
  { engines: /^(pikafish|fairy-stockfish)(-[a-z-]+)?(-level-\d+)?$/, fastestMs: 35 },
  { engines: /^(jqe-jieqi|ab-jchess-jieqi)$/, fastestMs: 35 },
  // Xiangqi mahjong waits 700 ms before it discards, and less as its clock runs
  // down (xmjBotDelayMs): 150 ms at the least. Six hands of at most 26 discards
  // between two seats: 23 tiles in the wall, the dealer's first, and one more
  // for each seat's one possible claim.
  { engines: /^misty-xiangqi-mahjong$/, fastestMs: 150, moves: 78 },
  // The four-player mahjong table: a fixed 700 ms wait.
  { engines: /^mahjong-efficiency$/, fastestMs: 750 },
  // The Fog bots enumerate what they cannot see before any budget applies,
  // about 5 s (#283). Their own rule in time-controls.ts is stricter than this
  // one and is checked first.
  { engines: /^python-(v2|fdx)-/, fastestMs: 5_000 },
];

/** The measured cost of an engine's cheapest move, or null for one never measured. */
export function engineMoveCost(engineId: string): EngineMoveCost | null {
  return ENGINE_MOVE_COSTS.find((entry) => entry.engines.test(engineId)) ?? null;
}

/**
 * Whether an engine with this cost can play a whole game at this clock: the
 * increment pays for each move, or the starting clock covers what it does not.
 */
export function engineAffordsClock(
  cost: EngineMoveCost,
  clock: { readonly initialMs: number; readonly incrementMs: number },
): boolean {
  if (cost.fastestMs <= ENGINE_SAFE_MOVE_MS) return true;
  const shortfallMs = cost.fastestMs - clock.incrementMs;
  return shortfallMs <= 0 || clock.initialMs >= shortfallMs * (cost.moves ?? ENGINE_CLOCK_MOVES);
}
