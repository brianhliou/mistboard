// Chinese checkers bot levels and engine ids: the light half of
// chinese-checkers-room.ts, split out so a page that only lists the bot does
// not load the rules kernel (#1404).

export const CHINESE_CHECKERS_ENGINE_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type ChineseCheckersEngineLevel = (typeof CHINESE_CHECKERS_ENGINE_LEVELS)[number];
export type ChineseCheckersEngineId = `chinese-checkers-level-${ChineseCheckersEngineLevel}`;
export const CHINESE_CHECKERS_ENGINE_IDS: readonly ChineseCheckersEngineId[] =
  CHINESE_CHECKERS_ENGINE_LEVELS.map((level) => `chinese-checkers-level-${level}` as const);
const ENGINE_ID_SET: ReadonlySet<string> = new Set(CHINESE_CHECKERS_ENGINE_IDS);

export function isChineseCheckersEngineId(
  id: string | null | undefined,
): id is ChineseCheckersEngineId {
  return typeof id === 'string' && ENGINE_ID_SET.has(id);
}

/**
 * The levels a player is offered and a new game may be started against. Level 8
 * stays a known engine id (a game recorded against it still loads, names its
 * bot and replays; analysis and the rating ladder keep its config) but is
 * reserved for a future network bot: decided 2026-12-03, as today it is the
 * same search as level 7 (#1232).
 */
export const CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS = [
  1, 2, 3, 4, 5, 6, 7,
] as const satisfies readonly ChineseCheckersEngineLevel[];
export const CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS: readonly ChineseCheckersEngineId[] =
  CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS.map(
    (level) => `chinese-checkers-level-${level}` as const,
  );
const PLAYABLE_ENGINE_ID_SET: ReadonlySet<string> = new Set(CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS);

/** Whether a new game may be started against this engine id. */
export function isChineseCheckersPlayableEngineId(
  id: string | null | undefined,
): id is ChineseCheckersEngineId {
  return typeof id === 'string' && PLAYABLE_ENGINE_ID_SET.has(id);
}

/** The bot level an engine id names, or null for anything else. */
export function chineseCheckersEngineLevel(
  id: string | null | undefined,
): ChineseCheckersEngineLevel | null {
  if (!isChineseCheckersEngineId(id)) return null;
  return Number(id.slice('chinese-checkers-level-'.length)) as ChineseCheckersEngineLevel;
}
