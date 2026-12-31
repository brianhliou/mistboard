/**
 * Shared clock-aware per-move time allocator for the UCI-subprocess engine fleet.
 *
 * Consolidates the time-budget logic that was copy-pasted as a naive
 * `min(tierCap, remaining - safety)` clamp across the server engine loops
 * (banqi, fortress, jieqi, jungle, jungle-flip). Those clamps were NOT
 * clock-aware — no increment, no
 * moves-to-go — so the bot always tried to burn the fixed tier cap regardless of
 * how much clock it had. This mirrors the moves-to-go + increment model the
 * FoW/dark family already uses (`server-dark-xiangqi-engine.ts` `budgetFor`,
 * `fow-engine-budget.ts` `computeEngineBudget`), so all three families share
 * one time-management model.
 *
 * For the node-budgeted FSF/Rust engines, the returned `computeBudgetMs` is a
 * `movetime` CEILING, not the strength knob: the tier's NODE budget is the
 * CPU-independent strength anchor and binds first when the clock is healthy;
 * this time budget only takes over under time pressure (solvency). Measured
 * rationale (FSF does ~900k nps local / ~333k prod on the 7x8 board, so an 800k
 * node budget needs ~2.4s on prod) lives in the fortress build-track doc.
 */

import { BOT_LADDERS, type GameSpecId, timeClassForPace } from '@mistboard/game';
import {
  lowClockOverheadMs,
  lowClockReserveMs,
  lowClockSearchMs,
  turnAllowanceMs,
} from './engine-low-clock.js';
import { pacingApplies, replyPace } from './engine-reply-pacing.js';

/**
 * The one clock rule every live bot follows (Decided 2026-12-13: no minimum
 * pace for bot games; every bot manages its clock the way lichess's does, and
 * plays faster as its clock drops instead of losing on time).
 *
 * A move's search time is a share of the bank plus most of the increment, less
 * the wall time the move costs beyond its search (process, round trip, the
 * server's own work), capped by the level's nominal time and by a hard ceiling
 * that leaves `reserveMs` on the clock. While any clock is left it is never
 * below a small floor, and never zero: a bot always moves.
 */
export const CLOCK_RULE = {
  /** Assumed moves left: each move takes 1/30 of the bank, so the bank decays geometrically. */
  movesToGo: 30,
  /** Share of the increment spent each move. */
  incrementFraction: 0.8,
  /**
   * Wall time a move costs beyond its movetime, taken off each move's share so
   * the overhead comes out of the bank's share and not on top of it. Prod
   * xiangqi game xq_7fe6c5c9 (Pikafish warm session) measured 15-25 ms; the
   * engine-worker paths and fresh-process engines pass their own figure.
   */
  overheadMs: 50,
  /** The floor shrinks with the clock to `clock / floorDivisor`, but never under `minFloorMs`. */
  floorDivisor: 60,
  minFloorMs: 10,
} as const;

export type MoveBudgetInput = {
  /** Engine seat's remaining clock in ms, or null for an untimed game. */
  remainingMs: number | null;
  /** Per-move increment in ms (0 if none). */
  incrementMs: number;
  /** Upper bound on think time: the level's nominal time per move. */
  ceilingMs: number;
  /** Assumed moves remaining, for bank division. Default 30. */
  movesToGoEstimate?: number;
  /**
   * Hard latency margin: a search never runs past `remaining - reserveMs`, so a
   * move that overruns its movetime still lands on the clock. Default 1000.
   */
  reserveMs?: number;
  /** Most a move thinks when the clock is low (it shrinks with the clock, see CLOCK_RULE). Default 50. */
  floorMs?: number;
  /** Fraction of the increment spent each move. Default 0.8. */
  incrementFraction?: number;
  /** Wall time a move costs beyond its movetime (CLOCK_RULE.overheadMs). */
  moveOverheadMs?: number;
  /** Added to the budget for the outer watchdog timeout. Default 1000. */
  processOverheadMs?: number;
  /** Absolute watchdog cap. Default 60000. */
  maxWatchdogMs?: number;
  /** Extra grace over remaining for the watchdog. Default 2000. */
  clockGraceMs?: number;
};

