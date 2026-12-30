import { PLAY_PAGES, type PlayPage } from '@mistboard/game/play-pages';
import { variantDisplayLabel } from '../game-display.js';
import { type Locale, localizedHref, SUPPORTED_LOCALES } from '../i18n/locale.js';
import { loadPlayCopy } from './play-assets.js';
import { mountPlayIndex } from './play-index.js';
import { PLAY_INDEX_COPY } from './play-index-copy.js';
import { mountPlayPage } from './play-page.js';
import { playPageIsOn, playPageTakesFriends } from './play-switch.js';

// What the build bakes for /play and /play/<game> (config/prerender-routes.json).
// The page is mounted as a visitor's browser mounts it, opening position and
// all, and its markup is the baked page: the board and every word are in the
// HTML, and the client that replaces them draws the same thing.

type Head = { title: string; description: string; url: string; headLinks: string };

function pageFor(slug: string): PlayPage {
  const page = PLAY_PAGES.find((entry) => entry.slug === slug);
  if (!page) throw new Error(`No play page ${slug}`);
  return page;
}

async function markupOf(mount: (root: HTMLElement) => unknown): Promise<string> {
  const root = document.createElement('div');
  root.id = 'app';
  document.body.replaceChildren(root);
  await mount(root);
  // What the room keeps in the page but out of sight (the connection notices,
  // the panel for after a game) is not the page's text yet.
  for (const el of root.querySelectorAll('.play-page__table [hidden]')) el.remove();
  return scriptedStyles(root) + root.innerHTML;
}

/** Styles a game's client has put in the head so far, by script: each does it
 *  once, and the bake clears the head between pages. */
const scripted = new Set<string>();

/** Three boards (Banqi, Jieqi, Go) are styled that way. The baked page has to
 *  carry the rules itself, or its board waits unstyled for the script. */
function scriptedStyles(root: HTMLElement): string {
  for (const style of document.head.querySelectorAll('style')) {
    scripted.add((style.textContent ?? '').replace(/\s+/g, ' ').trim());
  }
  return [...scripted]
    .filter((css) => {
      const name = css.match(/\.(-?[_a-zA-Z][\w-]*)/)?.[1];
      return name ? root.querySelector(`.${name}`) !== null : false;
    })
    .map((css) => `<style>${css}</style>`)
    .join('');
}

export async function renderPlayPageForPrerender(_locale: Locale, slug: string): Promise<string> {
  const page = pageFor(slug);
  const html = await markupOf((root) => mountPlayPage(root, page));
  // The board in the HTML is the point of the page, and the client draws one
  // without complaint when it has nothing to draw. A build with the game's
  // switch off (hosted CI sets none) has none to check.
  if (playPageIsOn(page.gameSpecId) && !boardIsDrawn(html))
    throw new Error(`/play/${slug} was baked without its board`);
  return html;
}

const BOARD_ART = /<div[^>]* data-board=[^>]*>\s*<(?:svg|div)|class="play-poster"[^>]*><svg/;

/** Whether baked markup has something drawn on its board, or the picture that
 *  stands in for one. */
export function boardIsDrawn(html: string): boolean {
  return BOARD_ART.test(html);
}

export function renderPlayIndexForPrerender(locale: Locale): Promise<string> {
  return markupOf((root) => mountPlayIndex(root, locale));
}

/** The source modules the page loads on arrival, for its stylesheets and preloads. */
export function playPageModules(slug: string): string[] {
  const page = pageFor(slug);
  return [
    `src/play/copy/${page.slug}.ts`,
    ...(page.start === 'button'
      ? ['src/play/play-poster.ts']
      : [`src/live-${page.gameSpecId}.ts`, `src/play/openings/${page.gameSpecId}.json`]),
  ];
}

export async function playPageHead(host: string, locale: Locale, slug: string): Promise<Head> {
  const page = pageFor(slug);
  const copy = (await loadPlayCopy(page))[locale];
  const name = variantDisplayLabel(page.gameSpecId, locale);
  const path = `/play/${slug}`;
  const url = `${host}${localizedHref(path, locale)}`;
  return head(host, locale, path, copy, [
    {
      '@type': ['VideoGame', 'WebApplication'],
      name,
      url,
      inLanguage: locale,
      description: copy.description,
      applicationCategory: 'GameApplication',
      operatingSystem: 'Any',
      gamePlatform: 'Web browser',
      playMode: playPageTakesFriends(page.gameSpecId)
        ? ['SinglePlayer', 'MultiPlayer']
        : 'SinglePlayer',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      publisher: { '@id': `${host}/#organization` },
    },
    breadcrumbs(host, locale, [name, url]),
  ]);
}

export function playIndexHead(host: string, locale: Locale): Head {
  const copy = PLAY_INDEX_COPY[locale];
  const slugs = copy.groups.flatMap(({ games }) => games);
  return head(host, locale, '/play', copy, [
    {
      '@type': 'ItemList',
      name: copy.h1,
      itemListElement: slugs.map((slug, at) => ({
        '@type': 'ListItem',
        position: at + 1,
        name: variantDisplayLabel(pageFor(slug).gameSpecId, locale),
        url: `${host}${localizedHref(`/play/${slug}`, locale)}`,
      })),
    },
  ]);
}

function breadcrumbs(host: string, locale: Locale, [name, url]: [string, string]) {
  const crumbs = [
    ['Mistboard', `${host}${localizedHref('/', locale)}`],
    [PLAY_INDEX_COPY[locale].h1, `${host}${localizedHref('/play', locale)}`],
    [name, url],
  ];
  return {
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map(([label, item], at) => ({
      '@type': 'ListItem',
      position: at + 1,
      name: label,
      item,
    })),
  };
}

function head(
  host: string,
  locale: Locale,
  path: string,
  { title, description }: { title: string; description: string },
  data: readonly Record<string, unknown>[],
): Head {
  const urlFor = (l: Locale) => `${host}${localizedHref(path, l)}`;
  const alternates = [
    ...SUPPORTED_LOCALES.map((l) => [l, urlFor(l)]),
    ['x-default', urlFor('en')],
  ].map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${href}">`);
  // `<` is escaped so no string can close the tag.
  const scripts = data.map(
    (doc) =>
      `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...doc }).replace(/</g, '\\u003c')}</script>`,
  );
  const url = urlFor(locale);
  return {
    title,
    description,
    url,
    headLinks: `<link rel="canonical" href="${url}">${alternates.join('')}${scripts.join('')}`,
  };
}
