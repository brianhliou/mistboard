// Persistence for the Glicko-2 puzzle rating pool (schema in migration 073).
//
// The rating math lives in puzzle-rating.ts (which wraps glicko.ts); this module
// owns the reads/writes and the transactional idempotency. A rated attempt is
// applied to BOTH the user and the puzzle inside one transaction, guarded by the
// puzzle_attempts primary key so only a user's FIRST attempt at a puzzle moves
// ratings. A clean solve on a later visit records a separate repair timestamp.

import type pg from 'pg';
import { emitAchievementTrigger } from './achievement-triggers.js';
import { type Glicko2, isProvisional } from './glicko.js';
import { getPool, isInitialized, withTransaction } from './persistence-db.js';
import { MIN_HUMAN_SESSION_SECONDS } from './persistence-puzzle-quality.js';
import {
  newPlayerPuzzleRating,
  type PuzzleDashboardResults,
  ratePuzzleAttempt,
} from './puzzle-rating.js';

export type UserPuzzleRating = {
  glicko: Glicko2;
  rating: number;
  provisional: boolean;
  solved: number;
  attempts: number;
};

export type PuzzleRating = {
  glicko: Glicko2;
  rating: number;
  provisional: boolean;
  plays: number;
  solves: number;
};

export type PuzzleRatingSummary = {
  rating: number;
  provisional: boolean;
};

export type PuzzleAttemptHistoryEntry = {
  puzzleId: string;
  variant: string;
  solved: boolean;
  rated: boolean;
  ratingBefore: number | null;
  ratingAfter: number | null;
  ratingDelta: number | null;
  createdAt: string;
};

export type PuzzleHistoryCursor = { createdAt: string; puzzleId: string };

// null starts a new page; undefined is malformed and must be rejected by the route.
export function parsePuzzleHistoryCursor(
  raw: string | null,
): PuzzleHistoryCursor | null | undefined {
  if (raw === null) return null;
  if (raw.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(raw)) return undefined;
  try {
    const bytes = Buffer.from(raw, 'base64url');
    if (bytes.toString('base64url') !== raw) return undefined;
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(value) || value.length !== 2) return undefined;
    const [createdAt, puzzleId] = value;
    if (
      typeof createdAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(createdAt) ||
      typeof puzzleId !== 'string' ||
      !puzzleId ||
      puzzleId.length > 256 ||
      puzzleId.includes('\0')
    )
      return undefined;
    const date = new Date(createdAt);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== `${createdAt.slice(0, 23)}Z`)
      return undefined;
    return { createdAt, puzzleId };
  } catch {
    return undefined;
  }
}

export type RecordPuzzleAttemptInput = {
  userId: string;
  puzzleId: string;
  variant: string;
  solved: boolean;
  rated: boolean;
  // Seed rating applied to the puzzle only if it has no row yet (from the
  // puzzle's difficulty; see seedPuzzleRating). Ignored once the puzzle exists.
  seedRating: Glicko2;
  // The existing per-visit quality session proves a retry was opened after
  // the failure and completed without a wrong move, hint or solution reveal.
  // Without that evidence a repeat solve cannot mark a failure repaired.
  qualitySessionId?: string | null;
  // The attempt route's pace rules (#1457): a rated solve answered under
  // MIN_HUMAN_SESSION_SECONDS after the server saw the puzzle opened, or any
  // rated attempt past RATED_ATTEMPTS_PER_HOUR in the account's last rolling
  // hour, is recorded unrated. Off for direct callers (tests, backfills) that book on purpose.
  enforcePace?: boolean;
};

/** Rated puzzle attempts one account may book in a rolling hour (#1457). */
export const RATED_ATTEMPTS_PER_HOUR = 100;

/** Why a rated attempt was recorded unrated: too fast, or over the hourly cap. */
export type PuzzleRatingWithheld = 'too-fast' | 'hourly-cap';

export type RecordPuzzleAttemptResult = {
  firstAttempt: boolean;
  ratingChanged: boolean;
  // Set when the player asked for a rated attempt and the pace rules recorded
  // it unrated; absent otherwise.
  ratingWithheld?: PuzzleRatingWithheld;
  userRating: number;
  userRatingDelta: number;
  provisional: boolean;
  repairedAt: string | null;
};

