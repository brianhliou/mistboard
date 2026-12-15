// Queries behind the /data page (game-data-files.ts): which finished games a
// monthly download holds, the imported collections, and the table the built
// files live in (migration 153).
//
// A monthly file holds the games the site's own counts call games
// (countedHumanGame: completed pvp/pve, since launch, both sides moved, and no
// seat of a stats-excluded account or browser unless every other seat is a real
// signed-in account) that are also public. The count shown
// on the page and the rooms a build reads come from the same WHERE clause, so
// the two cannot disagree about what "the games of September" means.

import type pg from 'pg';
import { firstPartyBotForId } from './first-party-bots.js';
import { bothSidesMoved, countedHumanGame } from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';

/** Public bot identities eligible for the existing data variants, without
 * loading profile ratings or lifetime game aggregates for each download. */
export async function listPublicDataBots(
  variants: readonly string[],
): Promise<Array<{ id: string; displayName: string; variants: string[] }>> {
  const { rows } = await getPool().query<{
    id: string;
    display_name: string;
    supported_game_spec_ids: string[];
    default_game_spec_id: string;
  }>(
    `SELECT id, display_name, supported_game_spec_ids, default_game_spec_id
     FROM bot_profiles WHERE visibility = 'public' ORDER BY display_name, id`,
  );
  return rows.flatMap((bot) => {
    const supported = bot.supported_game_spec_ids.length
      ? bot.supported_game_spec_ids
      : [bot.default_game_spec_id];
    const publicVariants = variants.filter((variant) => supported.includes(variant));
    return publicVariants.length
      ? [{ id: bot.id, displayName: bot.display_name, variants: publicVariants }]
      : [];
  });
}

export function publishedGame(gamesAlias = 'g'): string {
  return `${countedHumanGame(gamesAlias)} AND ${gamesAlias}.visibility = 'public'`;
}

// A game the bot-vs-bot scheduler queued (#488): its eve_games row points at a
// job the scheduler wrote. 'public' alone is not enough to mean that: lab
// bake-off imports (import-bakeoff-run.ts) are mode 'eve' and public by
// default, and they are thousands of research games, not the site's bots on a
// schedule. Every engine-game surface (the /data files, the /games/search
// source) reads through this.
export function scheduledEngineGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.mode = 'eve' AND EXISTS (
    SELECT 1 FROM eve_games seg
    JOIN eve_jobs sej ON sej.id = seg.job_id
    WHERE seg.game_id = ${gamesAlias}.room_id
      AND sej.config->>'source' = 'bot-vs-bot-scheduler'
  )`;
}

// An engine-game file (#488) holds the finished, public games the scheduler
// queued between the site's own bots (rating tournaments stay 'link'). Mode
// 'eve' only, so no row can be both this and publishedGame, whose modes are
// pvp/pve. A game the worker stopped at its ply cap ('truncated') is left out:
// its log never reaches a finished position, so it has no single-game export
// to put in a file.
export function publishedEngineGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.status = 'completed'
    AND ${gamesAlias}.visibility = 'public'
    AND ${gamesAlias}.termination IS DISTINCT FROM 'truncated'
    AND ${bothSidesMoved(gamesAlias)}
    AND ${scheduledEngineGame(gamesAlias)}`;
}

/** Which games a monthly file holds: the human games, or the engine games. */
export type MonthlyGames = 'human' | 'engine';

function monthlyWhere(games: MonthlyGames): string {
  return games === 'engine' ? publishedEngineGame('g') : publishedGame('g');
}

// EXISTS selects a game once, including when both seats refer to this bot.
// Direct bot seats use profile IDs. Historical first-party engine seats use
// only the explicit canonical/legacy attribution table, never display names
// or an arbitrary outside engine's current owner.
function botParticipantFilter(parameter: number): string {
  return ` AND EXISTS (SELECT 1 FROM game_participants bp
    WHERE bp.game_id = g.room_id AND bp.visibility = 'public' AND (
      (bp.subject_type = 'bot' AND bp.subject_id = ANY($${parameter}::text[])) OR
      (bp.subject_type = 'engine-version' AND bp.subject_id = ANY($${parameter + 1}::text[]))
    ))`;
}

// One bot's identities, or the union of several (every level of an opponent):
// a game against any of them is selected once.
function botIdentityParams(botIds: string | readonly string[]): [string[], string[]] {
  const bots = new Set<string>();
  const engines = new Set<string>();
  for (const botId of typeof botIds === 'string' ? [botIds] : botIds) {
    const bot = firstPartyBotForId(botId);
    for (const id of bot ? [bot.id, ...(bot.legacyBotIds ?? [])] : [botId]) bots.add(id);
    if (!bot) continue;
    for (const id of [...Object.values(bot.engines), ...(bot.attributionEngineIds ?? [])])
      engines.add(id);
  }
  return [[...bots], [...engines]];
}