export type MoveBudget = {
  /** ms to hand the engine as `movetime`. */
  computeBudgetMs: number;
  /** Outer watchdog timeout for the move (SIGKILL guard). */
  watchdogTimeoutMs: number;
};

/** The low-clock floor: `floorMs`, shrinking with the clock down to CLOCK_RULE.minFloorMs. */
export function clockFloorMs(remainingMs: number, floorMs: number): number {
  return Math.max(
    1,
    Math.min(
      floorMs,
      Math.max(CLOCK_RULE.minFloorMs, Math.max(0, remainingMs) / CLOCK_RULE.floorDivisor),
    ),
  );
}

/**
 * Allocate a per-move think budget from the remaining clock (CLOCK_RULE).
 *
 * Untimed: the full ceiling. Timed: `(remaining - reserve) / movesToGo +
 * 0.8·increment - overhead`, capped by the ceiling and by `remaining - reserve`,
 * and at least the low-clock floor (`clockFloorMs`), which is positive: once the
 * margin is spent the bot keeps moving on the floor rather than stalling.
 */
export function budgetForMove(input: MoveBudgetInput): MoveBudget {
  const {
    remainingMs,
    incrementMs,
    ceilingMs,
    movesToGoEstimate = CLOCK_RULE.movesToGo,
    reserveMs = 1_000,
    floorMs = 50,
    incrementFraction = CLOCK_RULE.incrementFraction,
    moveOverheadMs = CLOCK_RULE.overheadMs,
    processOverheadMs = 1_000,
    maxWatchdogMs = 60_000,
    clockGraceMs = 2_000,
  } = input;

  if (remainingMs === null) {
    return {
      computeBudgetMs: ceilingMs,
      watchdogTimeoutMs: Math.min(maxWatchdogMs, ceilingMs + processOverheadMs),
    };
  }

  const usable = Math.max(0, remainingMs - reserveMs);
  const floor = Math.min(ceilingMs, clockFloorMs(remainingMs, floorMs));
  const share =
    usable / Math.max(1, movesToGoEstimate) +
    Math.max(0, incrementMs) * incrementFraction -
    Math.max(0, moveOverheadMs);
  // Capped by the level's time and the hard margin; never under the floor.
  const computeBudgetMs = Math.max(
    1,
    Math.round(Math.max(floor, Math.min(ceilingMs, share, usable))),
  );

  const watchdogTimeoutMs = Math.min(
    maxWatchdogMs,
    Math.ceil(computeBudgetMs + processOverheadMs),
    Math.max(Math.ceil(remainingMs + clockGraceMs), computeBudgetMs + 1),
  );
  return { computeBudgetMs, watchdogTimeoutMs };
}

/**
 * Ladders whose rungs keep their tier ceiling at every clock. Go 9x9 manages its
 * own clock (server-go-bots.ts); the fog engines already scale with the clock
 * (fow-engine-budget.ts, server-dark-xiangqi-engine.ts); `katago-jungle` is
 * visit-bound (150 visits take about 0.9 s against a 6 s ceiling) and its queue
 * timeout is derived from the tier cap (jungle-katago-engine.ts); Xiangqi
 * Mahjong and Chinese checkers have no movetime ceiling to raise.
 */
export const LONG_CLOCK_EXEMPT_LADDERS: ReadonlySet<GameSpecId> = new Set<GameSpecId>([
  'go',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'xiangqi-mahjong',
  'chinese-checkers',
]);

export const LONG_CLOCK = {
  /**
   * The raised ceiling, as a multiple of the tier's own ceiling, by rung from
   * the top of the ladder (decided 2026-12-17): the top rung 3x, the one below
   * it 2x, the third 1.5x. Every lower rung keeps its ceiling...
   */
  taper: [3, 2, 1.5],
  /** ...and no raised ceiling goes over this. */
  maxCeilingMs: 10_000,
} as const;

