// First-party bot identities: the player-facing personas that front the
// executable engines. Identity and engine are deliberately decoupled — one bot
// can play several variants through a different engine per variant, and keeps
// its history when an engine version is retired.
//
// Consolidated roster (2026-07-21):
//   - Misty            — the house player: every hidden-info / house-built
//                        variant (fog chess, fog xiangqi, banqi, jungle, flip
//                        jungle, xiangqi mahjong) under one identity.
//   - Pikafish         — the boss: full-strength Pikafish for xiangqi + jieqi.
//   - Fairy-Stockfish Level 1..8 — the ladder, one bot per level, each playing
//                        xiangqi, fortress xiangqi, duck xiangqi and atomic xiangqi.
//   - Pikafish Level 1..7 — the jieqi ladder (2026-09-29, migration 151); its
//                        level 8 is Pikafish itself.
//   - AB-JChess / KataGo — top slots named for their engines (migrations 152,
//                        159): the strongest jieqi and jungle engines we know of.
// Retired rosters (pre-merge Misty and
// Pikafish tiers) stay resolvable through `legacyBotIds` and
// `attributionEngineIds` so old rooms, replays, and game attribution keep their
// names; migration 111 remaps persisted attribution to the merged ids.

import {
  CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS,
  GO_BOT_LEVELS,
  goBotDisplayName,
  goBotEngineId,
  RAPFI_LEVELS,
} from '@mistboard/game';
import {
  BANQI_PLAYABLE_ENGINES,
  banqiEngineDisplayName,
  banqiEngineTierFor,
} from './banqi-engine.js';
import { MISTY_DUCK_PLAYABLE_ENGINES } from './duck-xiangqi-misty-engine.js';
import {
  FFQ_BANQI_ALL_ENGINE_TIERS,
  FFQ_BANQI_PLAYABLE_ENGINES,
  FFQ_BANQI_RETIRED_ENGINES,
} from './ffq-banqi-engine.js';
import type { FlairKey } from './flair.js';
import { JUNGLE_PLAYABLE_MISTY_TIERS } from './jungle-engine.js';
import { JUNGLE_FLIP_PLAYABLE_ENGINES } from './jungle-flip-engine.js';
import type { Champion } from './persistence-leaderboards.js';
import type { PlayerTitle } from './persistence-titles.js';
import type { SeatDecorations } from './seat-decorations.js';
import {
  THREE_KINGDOMS_BANQI_ALL_ENGINE_TIERS,
  THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES,
  threeKingdomsBanqiEngineDisplayName,
  threeKingdomsBanqiEngineTierFor,
} from './three-kingdoms-banqi-engine.js';

export type FirstPartyBotProfile = {
  id: string;
  displayName: string;
  /** gameSpecId -> engine id currently fronted for that variant. */
  engines: Readonly<Record<string, string>>;
  /** A seat's difficulty label when the shared profile name omits its rung. */
  seatNamesByEngineId?: Readonly<Record<string, string>>;
  defaultGameSpecId: string;
  /** A bot that is no rung of its variant's strength ladder (the worst-move bot):
   *  bot-vs-bot pairing never seats it. */
  offLadder?: true;
  /** Additional engine ids whose games attribute to this bot, including retired tiers. */
  attributionEngineIds?: readonly string[];
  /** Pre-consolidation bot ids that must keep resolving (old rooms' pveBotId,
   *  bookmarked /bot/<id> URLs, replayed roomCreated events). */
  legacyBotIds?: readonly string[];
};

// Fanfanqi's eight-level ladder rungs (#1331), keyed by engine id. A game counts
// under a level only when it was played at that level's current setting: old
// L5-L8 match no current rung (L7 searches 1M nodes since 2026-12-17) and
// count under no level.
const FFQ_BANQI_RELEVELLED_TIERS: readonly { readonly id: string; readonly level?: number }[] =
  FFQ_BANQI_RETIRED_ENGINES.map((tier) => {
    const same = FFQ_BANQI_PLAYABLE_ENGINES.find(
      (rung) =>
        rung.nodes === tier.nodes &&
        rung.evaluation === tier.evaluation &&
        rung.movetimeCapMs === tier.movetimeCapMs,
    );
    return same ? { id: tier.id, level: same.level } : { id: tier.id };
  });

