// Reads and writes for the stage 1 fair-play scores (migration 236). Admin-only
// data: the scorer writes it, routes/fair-play-flagged.ts reads it, and nothing
// a player is served touches it.
import { currentDuckAnalysisSql, duckXiangqiAnalysisKeyInUse } from './duck-xiangqi-engines.js';
import {
  FAIR_PLAY_TIMING_EXCLUDED,
  fairPlayMovesFromEvents,
  fairPlayTimingMovesFromEvents,
} from './fair-play-game-inputs.js';
import {
  FAIR_PLAY_MIN_TIMED_MOVES,
  type FairPlayBaselineGame,
  type FairPlaySignals,
} from './fair-play-game-score.js';
import type { FairPlayMove, FairPlaySummaryGame } from './fair-play-summary.js';
import { getPool } from './persistence-db.js';
import type { FairPlaySummaryDb } from './persistence-fair-play-summary.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import { bucketForGame } from './rating-buckets.js';

export type FairPlayScoresDb = FairPlaySummaryDb;

export type FairPlayCursor = { endedAt: Date; roomId: string };

export type FairPlayEngineStatus = 'not_needed' | 'queued' | 'done' | 'unavailable';

/** A seat the scorer reads: a signed-in player's seat in a finished game. */
export type FairPlayCandidateSeat = {
  gameId: string;
  variant: string;
  mode: 'pve' | 'pvp';
  timeClass: string;
  endedAt: Date;
  color: string;
  accountId: string;
  moves: FairPlayMove[] | null;
  /** Set when the variant is left out of the timing screen on purpose. */
  excluded?: string;
};

/** Games finished this long ago or more, so a late write has settled. */
const SETTLE_INTERVAL = '2 minutes';

/** Pace label for the baseline and the tab. A variant with no rating pool still
 * gets one from its clock, so its baseline compares like with like. */
export function fairPlayTimeClass(
  variant: string,
  initialMs: number | null,
  incrementMs: number | null,
): string {
  const bucket = bucketForGame({ variant, initialMs, incrementMs });
  if (bucket) return bucket.timeClass;
  if (initialMs === null) return 'untimed';
  const estimate = initialMs + 40 * (incrementMs ?? 0);
  if (estimate >= 24 * 60 * 60 * 1000) return 'correspondence';
  if (estimate < 3 * 60 * 1000) return 'bullet';
  if (estimate < 10 * 60 * 1000) return 'blitz';
  if (estimate < 30 * 60 * 1000) return 'rapid';
  return 'classical';
}

export async function readFairPlayCursor(
  db: FairPlayScoresDb = getPool(),
): Promise<FairPlayCursor | null> {
  const { rows } = await db.query<{ ended_at: Date; room_id: string }>(
    'SELECT ended_at, room_id FROM fair_play_scorer_cursor WHERE id = 1',
    [],
  );
  const row = rows[0];
  return row ? { endedAt: row.ended_at, roomId: row.room_id } : null;
}

export async function writeFairPlayCursor(
  cursor: FairPlayCursor,
  db: FairPlayScoresDb = getPool(),
): Promise<void> {
  await db.query(
    `INSERT INTO fair_play_scorer_cursor (id, ended_at, room_id, updated_at)
     VALUES (1, $1, $2, now())
     ON CONFLICT (id) DO UPDATE
       SET ended_at = EXCLUDED.ended_at, room_id = EXCLUDED.room_id, updated_at = now()`,
    [cursor.endedAt, cursor.roomId],
  );
}

/** The next finished bot games after the cursor, oldest first, with each
 * signed-in seat and its replayed moves. `lastRead` is where the cursor moves
 * to, set even when no game in the batch had a seat to score. */
