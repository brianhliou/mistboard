// Reset one account's puzzle standing to what it was before a cut-off (#1457).
//
// Four things move, and nothing else:
//
// 1. user_puzzle_ratings rating, rating_deviation and volatility, per variant
//    the account rated a puzzle in on or after `since`. The rating goes back to
//    the value the account held at the cut-off: every attempt row records the
//    rounded rating before it, so the first attempt at or after `since` carries
//    it exactly (the last earlier rated attempt's rating after is the
//    fallback). Deviation and volatility are not recorded anywhere, so they
//    come from replaying every account's rated attempts before `since` in time
//    order through ratePuzzleAttempt (players from newPlayerPuzzleRating,
//    puzzles from the seed the attempt route uses, as in
//    puzzle-rating-recompute.ts), each player's rating pinned to its recorded
//    trajectory, so this account meets each puzzle as it stood then rather
//    than as it stands now. An account with no rated attempt before `since`
//    goes back to newPlayerPuzzleRating. attempts, solved and last_rated_at
//    move in step 4.
// 2. Puzzle Storm: the per-day best rows (puzzle_storm_bests, what the Storm
//    page and the profile read) of each day with a run on or after `since` are
//    rebuilt from the runs that started before `since`, or removed when none
//    did. The runs stay; each one that could post a best gets pacedScore 0,
//    finished true, and a bestVoided note holding the score it had.
// 3. Puzzle Streak: there is no best table; bests are MAX over the runs
//    (STREAK_BEST_SCORE_SQL). Each run on or after `since` that could post a
//    best gets the same pacedScore 0, finished true and bestVoided note, so the
//    expression reads 0 for it. finished keeps a voided run from being resumed
//    and posting again.
// 4. Attempts: the account's rated puzzle_attempts rows on or after `since`
//    become rated = false, the flag the pace rules already write for an
//    attempt kept on record that does not count. The rows stay (outcome,
//    recorded ratings, repair), so the owner's private history and the solve
//    streak still see them; every rated-only reader drops them: the profile's
//    puzzle rating chart (getUserPuzzleRatingHistory), the profile activity
//    feed, the puzzle rating replays. user_puzzle_ratings attempts and solved
//    go down by what those rows added (recordPuzzleAttempt adds 1 and solved ?
//    1 : 0 for every first attempt), and last_rated_at goes back to the newest
//    rated attempt left (NULL when none is). voidAccountPuzzleAttempts runs
//    this step alone, for an account reset before the step existed.
//
// Take the account's effect off puzzle ratings first
// (scripts/recompute-puzzle-ratings.mjs): its replay reads rated attempts
// only, so after step 4 it no longer sees these. Games and game ratings are
// not touched.
//
// There is no puzzle-rating, Storm or Streak leaderboard: the readers are the
// profile (persistence-profiles.ts, persistence-profile-activity.ts), the
// Storm best (bestPuzzleStorm) and the Streak best (bestPuzzleStreak). The
// report carries what each read before and after so a dry run shows the 1000s
// going.

import type pg from 'pg';
import type { Glicko2 } from './glicko.js';
import { getPool, withTransaction } from './persistence-db.js';
import { newPlayerPuzzleRating, ratePuzzleAttempt, seedPuzzleRating } from './puzzle-rating.js';
import { getPuzzleStore } from './puzzle-store.js';
import { STREAK_BEST_SCORE_SQL } from './puzzle-streak.js';

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

// Storm's runs share the expression: pacedScore, else the score of a run from
// before pacedScore existed (stormBestScore in puzzle-storm.ts).
const BEST_SCORE_SQL = STREAK_BEST_SCORE_SQL;

export type AccountPuzzleResetOptions = {
  /** Account id or `@handle`. */
  user: string;
  /** Runs and rated attempts at or after this instant stop counting. */
  since: Date;
  /** Write in one transaction. Default false: a dry run. */
  apply?: boolean;
  /** Recorded in each voided run's bestVoided note. */
  reason?: string;
};

export type PuzzleRatingReset = {
  variant: string;
  before: Glicko2;
  after: Glicko2;
  /** Where after.rating came from. */
  source: 'attempt-history' | 'new-player';
  ratedBefore: number;
  ratedSince: number;
  /** Highest recorded rating after any attempt at or after `since`. */
  peakSince: number | null;
};

