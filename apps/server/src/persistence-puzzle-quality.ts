import type pg from 'pg';
import { countedPuzzlePlayerRow, puzzlePlayerId } from './persistence-counted-games.js';
import { getPool, isInitialized } from './persistence-db.js';

export type PuzzleQualityEvent =
  | 'view'
  | 'start'
  | 'wrong'
  | 'solve'
  | 'hint'
  | 'reveal'
  | 'abandon';

export type PuzzleQualityVote = 'up' | 'down' | null;

export type PuzzleQualityAggregate = {
  puzzleId: string;
  variant: string;
  sourceKind: string;
  miningCandidateId: string | null;
  miningRunId: string | null;
  sessions: number;
  starts: number;
  solves: number;
  cleanSolves: number;
  reveals: number;
  /** Left after making at least one move. A judgment on the puzzle. */
  abandons: number;
  /** Left without moving. A judgment on the page, so never a terminal outcome. */
  bounces: number;
  inProgress: number;
  wrongAttempts: number;
  hints: number;
  votesUp: number;
  votesDown: number;
  averageCompletionSeconds: number | null;
  signedInAttempts: number;
  signedInSolves: number;
  rating: number | null;
  ratingDeviation: number | null;
  /**
   * The retry evidence the quality flag reads: started sessions with a
   * counted person behind them (countedPuzzlePlayerRow), so the owner's and
   * QA's testing never flags a puzzle. Each session adds at most
   * RETRY_WRONG_CAP_PER_SESSION wrong moves, and the flag waits for
   * countedRetryPlayers distinct people, so one player hammering a puzzle
   * cannot flag it alone.
   */
  countedRetryStarts: number;
  countedRetryWrongAttempts: number;
  countedRetryPlayers: number;
};

/** Wrong moves one session can add to the retry flag's evidence. */
export const RETRY_WRONG_CAP_PER_SESSION = 5;

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isPuzzleQualitySessionId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

// Who opened the puzzle (migration 177): the signed-in account, resolved by
// the route from the session cookie, and the browser's device id (the same
// `mistboard.device` id live rooms carry, same shape check). Both optional;
// a row without either is an open nobody can be counted as. Never returned
// by any read here: aggregates only.
export type PuzzleQualityPlayer = { userId: string | null; deviceId: string | null };

const DEVICE_ID_PATTERN = /^[a-zA-Z0-9:_-]{8,80}$/;

export function parsePuzzleDeviceId(value: unknown): string | null {
  return typeof value === 'string' && DEVICE_ID_PATTERN.test(value) ? value : null;
}