// Snapshot only at game write time. Historical aliases must not be resolved
// through the current ladder: the unnumbered full-strength id moved to L7.
const MISTY_LEVEL_TIERS: Readonly<
  Record<string, readonly { readonly id: string; readonly level?: number }[]>
> = {
  banqi: BANQI_PLAYABLE_ENGINES,
  'jungle-flip': JUNGLE_FLIP_PLAYABLE_ENGINES,
  jungle: JUNGLE_PLAYABLE_MISTY_TIERS,
  'three-kingdoms-banqi': THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES,
  'ffq-banqi': [...FFQ_BANQI_PLAYABLE_ENGINES, ...FFQ_BANQI_RELEVELLED_TIERS],
  'duck-xiangqi': MISTY_DUCK_PLAYABLE_ENGINES,
};

/** The variants whose Misty seats record a level (game_participants.bot_level):
 *  the per-level records /api/bots reports are kept for exactly these. */
export const MISTY_LEVELLED_GAME_SPEC_IDS: readonly string[] = Object.keys(MISTY_LEVEL_TIERS);

/** Retired engine ids whose stored bot_level predates a re-level, with the
 *  level their games count under now (null: no current rung plays at that
 *  strength). The per-level record reads this before the stored level. */
export const MISTY_RELEVELLED_ENGINE_LEVELS: readonly {
  readonly engineId: string;
  readonly level: number | null;
}[] = FFQ_BANQI_RELEVELLED_TIERS.map((tier) => ({
  engineId: tier.id,
  level: tier.level ?? null,
}));

export function mistyLevelForEngine(
  variant: string,
  engineId: string | null | undefined,
): number | null {
  const tiers = MISTY_LEVEL_TIERS[variant] ?? [];
  return tiers.find((tier) => tier.id === engineId)?.level ?? null;
}

export const MISTY_DARK_CHESS_ACTIVE_ENGINE_ID = 'python-v2-v1.6';

const FAIRY_STOCKFISH_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const PIKAFISH_JIEQI_LEVELS = [1, 2, 3, 4, 5, 6, 7] as const;
// The xiangqi Pikafish ladder (xiangqi-pikafish-engine.ts): level 8 is the bot's
// current xiangqi engine, 1-7 are retired rungs whose games still attribute here.
const PIKAFISH_XIANGQI_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

function pikafishJieqiLevelProfile(level: number): FirstPartyBotProfile {
  return {
    id: `pikafish-level-${level}`,
    displayName: `Pikafish Level ${level}`,
    engines: { jieqi: `pikafish-jieqi-level-${level}` },
    defaultGameSpecId: 'jieqi',
  };
}

// The three retired fortress tiers were absorbed into the matching ladder
// levels by ordinal position (the migration-056/075 convention): amateur ->
// Level 2, strong -> Level 5, strongest -> Level 8.
const FORTRESS_LEGACY_BY_LEVEL: Readonly<
  Partial<Record<number, { botId: string; engineId: string }>>
> = {
  2: {
    botId: 'fairy-stockfish-fortress-xiangqi-amateur',
    engineId: 'fairy-stockfish-fortress-xiangqi-amateur',
  },
  5: {
    botId: 'fairy-stockfish-fortress-xiangqi',
    engineId: 'fairy-stockfish-fortress-xiangqi-strong',
  },
  8: {
    botId: 'fairy-stockfish-fortress-xiangqi-strongest',
    engineId: 'fairy-stockfish-fortress-xiangqi-very-strong',
  },
};

function fairyStockfishLevelProfile(level: number): FirstPartyBotProfile {
  const legacy = FORTRESS_LEGACY_BY_LEVEL[level];
  return {
    id: `fairy-stockfish-level-${level}`,
    displayName: `Fairy-Stockfish Level ${level}`,
    engines: {
      xiangqi: `fairy-stockfish-xiangqi-level-${level}`,
      'fortress-xiangqi': `fairy-stockfish-fortress-xiangqi-level-${level}`,
      'duck-xiangqi': `fairy-stockfish-duck-xiangqi-level-${level}`,
      'atomic-xiangqi': `fairy-stockfish-atomic-xiangqi-level-${level}`,
      // Admin playtest: the server seats only admins and grant holders, and the
      // public bot surfaces leave hidden specs out (routes/bots.ts).
      'crazyhouse-xiangqi': `fairy-stockfish-crazyhouse-xiangqi-level-${level}`,
    },
    defaultGameSpecId: 'xiangqi',
    legacyBotIds: [`fairy-stockfish-xiangqi-level-${level}`, ...(legacy ? [legacy.botId] : [])],
    ...(legacy ? { attributionEngineIds: [legacy.engineId] } : {}),
  };
}

