// The profile's Activity tab (#1383): what a player did, one block per day,
// read for whole days rather than summed up from the newest page of games.
//
// Public by construction. Games pass the same gates as the profile's Games tab
// (completed, and for anyone but the player not private on the game or on the
// seat); studies count only once public, forum posts only while visible, and
// follows are not in it at all because who follows whom is not public. A
// private profile answers null to everyone but its owner, like every other
// profile read. No times: a day is the finest thing the payload says.

import { notHiddenPlaytestGame } from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';
import type { GameMode, GameTermination, GameVisibility } from './persistence-game-lifecycle.js';
import {
  attachGameParticipants,
  type GameParticipantColor,
  type ProfileGameRecord,
} from './persistence-games.js';
import {
  loadProfileUser,
  OWNER_WON_SQL,
  profileListedHiddenSpecs,
  profileVisibilityClause,
} from './persistence-profiles.js';
import { adminOnlyStudyFilter, effectivelyPublicStudySql } from './persistence-studies.js';
import type { PlayerTitle } from './persistence-titles.js';
import { resolveTimeZone } from './play-streak.js';
import {
  bucketForGame,
  isPublicRatingPool,
  type RatingTimeClass,
  visibleRatingTimeClasses,
} from './rating-buckets.js';

/** Days of activity in one page; the client asks for the next page by day. */
export const PROFILE_ACTIVITY_DAYS = 8;
/** Games against people named one by one per variant per day; the rest are counted. */
const NAMED_GAMES_PER_VARIANT = 4;

export type ProfileActivityResult = 'win' | 'draw' | 'loss';

export type ProfileActivityRatingChange = { value: number; change: number };

export type ProfileActivityGames = {
  variant: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  /** Rating after the day's last rated game, and the day's change, in that
   *  game's time class; null when the day had no rated game there. */
  rating: (ProfileActivityRatingChange & { timeClass: RatingTimeClass }) | null;
  /** Newest first. */
  versus: {
    result: ProfileActivityResult;
    termination: GameTermination;
    /** Null for a seat nobody can be named for (a guest). */
    name: string | null;
    /** Present only when the opponent's profile is open to the public. */
    handle: string | null;
    title: PlayerTitle | null;
    rating: number | null;
  }[];
  /** Games against people beyond the ones named in `versus`. */
  moreVersus: number;
  bots: { name: string; games: number }[];
};

export type ProfileActivityDay = {
  /** YYYY-MM-DD in the time zone the caller named. */
  day: string;
  games: ProfileActivityGames[];
  puzzles: ({ variant: string; solved: number; failed: number } & {
    rating: ProfileActivityRatingChange | null;
  })[];
  studies: { id: string; name: string }[];
  forumTopics: { id: string; slug: string; title: string; posts: number }[];
};

export type ProfileActivity = {
  days: ProfileActivityDay[];
  /** Pass back as `before` for the next page; null on the last one. */
  nextBefore: string | null;
};

type ActivityGameRow = ProfileGameRecord & { day: string; won: boolean };

