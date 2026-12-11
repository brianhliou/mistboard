// Small builders the profile page's modules share.

import type { FeaturedGame } from './game-display.js';
import { t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import { profileGameSpecLabel } from './profile-ui.js';
import { buildUiIcon, type UiIconName } from './ui-icon.js';
import { renderVariantMarker } from './variant-markers.js';
import type { VariantMiniId } from './variant-mini-boards.js';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

// Decorative marker: every caller already names the variant in text. Null for a
// variant with no art, so the caller can fall back to an icon.
export function variantMark(
  miniId: VariantMiniId | null | undefined,
  size: number,
): Element | null {
  if (!miniId) return null;
  const holder = document.createElement('template');
  holder.innerHTML = renderVariantMarker(miniId, { size, label: '' });
  const mark = holder.content.firstElementChild;
  mark?.setAttribute('aria-hidden', 'true');
  return mark;
}

// Icons the mock-up draws solid rather than in outline.
const SOLID_ICONS: ReadonlySet<UiIconName> = new Set<UiIconName>([
  'puzzle-rating',
  'puzzle-storm',
  'puzzle-streak',
  'profile-message',
  'profile-saved',
]);

export function profileIcon(name: UiIconName): SVGElement {
  const icon = buildUiIcon(name);
  if (SOLID_ICONS.has(name)) icon.classList.add('pf-solid');
  return icon;
}

// A game id as stored on a game row, in the viewer's language.
export function gameVariantLabel(variant: string, locale: Locale): string {
  return profileGameSpecLabel({ variant } as FeaturedGame, locale);
}

export function ratingText(rating: { value: number; provisional?: boolean }): string {
  return `${Math.round(rating.value)}${rating.provisional ? '?' : ''}`;
}

// "↗ 12" / "↘ 8"; nothing for no change.
export function ratingChange(change: number | null | undefined): HTMLElement | null {
  const rounded = Math.round(change ?? 0);
  if (rounded === 0) return null;
  const up = rounded > 0;
  const node = el(
    'span',
    `pf-change ${up ? 'pf-up' : 'pf-down'}`,
    buildUiIcon(up ? 'rating-up' : 'rating-down'),
    String(Math.abs(rounded)),
  );
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', `${up ? '+' : '−'}${Math.abs(rounded)}`);
  return node;
}

// A translated sentence with one placeholder that is a node (a linked name)
// rather than text: each language puts it where its own sentence needs it.
export function sentenceWith(template: string, placeholder: string, node: Node): (Node | string)[] {
  const [before = '', after = ''] = template.split(placeholder);
  return [before, node, after];
}

export function gamesCountLabel(count: number, locale: Locale): string {
  return t(count === 1 ? 'profile.gameCountOne' : 'profile.gameCountMany', { count }, locale);
}
