import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localizedHref } from './i18n/locale.js';
import {
  buildPhoneArticleRow,
  mergePrebuiltArticleRows,
  orderPhoneArticleEntries,
  PHONE_ARTICLE_ROW_SIZE,
  PHONE_ARTICLES_ROW,
  type PhoneArticleEntry,
  type PhoneArticleKind,
} from './landing-phone-articles.js';

const trackMock = vi.hoisted(() => vi.fn());
vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  track: trackMock,
}));

// The phone home's one article row (#1437): blog posts and deep dives merged.

function card(href: string, date: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'landing-article-card';
  link.href = href;
  link.dataset.date = date;
  const title = document.createElement('span');
  title.className = 'landing-article-card-title';
  title.textContent = href;
  link.append(title);
  return link;
}

function entry(href: string, date: string, kind: PhoneArticleKind): PhoneArticleEntry {
  return { card: card(href, date), date, kind };
}

/** Click a link without navigating jsdom away. */
function press(link: Element | null | undefined): void {
  link?.addEventListener('click', (event) => event.preventDefault());
  (link as HTMLElement | null | undefined)?.click();
}

const hrefs = (root: Element | null): (string | null)[] =>
  [...(root?.querySelectorAll('a.landing-article-card') ?? [])].map((a) => a.getAttribute('href'));

beforeEach(() => trackMock.mockClear());
afterEach(() => document.body.replaceChildren());

describe('orderPhoneArticleEntries', () => {
  it('orders newest first, keeps the given order on a shared date, and drops repeated links', () => {
    const ordered = orderPhoneArticleEntries([
      entry('/blog/old', '2026-10-01', 'blog'),
      entry('/blog/same-1', '2026-11-01', 'blog'),
      entry('/blog/new', '2026-12-01', 'blog'),
      entry('/blog/same-2', '2026-11-01', 'deep-dive'),
      entry('/blog/new', '2026-12-01', 'deep-dive'),
    ]);
    expect(ordered.map((e) => e.card.getAttribute('href'))).toEqual([
      '/blog/new',
      '/blog/same-1',
      '/blog/same-2',
      '/blog/old',
    ]);
    // The first copy of a repeated link stands.
    expect(ordered[0]?.kind).toBe('blog');
  });

  it('holds at most eight cards', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      entry(
        `/blog/p${i}`,
        `2026-11-${String(i + 10).padStart(2, '0')}`,
        i % 2 ? 'blog' : 'deep-dive',
      ),
    );
    const ordered = orderPhoneArticleEntries(many);
    expect(PHONE_ARTICLE_ROW_SIZE).toBe(8);
    expect(ordered).toHaveLength(8);
    expect(ordered[0]?.card.getAttribute('href')).toBe('/blog/p11');
  });
});

describe('buildPhoneArticleRow', () => {
  it('is null with no cards', () => {
    expect(buildPhoneArticleRow([], 'en')).toBeNull();
  });

  it('heads the row Articles, links More to the blog index, and leads each card with its kind', () => {
    const row = buildPhoneArticleRow(
      [entry('/blog/a', '2026-12-01', 'blog'), entry('/blog/b', '2026-12-05', 'deep-dive')],
      'en',
    )!;
    expect(row.classList).toContain('landing-phone-articles-row');
    expect(row.getAttribute('aria-label')).toBe('Articles');
    expect(row.querySelector('.landing-row-label')?.textContent).toBe('Articles');
    expect(row.querySelector('.landing-row-more')?.getAttribute('href')).toBe('/blog');
    expect(row.querySelector('.landing-row-more')?.textContent).toBe('More »');
    expect(row.querySelectorAll('.landing-carousel-nav')).toHaveLength(2);
    expect(hrefs(row)).toEqual(['/blog/b', '/blog/a']);
    const kinds = [...row.querySelectorAll('a.landing-article-card')].map((a) => [
      a.firstElementChild?.className,
      a.firstElementChild?.textContent,
    ]);
    expect(kinds).toEqual([
      ['landing-article-card-kind', 'Deep dive'],
      ['landing-article-card-kind', 'Blog'],
    ]);
    expect(row.textContent).not.toContain('—');
  });

  it('localizes the heading, the More link and the kinds', () => {
    for (const locale of ['zh-Hans', 'zh-Hant'] as const) {
      const row = buildPhoneArticleRow(
        [entry('/blog/a', '2026-12-01', 'blog'), entry('/blog/b', '2026-12-05', 'deep-dive')],
        locale,
      )!;
      expect(row.querySelector('.landing-row-label')?.textContent).toBe('文章');
      expect(row.querySelector('.landing-row-more')?.getAttribute('href')).toBe(
        localizedHref('/blog', locale),
      );
      const kinds = [...row.querySelectorAll('.landing-article-card-kind')].map(
        (k) => k.textContent,
      );
      expect(kinds[0]).toBe('深度文章');
      expect(kinds[1]).toBe(locale === 'zh-Hans' ? '博客' : '網誌');
    }
  });

  it('tags card taps with the row, a one-based position and the link, and More with the row', () => {
    const row = buildPhoneArticleRow(
      [entry('/blog/a', '2026-12-01', 'blog'), entry('/blog/b', '2026-12-05', 'deep-dive')],
      'en',
    )!;
    document.body.append(row);
    const cards = row.querySelectorAll('a.landing-article-card');
    press(cards[1]);
    expect(trackMock).toHaveBeenLastCalledWith('landing_row_item_clicked', {
      row: PHONE_ARTICLES_ROW,
      position: 2,
      href: '/blog/a',
    });
    press(row.querySelector('.landing-row-more'));
    expect(trackMock).toHaveBeenLastCalledWith('landing_row_more_clicked', {
      row: 'phone-articles',
      href: '/blog',
    });
    expect(trackMock).toHaveBeenCalledTimes(2);
  });

  it('replaces a kind label a card already carries instead of adding a second', () => {
    const first = entry('/blog/a', '2026-12-01', 'blog');
    buildPhoneArticleRow([first], 'en');
    const again = buildPhoneArticleRow([first], 'zh-Hans')!;
    expect(again.querySelectorAll('.landing-article-card-kind')).toHaveLength(1);
    expect(again.querySelector('.landing-article-card-kind')?.textContent).toBe('博客');
  });
});

describe('mergePrebuiltArticleRows', () => {
  it('moves the two prerendered rows into one, newest first, with no repeats', () => {
    const latest = document.createElement('div');
    latest.append(card('/blog/a', '2026-12-10'), card('/blog/c', '2026-11-01'));
    const dives = document.createElement('div');
    dives.append(card('/blog/b', '2026-12-05'), card('/blog/a', '2026-12-10'));
    const [blogA] = latest.children;
    const row = mergePrebuiltArticleRows(latest, dives, 'en')!;
    expect(hrefs(row)).toEqual(['/blog/a', '/blog/b', '/blog/c']);
    // The same nodes, moved: the blog row's copy of a shared link stands.
    expect(row.querySelector('a.landing-article-card')).toBe(blogA);
    expect(
      [...row.querySelectorAll<HTMLElement>('a.landing-article-card')].map(
        (a) => a.dataset.phoneKind,
      ),
    ).toEqual(['blog', 'deep-dive', 'blog']);
  });

  it('is null when neither row was prerendered', () => {
    expect(mergePrebuiltArticleRows(undefined, undefined, 'en')).toBeNull();
  });
});