/** A bot filter: one bot id, or several whose games are unioned. */
export type BotFilter = string | readonly string[];

export type PublishedMonthCount = { month: string; variant: string; games: number };

// Per (month, variant) game counts. Nothing ended at or after `before` is
// counted; the caller decides whether the month in progress is included.
export async function countPublishedGamesByMonth(
  variants: readonly string[],
  before: Date,
  games: MonthlyGames = 'human',
  botId?: BotFilter,
): Promise<PublishedMonthCount[]> {
  const { rows } = await getPool().query<{ month: string; variant: string; games: number }>(
    `SELECT to_char(date_trunc('month', g.ended_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,
            g.variant,
            count(*)::int AS games
     FROM games g
     WHERE ${monthlyWhere(games)}
       AND g.variant = ANY($1)
       AND g.ended_at < $2${botId ? botParticipantFilter(3) : ''}
     GROUP BY 1, 2
     ORDER BY 1 DESC, 2`,
    [[...variants], before, ...(botId ? botIdentityParams(botId) : [])],
  );
  return rows;
}

// The rooms of one monthly file, oldest first (room id breaks ties), so a
// rebuilt file would list the same games in the same order. `variants` is one
// variant for a per-variant file, every data variant for the all-variants one.
export async function listPublishedRoomIds(
  variants: readonly string[],
  from: Date,
  to: Date,
  games: MonthlyGames = 'human',
  botId?: BotFilter,
): Promise<string[]> {
  const { rows } = await getPool().query<{ room_id: string }>(
    `SELECT g.room_id
     FROM games g
     WHERE ${monthlyWhere(games)}
       AND g.variant = ANY($1)
       AND g.ended_at >= $2
       AND g.ended_at < $3${botId ? botParticipantFilter(4) : ''}
     ORDER BY g.ended_at, g.room_id`,
    [[...variants], from, to, ...(botId ? botIdentityParams(botId) : [])],
  );
  return rows.map((row) => row.room_id);
}

// ── Collections ──────────────────────────────────────────────────────────────
// An imported corpus (mode 'imported', engine-match-import.ts) is a collection
// when its games are public and its first game's room-created event carries
// the import's origin. The event name and credit come from that origin, the
// same record the game pages render, so a later import shows up with no edit.

export type CollectionRow = {
  corpusId: string;
  variants: string[];
  games: number;
  firstStartedAt: Date;
  lastEndedAt: Date;
  origin: unknown;
};

const COLLECTION_WHERE = `g.mode = 'imported' AND g.status = 'completed'
  AND g.visibility = 'public' AND g.corpus_id IS NOT NULL`;

export async function listCollectionRows(): Promise<CollectionRow[]> {
  const { rows } = await getPool().query<{
    corpus_id: string;
    variants: string[];
    games: number;
    first_started_at: Date;
    last_ended_at: Date;
    sample_room_id: string;
  }>(
    `SELECT g.corpus_id,
            array_agg(DISTINCT g.variant ORDER BY g.variant) AS variants,
            count(*)::int AS games,
            min(g.started_at) AS first_started_at,
            max(g.ended_at) AS last_ended_at,
            min(g.room_id) AS sample_room_id
     FROM games g
     WHERE ${COLLECTION_WHERE}
     GROUP BY g.corpus_id
     ORDER BY max(g.ended_at) DESC, g.corpus_id`,
  );
  if (rows.length === 0) return [];
  const { rows: origins } = await getPool().query<{ room_id: string; origin: unknown }>(
    `SELECT room_id, payload->'origin' AS origin
     FROM events
     WHERE room_id = ANY($1) AND seq = 0`,
    [rows.map((row) => row.sample_room_id)],
  );
  const originByRoom = new Map(origins.map((row) => [row.room_id, row.origin]));
  return rows.map((row) => ({
    corpusId: row.corpus_id,
    variants: row.variants,
    games: row.games,
    firstStartedAt: row.first_started_at,
    lastEndedAt: row.last_ended_at,
    origin: originByRoom.get(row.sample_room_id) ?? null,
  }));
}

