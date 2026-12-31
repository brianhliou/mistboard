import { playPageForGameSpec } from '@mistboard/game/play-pages';
import { type Locale, localizedHref } from '../i18n/locale.js';

const COMPUTER_GAME = /^\/\?play=computer&gameSpecId=([a-z0-9-]+)(?:&engineId=([a-z0-9-]+))?$/;

/** Where a link written as "play the computer at this game" goes: the game's
 *  own page when it has one, with the board already on it, else the homepage
 *  dialog the link names. A level the link names is kept. Every other link
 *  comes back as it was. */
export function playPageHref(href: string, locale: Locale): string {
  const [, gameSpecId, engineId] = COMPUTER_GAME.exec(href) ?? [];
  const page = gameSpecId ? playPageForGameSpec(gameSpecId) : null;
  if (!page) return href;
  const path = localizedHref(`/play/${page.slug}`, locale);
  return engineId ? `${path}?engineId=${engineId}` : path;
}

/** The level a link to a play page asked for (`?engineId=`), else null. */
export function askedLevel(location: Pick<Location, 'search'>): string | null {
  return new URLSearchParams(location.search).get('engineId');
}
