// The Jungle piece-set preference (2026-12-03): Dobutsu (the default) or
// Character, stored per family under its own key, so a Jungle pick never touches
// the xiangqi piece set and the reverse. No imports on purpose: theme.ts loads
// on every page and reads this, and the renderers' art must not ride along
// (the one import is type-only and erased).

import type { I18nKey } from './i18n/catalog.js';

export type JunglePieceSet = 'dobutsu' | 'character';

export const JUNGLE_PIECE_SETS: readonly { id: JunglePieceSet; labelKey: I18nKey }[] = [
  { id: 'dobutsu', labelKey: 'prefs.junglePieceSet.dobutsu' },
  { id: 'character', labelKey: 'prefs.junglePieceSet.character' },
];

export const DEFAULT_JUNGLE_PIECE_SET: JunglePieceSet = 'dobutsu';
export const junglePieceSetStorageKey = 'mistboard.junglePieceSet';
export const DEFAULT_JUNGLE_RANK_NUMBERS = true;
export const jungleRankNumbersStorageKey = 'mistboard.jungleRankNumbers';

export function isJunglePieceSet(value: unknown): value is JunglePieceSet {
  return value === 'dobutsu' || value === 'character';
}

export function readStoredJunglePieceSet(): JunglePieceSet {
  try {
    const raw = window.localStorage.getItem(junglePieceSetStorageKey);
    return isJunglePieceSet(raw) ? raw : DEFAULT_JUNGLE_PIECE_SET;
  } catch {
    return DEFAULT_JUNGLE_PIECE_SET;
  }
}

export function writeStoredJunglePieceSet(set: JunglePieceSet): void {
  try {
    // The default is stored as no key, so a later change of default reaches
    // everyone who never picked.
    if (set === DEFAULT_JUNGLE_PIECE_SET) {
      window.localStorage.removeItem(junglePieceSetStorageKey);
    } else {
      window.localStorage.setItem(junglePieceSetStorageKey, set);
    }
  } catch {
    // Private mode: the pick holds for this page only.
  }
}

export function readStoredJungleRankNumbers(): boolean {
  try {
    const raw = window.localStorage.getItem(jungleRankNumbersStorageKey);
    if (raw === 'off') return false;
    if (raw === 'on') return true;
    return DEFAULT_JUNGLE_RANK_NUMBERS;
  } catch {
    return DEFAULT_JUNGLE_RANK_NUMBERS;
  }
}

export function writeStoredJungleRankNumbers(on: boolean): void {
  try {
    // Store the default as no key, matching writeStoredJunglePieceSet.
    if (on === DEFAULT_JUNGLE_RANK_NUMBERS) {
      window.localStorage.removeItem(jungleRankNumbersStorageKey);
    } else {
      window.localStorage.setItem(jungleRankNumbersStorageKey, on ? 'on' : 'off');
    }
  } catch {
    // Private mode: the pick holds for this page only.
  }
}