export type VoidedRun = {
  runId: string;
  createdAt: string;
  /** Storm only: the UTC day the run counts on. */
  day?: string;
  /** What the run posted as a best (pacedScore, else score). */
  bestScore: number;
  /** For undo: the state fields this run had before the reset. */
  pacedScoreBefore: number | null;
  finishedBefore: boolean;
};

export type StormDayReset = {
  day: string;
  before: number | null;
  /** null: the row is removed (no run that day started before `since`). */
  after: number | null;
};

export type VoidedAttempt = {
  /** With the account, the row's key: puzzle_attempts (user_id, puzzle_id). */
  puzzleId: string;
  variant: string;
  createdAt: string;
  solved: boolean;
};

export type AttemptCounters = {
  attempts: number;
  solved: number;
  /** Exact to the microsecond, so an undo writes back the same instant. */
  lastRatedAt: string | null;
};

export type AttemptCounterReset = {
  variant: string;
  before: AttemptCounters;
  after: AttemptCounters;
};

export type AttemptVoid = {
  /** Rated attempts on or after `since` that become rated = false. */
  voided: VoidedAttempt[];
  /** The same, counted per UTC day. */
  days: { day: string; solved: number; failed: number }[];
  /** One entry per variant with a voided attempt. */
  counters: AttemptCounterReset[];
};

export type AccountPuzzleResetReport = {
  applied: boolean;
  userId: string;
  handle: string;
  since: string;
  ratings: PuzzleRatingReset[];
  storm: { bestBefore: number; bestAfter: number; days: StormDayReset[]; runs: VoidedRun[] };
  streak: { bestBefore: number; bestAfter: number; runs: VoidedRun[] };
  attempts: AttemptVoid;
};

export type AccountPuzzleAttemptVoidReport = {
  applied: boolean;
  userId: string;
  handle: string;
  since: string;
  attempts: AttemptVoid;
};

async function resolveAccount(db: Queryable, ref: string): Promise<{ id: string; handle: string }> {
  const byHandle = ref.startsWith('@');
  const { rows } = await db.query<{ id: string; handle: string }>(
    byHandle
      ? 'SELECT id, handle FROM users WHERE lower(handle) = lower($1)'
      : 'SELECT id, handle FROM users WHERE id = $1',
    [byHandle ? ref.slice(1) : ref],
  );
  if (!rows[0]) throw new Error(`no account matches ${ref}`);
  return rows[0];
}

export type ResetAttemptRow = {
  puzzle_id: string;
  rated: boolean;
  solved: boolean;
  user_rating_before: number | null;
  user_rating_after: number | null;
  is_since: boolean;
  puzzle_rating: number | null;
  puzzle_rd: number | null;
};

const finiteOrNull = (value: number | null): number | null =>
  value !== null && Number.isFinite(Number(value)) ? Number(value) : null;

// Rebuild one variant's rating at the cut-off from the account's attempt rows
// (ordered by created_at, puzzle_id). `opponentAt` gives each puzzle as the
// account met it before the cut-off; a puzzle missing from it stands in at its
// stored rating.
export function ratingAtCutoff(
  attempts: readonly ResetAttemptRow[],
  opponentAt: ReadonlyMap<string, Glicko2> = new Map(),
): {
  rating: Glicko2;
  source: PuzzleRatingReset['source'];
  ratedBefore: number;
} {
  const pre = attempts.filter((a) => !a.is_since && a.rated);
  if (pre.length === 0) {
    return { rating: newPlayerPuzzleRating(), source: 'new-player', ratedBefore: 0 };
  }
  let player = newPlayerPuzzleRating();
  for (const attempt of pre) {
    const pinnedBefore = finiteOrNull(attempt.user_rating_before);
    if (pinnedBefore !== null) player = { ...player, rating: pinnedBefore };
    const opponent: Glicko2 = opponentAt.get(attempt.puzzle_id) ?? {
      rating: finiteOrNull(attempt.puzzle_rating) ?? player.rating,
      rd: finiteOrNull(attempt.puzzle_rd) ?? 350,
      volatility: 0.06,
    };
    player = ratePuzzleAttempt(player, opponent, attempt.solved).user;
    const pinnedAfter = finiteOrNull(attempt.user_rating_after);
    if (pinnedAfter !== null) player = { ...player, rating: pinnedAfter };
  }
  const firstSince = attempts.find(
    (a) => a.is_since && finiteOrNull(a.user_rating_before) !== null,
  );
  const atCutoff = firstSince ? finiteOrNull(firstSince.user_rating_before) : null;
  return {
    rating: { ...player, rating: atCutoff ?? player.rating },
    source: 'attempt-history',
    ratedBefore: pre.length,
  };
}

