// Profile persistence: profile writes (handle/display-name with cooldown +
// reservation, public details), the preference setters, DM policy, and the
// profile-gated reads (public profile, games pager, rating history). All of
// these share the loadProfileUser + profileVisibilityClause privacy gate.
// Split out of persistence-accounts.ts; the shared users-row plumbing
// (USER_COLUMNS, userFromRow) stays there.
import { CHINESE_CHECKERS_SPEC_ID, FFQ_BANQI_SPEC_ID, isPublicGameSpec } from '@mistboard/game';
import type { FlairKey } from './flair.js';
import type { GamePageCursor } from './game-page-cursor.js';
import { PROVISIONAL_RD } from './glicko.js';
import {
  type AccountDisplayPreferences,
  type AccountLocale,
  type AccountPreferenceKey,
  type AccountRole,
  type DmPolicy,
  isUniqueViolation,
  type ProfileVisibility,
  USER_COLUMNS,
  type UserAccount,
  type UserRow,
  userFromRow,
} from './persistence-accounts.js';
import { getUserAchievements, type UserAchievement } from './persistence-achievements.js';
import { botSeat, notHiddenPlaytestGame, seatWonGame } from './persistence-counted-games.js';
import { getPool, withTransaction } from './persistence-db.js';
import type { GameMode, GameTermination, GameVisibility } from './persistence-game-lifecycle.js';
import type { GameParticipantColor, GameResult, ProfileGameRecord } from './persistence-games.js';
import { attachGameParticipants } from './persistence-games.js';
import { type Champion, championsForUser, getChampions } from './persistence-leaderboards.js';
import { getPuzzleStreak } from './persistence-puzzle-streak.js';
import { adminOnlyStudyFilter, effectivelyPublicStudySql } from './persistence-studies.js';
import type { PlayerTitle } from './persistence-titles.js';
import {
  bucketForGame,
  isPublicRatingPool,
  PUBLIC_RATING_TIME_CLASS,
  publicRatingPoolSql,
  type RatingTimeClass,
  type RatingVariant,
  visibleRatingTimeClasses,
} from './rating-buckets.js';

// The site owner's one account; @brianhliou-dev until migration 225 (2026-12-08).
const FOUNDER_USERNAMES = new Set(['brianhliou']);

// Maps a stored `games.variant` to its rating pool, IN SQL. Extracted so the
// profile's per-variant game COUNT (the rating rail) and its per-variant game
// LIST (the Games tab filter) are the same expression: if they disagreed, a rail
// row would advertise "3 games" over a list that showed a different set.
//
// It has to be SQL rather than the TS ratingPoolForSpec because it also
// absorbs the pre-rename variant string 'fog' that never became a spec id.
// Built from a map keyed by every rating pool, so a pool added to RatingVariant
// fails the build here instead of its games counting as Fog Chess (Xiangqi
// Mahjong, 2026-10-15, was missing from the hand-written CASE).
export const GAME_VARIANTS_BY_RATING_POOL = {
  gomoku: ['gomoku'],
  fog: ['dark-chess', 'fog'],
  dark_xiangqi: ['dark-xiangqi'],
  jieqi: ['jieqi'],
  banqi: ['banqi'],
  three_kingdoms_banqi: ['three-kingdoms-banqi'],
  jungle: ['jungle'],
  jungle_flip: ['jungle-flip'],
  xiangqi: ['xiangqi'],
  fortress_xiangqi: ['fortress-xiangqi'],
  duck_xiangqi: ['duck-xiangqi'],
  atomic_xiangqi: ['atomic-xiangqi'],
  crazyhouse_xiangqi: ['crazyhouse-xiangqi'],
  xiangqi_mahjong: ['xiangqi-mahjong'],
  chinese_checkers: ['chinese-checkers'],
  go: ['go'],
  ffq_banqi: ['ffq-banqi'],
} as const satisfies Record<RatingVariant, readonly string[]>;

const sqlString = (value: string): string => {
  if (!/^[a-z_-]+$/.test(value)) throw new Error(`"${value}" is not a plain identifier`);
  return `'${value}'`;
};

const RATING_POOL_FROM_GAME_SQL = `CASE
${Object.entries(GAME_VARIANTS_BY_RATING_POOL)
  .filter(([pool]) => pool !== 'fog')
  .map(
    ([pool, variants]) =>
      `         WHEN games.variant IN (${variants.map(sqlString).join(', ')}) THEN ${sqlString(pool)}`,
  )
  .join('\n')}
         ELSE 'fog'
       END`;

// The stored variant strings the pool mapping above is defined over. Anything
// outside this set has no pool, so it is excluded rather than falling into the
// CASE's 'fog' default.
const RATED_POOL_VARIANTS_SQL = `games.variant IN (${Object.values(GAME_VARIANTS_BY_RATING_POOL)
  .flat()
  .map(sqlString)
  .join(', ')})`;

export type UpdateUserProfileResult =
  | { ok: true; user: UserAccount }
  | { ok: false; error: 'handle_taken' | 'handle_change_cooldown'; availableAt?: Date };

export type PublicProfileUser = {
  handle: string;
  champions: Champion[];
  displayName: string;
  bio: string;
  location: string;
  profileLinks: string[];
  profileVisibility: UserAccount['profileVisibility'];
  accountRole: AccountRole;
  isFounder: boolean;
  // Verified player title; drives the title badge (flair) on the public
  // profile and user card. NULL = untitled.
  title: PlayerTitle | null;
  // Self-chosen cosmetic icon key (122). Distinct from `title`, which is
  // earned and verified: flair is decoration the account picks for itself and
  // carries no claim about the player.
  flair: FlairKey | null;
  // Set while a donation is active; drives the cosmetic Patron badge on the
  // public profile. NULL = not a patron.
  patronSince: Date | null;
  createdAt: Date;
};