export const FIRST_PARTY_BOT_PROFILES: readonly FirstPartyBotProfile[] = [
  {
    id: 'misty',
    displayName: 'Misty',
    engines: {
      'dark-chess': MISTY_DARK_CHESS_ACTIVE_ENGINE_ID,
      'dark-xiangqi': 'python-fdx-v1.4',
      banqi: 'misty-banqi',
      jungle: 'misty-jungle-level-2',
      'jungle-flip': 'misty-jungle-flip',
      // The in-process tile bot (packages/game xiangqi-mahjong-bot.ts).
      'xiangqi-mahjong': 'misty-xiangqi-mahjong',
      'ffq-banqi': 'misty-ffq-banqi-level-4',
      'three-kingdoms-banqi': 'misty-three-kingdoms-banqi-level-4',
      // Her one level in this game so far, beside the Fairy-Stockfish ladder.
      'duck-xiangqi': 'misty-duck-xiangqi-level-8',
    },
    defaultGameSpecId: 'dark-chess',
    attributionEngineIds: [
      ...JUNGLE_PLAYABLE_MISTY_TIERS.filter((tier) => tier.level !== 7).map((tier) => tier.id),
      ...FFQ_BANQI_ALL_ENGINE_TIERS.map((tier) => tier.id),
      ...THREE_KINGDOMS_BANQI_ALL_ENGINE_TIERS.map((tier) => tier.id),
      'python-v2-v1.0',
      'python-v2-v1.1',
      'python-v2-v1.2',
      'python-v2-v1.3',
      'python-v2-v1.4',
      'python-v2-v1.5',
      'python-dmx-v1.0',
      // Earlier fog-xiangqi builds. Misty is the only bot that has ever fronted
      // a dark-xiangqi engine, so a room on any of them still attributes to her.
      'python-fdx-v1.0',
      'python-fdx-v1.1',
      'python-fdx-v1.2',
      'python-fdx-v1.3',
      'misty-jungle-level-1',
      'misty-jungle-level-3',
      ...BANQI_PLAYABLE_ENGINES.filter((tier) => tier.id !== 'misty-banqi').map((tier) => tier.id),
      ...JUNGLE_FLIP_PLAYABLE_ENGINES.filter((tier) => tier.id !== 'misty-jungle-flip').map(
        (tier) => tier.id,
      ),
      'misty-jungle-flip-level-7', // retired 100K rung: keep historical attribution
    ],
    seatNamesByEngineId: Object.fromEntries([
      ...JUNGLE_PLAYABLE_MISTY_TIERS.map((tier) => [tier.id, `Misty Level ${tier.level}`]),
      ...FFQ_BANQI_ALL_ENGINE_TIERS.map((tier) => [tier.id, `Misty Level ${tier.level}`]),
      ...THREE_KINGDOMS_BANQI_ALL_ENGINE_TIERS.map((tier) => [
        tier.id,
        threeKingdomsBanqiEngineDisplayName(tier.id),
      ]),
      ...BANQI_PLAYABLE_ENGINES.map((tier) => [tier.id, `Misty Level ${tier.level}`]),
      ...MISTY_DUCK_PLAYABLE_ENGINES.map((tier) => [tier.id, tier.name]),
      ...JUNGLE_FLIP_PLAYABLE_ENGINES.map((tier) => [tier.id, `Misty Level ${tier.level}`]),
      ['misty-jungle-flip-level-7', 'Misty Level 7'],
    ]),
    // 'misty-xiangqi-mahjong' is the tile bot's engine id, which Xiangqi Mahjong
    // rooms created before 2026-10-28 stored as their pveBotId; a resumed one
    // still finishes as Misty (migration 178 moved the rows already written).
    legacyBotIds: ['misty-dark-chess', 'misty-dmx', 'misty-banqi', 'misty-xiangqi-mahjong'],
  },
  {
    id: 'pikafish',
    displayName: 'Pikafish',
    engines: {
      xiangqi: 'pikafish-xiangqi-level-8',
      jieqi: 'pikafish-jieqi-strongest',
    },
    // Jieqi Level 8 sits on a ladder of Pikafish Level 1..7 bots, so it names its
    // rung. Xiangqi offers only full-strength Pikafish, so its seats read plain
    // "Pikafish"; the explicit entries also correct rows stored as "Pikafish
    // Level N" between 2026-10-23 and this fix.
    seatNamesByEngineId: {
      'pikafish-jieqi-strongest': 'Pikafish Level 8',
      ...Object.fromEntries(
        PIKAFISH_XIANGQI_LEVELS.map((level) => [`pikafish-xiangqi-level-${level}`, 'Pikafish']),
      ),
    },
    defaultGameSpecId: 'xiangqi',
    attributionEngineIds: [
      'pikafish-xiangqi-level-1',
      'pikafish-xiangqi-level-2',
      'pikafish-xiangqi-level-3',
      'pikafish-xiangqi-level-4',
      'pikafish-xiangqi-level-5',
      'pikafish-xiangqi-level-6',
      'pikafish-xiangqi-level-7',
      'pikafish-xiangqi-amateur',
      'pikafish-xiangqi-strong',
      'pikafish-xiangqi-strongest',
      'pikafish-jieqi-amateur',
      'pikafish-jieqi-strong',
    ],
    legacyBotIds: [
      'pikafish-xiangqi-level-1',
      'pikafish-xiangqi-amateur',
      'pikafish-xiangqi-level-3',
      'pikafish-xiangqi-level-4',
      'pikafish-xiangqi',
      'pikafish-xiangqi-level-6',
      'pikafish-xiangqi-level-7',
      'pikafish-xiangqi-strongest',
      'pika-jieqi',
      'pika-jieqi-amateur',
      'pika-jieqi-strongest',
    ],
  },
  ...FAIRY_STOCKFISH_LEVELS.map(fairyStockfishLevelProfile),
  ...PIKAFISH_JIEQI_LEVELS.map(pikafishJieqiLevelProfile),
  ...RAPFI_LEVELS.map(
    ({ level }): FirstPartyBotProfile => ({
      id: `rapfi-level-${level}`,
      displayName: `Rapfi Level ${level}`,
      engines: { gomoku: `rapfi-level-${level}` },
      defaultGameSpecId: 'gomoku',
    }),
  ),
  // Separate time-only native policy above the unchanged eight-level ladder.
  {
    id: 'rapfi',
    displayName: 'Rapfi',
    engines: { gomoku: 'rapfi-strongest' },
    defaultGameSpecId: 'gomoku',
  },
  // Two-player Chinese checkers (migration 217): Mistboard's own search, one
  // bot per offered level, named as its live seats read. Level 8 is reserved
  // for a later bot and has no profile; its seats stay engine subjects.
  ...CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS.map(
    (level): FirstPartyBotProfile => ({
      id: `chinese-checkers-level-${level}`,
      displayName: `Misty Level ${level}`,
      engines: { 'chinese-checkers': `chinese-checkers-level-${level}` },
      defaultGameSpecId: 'chinese-checkers',
    }),
  ),
  // Go 9x9 (migration 229): one bot per level, named as its live seats read.
  // Every level asks KataGo (packages/game go-katago.ts, migration 235).
  ...GO_BOT_LEVELS.map(
    (level): FirstPartyBotProfile => ({
      id: goBotEngineId(level),
      displayName: goBotDisplayName(level),
      engines: { go: goBotEngineId(level) },
      defaultGameSpecId: 'go',
    }),
  ),
  // The top jieqi slot above Pikafish Level 8 (migration 152): named for its engine,
  // not a level number, so a stronger engine can replace it later.
  {
    id: 'ab-jchess',
    displayName: 'AB-JChess',
    engines: { jieqi: 'ab-jchess-jieqi' },
    defaultGameSpecId: 'jieqi',
  },
  // jqe (migration 175), one rung under AB-JChess since AB-JChess-20261031 (it held
  // the top from 10-21), named for its engine like AB-JChess. Its
  // engine is held behind MISTBOARD_JQE_ENABLED, so off it is unplayable and the
  // public bot surfaces drop it (routes/bots.ts botPlayOptions).
  {
    id: 'jqe',
    displayName: 'jqe',
    engines: { jieqi: 'jqe-jieqi' },
    defaultGameSpecId: 'jieqi',
  },
  // The worst-move xiangqi bot (migration 174): below the ladder, not on it.
  {
    id: 'general-blunder',
    displayName: 'General Blunder',
    engines: { xiangqi: 'fairy-stockfish-xiangqi-worst' },
    defaultGameSpecId: 'xiangqi',
    offLadder: true,
  },
  // The top jungle slot above Misty (migration 159): KataGo-AnimalChess, which won
  // the jungle challenge (#434). Named for its engine, like AB-JChess.
  {
    id: 'katago',
    displayName: 'KataGo',
    engines: { jungle: 'katago-jungle' },
    defaultGameSpecId: 'jungle',
  },
];