export type FailedPuzzleAttempt = {
  puzzleId: string;
  variant: string;
  failedAt: string;
  repairedAt: string | null;
};

type RatingRow = { rating: number; rating_deviation: number; volatility: number };

const toGlicko = (row: RatingRow): Glicko2 => ({
  rating: row.rating,
  rd: row.rating_deviation,
  volatility: row.volatility,
});

export async function getUserPuzzleRating(
  userId: string,
  variant: string,
): Promise<UserPuzzleRating | null> {
  if (!isInitialized()) return null;
  const { rows } = await getPool().query<RatingRow & { solved: number; attempts: number }>(
    `SELECT rating, rating_deviation, volatility, solved, attempts
       FROM user_puzzle_ratings WHERE user_id = $1 AND variant = $2`,
    [userId, variant],
  );
  const row = rows[0];
  if (!row) return null;
  const glicko = toGlicko(row);
  return {
    glicko,
    rating: Math.round(glicko.rating),
    provisional: isProvisional(glicko.rd),
    solved: row.solved,
    attempts: row.attempts,
  };
}

export async function getPuzzleRating(puzzleId: string): Promise<PuzzleRating | null> {
  if (!isInitialized()) return null;
  const { rows } = await getPool().query<RatingRow & { plays: number; solves: number }>(
    `SELECT rating, rating_deviation, volatility, plays, solves
       FROM puzzle_ratings WHERE puzzle_id = $1`,
    [puzzleId],
  );
  const row = rows[0];
  if (!row) return null;
  const glicko = toGlicko(row);
  return {
    glicko,
    rating: Math.round(glicko.rating),
    provisional: isProvisional(glicko.rd),
    plays: row.plays,
    solves: row.solves,
  };
}

export async function listPuzzleRatingSummaries(
  puzzleIds: readonly string[],
): Promise<ReadonlyMap<string, PuzzleRatingSummary>> {
  if (!isInitialized() || puzzleIds.length === 0) return new Map();
  const { rows } = await getPool().query<RatingRow & { puzzle_id: string }>(
    `SELECT puzzle_id, rating, rating_deviation, volatility
     FROM puzzle_ratings WHERE puzzle_id = ANY($1::text[])`,
    [puzzleIds],
  );
  return new Map(
    rows.map((row) => [
      row.puzzle_id,
      { rating: Math.round(row.rating), provisional: isProvisional(row.rating_deviation) },
    ]),
  );
}

// Puzzles this user has already finished. Rotation is otherwise driven by a
// localStorage seen-set, which does not survive a cleared browser, a second
// device, or a reinstall -- and puzzle_attempts has held the answer the whole
// time without anything reading it. Signed-in visitors should not be handed a
// puzzle they have already solved just because they switched machines.
export async function listAttemptedPuzzleIds(
  userId: string,
  variant?: string,
): Promise<readonly string[]> {
  if (!isInitialized()) return [];
  const { rows } = await getPool().query<{ puzzle_id: string }>(
    variant
      ? `SELECT puzzle_id FROM puzzle_attempts WHERE user_id = $1 AND variant = $2`
      : `SELECT puzzle_id FROM puzzle_attempts WHERE user_id = $1`,
    variant ? [userId, variant] : [userId],
  );
  return rows.map((row) => row.puzzle_id);
}

