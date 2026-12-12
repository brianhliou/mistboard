// How long each side took over its moves, as a second sign beside the engine
// match. A person answers an obvious move quickly and stops to think about a
// hard one; copying moves from elsewhere tends to take the same time for both.
// Descriptive evidence only, like the rest of the summary: nothing is flagged.
import type { FairPlayMove, FairPlaySummaryGame } from './fair-play-summary.js';

/** Easy and other moves are compared only with this many of each. Starting
 * value, set 2026-12-11. */
export const FAIR_PLAY_MIN_EASY_TIMED = 20;

/** At most this many legal moves leaves little to think about. */
const FEW_CHOICES = 3;
const OPENING_PLIES = 10;

type Clock = {
  activeColor: string | null;
  remainingMs: Record<string, number>;
  runningSince: number | null;
};

/** Reads each ply's thinking time off the replayed clock, so a paused game's
 * gap and the untimed first moves are never counted as thought. */
export function createMoveTimer() {
  let before: Clock | null = null;
  return {
    /** The time the mover's clock lost on this turn, or null when it did not run. */
    spent(clock: Clock | null | undefined, color: string, at: number): number | null {
      if (!before || !clock || clock.activeColor !== color || clock.runningSince === null)
        return null;
      const left = clock.remainingMs[color]! - Math.max(0, at - clock.runningSince);
      const spent = before.remainingMs[color]! - left;
      return Number.isFinite(spent) && spent >= 0 ? spent : null;
    },
    /** The clock a counted ply left behind; null when the next turn is untimed. */
    after(clock: Clock | null | undefined): void {
      before = clock ?? null;
    },
  };
}

type Sample = { ms: number; easy: boolean };

export function isEasyMove(move: FairPlayMove): boolean {
  return move.legalMoves.length <= FEW_CHOICES || move.takesLastMoved === true;
}

export function moveTimeSamples(game: FairPlaySummaryGame): {
  account: Sample[];
  opponents: Sample[];
} {
  const account: Sample[] = [];
  const opponents: Sample[] = [];
  // A correspondence move's time is when the player next looked, not thought.
  if (game.timeClass === 'correspondence') return { account, opponents };
  for (const [ply, move] of (game.moves ?? []).entries()) {
    if (ply < OPENING_PLIES || typeof move.spentMs !== 'number') continue;
    const side = move.color === game.playerColor ? account : opponents;
    side.push({ ms: move.spentMs, easy: isEasyMove(move) });
  }
  return { account, opponents };
}

/** Linear-interpolated quantile of sorted values. */
function quantile(sorted: readonly number[], share: number): number {
  const at = (sorted.length - 1) * share;
  const low = Math.floor(at);
  return sorted[low]! + (sorted[Math.ceil(at)]! - sorted[low]!) * (at - low);
}

function median(samples: readonly Sample[]): number | null {
  if (!samples.length) return null;
  return quantile(
    samples.map((sample) => sample.ms).sort((a, b) => a - b),
    0.5,
  );
}

/** One side's times over some games: the average, where the middle half of them
 * fall, and the typical time on easy moves beside all others. */
export function summarizeMoveTimes(
  games: readonly (readonly Sample[])[],
  minimum: { games: number; samples: number },
) {
  const samples = games.flat();
  const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const easy = samples.filter((sample) => sample.easy);
  const other = samples.filter((sample) => !sample.easy);
  return {
    samples: sorted.length,
    enoughData:
      games.filter((game) => game.length > 0).length >= minimum.games &&
      sorted.length >= minimum.samples,
    averageMs: sorted.length ? sorted.reduce((sum, ms) => sum + ms, 0) / sorted.length : null,
    middleHalfMs: sorted.length
      ? { low: quantile(sorted, 0.25), high: quantile(sorted, 0.75) }
      : null,
    easy: { samples: easy.length, medianMs: median(easy) },
    other: { samples: other.length, medianMs: median(other) },
    enoughEasy: easy.length >= FAIR_PLAY_MIN_EASY_TIMED && other.length >= FAIR_PLAY_MIN_EASY_TIMED,
  };
}