export async function listFairPlayCandidates(
  after: FairPlayCursor,
  limit: number,
  db: FairPlayScoresDb = getPool(),
): Promise<{ seats: FairPlayCandidateSeat[]; lastRead: FairPlayCursor | null }> {
  const games = await db.query<{
    room_id: string;
    variant: string;
    mode: 'pve' | 'pvp';
    ended_at: Date;
    initial_ms: number | null;
    increment_ms: number | null;
  }>(
    `SELECT room_id, variant, mode, ended_at, initial_ms, increment_ms
     FROM games
     WHERE mode = 'pve' AND status = 'completed'
       AND ended_at < now() - interval '${SETTLE_INTERVAL}'
       AND (ended_at, room_id) > ($1, $2)
     ORDER BY ended_at, room_id
     LIMIT $3`,
    [after.endedAt, after.roomId, limit],
  );
  const last = games.rows.at(-1);
  if (!last) return { seats: [], lastRead: null };
  const ids = games.rows.map((game) => game.room_id);
  const participants = await db.query<{ game_id: string; color: string; subject_id: string }>(
    // Only seats whose account still exists: a dangling id would fail the
    // score's foreign key and stall the cursor on that game.
    `SELECT p.game_id, p.color, p.subject_id FROM game_participants p
     JOIN users u ON u.id = p.subject_id
     WHERE p.game_id = ANY($1::text[]) AND p.subject_type = 'user'`,
    [ids],
  );
  const seated = new Set(participants.rows.map((row) => row.game_id));
  const logs = await eventLogs(
    ids.filter((id) => seated.has(id)),
    db,
  );
  const byId = new Map(games.rows.map((game) => [game.room_id, game]));
  const seats = participants.rows.map((row): FairPlayCandidateSeat => {
    const game = byId.get(row.game_id)!;
    return {
      gameId: game.room_id,
      variant: game.variant,
      mode: game.mode,
      timeClass: fairPlayTimeClass(game.variant, game.initial_ms, game.increment_ms),
      endedAt: game.ended_at,
      color: row.color,
      accountId: row.subject_id,
      moves: fairPlayTimingMovesFromEvents(
        game.variant,
        logs.get(game.room_id) ?? [],
        game.room_id,
      ),
      ...(excludedReason(game.variant) ? { excluded: excludedReason(game.variant) } : {}),
    };
  });
  seats.sort((a, b) => a.endedAt.getTime() - b.endedAt.getTime());
  return { seats, lastRead: { endedAt: last.ended_at, roomId: last.room_id } };
}

async function eventLogs(ids: string[], db: FairPlayScoresDb): Promise<Map<string, unknown[]>> {
  const logs = new Map<string, unknown[]>();
  if (!ids.length) return logs;
  const events = await db.query<{ room_id: string; payload: unknown }>(
    'SELECT room_id, payload FROM events WHERE room_id = ANY($1::text[]) ORDER BY room_id, seq',
    [ids],
  );
  for (const event of events.rows) {
    const log = logs.get(event.room_id) ?? [];
    log.push(event.payload);
    logs.set(event.room_id, log);
  }
  return logs;
}

function excludedReason(variant: string): string | undefined {
  return FAIR_PLAY_TIMING_EXCLUDED[variant as keyof typeof FAIR_PLAY_TIMING_EXCLUDED];
}

/** The player's own earlier games of this variant and pace long enough to be
 * scored (each one's median think time and timed moves), newest first. */
export async function loadFairPlayBaseline(
  seat: Pick<FairPlayCandidateSeat, 'accountId' | 'variant' | 'timeClass' | 'endedAt' | 'gameId'>,
  db: FairPlayScoresDb = getPool(),
): Promise<FairPlayBaselineGame[]> {
  const { rows } = await db.query<{ median_ms: number; timed_moves: number }>(
    `SELECT median_ms, timed_moves FROM fair_play_game_scores
     WHERE account_id = $1 AND variant = $2 AND time_class = $3
       AND ended_at < $4 AND game_id <> $5 AND median_ms IS NOT NULL
       AND timed_moves >= $6
     ORDER BY ended_at DESC
     LIMIT 20`,
    [
      seat.accountId,
      seat.variant,
      seat.timeClass,
      seat.endedAt,
      seat.gameId,
      FAIR_PLAY_MIN_TIMED_MOVES,
    ],
  );
  return rows.map((row) => ({
    medianMs: Number(row.median_ms),
    timedMoves: Number(row.timed_moves),
  }));
}

