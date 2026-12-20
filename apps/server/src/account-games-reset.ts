// Remove one account's program-played games in a time window, and what they
// earned, keeping the rest of the account (#1458).
//
// The rooms: the account's finished (completed or aborted) PvE games that
// ended in [since, until) where every other seat is a first-party bot or
// engine (botSeat). A game with another person or a guest in it is never
// selected, whatever its mode says. A selected game whose rating moved (a
// rated PvP flag, or any seat with elo_after) stops the whole run: a rated
// game moved other accounts' ratings, which this does not undo. So does a
// fair_play_refunds row on a selected room (rated-only, and no cascade).
//
// Every row keyed to those rooms is backed up to one JSON file before anything
// is deleted (ROOM_TABLES below; the list was taken from the schema's FKs to
// games and every column holding a room id), then deleted in one transaction
// with the account's affected achievement rows. Left in place on purpose:
// chat_timeouts and player_reports (moderation records), fair_play_scorer_cursor
// (a position, not a game), bot_rating_snapshots and other derived aggregates.
//
// Achievements: every row of the account awarded in the window, or sourced
// from a removed room, is deleted, plus any row awarded after the window that
// the remaining games no longer qualify for (a wins level reached with the
// removed wins in the count). After the commit the normal derivation
// (evaluateAchievements for this one account) runs, so whatever the remaining
// games and other activity still earn comes back, dated at its real source.
// The dry run predicts that with the same derivation, leaving the rooms out.
//
// A second apply for the same account and window is refused from the applied
// log beside the backups.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { evaluateAchievements } from './persistence-achievements.js';
import { botSeat, seatWonGame } from './persistence-counted-games.js';
import { getPool, withTransaction } from './persistence-db.js';

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

export const DEFAULT_GAMES_RESET_DIR = join(
  homedir(),
  '.local/share/mistboard/account-games-reset',
);

export type AccountGamesResetOptions = {
  /** Account id, email, or `@handle`. */
  user: string;
  /** Games that ended at or after this instant… */
  since: Date;
  /** …and before this one. */
  until: Date;
  /** Back up, delete in one transaction, re-derive achievements. Default: dry run. */
  apply?: boolean;
  /** Backups and the applied log. Default DEFAULT_GAMES_RESET_DIR. */
  dir?: string;
};

export type GameResult = 'win' | 'loss' | 'draw' | 'aborted' | 'none';

export type ResetRoom = {
  roomId: string;
  variant: string;
  status: string;
  endedAt: string;
  /** UTC day the game ended. */
  day: string;
  seat: string;
  result: GameResult;
  /** Bot or engine id, with ` L<level>` when the seat records one. */
  opponent: string;
};

export type AwardRow = {
  achievementId: string;
  awardedAt: string;
  sourceKind: string;
  sourceId: string;
};

export type RemovedAward = AwardRow & {
  reason: 'window' | 'removed-room' | 'no-longer-qualifies';
};

export type AccountGamesResetReport = {
  applied: boolean;
  userId: string;
  handle: string;
  since: string;
  until: string;
  rooms: ResetRoom[];
  byDay: Record<string, number>;
  byVariant: Record<string, number>;
  byOpponent: Record<string, number>;
  byResult: Record<string, number>;
  /** The account's other finished games in the window (people, guests): kept. */
  keptInWindow: number;
  /** Rows keyed to the rooms, per table. */
  rows: Record<string, number>;
  /** Player reports naming a removed room (kept). */
  playerReports: number;
  achievements: {
    removed: RemovedAward[];
    /** Removed ids the remaining activity earns again, as they would be written. */
    reAwarded: AwardRow[];
    /** Awards the account is owed regardless (a missed hook); written too. */
    otherPending: AwardRow[];
    /** Apply only: what the derivation wrote after the commit. */
    awarded?: AwardRow[];
  };
  before: { games: number; achievements: number };
  /** Dry run: predicted. Apply: read back. */
  after: { games: number; achievements: number };
  /** Apply only. */
  backupPath?: string;
};