// Replay every rated attempt before the cut-off and return each puzzle as the
// account met it (the puzzle's state just before the account's attempt).
async function opponentsBefore(
  db: Queryable,
  userId: string,
  since: Date,
): Promise<Map<string, Glicko2>> {
  const store = await getPuzzleStore();
  const { rows } = await db.query<{
    user_id: string;
    puzzle_id: string;
    variant: string;
    solved: boolean;
    user_rating_before: number | null;
    user_rating_after: number | null;
    stored_rating: number | null;
    stored_rd: number | null;
    stored_volatility: number | null;
  }>(
    `SELECT a.user_id, a.puzzle_id, a.variant, a.solved, a.user_rating_before, a.user_rating_after,
            p.rating AS stored_rating, p.rating_deviation AS stored_rd,
            p.volatility AS stored_volatility
     FROM puzzle_attempts a
     LEFT JOIN puzzle_ratings p ON p.puzzle_id = a.puzzle_id
     WHERE a.rated AND a.created_at < $1
     ORDER BY a.created_at, a.user_id, a.puzzle_id`,
    [since],
  );
  const puzzles = new Map<string, Glicko2>();
  const players = new Map<string, Glicko2>();
  const met = new Map<string, Glicko2>();
  for (const row of rows) {
    let puzzle = puzzles.get(row.puzzle_id);
    if (!puzzle) {
      const stored = store.byId.get(row.puzzle_id);
      puzzle = stored
        ? seedPuzzleRating(stored.solution.length, store.difficultyById.get(row.puzzle_id))
        : finiteOrNull(row.stored_rating) !== null
          ? {
              rating: Number(row.stored_rating),
              rd: Number(row.stored_rd),
              volatility: Number(row.stored_volatility),
            }
          : seedPuzzleRating(0);
    }
    const key = `${row.user_id}\u0000${row.variant}`;
    let player = players.get(key) ?? newPlayerPuzzleRating();
    const pinnedBefore = finiteOrNull(row.user_rating_before);
    if (pinnedBefore !== null) player = { ...player, rating: pinnedBefore };
    if (row.user_id === userId) met.set(row.puzzle_id, puzzle);
    const change = ratePuzzleAttempt(player, puzzle, row.solved);
    const pinnedAfter = finiteOrNull(row.user_rating_after);
    players.set(key, pinnedAfter !== null ? { ...change.user, rating: pinnedAfter } : change.user);
    puzzles.set(row.puzzle_id, change.puzzle);
  }
  return met;
}

const UTC_MICROS = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

