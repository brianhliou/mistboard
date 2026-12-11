// STAND-IN, replaced at merge by the games panel's own module of this name
// (#1383). It only keeps the call the profile page makes: one game on its own,
// for "Latest game" on the Activity tab.

import type { FeaturedGame } from './game-display.js';
import type { Locale } from './i18n/locale.js';
import { buildProfileGameRow } from './profile-ui.js';

export function buildProfileGamePanelRow(
  game: FeaturedGame,
  opts: { size?: number; latest?: boolean; locale?: Locale } = {},
): HTMLElement {
  const row = buildProfileGameRow(game, { locale: opts.locale });
  if (row instanceof HTMLLIElement) {
    const holder = document.createElement('ol');
    holder.className = 'profile-game-list';
    holder.append(row);
    return holder;
  }
  return row;
}
