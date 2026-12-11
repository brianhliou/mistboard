// Ordered playable bot ladders per public variant: one shared source of truth
// for bot-ladder achievements (packages/game/src/achievements.ts), server win
// derivation (apps/server/src/persistence-achievements.ts), and postgame
// next-level challenge nudges (apps/web/src/postgame-bot-ladder.ts).
//
// Decided 2026-12-07: one upgrading achievement family per launched variant
// that has playable bots (not split by time control). Off-ladder bots (such as
// General Blunder) and retired or unlaunched variants (Fortress, Atomic,
// Mahjong) stay out. A ladder is part of launching a variant with bots:
// apps/web/src/variant-conformance.test.ts fails while a launched variant
// offers a bot that no rung here covers. Chinese checkers and Go joined on
// 2026-12-11.

import { CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS } from './chinese-checkers-room.js';
import { FFQ_BANQI_LADDER } from './ffq-banqi-levels.js';
import {
  BANQI_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  type GameSpecId,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  isPublicGameSpec,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from './game-specs.js';
import { GO_BOT_LEVELS, goBotDisplayName, goBotEngineId } from './go-bot.js';
import { JUNGLE_CLASSICAL_POLICIES } from './jungle-classical-levels.js';

export type BotLadderMetal = 'bronze' | 'silver' | 'gold' | 'platinum';

// Decided 2026-12-07: bot ladders start fresh from launch so returning players
// climb from rung 0 and experience the notifications and nudges rather than
// receiving a silent historical backfill.
export const BOT_LADDER_LAUNCH_AT = '2026-12-09T01:00:00Z';

export type BotLadderRung = {
  /** 1-based ordinal rung on this variant's ladder (weakest = 1, strongest = N). */
  rung: number;
  /** Canonical engineId for starting a PvE room against this rung. */
  engineId: string;
  /** Player-facing opponent name (matches setup / live seat label). */
  name: string;
  /** Compact rung label (e.g. "Level 4", "Pikafish", "AB-JChess", "Misty"). */
  shortLabel: string;
  /** Metallic tier earned at this rung. */
  metal: BotLadderMetal;
  /** Engine IDs (canonical + retired aliases) that satisfy this rung. */
  matchEngineIds: readonly string[];
  /** Optional engine-id prefixes (e.g. 'python-v2' for Fog Chess Misty builds). */
  matchEngineIdPrefixes?: readonly string[];
  /** Optional legacy/fallback bot IDs when game_participants.engine_id is null
   *  (or for single-bot variants where one bot identity owns the ladder). */
  matchBotIds?: readonly string[];
};

export type BotLadderDefinition = {
  /** Achievement family ID, e.g. 'bot-ladder-xiangqi'. */
  id: string;
  gameSpecId: GameSpecId;
  /** Legacy games.variant aliases (e.g. ['fog'] for 'dark-chess'). */
  variantAliases?: readonly string[];
  /** Weakest (rung 1) to strongest (rung N). */
  rungs: readonly BotLadderRung[];
};

/**
 * Metal progression across a ladder of length `totalRungs`:
 * - 7-9 rungs: 1-2 bronze, 3-4 silver, 5-6 gold, 7+ platinum.
 * - Shorter ladders (1-4 rungs): scale proportionally so max rung reaches platinum.
 */
export function botLadderMetalForRung(rung: number, totalRungs: number): BotLadderMetal {
  if (totalRungs <= 1) return 'platinum';
  if (totalRungs === 2) return rung >= 2 ? 'platinum' : 'gold';
  if (totalRungs === 3) return rung === 1 ? 'silver' : rung === 2 ? 'gold' : 'platinum';
  if (totalRungs === 4) {
    return (['bronze', 'silver', 'gold', 'platinum'] as const)[Math.max(0, Math.min(3, rung - 1))]!;
  }
  if (rung <= 2) return 'bronze';
  if (rung <= 4) return 'silver';
  if (rung <= 6) return 'gold';
  return 'platinum';
}

type RungSpec = Omit<BotLadderRung, 'rung' | 'metal' | 'matchEngineIds'> & {
  extraEngineIds?: readonly string[];
};

function buildLadder(
  gameSpecId: GameSpecId,
  specs: readonly RungSpec[],
  options: { variantAliases?: readonly string[] } = {},
): BotLadderDefinition {
  const total = specs.length;
  return {
    id: `bot-ladder-${gameSpecId}`,
    gameSpecId,
    ...(options.variantAliases ? { variantAliases: options.variantAliases } : {}),
    rungs: specs.map((spec, index): BotLadderRung => {
      const rung = index + 1;
      const { extraEngineIds, ...rest } = spec;
      return {
        ...rest,
        rung,
        metal: botLadderMetalForRung(rung, total),
        matchEngineIds: [spec.engineId, ...(extraEngineIds ?? [])],
      };
    }),
  };
}

const LEVELS_1_TO_8 = [1, 2, 3, 4, 5, 6, 7, 8] as const;

const ALL_BOT_LADDERS: readonly BotLadderDefinition[] = [
  buildLadder(XIANGQI_SPEC_ID, [
    ...LEVELS_1_TO_8.map(
      (level): RungSpec => ({
        engineId: `fairy-stockfish-xiangqi-level-${level}`,
        name: `Fairy-Stockfish Level ${level}`,
        shortLabel: `Level ${level}`,
        matchBotIds: [`fairy-stockfish-level-${level}`, `fairy-stockfish-xiangqi-level-${level}`],
      }),
    ),
    {
      engineId: 'pikafish-xiangqi-level-8',
      name: 'Pikafish',
      shortLabel: 'Pikafish',
      extraEngineIds: ['pikafish-xiangqi-strongest'],
      matchBotIds: ['pikafish', 'pikafish-xiangqi-strongest'],
    },
  ]),
  buildLadder(JIEQI_SPEC_ID, [
    ...([1, 2, 3, 4, 5, 6, 7] as const).map(
      (level): RungSpec => ({
        engineId: `pikafish-jieqi-level-${level}`,
        name: `Pikafish Level ${level}`,
        shortLabel: `Level ${level}`,
        matchBotIds: [`pikafish-level-${level}`],
      }),
    ),
    {
      engineId: 'pikafish-jieqi-strongest',
      name: 'Pikafish Level 8',
      shortLabel: 'Level 8',
      extraEngineIds: ['jqe-jieqi'],
      matchBotIds: ['pikafish', 'pika-jieqi-strongest', 'jqe'],
    },
    {
      engineId: 'ab-jchess-jieqi',
      name: 'AB-JChess',
      shortLabel: 'AB-JChess',
      matchBotIds: ['ab-jchess'],
    },
  ]),
  buildLadder(BANQI_SPEC_ID, [
    ...LEVELS_1_TO_8.map(
      (level): RungSpec => ({
        engineId: level === 7 ? 'misty-banqi' : `misty-banqi-level-${level}`,
        name: `Misty Level ${level}`,
        shortLabel: `Level ${level}`,
        ...(level === 7 ? { extraEngineIds: ['misty-banqi-strong', 'misty-banqi-strongest'] } : {}),
      }),
    ),
  ]),
  buildLadder(
    FFQ_BANQI_SPEC_ID,
    FFQ_BANQI_LADDER.map(
      (tier): RungSpec => ({
        engineId: tier.id,
        name: `Misty Level ${tier.level}`,
        shortLabel: `Level ${tier.level}`,
        // Historical 50k-node L8 maps to today's classical L7.
        ...(tier.level === 7 ? { extraEngineIds: ['misty-ffq-banqi-level-8'] } : {}),
      }),
    ),
  ),
  buildLadder(THREE_KINGDOMS_BANQI_SPEC_ID, [
    ...LEVELS_1_TO_8.map(
      (level): RungSpec => ({
        engineId: `misty-three-kingdoms-banqi-level-${level}`,
        name: `Misty Level ${level}`,
        shortLabel: `Level ${level}`,
        ...(level === 7 ? { extraEngineIds: ['misty-three-kingdoms-banqi'] } : {}),
      }),
    ),
  ]),
  buildLadder(DUCK_XIANGQI_SPEC_ID, [
    ...LEVELS_1_TO_8.map(
      (level): RungSpec => ({
        engineId: `fairy-stockfish-duck-xiangqi-level-${level}`,
        name: `Fairy-Stockfish Level ${level}`,
        shortLabel: `Level ${level}`,
        matchBotIds: [`fairy-stockfish-level-${level}`],
      }),
    ),
  ]),
  buildLadder(CRAZYHOUSE_XIANGQI_SPEC_ID, [
    ...LEVELS_1_TO_8.map(
      (level): RungSpec => ({
        engineId: `fairy-stockfish-crazyhouse-xiangqi-level-${level}`,
        name: `Fairy-Stockfish Level ${level}`,
        shortLabel: `Level ${level}`,
        matchBotIds: [`fairy-stockfish-level-${level}`],
      }),
    ),
  ]),
  buildLadder(DARK_XIANGQI_SPEC_ID, [
    {
      engineId: 'python-fdx-v1.2',
      name: 'Misty',
      shortLabel: 'Misty',
      extraEngineIds: ['python-fdx-v1.1', 'python-fdx-v1.0'],
      matchEngineIdPrefixes: ['python-fdx-'],
      matchBotIds: ['misty'],
    },
  ]),
  buildLadder(
    DARK_CHESS_SPEC_ID,
    [
      {
        engineId: 'python-v2-v1.6',
        name: 'Misty',
        shortLabel: 'Misty',
        extraEngineIds: [
          'python-v2-v1.5',
          'python-v2-v1.4',
          'python-v2-v1.3',
          'python-v2-v1.2',
          'python-v2-v1.1',
          'python-v2-v1.0',
        ],
        matchEngineIdPrefixes: ['python-v2'],
        matchBotIds: ['misty', 'misty-dark-chess'],
      },
    ],
    { variantAliases: ['fog'] },
  ),
  buildLadder(JUNGLE_SPEC_ID, [
    ...JUNGLE_CLASSICAL_POLICIES.map(
      (tier): RungSpec => ({
        engineId: tier.id,
        name: `Misty Level ${tier.level}`,
        shortLabel: `Level ${tier.level}`,
      }),
    ),
    {
      engineId: 'katago-jungle',
      name: 'KataGo',
      shortLabel: 'KataGo',
      matchBotIds: ['katago'],
    },
  ]),
  buildLadder(JUNGLE_FLIP_SPEC_ID, [
    ...LEVELS_1_TO_8.map(
      (level): RungSpec => ({
        engineId: level === 7 ? 'misty-jungle-flip' : `misty-jungle-flip-level-${level}`,
        name: `Misty Level ${level}`,
        shortLabel: `Level ${level}`,
        ...(level === 7 ? { extraEngineIds: ['misty-jungle-flip-level-7'] } : {}),
      }),
    ),
  ]),
  buildLadder(XIANGQI_MAHJONG_SPEC_ID, [
    {
      engineId: 'misty-xiangqi-mahjong',
      name: 'Misty',
      shortLabel: 'Misty',
      matchBotIds: ['misty', 'misty-xiangqi-mahjong'],
    },
  ]),
  buildLadder(GOMOKU_SPEC_ID, [
    ...LEVELS_1_TO_8.map(
      (level): RungSpec => ({
        engineId: `rapfi-level-${level}`,
        name: `Rapfi Level ${level}`,
        shortLabel: `Level ${level}`,
        ...(level === 8 ? { extraEngineIds: ['rapfi-strongest'] } : {}),
        matchBotIds: level === 8 ? ['rapfi-level-8', 'rapfi'] : [`rapfi-level-${level}`],
      }),
    ),
  ]),
  // Seven rungs: level 8 is reserved and has no bot.
  buildLadder(
    CHINESE_CHECKERS_SPEC_ID,
    CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS.map(
      (level): RungSpec => ({
        engineId: `chinese-checkers-level-${level}`,
        name: `Bot Level ${level}`,
        shortLabel: `Level ${level}`,
        matchBotIds: [`chinese-checkers-level-${level}`],
      }),
    ),
  ),
  buildLadder(
    GO_SPEC_ID,
    GO_BOT_LEVELS.map(
      (level): RungSpec => ({
        engineId: goBotEngineId(level),
        name: goBotDisplayName(level),
        shortLabel: `Level ${level}`,
        matchBotIds: [goBotEngineId(level)],
      }),
    ),
  ),
];

/** The ladders players see. A hidden variant's ladder waits for its launch, so
 *  no profile shows medals for a game it cannot name. */
export const BOT_LADDERS: readonly BotLadderDefinition[] = ALL_BOT_LADDERS.filter((ladder) =>
  isPublicGameSpec(ladder.gameSpecId),
);

const LADDER_BY_ID = new Map<string, BotLadderDefinition>(
  BOT_LADDERS.map((ladder) => [ladder.id, ladder]),
);

const LADDER_BY_VARIANT = new Map<string, BotLadderDefinition>();
for (const ladder of BOT_LADDERS) {
  LADDER_BY_VARIANT.set(ladder.gameSpecId, ladder);
  for (const alias of ladder.variantAliases ?? []) {
    LADDER_BY_VARIANT.set(alias, ladder);
  }
}

export function botLadderByFamilyId(familyId: string): BotLadderDefinition | null {
  return LADDER_BY_ID.get(familyId) ?? null;
}

export function botLadderForGameSpec(
  gameSpecId: string | null | undefined,
): BotLadderDefinition | null {
  if (!gameSpecId) return null;
  return LADDER_BY_VARIANT.get(gameSpecId) ?? null;
}

export function botLadderVariantNames(ladders: readonly BotLadderDefinition[]): string[] {
  const names: string[] = [];
  for (const ladder of ladders) {
    if (!names.includes(ladder.gameSpecId)) names.push(ladder.gameSpecId);
    for (const alias of ladder.variantAliases ?? []) {
      if (!names.includes(alias)) names.push(alias);
    }
  }
  return names;
}

function rungMatchesEngineId(rung: BotLadderRung, engineId: string): boolean {
  if (rung.matchEngineIds.includes(engineId)) return true;
  if (rung.matchEngineIdPrefixes?.some((prefix) => engineId.startsWith(prefix))) return true;
  return false;
}

/** Resolve a live engineId (or legacy botId on single-bot variants) to its ladder rung. */
export function botLadderRungForEngine(
  gameSpecId: string | null | undefined,
  engineId: string | null | undefined,
): { ladder: BotLadderDefinition; rung: BotLadderRung } | null {
  if (!engineId) return null;
  const ladder = botLadderForGameSpec(gameSpecId);
  if (!ladder) return null;
  const rung =
    ladder.rungs.find((entry) => rungMatchesEngineId(entry, engineId)) ??
    ladder.rungs.find((entry) => entry.matchBotIds?.includes(engineId)) ??
    null;
  return rung ? { ladder, rung } : null;
}

/**
 * Resolve a persisted PvE opponent seat (from `game_participants`) to its
 * ladder rung. Checks `engine_id` first when present (essential for Misty
 * multi-level ladders whose seats share `subject_id = 'misty'`), then
 * `subject_id` for `engine-version` rows or single-bot / per-level bot rows.
 */
export function matchBotLadderParticipant(input: {
  variant: string;
  botSubjectType: string;
  botSubjectId: string | null;
  botEngineId: string | null;
}): { ladder: BotLadderDefinition; rung: BotLadderRung } | null {
  const ladder = botLadderForGameSpec(input.variant);
  if (!ladder) return null;
  if (input.botEngineId) {
    const byEngine = ladder.rungs.find((entry) => rungMatchesEngineId(entry, input.botEngineId!));
    if (byEngine) return { ladder, rung: byEngine };
  }
  if (input.botSubjectType === 'engine-version' && input.botSubjectId) {
    const bySubjectEngine = ladder.rungs.find((entry) =>
      rungMatchesEngineId(entry, input.botSubjectId!),
    );
    if (bySubjectEngine) return { ladder, rung: bySubjectEngine };
  }
  if (input.botSubjectType === 'bot' && input.botSubjectId && !input.botEngineId) {
    const byBot = ladder.rungs.find((entry) => entry.matchBotIds?.includes(input.botSubjectId!));
    if (byBot) return { ladder, rung: byBot };
  }
  // Single-bot variants (Fog Chess, Fog Xiangqi, Xiangqi Mahjong): a 'bot' seat
  // with Misty's botId still matches even if a future build rolls the engineId.
  if (ladder.rungs.length === 1 && input.botSubjectType === 'bot' && input.botSubjectId) {
    const single = ladder.rungs[0]!;
    if (single.matchBotIds?.includes(input.botSubjectId)) {
      return { ladder, rung: single };
    }
  }
  return null;
}

/**
 * Given the variant and bot engineId of a PvE game just won, return the
 * current rung and the next rung above it (null when the player just beat
 * the top rung). Returns null if the variant has no ladder or the bot is
 * off-ladder (e.g. General Blunder).
 */
export function nextBotLadderRung(
  gameSpecId: string | null | undefined,
  engineId: string | null | undefined,
): { ladder: BotLadderDefinition; current: BotLadderRung; next: BotLadderRung | null } | null {
  const matched = botLadderRungForEngine(gameSpecId, engineId);
  if (!matched) return null;
  const next = matched.ladder.rungs[matched.rung.rung] ?? null;
  return { ladder: matched.ladder, current: matched.rung, next };
}