export type ProfileBucketRating = {
  variant: RatingVariant;
  timeClass: RatingTimeClass;
  eloRating: number | null;
  // Count of rated games only. user_ratings.games_played is incremented per
  // rated game; casual games are not counted here. Activity in casual buckets
  // is reflected by the row existing (see UserProfile.ratings filtering).
  ratedGamesPlayed: number;
  // Count of all completed games (rated + casual). Used to decide whether
  // a row should appear for a variant; not surfaced as a number in the UI.
  totalGamesPlayed: number;
  // Rating not yet settled (RD above threshold). Client shows a "?"; RD itself
  // is intentionally not exposed (confusing to players).
  provisional: boolean;
};

// One variant's puzzle rating (Glicko-2 pool, schema in migration 073). Shown on
// the profile alongside game ratings. Only variants the user has attempted appear.
export type ProfilePuzzleRating = {
  // The puzzle variant's GameSpecId (e.g. 'xiangqi', 'fortress-xiangqi', 'jungle').
  variant: string;
  rating: number;
  provisional: boolean;
  solved: number;
  attempts: number;
};

// Activity is separate from rating pools: casual-only variants cannot become
// ladder or champion candidates just because their games appear on profiles.
// Empty since Fanfanqi got its pool (2026-12-12); the next public casual-only
// variant names its spec id here.
export type ProfileActivitySpecId = never;

export type ProfileVariantActivity = {
  variant: ProfileActivitySpecId;
  totalGamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
};

// The casual-only variants a profile counts as activity rows; none today. A
// variant here has no rating pool, so it reaches no ladder or crown through
// this list. Chinese checkers (#1232) and Fanfanqi (2026-12-12) left it when
// they got rating pools: their games, casual ones included, count on the
// rating rail (RATING_POOL_FROM_GAME_SQL), which keeps a pool off every
// profile while its spec is hidden (isPublicRatingPool).
export const PROFILE_ACTIVITY_SPEC_IDS: readonly ProfileActivitySpecId[] = [];

export function isProfileActivitySpecId(value: unknown): value is ProfileActivitySpecId {
  return PROFILE_ACTIVITY_SPEC_IDS.some((id) => id === value);
}

export function profileActivitySpecIds(
  isPublic: (id: ProfileActivitySpecId) => boolean = isPublicGameSpec,
): ProfileActivitySpecId[] {
  return PROFILE_ACTIVITY_SPEC_IDS.filter((id) => isPublic(id));
}

export type ProfilePuzzleModes = {
  storm: { best: number; runs: number };
  streak: { best: number; runs: number };
};

export type UserProfile = {
  user: PublicProfileUser;
  ratings: ProfileBucketRating[];
  activity: ProfileVariantActivity[];
  // Per-variant puzzle ratings (empty when the user has attempted no puzzles).
  puzzleRatings: ProfilePuzzleRating[];
  // Consecutive days with a puzzle solved, on the calendar of the time zone the
  // caller passed (the viewer's browser; exact for your own profile, a close
  // read for anyone else's).
  puzzleStreak: { current: number; best: number };
  // Puzzle Storm and Puzzle Streak bests, with the runs that had at least one
  // answer (a run opened and left untouched does not count). Zeros when the
  // user has never played the mode.
  puzzleModes: ProfilePuzzleModes;
  // Earned achievements, oldest first (persistence-achievements.ts).
  achievements: UserAchievement[];
  // Public studies and visible forum posts, for everyone including the owner.
  studiesCount: number;
  forumPostsCount: number;
  // First page of games (newest first). Older pages load via getUserGamesPage.
  games: ProfileGameRecord[];
  // Total completed games visible to the viewer, so the client can show an
  // accurate count and decide whether to offer "Load more".
  gamesTotal: number;
  // What each cell of the Games tab's counts row lists, for this viewer.
  gameCounts: ProfileGameCounts;
};

/** How many games each of the Games tab's filters lists (#1383). `all` is the
 *  list with none of them on; the rest are subsets, and they overlap. */
export type ProfileGameCounts = {
  all: number;
  wins: number;
  losses: number;
  draws: number;
  rated: number;
  withPlayers: number;
  withBots: number;
};

export type ProfileRatingHistoryPoint = {
  roomId: string;
  endedAt: Date;
  ratingBefore: number;
  ratingAfter: number;
};

export type ProfileRatingHistory = {
  variant: RatingVariant;
  timeClass: RatingTimeClass;
  points: ProfileRatingHistoryPoint[];
};

