// Which level of a bot ladder suits a player, from their own results against it.
// Shared, with no I/O: any surface that has to name one bot for a player asks here.
//
// The rule (decided 2026-12-31): the first level the player does not beat. Taken as
// "the strongest bot they lose to" it would send anyone who once tried the top
// level back there. Replayed over 60 days of games (15,452, to 2026-12-31), players
// scored 45% (xiangqi) and 37% (jieqi) at the level this rule names, against 10% and
// 29% for the strongest they lose to.

export type BotLevelScore = { wins: number; draws: number; losses: number };

/** Fewer games than this against a level say nothing about it. */
export const BOT_MATCH_MIN_GAMES = 2;
/** Below this share of the points a level is too strong, not a close match. */
export const BOT_MATCH_CLOSE_SCORE = 0.25;

/**
 * The index of the matched level in a ladder ordered weakest to strongest, or null
 * when the results say nothing yet (the caller has its own starting level).
 *
 * - Above the strongest level the player beats (over half the points): the first
 *   level they still take a quarter of the points from.
 * - Nothing that close: one level above the strongest they beat, or the top level.
 * - They beat none and lose badly: halfway down from the weakest level they tried.
 */
export function matchedBotLevelIndex(
  scores: readonly (BotLevelScore | null | undefined)[],
): number | null {
  const share = scores.map((score) => {
    const games = score ? score.wins + score.draws + score.losses : 0;
    return score && games >= BOT_MATCH_MIN_GAMES ? (score.wins + score.draws / 2) / games : null;
  });
  let beaten = -1;
  share.forEach((value, index) => {
    if (value !== null && value > 0.5) beaten = index;
  });
  const close = share.findIndex(
    (value, index) => index > beaten && value !== null && value >= BOT_MATCH_CLOSE_SCORE,
  );
  if (close >= 0) return close;
  if (beaten >= 0) return Math.min(beaten + 1, scores.length - 1);
  const weakestTried = share.findIndex((value) => value !== null);
  return weakestTried < 0 ? null : Math.floor(weakestTried / 2);
}