// Step 4, read side: the rated attempts on or after the cut-off and the
// counters they added to (recordPuzzleAttempt: attempts + 1, solved + 1 when
// solved, last_rated_at = now() when rated).
async function computeAttemptVoid(
  db: Queryable,
  userId: string,
  since: Date,
  lock: boolean,
): Promise<AttemptVoid> {
  const forUpdate = lock ? ' FOR UPDATE' : '';
  const { rows } = await db.query<{
    puzzle_id: string;
    variant: string;
    solved: boolean;
    created_at: string;
    day: string;
  }>(
    `SELECT puzzle_id, variant, solved,
            to_char(created_at AT TIME ZONE 'UTC', ${UTC_MICROS}) AS created_at,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
     FROM puzzle_attempts
     WHERE user_id = $1 AND created_at >= $2 AND rated
     ORDER BY puzzle_attempts.created_at, puzzle_id${forUpdate}`,
    [userId, since],
  );
  const voided: VoidedAttempt[] = rows.map((row) => ({
    puzzleId: row.puzzle_id,
    variant: row.variant,
    createdAt: row.created_at,
    solved: row.solved,
  }));
  const days = new Map<string, { day: string; solved: number; failed: number }>();
  for (const row of rows) {
    const day = days.get(row.day) ?? { day: row.day, solved: 0, failed: 0 };
    if (row.solved) day.solved++;
    else day.failed++;
    days.set(row.day, day);
  }

  const variants = [...new Set(voided.map((a) => a.variant))];
  const counters: AttemptCounterReset[] = [];
  if (variants.length) {
    const { rows: counterRows } = await db.query<{
      variant: string;
      attempts: number;
      solved: number;
      last_rated_at: string | null;
    }>(
      `SELECT variant, attempts, solved,
              to_char(last_rated_at AT TIME ZONE 'UTC', ${UTC_MICROS}) AS last_rated_at
       FROM user_puzzle_ratings
       WHERE user_id = $1 AND variant = ANY($2::text[])
       ORDER BY variant${forUpdate}`,
      [userId, variants],
    );
    // Every rated attempt from the cut-off on is voided, so what is left is
    // the rated attempts before it.
    const { rows: keptRows } = await db.query<{ variant: string; newest: string }>(
      `SELECT variant, to_char(MAX(created_at) AT TIME ZONE 'UTC', ${UTC_MICROS}) AS newest
       FROM puzzle_attempts
       WHERE user_id = $1 AND variant = ANY($2::text[]) AND rated AND created_at < $3
       GROUP BY variant`,
      [userId, variants, since],
    );
    const newestKept = new Map(keptRows.map((row) => [row.variant, row.newest]));
    for (const row of counterRows) {
      const mine = voided.filter((a) => a.variant === row.variant);
      const before: AttemptCounters = {
        attempts: Number(row.attempts),
        solved: Number(row.solved),
        lastRatedAt: row.last_rated_at,
      };
      counters.push({
        variant: row.variant,
        before,
        after: {
          attempts: Math.max(0, before.attempts - mine.length),
          solved: Math.max(0, before.solved - mine.filter((a) => a.solved).length),
          lastRatedAt: newestKept.get(row.variant) ?? null,
        },
      });
    }
  }
  return { voided, days: [...days.values()], counters };
}

// Step 4, write side, inside the caller's transaction.
async function applyAttemptVoid(
  client: pg.PoolClient,
  userId: string,
  plan: AttemptVoid,
): Promise<void> {
  if (plan.voided.length === 0) return;
  const flipped = await client.query(
    `UPDATE puzzle_attempts SET rated = false
     WHERE user_id = $1 AND puzzle_id = ANY($2::text[]) AND rated`,
    [userId, plan.voided.map((a) => a.puzzleId)],
  );
  if (flipped.rowCount !== plan.voided.length) {
    throw new Error(`expected to void ${plan.voided.length} attempts, matched ${flipped.rowCount}`);
  }
  for (const c of plan.counters) {
    await client.query(
      `UPDATE user_puzzle_ratings
       SET attempts = $3, solved = $4, last_rated_at = $5::timestamptz
       WHERE user_id = $1 AND variant = $2`,
      [userId, c.variant, c.after.attempts, c.after.solved, c.after.lastRatedAt],
    );
  }
}

// The attempt route takes this lock before booking a paced rated attempt, and
// every attempt locks the rating row; both hold the account still.
async function lockAccount(client: pg.PoolClient, ref: string): Promise<void> {
  const account = await resolveAccount(client, ref);
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `puzzle-rated-attempts:${account.id}`,
  ]);
}

/**
 * Step 4 alone: for an account whose reset ran before the step existed. Dry
 * run unless `apply`.
 */
export async function voidAccountPuzzleAttempts(
  options: Pick<AccountPuzzleResetOptions, 'user' | 'since' | 'apply'>,
): Promise<AccountPuzzleAttemptVoidReport> {
  if (Number.isNaN(options.since.getTime())) throw new Error('since is not a date');
  const run = async (db: Queryable, lock: boolean) => {
    const account = await resolveAccount(db, options.user);
    return {
      userId: account.id,
      handle: account.handle,
      since: options.since.toISOString(),
      attempts: await computeAttemptVoid(db, account.id, options.since, lock),
    };
  };
  if (!options.apply) return { ...(await run(getPool(), false)), applied: false };
  return withTransaction(async (client) => {
    await lockAccount(client, options.user);
    const report = await run(client, true);
    await applyAttemptVoid(client, report.userId, report.attempts);
    return { ...report, applied: true };
  });
}