// Every table holding rows keyed to a room, children before parents. `keys`
// says which ids the where clause takes as $1: the room ids, or the chat room
// keys ('game:<id>' spectator chat, 'player:<id>' the seats' chat).
// engine_game_tasks.game_id is ON DELETE SET NULL: backed up, then unlinked.
const ROOM_TABLES: ReadonlyArray<{
  table: string;
  where: string;
  keys: 'rooms' | 'chat';
  unlink?: string;
}> = [
  {
    table: 'chat_reports',
    where: 'line_id IN (SELECT id FROM chat_lines WHERE room = ANY($1::text[]))',
    keys: 'chat',
  },
  { table: 'chat_lines', where: 'room = ANY($1::text[])', keys: 'chat' },
  { table: 'events', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'room_seat_tokens', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'room_deadlines', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'room_lifecycle_audit', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'live_engine_games', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'engine_move_jobs', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'game_analysis', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'correspondence_notifications', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'correspondence_seek_outcomes', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'game_favorites', where: 'game_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'game_debug_artifacts', where: 'game_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'eve_games', where: 'game_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'fair_play_game_scores', where: 'game_id = ANY($1::text[])', keys: 'rooms' },
  {
    table: 'engine_game_tasks',
    where: 'game_id = ANY($1::text[])',
    keys: 'rooms',
    unlink: 'game_id',
  },
  { table: 'game_participants', where: 'game_id = ANY($1::text[])', keys: 'rooms' },
  { table: 'games', where: 'room_id = ANY($1::text[])', keys: 'rooms' },
];

export const BACKED_UP_TABLES = [...ROOM_TABLES.map((t) => t.table), 'user_achievements'];

async function resolveAccount(db: Queryable, ref: string): Promise<{ id: string; handle: string }> {
  const [sql, value] = ref.startsWith('@')
    ? ['SELECT id, handle FROM users WHERE lower(handle) = lower($1)', ref.slice(1)]
    : ref.includes('@')
      ? ['SELECT id, handle FROM users WHERE lower(email) = lower($1)', ref]
      : ['SELECT id, handle FROM users WHERE id = $1', ref];
  const { rows } = await db.query<{ id: string; handle: string }>(sql, [value]);
  if (rows.length !== 1) throw new Error(`no account matches ${ref}`);
  return rows[0]!;
}

const runKey = (userId: string, since: string, until: string) => `${userId}|${since}|${until}`;

function appliedLogPath(dir: string): string {
  return join(dir, 'applied.jsonl');
}

function findApplied(dir: string, key: string): { appliedAt: string; backupPath: string } | null {
  const path = appliedLogPath(dir);
  if (!existsSync(path)) return null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line) as { key: string; appliedAt: string; backupPath: string };
    if (entry.key === key) return entry;
  }
  return null;
}

const tally = (values: Iterable<string>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
};

const toAward = (row: {
  achievement_id: string;
  awarded_at: Date;
  source_kind: string;
  source_id: string;
}): AwardRow => ({
  achievementId: row.achievement_id,
  awardedAt: row.awarded_at.toISOString(),
  sourceKind: row.source_kind,
  sourceId: row.source_id,
});

async function countAccount(db: Queryable, userId: string) {
  const { rows } = await db.query<{ games: string; achievements: string }>(
    `SELECT
       (SELECT COUNT(DISTINCT g.room_id) FROM games g
          JOIN game_participants p ON p.game_id = g.room_id
          WHERE p.subject_type = 'user' AND p.subject_id = $1
            AND g.status IN ('completed', 'aborted'))::text AS games,
       (SELECT COUNT(*) FROM user_achievements WHERE user_id = $1)::text AS achievements`,
    [userId],
  );
  return { games: Number(rows[0]?.games ?? 0), achievements: Number(rows[0]?.achievements ?? 0) };
}