const botByEngineId = new Map<string, FirstPartyBotProfile>();
const botById = new Map<string, FirstPartyBotProfile>();
for (const bot of FIRST_PARTY_BOT_PROFILES) {
  botById.set(bot.id, bot);
  for (const engineId of Object.values(bot.engines)) {
    botByEngineId.set(engineId, bot);
  }
  for (const engineId of bot.attributionEngineIds ?? []) {
    botByEngineId.set(engineId, bot);
  }
}
// Legacy bot ids resolve to the merged profile, but never shadow a canonical id.
for (const bot of FIRST_PARTY_BOT_PROFILES) {
  for (const legacyId of bot.legacyBotIds ?? []) {
    if (!botById.has(legacyId)) botById.set(legacyId, bot);
  }
}

export function firstPartyBotForId(botId: string): FirstPartyBotProfile | null {
  return botById.get(botId) ?? null;
}

export function firstPartyBotForEngine(engineId: string): FirstPartyBotProfile | null {
  return botByEngineId.get(engineId) ?? null;
}

/**
 * The public name of an engine seat, the same on every live surface (room
 * wire, /games, /watch, the homepage TV): the first-party bot fronting it,
 * with its engine-specific difficulty label when needed to match setup,
 * else the engine's own name.
 * The room resolved the bot first and the feeds resolved the tier name only,
 * so one jieqi game read "Pikafish" in the room and "PikaJieQi - Strongest" on
 * its tile.
 */
