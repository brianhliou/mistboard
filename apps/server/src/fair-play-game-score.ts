// Stage 1 fair-play score for one seat of one finished game (decided
// 2026-12-13). A score only: nothing here or downstream restricts, hides or
// marks a player, and no player ever sees it. An admin reads the Flagged tab
// and decides.
//
// The timing screen runs first, on move times the event history already holds.
// A game that crosses at least one timing line goes on the idle analysis lane,
// and engine agreement is added once its analysis exists. One signal alone
// never flags a game: assisted play shows in more than one way at once, while
// any single figure has honest outliers (a fast player, a quiet endgame, a
// strong game).
import {
  FAIR_PLAY_MIN_GAME_CHECKED,
  type FairPlayMove,
  type FairPlaySummaryGame,
  summarizeFairPlayGame,
} from './fair-play-summary.js';

/** Bumped when a signal or line changes, so old rows can be told apart.
 * 2 (2026-12-13): per-variant spread lines and the thin-baseline floor. */
export const FAIR_PLAY_SCORER_VERSION = 2;

/** The first plies are book or habit, not thought. */
const OPENING_PLIES = 10;

/** A seat's timing is read only from this many counted moves. */
export const FAIR_PLAY_MIN_TIMED_MOVES = 20;

/** A player's own baseline needs this many earlier games in the same variant
 * and pace, each long enough to be scored itself (FAIR_PLAY_MIN_TIMED_MOVES)... */
export const FAIR_PLAY_MIN_BASELINE_GAMES = 5;

/** ...and this many timed moves across them. The 30-day rehearsal (2026-12-13)
 * crossed fastVsBaseline on all 3 crazyhouse xiangqi seats it scored, and on its
 * one dark chess and one gomoku crossing, all one account's, all from baselines
 * of short games (1 to 17 timed moves each, lost or resigned early; the 30+0
 * crazyhouse seats leaned on 60+1 games that share its bullet class), with at
 * most two games of 20+ timed moves among them. The median of a handful of
 * opening moves is not how the player usually thinks. */
export const FAIR_PLAY_MIN_BASELINE_TIMED_MOVES = 150;

/** One earlier game in a player's baseline. */
export type FairPlayBaselineGame = { medianMs: number; timedMoves: number };

/** The earlier games a baseline may use, or none when they are too thin to say
 * how the player usually thinks. */
export function usableFairPlayBaseline(
  games: readonly FairPlayBaselineGame[],
): FairPlayBaselineGame[] {
  const usable = games.filter((game) => game.timedMoves >= FAIR_PLAY_MIN_TIMED_MOVES);
  const moves = usable.reduce((sum, game) => sum + game.timedMoves, 0);
  return usable.length >= FAIR_PLAY_MIN_BASELINE_GAMES &&
    moves >= FAIR_PLAY_MIN_BASELINE_TIMED_MOVES
    ? usable
    : [];
}

/** Flagged takes this many signals over their lines. */
export const FAIR_PLAY_FLAG_SIGNALS = 2;

export type FairPlayLines = {
  /** fastVsBaseline is over when this game's median think time is at most
   * this share of the player's usual median. */
  baselineRatio: number;
  /** flatTimes is over when the think times' coefficient of variation is at
   * most this. */
  flatCv: number;
  /** A reply under this many ms counts as very fast. */
  fastReplyMs: number;
  /** fastReplies is over when at least this share of non-forced replies is
   * very fast. */
  fastReplyShare: number;
  /** engineAgreement is over when the engine's top move was played at least
   * this often. */
  topMoveMatch: number;
};

/** Starting lines, set 2026-12-13 before any honest distribution was read;
 * stage 2 resets them from the scored games. Why each:
 * - baselineRatio 0.4: one person's game-to-game median moves by about half
 *   either way; under 40% of their own usual is a different way of playing.
 * - flatCv 0.35: human think times are long-tailed (a coefficient of variation
 *   near 1 is ordinary); a relay pays the same lookup cost on every move,
 *   forced or not.
 * - fastReplyMs 400 / share 0.5: a two-click move takes most people 400 ms
 *   after the reply lands even when it is obvious; half the non-forced moves
 *   under that, with no premove to explain it, is not seeing and clicking.
 * - topMoveMatch 0.85: strong players match the analysis engine's first
 *   choice well under that in non-forced positions past the opening. */