async function computeReset(
  db: Queryable,
  options: AccountGamesResetOptions,
  lock: boolean,
): Promise<Omit<AccountGamesResetReport, 'applied'>> {
  const { since, until } = options;
  if (Number.isNaN(since.getTime())) throw new Error('since is not a date');
  if (Number.isNaN(until.getTime())) throw new Error('until is not a date');
  if (until <= since) throw new Error('until must be after since');
  const account = await resolveAccount(db, options.user);

  const { rows: roomRows } = await db.query<{
    room_id: string;
    variant: string;
    status: string;
    ended_at: Date;
    day: string;
    seat: string;
    result: GameResult;
    opponent: string;
    rated: boolean;
  }>(
    `SELECT g.room_id, g.variant, g.status, g.ended_at,
            to_char(g.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
            p.color AS seat,
            CASE WHEN g.status = 'aborted' THEN 'aborted'
                 WHEN ${seatWonGame('p', 'g')} THEN 'win'
                 WHEN g.result = 'draw' THEN 'draw'
                 WHEN g.result IS NULL THEN 'none'
                 ELSE 'loss' END AS result,
            (SELECT string_agg(COALESCE(o.subject_id, o.engine_id, o.subject_type)
                                 || COALESCE(' L' || o.bot_level, ''), ' + ' ORDER BY o.color)
               FROM game_participants o
               WHERE o.game_id = g.room_id AND o.color <> p.color) AS opponent,
            ((g.mode = 'pvp' AND COALESCE(g.rated, false))
              OR EXISTS (SELECT 1 FROM game_participants r
                         WHERE r.game_id = g.room_id AND r.elo_after IS NOT NULL)) AS rated
     FROM games g
     JOIN game_participants p ON p.game_id = g.room_id
     WHERE p.subject_type = 'user' AND p.subject_id = $1
       AND g.mode = 'pve'
       AND g.status IN ('completed', 'aborted')
       AND g.ended_at >= $2 AND g.ended_at < $3
       AND EXISTS (SELECT 1 FROM game_participants o
                   WHERE o.game_id = g.room_id AND o.color <> p.color)
       AND NOT EXISTS (SELECT 1 FROM game_participants o
                       WHERE o.game_id = g.room_id AND o.color <> p.color
                         AND NOT (${botSeat('o')}))
     ORDER BY g.ended_at, g.room_id${lock ? ' FOR UPDATE OF g' : ''}`,
    [account.id, since, until],
  );
  const rated = roomRows.filter((r) => r.rated).map((r) => r.room_id);
  if (rated.length > 0) {
    throw new Error(
      `refusing: ${rated.length} selected game(s) moved a rating (${rated.slice(0, 10).join(', ')}); ` +
        'this script does not undo rating changes',
    );
  }
  const roomIds = roomRows.map((r) => r.room_id);
  const { rows: refunds } = await db.query<{ n: string }>(
    'SELECT COUNT(*)::text AS n FROM fair_play_refunds WHERE game_id = ANY($1::text[])',
    [roomIds],
  );
  if (Number(refunds[0]?.n ?? 0) > 0) {
    throw new Error(`refusing: ${refunds[0]!.n} fair_play_refunds row(s) name a selected game`);
  }
  const rooms: ResetRoom[] = roomRows.map((r) => ({
    roomId: r.room_id,
    variant: r.variant,
    status: r.status,
    endedAt: r.ended_at.toISOString(),
    day: r.day,
    seat: r.seat,
    result: r.result,
    opponent: r.opponent ?? '?',
  }));

  const { rows: keptRows } = await db.query<{ n: string }>(
    `SELECT COUNT(DISTINCT g.room_id)::text AS n FROM games g
     JOIN game_participants p ON p.game_id = g.room_id
     WHERE p.subject_type = 'user' AND p.subject_id = $1
       AND g.status IN ('completed', 'aborted')
       AND g.ended_at >= $2 AND g.ended_at < $3
       AND NOT (g.room_id = ANY($4::text[]))`,
    [account.id, since, until, roomIds],
  );

  const chatKeys = roomIds.flatMap((id) => [`game:${id}`, `player:${id}`]);
  const rows: Record<string, number> = {};
  for (const t of ROOM_TABLES) {
    const { rows: n } = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM ${t.table} WHERE ${t.where}`,
      [t.keys === 'chat' ? chatKeys : roomIds],
    );
    rows[t.table] = Number(n[0]?.n ?? 0);
  }
  const { rows: reports } = await db.query<{ n: string }>(
    'SELECT COUNT(*)::text AS n FROM player_reports WHERE game_ids && $1::text[]',
    [roomIds],
  );

  // Achievements: every row the removal could have touched.
  const { rows: awardRows } = await db.query<{
    achievement_id: string;
    awarded_at: Date;
    source_kind: string;
    source_id: string;
    in_window: boolean;
    from_room: boolean;
  }>(
    `SELECT achievement_id, awarded_at, source_kind, source_id,
            awarded_at < $3 AS in_window,
            (source_kind = 'game' AND source_id = ANY($4::text[])) AS from_room
     FROM user_achievements
     WHERE user_id = $1
       AND (awarded_at >= $2 OR (source_kind = 'game' AND source_id = ANY($4::text[])))
     ORDER BY awarded_at, achievement_id${lock ? ' FOR UPDATE' : ''}`,
    [account.id, since, until, roomIds],
  );
  const prediction = await evaluateAchievements({
    userIds: [account.id],
    dryRun: true,
    excludeRoomIds: roomIds,
    notHeld: awardRows.map((r) => r.achievement_id),
  });
  const qualifies = new Map<string, AwardRow>(
    prediction.newAwards
      .filter((a) => a.userId === account.id)
      .map((a) => [
        a.achievementId,
        {
          achievementId: a.achievementId,
          awardedAt: a.awardedAt.toISOString(),
          sourceKind: a.sourceKind,
          sourceId: a.sourceId,
        },
      ]),
  );
  const removed: RemovedAward[] = [];
  for (const row of awardRows) {
    const reason: RemovedAward['reason'] | null = row.from_room
      ? 'removed-room'
      : row.in_window
        ? 'window'
        : qualifies.has(row.achievement_id)
          ? null
          : 'no-longer-qualifies';
    if (reason) removed.push({ ...toAward(row), reason });
  }
  const candidates = new Set(awardRows.map((r) => r.achievement_id));
  const reAwarded = removed
    .map((r) => qualifies.get(r.achievementId))
    .filter((a): a is AwardRow => a !== undefined);
  const otherPending = [...qualifies.values()].filter((a) => !candidates.has(a.achievementId));

  const before = await countAccount(db, account.id);
  return {
    userId: account.id,
    handle: account.handle,
    since: since.toISOString(),
    until: until.toISOString(),
    rooms,
    byDay: tally(rooms.map((r) => r.day)),
    byVariant: tally(rooms.map((r) => r.variant)),
    byOpponent: tally(rooms.map((r) => r.opponent)),
    byResult: tally(rooms.map((r) => r.result)),
    keptInWindow: Number(keptRows[0]?.n ?? 0),
    rows,
    playerReports: Number(reports[0]?.n ?? 0),
    achievements: { removed, reAwarded, otherPending },
    before,
    after: {
      games: before.games - rooms.length,
      achievements: before.achievements - removed.length + reAwarded.length + otherPending.length,
    },
  };
}

export async function resetAccountGames(
  options: AccountGamesResetOptions,
): Promise<AccountGamesResetReport> {
  if (!options.apply) {
    return { ...(await computeReset(getPool(), options, false)), applied: false };
  }
  const dir = options.dir ?? DEFAULT_GAMES_RESET_DIR;
  const account = await resolveAccount(getPool(), options.user);
  const key = runKey(account.id, options.since.toISOString(), options.until.toISOString());
  const earlier = findApplied(dir, key);
  if (earlier) {
    throw new Error(
      `already applied for this account and window at ${earlier.appliedAt} ` +
        `(backup ${earlier.backupPath})`,
    );
  }

  const appliedAt = new Date().toISOString();
  const committed = await withTransaction(async (client) => {
    const report = await computeReset(client, options, true);
    if (report.rooms.length === 0 && report.achievements.removed.length === 0) {
      return { report, backupPath: null };
    }
    // 1. Back up every row about to go, before deleting anything.
    const roomIds = report.rooms.map((r) => r.roomId);
    const chatKeys = roomIds.flatMap((id) => [`game:${id}`, `player:${id}`]);
    const tables: Record<string, unknown[]> = {};
    for (const t of ROOM_TABLES) {
      const { rows } = await client.query(`SELECT * FROM ${t.table} WHERE ${t.where}`, [
        t.keys === 'chat' ? chatKeys : roomIds,
      ]);
      tables[t.table] = rows;
    }
    const removedIds = report.achievements.removed.map((a) => a.achievementId);
    const { rows: achievementRows } = await client.query(
      'SELECT * FROM user_achievements WHERE user_id = $1 AND achievement_id = ANY($2::text[])',
      [report.userId, removedIds],
    );
    tables.user_achievements = achievementRows;
    mkdirSync(dir, { recursive: true });
    const stamp = appliedAt.replace(/[:.]/g, '-');
    const backupPath = join(dir, `${report.userId}-${stamp}.json`);
    writeFileSync(
      backupPath,
      `${JSON.stringify(
        {
          key,
          createdAt: appliedAt,
          userId: report.userId,
          handle: report.handle,
          since: report.since,
          until: report.until,
          rooms: report.rooms,
          removedAchievements: report.achievements.removed,
          // Restore order: games, game_participants, then the rest; the
          // backup lists tables children-first.
          tables,
        },
        null,
        1,
      )}\n`,
    );

    // 2. Delete.
    await client.query(
      'DELETE FROM user_achievements WHERE user_id = $1 AND achievement_id = ANY($2::text[])',
      [report.userId, removedIds],
    );
    for (const t of ROOM_TABLES) {
      const keys = t.keys === 'chat' ? chatKeys : roomIds;
      const result = t.unlink
        ? await client.query(`UPDATE ${t.table} SET ${t.unlink} = NULL WHERE ${t.where}`, [keys])
        : await client.query(`DELETE FROM ${t.table} WHERE ${t.where}`, [keys]);
      if ((result.rowCount ?? 0) !== report.rows[t.table]) {
        throw new Error(
          `${t.table}: expected ${report.rows[t.table]} rows, touched ${result.rowCount}; rolled back`,
        );
      }
    }
    return { report, backupPath };
  });

  const { report, backupPath } = committed;
  if (!backupPath) return { ...report, applied: false };
  appendFileSync(
    appliedLogPath(dir),
    `${JSON.stringify({
      key,
      appliedAt,
      backupPath,
      userId: report.userId,
      handle: report.handle,
      since: report.since,
      until: report.until,
      rooms: report.rooms.length,
      removedAchievements: report.achievements.removed.map((a) => a.achievementId),
    })}\n`,
  );

  // 3. The normal derivation, for this account, on what is left.
  const evaluation = await evaluateAchievements({ userIds: [report.userId] });
  const awarded = evaluation.newAwards.map((a) => ({
    achievementId: a.achievementId,
    awardedAt: a.awardedAt.toISOString(),
    sourceKind: a.sourceKind,
    sourceId: a.sourceId,
  }));
  return {
    ...report,
    applied: true,
    backupPath,
    achievements: { ...report.achievements, awarded },
    after: await countAccount(getPool(), report.userId),
  };
}