// Read the first-outcome ledger, including unrated attempts and puzzles no
// longer in the serving corpus. Never reconstruct past ratings from today's
// puzzle ratings. The caller supplies the authenticated account, not a handle
// or an account id taken from the request. Equal timestamps have a stable tie
// break, so bounded chronological pages can also feed a progress graph.
// Newest-first pages use a cursor; offsets remain for the profile's oldest-first
// walk. Preserve PostgreSQL microseconds in the cursor: pg's Date loses them.
export async function listPuzzleAttemptHistory(
  userId: string,
  variant: string | null,
  limit: number,
  offset: number,
  order: 'oldest' | 'newest' = 'oldest',
  cursor: PuzzleHistoryCursor | null = null,
): Promise<{
  attempts: PuzzleAttemptHistoryEntry[];
  nextOffset?: number | null;
  nextCursor?: string | null;
}> {
  const newest = order === 'newest';
  if (!isInitialized())
    return { attempts: [], ...(newest ? { nextCursor: null } : { nextOffset: null }) };
  const { rows } = await getPool().query<{
    puzzle_id: string;
    variant: string;
    solved: boolean;
    rated: boolean;
    user_rating_before: number | null;
    user_rating_after: number | null;
    created_at: Date;
    cursor_created_at: string;
  }>(
    `SELECT puzzle_id, variant, solved, rated,
            user_rating_before, user_rating_after, created_at,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
       FROM puzzle_attempts
       WHERE user_id = $1 AND ($2::text IS NULL OR variant = $2)
       ${newest ? `AND ($4::timestamptz IS NULL OR (created_at, puzzle_id) < ($4::timestamptz, $5::text))` : ''}
       ORDER BY created_at ${newest ? 'DESC' : 'ASC'}, puzzle_id ${newest ? 'DESC' : 'ASC'}
       LIMIT $3 ${newest ? '' : 'OFFSET $4'}`,
    newest
      ? [userId, variant, limit + 1, cursor?.createdAt ?? null, cursor?.puzzleId ?? null]
      : [userId, variant, limit + 1, offset],
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    newest && rows.length > limit && last
      ? Buffer.from(JSON.stringify([last.cursor_created_at, last.puzzle_id])).toString('base64url')
      : null;
  return {
    attempts: page.map((row) => ({
      puzzleId: row.puzzle_id,
      variant: row.variant,
      solved: row.solved,
      rated: row.rated,
      ratingBefore: row.user_rating_before,
      ratingAfter: row.user_rating_after,
      ratingDelta:
        row.user_rating_before === null || row.user_rating_after === null
          ? null
          : row.user_rating_after - row.user_rating_before,
      createdAt: row.created_at.toISOString(),
    })),
    ...(newest ? { nextCursor } : { nextOffset: rows.length > limit ? offset + limit : null }),
  };
}

// A repair is the clean later visit already verified by recordPuzzleAttempt.
// Keep the dashboard and retry queue on this same persisted definition.
const REPAIRED_PUZZLE_ATTEMPT = 'solved = FALSE AND repaired_at IS NOT NULL';

// One row per (user, puzzle) is enforced by the first-outcome ledger's primary
// key. A repair makes that puzzle a win without adding another attempt. The
// window follows created_at, so repairing an older failure cannot move it into
// a newer window. Only ids still available in the caller's puzzle store count.
export async function getPuzzleDashboard(
  userId: string,
  days: number,
  puzzleIds: readonly string[],
  variant?: string,
): Promise<PuzzleDashboardResults & { days: number }> {
  const empty = { days, nb: 0, wins: 0, fixed: 0, puzzleRatingAvg: null };
  if (!isInitialized() || puzzleIds.length === 0) return empty;
  const { rows } = await getPool().query<{
    nb: number;
    wins: number;
    fixed: number;
    puzzle_rating_avg: number | null;
  }>(
    `SELECT count(*)::integer AS nb,
            (count(*) FILTER (WHERE solved OR (${REPAIRED_PUZZLE_ATTEMPT})))::integer AS wins,
            (count(*) FILTER (WHERE ${REPAIRED_PUZZLE_ATTEMPT}))::integer AS fixed,
            avg(rating.rating) AS puzzle_rating_avg
       FROM puzzle_attempts AS attempt
       JOIN puzzle_ratings AS rating ON rating.puzzle_id = attempt.puzzle_id
       WHERE attempt.user_id = $1
         AND attempt.created_at >= now() - ($2::integer * INTERVAL '1 day')
         AND attempt.created_at <= now()
         AND attempt.puzzle_id = ANY($3::text[])
         AND ($4::text IS NULL OR attempt.variant = $4)`,
    [userId, days, puzzleIds, variant ?? null],
  );
  const row = rows[0]!;
  return {
    days,
    nb: row.nb,
    wins: row.wins,
    fixed: row.fixed,
    puzzleRatingAvg: row.puzzle_rating_avg === null ? null : Math.round(row.puzzle_rating_avg),
  };
}

// Private retry queue, newest failures first. Repaired failures can be read
// separately; neither list treats a repair as a new first outcome.
export async function listFailedPuzzleAttempts(
  userId: string,
  options: { variant?: string; repaired?: boolean; days?: number } = {},
): Promise<readonly FailedPuzzleAttempt[]> {
  if (!isInitialized()) return [];
  const values: unknown[] = [userId];
  const variantFilter = options.variant ? `AND variant = $${values.push(options.variant)}` : '';
  const windowFilter =
    options.days === undefined
      ? ''
      : `AND created_at >= now() - ($${values.push(options.days)}::integer * INTERVAL '1 day')
     AND created_at <= now()`;
  const { rows } = await getPool().query<{
    puzzle_id: string;
    variant: string;
    created_at: Date;
    repaired_at: Date | null;
  }>(
    `SELECT puzzle_id, variant, created_at, repaired_at FROM puzzle_attempts
     WHERE user_id = $1
       AND ${options.repaired ? REPAIRED_PUZZLE_ATTEMPT : 'solved = FALSE AND repaired_at IS NULL'}
       ${variantFilter}
       ${windowFilter}
     ORDER BY created_at DESC, puzzle_id`,
    values,
  );
  return rows.map((row) => ({
    puzzleId: row.puzzle_id,
    variant: row.variant,
    failedAt: row.created_at.toISOString(),
    repairedAt: row.repaired_at?.toISOString() ?? null,
  }));
}

// Record a user's first outcome and, if rated, apply the Glicko-2 update to
// both sides. A clean later visit repairs a failure once, preserving its outcome,
// rating delta and counters. Returns null if persistence is disabled.
export async function recordPuzzleAttempt(
  input: RecordPuzzleAttemptInput,
): Promise<RecordPuzzleAttemptResult | null> {
  if (!isInitialized()) return null;
  const { userId, puzzleId, variant, solved, seedRating, qualitySessionId } = input;

  const result = await withTransaction(async (client) => {
    const withheld =
      input.rated && input.enforcePace
        ? await paceWithholdsRating(client, userId, puzzleId, solved, qualitySessionId ?? null)
        : null;
    const rated = input.rated && withheld === null;
    const user = await lockUserRating(client, userId, variant);
    const puzzle = await lockPuzzleRating(client, puzzleId, variant, seedRating);

    const change = rated ? ratePuzzleAttempt(user, puzzle, solved) : { user, puzzle };
    const before = Math.round(user.rating);
    const after = Math.round(change.user.rating);

    const inserted = await client.query(
      `INSERT INTO puzzle_attempts
         (user_id, puzzle_id, variant, solved, rated, user_rating_before, user_rating_after)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, puzzle_id) DO NOTHING`,
      [userId, puzzleId, variant, solved, rated, before, after],
    );

    if (inserted.rowCount === 0) {
      // The rating locks serialize concurrent retries as well as first attempts.
      // Completing after a mistake or hint in this visit is still a failure.
      // Require a clean, account-bound visit opened after the original failure;
      // repeated solves preserve the first repair time and never re-rate it.
      if (solved && qualitySessionId) {
        await client.query(
          `UPDATE puzzle_attempts SET repaired_at = now()
           WHERE user_id = $1 AND puzzle_id = $2
             AND solved = FALSE AND repaired_at IS NULL
             AND EXISTS (
               SELECT 1 FROM puzzle_quality_sessions AS visit
               WHERE visit.puzzle_id = puzzle_attempts.puzzle_id
                 AND visit.session_id = $3::uuid AND visit.user_id = $1
                 AND visit.viewed_at > puzzle_attempts.created_at
                 AND visit.outcome = 'solved'
                 AND visit.wrong_attempts = 0 AND visit.hint_count = 0
             )`,
          [userId, puzzleId, qualitySessionId],
        );
      }
      const { rows } = await client.query<{ repaired_at: Date | null }>(
        `SELECT repaired_at FROM puzzle_attempts WHERE user_id = $1 AND puzzle_id = $2`,
        [userId, puzzleId],
      );
      return {
        firstAttempt: false,
        ratingChanged: false,
        userRating: before,
        userRatingDelta: 0,
        provisional: isProvisional(user.rd),
        repairedAt: rows[0]?.repaired_at?.toISOString() ?? null,
      };
    }

    await updateUserRating(client, userId, variant, change.user, solved, rated);
    await updatePuzzleRating(client, puzzleId, change.puzzle, solved, rated);

    return {
      firstAttempt: true,
      ratingChanged: rated,
      ...(withheld ? { ratingWithheld: withheld } : {}),
      userRating: after,
      userRatingDelta: rated ? after - before : 0,
      provisional: isProvisional(change.user.rd),
      repairedAt: null,
    };
  });
  // A first solve is the only attempt that can earn (after commit, off path).
  if (result.firstAttempt && solved) {
    emitAchievementTrigger({ trigger: 'puzzle_attempt', userIds: [userId] });
  }
  return result;
}

/** How far back a new account reaches for the puzzles it solved signed out. */
export const GUEST_IMPORT_WINDOW_HOURS = 24;

// More than anyone solves in a day; bounds the transaction for a scripted browser.
const GUEST_IMPORT_MAX_PUZZLES = 500;

export type GuestPuzzleImportResult = { solved: number; missed: number };

/**
 * Book the puzzles one browser finished signed out in the last day to an
 * account that has no puzzle rating yet, as if it had been signed in.
 *
 * Reads only sessions the server graded itself on /attempt or /reveal
 * (attempt_rated, migration 244). Each puzzle's first graded session on this
 * browser decides it, over all the rows and not just the claimable ones, so a
 * replay after a miss, or after signing in, is not a fresh first try. A wrong
 * move, a hint or a reveal is a miss, as recordOutcomeRating books it; a puzzle
 * left with none of those was never answered and is not booked. The pace rules
 * run on the recorded times, and an attempt keeps its own time as created_at,
 * so streaks and history show the day it happened.
 *
 * Eligibility is per variant: an account with any rated attempt imports
 * nothing there. The rating-delta test keeps an account whose attempts an
 * operator voided (account-puzzle-reset) from starting over with guest play.
 *
 * The caller keeps play-locked and stats-excluded accounts out.
 */
export async function importGuestPuzzleAttempts(input: {
  userId: string;
  deviceId: string;
  // The seed for a puzzle with no rating row yet; null for a puzzle that is no
  // longer served, which is skipped.
  seedRatingFor: (puzzleId: string) => Glicko2 | null;
}): Promise<GuestPuzzleImportResult> {
  const none = { solved: 0, missed: 0 };
  if (!isInitialized()) return none;
  const { userId, deviceId } = input;

  const result = await withTransaction(async (client) => {
    // Two accounts on one browser take turns, then the account's own attempts
    // wait (the lock paceWithholdsRating takes), so what is read below cannot
    // change before it is booked.
    for (const key of [`puzzle-guest-import:${deviceId}`, `puzzle-rated-attempts:${userId}`]) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [key]);
    }
    const { rows } = await client.query<{
      puzzle_id: string;
      session_id: string;
      variant: string;
      solved: boolean;
      attempt_rated: boolean;
      seconds: number;
      finished_at: Date;
    }>(
      `WITH graded AS (
         SELECT DISTINCT ON (puzzle_id) *
         FROM (
           SELECT puzzle_id, session_id, variant, user_id, claimed_at, viewed_at, attempt_rated,
                  (outcome = 'solved' AND wrong_attempts = 0 AND hint_count = 0) IS TRUE AS solved,
                  COALESCE(completed_at, updated_at) AS finished_at
           FROM puzzle_quality_sessions
           WHERE device_id = $1 AND attempt_rated IS NOT NULL
         ) AS session
         ORDER BY puzzle_id, finished_at, session_id
       )
       SELECT puzzle_id, session_id, variant, solved, attempt_rated, finished_at,
              EXTRACT(epoch FROM (finished_at - viewed_at))::float8 AS seconds
       FROM graded
       WHERE user_id IS NULL AND claimed_at IS NULL
         AND viewed_at > now() - ($3::int * interval '1 hour')
         AND NOT EXISTS (
           SELECT 1 FROM puzzle_attempts AS own
           WHERE own.user_id = $2 AND own.puzzle_id = graded.puzzle_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM puzzle_attempts AS own
           WHERE own.user_id = $2 AND own.variant = graded.variant
             AND (own.rated OR own.user_rating_before <> own.user_rating_after)
         )
       ORDER BY finished_at, puzzle_id
       LIMIT $4`,
      [deviceId, userId, GUEST_IMPORT_WINDOW_HOURS, GUEST_IMPORT_MAX_PUZZLES],
    );
    const attempts = rows.flatMap((row) => {
      const seed = input.seedRatingFor(row.puzzle_id);
      return seed ? [{ ...row, seed }] : [];
    });
    if (attempts.length === 0) return none;

    const users = new Map<string, Glicko2>();
    for (const variant of [...new Set(attempts.map((attempt) => attempt.variant))].sort()) {
      users.set(variant, await lockUserRating(client, userId, variant));
    }
    // Every puzzle row up front, in one order: two browsers importing the same
    // puzzles in a different order would otherwise deadlock.
    const puzzles = new Map<string, Glicko2>();
    for (const { puzzle_id, variant, seed } of [...attempts].sort((a, b) =>
      a.puzzle_id < b.puzzle_id ? -1 : 1,
    )) {
      puzzles.set(puzzle_id, await lockPuzzleRating(client, puzzle_id, variant, seed));
    }
    // The hourly cap counts the account's attempts in every variant.
    const ratedTimes = (
      await client.query<{ created_at: Date }>(
        `SELECT created_at FROM puzzle_attempts WHERE user_id = $1 AND rated
           AND created_at > now() - (($2::int + 1) * interval '1 hour')`,
        [userId, GUEST_IMPORT_WINDOW_HOURS],
      )
    ).rows.map((row) => row.created_at.getTime());

    const counts = { ...none };
    for (const attempt of attempts) {
      const { puzzle_id: puzzleId, variant, solved } = attempt;
      const at = attempt.finished_at.getTime();
      const inLastHour = ratedTimes.filter((time) => time > at - 3_600_000 && time <= at).length;
      const rated =
        attempt.attempt_rated &&
        !(solved && attempt.seconds < MIN_HUMAN_SESSION_SECONDS) &&
        inLastHour < RATED_ATTEMPTS_PER_HOUR;
      const user = users.get(variant)!;
      const puzzle = puzzles.get(puzzleId)!;
      const change = rated ? ratePuzzleAttempt(user, puzzle, solved) : { user, puzzle };
      await client.query(
        `INSERT INTO puzzle_attempts
           (user_id, puzzle_id, variant, solved, rated, user_rating_before, user_rating_after,
            created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          userId,
          puzzleId,
          variant,
          solved,
          rated,
          Math.round(user.rating),
          Math.round(change.user.rating),
          attempt.finished_at,
        ],
      );
      await updateUserRating(client, userId, variant, change.user, solved, rated);
      await updatePuzzleRating(client, puzzleId, change.puzzle, solved, rated);
      await client.query(
        `UPDATE puzzle_quality_sessions SET claimed_at = now()
         WHERE puzzle_id = $1 AND session_id = $2::uuid`,
        [puzzleId, attempt.session_id],
      );
      users.set(variant, change.user);
      if (rated) ratedTimes.push(at);
      counts[solved ? 'solved' : 'missed'] += 1;
    }
    return counts;
  });
  if (result.solved > 0) emitAchievementTrigger({ trigger: 'puzzle_attempt', userIds: [userId] });
  return result;
}

// The pace rules (#1457), read inside the attempt's transaction. The floor
// withholds only a solve: a fast miss or reveal still books its loss, so
// answering wrong at once cannot become a free skip past a hard puzzle. A per-account
// advisory lock serializes one account's attempts across variants (the rating
// row locks are per variant), so parallel requests cannot all read 99 and
// book the hundredth together. Both rules read server-side facts only: the
// time the server recorded the puzzle's quality session opening (the page's
// `view` event, or the first move when no view was sent), and the account's
// own rated rows in puzzle_attempts, which survive restarts and are shared by
// every instance. An attempt with no session the server saw open has no start
// time, so it counts as too fast. The floor reuses the quality report's
// MIN_HUMAN_SESSION_SECONDS so the two agree on what a human session is.
async function paceWithholdsRating(
  client: pg.PoolClient,
  userId: string,
  puzzleId: string,
  solved: boolean,
  qualitySessionId: string | null,
): Promise<PuzzleRatingWithheld | null> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `puzzle-rated-attempts:${userId}`,
  ]);
  const opened =
    solved && qualitySessionId
      ? await client.query<{ seconds: number }>(
          `SELECT EXTRACT(epoch FROM (now() - viewed_at))::float8 AS seconds
         FROM puzzle_quality_sessions
         WHERE puzzle_id = $1 AND session_id = $2::uuid
           AND (user_id IS NULL OR user_id = $3)`,
          [puzzleId, qualitySessionId, userId],
        )
      : null;
  const seconds = opened?.rows[0]?.seconds;
  if (solved && (seconds === undefined || seconds < MIN_HUMAN_SESSION_SECONDS)) return 'too-fast';
  const { rows } = await client.query<{ rated: number }>(
    `SELECT count(*)::int AS rated FROM puzzle_attempts
     WHERE user_id = $1 AND rated AND created_at > now() - interval '1 hour'`,
    [userId],
  );
  return (rows[0]?.rated ?? 0) >= RATED_ATTEMPTS_PER_HOUR ? 'hourly-cap' : null;
}

// Seed the row if absent (so FOR UPDATE has something to lock and concurrent
// attempts serialize), then return the locked current rating.
async function lockUserRating(
  client: pg.PoolClient,
  userId: string,
  variant: string,
): Promise<Glicko2> {
  // A first row starts at the new-player rating (#712), not the column
  // default of 1500, so the queue and the first rated attempt agree.
  const start = newPlayerPuzzleRating();
  await client.query(
    `INSERT INTO user_puzzle_ratings (user_id, variant, rating, rating_deviation, volatility)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, variant) DO NOTHING`,
    [userId, variant, start.rating, start.rd, start.volatility],
  );
  const { rows } = await client.query<RatingRow>(
    `SELECT rating, rating_deviation, volatility FROM user_puzzle_ratings
     WHERE user_id = $1 AND variant = $2 FOR UPDATE`,
    [userId, variant],
  );
  return toGlicko(rows[0]!);
}

async function lockPuzzleRating(
  client: pg.PoolClient,
  puzzleId: string,
  variant: string,
  seed: Glicko2,
): Promise<Glicko2> {
  await client.query(
    `INSERT INTO puzzle_ratings (puzzle_id, variant, rating, rating_deviation, volatility)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (puzzle_id) DO NOTHING`,
    [puzzleId, variant, seed.rating, seed.rd, seed.volatility],
  );
  const { rows } = await client.query<RatingRow>(
    `SELECT rating, rating_deviation, volatility FROM puzzle_ratings
     WHERE puzzle_id = $1 FOR UPDATE`,
    [puzzleId],
  );
  return toGlicko(rows[0]!);
}

async function updateUserRating(
  client: pg.PoolClient,
  userId: string,
  variant: string,
  next: Glicko2,
  solved: boolean,
  rated: boolean,
): Promise<void> {
  await client.query(
    `UPDATE user_puzzle_ratings SET
       rating = $3, rating_deviation = $4, volatility = $5,
       attempts = attempts + 1,
       solved = solved + $6,
       last_rated_at = CASE WHEN $7 THEN now() ELSE last_rated_at END
     WHERE user_id = $1 AND variant = $2`,
    [userId, variant, next.rating, next.rd, next.volatility, solved ? 1 : 0, rated],
  );
}

async function updatePuzzleRating(
  client: pg.PoolClient,
  puzzleId: string,
  next: Glicko2,
  solved: boolean,
  rated: boolean,
): Promise<void> {
  await client.query(
    `UPDATE puzzle_ratings SET
       rating = $2, rating_deviation = $3, volatility = $4,
       plays = plays + 1,
       solves = solves + $5,
       updated_at = CASE WHEN $6 THEN now() ELSE updated_at END
     WHERE puzzle_id = $1`,
    [puzzleId, next.rating, next.rd, next.volatility, solved ? 1 : 0, rated],
  );
}