export const FAIR_PLAY_DEFAULT_LINES: FairPlayLines = {
  baselineRatio: 0.4,
  flatCv: 0.35,
  fastReplyMs: 400,
  fastReplyShare: 0.5,
  topMoveMatch: 0.85,
};

/** Per-variant lines. A one-click move (placing a stone, flipping a piece) is
 * faster by hand, and five-in-a-row play is mostly obvious blocks.
 *
 * flatCv per variant (set 2026-12-13 from the 30-day prod rehearsal of scored
 * bot game seats, docs-private/fair-play/rehearsal-2026-12-13.md): the highest
 * line on a 0.05 step at or under which at most 5% of the variant's seats fell,
 * never above the 0.35 default. Only variants with 15 or more scored seats get
 * one; at 15 seats one seat is 6.7%, so there the rule means "below every seat
 * seen". Lines only move down here; raising one for reach waits for stage 2.
 * - xiangqi 0.25: 92 seats, 8 (8.7%) at or under 0.35; the lowest 0.164, the
 *   next ones 0.286 to 0.34, mostly 30+0 bullet. At 0.25, at most 2 (2.2%).
 * - dark-chess 0.2: 18 seats, 2 (11.1%) under 0.35, the lowest 0.225. 0 of 18.
 * - jungle 0.15: 15 seats, 7 (46.7%) under 0.35, median 0.379, the lowest
 *   0.201. Jungle is naturally even: most moves are one-step walks of similar
 *   weight. 0 of 15; a relay's constant lookups still sit under it.
 * - banqi (113 seats, lowest 0.472) and jieqi (129, 2 under 0.35, 1.6%) meet
 *   the 5% rule at the default.
 * Too few seats to set one, so 0.35 stays: three-kingdoms-banqi 11,
 * chinese-checkers 6, jungle-flip 5, gomoku 4, go 3, crazyhouse-xiangqi 3,
 * duck-xiangqi 2, and dark-xiangqi and ffq-banqi (never replayed before). */
const ONE_CLICK = { fastReplyMs: 250 };
export const FAIR_PLAY_VARIANT_LINES: Readonly<Record<string, Partial<FairPlayLines>>> = {
  xiangqi: { flatCv: 0.25 },
  'dark-chess': { flatCv: 0.2 },
  jungle: { flatCv: 0.15 },
  gomoku: { ...ONE_CLICK, topMoveMatch: 0.92 },
  go: ONE_CLICK,
  banqi: ONE_CLICK,
  'ffq-banqi': ONE_CLICK,
  'three-kingdoms-banqi': ONE_CLICK,
  'jungle-flip': ONE_CLICK,
};

/** Variants whose board offers premoves: a reply made before the opponent's
 * move arrived is honest there, so very fast replies say nothing. Premove
 * lives only in the chessground renderer (apps/web/src/live-render.ts). */
export const FAIR_PLAY_PREMOVE_VARIANTS: ReadonlySet<string> = new Set(['chess', 'dark-chess']);

export function fairPlayLinesFor(variant: string): FairPlayLines {
  return { ...FAIR_PLAY_DEFAULT_LINES, ...FAIR_PLAY_VARIANT_LINES[variant] };
}

export type FairPlaySignal = {
  /** The measured figure, or null when this game cannot give it. */
  value: number | null;
  line: number;
  over: boolean;
  samples: number;
};

export type FairPlaySignalName = 'fastVsBaseline' | 'flatTimes' | 'fastReplies' | 'engineAgreement';
export const FAIR_PLAY_TIMING_SIGNALS: readonly FairPlaySignalName[] = [
  'fastVsBaseline',
  'flatTimes',
  'fastReplies',
];

export type FairPlaySignals = Partial<Record<FairPlaySignalName, FairPlaySignal>>;

export type FairPlayTiming = {
  signals: FairPlaySignals;
  medianMs: number | null;
  timedMoves: number;
};

function quantile(sorted: readonly number[], share: number): number {
  const at = (sorted.length - 1) * share;
  const low = Math.floor(at);
  return sorted[low]! + (sorted[Math.ceil(at)]! - sorted[low]!) * (at - low);
}

