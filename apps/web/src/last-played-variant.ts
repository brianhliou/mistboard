import { type GameSpecId, isGameSpecId } from '@mistboard/game';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';

const KEY = 'mistboard:last-played-variant';

export function rememberLastPlayedVariant(gameSpecId: string): void {
  try {
    window.localStorage.setItem(KEY, gameSpecId);
  } catch {
    // A blocked or full store must not interrupt play.
  }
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

/**
 * The quiet "Last played" tag on the row withLastPlayedFirst lifted, so the
 * out-of-order first row reads as deliberate. It wears the panel's NNUE tag
 * style (.pp-step-tag); each caller places it where the row keeps its height.
 */
export function lastPlayedTag(locale: Locale): HTMLElement {
  const tag = document.createElement('span');
  tag.className = 'pp-step-tag pp-last-played';
  tag.textContent = t('lobby.panelLastPlayed', {}, locale);
  return tag;
}