/**
 * Ids that match a raised rung but name an older search kept for history: the
 * retired FFQ level 8 (50k nodes) resolves under level 7 and keeps its 3 s cap.
 */
const LONG_CLOCK_EXCLUDED_ENGINE_IDS: ReadonlySet<string> = new Set(['misty-ffq-banqi-level-8']);

/**
 * Rungs of a second engine family above a ladder, left out of the taper so the
 * ladder under them keeps its own top three. Misty's Duck Xiangqi reaches her
 * node budget well inside her ceiling, so a raised one would buy her nothing.
 */
export const LONG_CLOCK_UNRAISED_RUNGS: ReadonlySet<string> = new Set([
  'misty-duck-xiangqi-level-8',
]);

/**
 * Each raised engine id and its ceiling multiple, read from the ladders
 * (`BOT_LADDERS`, weakest rung first): the top three rungs of every ladder not
 * exempt, every id a rung matches (its aliases too). An id on two ladders keeps
 * the larger multiple.
 */
export const LONG_CLOCK_CEILING_MULTIPLES: ReadonlyMap<string, number> = (() => {
  const multiples = new Map<string, number>();
  for (const ladder of BOT_LADDERS) {
    if (LONG_CLOCK_EXEMPT_LADDERS.has(ladder.gameSpecId)) continue;
    const rungs = ladder.rungs.filter((rung) => !LONG_CLOCK_UNRAISED_RUNGS.has(rung.engineId));
    LONG_CLOCK.taper.forEach((multiple, fromTop) => {
      const rung = rungs[rungs.length - 1 - fromTop];
      if (!rung) return;
      for (const id of rung.matchEngineIds) {
        if (LONG_CLOCK_EXCLUDED_ENGINE_IDS.has(id)) continue;
        multiples.set(id, Math.max(multiples.get(id) ?? 1, multiple));
      }
    });
  }
  return multiples;
})();

/**
 * Queue timeout for a live pool whose rungs can now hold a slot for a raised
 * ceiling: a queued move outwaits two such searches instead of failing at the
 * harness's 5 s default, which sat above the old ceilings.
 */
export const LONG_CLOCK_POOL_QUEUE_TIMEOUT_MS = 2 * LONG_CLOCK.maxCeilingMs;

/**
 * The most a raised rung's ceiling can reach at any clock: what a provider's
 * safety clamp to its tier's ceiling allows instead. Every other engine, the
 * tier's own ceiling.
 */
export function longClockCeilingCapMs(engineId: string, ceilingMs: number): number {
  const multiple = LONG_CLOCK_CEILING_MULTIPLES.get(engineId);
  if (multiple === undefined) return ceilingMs;
  return Math.max(ceilingMs, Math.min(Math.round(ceilingMs * multiple), LONG_CLOCK.maxCeilingMs));
}

/**
 * The per-move ceiling for a live bot move (decided 2026-12-17). Only the top
 * three rungs of each variant, and only in a rapid or classical game, may think
 * longer than their tier's ceiling: up to `longClockCeilingCapMs` (3x, 2x and
 * 1.5x down the ladder, at most 10 s), with the clock rule's share of the bank
 * plus most of the increment deciding how much of that it spends. Lower rungs,
 * blitz and bullet, untimed and correspondence games keep the tier's ceiling
 * exactly. Only the wall-clock ceiling moves: node, depth and
 * visit caps, nets, threads and hash stay as they are, so a node-capped rung
 * gains only where the old ceiling cut its search short.
 */
export function longClockCeilingMs(input: {
  engineId: string;
  correspondence?: boolean;
  initialMs: number | null | undefined;
  incrementMs: number;
  ceilingMs: number;
}): number {
  const { engineId, correspondence, initialMs, incrementMs, ceilingMs } = input;
  if (correspondence || initialMs === null || initialMs === undefined || initialMs <= 0)
    return ceilingMs;
  const timeClass = timeClassForPace(initialMs, Math.max(0, incrementMs));
  if (timeClass !== 'rapid' && timeClass !== 'classical') return ceilingMs;
  return longClockCeilingCapMs(engineId, ceilingMs);
}

