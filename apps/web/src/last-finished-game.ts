// The last game this device saw finish from a seat, and the homepage's "Next
// level" target it implies (#1450, decided 2026-12-17).
//
// `lastBotGame()` (pve-memory.ts) records the last bot game *started*, with no
// result, so it cannot say whether the player won. This record is written by
// the postgame bot-ladder controller, which both room stacks call on every
// finished-game render, so it covers every variant without a per-stack hook.
//
// A finished room renders again on reload and on Back, so the record keeps the
// ids of rooms it already took: a room seen before never replaces a newer one,
// and re-renders of the current room change nothing.
import { nextBotLadderRung } from '@mistboard/game/bot-ladders';
import { ladderEngineOffered } from './duck-xiangqi-engine-access.js';

const STORAGE_KEY = 'mistboard:last-finished-game';
const SEEN_ROOM_LIMIT = 20;

export type FinishedGameTimeControl = { initialMs: number; incrementMs: number };

export type LastFinishedGame = {
  roomId: string;
  /** The room's variant or game spec id, as the room reported it. */
  gameSpecId: string;
  mode: string;
  won: boolean;
  /** The bot's engine id in a bot game; null otherwise. */
  engineId: string | null;
  timeControl?: FinishedGameTimeControl;
};

type StoredRecord = { last: LastFinishedGame | null; seen: string[] };

export type NextLevelTarget = {
  gameSpecId: string;
  engineId: string;
  /** The next rung's display name ("Pikafish Level 3"). */
  botName: string;
  /** The rung just beaten ("Pikafish Level 2"). */
  beatenBotName: string;
  timeControl?: FinishedGameTimeControl;
};

function isTimeControl(value: unknown): value is FinishedGameTimeControl {
  const tc = value as { initialMs?: unknown; incrementMs?: unknown } | null;
  return (
    !!tc &&
    typeof tc === 'object' &&
    typeof tc.initialMs === 'number' &&
    typeof tc.incrementMs === 'number'
  );
}

function parseGame(value: unknown): LastFinishedGame | null {
  const game = value as Partial<LastFinishedGame> | null;
  if (
    !game ||
    typeof game !== 'object' ||
    typeof game.roomId !== 'string' ||
    typeof game.gameSpecId !== 'string' ||
    typeof game.mode !== 'string' ||
    typeof game.won !== 'boolean'
  ) {
    return null;
  }
  return {
    roomId: game.roomId,
    gameSpecId: game.gameSpecId,
    mode: game.mode,
    won: game.won,
    engineId: typeof game.engineId === 'string' && game.engineId ? game.engineId : null,
    ...(isTimeControl(game.timeControl)
      ? {
          timeControl: {
            initialMs: game.timeControl.initialMs,
            incrementMs: game.timeControl.incrementMs,
          },
        }
      : {}),
  };
}

function readStored(): StoredRecord {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { last: null, seen: [] };
    const parsed = JSON.parse(raw) as { last?: unknown; seen?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return { last: null, seen: [] };
    const seen = Array.isArray(parsed.seen)
      ? parsed.seen.filter((id): id is string => typeof id === 'string')
      : [];
    return { last: parseGame(parsed.last), seen };
  } catch {
    return { last: null, seen: [] };
  }
}

export function lastFinishedGame(): LastFinishedGame | null {
  return readStored().last;
}

/** Record a finished game seen from a seat. A room already recorded is left
 *  alone, so reopening an older finished game does not make it the latest. */
export function rememberFinishedGame(game: LastFinishedGame): void {
  if (!game.roomId || !game.gameSpecId) return;
  const stored = readStored();
  if (stored.last?.roomId === game.roomId || stored.seen.includes(game.roomId)) return;
  const record: StoredRecord = {
    last: parseGame(game),
    seen: [game.roomId, ...stored.seen].slice(0, SEEN_ROOM_LIMIT),
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Storage may be disabled; the homepage then shows no Next level button.
  }
}

/** The game the homepage's Next level button starts, or null when it stays
 *  hidden: no record, a loss or a draw, a game against a person, a bot that is
 *  not on its game's ladder (or a game with no ladder), the top rung, or a next
 *  rung this server has not said it can seat. */
export function nextLevelTarget(game: LastFinishedGame | null): NextLevelTarget | null {
  if (game?.mode !== 'pve' || !game.won || !game.engineId) return null;
  const progression = nextBotLadderRung(game.gameSpecId, game.engineId);
  if (!progression?.next || !ladderEngineOffered(progression.next.engineId)) return null;
  return {
    // The ladder's own id: the legacy chess stack reports 'fog' for Fog chess.
    gameSpecId: progression.ladder.gameSpecId,
    engineId: progression.next.engineId,
    botName: progression.next.name,
    beatenBotName: progression.current.name,
    ...(game.timeControl ? { timeControl: { ...game.timeControl } } : {}),
  };
}
