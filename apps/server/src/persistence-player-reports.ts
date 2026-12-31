// Player reports (migration 232, #1186): filing one, the admin review queue,
// and closing a player's open reports.
//
// Everything here is for the reporter's own request or for an admin. No
// profile, game, export or notification read may join this table.

import { type FairPlayRefund, markFairPlay } from './fair-play.js';
import { isUniqueViolation } from './persistence-accounts.js';
import { getPool, withTransaction } from './persistence-db.js';

export const REPORT_REASONS = ['cheat', 'stall', 'boost', 'abuse', 'username', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_DAILY_LIMIT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

// How many reports one admin read carries. The queue also returns the full
// count, so a longer one says so instead of looking complete.
export const OPEN_REPORTS_MAX = 500;
export const CLOSED_REPORTS_MAX = 100;

export type ReportOutcome = 'dismissed' | 'handled' | 'marked';

/** What tripped a nightly scan report (#1459, migration 241). */
export const SCAN_SIGNALS = ['overlapping_games', 'fast_moves', 'fast_puzzles'] as const;
export type ScanSignal = (typeof SCAN_SIGNALS)[number];

export type PlayerReportGame = { id: string; variant: string | null };

export type PlayerReport = {
  id: string;
  // Null once the reporting account's row is gone.
  reporterHandle: string | null;
  reportedId: string;
  reportedHandle: string;
  reportedMarkedAt: Date | null;
  reason: ReportReason;
  // Set on a report the nightly scan filed; such a report has no reporter.
  signal: ScanSignal | null;
  details: string;
  games: PlayerReportGame[];
  status: 'open' | ReportOutcome;
  closedByHandle: string | null;
  closedAt: Date | null;
  createdAt: Date;
};

export type CreatePlayerReportInput = {
  id: string;
  reporterId: string;
  reportedId: string;
  reason: ReportReason;
  details: string;
  gameIds: readonly string[];
  now: Date;
};

export type CreatePlayerReportResult =
  | { ok: true }
  | { ok: false; error: 'already_reported' | 'daily_limit' };

// Which of these games the player took part in, in the order given. Rows exist
// for finished games only.
export async function reportableGameIds(
  playerId: string,
  gameIds: readonly string[],
): Promise<string[]> {
  if (gameIds.length === 0) return [];
  const { rows } = await getPool().query<{ room_id: string }>(
    `SELECT g.room_id
     FROM games g
     WHERE g.room_id = ANY($2)
       AND EXISTS (SELECT 1 FROM game_participants p
         WHERE p.game_id = g.room_id AND p.subject_type = 'user' AND p.subject_id = $1)`,
    [playerId, gameIds],
  );
  const found = new Set(rows.map((row) => row.room_id));
  return gameIds.filter((id) => found.has(id));
}

export async function createPlayerReport(
  input: CreatePlayerReportInput,
): Promise<CreatePlayerReportResult> {
  try {
    return await withTransaction(async (client) => {
      // The reporter's row is the lock that makes the count and the insert one
      // step: two reports sent at once cannot both read nine.
      await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [input.reporterId]);
      const { rows: open } = await client.query(
        `SELECT 1 FROM player_reports
         WHERE reporter_id = $1 AND reported_id = $2 AND reason = $3 AND status = 'open'`,
        [input.reporterId, input.reportedId, input.reason],
      );
      if (open.length > 0) return { ok: false, error: 'already_reported' };
      const { rows } = await client.query<{ recent: number }>(
        `SELECT count(*)::int AS recent FROM player_reports
         WHERE reporter_id = $1 AND created_at > $2`,
        [input.reporterId, new Date(input.now.getTime() - DAY_MS)],
      );
      if ((rows[0]?.recent ?? 0) >= REPORT_DAILY_LIMIT) return { ok: false, error: 'daily_limit' };
      await client.query(
        `INSERT INTO player_reports
           (id, reporter_id, reported_id, reason, details, game_ids, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.id,
          input.reporterId,
          input.reportedId,
          input.reason,
          input.details,
          input.gameIds,
          input.now,
        ],
      );
      return { ok: true };
    });
  } catch (err) {
    // player_reports_one_open is the rule; the read above is only the usual path.
    if (isUniqueViolation(err)) return { ok: false, error: 'already_reported' };
    throw err;
  }
}

export type ScanReportInput = {
  id: string;
  reportedId: string;
  signal: ScanSignal;
  details: string;
  gameIds: readonly string[];
  now: Date;
};

/**
 * Files a nightly scan finding (#1459) into the review queue as a 'cheat'
 * report with no reporter, so the queue's engine check opens beside it. False
 * when the account already has an open report for this signal, had one
 * dismissed in the last SCAN_DISMISS_MUTE_DAYS, or is gone: the scan never
 * stacks a second open report on the first, and a dismissal mutes that signal
 * for the account for a week (decided 2026-12-20).
 */
export const SCAN_DISMISS_MUTE_DAYS = 7;

export async function createScanReport(input: ScanReportInput): Promise<boolean> {
  const { rowCount } = await getPool().query(
    `INSERT INTO player_reports (id, reporter_id, reported_id, reason, signal, details, game_ids, created_at)
     SELECT $1, NULL, u.id, 'cheat', $3, $4, $5, $6 FROM users u
     WHERE u.id = $2
       AND NOT EXISTS (
         SELECT 1 FROM player_reports d
         WHERE d.reported_id = u.id AND d.signal = $3 AND d.status = 'dismissed'
           AND d.closed_at > $6::timestamptz - make_interval(days => $7)
       )
     ON CONFLICT (reported_id, signal) WHERE status = 'open' AND signal IS NOT NULL DO NOTHING`,
    [
      input.id,
      input.reportedId,
      input.signal,
      input.details,
      input.gameIds,
      input.now,
      SCAN_DISMISS_MUTE_DAYS,
    ],
  );
  return (rowCount ?? 0) > 0;
}

type PlayerReportRow = {
  id: string;
  reporter_handle: string | null;
  reported_id: string;
  reported_handle: string;
  reported_marked_at: Date | null;
  reason: ReportReason;
  signal: ScanSignal | null;
  details: string;
  games: PlayerReportGame[];
  status: PlayerReport['status'];
  closed_by_handle: string | null;
  closed_at: Date | null;
  created_at: Date;
};

// Newest first: open reports by when they were filed, closed ones by when they
// were closed.
export async function listPlayerReports(
  view: 'open' | 'closed',
  limit: number = view === 'open' ? OPEN_REPORTS_MAX : CLOSED_REPORTS_MAX,
): Promise<{ reports: PlayerReport[]; total: number }> {
  const where = view === 'open' ? `status = 'open'` : `status <> 'open'`;
  const order = view === 'open' ? 'created_at' : 'closed_at';
  const { rows } = await getPool().query<PlayerReportRow>(
    `SELECT r.id, reporter.handle AS reporter_handle, r.reported_id,
            reported.handle AS reported_handle,
            reported.fair_play_marked_at AS reported_marked_at,
            r.reason, r.signal, r.details, r.status, closer.handle AS closed_by_handle,
            r.closed_at, r.created_at,
            (SELECT COALESCE(
               json_agg(json_build_object('id', link.id, 'variant', g.variant) ORDER BY link.n),
               '[]'::json)
             FROM unnest(r.game_ids) WITH ORDINALITY AS link(id, n)
             LEFT JOIN games g ON g.room_id = link.id) AS games
     FROM player_reports r
     JOIN users reported ON reported.id = r.reported_id
     LEFT JOIN users reporter ON reporter.id = r.reporter_id
     LEFT JOIN users closer ON closer.id = r.closed_by
     WHERE r.${where}
     ORDER BY r.${order} DESC, r.id DESC
     LIMIT $1`,
    [limit],
  );
  const { rows: counted } = await getPool().query<{ total: number }>(
    `SELECT count(*)::int AS total FROM player_reports WHERE ${where}`,
  );
  return { reports: rows.map(reportFromRow), total: counted[0]?.total ?? rows.length };
}

export type MarkPreview = { alreadyMarked: boolean; refunds: number };

// What a mark would do, without doing it. Null when the account is gone.
export async function previewFairPlayMark(userId: string): Promise<MarkPreview | null> {
  return withTransaction(async (client) => {
    const marked = await markedAt(client, userId);
    if (marked === undefined) return null;
    if (marked) return { alreadyMarked: true, refunds: 0 };
    const refunds = await markFairPlay(client, userId, true);
    return { alreadyMarked: false, refunds: refunds.length };
  });
}

export type ClosePlayerReportsInput = {
  reportedId: string;
  // The reports the admin was looking at. One that arrived since stays open.
  reportIds: readonly string[];
  closedBy: string | null;
  now: Date;
};

export type ClosePlayerReportsResult =
  | { ok: true; closed: number; refunds: number; alreadyMarked: boolean }
  | { ok: false; error: 'reports_not_open' }
  | { ok: false; error: 'refunds_changed'; refunds: number };

export async function closePlayerReports(
  input: ClosePlayerReportsInput & { outcome: 'dismissed' | 'handled' },
): Promise<ClosePlayerReportsResult> {
  const closed = await closeOpenReports(getPool(), input);
  if (closed === 0) return { ok: false, error: 'reports_not_open' };
  return { ok: true, closed, refunds: 0, alreadyMarked: false };
}

// Thrown to roll the transaction back with an answer rather than an error.
class RollbackWith extends Error {
  constructor(readonly result: ClosePlayerReportsResult) {
    super('player report mark rolled back');
  }
}

// The mark, its refunds and the closed reports commit together or not at all.
// `expectedRefunds` is the number the admin confirmed: if a game finished since
// then and the number moved, nothing happens and the new number comes back.
export async function markFromPlayerReports(
  input: ClosePlayerReportsInput & { expectedRefunds: number },
): Promise<ClosePlayerReportsResult> {
  try {
    return await withTransaction(async (client) => {
      const closed = await closeOpenReports(client, { ...input, outcome: 'marked' });
      if (closed === 0) throw new RollbackWith({ ok: false, error: 'reports_not_open' });
      const alreadyMarked = Boolean(await markedAt(client, input.reportedId));
      const refunds: FairPlayRefund[] = await markFairPlay(client, input.reportedId);
      if (refunds.length !== input.expectedRefunds) {
        throw new RollbackWith({ ok: false, error: 'refunds_changed', refunds: refunds.length });
      }
      return { ok: true, closed, refunds: refunds.length, alreadyMarked };
    });
  } catch (err) {
    if (err instanceof RollbackWith) return err.result;
    throw err;
  }
}

type Queryable = Pick<ReturnType<typeof getPool>, 'query'>;

async function closeOpenReports(
  db: Queryable,
  input: ClosePlayerReportsInput & { outcome: ReportOutcome },
): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE player_reports
     SET status = $3, closed_by = $4, closed_at = $5
     WHERE reported_id = $1 AND id = ANY($2) AND status = 'open'`,
    [input.reportedId, input.reportIds, input.outcome, input.closedBy, input.now],
  );
  return rowCount ?? 0;
}

// Undefined when there is no such account. Locks the row the way markFairPlay
// does, so the answer holds until the transaction ends.
async function markedAt(db: Queryable, userId: string): Promise<Date | null | undefined> {
  const { rows } = await db.query<{ fair_play_marked_at: Date | null }>(
    'SELECT fair_play_marked_at FROM users WHERE id = $1 FOR NO KEY UPDATE',
    [userId],
  );
  return rows[0]?.fair_play_marked_at;
}

function reportFromRow(row: PlayerReportRow): PlayerReport {
  return {
    id: row.id,
    reporterHandle: row.reporter_handle,
    reportedId: row.reported_id,
    reportedHandle: row.reported_handle,
    reportedMarkedAt: row.reported_marked_at,
    reason: row.reason,
    signal: row.signal,
    details: row.details,
    games: row.games,
    status: row.status,
    closedByHandle: row.closed_by_handle,
    closedAt: row.closed_at,
    createdAt: row.created_at,
  };
}