/**
 * Which per-move rule a live top-tier bot uses at a short time control.
 *
 * `flat` is `budgetForMove` above: a fixed moves-to-go of 30, so the bot thinks
 * longest on move 1 and a little less every move after, and ends a 1+1 game with
 * most of its clock unspent (audit `docs-private/research/bot-time-1plus1-audit-2026-10.md`).
 * `phase` is `phaseBudgetForMove` below: a quick first move of the game, the most
 * time from the opening into the early middlegame, less as the game simplifies, and the pace hold spent thinking.
 * `native` hands the engine its own clock (`go wtime/btime/winc/binc`, less a
 * reserve) and lets its time manager decide; only engines whose provider can send
 * a clock (`NATIVE_TIME_ENGINE_IDS`) take it, the rest stay flat.
 *
 * `flat` unless MISTBOARD_BOT_TIME_RULE is `phase` or `native`, so the old rule
 * stays the default and a self-play match can run the rules side by side (each
 * side passes its own rule).
 */
export type BotTimeRule = 'flat' | 'phase' | 'native';

export function botTimeRule(env: NodeJS.ProcessEnv = process.env): BotTimeRule {
  const rule = env.MISTBOARD_BOT_TIME_RULE;
  return rule === 'phase' || rule === 'native' ? rule : 'flat';
}

/**
 * The bots the phase rule is for: the strongest rung of each top family, the
 * ones people play at 1+1. Every ladder rung keeps the flat rule.
 * `engine-time-budget.test.ts` checks each id still resolves to a live tier.
 */
export const PHASE_TIME_ENGINE_IDS: ReadonlySet<string> = new Set([
  'pikafish-xiangqi-level-8',
  'fairy-stockfish-xiangqi-level-8',
  'pikafish-jieqi-strongest',
  'ab-jchess-jieqi',
  'jqe-jieqi',
]);

/** The engines whose live provider can send a UCI clock: the xiangqi L8 rungs. */
export const NATIVE_TIME_ENGINE_IDS: ReadonlySet<string> = new Set([
  'pikafish-xiangqi-level-8',
  'fairy-stockfish-xiangqi-level-8',
]);

export const NATIVE_TIME = {
  /**
   * Taken off the clock the engine is told it has: the 2 s reserve plus 500 ms
   * of process and round-trip latency (prod measures 0-270 ms). The engine's own
   * time manager never plans past its clock, so the real clock keeps this much.
   */
  reserveMs: 2_500,
  /**
   * The process watchdog: the told clock plus this. It stays under the real
   * clock (by `reserveMs - watchdogGraceMs`), so an engine that ignored its clock
   * is killed with a second still on the bot's clock instead of flagging.
   */
  watchdogGraceMs: 1_500,
} as const;

/** A UCI clock for `go wtime/btime/winc/binc`: the side to move's, both sides set to it. */
export type EngineClock = { timeMs: number; incMs: number };

export const PHASE_TIME = {
  /** Applies only at a base clock of this or less (3 min), and only with an increment. */
  maxInitialMs: 180_000,
  /** Clock the bot never plans to go under after its increment lands. */
  reserveMs: 2_000,
  /**
   * Wall time a move may run past its movetime (process overhead, the move's
   * round trip). Prod measures 0-270 ms; the cap below assumes up to this much.
   */
  overrunAllowanceMs: 500,
  incrementFraction: 0.8,
  /** Moves-to-go starts here and shrinks by `movesToGoPerBotMove` per bot move. */
  movesToGoStart: 30,
  movesToGoPerBotMove: 0.25,
  movesToGoMin: 18,
  /**
   * The game's first move (ply 0, the bot playing red): a fixed quick reply, not a
   * share of the clock. Every later move, black's first included, takes a share.
   */
  firstPlyMs: 150,
  /** Multiplier on the share by the bot's own move number (1-based), first match wins. */
  phaseFactors: [
    { throughBotMove: 1, factor: 1.0 },
    { throughBotMove: 20, factor: 1.6 },
    { throughBotMove: 30, factor: 1.1 },
  ],
  lateFactor: 0.9,
} as const;

