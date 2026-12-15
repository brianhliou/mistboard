// Friends surface reads (#1427): the viewer's record against each account they
// follow, the accounts they played lately and do not follow, and flair for the
// online rows. Self-only like every relations read: each query is keyed on the
// signed-in viewer, and user ids stay server-side.
//
// Which games count: playedHumanGame (persistence-counted-games.ts), the
// module's "counts toward one account's own record" filter (completed, both
// sides moved, variant still live), narrowed to games between two accounts
// (mode 'pvp', both seats subject_type 'user') and with hidden playtests out
// (notHiddenPlaytestGame), so a record never names a game the viewer could
// not list. Not the aggregate countedPvpGame: a personal record has no launch
// date and keeps a stats-excluded account's own games.

import type { FlairKey } from './flair.js';
import { linkableIdentitySql } from './persistence-correspondence-seeks.js';
import {
  notHiddenPlaytestGame,
  playedHumanGame,
  seatWonGame,
} from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';
import type { PlayerTitle } from './persistence-titles.js';

export type HeadToHeadRecord = {
  wins: number;
  draws: number;
  losses: number;
  lastGameAt: Date;
};

export const RECENT_OPPONENT_DAYS = 30;

// Two-account games the viewer finished, as a FROM + WHERE fragment over the
// viewer's seat `me`, the other account's seat `them` and games `g`. $1 is the
// viewer id. Callers pass only static SQL.
function sharedGamesSql(opts: { themFilter?: string; join?: string } = {}): string {
  return `FROM game_participants me
     JOIN games g ON g.room_id = me.game_id
     JOIN game_participants them
       ON them.game_id = g.room_id
      AND them.subject_type = 'user'
      AND them.subject_id <> me.subject_id
      ${opts.themFilter ?? ''}
     ${opts.join ?? ''}
     WHERE me.subject_type = 'user'
       AND me.subject_id = $1
       AND g.mode = 'pvp'
       AND ${playedHumanGame('g')}
       AND ${notHiddenPlaytestGame('g')}`;
}

// The viewer's wins, draws and losses against each of `opponentIds`, with the
// date of their last game together. One query; accounts never played are
// absent from the map. A win is the viewer's seat winning, a loss the
// opponent's; a game a third seat won counts toward neither, only the date.
export async function headToHeadRecords(
  viewerId: string,
  opponentIds: readonly string[],
): Promise<Map<string, HeadToHeadRecord>> {
  if (opponentIds.length === 0) return new Map();
  const { rows } = await getPool().query<{
    opponent_id: string;
    wins: number;
    draws: number;
    losses: number;
    last_game_at: Date;
  }>(
    `SELECT them.subject_id AS opponent_id,
            count(*) FILTER (WHERE ${seatWonGame('me', 'g')})::int AS wins,
            count(*) FILTER (WHERE g.result = 'draw')::int AS draws,
            count(*) FILTER (WHERE ${seatWonGame('them', 'g')})::int AS losses,
            max(g.ended_at) AS last_game_at
     ${sharedGamesSql({ themFilter: 'AND them.subject_id = ANY($2::text[])' })}
     GROUP BY them.subject_id`,
    [viewerId, [...opponentIds]],
  );
  return new Map(
    rows.map((row) => [
      row.opponent_id,
      {
        wins: row.wins,
        draws: row.draws,
        losses: row.losses,
        lastGameAt: row.last_game_at,
      },
    ]),
  );
}

export type RecentUnfollowedOpponent = {
  handle: string;
  displayName: string;
  title: PlayerTitle | null;
  flair: FlairKey | null;
  games: number;
  lastGameAt: Date;
};

