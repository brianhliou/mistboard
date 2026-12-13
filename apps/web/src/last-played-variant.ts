import type { GameSpecId } from '@mistboard/game';
import { isGameSpecId } from '@mistboard/game/game-specs';

const KEY = 'mistboard:last-played-variant';
/** The games this browser sat down to, most recent first (from 2026-12-12;
 *  before that only the single last game above was kept). */
const RECENT_KEY = 'mistboard:recent-played-variants';
export const RECENT_PLAYED_LIMIT = 8;

export function rememberLastPlayedVariant(gameSpecId: string): void {
  try {
    const recent = [gameSpecId, ...recentlyPlayedVariants().filter((id) => id !== gameSpecId)];
    window.localStorage.setItem(KEY, gameSpecId);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, RECENT_PLAYED_LIMIT)));
  } catch {
    // A blocked or full store must not interrupt play.
  }
}

/** Known games this browser played, most recent first. A browser that only
 *  has the older single record reads as that one game. */
export function recentlyPlayedVariants(): GameSpecId[] {
  const out: GameSpecId[] = [];
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (isGameSpecId(id) && !out.includes(id)) out.push(id);
        if (out.length >= RECENT_PLAYED_LIMIT) break;
      }
    }
  } catch {
    // Unreadable or blocked: fall back to the single record below.
  }
  if (out.length > 0) return out;
  const last = lastPlayedVariant();
  return last ? [last] : [];
}

export function lastPlayedVariant(): GameSpecId | null {
  try {
    const stored = window.localStorage.getItem(KEY);
    return isGameSpecId(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function withLastPlayedFirst<T extends { gameSpecId: string }>(
  specs: T[],
  last: string | null,
): T[] {
  const index = specs.findIndex((spec) => spec.gameSpecId === last);
  if (index <= 0) return specs;
  return [...specs.slice(index, index + 1), ...specs.slice(0, index), ...specs.slice(index + 1)];
}
