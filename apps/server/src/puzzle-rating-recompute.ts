// Rebuild puzzle Glicko ratings by replaying rated attempts (#1457).
//
// puzzle_attempts keeps each first outcome but not the puzzle's rating before
// and after it, nor the player's deviation, so the replay re-runs both sides:
// every rated attempt in time order through ratePuzzleAttempt, each puzzle from
// the seed the attempt route uses (solution length and the store's derived
// difficulty), each player from newPlayerPuzzleRating per variant. Attempts by
// an excluded account on or after `since` drop out of the replay; everything
// else replays as recorded.
//
// What it writes: puzzle_ratings rating, rating_deviation and volatility, and
// nothing else. Player puzzle ratings, attempt rows, plays and solves, the
// leaderboard and Storm/Streak bests are left as they are. The replayed player
// ratings exist only in memory, to give each puzzle the opponent it would have
// met.
//
// Scope: by default only puzzles an excluded attempt touched are written. The
// stored ratings of every other puzzle came from seeds and starting ratings
// that have changed since (#712 raised the new-player start; the derived
// difficulty prior replaced the depth seed), so a full replay would move them
// for reasons unrelated to the excluded account. The report prints that drift
// as a fidelity read; `scope: 'all'` writes it too.

import type pg from 'pg';
import type { Glicko2 } from './glicko.js';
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
  /** Which puzzles may be written: those an excluded attempt touched, or all. */
  scope?: 'excluded' | 'all';
};

export type PuzzleRatingShift = {
  puzzleId: string;
  variant: string;
  before: Glicko2;
  after: Glicko2;
  /** after.rating - before.rating */
  shift: number;
};

export type RecomputePuzzleRatingsReport = {
  applied: boolean;
  scope: 'excluded' | 'all';
  excludedUserIds: string[];
  attemptsReplayed: number;
  attemptsExcluded: number;
  /** Puzzles in scope whose stored rating differs from the replay, largest shift first. */
  changed: PuzzleRatingShift[];
  meanShift: number;
  medianShift: number;
  /** Puzzles with rated attempts that left the serving set: no seed, never written. */
  skippedNoSeed: string[];
  /** Out-of-scope puzzles whose replay differs from storage by a rating point or more. */
  drift: { puzzles: number; meanAbs: number };
};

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

async function computeRecompute(
  db: Queryable,
  options: RecomputePuzzleRatingsOptions,
): Promise<{ report: Omit<RecomputePuzzleRatingsReport, 'applied'> }> {
  const scope = options.scope ?? 'excluded';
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

  const puzzles = new Map<string, Glicko2>();
  const players = new Map<string, Glicko2>();
  const touched = new Set<string>();
  const noSeed = new Set<string>();
  let replayed = 0;
  for (const attempt of attempts) {
    if (attempt.excluded) {
      touched.add(attempt.puzzle_id);
      continue;
    }
    let puzzle = puzzles.get(attempt.puzzle_id);
    if (!puzzle) {
      const seed = seedFor(attempt.puzzle_id);
      if (!seed) noSeed.add(attempt.puzzle_id);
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

  const changed: PuzzleRatingShift[] = [];
  const skippedNoSeed = new Set(noSeed);
  let driftCount = 0;
  let driftSum = 0;
  for (const row of storedRows) {
    const inScope = scope === 'all' || touched.has(row.puzzle_id);
    const seed = seedFor(row.puzzle_id);
    if (!seed) {
      if (inScope) skippedNoSeed.add(row.puzzle_id);
      continue;
    }
    const after = puzzles.get(row.puzzle_id) ?? seed;
    const before = storedGlicko(row);
    if (!inScope) {
      const diff = Math.abs(after.rating - before.rating);
      if (diff >= 1) {
        driftCount++;
        driftSum += diff;
      }
      continue;
    }
    if (sameGlicko(before, after)) continue;
    changed.push({
      puzzleId: row.puzzle_id,
      variant: row.variant,
      before,
      after,
      shift: after.rating - before.rating,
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
      scope,
      excludedUserIds,
      attemptsReplayed: replayed,
      attemptsExcluded: attempts.length - replayed,
      changed,
      meanShift: shifts.length ? shifts.reduce((sum, s) => sum + s, 0) / shifts.length : 0,
      medianShift,
      skippedNoSeed: [...skippedNoSeed].sort(),
      drift: { puzzles: driftCount, meanAbs: driftCount ? driftSum / driftCount : 0 },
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
