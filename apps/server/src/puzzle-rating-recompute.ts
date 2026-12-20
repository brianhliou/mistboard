// Take one account's rated attempts back out of puzzle ratings (#1457).
//
// puzzle_attempts keeps each first outcome but not the puzzle's rating before
// and after it, nor the player's deviation, so the replay re-runs both sides:
// every rated attempt in time order through ratePuzzleAttempt, each puzzle from
// the seed the attempt route uses today (solution length and the store's
// derived difficulty), each player from newPlayerPuzzleRating per variant.
//
// The seed is not the start prod used for many puzzles (#712 raised the
// new-player start; the derived difficulty prior replaced the depth seed), so a
// replay from it does not land on the stored rating. Writing the replay would
// move puzzles by that seed error. Instead the replay runs twice from the same
// seed, once with every attempt (withAll) and once without the excluded
// account's attempts on or after `since` (without), and each touched puzzle is
// written as stored + (without - withAll): the seed error is common to both
// runs and cancels, leaving the excluded account's effect.
//
// What it writes: puzzle_ratings rating, rating_deviation and volatility of the
// puzzles an excluded attempt touched, and nothing else. Player puzzle
// ratings, attempt rows, plays and solves, the leaderboard and Storm/Streak
// bests are left as they are. The replayed player ratings exist only in
// memory, to give each puzzle the opponent it would have met.
//
// Not idempotent: the excluded attempts stay in puzzle_attempts, so a second
// apply subtracts their effect again. scripts/recompute-puzzle-ratings.mjs
// keeps a local log of applied runs and refuses a repeat.
//
// The report also prints how far the full replay lands from storage (drift),
// for touched and untouched puzzles, as a read on the replay's fidelity.

import type pg from 'pg';
import { DEFAULT_RD, type Glicko2 } from './glicko.js';
import { getPool, withTransaction } from './persistence-db.js';
import { newPlayerPuzzleRating, ratePuzzleAttempt, seedPuzzleRating } from './puzzle-rating.js';
import { getPuzzleStore } from './puzzle-store.js';

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

export type RecomputePuzzleRatingsOptions = {
  /** Account ids or `@handle`s whose attempts drop out of the replay. */
  excludeUsers: readonly string[];
  /** Only the excluded accounts' attempts at or after this instant drop out. */
  since?: Date | null;
  /** Write the result in one transaction. Default false: a dry run. */
  apply?: boolean;
};

export type PuzzleRatingShift = {
  puzzleId: string;
  variant: string;
  /** The stored rating. */
  before: Glicko2;
  /** What is written: before + (replay.without - replay.withAll), bounded. */
  after: Glicko2;
  /** after.rating - before.rating: the excluded account's effect. */
  shift: number;
  /** Both replays from today's seed. */
  replay: { withAll: Glicko2; without: Glicko2 };
  /** replay.withAll.rating - before.rating: how far the full replay misses storage. */
  replayMiss: number;
};

export type RecomputePuzzleRatingsReport = {
  applied: boolean;
  excludedUserIds: string[];
  attemptsReplayed: number;
  attemptsExcluded: number;
  /** Touched puzzles whose rating moves, largest shift first. */
  changed: PuzzleRatingShift[];
  meanShift: number;
  medianShift: number;
  /** Puzzles with rated attempts that left the serving set: no seed, never written. */
  skippedNoSeed: string[];
  /**
   * Fidelity of the full replay: puzzles whose withAll replay differs from
   * storage by a rating point or more, and the mean of those differences.
   * Touched puzzles cancel this error; it is printed, never written.
   */
  drift: {
    untouched: { puzzles: number; meanAbs: number };
    touched: { puzzles: number; meanAbs: number };
  };
};