export type FairPlayScoreRow = {
  gameId: string;
  color: string;
  accountId: string;
  mode: 'pve' | 'pvp';
  variant: string;
  timeClass: string;
  endedAt: Date;
  scorerVersion: number;
  signals: FairPlaySignals;
  signalsOver: number;
  flagged: boolean;
  medianMs: number | null;
  timedMoves: number;
  engineStatus: FairPlayEngineStatus;
};

export async function upsertFairPlayScore(
  row: FairPlayScoreRow,
  db: FairPlayScoresDb = getPool(),
): Promise<void> {
  await db.query(
    `INSERT INTO fair_play_game_scores
       (game_id, color, account_id, mode, variant, time_class, ended_at, scorer_version,
        signals, signals_over, flagged, median_ms, timed_moves, engine_status, scored_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, now())
     ON CONFLICT (game_id, color) DO UPDATE SET
       account_id = EXCLUDED.account_id, mode = EXCLUDED.mode, variant = EXCLUDED.variant,
       time_class = EXCLUDED.time_class, ended_at = EXCLUDED.ended_at,
       scorer_version = EXCLUDED.scorer_version, signals = EXCLUDED.signals,
       signals_over = EXCLUDED.signals_over, flagged = EXCLUDED.flagged,
       median_ms = EXCLUDED.median_ms, timed_moves = EXCLUDED.timed_moves,
       engine_status = EXCLUDED.engine_status, scored_at = now()`,
    [
      row.gameId,
      row.color,
      row.accountId,
      row.mode,
      row.variant,
      row.timeClass,
      row.endedAt,
      row.scorerVersion,
      JSON.stringify(row.signals),
      row.signalsOver,
      row.flagged,
      row.medianMs,
      row.timedMoves,
      row.engineStatus,
    ],
  );
}

export type FairPlayQueuedScore = {
  gameId: string;
  color: string;
  variant: string;
  timeClass: string;
  endedAt: Date;
  signals: FairPlaySignals;
};