export function medianOf(values: readonly number[]): number | null {
  if (!values.length) return null;
  return quantile(
    [...values].sort((a, b) => a - b),
    0.5,
  );
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function signal(value: number | null, line: number, over: boolean, samples: number) {
  return { value: value === null ? null : round(value), line, over, samples };
}

/** The seat's counted moves: past the opening, with a clock reading. A
 * correspondence game has none (a move's time is when the player next looked). */
export function timedSeatMoves(
  moves: readonly FairPlayMove[],
  color: string,
  timeClass: string | null,
): (FairPlayMove & { spentMs: number })[] {
  if (timeClass === 'correspondence') return [];
  return moves.flatMap((move, ply) =>
    ply >= OPENING_PLIES && move.color === color && typeof move.spentMs === 'number'
      ? [move as FairPlayMove & { spentMs: number }]
      : [],
  );
}

/** The three timing signals for one seat. `baseline` is the player's own
 * earlier games of the same variant and pace (each one's median think time and
 * timed moves); a thin one (usableFairPlayBaseline) gives no figure. */
export function scoreFairPlayTiming(input: {
  variant: string;
  timeClass: string | null;
  color: string;
  moves: readonly FairPlayMove[];
  baseline: readonly FairPlayBaselineGame[];
}): FairPlayTiming {
  const lines = fairPlayLinesFor(input.variant);
  const timed = timedSeatMoves(input.moves, input.color, input.timeClass);
  const times = timed.map((move) => move.spentMs);
  const medianMs = medianOf(times);
  const enough = times.length >= FAIR_PLAY_MIN_TIMED_MOVES;
  const signals: FairPlaySignals = {};

  const usable = usableFairPlayBaseline(input.baseline);
  const baseline = usable.length ? medianOf(usable.map((game) => game.medianMs)) : null;
  const ratio = enough && medianMs !== null && baseline ? medianMs / baseline : null;
  signals.fastVsBaseline = signal(
    ratio,
    lines.baselineRatio,
    ratio !== null && ratio <= lines.baselineRatio,
    usable.length,
  );

  // Every counted move, forced ones included: a person answers a forced move
  // at once, so a flat spread over both is the tell.
  const mean = times.length ? times.reduce((sum, ms) => sum + ms, 0) / times.length : 0;
  const cv =
    enough && mean > 0
      ? Math.sqrt(times.reduce((sum, ms) => sum + (ms - mean) ** 2, 0) / times.length) / mean
      : null;
  signals.flatTimes = signal(cv, lines.flatCv, cv !== null && cv <= lines.flatCv, times.length);

  if (!FAIR_PLAY_PREMOVE_VARIANTS.has(input.variant)) {
    const choices = timed.filter((move) => move.legalMoves.length > 1);
    const fast = choices.filter((move) => move.spentMs < lines.fastReplyMs).length;
    const share = choices.length >= FAIR_PLAY_MIN_TIMED_MOVES ? fast / choices.length : null;
    signals.fastReplies = signal(
      share,
      lines.fastReplyShare,
      share !== null && share >= lines.fastReplyShare,
      choices.length,
    );
  }
  return {
    signals,
    medianMs: medianMs === null ? null : Math.round(medianMs),
    timedMoves: times.length,
  };
}

/** Engine agreement from the stored analysis, read the way the account
 * summary reads it (opening, forced and decided moves skipped). */
export function scoreFairPlayEngine(game: FairPlaySummaryGame): FairPlaySignal | null {
  const summary = summarizeFairPlayGame(game);
  if (summary.analysisStatus !== 'ready') return null;
  const { samples, rate } = summary.account.topMoveMatch;
  const line = fairPlayLinesFor(game.variant).topMoveMatch;
  const enough = samples >= FAIR_PLAY_MIN_GAME_CHECKED && rate !== null;
  return signal(enough ? rate : null, line, enough && rate >= line, samples);
}

export function fairPlaySignalsOver(signals: FairPlaySignals): number {
  return Object.values(signals).filter((s) => s?.over === true).length;
}

/** Whether the timing screen sends this game to the engine lane. */
export function passesTimingScreen(signals: FairPlaySignals): boolean {
  return FAIR_PLAY_TIMING_SIGNALS.some((name) => signals[name]?.over === true);
}

export function isFairPlayFlagged(signals: FairPlaySignals): boolean {
  return fairPlaySignalsOver(signals) >= FAIR_PLAY_FLAG_SIGNALS;
}
