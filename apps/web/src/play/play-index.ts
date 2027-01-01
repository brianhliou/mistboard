import './play-page.css';
import { PLAY_PAGES, type PlayPageSlug } from '@mistboard/game/play-pages';
import { track } from '../analytics.js';
import { variantDisplayLabel } from '../game-display.js';
import { currentLocale, type Locale, localizedHref } from '../i18n/locale.js';
import { isLikelySignedIn } from '../signed-in-state.js';
import { buildHomeFooter, buildNav } from '../site-shell.js';
import { isVariantMarkerId, renderVariantMarker } from '../variant-markers.js';
import { taglineFor } from './play-copy.js';
import { PLAY_INDEX_COPY } from './play-index-copy.js';
import { PLAY_ROUTE_CLASS, playDestination } from './play-parts.js';

// /play: every game that has a page of its own, one line each.

export function mountPlayIndex(root: HTMLElement, locale: Locale = currentLocale()): void {
  document.title = PLAY_INDEX_COPY[locale].title;
  root.className = PLAY_ROUTE_CLASS;
  root.replaceChildren(buildNav(locale), buildPlayIndex(locale), buildHomeFooter(locale));
}

function buildPlayIndex(locale: Locale): HTMLElement {
  const copy = PLAY_INDEX_COPY[locale];
  const main = document.createElement('main');
  main.className = 'play-index';
  const head = document.createElement('header');
  const h1 = document.createElement('h1');
  h1.textContent = copy.h1;
  const tagline = document.createElement('p');
  tagline.textContent = taglineFor(copy.tagline, isLikelySignedIn());
  head.append(h1, tagline);
  main.append(head);

  for (const group of copy.groups) {
    const section = document.createElement('section');
    const h2 = document.createElement('h2');
    h2.textContent = group.heading;
    const list = document.createElement('ul');
    list.className = 'play-index__games';
    list.append(...group.games.map((slug) => gameCard(slug, copy.lines[slug], locale)));
    section.append(h2, list);
    main.append(section);
  }

  const people = document.createElement('section');
  const h2 = document.createElement('h2');
  h2.textContent = copy.people.heading;
  const row = document.createElement('div');
  row.className = 'play-further__row';
  const { people: words } = copy;
  const links: readonly [cta: string, href: string, text: string, sub: string][] = [
    ['person', '/?play=lobby', words.lobby, words.lobbySub],
    ['friend', '/?play=friend', words.friend, words.friendSub],
    ['rules', '/rules', words.rules, words.rulesSub],
  ];
  for (const [cta, href, text, sub] of links) {
    const a = playDestination(href, text, sub, locale);
    a.addEventListener('click', () =>
      track('play_page_link', { slug: 'index', cta, from: 'index' }),
    );
    row.append(a);
  }
  people.append(h2, row);
  main.append(people);
  return main;
}

function gameCard(slug: PlayPageSlug, line: string, locale: Locale): HTMLLIElement {
  const page = PLAY_PAGES.find((entry) => entry.slug === slug)!;
  const item = document.createElement('li');
  const a = document.createElement('a');
  a.className = 'play-index__game';
  a.href = localizedHref(`/play/${slug}`, locale);
  const name = document.createElement('strong');
  name.textContent = variantDisplayLabel(page.gameSpecId, locale);
  const sub = document.createElement('span');
  sub.textContent = line;
  const words = document.createElement('span');
  words.className = 'play-index__words';
  words.append(name, sub);
  if (isVariantMarkerId(page.gameSpecId)) {
    a.insertAdjacentHTML(
      'afterbegin',
      renderVariantMarker(page.gameSpecId, { size: 44, label: '' }),
    );
  }
  a.append(words);
  item.append(a);
  return item;
}