/** Seats that passed the timing screen and wait for an engine pass. */
export async function listQueuedFairPlayScores(
  limit: number,
  db: FairPlayScoresDb = getPool(),
): Promise<FairPlayQueuedScore[]> {
  const { rows } = await db.query<{
    game_id: string;
    color: string;
    variant: string;
    time_class: string;
    ended_at: Date;
    signals: FairPlaySignals;
  }>(
    `SELECT game_id, color, variant, time_class, ended_at, signals
     FROM fair_play_game_scores WHERE engine_status = 'queued'
     ORDER BY ended_at, game_id, color LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    gameId: row.game_id,
    color: row.color,
    variant: row.variant,
    timeClass: row.time_class,
    endedAt: row.ended_at,
    signals: row.signals,
  }));
}

/** A queued seat's game with its newest final analysis, shaped like the
 * account summary's input; `analysis` is null while none exists. */
export async function loadFairPlayEngineInput(
  score: FairPlayQueuedScore,
  db: FairPlayScoresDb = getPool(),
): Promise<FairPlaySummaryGame> {
  const { rows } = await db.query<{
    engine_id: string;
    depth: number;
    plies: StoredPlyEval[] | { plies: StoredPlyEval[] };
  }>(
    `SELECT engine_id, depth, plies FROM game_analysis
     WHERE room_id = $1
       AND (engine_id LIKE '%-analysis@%' OR engine_id LIKE 'misty-analysis@%')
       AND engine_id NOT LIKE '%!progress'
       AND ${currentDuckAnalysisSql('$2')}
       AND (jsonb_typeof(plies) = 'array' OR jsonb_typeof(plies->'plies') = 'array')
     ORDER BY created_at DESC, depth DESC, engine_id LIMIT 1`,
    [score.gameId, duckXiangqiAnalysisKeyInUse().engineId],
  );
  const row = rows[0];
  const analysis = row ? (Array.isArray(row.plies) ? row.plies : row.plies.plies) : null;
  const logs = analysis ? await eventLogs([score.gameId], db) : new Map<string, unknown[]>();
  return {
    roomId: score.gameId,
    variant: score.variant,
    timeClass: score.timeClass as FairPlaySummaryGame['timeClass'],
    rating: null,
    playerColor: score.color,
    endedAt: score.endedAt.toISOString(),
    engineId: row?.engine_id ?? null,
    depth: row?.depth ?? null,
    analysis,
    moves: analysis
      ? fairPlayMovesFromEvents(score.variant, logs.get(score.gameId) ?? [], score.gameId)
      : null,
  };
}

export async function finishFairPlayEngine(
  score: Pick<FairPlayQueuedScore, 'gameId' | 'color'>,
  result: {
    signals: FairPlaySignals;
    signalsOver: number;
    flagged: boolean;
    engineStatus: 'done' | 'unavailable';
  },
  db: FairPlayScoresDb = getPool(),
): Promise<void> {
  await db.query(
    `UPDATE fair_play_game_scores
     SET signals = $3::jsonb, signals_over = $4, flagged = $5, engine_status = $6, scored_at = now()
     WHERE game_id = $1 AND color = $2`,
    [
      score.gameId,
      score.color,
      JSON.stringify(result.signals),
      result.signalsOver,
      result.flagged,
      result.engineStatus,
    ],
  );
}

/** Unflagged scores are deleted after 180 days; a flagged one stays until an
 * admin has read it. */
export async function pruneFairPlayScores(db: FairPlayScoresDb = getPool()): Promise<number> {
  const { rows } = await db.query<{ game_id: string }>(
    `DELETE FROM fair_play_game_scores
     WHERE NOT flagged AND scored_at < now() - interval '180 days'
     RETURNING game_id`,
    [],
  );
  return rows.length;
}

/** One flagged seat as the admin tab shows it: who, which game, which signals.
 * Never moves, positions, deals or analysis: the game link opens the finished
 * game through its own gated page. */
export type FairPlayFlaggedGame = {
  gameId: string;
  color: string;
  accountId: string;
  handle: string | null;
  displayName: string | null;
  opponent: string | null;
  mode: 'pve' | 'pvp';
  variant: string;
  timeClass: string;
  endedAt: string;
  signals: FairPlaySignals;
  signalsOver: number;
  engineStatus: FairPlayEngineStatus;
  scorerVersion: number;
};

export async function listFlaggedFairPlayGames(
  limit: number,
  db: FairPlayScoresDb = getPool(),
): Promise<FairPlayFlaggedGame[]> {
  const { rows } = await db.query<{
    game_id: string;
    color: string;
    account_id: string;
    handle: string | null;
    display_name: string | null;
    opponent: string | null;
    mode: 'pve' | 'pvp';
    variant: string;
    time_class: string;
    ended_at: Date;
    signals: FairPlaySignals;
    signals_over: number;
    engine_status: FairPlayEngineStatus;
    scorer_version: number;
  }>(
    `SELECT s.game_id, s.color, s.account_id, u.handle, u.display_name,
            (SELECT o.display_name FROM game_participants o
             WHERE o.game_id = s.game_id AND o.color <> s.color
             ORDER BY o.color LIMIT 1) AS opponent,
            s.mode, s.variant, s.time_class, s.ended_at, s.signals, s.signals_over,
            s.engine_status, s.scorer_version
     FROM fair_play_game_scores s
     JOIN games g ON g.room_id = s.game_id AND g.status = 'completed'
     LEFT JOIN users u ON u.id = s.account_id
     WHERE s.flagged
     ORDER BY s.ended_at DESC, s.game_id, s.color
     LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    gameId: row.game_id,
    color: row.color,
    accountId: row.account_id,
    handle: row.handle,
    displayName: row.display_name,
    opponent: row.opponent,
    mode: row.mode,
    variant: row.variant,
    timeClass: row.time_class,
    endedAt: row.ended_at.toISOString(),
    signals: row.signals,
    signalsOver: row.signals_over,
    engineStatus: row.engine_status,
    scorerVersion: row.scorer_version,
  }));
}
