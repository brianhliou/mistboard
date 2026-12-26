import { type Locale, localizedHref } from '../i18n/locale.js';

// What the play pages and their index share.

export const PLAY_ROUTE_CLASS = 'play-route';

/** A link with a line under it saying what is behind it. */
export function playDestination(
  href: string,
  text: string,
  sub: string,
  locale: Locale,
): HTMLAnchorElement {
  const a = document.createElement('a');
  a.className = 'play-destination';
  a.href = localizedHref(href, locale);
  const strong = document.createElement('strong');
  strong.textContent = text;
  const small = document.createElement('span');
  small.textContent = sub;
  a.append(strong, small);
  return a;
}