export async function recordPuzzleQualityEvent(input: {
  puzzleId: string;
  sessionId: string;
  variant: string;
  event: PuzzleQualityEvent;
  player?: PuzzleQualityPlayer;
  // The rated choice of the /attempt or /reveal request the server graded
  // (migration 244). Only those two routes pass it: it marks the session as
  // one a guest may later import. Streak, Storm and the client-sent /quality
  // events leave it out.
  attemptRated?: boolean;
}): Promise<void> {
  if (!isInitialized()) return;
  if (!isPuzzleQualitySessionId(input.sessionId)) {
    throw new Error('invalid puzzle quality session id');
  }
  const pool = getPool();
  await ensureSession(pool, input);
  switch (input.event) {
    case 'view':
      return;
    case 'start':
      await pool.query(
        `UPDATE puzzle_quality_sessions
         SET started_at = COALESCE(started_at, now()), updated_at = now()
         WHERE puzzle_id = $1 AND session_id = $2::uuid`,
        [input.puzzleId, input.sessionId],
      );
      return;
    case 'wrong':
      await pool.query(
        `UPDATE puzzle_quality_sessions
         SET started_at = COALESCE(started_at, now()),
             wrong_attempts = wrong_attempts + 1,
             attempt_rated = COALESCE(attempt_rated, $3::boolean), updated_at = now()
         WHERE puzzle_id = $1 AND session_id = $2::uuid AND outcome IS NULL`,
        [input.puzzleId, input.sessionId, input.attemptRated ?? null],
      );
      return;
    case 'solve':
      await pool.query(
        `UPDATE puzzle_quality_sessions
         SET started_at = COALESCE(started_at, now()), outcome = 'solved',
             completed_at = COALESCE(completed_at, now()),
             attempt_rated = COALESCE(attempt_rated, $3::boolean), updated_at = now()
         WHERE puzzle_id = $1 AND session_id = $2::uuid AND outcome IS NULL`,
        [input.puzzleId, input.sessionId, input.attemptRated ?? null],
      );
      return;
    case 'hint':
      await pool.query(
        `UPDATE puzzle_quality_sessions
         SET started_at = COALESCE(started_at, now()), hint_count = hint_count + 1,
             attempt_rated = COALESCE(attempt_rated, $3::boolean), updated_at = now()
         WHERE puzzle_id = $1 AND session_id = $2::uuid AND outcome IS NULL`,
        [input.puzzleId, input.sessionId, input.attemptRated ?? null],
      );
      return;
    case 'reveal':
      await pool.query(
        `UPDATE puzzle_quality_sessions
         SET started_at = COALESCE(started_at, now()), outcome = 'revealed',
             completed_at = COALESCE(completed_at, now()),
             attempt_rated = COALESCE(attempt_rated, $3::boolean), updated_at = now()
         WHERE puzzle_id = $1 AND session_id = $2::uuid AND outcome IS NULL`,
        [input.puzzleId, input.sessionId, input.attemptRated ?? null],
      );
      return;
    case 'abandon':
      await pool.query(
        `UPDATE puzzle_quality_sessions
         SET outcome = 'abandoned', completed_at = COALESCE(completed_at, now()),
             updated_at = now()
         WHERE puzzle_id = $1 AND session_id = $2::uuid AND outcome IS NULL`,
        [input.puzzleId, input.sessionId],
      );
      return;
  }
}

export async function recordPuzzleQualityVote(input: {
  puzzleId: string;
  sessionId: string;
  variant: string;
  vote: PuzzleQualityVote;
  player?: PuzzleQualityPlayer;
}): Promise<void> {
  if (!isInitialized()) return;
  if (!isPuzzleQualitySessionId(input.sessionId)) {
    throw new Error('invalid puzzle quality session id');
  }
  const pool = getPool();
  await ensureSession(pool, input);
  await pool.query(
    `UPDATE puzzle_quality_sessions
     SET vote = $3, updated_at = now()
     WHERE puzzle_id = $1 AND session_id = $2::uuid`,
    [input.puzzleId, input.sessionId, input.vote === 'up' ? 1 : input.vote === 'down' ? -1 : null],
  );
}

// The first event creates the row. A later one that knows the player fills
// an identity column still empty (the view and the first move race from the
// client, and only the view carries the device id) and never overwrites one
// already set.
async function ensureSession(
  db: Queryable,
  input: { puzzleId: string; sessionId: string; variant: string; player?: PuzzleQualityPlayer },
): Promise<void> {
  await db.query(
    `INSERT INTO puzzle_quality_sessions AS s (puzzle_id, session_id, variant, user_id, device_id)
     VALUES ($1, $2::uuid, $3, $4, $5)
     ON CONFLICT (puzzle_id, session_id) DO UPDATE
       SET user_id = COALESCE(s.user_id, EXCLUDED.user_id),
           device_id = COALESCE(s.device_id, EXCLUDED.device_id)
       WHERE (s.user_id IS NULL AND EXCLUDED.user_id IS NOT NULL)
          OR (s.device_id IS NULL AND EXCLUDED.device_id IS NOT NULL)`,
    [
      input.puzzleId,
      input.sessionId,
      input.variant,
      input.player?.userId ?? null,
      input.player?.deviceId ?? null,
    ],
  );
}

/**
 * A terminal session shorter than this was not a person reading a position:
 * it is an API loop or a browser smoke. Ten such reveals, all from one
 * embed-testing session on 2026-09-08, flagged that day's daily as high-reveal
 * and pinned the readout at ACTION with no way for humans to outvote them.
 * Sessions under the floor never reach any rate the quality gate reads.
 */
export const MIN_HUMAN_SESSION_SECONDS = 2;