export async function listCollectionRoomIds(corpusId: string): Promise<string[]> {
  const { rows } = await getPool().query<{ room_id: string }>(
    `SELECT g.room_id
     FROM games g
     WHERE ${COLLECTION_WHERE} AND g.corpus_id = $1
     ORDER BY g.started_at, g.room_id`,
    [corpusId],
  );
  return rows.map((row) => row.room_id);
}

// ── Stored files ─────────────────────────────────────────────────────────────

export type StoredDataFileMeta = {
  key: string;
  gameCount: number;
  byteSize: number;
  sha256: string;
  builtAt: Date;
};

export type StoredDataFile = StoredDataFileMeta & { content: Buffer };

export type NewDataFile = {
  key: string;
  kind: 'monthly' | 'engine-monthly' | 'collection';
  format: 'jsonl' | 'pgn';
  gameCount: number;
  byteSize: number;
  sha256: string;
  content: Buffer;
};

export async function listStoredDataFiles(): Promise<StoredDataFileMeta[]> {
  const { rows } = await getPool().query<{
    file_key: string;
    game_count: number;
    byte_size: number;
    sha256: string;
    built_at: Date;
  }>(`SELECT file_key, game_count, byte_size, sha256, built_at FROM game_data_files`);
  return rows.map((row) => ({
    key: row.file_key,
    gameCount: row.game_count,
    byteSize: row.byte_size,
    sha256: row.sha256,
    builtAt: row.built_at,
  }));
}

/** A stored file's row without its bytes: what a redirect to its hashed URL
 *  needs, for one indexed read instead of the whole file. */
export async function getStoredDataFileMeta(key: string): Promise<StoredDataFileMeta | null> {
  const { rows } = await getPool().query<{
    file_key: string;
    game_count: number;
    byte_size: number;
    sha256: string;
    built_at: Date;
  }>(
    `SELECT file_key, game_count, byte_size, sha256, built_at
     FROM game_data_files WHERE file_key = $1`,
    [key],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    key: row.file_key,
    gameCount: row.game_count,
    byteSize: row.byte_size,
    sha256: row.sha256,
    builtAt: row.built_at,
  };
}

export async function getStoredDataFile(key: string): Promise<StoredDataFile | null> {
  const { rows } = await getPool().query<{
    file_key: string;
    game_count: number;
    byte_size: number;
    sha256: string;
    built_at: Date;
    content: Buffer;
  }>(
    `SELECT file_key, game_count, byte_size, sha256, built_at, content
     FROM game_data_files WHERE file_key = $1`,
    [key],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    key: row.file_key,
    gameCount: row.game_count,
    byteSize: row.byte_size,
    sha256: row.sha256,
    builtAt: row.built_at,
    content: row.content,
  };
}

// First writer wins: a file is written once and never replaced, so a second
// builder that lost the race (another instance, same moment) stores nothing and
// its caller serves the row that is already there.
export async function insertDataFileIfAbsent(file: NewDataFile): Promise<boolean> {
  const result = await getPool().query(
    `INSERT INTO game_data_files
       (file_key, kind, format, game_count, byte_size, sha256, content)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (file_key) DO NOTHING`,
    [file.key, file.kind, file.format, file.gameCount, file.byteSize, file.sha256, file.content],
  );
  return (result.rowCount ?? 0) > 0;
}

// A stored file keeps the names its games had when it was built, so closing an
// account (persistence-auth.ts closeUserAccount, #1354) drops every human
// monthly file that can hold a game the account sat in, inside the closure's
// transaction: the variant's file and the all-variants file of that game's
// month, in both formats, everyone's and each bot's or opponent's (a person's
// game against a bot is in that bot's file too). The next request rebuilds
// them from the renamed seats, under a new content-addressed URL. Engine
// files hold bot-vs-bot games only and collections imported ones, so neither
// can name an account. Variant ids are [a-z0-9-], so one is safe inside the
// key pattern. Returns the keys dropped.
export async function dropStoredDataFilesForUser(
  client: pg.PoolClient,
  userId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ file_key: string }>(
    `DELETE FROM game_data_files f
     USING (
       SELECT DISTINCT to_char(date_trunc('month', g.ended_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,
              g.variant
       FROM games g
       JOIN game_participants p ON p.game_id = g.room_id
       WHERE p.subject_type = 'user' AND p.subject_id = $1 AND g.ended_at IS NOT NULL
     ) seated
     WHERE f.kind = 'monthly'
       AND f.file_key ~ ('^((bots|opponents)/[^/]+/)?monthly/' || seated.month
                         || '/(' || seated.variant || '|all)\\.(jsonl|pgn)\\.gz$')
     RETURNING f.file_key`,
    [userId],
  );
  return rows.map((row) => row.file_key);
}