export async function getUserProfileActivity(
  handle: string,
  viewerUserId: string | null,
  options: {
    timeZone?: string | null;
    /** YYYY-MM-DD: only days before it. */
    before?: string | null;
    includeFFQ?: boolean;
    ownChineseCheckers?: boolean;
  } = {},
): Promise<ProfileActivity | null> {
  const user = await loadProfileUser(handle);
  if (!user) return null;
  const isViewer = viewerUserId === user.id;
  if (user.profileVisibility === 'private' && !isViewer) return null;

  const timeZone = resolveTimeZone(options.timeZone);
  const gamesSql = `FROM game_participants
     JOIN games ON games.room_id = game_participants.game_id
     WHERE game_participants.subject_type = 'user'
       AND game_participants.subject_id = $1
       AND games.status = 'completed'
       AND games.ended_at IS NOT NULL
       AND ${notHiddenPlaytestGame('games', profileListedHiddenSpecs(options, isViewer))}
       ${profileVisibilityClause(isViewer)}`;
  const puzzlesSql = `FROM puzzle_attempts pa WHERE pa.user_id = $1 AND pa.rated = TRUE`;
  const studiesSql = `FROM studies s
     WHERE s.owner_id = $1 AND ${effectivelyPublicStudySql()}${adminOnlyStudyFilter(undefined)}`;
  // A study made for an article counts on the day it went public, not the day it was written.
  const studyAt = 'COALESCE(s.release_at, s.created_at)';
  const forumSql = `FROM forum_posts p
     JOIN forum_topics t ON t.id = p.topic_id
     WHERE p.author_account_id = $1 AND p.hidden_at IS NULL AND t.hidden_at IS NULL`;
  const localDay = (column: string) => `(${column} AT TIME ZONE $2)::date`;

  // The page's days first, so each read below is one bounded range and a busy
  // week costs no more than its own games.
  const { rows: dayRows } = await getPool().query<{ day: string }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day FROM (
       SELECT ${localDay('games.ended_at')} AS day ${gamesSql}
       UNION SELECT ${localDay('pa.created_at')} ${puzzlesSql}
       UNION SELECT ${localDay(studyAt)} ${studiesSql}
       UNION SELECT ${localDay('p.created_at')} ${forumSql}
     ) active
     WHERE $3::date IS NULL OR day < $3::date
     ORDER BY day DESC
     LIMIT ${PROFILE_ACTIVITY_DAYS + 1}`,
    [user.id, timeZone, options.before ?? null],
  );
  const pageDays = dayRows.slice(0, PROFILE_ACTIVITY_DAYS).map((row) => row.day);
  const newest = pageDays[0];
  const oldest = pageDays.at(-1);
  if (!newest || !oldest) return { days: [], nextBefore: null };

  const params = [user.id, timeZone, oldest, newest];
  // Whole local days as one instant range, DST included (as the Games filter).
  const inPage = (column: string) =>
    `AND ${column} >= ($3::date)::timestamp AT TIME ZONE $2
       AND ${column} < ($4::date + 1)::timestamp AT TIME ZONE $2`;
  const dayText = (column: string) => `to_char(${localDay(column)}, 'YYYY-MM-DD')`;

  const [games, puzzles, studies, forum] = await Promise.all([
    getPool().query<{
      day: string;
      room_id: string;
      player_color: GameParticipantColor;
      variant: string;
      mode: GameMode;
      result: string;
      won: boolean;
      termination: GameTermination;
      started_at: Date;
      ended_at: Date;
      initial_ms: number | null;
      increment_ms: number | null;
      rated: boolean;
      visibility: GameVisibility;
      white_name: string | null;
      black_name: string | null;
    }>(
      `SELECT ${dayText('games.ended_at')} AS day, games.room_id,
              game_participants.color AS player_color, games.variant, games.mode, games.result,
              ${OWNER_WON_SQL} AS won, games.termination, games.started_at, games.ended_at,
              games.initial_ms, games.increment_ms, COALESCE(games.rated, false) AS rated,
              games.visibility, games.white_name, games.black_name
       ${gamesSql} ${inPage('games.ended_at')}
       ORDER BY games.ended_at DESC, games.room_id DESC`,
      params,
    ),
    getPool().query<{
      day: string;
      variant: string;
      solved: boolean;
      user_rating_before: number | null;
      user_rating_after: number | null;
    }>(
      `SELECT ${dayText('pa.created_at')} AS day, pa.variant, pa.solved,
              pa.user_rating_before, pa.user_rating_after
       ${puzzlesSql} ${inPage('pa.created_at')}
       ORDER BY pa.created_at ASC, pa.puzzle_id ASC`,
      params,
    ),
    getPool().query<{ day: string; id: string; name: string }>(
      `SELECT ${dayText(studyAt)} AS day, s.id, s.name
       ${studiesSql} ${inPage(studyAt)}
       ORDER BY ${studyAt} DESC, s.id DESC`,
      params,
    ),
    getPool().query<{ day: string; id: string; slug: string; title: string; posts: number }>(
      `SELECT ${dayText('p.created_at')} AS day, t.id, t.slug, t.title, COUNT(*)::int AS posts
       ${forumSql} ${inPage('p.created_at')}
       GROUP BY 1, t.id, t.slug, t.title
       ORDER BY MAX(p.created_at) DESC`,
      params,
    ),
  ]);

  const gameRecords = (await attachGameParticipants(
    games.rows.map((row) => ({
      day: row.day,
      won: row.won,
      roomId: row.room_id,
      playerColor: row.player_color,
      variant: row.variant,
      mode: row.mode,
      result: row.result,
      termination: row.termination,
      plyCount: 0,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      whiteName: row.white_name,
      blackName: row.black_name,
      corpusId: null,
      initialMs: row.initial_ms,
      incrementMs: row.increment_ms,
      rated: row.rated,
      visibility: row.visibility,
      participants: [],
    })),
  )) as ActivityGameRow[];

  return {
    days: pageDays.map((day) => ({
      day,
      games: gamesByVariant(gameRecords.filter((game) => game.day === day)),
      puzzles: puzzlesByVariant(puzzles.rows.filter((row) => row.day === day)),
      studies: studies.rows.filter((row) => row.day === day).map(({ id, name }) => ({ id, name })),
      forumTopics: forum.rows
        .filter((row) => row.day === day)
        .map(({ id, slug, title, posts }) => ({ id, slug, title, posts })),
    })),
    nextBefore: dayRows.length > PROFILE_ACTIVITY_DAYS ? oldest : null,
  };
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(key(row));
    if (list) list.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

// One entry per variant: the ones with a game against a person first, then by
// how many games.
function gamesByVariant(games: ActivityGameRow[]): ProfileActivityGames[] {
  return [...groupBy(games, (game) => game.variant)]
    .map(([variant, list]) => variantEntry(variant, list))
    .sort(
      (a, b) =>
        Number(b.versus.length > 0) - Number(a.versus.length > 0) ||
        b.games - a.games ||
        a.variant.localeCompare(b.variant),
    );
}

function variantEntry(variant: string, games: ActivityGameRow[]): ProfileActivityGames {
  const versus: ProfileActivityGames['versus'] = [];
  const bots = new Map<string, number>();
  let people = 0;
  for (const game of games) {
    const opponent = game.participants.find((seat) => seat.color !== game.playerColor);
    if (game.mode === 'pve' || opponent?.subjectType === 'bot') {
      const name = opponent?.displayName ?? '';
      if (name) bots.set(name, (bots.get(name) ?? 0) + 1);
      continue;
    }
    people += 1;
    if (versus.length >= NAMED_GAMES_PER_VARIANT) continue;
    // Only a signed-in seat that did not hide itself is named, the same seat the
    // Games list links.
    const named = opponent?.subjectType === 'user' && opponent.visibility !== 'private';
    versus.push({
      result: resultOf(game),
      termination: game.termination as GameTermination,
      name: named ? opponent.displayName : null,
      handle: named ? (opponent.handle ?? null) : null,
      title: named ? (opponent.title ?? null) : null,
      rating: named && opponent.handle ? (opponent.ratingBefore ?? null) : null,
    });
  }
  const count = (result: ProfileActivityResult) =>
    games.filter((game) => resultOf(game) === result).length;
  return {
    variant,
    games: games.length,
    wins: count('win'),
    draws: count('draw'),
    losses: count('loss'),
    rating: dayRating(games),
    versus,
    moreVersus: people - versus.length,
    bots: [...bots].map(([name, games]) => ({ name, games })).sort((a, b) => b.games - a.games),
  };
}

function resultOf(game: ActivityGameRow): ProfileActivityResult {
  return game.result === 'draw' ? 'draw' : game.won ? 'win' : 'loss';
}

// The same rated games the profile's rating chart plots (getUserRatingHistory):
// a private pool or a held-back time class shows no number here either.
function dayRating(games: ActivityGameRow[]): ProfileActivityGames['rating'] {
  const visible = visibleRatingTimeClasses();
  const points = games.flatMap((game) => {
    if (game.mode !== 'pvp' || !game.rated) return [];
    const seat = game.participants.find((entry) => entry.color === game.playerColor);
    if (seat?.ratingBefore == null || seat.ratingAfter == null) return [];
    const bucket = bucketForGame(game);
    if (!bucket || !isPublicRatingPool(bucket.variant) || !visible.includes(bucket.timeClass)) {
      return [];
    }
    return [{ timeClass: bucket.timeClass, before: seat.ratingBefore, after: seat.ratingAfter }];
  });
  const last = points[0];
  if (!last) return null;
  const first = points.filter((point) => point.timeClass === last.timeClass).at(-1) ?? last;
  return { timeClass: last.timeClass, value: last.after, change: last.after - first.before };
}

function puzzlesByVariant(
  rows: {
    variant: string;
    solved: boolean;
    user_rating_before: number | null;
    user_rating_after: number | null;
  }[],
): ProfileActivityDay['puzzles'] {
  return [...groupBy(rows, (row) => row.variant)]
    .map(([variant, list]) => {
      const before = list.find((row) => row.user_rating_before !== null)?.user_rating_before;
      const after = list.filter((row) => row.user_rating_after !== null).at(-1)?.user_rating_after;
      const rating =
        before == null || after == null
          ? null
          : { value: Math.round(after), change: Math.round(after) - Math.round(before) };
      const solved = list.filter((row) => row.solved).length;
      return { variant, solved, failed: list.length - solved, rating };
    })
    .sort((a, b) => b.solved + b.failed - (a.solved + a.failed));
}