async function computeReset(
  db: Queryable,
  options: AccountPuzzleResetOptions,
  lock: boolean,
): Promise<Omit<AccountPuzzleResetReport, 'applied'>> {
  if (Number.isNaN(options.since.getTime())) throw new Error('since is not a date');
  const account = await resolveAccount(db, options.user);
  const since = options.since;
  const forUpdate = lock ? ' FOR UPDATE' : '';

  // 1. Ratings.
  const { rows: ratingRows } = await db.query<{
    variant: string;
    rating: number;
    rating_deviation: number;
    volatility: number;
  }>(
    `SELECT variant, rating, rating_deviation, volatility FROM user_puzzle_ratings
     WHERE user_id = $1 ORDER BY variant${forUpdate}`,
    [account.id],
  );
  const { rows: attemptRows } = await db.query<ResetAttemptRow & { variant: string }>(
    `SELECT a.variant, a.puzzle_id, a.rated, a.solved, a.user_rating_before, a.user_rating_after,
            a.created_at >= $2 AS is_since,
            p.rating AS puzzle_rating, p.rating_deviation AS puzzle_rd
     FROM puzzle_attempts a
     LEFT JOIN puzzle_ratings p ON p.puzzle_id = a.puzzle_id
     WHERE a.user_id = $1
     ORDER BY a.created_at, a.puzzle_id`,
    [account.id, since],
  );
  const needsHistory = attemptRows.some((a) => !a.is_since && a.rated);
  const opponentAt = needsHistory ? await opponentsBefore(db, account.id, since) : new Map();
  const ratings: PuzzleRatingReset[] = [];
  for (const row of ratingRows) {
    const attempts = attemptRows.filter((a) => a.variant === row.variant);
    const ratedSince = attempts.filter((a) => a.is_since && a.rated).length;
    if (ratedSince === 0) continue;
    const before: Glicko2 = {
      rating: Number(row.rating),
      rd: Number(row.rating_deviation),
      volatility: Number(row.volatility),
    };
    const { rating: after, source, ratedBefore } = ratingAtCutoff(attempts, opponentAt);
    const peaks = attempts
      .filter((a) => a.is_since)
      .map((a) => finiteOrNull(a.user_rating_after))
      .filter((v): v is number => v !== null);
    ratings.push({
      variant: row.variant,
      before,
      after,
      source,
      ratedBefore,
      ratedSince,
      peakSince: peaks.length ? Math.max(...peaks) : null,
    });
  }

  // 2 and 3. Runs that could post a best on or after the cut-off.
  const voidable = async (table: 'puzzle_storm_runs' | 'puzzle_streak_runs') => {
    const day = table === 'puzzle_storm_runs' ? `, to_char(day, 'YYYY-MM-DD') AS day` : '';
    const { rows } = await db.query<{
      id: string;
      created_at: Date;
      day?: string;
      best: number;
      paced: number | null;
      finished: boolean | null;
    }>(
      `SELECT id, created_at${day}, ${BEST_SCORE_SQL} AS best,
              (state->>'pacedScore')::integer AS paced,
              (state->>'finished')::boolean AS finished
       FROM ${table}
       WHERE user_id = $1 AND created_at >= $2 AND COALESCE(${BEST_SCORE_SQL}, 0) > 0
       ORDER BY created_at, id${forUpdate}`,
      [account.id, since],
    );
    return rows.map(
      (row): VoidedRun => ({
        runId: row.id,
        createdAt: row.created_at.toISOString(),
        ...(row.day ? { day: row.day } : {}),
        bestScore: Number(row.best),
        pacedScoreBefore: row.paced === null ? null : Number(row.paced),
        finishedBefore: row.finished === true,
      }),
    );
  };
  const stormRuns = await voidable('puzzle_storm_runs');
  const streakRuns = await voidable('puzzle_streak_runs');

  const { rows: stormBestRows } = await db.query<{ day: string; score: number }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, score FROM puzzle_storm_bests
     WHERE user_id = $1 ORDER BY day${forUpdate}`,
    [account.id],
  );
  // Days a run on or after the cut-off may have posted to, rebuilt from the
  // runs that day that started before it.
  const { rows: stormDayRows } = await db.query<{ day: string; kept: number | null }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day,
            MAX(${BEST_SCORE_SQL}) FILTER (WHERE created_at < $2) AS kept
     FROM puzzle_storm_runs
     WHERE user_id = $1
       AND day IN (SELECT day FROM puzzle_storm_runs WHERE user_id = $1 AND created_at >= $2)
     GROUP BY day ORDER BY day`,
    [account.id, since],
  );
  const stormBestByDay = new Map(stormBestRows.map((row) => [row.day, Number(row.score)]));
  const days: StormDayReset[] = [];
  for (const row of stormDayRows) {
    const before = stormBestByDay.get(row.day) ?? null;
    const after = row.kept === null ? null : Number(row.kept);
    // No stored row: nothing posted, nothing to take off.
    if (before === null || before === after) continue;
    // A kept run never raises the stored best; it only falls back to it.
    days.push({ day: row.day, before, after: after === null ? null : Math.min(after, before) });
  }
  const afterByDay = new Map(stormBestByDay);
  for (const d of days) {
    if (d.after === null) afterByDay.delete(d.day);
    else afterByDay.set(d.day, d.after);
  }

  const { rows: streakBest } = await db.query<{ before: number; after: number }>(
    `SELECT COALESCE(MAX(${BEST_SCORE_SQL}), 0) AS before,
            COALESCE(MAX(${BEST_SCORE_SQL}) FILTER (WHERE created_at < $2), 0) AS after
     FROM puzzle_streak_runs WHERE user_id = $1`,
    [account.id, since],
  );
  const maxOf = (values: Iterable<number>) => Math.max(0, ...values);

  return {
    userId: account.id,
    handle: account.handle,
    since: since.toISOString(),
    ratings,
    storm: {
      bestBefore: maxOf(stormBestByDay.values()),
      bestAfter: maxOf(afterByDay.values()),
      days,
      runs: stormRuns,
    },
    streak: {
      bestBefore: Number(streakBest[0]?.before ?? 0),
      bestAfter: Number(streakBest[0]?.after ?? 0),
      runs: streakRuns,
    },
    attempts: await computeAttemptVoid(db, account.id, since, lock),
  };
}

