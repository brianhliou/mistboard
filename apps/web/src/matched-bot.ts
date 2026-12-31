import { type BotLevelScore, matchedBotLevelIndex } from '@mistboard/game/bot-level-match';
import { type LandingBotRung, landingBotLadderIndex, rungEngineId } from './landing-bot-policy.js';
import { deviceIdForBrowser } from './live-state.js';

// The bot of the right level for this player, from their own results. One answer for
// every surface that names a bot on a player's behalf: hand it the ladder that
// surface offers. The rule itself is matchedBotLevelIndex.

export type BotResults = BotLevelScore & { engineId: string };

/** Plays its worst move on purpose, so results against it are not a level. */
const OFF_LADDER = 'general-blunder';
const TIMEOUT_MS = 5_000;

function rungIndexFor(
  gameSpecId: string,
  ladder: readonly LandingBotRung[],
  engineId: string,
): number {
  const exact = ladder.findIndex((rung) => rungEngineId(gameSpecId, rung) === engineId);
  if (exact >= 0) return exact;
  // Ladders that list a bot id: the seat's engine ends in the same level
  // ('fairy-stockfish-duck-xiangqi-level-7').
  const level = Number(/-level-(\d+)$/.exec(engineId)?.[1]);
  const named = ladder.findIndex(
    (rung) => rung.level === level && engineId.startsWith(rung.engine.toLowerCase()),
  );
  return named >= 0 ? named : landingBotLadderIndex(ladder, engineId);
}

/** The rung these results point to, or null when they say nothing yet. */
export function matchedRung(
  gameSpecId: string,
  fullLadder: readonly LandingBotRung[],
  results: readonly BotResults[],
): LandingBotRung | null {
  const ladder = fullLadder.filter((rung) => rung.botId !== OFF_LADDER);
  const scores: BotLevelScore[] = ladder.map(() => ({ wins: 0, draws: 0, losses: 0 }));
  for (const result of results) {
    const score = scores[rungIndexFor(gameSpecId, ladder, result.engineId)];
    if (!score) continue;
    score.wins += result.wins;
    score.draws += result.draws;
    score.losses += result.losses;
  }
  const index = matchedBotLevelIndex(scores);
  return index === null ? null : (ladder[index] ?? null);
}

/** Asks the server for this player's results and matches a rung. Null when there is
 *  nothing to go on, or no answer: the caller keeps its own starting level. */
export async function loadMatchedRung(
  gameSpecId: string,
  ladder: readonly LandingBotRung[],
): Promise<LandingBotRung | null> {
  try {
    const deviceId = deviceIdForBrowser();
    const response = await fetch(
      `/api/me/bot-results?gameSpecId=${encodeURIComponent(gameSpecId)}`,
      {
        headers: deviceId ? { 'x-mistboard-device-id': deviceId } : {},
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    const { results } = (await response.json()) as { results?: BotResults[] };
    return Array.isArray(results) ? matchedRung(gameSpecId, ladder, results) : null;
  } catch {
    return null;
  }
}