// Bounds on the written deviation and volatility. Removing attempts only adds
// uncertainty, so rd normally rises; the cap is the starting deviation and the
// floor keeps a heavily played puzzle from reaching zero. Glicko has no
// system minimum of its own; 30 sits below every stored puzzle deviation we
// expect (lichess floors game deviation at 45) and never lifts a stored value
// that is already lower.
const RD_FLOOR = 30;
const VOLATILITY_MIN = 0.01;
const VOLATILITY_MAX = 0.2;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function applyReplayDelta(stored: Glicko2, withAll: Glicko2, without: Glicko2): Glicko2 {
  const rd = stored.rd + (without.rd - withAll.rd);
  const volatility = stored.volatility + (without.volatility - withAll.volatility);
  return {
    rating: stored.rating + (without.rating - withAll.rating),
    rd: clamp(rd, Math.min(RD_FLOOR, stored.rd), DEFAULT_RD),
    volatility: clamp(
      volatility,
      Math.min(VOLATILITY_MIN, stored.volatility),
      Math.max(VOLATILITY_MAX, stored.volatility),
    ),
  };
}

type AttemptRow = {
  user_id: string;
  puzzle_id: string;
  variant: string;
  solved: boolean;
  excluded: boolean;
};

type StoredRow = {
  puzzle_id: string;
  variant: string;
  rating: number;
  rating_deviation: number;
  volatility: number;
};

export async function resolvePuzzleRecomputeUsers(
  db: Queryable,
  refs: readonly string[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const ref of refs) {
    const byHandle = ref.startsWith('@');
    const { rows } = await db.query<{ id: string }>(
      byHandle
        ? 'SELECT id FROM users WHERE lower(handle) = lower($1)'
        : 'SELECT id FROM users WHERE id = $1',
      [byHandle ? ref.slice(1) : ref],
    );
    if (!rows[0]) throw new Error(`no account matches ${ref}`);
    ids.push(rows[0].id);
  }
  return [...new Set(ids)];
}

const sameGlicko = (a: Glicko2, b: Glicko2) =>
  Math.abs(a.rating - b.rating) < 1e-6 &&
  Math.abs(a.rd - b.rd) < 1e-6 &&
  Math.abs(a.volatility - b.volatility) < 1e-9;

const driftOf = (diffs: number[]) => {
  const over = diffs.filter((d) => d >= 1);
  return {
    puzzles: over.length,
    meanAbs: over.length ? over.reduce((sum, d) => sum + d, 0) / over.length : 0,
  };
};

