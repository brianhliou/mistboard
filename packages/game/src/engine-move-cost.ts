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
  // Go: the network's answer. What a whole game costs follows the mean, and the
  // full searches of levels 1 to 6 average 131 to 255 ms in prod (2,198 moves,
  // 12-14 to 12-26; levels 1 to 3, 240 or under). With the clock nearly out they
  // stop at a few visits: on the dev Mac levels 1 to 5 fall from 283 to 195 ms,
  // level 7 from 759 to 62. 122 moves is half the 243 plies the bot's own
  // playouts allow a 9x9 game (go-bot.ts, 3 plies a point); the longest live game
  // had 87 bot moves.
  { engines: /^go-bot-level-[1-7]$/, fastestMs: 240, moves: 122 },
  // Level 8's larger net answers in 161 ms on a quiet dev Mac with its clock
  // nearly out; prod takes three times as long a visit (33 ms against 11), and no
  // prod game has run it that low yet, so three times that.
  { engines: /^go-bot-level-8$/, fastestMs: 480, moves: 122 },
  // Chinese checkers caps each search at the turn's share of its clock
  // (chineseCheckersSearchMs), and a game is drawn at 400 plies, 200 a side.
  // Timed 2026-12-26 on the dev Mac over full games: levels 1 to 5 under 4 ms,
  // level 6 at most 29, given about four times that for the server. Levels 7 and
  // 8 search until that cap, 10 ms at the least.
  { engines: /^chinese-checkers-level-\d+$/, fastestMs: 125, moves: 200 },
  // Warm sessions, one search a move: 25 to 35 ms in prod. A home panel ladder
  // names these by bot (fairy-stockfish-level-4), whatever the variant.
  { engines: /^(pikafish|fairy-stockfish)(-[a-z-]+)?(-level-\d+)?$/, fastestMs: 35 },
  { engines: /^(jqe-jieqi|ab-jchess-jieqi)$/, fastestMs: 35 },
  // Misty's Duck Xiangqi keeps a warm session too, unlike her other boards.
  { engines: /^misty-duck-xiangqi-level-\d+$/, fastestMs: 35 },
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