export function liveSeatEngineName(
  engineClientId: string,
  pveBotId: string | null | undefined,
  engineName: () => string,
): string {
  const bot = pveBotId ? firstPartyBotForId(pveBotId) : firstPartyBotForEngine(engineClientId);
  return bot ? botSeatName(bot, engineClientId) : engineName();
}

/**
 * A first-party bot's seat name when it runs `engineId`: the rung label when the
 * shared profile name omits it ("Pikafish Level 8"), else the bot's name. The one
 * rule behind live seats (liveSeatEngineName), the participant rows written at
 * game end (variant-tenant/events.ts, room-manager.ts) and finished-game reads
 * (persistedSeatDisplayName), so a seat cannot read one name live and another
 * once the game is over.
 */
export function botSeatName(
  bot: FirstPartyBotProfile,
  engineId: string | null | undefined,
): string {
  return (engineId ? bot.seatNamesByEngineId?.[engineId] : undefined) ?? bot.displayName;
}

/**
 * The display name of a persisted participant, resolved at read time. Bot seats
 * written before the writers used botSeatName stored the bare profile name
 * ("Pikafish" for a jieqi Level 8 game); the stored engine id still says which
 * rung played, so the label is recovered here without a backfill.
 * Three Kingdoms and Banqi engine seats also shorten their old engine brand.
 * These reads feed cards, /watch, profile lists and postgame review metadata;
 * neither stored names nor engine identities change. Human names stay intact.
 */
export function persistedSeatDisplayName(participant: {
  displayName: string;
  subjectType: string;
  subjectId: string | null;
  engineId?: string | null;
}): string {
  const { engineId, subjectId, subjectType, displayName } = participant;
  if (subjectType === 'engine-version') {
    if (subjectId && threeKingdomsBanqiEngineTierFor(subjectId)) {
      return threeKingdomsBanqiEngineDisplayName(subjectId);
    }
    const oldName = /^MistyThreeKingdomsBanqi(?: level ([1-8]))?$/.exec(displayName);
    if (oldName) return oldName[1] ? `Misty Level ${oldName[1]}` : 'Misty';
  }
  if (subjectType === 'engine-version' || subjectType === 'bot') {
    const banqiId = subjectType === 'engine-version' ? subjectId : engineId;
    if (banqiId && banqiEngineTierFor(banqiId)) return banqiEngineDisplayName(banqiId);
    // Pre-engine_id rows can still recover the level from their exact old name.
    const oldName = /^MistyBanqi Level ([1-8])$/.exec(displayName);
    if (oldName) return `Misty Level ${oldName[1]}`;
  }
  if (participant.subjectType !== 'bot' || !engineId) return participant.displayName;
  const bot =
    (participant.subjectId ? firstPartyBotForId(participant.subjectId) : null) ??
    firstPartyBotForEngine(engineId);
  return bot?.seatNamesByEngineId?.[engineId] ?? participant.displayName;
}

