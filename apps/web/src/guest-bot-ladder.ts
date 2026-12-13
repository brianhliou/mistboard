// A signed-out player's bot-ladder wins for this browser session only.
//
// Accounts earn bot-ladder achievements on the server; a guest has no account
// to hold them, so a guest win is remembered in sessionStorage (highest rung per
// variant, plus whether the guest has opened the bell since) and the nav shows
// a guest bell pointing at the next rung and at sign-in (decided 2026-12-07).
// Nothing here is sent anywhere, and signing in clears it.

import { botLadderForGameSpec, nextBotLadderRung } from '@mistboard/game/bot-ladders';

const STORAGE_KEY = 'mistboard.guestBotLadder.v1';

type StoredLadder = { rung: number; seen: boolean; at: number };
type StoredState = { ladders: Record<string, StoredLadder> };

export type GuestBotLadderUnlock = {
  gameSpecId: string;
  /** 0-based index into the ladder's rungs: the highest one beaten. */
  rungIndex: number;
  seen: boolean;
  at: number;
};

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function readState(): StoredState {
  const raw = storage()?.getItem(STORAGE_KEY);
  if (!raw) return { ladders: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredState> | null;
    const ladders: Record<string, StoredLadder> = {};
    for (const [gameSpecId, value] of Object.entries(parsed?.ladders ?? {})) {
      const ladder = botLadderForGameSpec(gameSpecId);
      const rung = Number(value?.rung);
      if (!ladder || !Number.isInteger(rung) || rung < 0 || rung >= ladder.rungs.length) continue;
      ladders[gameSpecId] = {
        rung,
        seen: value?.seen === true,
        at: Number.isFinite(value?.at) ? Number(value.at) : 0,
      };
    }
    return { ladders };
  } catch {
    return { ladders: {} };
  }
}

function writeState(state: StoredState): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Private mode or a full quota: the guest just gets no bell.
  }
}

/**
 * Records a guest win over `engineId` in `gameSpecId`. Returns true when it
 * raised the stored rung (a new unseen unlock); beating the same or a lower
 * rung again changes nothing.
 */
export function recordGuestBotLadderWin(
  gameSpecId: string | undefined,
  engineId: string | null | undefined,
  now: number = Date.now(),
): boolean {
  const progression = nextBotLadderRung(gameSpecId, engineId);
  if (!progression || !gameSpecId) return false;
  const rungIndex = progression.ladder.rungs.indexOf(progression.current);
  if (rungIndex < 0) return false;
  const state = readState();
  const existing = state.ladders[progression.ladder.gameSpecId];
  if (existing && existing.rung >= rungIndex) return false;
  state.ladders[progression.ladder.gameSpecId] = { rung: rungIndex, seen: false, at: now };
  writeState(state);
  return true;
}

/** Newest first. */
export function readGuestBotLadderUnlocks(): GuestBotLadderUnlock[] {
  return Object.entries(readState().ladders)
    .map(([gameSpecId, value]) => ({
      gameSpecId,
      rungIndex: value.rung,
      seen: value.seen,
      at: value.at,
    }))
    .sort((a, b) => b.at - a.at || a.gameSpecId.localeCompare(b.gameSpecId));
}

export function markGuestBotLadderUnlocksSeen(): void {
  const state = readState();
  let changed = false;
  for (const value of Object.values(state.ladders)) {
    if (!value.seen) {
      value.seen = true;
      changed = true;
    }
  }
  if (changed) writeState(state);
}

export function clearGuestBotLadderUnlocks(): void {
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored that could be read back.
  }
}