export async function resetAccountPuzzleRuns(
  options: AccountPuzzleResetOptions,
): Promise<AccountPuzzleResetReport> {
  if (!options.apply) {
    return { ...(await computeReset(getPool(), options, false)), applied: false };
  }
  return withTransaction(async (client) => {
    await lockAccount(client, options.user);
    // Everything is read before anything is written: step 1 reads the rated
    // attempts that step 4 then voids.
    const report = await computeReset(client, options, true);
    for (const r of report.ratings) {
      await client.query(
        `UPDATE user_puzzle_ratings
         SET rating = $3, rating_deviation = $4, volatility = $5
         WHERE user_id = $1 AND variant = $2`,
        [report.userId, r.variant, r.after.rating, r.after.rd, r.after.volatility],
      );
    }
    const note = {
      at: new Date().toISOString(),
      reason: options.reason ?? 'account puzzle reset (#1457)',
    };
    for (const [table, runs] of [
      ['puzzle_storm_runs', report.storm.runs],
      ['puzzle_streak_runs', report.streak.runs],
    ] as const) {
      for (const run of runs) {
        await client.query(
          `UPDATE ${table}
           SET state = state || jsonb_build_object(
                 'pacedScore', 0,
                 'finished', true,
                 'bestVoided', $2::jsonb || jsonb_build_object('bestScore', $3::integer)),
               version = version + 1
           WHERE id = $1`,
          [run.runId, JSON.stringify(note), run.bestScore],
        );
      }
    }
    for (const d of report.storm.days) {
      if (d.after === null) {
        await client.query('DELETE FROM puzzle_storm_bests WHERE user_id = $1 AND day = $2::date', [
          report.userId,
          d.day,
        ]);
      } else {
        await client.query(
          'UPDATE puzzle_storm_bests SET score = $3 WHERE user_id = $1 AND day = $2::date',
          [report.userId, d.day, d.after],
        );
      }
    }
    await applyAttemptVoid(client, report.userId, report.attempts);
    return { ...report, applied: true };
  });
}
