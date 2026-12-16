// The phone home's one article row (#1437): the blog row and the deep-dives
// row, merged into one swipe strip, newest first, each card led by its kind
// ("Deep dive", "Blog"). Desktop keeps the two rows (articles.ts
// buildHomeArticleCards).
//
// Two sources build it, with the same markup: the content chunk's own cards
// (articles.ts buildHomePhoneArticleCards), and, while that chunk has not
// loaded, the cards of the two prerendered desktop rows, moved into one row
// (mergePrebuiltArticleRows), so a phone's first visit has its row at once.
//
// This file stays out of the content chunk: it imports no article data.
import { track } from './analytics.js';
import { t } from './i18n/catalog.js';
import { type Locale, localizedHref } from './i18n/locale.js';

/** The `row` value of this row's click tags. */
export const PHONE_ARTICLES_ROW = 'phone-articles';

/** Cards the merged row holds: the two desktop rows carry six each. */
export const PHONE_ARTICLE_ROW_SIZE = 8;

export type PhoneArticleKind = 'blog' | 'deep-dive';

export interface PhoneArticleEntry {
  /** A `.landing-article-card` link. */
  card: HTMLElement;
  /** Its publish date (ISO), newest first; an empty string sorts last. */
  date: string;
  kind: PhoneArticleKind;
}

function kindLabel(kind: PhoneArticleKind, locale: Locale): string {
  return kind === 'deep-dive' ? t('articles.kindDeepDive', {}, locale) : t('nav.blog', {}, locale);
}

/**
 * Newest first, one card per link (a card in both sources shows once, where it
 * first appears), at most `limit`. On a shared date the order given stands.
 */
export function orderPhoneArticleEntries(
  entries: readonly PhoneArticleEntry[],
  limit: number = PHONE_ARTICLE_ROW_SIZE,
): PhoneArticleEntry[] {
  const seen = new Set<string>();
  const unique = entries.filter((entry) => {
    const href = entry.card.getAttribute('href') ?? '';
    if (seen.has(href)) return false;
    seen.add(href);
    return true;
  });
  return unique
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.date.localeCompare(a.entry.date) || a.index - b.index)
    .slice(0, limit)
    .map(({ entry }) => entry);
}

function navButton(dir: 'prev' | 'next', locale: Locale): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `landing-carousel-nav landing-carousel-nav-${dir}`;
  button.setAttribute(
    'aria-label',
    t(dir === 'prev' ? 'articles.previousArticles' : 'articles.moreArticles', {}, locale),
  );
  button.textContent = dir === 'prev' ? '‹' : '›';
  return button;
}

/**
 * The merged row, or null with no cards. Headed "Articles", with More to the
 * blog index, the one page that lists both kinds. The cards are used as given
 * (moved, not copied), each gaining its kind above the title.
 */
export function buildPhoneArticleRow(
  entries: readonly PhoneArticleEntry[],
  locale: Locale,
  limit: number = PHONE_ARTICLE_ROW_SIZE,
): HTMLElement | null {
  const ordered = orderPhoneArticleEntries(entries, limit);
  if (ordered.length === 0) return null;
  const heading = t('articles.heading', {}, locale);

  const section = document.createElement('section');
  section.className = 'landing-articles landing-articles-row landing-phone-articles-row';
  section.setAttribute('aria-label', heading);

  const header = document.createElement('div');
  header.className = 'landing-row-header';
  const label = document.createElement('h2');
  label.className = 'landing-row-label';
  label.textContent = heading;
  const more = document.createElement('a');
  more.className = 'landing-row-more hover-link';
  more.href = localizedHref('/blog', locale);
  more.textContent = t('site.more', {}, locale);
  more.addEventListener('click', () => {
    track('landing_row_more_clicked', { row: PHONE_ARTICLES_ROW, href: more.getAttribute('href') });
  });
  header.append(label, more);

  const carousel = document.createElement('div');
  carousel.className = 'landing-carousel';
  const carouselTrack = document.createElement('div');
  carouselTrack.className = 'landing-carousel-track';
  ordered.forEach(({ card, kind }, index) => {
    card.dataset.phoneKind = kind;
    card.querySelector('.landing-article-card-kind')?.remove();
    const kicker = document.createElement('span');
    kicker.className = 'landing-article-card-kind';
    kicker.textContent = kindLabel(kind, locale);
    const title = card.querySelector('.landing-article-card-title');
    if (title) title.before(kicker);
    else card.append(kicker);
    const position = index + 1;
    card.addEventListener('click', () => {
      track('landing_row_item_clicked', {
        row: PHONE_ARTICLES_ROW,
        position,
        href: card.getAttribute('href'),
      });
    });
    carouselTrack.append(card);
  });
  carousel.append(navButton('prev', locale), carouselTrack, navButton('next', locale));
  section.append(header, carousel);
  return section;
}

function prebuiltEntries(row: Element | undefined, kind: PhoneArticleKind): PhoneArticleEntry[] {
  if (!row) return [];
  return [...row.querySelectorAll<HTMLElement>('a.landing-article-card')].map((card) => ({
    card,
    date: card.dataset.date ?? '',
    kind,
  }));
}

/**
 * The merged row from the two prerendered desktop rows' cards, for a phone
 * mount that has not loaded the content chunk yet. The blog row's cards go
 * first on a shared date, as in the built row.
 */
export function mergePrebuiltArticleRows(
  latest: Element | undefined,
  dives: Element | undefined,
  locale: Locale,
): HTMLElement | null {
  return buildPhoneArticleRow(
    [...prebuiltEntries(latest, 'blog'), ...prebuiltEntries(dives, 'deep-dive')],
    locale,
  );
}