type TimeRuleInput = {
  rule: BotTimeRule;
  engineId: string;
  initialMs: number | null | undefined;
  incrementMs: number;
};

/** True when `engineId` at this clock should use the phase rule, given the rule in force. */
export function phaseRuleApplies(input: TimeRuleInput): boolean {
  return input.rule === 'phase' && shortClockTopTier(input);
}

/** True when `engineId` at this clock should run its own time manager, given the rule in force. */
export function nativeRuleApplies(input: TimeRuleInput): boolean {
  return (
    input.rule === 'native' &&
    NATIVE_TIME_ENGINE_IDS.has(input.engineId) &&
    shortClockTopTier(input)
  );
}

/** The rule this move actually runs: the one in force where it applies, else `flat`. */
export function effectiveTimeRule(input: TimeRuleInput): BotTimeRule {
  if (phaseRuleApplies(input)) return 'phase';
  if (nativeRuleApplies(input)) return 'native';
  return 'flat';
}

function shortClockTopTier(input: TimeRuleInput): boolean {
  return (
    PHASE_TIME_ENGINE_IDS.has(input.engineId) &&
    typeof input.initialMs === 'number' &&
    input.initialMs > 0 &&
    input.initialMs <= PHASE_TIME.maxInitialMs &&
    input.incrementMs > 0
  );
}

/** The bot's own move number (1-based) from the game's ply count before this move. */
export function botMoveNumber(ply: number): number {
  return Math.floor(Math.max(0, ply) / 2) + 1;
}

export function phaseFactor(botMove: number): number {
  for (const step of PHASE_TIME.phaseFactors) {
    if (botMove <= step.throughBotMove) return step.factor;
  }
  return PHASE_TIME.lateFactor;
}

export type PhaseMoveBudgetInput = {
  reserveMs?: number;
  remainingMs: number | null;
  incrementMs: number;
  ceilingMs: number;
  /** Plies played before this move (0 = the game's first move). */
  ply: number;
  floorMs?: number;
};

export type PhaseMoveBudget = MoveBudget & {
  /**
   * The most this move may be given and still leave the reserve after the
   * increment, with the overrun allowance spent: anything that raises the
   * movetime (the pace target) stays under it.
   */
  capMs: number;
};

/**
 * The phase-shaped allocator: the game's first move (ply 0) is a fixed quick
 * reply; every later one gets `(bank / movesToGo + 0.8·inc) × phaseFactor`, where
 * the bank is the clock over a 2 s reserve and moves-to-go shrinks as the game
 * goes on. The factor weights bot moves 2-20 and tapers after. Clamped to `[floor, ceiling]` and then to `capMs`, which is what keeps
 * it from flagging: a move that runs its full movetime plus the overrun allowance
 * still leaves `reserve` on the clock once the increment lands.
 */
