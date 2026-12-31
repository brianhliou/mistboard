// Reads for the nightly fair-play scan (#1459). Admin-only: what comes out goes
// into a player report for the /reports queue and into counts, never into a
// player-facing payload.
import { fairPlayTimingMovesFromEvents } from './fair-play-game-inputs.js';
import { type ScanPuzzlePace, type ScanSeat, seatKey } from './fair-play-nightly-scan.js';
import { correspondenceGame } from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';
import { MIN_HUMAN_SESSION_SECONDS } from './persistence-puzzle-quality.js';

/** Logs read per query, so a busy night never holds every game in memory. */
const REPLAY_BATCH = 100;

/** Timed seats of signed-in accounts in games that ended in the window, both
 * sides having moved. Correspondence and untimed games are left out (a day per
 * move overlaps everything), as are engine seats (engine-version, never an
 * account), EvE, and accounts flagged stats_excluded_at. Moves are replayed
 * only for the seats `replay` names. */
export async function loadScanSeats(
  since: Date,
  until: Date,
  replay: (seats: readonly ScanSeat[]) => Set<string>,
): Promise<ScanSeat[]> {
  const db = getPool();
  const { rows } = await db.query<{
    room_id: string;
    variant: string;
    started_at: Date;
    ended_at: Date;
    ply_count: number;
    color: string;
    subject_id: string;
  }>(
    `SELECT g.room_id, g.variant, g.started_at, g.ended_at, g.ply_count, p.color, p.subject_id
     FROM games g
     JOIN game_participants p ON p.game_id = g.room_id AND p.subject_type = 'user'
     JOIN users u ON u.id = p.subject_id
     WHERE g.ended_at > $1 AND g.ended_at <= $2
       AND g.mode IN ('pvp', 'pve')
       AND g.ply_count >= 2
       AND g.initial_ms IS NOT NULL
       AND NOT ${correspondenceGame('g')}
       AND u.stats_excluded_at IS NULL
     ORDER BY g.ended_at, g.room_id, p.color`,
    [since, until],
  );
  const seats: ScanSeat[] = rows.map((row) => ({
    gameId: row.room_id,
    variant: row.variant,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    plyCount: row.ply_count,
    accountId: row.subject_id,
    color: row.color,
    moves: null,
  }));
  const wanted = replay(seats);
  const ids = [...new Set(seats.filter((seat) => wanted.has(seatKey(seat))).map((s) => s.gameId))];
  for (let start = 0; start < ids.length; start += REPLAY_BATCH) {
    const batch = ids.slice(start, start + REPLAY_BATCH);
    const logs = new Map<string, unknown[]>();
    const events = await db.query<{ room_id: string; payload: unknown }>(
      'SELECT room_id, payload FROM events WHERE room_id = ANY($1::text[]) ORDER BY room_id, seq',
      [batch],
    );
    for (const event of events.rows) {
      const log = logs.get(event.room_id) ?? [];
      log.push(event.payload);
      logs.set(event.room_id, log);
    }
    const replayed = new Map<string, ReturnType<typeof fairPlayTimingMovesFromEvents>>();
    for (const seat of seats) {
      if (!wanted.has(seatKey(seat)) || !logs.has(seat.gameId)) continue;
      if (!replayed.has(seat.gameId)) {
        let moves: ReturnType<typeof fairPlayTimingMovesFromEvents> = null;
        try {
          moves = fairPlayTimingMovesFromEvents(seat.variant, logs.get(seat.gameId)!, seat.gameId);
        } catch {
          // A retired or unknown variant: its seat just has no times.
        }
        replayed.set(seat.gameId, moves);
      }
      seat.moves = replayed.get(seat.gameId) ?? null;
    }
  }
  return seats;
}

/** Signed-in puzzle solves that finished in the window, for accounts with at
 * least `minFast` of them under MIN_HUMAN_SESSION_SECONDS after the server saw
 * the puzzle open. Same floor the quality report and the rating pace use. */
export async function loadScanPuzzlePace(
  since: Date,
  until: Date,
  minFast: number,
): Promise<ScanPuzzlePace[]> {
  const { rows } = await getPool().query<{ user_id: string; solves: number; fast: number }>(
    `SELECT q.user_id, count(*)::int AS solves,
            count(*) FILTER (
              WHERE q.completed_at - q.viewed_at < make_interval(secs => $3)
            )::int AS fast
     FROM puzzle_quality_sessions q
     JOIN users u ON u.id = q.user_id
     WHERE q.outcome = 'solved'
       AND q.started_at > $1::timestamptz - interval '1 day'
       AND q.completed_at > $1 AND q.completed_at <= $2
       AND u.stats_excluded_at IS NULL
     GROUP BY q.user_id
     HAVING count(*) FILTER (
       WHERE q.completed_at - q.viewed_at < make_interval(secs => $3)
     ) >= $4
     ORDER BY q.user_id`,
    [since, until, MIN_HUMAN_SESSION_SECONDS, minFast],
  );
  return rows.map((row) => ({ accountId: row.user_id, solves: row.solves, fastSolves: row.fast }));
}