/**
 * Whether a timed run's answers average at least MIN_HUMAN_SESSION_SECONDS
 * since the server served its first puzzle (#1457). Storm and Streak keep the
 * score reached at this pace as the one a best may record.
 */
export function answeredAtHumanPace(servedAtMs: number, answers: number, nowMs: number): boolean {
  return nowMs - servedAtMs >= answers * MIN_HUMAN_SESSION_SECONDS * 1000;
}

export async function listPuzzleQualityAggregates(
  db: Queryable,
  variant: string,
): Promise<PuzzleQualityAggregate[]> {
  const { rows } = await db.query<{
    puzzle_id: string;
    variant: string;
    source_kind: string;
    mining_candidate_id: string | null;
    mining_run_id: string | null;
    sessions: number;
    starts: number;
    solves: number;
    clean_solves: number;
    reveals: number;
    abandons: number;
    bounces: number;
    in_progress: number;
    wrong_attempts: number;
    hints: number;
    votes_up: number;
    votes_down: number;
    average_completion_seconds: number | null;
    signed_in_attempts: number;
    signed_in_solves: number;
    rating: number | null;
    rating_deviation: number | null;
    counted_retry_starts: number;
    counted_retry_wrong_attempts: number;
    counted_retry_players: number;
  }>(
    `WITH quality AS (
       SELECT puzzle_id,
              count(*)::int AS sessions,
              count(*) FILTER (WHERE started_at IS NOT NULL)::int AS starts,
              count(*) FILTER (WHERE outcome = 'solved')::int AS solves,
              count(*) FILTER (
                WHERE outcome = 'solved' AND wrong_attempts = 0 AND hint_count = 0
              )::int AS clean_solves,
              count(*) FILTER (WHERE outcome = 'revealed')::int AS reveals,
              -- started_at is set by the first submitted move, so an abandon
              -- without one is a visitor who looked and left: the page's bounce,
              -- not the puzzle's verdict. The anonymous landing puzzle is whichever
              -- sits nearest rating 1500, so a handful of puzzles absorb every
              -- landing view; folding those into abandonment flagged them.
              count(*) FILTER (
                WHERE outcome = 'abandoned' AND started_at IS NOT NULL
              )::int AS abandons,
              count(*) FILTER (
                WHERE outcome = 'abandoned' AND started_at IS NULL
              )::int AS bounces,
              count(*) FILTER (WHERE outcome IS NULL)::int AS in_progress,
              COALESCE(sum(wrong_attempts), 0)::int AS wrong_attempts,
              COALESCE(sum(hint_count), 0)::int AS hints,
              count(*) FILTER (WHERE vote = 1)::int AS votes_up,
              count(*) FILTER (WHERE vote = -1)::int AS votes_down,
              avg(EXTRACT(epoch FROM (completed_at - viewed_at)))
                FILTER (WHERE completed_at IS NOT NULL) AS average_completion_seconds,
              count(*) FILTER (
                WHERE started_at IS NOT NULL AND ${countedPuzzlePlayerRow('q')}
              )::int AS counted_retry_starts,
              COALESCE(sum(LEAST(wrong_attempts, $3)) FILTER (
                WHERE started_at IS NOT NULL AND ${countedPuzzlePlayerRow('q')}
              ), 0)::int AS counted_retry_wrong_attempts,
              count(DISTINCT ${puzzlePlayerId('q')}) FILTER (
                WHERE started_at IS NOT NULL AND ${countedPuzzlePlayerRow('q')}
              )::int AS counted_retry_players
       FROM puzzle_quality_sessions q
       WHERE completed_at IS NULL
          OR completed_at - viewed_at >= make_interval(secs => $2)
       GROUP BY puzzle_id
     ), attempts AS (
       SELECT puzzle_id, count(*)::int AS attempts,
              count(*) FILTER (WHERE solved)::int AS solves
       FROM puzzle_attempts
       GROUP BY puzzle_id
     )
     SELECT puzzle.id AS puzzle_id, puzzle.variant, puzzle.source_kind,
            puzzle.mining_candidate_id, candidate.run_id AS mining_run_id,
            COALESCE(quality.sessions, 0)::int AS sessions,
            COALESCE(quality.starts, 0)::int AS starts,
            COALESCE(quality.solves, 0)::int AS solves,
            COALESCE(quality.clean_solves, 0)::int AS clean_solves,
            COALESCE(quality.reveals, 0)::int AS reveals,
            COALESCE(quality.abandons, 0)::int AS abandons,
            COALESCE(quality.bounces, 0)::int AS bounces,
            COALESCE(quality.in_progress, 0)::int AS in_progress,
            COALESCE(quality.wrong_attempts, 0)::int AS wrong_attempts,
            COALESCE(quality.hints, 0)::int AS hints,
            COALESCE(quality.votes_up, 0)::int AS votes_up,
            COALESCE(quality.votes_down, 0)::int AS votes_down,
            quality.average_completion_seconds::double precision,
            COALESCE(attempts.attempts, 0)::int AS signed_in_attempts,
            COALESCE(attempts.solves, 0)::int AS signed_in_solves,
            rating.rating, rating.rating_deviation,
            COALESCE(quality.counted_retry_starts, 0)::int AS counted_retry_starts,
            COALESCE(quality.counted_retry_wrong_attempts, 0)::int
              AS counted_retry_wrong_attempts,
            COALESCE(quality.counted_retry_players, 0)::int AS counted_retry_players
     FROM puzzles puzzle
     LEFT JOIN quality ON quality.puzzle_id = puzzle.id
     LEFT JOIN attempts ON attempts.puzzle_id = puzzle.id
     LEFT JOIN puzzle_ratings rating ON rating.puzzle_id = puzzle.id
     LEFT JOIN xiangqi_puzzle_mining_candidates candidate
       ON candidate.id = puzzle.mining_candidate_id
     WHERE puzzle.variant = $1
     ORDER BY puzzle.seq, puzzle.id`,
    [variant, MIN_HUMAN_SESSION_SECONDS, RETRY_WRONG_CAP_PER_SESSION],
  );
  return rows.map((row) => ({
    puzzleId: row.puzzle_id,
    variant: row.variant,
    sourceKind: row.source_kind,
    miningCandidateId: row.mining_candidate_id,
    miningRunId: row.mining_run_id,
    sessions: row.sessions,
    starts: row.starts,
    solves: row.solves,
    cleanSolves: row.clean_solves,
    reveals: row.reveals,
    abandons: row.abandons,
    bounces: row.bounces,
    inProgress: row.in_progress,
    wrongAttempts: row.wrong_attempts,
    hints: row.hints,
    votesUp: row.votes_up,
    votesDown: row.votes_down,
    averageCompletionSeconds: row.average_completion_seconds,
    signedInAttempts: row.signed_in_attempts,
    signedInSolves: row.signed_in_solves,
    rating: row.rating,
    ratingDeviation: row.rating_deviation,
    countedRetryStarts: row.counted_retry_starts,
    countedRetryWrongAttempts: row.counted_retry_wrong_attempts,
    countedRetryPlayers: row.counted_retry_players,
  }));
}