export function phaseBudgetForMove(input: PhaseMoveBudgetInput): PhaseMoveBudget {
  const {
    remainingMs,
    incrementMs,
    ceilingMs,
    ply,
    floorMs = 50,
    reserveMs = PHASE_TIME.reserveMs,
  } = input;
  const botMove = botMoveNumber(ply);
  if (remainingMs === null) {
    return {
      computeBudgetMs: ceilingMs,
      watchdogTimeoutMs: Math.min(60_000, ceilingMs + 1_000),
      capMs: ceilingMs,
    };
  }
  const inc = Math.max(0, incrementMs);
  const bank = Math.max(0, remainingMs - reserveMs);
  const movesToGo = Math.max(
    PHASE_TIME.movesToGoMin,
    PHASE_TIME.movesToGoStart - botMove * PHASE_TIME.movesToGoPerBotMove,
  );
  const raw =
    ply === 0
      ? PHASE_TIME.firstPlyMs
      : (bank / movesToGo + inc * PHASE_TIME.incrementFraction) * phaseFactor(botMove);
  // The move plus its overrun allowance may dip into the reserve by at most the
  // increment it is about to earn, and never by more than the allowance itself:
  // so the clock is back at the reserve once the increment lands, and before it
  // lands it is still at least `reserve - allowance` (no flag even if the engine
  // overruns twice its allowance).
  const capMs = Math.max(
    1,
    Math.floor(
      remainingMs -
        reserveMs -
        PHASE_TIME.overrunAllowanceMs +
        Math.min(inc, PHASE_TIME.overrunAllowanceMs),
    ),
  );
  const computeBudgetMs = Math.max(
    1,
    Math.round(Math.min(capMs, Math.min(ceilingMs, Math.max(floorMs, raw)))),
  );
  const watchdogTimeoutMs = Math.min(
    60_000,
    Math.ceil(computeBudgetMs + 1_000),
    Math.ceil(remainingMs + 2_000),
  );
  return { computeBudgetMs, watchdogTimeoutMs, capMs };
}

/**
 * The native rule's clock for one move: the bot's real clock less
 * `NATIVE_TIME.reserveMs`, for the engine's own time manager. The game's first
 * move (ply 0) gets no clock: it is the same quick fixed reply as under `phase`.
 * `watchdogTimeoutMs` is the hard ceiling on the process.
 */
export function nativeClockForMove(input: {
  reserveMs?: number;
  remainingMs: number;
  incrementMs: number;
  ply: number;
}): { clock: EngineClock | null; movetimeMs: number; watchdogTimeoutMs: number } {
  const reserveMs = input.reserveMs ?? NATIVE_TIME.reserveMs;
  if (input.ply === 0) {
    const movetimeMs = Math.max(1, Math.min(PHASE_TIME.firstPlyMs, input.remainingMs - reserveMs));
    return { clock: null, movetimeMs, watchdogTimeoutMs: movetimeMs + NATIVE_TIME.watchdogGraceMs };
  }
  const clock = {
    timeMs: Math.max(1, Math.floor(input.remainingMs - reserveMs)),
    incMs: Math.max(0, Math.floor(input.incrementMs)),
  };
  return {
    clock,
    // The engine never plans past the clock it is told; this is the most it could take.
    movetimeMs: clock.timeMs,
    watchdogTimeoutMs: nativeWatchdogMs(clock),
  };
}

/** The hard process ceiling for a move searched on `clock`. */
export function nativeWatchdogMs(clock: EngineClock): number {
  return Math.max(1, Math.floor(clock.timeMs)) + NATIVE_TIME.watchdogGraceMs;
}

/** The UCI `go` clock words for a clock: both sides get the mover's figure. */
export function uciClockWords(clock: EngineClock): string {
  const t = Math.max(1, Math.floor(clock.timeMs));
  const i = Math.max(0, Math.floor(clock.incMs));
  return `wtime ${t} btime ${t} winc ${i} binc ${i}`;
}

/**
 * Spend the pace hold thinking: when the reply pace would hold the move until
 * `paceTargetMs`, search until then instead of sleeping. Never past the tier
 * ceiling (it is also a CPU bound on the shared box) or the never-flag cap.
 */
export function paceAwareMovetimeMs(input: {
  budgetMs: number;
  paceTargetMs: number;
  ceilingMs: number;
  capMs: number;
}): number {
  const raised = Math.max(
    input.budgetMs,
    Math.min(input.paceTargetMs, input.ceilingMs, input.capMs),
  );
  return Math.round(raised);
}