// Accounts the viewer finished a game with in the last RECENT_OPPONENT_DAYS
// and does not follow, newest first. Left out: closed and private profiles
// (as on the /correspondence recent-opponents row), anyone the viewer blocked,
// and anyone who blocked the viewer (a Follow there would silently no-op).
export async function listRecentUnfollowedOpponents(
  viewerId: string,
  options: { now: Date; limit: number },
): Promise<RecentUnfollowedOpponent[]> {
  const since = new Date(options.now.getTime() - RECENT_OPPONENT_DAYS * 24 * 60 * 60 * 1000);
  const { rows } = await getPool().query<{
    handle: string;
    display_name: string;
    title: PlayerTitle | null;
    flair: FlairKey | null;
    games: number;
    last_game_at: Date;
  }>(
    `SELECT opponent.handle, opponent.display_name, opponent.title,
            ${linkableIdentitySql('opponent', 'flair')} AS flair,
            count(*)::int AS games, max(g.ended_at) AS last_game_at
     ${sharedGamesSql({ join: 'JOIN users opponent ON opponent.id = them.subject_id' })}
       AND opponent.closed_at IS NULL
       AND opponent.profile_visibility <> 'private'
       AND g.ended_at >= $2
       AND NOT EXISTS (
         SELECT 1 FROM user_relations r
         WHERE (r.actor_id = $1 AND r.target_id = them.subject_id)
            OR (r.actor_id = them.subject_id AND r.target_id = $1 AND r.relation = 'block')
       )
     GROUP BY opponent.id, opponent.handle, opponent.display_name, opponent.title, opponent.flair,
              opponent.closed_at, opponent.profile_visibility
     ORDER BY last_game_at DESC, opponent.handle
     LIMIT $3`,
    [viewerId, since, options.limit],
  );
  return rows.map((row) => ({
    handle: row.handle,
    displayName: row.display_name || row.handle,
    title: row.title,
    flair: row.flair ?? null,
    games: row.games,
    lastGameAt: row.last_game_at,
  }));
}

// Flair for the online-friends rows, which come from the presence map (no
// flair there). Gated like every flair read, so a private or closed account
// maps to nothing.
export async function linkableFlairs(userIds: readonly string[]): Promise<Map<string, FlairKey>> {
  if (userIds.length === 0) return new Map();
  const { rows } = await getPool().query<{ id: string; flair: FlairKey | null }>(
    `SELECT users.id, ${linkableIdentitySql('users', 'flair')} AS flair
     FROM users WHERE users.id = ANY($1::text[])`,
    [[...userIds]],
  );
  const flairs = new Map<string, FlairKey>();
  for (const row of rows) if (row.flair) flairs.set(row.id, row.flair);
  return flairs;
}

export type FriendYourMoveGame = {
  roomId: string;
  gameSpecId: string;
  opponentName: string;
  // Linkable handle and flair only (linkableIdentitySql): a private friend
  // shows a name with no link, as in the correspondence inbox.
  opponentHandle: string | null;
  opponentFlair: FlairKey | null;
  dueAt: Date;
};

// Correspondence games where the viewer is on the move and the other seat is
// an account the viewer follows, soonest deadline first. The same join as the
// correspondence inbox (listCorrespondenceGamesForUser): an active
// days-per-move room has a room_deadlines row keyed to the seat on the move.
export async function listFriendCorrespondenceYourMove(
  viewerId: string,
): Promise<FriendYourMoveGame[]> {
  const { rows } = await getPool().query<{
    room_id: string;
    game_spec_id: string;
    opponent_name: string;
    opponent_handle: string | null;
    opponent_flair: FlairKey | null;
    due_at: Date;
  }>(
    `SELECT rd.room_id, rd.game_spec_id, rd.due_at,
            COALESCE(NULLIF(opp_user.display_name, ''), opp_user.handle) AS opponent_name,
            ${linkableIdentitySql('opp_user', 'handle')} AS opponent_handle,
            ${linkableIdentitySql('opp_user', 'flair')} AS opponent_flair
     FROM room_seat_tokens mine
     JOIN room_deadlines rd ON rd.room_id = mine.room_id AND rd.seat = mine.seat
     JOIN room_seat_tokens opp
       ON opp.room_id = mine.room_id AND opp.seat <> mine.seat AND opp.revoked_at IS NULL
     JOIN users opp_user ON opp_user.id = opp.user_id
     JOIN user_relations r
       ON r.actor_id = $1 AND r.target_id = opp.user_id AND r.relation = 'follow'
     WHERE mine.user_id = $1 AND mine.revoked_at IS NULL
     ORDER BY rd.due_at ASC, rd.room_id`,
    [viewerId],
  );
  return rows.map((row) => ({
    roomId: row.room_id,
    gameSpecId: row.game_spec_id,
    opponentName: row.opponent_name,
    opponentHandle: row.opponent_handle,
    opponentFlair: row.opponent_flair ?? null,
    dueAt: row.due_at,
  }));
}
