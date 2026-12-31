// A player's recent results against each bot of one game: what choosing a bot of the
// right level reads (matchedBotLevelIndex in @mistboard/game/bot-level-match).

import {
  bothSidesMoved,
  notHiddenPlaytestGame,
  seatWonGame,
  usedUndo,
} from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';

export type BotResults = {
  /** The engine that played, which names the level even where one bot has them all
   *  (Misty). A seat from before 2026-10 may only have its bot id. */
  engineId: string;
  wins: number;
  draws: number;
  losses: number;
};

/** The last games against each bot that count, so an old level does not linger. */
export const BOT_RESULT_GAMES = 10;
/** The newest bot games read, whoever they were against. */
const RECENT_BOT_GAMES = 300;

/** A signed-in account's games, or a guest device's. Games with a move taken back
 *  are left out, as they are for win rates against bots (usedUndo). */
export async function loadBotResults(
  player: { userId: string } | { deviceId: string },
  variant: string,
): Promise<BotResults[]> {
  const [subjectType, subjectId] =
    'userId' in player ? ['user', player.userId] : ['guest', player.deviceId];
  const { rows } = await getPool().query<{
    engine_id: string;
    wins: number;
    draws: number;
    losses: number;
  }>(
    `WITH recent AS (
       SELECT g.room_id, g.ended_at, COALESCE(b.engine_id, b.subject_id) AS engine_id,
              g.result = 'draw' AS drawn, ${seatWonGame('p', 'g')} AS won
       FROM game_participants p
       JOIN games g ON g.room_id = p.game_id
       JOIN game_participants b
         ON b.game_id = g.room_id AND b.color <> p.color
        AND b.subject_type IN ('bot', 'engine-version')
       WHERE p.subject_type = $1 AND p.subject_id = $2 AND g.variant = $3
         AND g.status = 'completed' AND g.mode = 'pve'
         AND g.termination IS DISTINCT FROM 'truncated'
         AND ${bothSidesMoved('g')}
         AND ${notHiddenPlaytestGame('g')}
       ORDER BY g.ended_at DESC
       LIMIT ${RECENT_BOT_GAMES}
     ), numbered AS (
       SELECT *, row_number() OVER (
         PARTITION BY engine_id ORDER BY ended_at DESC, room_id DESC
       ) AS n
       FROM recent WHERE NOT ${usedUndo('recent')}
     )
     SELECT engine_id,
            count(*) FILTER (WHERE won)::int AS wins,
            count(*) FILTER (WHERE drawn)::int AS draws,
            count(*) FILTER (WHERE NOT won AND NOT drawn)::int AS losses
     FROM numbered WHERE n <= ${BOT_RESULT_GAMES}
     GROUP BY engine_id
     ORDER BY engine_id`,
    [subjectType, subjectId, variant],
  );
  return rows.map(({ engine_id, ...score }) => ({ engineId: engine_id, ...score }));
}