// games.variant values that name the same spec as a bot's engine-map key. The
// chess stack wrote 'fog' before it wrote 'dark-chess'; a Misty seat on either
// is the dark-chess engine.
const VARIANT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'dark-chess': ['fog'],
};

export type BotEngineAttribution = { botId: string; variant: string; engineId: string };

/**
 * (bot, games.variant) -> engine id, for bot seats written before
 * game_participants.engine_id existed (migration 148). Those rows say which bot
 * sat down but not which engine it ran, and the bot profile's CURRENT engine map
 * is the only thing that can say: exact for the Fairy-Stockfish level bots (one
 * engine per variant per level) and Pikafish xiangqi, an approximation for a bot
 * whose engine for a variant has moved (Misty's dark-chess builds). Callers mark
 * a record built this way as inferred. Legacy bot ids are included so a seat
 * written under a pre-consolidation id still resolves.
 */
export function botEngineAttributions(): BotEngineAttribution[] {
  const rows: BotEngineAttribution[] = [];
  for (const bot of FIRST_PARTY_BOT_PROFILES) {
    const botIds = [bot.id, ...(bot.legacyBotIds ?? [])];
    for (const [variant, engineId] of Object.entries(bot.engines)) {
      for (const botId of botIds) {
        for (const v of [variant, ...(VARIANT_ALIASES[variant] ?? [])]) {
          rows.push({ botId, variant: v, engineId });
        }
      }
    }
  }
  return rows;
}

/**
 * The linkable profile identity behind a live seat, as the `handle`/`botId`
 * fields the live feeds carry (LiveTvPlayer, CurrentGamePlayer). At most one is
 * ever set.
 *
 * An engine seat resolves through the first-party bot table, so a raw engine
 * version with no bot in front of it stays unlinked: /bot/:id would 404 for it,
 * and /engine/:id is an admin surface. Shared by the two live feeds so a seat
 * cannot be linkable on /watch and plain on /games.
 */
/** Every engine id Misty's own builds use (misty-banqi-level-3,
 *  misty-three-kingdoms-banqi-level-1, misty-ffq-banqi-level-4, ...). */
const MISTY_OWN_ENGINE_ID = /^misty-/;

export type LiveSeatProfile = {
  handle?: string;
  botId?: string;
  champions?: Champion[];
  // The account's verified title and flair (#1083), present only beside a
  // handle and already gated like it on the seat token (seat-decorations.ts).
  title?: PlayerTitle;
  flair?: FlairKey;
};

export function liveSeatProfileIdentity(
  engineClientId: string | null,
  userHandle: string | null,
  pveBotId?: string | null,
  decorations?: SeatDecorations | null,
): LiveSeatProfile {
  if (engineClientId) {
    // Same order as liveSeatEngineName: the name and the page it links to come
    // from one source.
    const bot = pveBotId ? firstPartyBotForId(pveBotId) : firstPartyBotForEngine(engineClientId);
    if (bot) return { botId: bot.id };
    // Misty's own engines outside the explicit attribution map still link her
    // profile; this display fallback does not assign a persisted bot identity.
    return MISTY_OWN_ENGINE_ID.test(engineClientId) ? { botId: 'misty' } : {};
  }
  if (!userHandle) return {};
  return {
    handle: userHandle,
    ...(decorations?.userTitle ? { title: decorations.userTitle } : {}),
    ...(decorations?.userFlair ? { flair: decorations.userFlair } : {}),
  };
}

/** The engine a first-party bot currently fronts for a variant, or null when it
 *  does not play that variant (or the bot is not first-party). */
export function firstPartyBotEngineFor(botId: string, gameSpecId: string): string | null {
  return firstPartyBotForId(botId)?.engines[gameSpecId] ?? null;
}