async function computeRecompute(
  db: Queryable,
  options: RecomputePuzzleRatingsOptions,
): Promise<{ report: Omit<RecomputePuzzleRatingsReport, 'applied'> }> {
  if (options.excludeUsers.length === 0) throw new Error('excludeUsers is empty');
  const excludedUserIds = await resolvePuzzleRecomputeUsers(db, options.excludeUsers);
  const store = await getPuzzleStore();

  // Ties on created_at (one transaction's now()) break on the key, so two runs
  // over the same rows replay in the same order.
  const { rows: attempts } = await db.query<AttemptRow>(
    `SELECT user_id, puzzle_id, variant, solved,
            (user_id = ANY($1::text[]) AND ($2::timestamptz IS NULL OR created_at >= $2)) AS excluded
     FROM puzzle_attempts
     WHERE rated
     ORDER BY created_at, user_id, puzzle_id`,
    [excludedUserIds, options.since ?? null],
  );
  const { rows: storedRows } = await db.query<StoredRow>(
    'SELECT puzzle_id, variant, rating, rating_deviation, volatility FROM puzzle_ratings',
  );
  const stored = new Map<string, StoredRow>(storedRows.map((row) => [row.puzzle_id, row]));
  const storedGlicko = (row: StoredRow): Glicko2 => ({
    rating: Number(row.rating),
    rd: Number(row.rating_deviation),
    volatility: Number(row.volatility),
  });

  const seedFor = (puzzleId: string): Glicko2 | null => {
    const puzzle = store.byId.get(puzzleId);
    return puzzle
      ? seedPuzzleRating(puzzle.solution.length, store.difficultyById.get(puzzleId))
      : null;
  };

  const replay = (dropExcluded: boolean) => {
    const puzzles = new Map<string, Glicko2>();
    const players = new Map<string, Glicko2>();
    let replayed = 0;
    for (const attempt of attempts) {
      if (dropExcluded && attempt.excluded) continue;
      let puzzle = puzzles.get(attempt.puzzle_id);
      if (!puzzle) {
        const seed = seedFor(attempt.puzzle_id);
        // A puzzle outside the store still needs a rating to rate its players
        // against; its stored one stands in, and it is never written.
        const row = stored.get(attempt.puzzle_id);
        puzzle = seed ?? (row ? storedGlicko(row) : seedPuzzleRating(0));
      }
      const playerKey = `${attempt.user_id}\u0000${attempt.variant}`;
      const player = players.get(playerKey) ?? newPlayerPuzzleRating();
      const change = ratePuzzleAttempt(player, puzzle, attempt.solved);
      players.set(playerKey, change.user);
      puzzles.set(attempt.puzzle_id, change.puzzle);
      replayed++;
    }
    return { puzzles, replayed };
  };
  const all = replay(false);
  const kept = replay(true);
  const touched = new Set(attempts.filter((a) => a.excluded).map((a) => a.puzzle_id));

  const changed: PuzzleRatingShift[] = [];
  const skippedNoSeed = new Set<string>();
  const untouchedDiffs: number[] = [];
  const touchedDiffs: number[] = [];
  for (const row of storedRows) {
    const seed = seedFor(row.puzzle_id);
    const isTouched = touched.has(row.puzzle_id);
    if (!seed) {
      if (isTouched) skippedNoSeed.add(row.puzzle_id);
      continue;
    }
    const before = storedGlicko(row);
    const withAll = all.puzzles.get(row.puzzle_id) ?? seed;
    const replayMiss = withAll.rating - before.rating;
    if (!isTouched) {
      untouchedDiffs.push(Math.abs(replayMiss));
      continue;
    }
    touchedDiffs.push(Math.abs(replayMiss));
    const without = kept.puzzles.get(row.puzzle_id) ?? seed;
    const after = applyReplayDelta(before, withAll, without);
    if (sameGlicko(before, after)) continue;
    changed.push({
      puzzleId: row.puzzle_id,
      variant: row.variant,
      before,
      after,
      shift: after.rating - before.rating,
      replay: { withAll, without },
      replayMiss,
    });
  }
  changed.sort(
    (a, b) => Math.abs(b.shift) - Math.abs(a.shift) || a.puzzleId.localeCompare(b.puzzleId),
  );
  const shifts = changed.map((c) => c.shift).sort((a, b) => a - b);
  const mid = Math.floor(shifts.length / 2);
  const medianShift =
    shifts.length === 0
      ? 0
      : shifts.length % 2
        ? shifts[mid]!
        : (shifts[mid - 1]! + shifts[mid]!) / 2;
  return {
    report: {
      excludedUserIds,
      attemptsReplayed: kept.replayed,
      attemptsExcluded: all.replayed - kept.replayed,
      changed,
      meanShift: shifts.length ? shifts.reduce((sum, s) => sum + s, 0) / shifts.length : 0,
      medianShift,
      skippedNoSeed: [...skippedNoSeed].sort(),
      drift: { untouched: driftOf(untouchedDiffs), touched: driftOf(touchedDiffs) },
    },
  };
}

export async function recomputePuzzleRatings(
  options: RecomputePuzzleRatingsOptions,
): Promise<RecomputePuzzleRatingsReport> {
  if (!options.apply) {
    const { report } = await computeRecompute(getPool(), options);
    return { ...report, applied: false };
  }
  return withTransaction(async (client) => {
    // Hold off live attempts (they update puzzle_ratings) from the read to the
    // write, so none lands between the replay and the overwrite. Reads go on.
    await client.query('LOCK TABLE puzzle_ratings IN EXCLUSIVE MODE');
    const { report } = await computeRecompute(client, options);
    if (report.changed.length) {
      await client.query(
        `UPDATE puzzle_ratings AS p
         SET rating = v.rating, rating_deviation = v.rd, volatility = v.volatility
         FROM unnest($1::text[], $2::float8[], $3::float8[], $4::float8[]) AS v(id, rating, rd, volatility)
         WHERE p.puzzle_id = v.id`,
        [
          report.changed.map((c) => c.puzzleId),
          report.changed.map((c) => c.after.rating),
          report.changed.map((c) => c.after.rd),
          report.changed.map((c) => c.after.volatility),
        ],
      );
    }
    return { ...report, applied: true };
  });
}