export type LiveBotMoveTimeInput = {
  variant?: string;
  correspondence?: boolean;
  /** The rule in force; defaults to `botTimeRule()` (MISTBOARD_BOT_TIME_RULE). */
  rule?: BotTimeRule;
  engineId: string;
  roomId: string;
  /** Plies played before this move. */
  ply: number;
  legalCount: number;
  /** The game's base clock; null when untimed. */
  initialMs: number | null | undefined;
  remainingMs: number | null;
  incrementMs: number;
  ceilingMs: number;
  /** Already spent this turn before the search (a queue wait); off the clock first. */
  waitedMs?: number;
  /** The hard latency margin (`budgetForMove` reserveMs), as each loop has always passed it. */
  flatReserveMs: number;
  floorMs: number;
  /**
   * Wall time a move costs beyond its movetime, for an engine whose overhead is
   * far from CLOCK_RULE.overheadMs (a fresh process per move). Optional.
   */
  moveOverheadMs?: number;
  engineVsEngine: boolean;
  /** Pacing switch, for tests; defaults to MISTBOARD_BOT_PACING. */
  pacingEnabled?: boolean;
};

export type LiveBotMoveTime = {
  /** Under `native`, the most the engine could take (its told clock), not a `go movetime`. */
  movetimeMs: number;
  rule: BotTimeRule;
  /** Set under `native`: send `go ... wtime/btime/winc/binc` from this instead of a movetime. */
  clock?: EngineClock;
  /** The allocator's own figure, before the pace raise (equal to movetimeMs under `flat`). */
  budgetMs: number;
  /**
   * Low-clock mode (engine-low-clock.ts): the clock is at or under the reserve
   * for the rest of the game, so the move is the engine's cheapest (`go depth 1`
   * where the provider can send it); the reply is held only out of the increment
   * (the turn's allowance), so with no increment it is not held.
   */
  lowClock?: true;
};

/**
 * One live move's movetime. Under `flat`, `budgetForMove` (CLOCK_RULE). Under
 * `phase` (only where `phaseRuleApplies`), the phase-shaped budget, raised to
 * the pace target when the reply would be held anyway, so the hold is spent
 * searching instead of sleeping. The pace is read before the search without an
 * eval, so a move that turns out decisive may think longer than its short reply
 * would have waited; it stays under the tier ceiling and the never-flag cap.
 *
 * Every rule spends only the bank over the low-clock reserve (engine-low-clock.ts),
 * the rest of a long game at the engine's cheapest move. At or under it the move
 * is that cheapest move (`lowClock`), with no phase raise; the pace raise, like
 * the hold, stays within the turn's allowance (`turnAllowanceMs`), so it shrinks
 * with the bank. Before 2026-12-13 the search was
 * capped at `remaining - pacingReserve`, and a clock at the reserve returned a
 * movetime of 0, which every loop reads as "skip this turn": the bot sat until
 * it flagged with 5 s on its clock (prod xq_7fe6c5c9, Pikafish L8 at 30+0).
 * The result is positive while any clock is left. It is 0 only for a clock that
 * has already run out (a queue wait included), which every loop reads as "skip":
 * the clock timer ends that game.
 */
