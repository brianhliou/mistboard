import type { GameSpecId, TimeControlId } from '@mistboard/game';
import { CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS } from '@mistboard/game/chinese-checkers-levels';
import { FFQ_BANQI_LADDER } from '@mistboard/game/ffq-banqi-levels';
import {
  BANQI_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  canonicalVariantOrderIndex,
  DUCK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  GAME_SPECS,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  isPublicGameSpec,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from '@mistboard/game/game-specs';
import { GO_BOT_LEVELS, goBotDisplayName, goBotEngineId } from '@mistboard/game/go-bot-levels';
import { JUNGLE_CLASSICAL_POLICIES } from '@mistboard/game/jungle-classical-levels';
import {
  defaultEngineTimeControl,
  isAllowedEngineTimeControl,
  TIME_CONTROLS,
} from '@mistboard/game/time-controls';
import type { BotPlayTarget } from './bot-play.js';
import { MISTY_DUCK_XIANGQI_ENGINE_ID } from './duck-xiangqi-engine-access.js';

// One small merchandising policy shared by the Lobby rows and Quick Pairing's
// Computer chips. Room creation remains server-authoritative.

// Standard chess is study-only, with no play setup or bot.
export type LandingBotGameSpecId = Exclude<GameSpecId, 'chess'>;

export type LandingBotOffer = {
  botId: string;
  botName: string;
  gameSpecId: LandingBotGameSpecId;
  timeControlId: TimeControlId;
};

const ROTATION_BUCKET_MS = 6 * 60 * 60 * 1_000;

// Launch eligibility comes from the same publicSurface switch as the lobby
// and /api/bots. Runtime menu flags are checked by the caller.
export const LANDING_BOT_GAME_SPEC_IDS: readonly LandingBotGameSpecId[] = GAME_SPECS.filter(
  (spec) => spec.runtimeStatus === 'live' && isPublicGameSpec(spec.id),
)
  .map((spec) => spec.id)
  .filter((id): id is LandingBotGameSpecId => id !== 'chess')
  .sort((a, b) => canonicalVariantOrderIndex(a) - canonicalVariantOrderIndex(b));

// Each bucket shows xiangqi and jieqi plus four of these six, keeping six
// distinct variants on the hero shelf. Stepping four along the ring repeats
// after three buckets; each ring variant appears in two of the three, and any
// two consecutive buckets cover the whole shelf. Fog games stay in the Play
// setup dialog's bot roster. Where the play menu does not offer Xiangqi Mahjong,
// the hero fills its slot from the rest of this shelf.
const ROTATING_ANCHOR: LandingBotGameSpecId = JIEQI_SPEC_ID;
const ROTATING_RING: readonly LandingBotGameSpecId[] = [
  BANQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  JUNGLE_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
];
const ROTATING_WINDOW = 4;

// Backfill uses the hero shelf too, so an unavailable variant cannot bring a
// fog bot back into the hero from the broader Play panel roster.
export const LANDING_HERO_BOT_GAME_SPEC_IDS: readonly LandingBotGameSpecId[] = [
  XIANGQI_SPEC_ID,
  ROTATING_ANCHOR,
  ...ROTATING_RING,
];

// Xiangqi's Lobby block is a fixed difficulty ladder, not a rotation: the rungs
// never change, so a returning player can climb them ("beat Level 5, try Level
// 8") and the Rating column reads as one ascending gradient instead of three
// unrelated numbers. Keep this ascending; the rows render in this order.
// Pikafish is deliberately not a rung: it is the separate elite challenge in
// the setup dialog's engine list, not a step on the human ladder.
const XIANGQI_LADDER_LEVELS = [2, 5, 8] as const;

// Which level the "Computer" control hands a xiangqi player (#365). With the
// middle rung as the fixed default, 38% of started xiangqi games ever finished
// and the commonest ending sitewide was red resigning after four moves, so a
// device with no remembered xiangqi engine (no bot game started here) gets the
// bottom rung. A remembered Fairy-Stockfish level is kept, so a player climbs
// by choosing; a remembered non-ladder engine (Pikafish) means a returning
// player who is not a newcomer, who gets the middle rung. Quick Pairing's chip
// shows no name, so the control must still never rotate on its own.
export const XIANGQI_FIRST_GAME_LEVEL = 2;
const XIANGQI_RETURNING_LEVEL = 5;
const DUCK_XIANGQI_LEVEL = 4;
const CRAZYHOUSE_XIANGQI_LEVEL = 4;
// Jieqi follows the xiangqi rule (Pikafish Level 1..7; level 8 is Pikafish
// itself). On the middle rung a first jieqi game was Level 4 while a first
// xiangqi game was Level 2; a third of first games were abandoned from a lost
// position around ply 27 and next-day return was 14/91 (2026-10-06). So a
// device with no remembered jieqi bot gets Level 2, which /bots marks "Start
// here"; a remembered Pikafish level is kept; any other remembered engine
// (full-strength Pikafish, AB-JChess, jqe) is a returning player and gets Level 4.
export const JIEQI_FIRST_GAME_LEVEL = 2;
const JIEQI_RETURNING_LEVEL = 4;
const LADDER_BOT_ID_PREFIX = 'fairy-stockfish-level-';
const XIANGQI_ENGINE_ID_PREFIX = 'fairy-stockfish-xiangqi-level-';

// The Lobby rows rotate their rung and clock by bucket; Quick Pairing's chip
// does not (landingBotOffer), because the chip shows neither a name nor, for
// xiangqi, a level, so a rotating chip would move a player without telling them
// (#365). A row says both, so it can vary.
//
// Rungs stay within one step of the calibrated tier. Every rated ladder puts
// Level 4 at random+400 (fortress, duck, atomic 2026-09-15), so a bucket that
// showed Level 7 would be a worse first game than a stable Level 4; the band
// is variety for a returning player, not a re-tuning. The rung cycle is three.
const LOBBY_LEVEL_OFFSETS = [0, -1, 1] as const;

// The per-variant PvE memory holds a bot id after a one-click start (bot-play.ts)
// and an engine id after a setup-dialog pick. The dialog lists engines, so a
// remembered jieqi bot is mapped back to its engine here; otherwise it misses the
// menu and a player who last played Pikafish reopens the dialog on the default. Same
// for the jungle top seat: its bot is 'katago', its engine 'katago-jungle'. And
// for xiangqi: a one-click start remembers 'fairy-stockfish-level-N' or
// 'pikafish', which the dialog lists as 'fairy-stockfish-xiangqi-level-N' and
// 'pikafish-xiangqi-level-8'; unmapped, a homepage Level 5 player reopened the
// dialog on the newcomer default.
export function pveEngineIdForRememberedPick(gameSpecId: string, id: string): string {
  if (gameSpecId === GOMOKU_SPEC_ID)
    return id === 'rapfi' || id === 'rapfi-strongest' ? 'rapfi-level-8' : id;
  if (gameSpecId === JUNGLE_SPEC_ID) return id === 'katago' ? 'katago-jungle' : id;
  if (gameSpecId === DUCK_XIANGQI_SPEC_ID)
    return id === 'misty' ? MISTY_DUCK_XIANGQI_ENGINE_ID : id;
  if (gameSpecId === XIANGQI_SPEC_ID) {
    if (id === 'pikafish') return 'pikafish-xiangqi-level-8';
    if (id === 'general-blunder') return 'fairy-stockfish-xiangqi-worst';
    const level = fairyStockfishLevel(id);
    return level === null ? id : `${XIANGQI_ENGINE_ID_PREFIX}${level}`;
  }
  if (gameSpecId !== JIEQI_SPEC_ID) return id;
  if (id === 'pikafish') return 'pikafish-jieqi-strongest';
  if (id === 'ab-jchess') return 'ab-jchess-jieqi';
  if (id === 'jqe') return 'jqe-jieqi';
  const level = /^pikafish-level-(\d+)$/.exec(id)?.[1];
  return level ? `pikafish-jieqi-level-${level}` : id;
}

/** The engine a ladder rung seats, which is what its clocks depend on (#1484). */
export function rungEngineId(gameSpecId: string, rung: LandingBotRung): string | undefined {
  return (
    rung.engineId ?? (rung.botId ? pveEngineIdForRememberedPick(gameSpecId, rung.botId) : undefined)
  );
}

export type LandingBotOfferContext = {
  /** The xiangqi engine this device last started a bot game against, if any. */
  rememberedXiangqiBotId?: string | null;
  /** The jieqi bot or engine this device last started a game against, if any. */
  rememberedJieqiBotId?: string | null;
};

export function fairyStockfishLevel(botId: string | null | undefined): number | null {
  if (!botId?.startsWith(LADDER_BOT_ID_PREFIX)) return null;
  const level = Number.parseInt(botId.slice(LADDER_BOT_ID_PREFIX.length), 10);
  return Number.isInteger(level) && level >= 1 && level <= 8 ? level : null;
}

// The setup dialog remembers the engine id ('fairy-stockfish-xiangqi-level-N'),
// a one-click start the bot id ('fairy-stockfish-level-N'); both are the rung.
export function xiangqiPrimaryLevel(rememberedBotId: string | null | undefined): number {
  if (!rememberedBotId) return XIANGQI_FIRST_GAME_LEVEL;
  const engineLevel = rememberedBotId.startsWith(XIANGQI_ENGINE_ID_PREFIX)
    ? fairyStockfishLevel(
        `${LADDER_BOT_ID_PREFIX}${rememberedBotId.slice(XIANGQI_ENGINE_ID_PREFIX.length)}`,
      )
    : null;
  return fairyStockfishLevel(rememberedBotId) ?? engineLevel ?? XIANGQI_RETURNING_LEVEL;
}

// The /play setup dialog's default engine for a device with nothing remembered:
// the same first-game rung the homepage offers, so the two cannot drift.
export const XIANGQI_FIRST_GAME_ENGINE_ID = `fairy-stockfish-xiangqi-level-${XIANGQI_FIRST_GAME_LEVEL}`;
export const JIEQI_FIRST_GAME_ENGINE_ID = `pikafish-jieqi-level-${JIEQI_FIRST_GAME_LEVEL}`;

// The jieqi memory holds a bot id after a one-click start (`pikafish-level-N`)
// and an engine id after a setup-dialog pick (`pikafish-jieqi-level-N`); both
// name the same rung.
export function pikafishJieqiLevel(id: string | null | undefined): number | null {
  const match = /^pikafish-(?:jieqi-)?level-(\d+)$/.exec(id ?? '');
  if (!match) return null;
  const level = Number.parseInt(match[1]!, 10);
  return level >= 1 && level <= JIEQI_LADDER_TOP_LEVEL ? level : null;
}

export function jieqiPrimaryLevel(rememberedBotId: string | null | undefined): number {
  if (!rememberedBotId) return JIEQI_FIRST_GAME_LEVEL;
  return pikafishJieqiLevel(rememberedBotId) ?? JIEQI_RETURNING_LEVEL;
}

export function landingBotRotationBucket(now: Date = new Date()): number {
  return Math.floor(now.getTime() / ROTATION_BUCKET_MS);
}

// Xiangqi and jieqi are in every lineup. Four other slots slide along the
// six-variant ring; any two consecutive buckets cover all eight hero variants.
export function landingBotLineup(bucket: number): readonly LandingBotGameSpecId[] {
  const start = positiveModulo(bucket, ROTATING_RING.length) * ROTATING_WINDOW;
  const rotating = Array.from(
    { length: ROTATING_WINDOW },
    (_, i) => ROTATING_RING[(start + i) % ROTATING_RING.length]!,
  );
  return [XIANGQI_SPEC_ID, ROTATING_ANCHOR, ...rotating];
}

// The canonical offer for a variant: which opponent the Quick Pairing chip
// starts. It does not rotate; the Lobby row's variation is layered on top of it
// by landingLobbyBotOffer.
export function landingBotOffer(
  gameSpecId: string,
  context: LandingBotOfferContext = {},
): LandingBotOffer | null {
  if (!isLandingBotGameSpecId(gameSpecId)) return null;
  if (gameSpecId === XIANGQI_SPEC_ID) {
    return fsfOffer(gameSpecId, xiangqiPrimaryLevel(context.rememberedXiangqiBotId));
  }
  if (gameSpecId === DUCK_XIANGQI_SPEC_ID) return fsfOffer(gameSpecId, DUCK_XIANGQI_LEVEL);
  if (gameSpecId === CRAZYHOUSE_XIANGQI_SPEC_ID) {
    return fsfOffer(gameSpecId, CRAZYHOUSE_XIANGQI_LEVEL);
  }
  if (gameSpecId === JIEQI_SPEC_ID) {
    const level = jieqiPrimaryLevel(context.rememberedJieqiBotId);
    return {
      botId: `pikafish-level-${level}`,
      botName: `Pikafish Level ${level}`,
      gameSpecId,
      timeControlId: offerPace(gameSpecId),
    };
  }
  if (gameSpecId === GOMOKU_SPEC_ID) {
    return {
      botId: 'rapfi-level-1',
      botName: 'Rapfi Level 1',
      gameSpecId,
      timeControlId: offerPace(gameSpecId),
    };
  }
  // Chinese Checkers plays its own search, one bot per level (#1232), named
  // Misty Level N; the shared misty profile does not play it.
  if (gameSpecId === CHINESE_CHECKERS_SPEC_ID) {
    return {
      botId: 'chinese-checkers-level-1',
      botName: 'Misty Level 1',
      gameSpecId,
      timeControlId: offerPace(gameSpecId),
    };
  }
  if (gameSpecId === GO_SPEC_ID) {
    return {
      botId: goBotEngineId(1),
      botName: goBotDisplayName(1),
      gameSpecId,
      timeControlId: offerPace(gameSpecId),
    };
  }
  return { botId: 'misty', botName: 'Misty', gameSpecId, timeControlId: offerPace(gameSpecId) };
}

// The Lobby row and the Quick Pairing chip must advertise the clock the click
// will actually start, so this mirrors the picker's preselection exactly: the
// shared bot default (defaultEngineTimeControl): 10+5 unless a variant names its
// own. It clears the fog engines' increment floor (#283), and guests could not
// finish a full-board game at 3+2.
function offerPace(gameSpecId: LandingBotGameSpecId): TimeControlId {
  return defaultEngineTimeControl(gameSpecId).id;
}

export type LandingLobbyBotOfferContext = {
  bucket: number;
  /** The paces this variant's PvE picker offers, in ladder order. The row must
   *  never advertise a clock the picker (and so the create route) would not
   *  start; the caller owns that set. */
  allowedPaces: readonly TimeControlId[];
};

// The Lobby row for a variant in one bucket. Same opponent family as the
// canonical offer, with the rung and the clock rotated:
//   - a Fairy-Stockfish rung moves within LOBBY_LEVEL_OFFSETS of its tier;
//     Misty and Pikafish have no rungs and stay put;
//   - the clock walks the variant's allowed paces AT OR SLOWER THAN the bot
//     default. Never faster: the default is the pace a first game is dropped
//     into (bot games moved to 10+5 because guests flagged a third of their
//     xiangqi and jieqi games at 3+2), so a rotation below it would
//     re-introduce the flagging the default was set to stop. Classical is
//     left out: a bot row is the quick way in, and 30+20 is a pick for the
//     setup window, so every row advertises 10+5 today.
// Rung and clock advance on different strides, so a variant with three of
// each shows every pairing over nine buckets instead of the same three.
export function landingLobbyBotOffer(
  gameSpecId: string,
  context: LandingLobbyBotOfferContext,
): LandingBotOffer | null {
  const base = landingBotOffer(gameSpecId);
  if (!base) return null;
  // Phase by shelf position so the rows sharing a bucket do not all sit on the
  // same offset and the same clock.
  const phase = LANDING_BOT_GAME_SPEC_IDS.indexOf(base.gameSpecId);
  const level = fairyStockfishLevel(base.botId);
  const rung =
    level === null
      ? null
      : clampLevel(
          level +
            LOBBY_LEVEL_OFFSETS[
              positiveModulo(context.bucket + phase, LOBBY_LEVEL_OFFSETS.length)
            ]!,
        );
  const paces = lobbyPaces(base.gameSpecId, context.allowedPaces);
  const paceStride = Math.floor(context.bucket / LOBBY_LEVEL_OFFSETS.length);
  const timeControlId =
    paces[positiveModulo(paceStride + phase, paces.length)] ?? base.timeControlId;
  return rung === null
    ? { ...base, timeControlId }
    : { ...fsfOffer(base.gameSpecId, rung), timeControlId };
}

function lobbyPaces(
  gameSpecId: LandingBotGameSpecId,
  allowedPaces: readonly TimeControlId[],
): readonly TimeControlId[] {
  const botDefault = offerPace(gameSpecId);
  const floor = TIME_CONTROLS.findIndex((tc) => tc.id === botDefault);
  const slowEnough = TIME_CONTROLS.filter(
    (tc, index) =>
      index >= floor &&
      tc.timeClass !== 'classical' &&
      allowedPaces.includes(tc.id) &&
      isAllowedEngineTimeControl(gameSpecId, tc),
  ).map((tc) => tc.id);
  return slowEnough.length > 0 ? slowEnough : [botDefault];
}

function clampLevel(level: number): number {
  return Math.min(8, Math.max(1, level));
}

// The Lobby carries the whole Xiangqi ladder at once, weakest rung first. Quick
// Pairing starts the level the device last chose (the bottom rung on a first
// visit), so "the computer" is always a step on this same ladder.
export function landingXiangqiBotOffers(): readonly LandingBotOffer[] {
  return XIANGQI_LADDER_LEVELS.map((level) => fsfOffer(XIANGQI_SPEC_ID, level));
}

function fsfOffer(gameSpecId: LandingBotGameSpecId, level: number): LandingBotOffer {
  return {
    botId: `fairy-stockfish-level-${level}`,
    botName: `Fairy-Stockfish Level ${level}`,
    gameSpecId,
    timeControlId: offerPace(gameSpecId),
  };
}

function isLandingBotGameSpecId(gameSpecId: string): gameSpecId is LandingBotGameSpecId {
  return (LANDING_BOT_GAME_SPEC_IDS as readonly string[]).includes(gameSpecId);
}

function positiveModulo(value: number, divisor: number): number {
  return ((Math.trunc(value) % divisor) + divisor) % divisor;
}

// ── The homepage play panel's level stepper ──
// Every public bot a variant can be played against, weakest first, so the
// stepper walks the real ladder: xiangqi's Fairy-Stockfish Levels 1-8 then
// full-strength Pikafish; jieqi's Pikafish Levels 1-8 (Level 8 is the
// `pikafish` bot, the strongest Pikafish setting), then jqe where the server can
// seat it, then AB-JChess on top; the other
// Fairy-Stockfish variants Levels 1-8; jungle Misty then KataGo;
// Banqi, TK and Flip Jungle Misty Levels 1-8 (L8 only with its net); Chinese
// Checkers its own Misty Levels 1-7; Go 9x9 Go Bot Levels 1-8; Gomoku Rapfi Levels 1-8; the
// remaining house-built variants a single Misty. Numbered Misty rungs select
// an engine tier, matching the setup dialog; TK creates by engine id alone.
export type LandingBotRung = BotPlayTarget & {
  /** Ladder level when the rung is a numbered level; null for a named bot. */
  level: number | null;
  /** Display name for a named rung (Pikafish, AB-JChess, jqe, Misty). */
  name: string;
  /** The engine family behind the rung, shown under the level. */
  engine:
    | 'Fairy-Stockfish'
    | 'Pikafish'
    | 'AB-JChess'
    | 'jqe'
    | 'KataGo'
    | 'Misty'
    | 'Rapfi'
    | 'Bot';
  /** The trained net it evaluates with, shown as a tag under the name. NNUE:
   *  xiangqi Fairy-Stockfish Level 8 (the official xiangqi net), xiangqi
   *  Pikafish, AB-JChess and jqe; the jieqi Pikafish levels run classical, its jieqi
   *  branch has never had weights. KataGo plays a ResNet under MCTS, which is a
   *  neural net but not an NNUE, so it gets the general tag. Banqi and Flip
   *  Jungle L8 use the general neural tag too. */
  net: 'nnue' | 'neural' | null;
  /** The engine needs a binary and net the server box may lack (KataGo), or a flag
   *  that can be off (jqe, MISTBOARD_JQE_ENABLED), so the rung is offered only where
   *  GET /api/bots reports it playable, or /api/engines/playable lists its tier. */
  gated?: boolean;
};

const FSF_LADDER_SPECS: readonly LandingBotGameSpecId[] = [
  XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
];
const JIEQI_LADDER_TOP_LEVEL = 7;

const NO_PLAYABLE_BOTS: ReadonlySet<string> = new Set();

// `playable` holds bot ids from GET /api/bots; `playableEngines` holds runtime
// tier ids from GET /api/engines/playable. Only gated rungs consult them; until
// the roster arrives, or where the box lacks the engine, a gated rung is left
// off and the ladder is what every box can serve.
export function landingBotLadder(
  gameSpecId: string,
  playable: ReadonlySet<string> = NO_PLAYABLE_BOTS,
  playableEngines: ReadonlySet<string> = NO_PLAYABLE_BOTS,
): readonly LandingBotRung[] {
  if (gameSpecId === FFQ_BANQI_SPEC_ID) {
    return FFQ_BANQI_LADDER.map(
      (rung): LandingBotRung => ({
        engineId: rung.id,
        level: rung.level,
        name: `Misty Level ${rung.level}`,
        engine: 'Misty',
        net: null,
        gated: true,
      }),
    ).filter((rung) => playableEngines.has(rung.engineId!));
  }
  if (!isLandingBotGameSpecId(gameSpecId)) return [];
  if (gameSpecId === THREE_KINGDOMS_BANQI_SPEC_ID) {
    // TK's setup creates by engine id, without botId: Misty's public profile
    // does not list TK and resolveBotRoomRequest would reject that pairing.
    // Unlike Banqi, L7 has a numbered id too. Every search tier depends on
    // runtime assets, so use exactly the server's roster (L8 also needs NNUE).
    return Array.from(
      { length: 8 },
      (_, i): LandingBotRung => ({
        engineId: `misty-three-kingdoms-banqi-level-${i + 1}`,
        level: i + 1,
        name: `Misty Level ${i + 1}`,
        engine: 'Misty',
        net: i === 7 ? 'nnue' : null,
        gated: true,
      }),
    ).filter((rung) => playableEngines.has(rung.engineId!));
  }
  if (gameSpecId === GOMOKU_SPEC_ID) {
    return Array.from(
      { length: 8 },
      (_, i): LandingBotRung => ({
        botId: `rapfi-level-${i + 1}`,
        level: i + 1,
        name: `Rapfi Level ${i + 1}`,
        engine: 'Rapfi',
        net: null,
      }),
    );
  }
  // Levels 1-7 of our own search; level 8 is reserved and not offered.
  if (gameSpecId === CHINESE_CHECKERS_SPEC_ID) {
    return CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS.map(
      (level): LandingBotRung => ({
        botId: `chinese-checkers-level-${level}`,
        level,
        name: `Misty Level ${level}`,
        engine: 'Misty',
        net: null,
      }),
    );
  }
  // KataGo plays every level (decided 2026-12-13); the seat name is the same
  // family all the way up (go-bot.ts).
  if (gameSpecId === GO_SPEC_ID) {
    return GO_BOT_LEVELS.map(
      (level): LandingBotRung => ({
        botId: goBotEngineId(level),
        level,
        name: goBotDisplayName(level),
        engine: 'KataGo',
        net: null,
      }),
    );
  }
  if (gameSpecId === BANQI_SPEC_ID || gameSpecId === JUNGLE_FLIP_SPEC_ID) {
    const base = gameSpecId === BANQI_SPEC_ID ? 'misty-banqi' : 'misty-jungle-flip';
    return Array.from(
      { length: 8 },
      (_, i): LandingBotRung => ({
        botId: 'misty',
        engineId: i === 6 ? base : `${base}-level-${i + 1}`,
        level: i + 1,
        name: `Misty Level ${i + 1}`,
        engine: 'Misty',
        net: i === 7 ? 'nnue' : null,
        ...(i === 7 ? { gated: true } : {}),
      }),
    ).filter((rung) => !rung.gated || playableEngines.has(rung.engineId!));
  }
  if (FSF_LADDER_SPECS.includes(gameSpecId)) {
    const levels: LandingBotRung[] = Array.from({ length: 8 }, (_, i) => ({
      botId: `${LADDER_BOT_ID_PREFIX}${i + 1}`,
      level: i + 1,
      name: `Fairy-Stockfish Level ${i + 1}`,
      engine: 'Fairy-Stockfish',
      net: gameSpecId === XIANGQI_SPEC_ID && i + 1 === 8 ? 'nnue' : null,
    }));
    if (gameSpecId === XIANGQI_SPEC_ID) {
      // General Blunder plays its worst move (2026-10-17): off the ladder, so
      // it sits below Level 1, as on /bots, and is named rather than numbered.
      levels.unshift({
        botId: 'general-blunder',
        level: null,
        name: 'General Blunder',
        engine: 'Fairy-Stockfish',
        net: null,
      });
      levels.push({
        botId: 'pikafish',
        level: null,
        name: 'Pikafish',
        engine: 'Pikafish',
        net: 'nnue',
      });
    }
    // Misty's own engine, beside the ladder it does not replace: one level, and
    // only where the server has its binary and net.
    if (gameSpecId === DUCK_XIANGQI_SPEC_ID && playableEngines.has(MISTY_DUCK_XIANGQI_ENGINE_ID)) {
      levels.push({
        botId: 'misty',
        engineId: MISTY_DUCK_XIANGQI_ENGINE_ID,
        level: 8,
        name: 'Misty Level 8',
        engine: 'Misty',
        net: 'nnue',
        gated: true,
      });
    }
    return levels;
  }
  if (gameSpecId === JIEQI_SPEC_ID) {
    const rungs: LandingBotRung[] = [
      ...Array.from({ length: JIEQI_LADDER_TOP_LEVEL }, (_, i) => ({
        botId: `pikafish-level-${i + 1}`,
        level: i + 1,
        name: `Pikafish Level ${i + 1}`,
        engine: 'Pikafish' as const,
        net: null,
      })),
      // The jieqi ladder's top numbered rung is the `pikafish` bot itself
      // (pikafish-jieqi-strongest on the server), shown as Level 8.
      {
        botId: 'pikafish',
        level: JIEQI_LADDER_TOP_LEVEL + 1,
        name: 'Pikafish Level 8',
        engine: 'Pikafish',
        net: null,
      },
      // jqe (2026-10-16), one rung under AB-JChess since AB-JChess-20261031 took the top
      // back: gated on the server's MISTBOARD_JQE_ENABLED, which prod has on, so
      // /api/bots lists it; where the flag is off the rung is left out.
      { botId: 'jqe', level: null, name: 'jqe', engine: 'jqe', net: 'nnue', gated: true },
      { botId: 'ab-jchess', level: null, name: 'AB-JChess', engine: 'AB-JChess', net: 'nnue' },
    ];
    return rungs.filter(
      (rung) => !rung.gated || (rung.botId !== undefined && playable.has(rung.botId)),
    );
  }
  const misty: LandingBotRung = {
    botId: 'misty',
    level: null,
    name: 'Misty',
    engine: 'Misty',
    net: null,
  };
  if (gameSpecId === JUNGLE_SPEC_ID) {
    // Misty stays the starter (the canonical offer); KataGo (#434) is the
    // stronger rung above it. Its net is a ResNet, not an NNUE (see net).
    const katago: LandingBotRung = {
      botId: 'katago',
      level: null,
      name: 'KataGo',
      engine: 'KataGo',
      net: 'neural',
      gated: true,
    };
    const levels: LandingBotRung[] = JUNGLE_CLASSICAL_POLICIES.filter(
      (tier) => tier.level === 7 || playableEngines.has(tier.id),
    ).map((tier) => ({
      botId: 'misty',
      engineId: tier.id,
      level: tier.level,
      name: `Misty Level ${tier.level}`,
      engine: 'Misty',
      net: null,
    }));
    return [...levels, katago].filter((rung) => !rung.gated || playable.has(rung.botId!));
  }
  return [misty];
}

// Minimal slice of GET /api/bots: each bot's per-variant play options.
export type LandingBotRosterPlayOptions = {
  id: string;
  playOptions?: readonly { gameSpecId: string; playable: boolean }[];
};

/** Bot ids the server can seat, per variant, from the GET /api/bots roster. */
export function playableBotIdsBySpec(
  bots: readonly LandingBotRosterPlayOptions[],
): Map<string, ReadonlySet<string>> {
  const bySpec = new Map<string, Set<string>>();
  for (const bot of bots) {
    for (const option of bot.playOptions ?? []) {
      if (!option.playable) continue;
      let ids = bySpec.get(option.gameSpecId);
      if (!ids) {
        ids = new Set();
        bySpec.set(option.gameSpecId, ids);
      }
      ids.add(bot.id);
    }
  }
  return bySpec;
}

// The rung a remembered pick lands on: a bot id from a one-click start, or the
// engine id the setup dialog stored for jieqi or jungle (pveEngineIdForRememberedPick's
// inverse). Anything unrecognised returns -1 and the caller uses its default.
export function landingBotLadderIndex(
  ladder: readonly LandingBotRung[],
  remembered: string | null | undefined,
): number {
  if (!remembered) return -1;
  // The retired separate Rapfi choice now has the same policy as Level 8.
  if (remembered === 'rapfi' || remembered === 'rapfi-strongest') {
    return ladder.findIndex((rung) => rung.botId === 'rapfi-level-8');
  }
  const tier = ladder.findIndex((rung) => rung.engineId === remembered);
  if (tier >= 0) return tier;
  // Old one-click Misty picks meant the legacy engine, now Level 7. Where she has
  // a single level (Duck Xiangqi), it is that one.
  if (remembered === 'misty') {
    const hers = ladder.filter((rung) => rung.engine === 'Misty' && rung.engineId);
    if (hers.length === 1) return ladder.indexOf(hers[0]!);
    if (hers.length > 1) return ladder.findIndex((rung) => rung.level === 7);
  }
  const direct = ladder.findIndex((rung) => rung.botId === remembered);
  if (direct >= 0) return direct;
  const jieqiLevel = /^pikafish-jieqi-level-(\d+)$/.exec(remembered)?.[1];
  const botId = jieqiLevel
    ? `pikafish-level-${jieqiLevel}`
    : remembered === 'pikafish-jieqi-strongest'
      ? 'pikafish'
      : remembered === 'ab-jchess-jieqi'
        ? 'ab-jchess'
        : remembered === 'jqe-jieqi'
          ? 'jqe'
          : remembered === 'katago-jungle'
            ? 'katago'
            : remembered === 'fairy-stockfish-xiangqi-worst'
              ? 'general-blunder'
              : null;
  return botId ? ladder.findIndex((rung) => rung.botId === botId) : -1;
}
