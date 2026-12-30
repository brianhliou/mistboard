// Rivalry page reads (#1428): two accounts, every game they finished against
// each other, and the newest stored analysis of those games. The pure builder
// (rivalry.ts) turns these rows into the page; nothing here decides a card.
//
// Which games count: the Friends page's filter (persistence-friends.ts), so the
// score on a Friends row and on the rivalry page agree. playedHumanGame
// (completed, both sides moved, variant still live), mode 'pvp' with both seats
// held by the two accounts, hidden playtests out. A visitor who is not one of
// the two also loses the private games and private seats, the profile list's
// rule (persistence-profiles.ts profileVisibilityClause).

import { currentDuckAnalysisSql, duckXiangqiAnalysisKeyInUse } from './duck-xiangqi-engines.js';
import type { FlairKey } from './flair.js';
import {
  type GameTimeClass,
  gameTimeClass,
  notHiddenPlaytestGame,
  playedHumanGame,
  seatWonGame,
} from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import type { GameParticipantColor, GameResult } from './persistence-games.js';
import type { PlayerTitle } from './persistence-titles.js';

export type RivalryAccount = {
  id: string;
  handle: string;
  displayName: string;
  title: PlayerTitle | null;
  flair: FlairKey | null;
};

export type RivalryGameRow = {
  roomId: string;
  variant: string;
  result: GameResult;
  endedAt: Date;
  plyCount: number;
  timeClass: GameTimeClass;
  aColor: GameParticipantColor;
  /** Which of the two won; null for a draw. */
  winner: 'a' | 'b' | null;
};

export type RivalryAnalysisRow = {
  roomId: string;
  engineId: string;
  plies: StoredPlyEval[];
};

// An account a rivalry may name: an open one, the profile gate.
export async function loadRivalryAccount(handle: string): Promise<RivalryAccount | null> {
  const { rows } = await getPool().query<{
    id: string;
    handle: string;
    display_name: string;
    title: PlayerTitle | null;
    flair: FlairKey | null;
  }>(
    `SELECT id, handle, display_name, title, flair
     FROM users
     WHERE lower(handle) = lower($1)
       AND closed_at IS NULL
     LIMIT 1`,
    [handle],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    handle: row.handle,
    displayName: row.display_name || row.handle,
    title: row.title,
    flair: row.flair ?? null,
  };
}

// Every counted game between a and b, oldest first. A game a third seat won
// (a three-seat variant) is neither's win nor a draw, so it is left out, as the
// Friends record leaves it out.
export async function queryRivalryGames(
  aId: string,
  bId: string,
  options: { includePrivate: boolean },
): Promise<RivalryGameRow[]> {
  const privacy = options.includePrivate
    ? ''
    : `AND g.visibility <> 'private'
       AND a.visibility <> 'private'
       AND b.visibility <> 'private'`;
  const { rows } = await getPool().query<{
    room_id: string;
    variant: string;
    result: GameResult;
    ended_at: Date;
    ply_count: number;
    time_class: GameTimeClass;
    a_color: GameParticipantColor;
    a_won: boolean;
    b_won: boolean;
  }>(
    `SELECT g.room_id, g.variant, g.result, g.ended_at, g.ply_count,
            ${gameTimeClass('g')} AS time_class,
            a.color AS a_color,
            ${seatWonGame('a', 'g')} AS a_won,
            ${seatWonGame('b', 'g')} AS b_won
     FROM games g
     JOIN game_participants a
       ON a.game_id = g.room_id AND a.subject_type = 'user' AND a.subject_id = $1
     JOIN game_participants b
       ON b.game_id = g.room_id AND b.subject_type = 'user' AND b.subject_id = $2
      AND b.color <> a.color
     WHERE g.mode = 'pvp'
       AND ${playedHumanGame('g')}
       AND ${notHiddenPlaytestGame('g')}
       ${privacy}
     ORDER BY g.ended_at ASC, g.room_id ASC`,
    [aId, bId],
  );
  return rows.flatMap((row): RivalryGameRow[] => {
    const winner = row.a_won ? 'a' : row.b_won ? 'b' : null;
    if (winner === null && row.result !== 'draw') return [];
    return [
      {
        roomId: row.room_id,
        variant: row.variant,
        result: row.result,
        endedAt: row.ended_at,
        plyCount: row.ply_count,
        timeClass: row.time_class,
        aColor: row.a_color,
        winner,
      },
    ];
  });
}

// The newest final whole-game analysis of each room, the fair-play read's row
// choice (persistence-fair-play-scores.ts loadFairPlayEngineInput).
export async function loadLatestGameAnalyses(
  roomIds: readonly string[],
): Promise<Map<string, RivalryAnalysisRow>> {
  if (roomIds.length === 0) return new Map();
  const { rows } = await getPool().query<{
    room_id: string;
    engine_id: string;
    plies: StoredPlyEval[] | { plies: StoredPlyEval[] };
  }>(
    `SELECT DISTINCT ON (room_id) room_id, engine_id, plies
     FROM game_analysis
     WHERE room_id = ANY($1::text[])
       AND (engine_id LIKE '%-analysis@%' OR engine_id LIKE 'misty-analysis@%')
       AND engine_id NOT LIKE '%!progress'
       AND ${currentDuckAnalysisSql('$2')}
       AND (jsonb_typeof(plies) = 'array' OR jsonb_typeof(plies->'plies') = 'array')
     ORDER BY room_id, created_at DESC, depth DESC, engine_id`,
    [[...roomIds], duckXiangqiAnalysisKeyInUse().engineId],
  );
  return new Map(
    rows.map((row) => [
      row.room_id,
      {
        roomId: row.room_id,
        engineId: row.engine_id,
        plies: Array.isArray(row.plies) ? row.plies : row.plies.plies,
      },
    ]),
  );
}