export function liveBotMoveTime(input: LiveBotMoveTimeInput): LiveBotMoveTime {
  const waitedMs = Math.max(0, input.waitedMs ?? 0);
  const remainingMs = input.remainingMs === null ? null : Math.max(0, input.remainingMs - waitedMs);
  // A top rung's ceiling at a rapid or classical clock (unchanged everywhere else).
  const ceilingMs = longClockCeilingMs(input);
  const paced = pacingApplies({ ...input, enabled: input.pacingEnabled });
  if (remainingMs !== null && remainingMs <= 0) {
    return { movetimeMs: 0, rule: input.rule ?? botTimeRule(), budgetMs: 0 };
  }
  const rule = effectiveTimeRule({
    rule: input.rule ?? botTimeRule(),
    engineId: input.engineId,
    initialMs: input.initialMs,
    incrementMs: input.incrementMs,
  });
  // The clock the rest of a long game needs at the cheapest move. At or under
  // it the bot plays that move; above it, the rule spends only the bank over it,
  // and the reserve stands in for each rule's own latency margin where larger.
  const lowReserveMs =
    remainingMs === null
      ? 0
      : lowClockReserveMs({
          variant: input.variant,
          engineId: input.engineId,
          ply: input.ply,
          legalCount: input.legalCount,
          initialMs: input.initialMs,
        });
  if (remainingMs !== null && remainingMs <= lowReserveMs) {
    const movetimeMs = Math.max(1, Math.min(lowClockSearchMs(input.variant), remainingMs));
    return { movetimeMs, rule, budgetMs: movetimeMs, lowClock: true };
  }
  const bankMs = remainingMs === null ? null : remainingMs - lowReserveMs;
  const marginMs = (reserveMs: number) => Math.max(0, reserveMs - lowReserveMs);
  // Above the reserve a move never searches less than the low-clock move does:
  // Rapfi's candidate levels return no move under ~40 ms, and the clock floor
  // (bank/60) falls under that once the bank over the reserve is below 3 s.
  const searchFloorMs = Math.min(lowClockSearchMs(input.variant), ceilingMs);
  if (rule === 'native' && bankMs !== null) {
    const native = nativeClockForMove({
      remainingMs: bankMs,
      incrementMs: input.incrementMs,
      ply: input.ply,
      reserveMs: marginMs(NATIVE_TIME.reserveMs),
    });
    return {
      movetimeMs: native.movetimeMs,
      rule: 'native',
      budgetMs: native.movetimeMs,
      ...(native.clock ? { clock: native.clock } : {}),
    };
  }
  if (rule !== 'phase') {
    const { computeBudgetMs } = budgetForMove({
      remainingMs: bankMs,
      incrementMs: input.incrementMs,
      ceilingMs,
      reserveMs: marginMs(input.flatReserveMs),
      floorMs: input.floorMs,
      ...(input.moveOverheadMs !== undefined ? { moveOverheadMs: input.moveOverheadMs } : {}),
    });
    const flatMs = Math.max(computeBudgetMs, searchFloorMs);
    return { movetimeMs: flatMs, rule: 'flat', budgetMs: flatMs };
  }
  const budget = phaseBudgetForMove({
    remainingMs: bankMs,
    incrementMs: input.incrementMs,
    ceilingMs,
    ply: input.ply,
    reserveMs: marginMs(PHASE_TIME.reserveMs),
    floorMs: bankMs === null ? input.floorMs : clockFloorMs(bankMs, input.floorMs),
  });
  const pace = replyPace({
    variant: input.variant,
    initialMs: input.initialMs,
    correspondence: input.correspondence,
    roomId: input.roomId,
    ply: input.ply,
    legalCount: input.legalCount,
    cp: null,
    mate: null,
    remainingMs: input.remainingMs,
    incrementMs: input.incrementMs,
    computeMs: waitedMs,
    engineVsEngine: input.engineVsEngine,
    enabled: input.pacingEnabled,
  });
  // The raise is the hold spent thinking, so it keeps within the turn's
  // allowance, as the hold does (engine-low-clock.ts).
  const holdCapMs =
    paced && input.remainingMs !== null
      ? Math.max(
          1,
          Math.floor(
            turnAllowanceMs({
              variant: input.variant,
              engineId: input.engineId,
              ply: input.ply,
              legalCount: input.legalCount,
              initialMs: input.initialMs,
              remainingMs: input.remainingMs,
              incrementMs: input.incrementMs,
            }) -
              waitedMs -
              lowClockOverheadMs(input.variant, input.engineId),
          ),
        )
      : Number.POSITIVE_INFINITY;
  const movetimeMs =
    pace.reason === 'paced'
      ? paceAwareMovetimeMs({
          budgetMs: budget.computeBudgetMs,
          paceTargetMs: pace.targetMs - waitedMs,
          ceilingMs,
          capMs: Math.min(budget.capMs, holdCapMs),
        })
      : budget.computeBudgetMs;
  return {
    movetimeMs: Math.max(movetimeMs, searchFloorMs),
    rule: 'phase',
    budgetMs: budget.computeBudgetMs,
  };
}
