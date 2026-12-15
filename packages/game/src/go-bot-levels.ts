// The Go bot's levels, ids and display name: the light half of go-bot.ts,
// split out so a page that only lists the bot (the home page's bot menu)
// does not load the search and its playout board (#1404).

export type GoBotLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export const GO_BOT_LEVELS: readonly GoBotLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];

const GO_BOT_ID_PREFIX = 'go-bot-level-';

/** One id per level, for the seat, the engine and the bot's profile:
 * `go-bot-level-1` to `go-bot-level-8`. */
export function goBotEngineId(level: GoBotLevel): string {
  return `${GO_BOT_ID_PREFIX}${level}`;
}

export function goBotLevelForEngineId(id: string | undefined): GoBotLevel | null {
  return GO_BOT_LEVELS.find((level) => id === goBotEngineId(level)) ?? null;
}

/** The bot's seat and menu name, one spelling for server and web, in the
 * site's "<Engine> Level N" form ("Rapfi Level 3"). */
export const GO_BOT_FAMILY_NAME = 'Go Bot';
export function goBotDisplayName(level: GoBotLevel): string {
  return `${GO_BOT_FAMILY_NAME} Level ${level}`;
}