/**
 * Per-puzzle outcome counts for the serving rating (#712): sessions that made
 * a move and finished (solved, revealed, or abandoned after moving), and how
 * many of those were clean solves. Same human-session floor as the quality
 * aggregates. A light grouped read over one table, cached by the list route;
 * empty when persistence is off.
 */
export async function listPuzzleServingEvidence(): Promise<
  Map<string, { finished: number; clean: number }>
> {
  const evidence = new Map<string, { finished: number; clean: number }>();
  if (!isInitialized()) return evidence;
  const { rows } = await getPool().query<{ puzzle_id: string; finished: number; clean: number }>(
    `SELECT puzzle_id,
            count(*)::int AS finished,
            count(*) FILTER (
              WHERE outcome = 'solved' AND wrong_attempts = 0 AND hint_count = 0
            )::int AS clean
       FROM puzzle_quality_sessions
      WHERE started_at IS NOT NULL
        AND outcome IN ('solved', 'revealed', 'abandoned')
        AND completed_at - viewed_at >= make_interval(secs => $1)
      GROUP BY puzzle_id`,
    [MIN_HUMAN_SESSION_SECONDS],
  );
  for (const row of rows) evidence.set(row.puzzle_id, { finished: row.finished, clean: row.clean });
  return evidence;
}