export async function updateUserProfile(
  userId: string,
  updates:
    | { handle: string; displayName: string; usernamePromptHandled?: boolean }
    | { usernamePromptHandled: true },
  at: Date,
): Promise<UpdateUserProfileResult> {
  const handleCooldownMs = 30 * 24 * 60 * 60 * 1000;
  const handleReservationMs = 90 * 24 * 60 * 60 * 1000;
  try {
    return await withTransaction(async (client) => {
      const { rows } = await client.query<UserRow>(
        `SELECT ${USER_COLUMNS}
       FROM users
       WHERE id = $1
       FOR UPDATE`,
        [userId],
      );
      const current = rows[0] ? userFromRow(rows[0]) : null;
      if (!current) throw new Error(`missing user ${userId}`);

      // Dismissal keeps the identity loaded under this lock, even if another
      // tab changed it after the route resolved the account session.
      const nextHandle = 'handle' in updates ? updates.handle : current.handle;
      const nextDisplayName = 'displayName' in updates ? updates.displayName : current.displayName;
      const handleChanged = nextHandle !== current.handle;
      const displayNameChanged = nextDisplayName !== current.displayName;

      if (handleChanged) {
        if (
          current.handleChangedAt &&
          at.getTime() - current.handleChangedAt.getTime() < handleCooldownMs
        ) {
          return {
            ok: false,
            error: 'handle_change_cooldown',
            availableAt: new Date(current.handleChangedAt.getTime() + handleCooldownMs),
          };
        }
        const { rows: conflicts } = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
           SELECT 1 FROM users WHERE lower(handle) = lower($1) AND id <> $2
           UNION ALL
           SELECT 1 FROM user_handle_reservations
           WHERE lower(handle) = lower($1)
             AND user_id <> $2
             AND expires_at > $3
         ) AS exists`,
          [nextHandle, userId, at],
        );
        if (conflicts[0]?.exists) {
          return { ok: false, error: 'handle_taken' };
        }
        await client.query(
          `INSERT INTO user_handle_reservations (handle, user_id, reserved_at, expires_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (handle) DO UPDATE
         SET user_id = EXCLUDED.user_id,
             reserved_at = EXCLUDED.reserved_at,
             expires_at = EXCLUDED.expires_at`,
          [current.handle, userId, at, new Date(at.getTime() + handleReservationMs)],
        );
      }

      const { rows: updatedRows } = await client.query<UserRow>(
        `UPDATE users
       SET handle = $2,
           handle_changed_at = CASE WHEN $4 THEN $6 ELSE handle_changed_at END,
           display_name = $3,
           display_name_changed_at = CASE WHEN $5 THEN $6 ELSE display_name_changed_at END,
           username_prompt_dismissed_at = CASE WHEN $7 THEN COALESCE(username_prompt_dismissed_at, $6) ELSE username_prompt_dismissed_at END,
           updated_at = $6
       WHERE id = $1
       RETURNING ${USER_COLUMNS}`,
        [
          userId,
          nextHandle,
          nextDisplayName,
          handleChanged,
          displayNameChanged,
          at,
          updates.usernamePromptHandled === true,
        ],
      );
      return { ok: true, user: userFromRow(updatedRows[0]!) };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, error: 'handle_taken' };
    throw err;
  }
}

export async function updateUserPublicProfileDetails(
  userId: string,
  details: { bio: string; location: string; profileLinks: string[]; flair: FlairKey | null },
  at: Date,
): Promise<UserAccount | null> {
  const { rows } = await getPool().query<UserRow>(
    `UPDATE users
     SET bio = $2,
         location = $3,
         profile_links = $4,
         flair = $5,
         updated_at = $6
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [userId, details.bio, details.location, details.profileLinks, details.flair, at],
  );
  return rows[0] ? userFromRow(rows[0]) : null;
}

/** Set one display preference key; the others in the JSON are kept. */
export async function updateUserDisplayPreference<K extends keyof AccountDisplayPreferences>(
  userId: string,
  key: K,
  value: NonNullable<AccountDisplayPreferences[K]>,
  at: Date,
): Promise<UserAccount | null> {
  const { rows } = await getPool().query<UserRow>(
    `UPDATE users
     SET display_preferences = jsonb_set(
           display_preferences,
           ARRAY[$2::text],
           to_jsonb($3::text),
           true
         ),
         updated_at = $4
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [userId, key, value, at],
  );
  return rows[0] ? userFromRow(rows[0]) : null;
}

export async function updateUserAccountPreference(
  userId: string,
  key: AccountPreferenceKey,
  value: string | boolean,
  at: Date,
): Promise<UserAccount | null> {
  const { rows } = await getPool().query<UserRow>(
    `UPDATE users
     SET account_preferences = jsonb_set(
           account_preferences,
           ARRAY[$2::text],
           $3::jsonb,
           true
         ),
         updated_at = $4
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [userId, key, JSON.stringify(value), at],
  );
  return rows[0] ? userFromRow(rows[0]) : null;
}

export async function updateUserLocale(
  userId: string,
  locale: AccountLocale | null,
  at: Date,
): Promise<UserAccount | null> {
  const { rows } = await getPool().query<UserRow>(
    `UPDATE users
     SET locale = $2,
         updated_at = $3
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [userId, locale, at],
  );
  return rows[0] ? userFromRow(rows[0]) : null;
}

export async function updateUserProfileVisibility(
  userId: string,
  profileVisibility: ProfileVisibility,
  at: Date,
): Promise<UserAccount | null> {
  const { rows } = await getPool().query<UserRow>(
    `UPDATE users
     SET profile_visibility = $2,
         updated_at = $3
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [userId, profileVisibility, at],
  );
  return rows[0] ? userFromRow(rows[0]) : null;
}

export async function updateUserDmPolicy(
  userId: string,
  dmPolicy: DmPolicy,
  at: Date,
): Promise<UserAccount | null> {
  const { rows } = await getPool().query<UserRow>(
    `UPDATE users
     SET dm_policy = $2,
         updated_at = $3
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [userId, dmPolicy, at],
  );
  return rows[0] ? userFromRow(rows[0]) : null;
}

// The inbox send guard's read: the target's policy by id, defaulting closed
// to 'never' if the row vanished mid-request.
export async function getUserDmPolicy(userId: string): Promise<DmPolicy> {
  const { rows } = await getPool().query<{ dm_policy: DmPolicy }>(
    `SELECT dm_policy FROM users WHERE id = $1 LIMIT 1`,
    [userId],
  );
  return rows[0]?.dm_policy ?? 'never';
}

// Default page size for the profile games list. The first page ships with the
// profile payload; the rest load lazily via getUserGamesPage.
const PROFILE_GAMES_PAGE = 15;

// Resolve a public profile user by handle (case-insensitive). Null when the
// handle doesn't exist.
export async function loadProfileUser(handle: string): Promise<UserAccount | null> {
  const { rows } = await getPool().query<UserRow>(
    `SELECT ${USER_COLUMNS}
     FROM users
     WHERE lower(handle) = lower($1)
     LIMIT 1`,
    [handle],
  );
  return rows[0] ? userFromRow(rows[0]) : null;
}

// Build the visibility filter for a profile's game queries. A viewer sees their
// own private games; everyone else is restricted to non-private rows.
export function profileVisibilityClause(isViewer: boolean): string {
  return isViewer
    ? ''
    : `AND games.visibility <> 'private'
       AND game_participants.visibility <> 'private'`;
}

export type ProfileGameResultFilter = 'win' | 'loss' | 'draw';

export const PROFILE_GAME_RESULT_FILTERS: readonly ProfileGameResultFilter[] = [
  'win',
  'loss',
  'draw',
];

export function isProfileGameResultFilter(value: unknown): value is ProfileGameResultFilter {
  return (PROFILE_GAME_RESULT_FILTERS as readonly unknown[]).includes(value);
}

/** Who sat across the board: people (accounts and guests) or a bot. */
export type ProfileGameOpponentKind = 'players' | 'bots';

export const PROFILE_GAME_OPPONENT_KINDS: readonly ProfileGameOpponentKind[] = ['players', 'bots'];

export function isProfileGameOpponentKind(value: unknown): value is ProfileGameOpponentKind {
  return (PROFILE_GAME_OPPONENT_KINDS as readonly unknown[]).includes(value);
}

/** The profile Games list's filters, every one optional and ANDed together. */
export type ProfileGameFilters = {
  /** Server-only authorization, never read from query parameters. */
  includeFFQ?: boolean;
  /** Server-only: the Chinese checkers flag is on (#1232). Lists the profile
   *  owner's own games, and only when the viewer is that owner. */
  ownChineseCheckers?: boolean;
  /** Rating pool (the rail's variant), legacy variant strings included. */
  ratingVariant?: RatingVariant | null;
  /** Casual-only activity, independent of the rating-pool vocabulary. */
  activityVariant?: ProfileVariantActivity['variant'] | null;
  /** Win, loss or draw from the profile owner's seat. */
  result?: ProfileGameResultFilter | null;
  /** Rated games only. */
  ratedOnly?: boolean;
  /** Games against people, or games against a bot. */
  opponentKind?: ProfileGameOpponentKind | null;
  /** The other seat's handle, case-insensitive, exact. */
  opponent?: string | null;
  /** First calendar day (YYYY-MM-DD, inclusive) the game ended on, in `timeZone`. */
  endedOnOrAfterDay?: string | null;
  /** Last calendar day (YYYY-MM-DD, inclusive) the game ended on, in `timeZone`. */
  endedOnOrBeforeDay?: string | null;
  /** IANA zone the two days are read in (resolveTimeZone); UTC when unset. */
  timeZone?: string | null;
};

// Win/loss from the owner's seat, IN SQL, mirroring the row's own tone
// (profileResultTone in apps/web/src/profile-ui.ts): a red seat wins on
// red-wins, a black seat on black-wins, a blue seat (Chinese checkers) on
// blue-wins, an east or west seat (Xiangqi Mahjong) on its own east-wins or
// west-wins, any other seat on white-wins, and every non-draw that is not a
// win is a loss. If the two disagreed, "Wins" would list
// a row painted as a loss.
export const OWNER_WON_SQL = seatWonGame('game_participants', 'games');

const BOT_OPPONENT_SQL = `(games.mode = 'pve' OR EXISTS (
         SELECT 1 FROM game_participants bot_opponent
         WHERE bot_opponent.game_id = games.room_id AND ${botSeat('bot_opponent')}
       ))`;

// One predicate per cell of the counts row. The list filters and the counts
// both read this table, so a cell can never promise games its list lacks.
// An import or a game against yourself (mode 'manual', 'imported') is neither a
// game with a player nor one with a bot; it is counted under `all` only.
const GAME_CELL_SQL = {
  wins: OWNER_WON_SQL,
  losses: `(games.result IS DISTINCT FROM 'draw' AND NOT ${OWNER_WON_SQL})`,
  draws: `games.result = 'draw'`,
  rated: `(games.mode = 'pvp' AND COALESCE(games.rated, false))`,
  withPlayers: `(games.mode = 'pvp' AND NOT ${BOT_OPPONENT_SQL})`,
  withBots: BOT_OPPONENT_SQL,
} as const satisfies Record<Exclude<keyof ProfileGameCounts, 'all'>, string>;

const RESULT_CELL: Record<ProfileGameResultFilter, keyof typeof GAME_CELL_SQL> = {
  win: 'wins',
  loss: 'losses',
  draw: 'draws',
};

// The opponent filter matches a handle only where the game row would link one:
// a signed-in seat whose account is open and not private (the same join
// loadGameParticipants uses). Matching a private account's handle would let
// anyone probe who a private player has played.
function opponentFilterSql(param: string): string {
  return `AND EXISTS (
       SELECT 1 FROM game_participants opponent_seat
       JOIN users opponent_user ON opponent_user.id = opponent_seat.subject_id
       WHERE opponent_seat.game_id = games.room_id
         AND opponent_seat.subject_type = 'user'
         AND opponent_seat.subject_id <> game_participants.subject_id
         AND opponent_user.closed_at IS NULL
         AND opponent_user.profile_visibility <> 'private'
         AND lower(opponent_user.handle) = lower(${param})
     )`;
}

// Filters only server callers set, never the profile route's query string.
type UserGamesQueryFilters = ProfileGameFilters & {
  /** Days-per-move games only (the /correspondence "Recently finished" list). */
  correspondenceOnly?: boolean;
  /** Games that ended strictly after this instant. */
  endedAfter?: Date | null;
};

// A correspondence game, from the room-created event (seq 0), the durable home
// of the time control: the same test the homepage showcase uses
// (NOT_CORRESPONDENCE_SQL in persistence-games.ts). Read from the event rather
// than games.initial_ms so a compressed dev allowance still counts.
const CORRESPONDENCE_GAME_SQL = `AND EXISTS (
         SELECT 1 FROM events rc
         WHERE rc.room_id = games.room_id AND rc.seq = 0
           AND rc.payload->'timeControl' ? 'daysPerMove'
       )`;

// WHERE fragments and their parameters for a filter set. `firstParam` is the
// next free $n in the caller's query.
function profileGameFilterSql(
  filters: UserGamesQueryFilters,
  firstParam: number,
): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.ratingVariant) {
    params.push(filters.ratingVariant);
    clauses.push(
      `AND ${RATED_POOL_VARIANTS_SQL} AND ${RATING_POOL_FROM_GAME_SQL} = $${firstParam + params.length - 1}`,
    );
  }
  if (filters.activityVariant) {
    params.push(filters.activityVariant);
    clauses.push(`AND games.variant = $${firstParam + params.length - 1}`);
  }
  if (filters.result) clauses.push(`AND ${GAME_CELL_SQL[RESULT_CELL[filters.result]]}`);
  if (filters.ratedOnly) clauses.push(`AND ${GAME_CELL_SQL.rated}`);
  if (filters.opponentKind) {
    const cell = filters.opponentKind === 'bots' ? 'withBots' : 'withPlayers';
    clauses.push(`AND ${GAME_CELL_SQL[cell]}`);
  }
  if (filters.opponent) {
    params.push(filters.opponent);
    clauses.push(opponentFilterSql(`$${firstParam + params.length - 1}`));
  }
  if (filters.correspondenceOnly) clauses.push(CORRESPONDENCE_GAME_SQL);
  if (filters.endedAfter) {
    params.push(filters.endedAfter);
    clauses.push(`AND games.ended_at > $${firstParam + params.length - 1}`);
  }
  // Calendar-day bounds (#1366). Each side is one constant instant (local
  // midnight of the first day, or of the day after the last one), so the test
  // stays a plain range on games.ended_at, DST included.
  if (filters.endedOnOrAfterDay || filters.endedOnOrBeforeDay) {
    params.push(filters.timeZone || 'UTC');
    const zone = `$${firstParam + params.length - 1}::text`;
    if (filters.endedOnOrAfterDay) {
      params.push(filters.endedOnOrAfterDay);
      const day = `$${firstParam + params.length - 1}::date`;
      clauses.push(`AND games.ended_at >= (${day})::timestamp AT TIME ZONE ${zone}`);
    }
    if (filters.endedOnOrBeforeDay) {
      params.push(filters.endedOnOrBeforeDay);
      const day = `$${firstParam + params.length - 1}::date`;
      clauses.push(`AND games.ended_at < (${day} + 1)::timestamp AT TIME ZONE ${zone}`);
    }
  }
  return { sql: clauses.join('\n       '), params };
}

/**
 * The hidden playtest specs a profile Games list may show: FFQ banqi to its
 * insiders, and a player's own Chinese checkers games to that player while the
 * flag is on (#1232). Each lift is its own: an FFQ insider reading someone
 * else's profile still gets no Chinese checkers game. Exported for the route's
 * in-memory filter (markUnavailableGames), which must agree.
 */
export function profileListedHiddenSpecs(
  filters: Pick<ProfileGameFilters, 'includeFFQ' | 'ownChineseCheckers'>,
  isViewer: boolean,
): string[] {
  const lifted: string[] = [];
  if (filters.includeFFQ) lifted.push(FFQ_BANQI_SPEC_ID);
  if (filters.ownChineseCheckers && isViewer) lifted.push(CHINESE_CHECKERS_SPEC_ID);
  return lifted;
}

// The FROM and WHERE every read of a profile's Games list shares: the owner's
// completed games ($1), less the hidden playtests and private games this viewer
// may not see. The list and the counts row both start here.
function listedGamesSql(filters: UserGamesQueryFilters, isViewer: boolean): string {
  return `FROM game_participants
     JOIN games ON games.room_id = game_participants.game_id
     WHERE game_participants.subject_type = 'user'
       AND game_participants.subject_id = $1
       AND games.status = 'completed'
       AND ${notHiddenPlaytestGame('games', profileListedHiddenSpecs(filters, isViewer))}
       ${profileVisibilityClause(isViewer)}`;
}

// The counts row above the Games list. Every scope filter (variant, opponent,
// dates) narrows it; the cells' own filters never do, so the row stays put
// while a reader clicks through it.
async function queryUserGameCounts(
  userId: string,
  isViewer: boolean,
  filters: UserGamesQueryFilters = {},
): Promise<ProfileGameCounts> {
  const scope = { ...filters, result: null, ratedOnly: false, opponentKind: null };
  const filterSql = profileGameFilterSql(scope, 2);
  const cells = Object.entries(GAME_CELL_SQL)
    .map(([cell, predicate]) => `COUNT(*) FILTER (WHERE ${predicate})::int AS "${cell}"`)
    .join(',\n            ');
  const { rows } = await getPool().query<ProfileGameCounts>(
    `SELECT COUNT(*)::int AS "all",
            ${cells}
     ${listedGamesSql(scope, isViewer)}
       ${filterSql.sql}`,
    [userId, ...filterSql.params],
  );
  return rows[0] ?? { all: 0, wins: 0, losses: 0, draws: 0, rated: 0, withPlayers: 0, withBots: 0 };
}

// One page of a user's completed games, newest first. total_count is a window
// aggregate (COUNT(*) OVER()) so the caller learns the full match count in the
// same round-trip, before the cursor is applied, for the Games tab count.
async function queryUserGames(
  userId: string,
  isViewer: boolean,
  offset: number,
  limit: number,
  // Rating pool, result and opponent. The pool is compared against the stored
  // spec ids AND their legacy spellings, so a pool's older rows ('fog') are not
  // silently dropped from its own history.
  filters: UserGamesQueryFilters = {},
  before: GamePageCursor | null = null,
): Promise<{ games: ProfileGameRecord[]; total: number }> {
  const filterSql = profileGameFilterSql(filters, 4);
  const cursorParam = 4 + filterSql.params.length;
  const { rows } = await getPool().query<{
    room_id: string;
    player_color: GameParticipantColor;
    variant: string;
    mode: GameMode;
    result: string;
    termination: string;
    ply_count: number;
    started_at: Date;
    ended_at: Date;
    white_name: string | null;
    black_name: string | null;
    corpus_id: string | null;
    initial_ms: number | null;
    increment_ms: number | null;
    rated: boolean;
    visibility: GameVisibility;
    total_count: string;
  }>(
    `WITH matching_games AS (
     SELECT games.room_id, game_participants.color AS player_color,
            games.variant, games.mode, games.result, games.termination,
            games.ply_count, games.started_at, games.ended_at,
            games.white_name, games.black_name, games.corpus_id,
            games.initial_ms, games.increment_ms,
            COALESCE(games.rated, false) AS rated, games.visibility,
            COUNT(*) OVER() AS total_count
     ${listedGamesSql(filters, isViewer)}
       ${filterSql.sql}
     )
     SELECT * FROM matching_games
     WHERE ($${cursorParam}::timestamptz IS NULL
       OR (ended_at, room_id) < ($${cursorParam}::timestamptz, $${cursorParam + 1}::text))
     ORDER BY ended_at DESC, room_id DESC
     LIMIT $2 OFFSET $3`,
    // COUNT(*) OVER() sits inside the same WHERE, so `total` is the FILTERED
    // total for the Games tab. The outer cursor only narrows the returned rows.
    [
      userId,
      limit,
      before ? 0 : offset,
      ...filterSql.params,
      before?.endedAt ?? null,
      before?.roomId ?? null,
    ],
  );
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0;
  const games = rows.map(
    (row): ProfileGameRecord => ({
      roomId: row.room_id,
      playerColor: row.player_color,
      variant: row.variant,
      mode: row.mode,
      result: row.result as GameResult,
      termination: row.termination as GameTermination,
      plyCount: row.ply_count,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      whiteName: row.white_name,
      blackName: row.black_name,
      corpusId: row.corpus_id,
      initialMs: row.initial_ms,
      incrementMs: row.increment_ms,
      rated: row.rated,
      visibility: row.visibility,
      participants: [],
    }),
  );
  return { games: await attachGameParticipants(games), total };
}

// The player's own correspondence games that ended after `since`, newest
// first: the /correspondence page's "Recently finished" list. Same query and
// row shape as the profile Games list, read as the owner (their private games
// included, as on their own profile).
export async function listRecentFinishedCorrespondenceGames(
  userId: string,
  options: { since: Date; limit: number },
): Promise<ProfileGameRecord[]> {
  const { games } = await queryUserGames(userId, true, 0, options.limit, {
    correspondenceOnly: true,
    endedAfter: options.since,
  });
  return games;
}

export type RecentOpponent = { handle: string; displayName: string };

// The accounts the player most recently finished a game with, newest first:
// the /correspondence "Recent opponents" row (#1058). Accounts only: a seat
// that is not a signed-in user (a guest, a bot) never appears, nor the player's
// own account, nor an account that is closed or private, so nothing here is
// more than the handle a finished game row already links. Every completed game
// counts, live or correspondence, since the row offers a new correspondence
// challenge to anyone the player has played.
export async function listRecentOpponents(
  userId: string,
  options: { limit: number },
): Promise<RecentOpponent[]> {
  const { rows } = await getPool().query<{ handle: string; display_name: string }>(
    `SELECT opponent.handle, opponent.display_name, max(games.ended_at) AS last_played
     FROM game_participants me
     JOIN games ON games.room_id = me.game_id
     JOIN game_participants them
       ON them.game_id = games.room_id
      AND them.subject_type = 'user'
      AND them.subject_id <> me.subject_id
     JOIN users opponent ON opponent.id = them.subject_id
     WHERE me.subject_type = 'user'
       AND me.subject_id = $1
       AND games.status = 'completed'
       AND ${notHiddenPlaytestGame()}
       AND opponent.closed_at IS NULL
       AND opponent.profile_visibility <> 'private'
     GROUP BY opponent.id, opponent.handle, opponent.display_name
     ORDER BY last_played DESC, opponent.handle
     LIMIT $2`,
    [userId, options.limit],
  );
  return rows.map((row) => ({ handle: row.handle, displayName: row.display_name || row.handle }));
}

// First page of a profile: identity, bucketed ratings, and the newest games.
// Older game pages load lazily via getUserGamesPage.
export async function getUserProfileByHandle(
  handle: string,
  viewerUserId: string | null,
  options: { timeZone?: string | null; includeFFQ?: boolean; ownChineseCheckers?: boolean } = {},
): Promise<UserProfile | null> {
  const user = await loadProfileUser(handle);
  if (!user) return null;

  const isViewer = viewerUserId === user.id;
  if (user.profileVisibility === 'private' && !isViewer) return null;

  const hiddenAccess = {
    includeFFQ: options.includeFFQ,
    ownChineseCheckers: options.ownChineseCheckers,
  };
  const [{ games, total: gamesTotal }, gameCounts] = await Promise.all([
    queryUserGames(user.id, isViewer, 0, PROFILE_GAMES_PAGE, hiddenAccess),
    queryUserGameCounts(user.id, isViewer, hiddenAccess),
  ]);

  const visibilityClause = profileVisibilityClause(isViewer);
  // Every rated time class, not just the default one: each rated live pace has
  // its own ladder, so a player's bullet rating must be reachable from their
  // profile rather than silently existing in the database.
  const { rows: ratingRows } = await getPool().query<{
    variant: RatingVariant;
    time_class: RatingTimeClass;
    elo_rating: number;
    rating_deviation: number;
    games_played: number;
  }>(
    `SELECT variant, time_class, elo_rating, rating_deviation, games_played
     FROM user_ratings
     WHERE user_id = $1
       AND ${publicRatingPoolSql('variant')}`,
    [user.id],
  );
  const ratingsByVariant = new Map<
    RatingVariant,
    Map<RatingTimeClass, { eloRating: number; gamesPlayed: number; ratingDeviation: number }>
  >();
  for (const row of ratingRows) {
    let byClass = ratingsByVariant.get(row.variant);
    if (!byClass) {
      byClass = new Map();
      ratingsByVariant.set(row.variant, byClass);
    }
    byClass.set(row.time_class, {
      eloRating: row.elo_rating,
      gamesPlayed: row.games_played,
      ratingDeviation: row.rating_deviation,
    });
  }

  // Public ratings are one pool per variant. Count all completed visible games
  // in that variant so pre-rated activity still earns a profile row.
  const { rows: variantCountRows } = await getPool().query<{
    variant: RatingVariant;
    games_played: string;
  }>(
    `SELECT
       ${RATING_POOL_FROM_GAME_SQL} AS variant,
       COUNT(*)::text AS games_played
     FROM game_participants
     JOIN games ON games.room_id = game_participants.game_id
     WHERE game_participants.subject_type = 'user'
       AND game_participants.subject_id = $1
       AND games.status = 'completed'
       AND ${notHiddenPlaytestGame()}
       AND ${RATED_POOL_VARIANTS_SQL}
       ${visibilityClause}
     GROUP BY 1`,
    [user.id],
  );
  const variantGameCounts = new Map<RatingVariant, number>();
  for (const row of variantCountRows) {
    variantGameCounts.set(row.variant, Number(row.games_played));
  }

  // One row per rated (variant, time class) the player actually has, plus a
  // single activity row per variant with no rated games at all — that row is
  // what lets casual-only and correspondence play still show up on a profile,
  // and its game count is variant-wide (paces are not comparable, but the
  // "N games played" line was never a per-pace number).
  const variantKeys = new Set<RatingVariant>([
    ...ratingsByVariant.keys(),
    ...variantGameCounts.keys(),
  ]);
  const ratings: ProfileBucketRating[] = [];
  for (const variant of variantKeys) {
    // A private pool (an allowlisted playtest) stays off the public rail, its
    // casual games included, as its ratings already are (publicRatingPoolSql).
    if (!isPublicRatingPool(variant)) continue;
    const totalGames = variantGameCounts.get(variant) ?? 0;
    const byClass = ratingsByVariant.get(variant);
    // visibleRatingTimeClasses: a correspondence rating stays off the profile while
    // rated correspondence is held (MISTBOARD_CORRESPONDENCE_RATED_ENABLED off).
    const ratedClasses = visibleRatingTimeClasses().filter(
      (timeClass) => (byClass?.get(timeClass)?.gamesPlayed ?? 0) > 0,
    );
    if (ratedClasses.length === 0) {
      if (totalGames === 0) continue;
      ratings.push({
        variant,
        timeClass: PUBLIC_RATING_TIME_CLASS,
        eloRating: null,
        ratedGamesPlayed: 0,
        totalGamesPlayed: totalGames,
        provisional: false,
      });
      continue;
    }
    for (const timeClass of ratedClasses) {
      const rating = byClass?.get(timeClass);
      ratings.push({
        variant,
        timeClass,
        eloRating: rating?.eloRating ?? null,
        ratedGamesPlayed: rating?.gamesPlayed ?? 0,
        totalGamesPlayed: totalGames,
        provisional: rating ? rating.ratingDeviation > PROVISIONAL_RD : false,
      });
    }
  }

  const activity: ProfileVariantActivity[] = [];
  const activityVariants = profileActivitySpecIds();
  if (activityVariants.length > 0) {
    const { rows } = await getPool().query<{
      variant: ProfileVariantActivity['variant'];
      games_played: string;
      wins: string;
      draws: string;
      losses: string;
    }>(
      `SELECT games.variant, COUNT(*)::text AS games_played,
         COUNT(*) FILTER (WHERE ${OWNER_WON_SQL})::text AS wins,
         COUNT(*) FILTER (WHERE games.result = 'draw')::text AS draws,
         COUNT(*) FILTER (WHERE games.result IS DISTINCT FROM 'draw'
           AND NOT ${OWNER_WON_SQL})::text AS losses
       FROM game_participants
       JOIN games ON games.room_id = game_participants.game_id
       WHERE game_participants.subject_type = 'user'
         AND game_participants.subject_id = $1
         AND games.status = 'completed'
         AND games.variant = ANY($2::text[])
         ${options.includeFFQ ? '' : `AND ${notHiddenPlaytestGame()}`}
         ${visibilityClause}
       GROUP BY games.variant`,
      [user.id, activityVariants],
    );
    for (const row of rows) {
      activity.push({
        variant: row.variant,
        totalGamesPlayed: Number(row.games_played),
        wins: Number(row.wins),
        draws: Number(row.draws),
        losses: Number(row.losses),
      });
    }
  }

  // Puzzle ratings (separate Glicko-2 pool). Show only variants the user has
  // actually attempted, so an untouched pool never renders a default 1500.
  const { rows: puzzleRatingRows } = await getPool().query<{
    variant: string;
    rating: number;
    rating_deviation: number;
    solved: number;
    attempts: number;
  }>(
    `SELECT variant, rating, rating_deviation, solved, attempts
       FROM user_puzzle_ratings
       WHERE user_id = $1 AND attempts > 0
       ORDER BY attempts DESC`,
    [user.id],
  );
  const puzzleRatings: ProfilePuzzleRating[] = puzzleRatingRows.map((row) => ({
    variant: row.variant,
    rating: Math.round(row.rating),
    provisional: row.rating_deviation > PROVISIONAL_RD,
    solved: row.solved,
    attempts: row.attempts,
  }));

  const [puzzleStreak, puzzleModes, achievements, contributions, champions] = await Promise.all([
    getPuzzleStreak(user.id, { timeZone: options.timeZone }),
    getProfilePuzzleModes(user.id),
    getUserAchievements(user.id),
    getProfileContributionCounts(user.id),
    user.profileVisibility !== 'private' && !user.closedAt
      ? getChampions().then((entries) => championsForUser(entries, user.id, user.handle))
      : [],
  ]);

  return {
    user: {
      handle: user.handle,
      champions,
      displayName: user.displayName,
      bio: user.bio,
      location: user.location,
      profileLinks: user.profileLinks,
      profileVisibility: user.profileVisibility,
      accountRole: user.accountRole,
      isFounder: FOUNDER_USERNAMES.has(user.handle.toLowerCase()),
      title: user.title,
      flair: user.flair,
      patronSince: user.patronSince,
      createdAt: user.createdAt,
    },
    ratings,
    activity,
    puzzleRatings,
    puzzleStreak: { current: puzzleStreak.current, best: puzzleStreak.best },
    puzzleModes,
    achievements,
    ...contributions,
    games,
    gamesTotal,
    gameCounts,
  };
}

// Public studies and visible forum posts, for the profile header's counts.
async function getProfileContributionCounts(
  userId: string,
): Promise<{ studiesCount: number; forumPostsCount: number }> {
  const { rows } = await getPool().query<{ studies: number; posts: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM studies s
         WHERE s.owner_id = $1 AND ${effectivelyPublicStudySql()}${adminOnlyStudyFilter(undefined)}) AS studies,
       (SELECT COUNT(*)::int FROM forum_posts p
         JOIN forum_topics t ON t.id = p.topic_id
         WHERE p.author_account_id = $1 AND p.hidden_at IS NULL AND t.hidden_at IS NULL) AS posts`,
    [userId],
  );
  return { studiesCount: rows[0]?.studies ?? 0, forumPostsCount: rows[0]?.posts ?? 0 };
}

// Storm's best is the all-time max of its per-day bests (what the Storm page
// shows); Streak's is the best run score. A run counts once it has an answer.
async function getProfilePuzzleModes(userId: string): Promise<ProfilePuzzleModes> {
  const { rows } = await getPool().query<{
    storm_best: number | string | null;
    storm_runs: number | string | null;
    streak_best: number | string | null;
    streak_runs: number | string | null;
  }>(
    `SELECT
       (SELECT COALESCE(MAX(score), 0) FROM puzzle_storm_bests WHERE user_id = $1) AS storm_best,
       (SELECT COUNT(*) FROM puzzle_storm_runs
         WHERE user_id = $1
           AND jsonb_array_length(COALESCE(state->'results', '[]'::jsonb)) > 0) AS storm_runs,
       (SELECT COALESCE(MAX((state->>'score')::integer), 0) FROM puzzle_streak_runs
         WHERE user_id = $1) AS streak_best,
       (SELECT COUNT(*) FROM puzzle_streak_runs
         WHERE user_id = $1
           AND jsonb_array_length(COALESCE(state->'results', '[]'::jsonb)) > 0) AS streak_runs`,
    [userId],
  );
  const row = rows[0];
  return {
    storm: { best: Number(row?.storm_best ?? 0), runs: Number(row?.storm_runs ?? 0) },
    streak: { best: Number(row?.streak_best ?? 0), runs: Number(row?.streak_runs ?? 0) },
  };
}

// A page of a user's games for the profile "Load more" pager. Returns null when
// the profile is missing or private to a non-viewer (same gate as the full
// profile), so the endpoint can 404 without leaking existence.
export async function getUserGamesPage(
  handle: string,
  viewerUserId: string | null,
  offset: number,
  limit: number,
  filters: ProfileGameFilters = {},
  before: GamePageCursor | null = null,
): Promise<{
  games: ProfileGameRecord[];
  total: number;
  /** First page only: a later page's row of counts is already on screen. */
  gameCounts?: ProfileGameCounts;
} | null> {
  const user = await loadProfileUser(handle);
  if (!user) return null;
  const isViewer = viewerUserId === user.id;
  if (user.profileVisibility === 'private' && !isViewer) return null;
  const boundedLimit = Math.max(1, Math.min(limit, 50));
  const boundedOffset = Math.max(0, offset);
  if (before || boundedOffset > 0) {
    return queryUserGames(user.id, isViewer, boundedOffset, boundedLimit, filters, before);
  }
  const [page, gameCounts] = await Promise.all([
    queryUserGames(user.id, isViewer, boundedOffset, boundedLimit, filters, before),
    queryUserGameCounts(user.id, isViewer, filters),
  ]);
  return { ...page, gameCounts };
}

export type PublicPuzzleRatingPoint = {
  variant: string;
  createdAt: string;
  ratingBefore: number;
  ratingAfter: number;
  startsSegment: boolean;
};

// Public chart data has an explicit allowlist, independent of the private
// attempt serializer. Missing snapshots break the line, never invent a rating.
export async function getUserPuzzleRatingHistory(
  handle: string,
  viewerUserId: string | null,
): Promise<PublicPuzzleRatingPoint[] | null> {
  const user = await loadProfileUser(handle);
  if (!user || (user.profileVisibility === 'private' && viewerUserId !== user.id)) return null;

  const { rows } = await getPool().query<{
    variant: string;
    created_at: Date;
    user_rating_before: number | null;
    user_rating_after: number | null;
  }>(
    `SELECT variant, created_at, user_rating_before, user_rating_after
     FROM puzzle_attempts
     WHERE user_id = $1 AND rated = TRUE
     ORDER BY created_at ASC, puzzle_id ASC`,
    [user.id],
  );
  const previous = new Map<string, number>();
  const points: PublicPuzzleRatingPoint[] = [];
  for (const row of rows) {
    const before = row.user_rating_before;
    const after = row.user_rating_after;
    if (before === null || after === null || !Number.isFinite(before) || !Number.isFinite(after)) {
      previous.delete(row.variant);
      continue;
    }
    points.push({
      variant: row.variant,
      createdAt: row.created_at.toISOString(),
      ratingBefore: before,
      ratingAfter: after,
      startsSegment: previous.get(row.variant) !== before,
    });
    previous.set(row.variant, after);
  }
  return points;
}

export async function getUserRatingHistory(
  handle: string,
  viewerUserId: string | null,
  variant: RatingVariant,
  timeClass: RatingTimeClass = PUBLIC_RATING_TIME_CLASS,
): Promise<ProfileRatingHistory | null> {
  const user = await loadProfileUser(handle);
  if (!user) return null;
  const isViewer = viewerUserId === user.id;
  if (user.profileVisibility === 'private' && !isViewer) return null;

  const { rows } = await getPool().query<{
    room_id: string;
    variant: string;
    initial_ms: number | null;
    increment_ms: number | null;
    ended_at: Date;
    elo_before: number;
    elo_after: number;
  }>(
    `SELECT games.room_id, games.variant,
            games.initial_ms, games.increment_ms, games.ended_at,
            game_participants.elo_before, game_participants.elo_after
     FROM game_participants
     JOIN games ON games.room_id = game_participants.game_id
     WHERE game_participants.subject_type = 'user'
       AND game_participants.subject_id = $1
       AND games.status = 'completed'
       AND ${notHiddenPlaytestGame()}
       AND games.mode = 'pvp'
       AND COALESCE(games.rated, false) = true
       AND game_participants.elo_before IS NOT NULL
       AND game_participants.elo_after IS NOT NULL
       ${profileVisibilityClause(isViewer)}
     ORDER BY games.ended_at ASC, games.room_id ASC`,
    [user.id],
  );

  const points = rows
    .filter((row) => {
      const bucket = bucketForGame({
        variant: row.variant,
        initialMs: row.initial_ms,
        incrementMs: row.increment_ms,
      });
      return bucket?.variant === variant && bucket.timeClass === timeClass;
    })
    .map(
      (row): ProfileRatingHistoryPoint => ({
        roomId: row.room_id,
        endedAt: row.ended_at,
        ratingBefore: row.elo_before,
        ratingAfter: row.elo_after,
      }),
    );

  return { variant, timeClass, points };
}
