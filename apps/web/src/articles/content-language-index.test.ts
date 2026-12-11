import { loadArticleI18n } from '../article-i18n-runtime.js';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildArticlePage,
  buildArticlesIndex,
  buildContentLanguageIndex,
} from '../articles.js';
import { articles } from '../articles-data.js';
import { loadLandingContent, renderLandingPageForPrerender } from '../landing.js';
import {
  contentLanguageIndexPrerenderHead,
  renderContentLanguageIndexShellForPrerender,
} from '../pages-static.js';
import {
  CONTENT_LANGUAGE_INDEX_LIST,
  CONTENT_LANGUAGE_INDEXES,
  contentLanguageIndexForSlug,
  contentLanguageIndexPath,
  contentLanguagePosts,
} from './content-language-index.js';
import { CROSS_LANGUAGE_PAIRS } from './language-pairs.js';
import { articleIsLive } from './publish-time.js';

const LIST_PATHS = ['/blog/co-tuong', '/blog/xadrez-chines'];
const listLinks = (el: ParentNode) =>
  [...el.querySelectorAll<HTMLAnchorElement>('a[href]')]
    .map((a) => a.getAttribute('href')!)
    .filter((href) => LIST_PATHS.includes(href.replace(/^https?:\/\/[^/]+/, '')));
const cardSlugs = (el: ParentNode) =>
  [...el.querySelectorAll<HTMLAnchorElement>('.articles-index-list a[href^="/blog/"]')].map(
    (a) => a.getAttribute('href')!.replace('/blog/', ''),
  );

const sourceSlugs = (lang: 'vi' | 'pt') =>
  articles
    .filter((a) => a.sourceLang === lang)
    .map((a) => a.slug)
    .sort();

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

describe('content-language list pages (#1332)', () => {
  it('live at /blog/co-tuong and /blog/xadrez-chines, slugs no article uses', () => {
    expect(contentLanguageIndexPath('vi')).toBe('/blog/co-tuong');
    expect(contentLanguageIndexPath('pt')).toBe('/blog/xadrez-chines');
    for (const index of CONTENT_LANGUAGE_INDEX_LIST) {
      expect(contentLanguageIndexForSlug(index.slug)).toBe(index);
      expect(articles.some((a) => a.slug === index.slug)).toBe(false);
    }
    expect(contentLanguageIndexForSlug('community')).toBeNull();
    expect(contentLanguageIndexForSlug('luat-co-tuong')).toBeNull();
  });

  it('lists exactly its language`s published translations by the publish clock', () => {
    // The two Portuguese pages are dated 2026-12-05, live at 16:00 UTC.
    const before = Date.parse('2026-12-05T15:59:00Z');
    const after = Date.parse('2026-12-05T16:00:00Z');
    const at = (now: number) => (a: Parameters<typeof articleIsLive>[0]) => articleIsLive(a, now);
    const slugs = (lang: 'vi' | 'pt', now: number) =>
      contentLanguagePosts(articles, lang, at(now))
        .map((a) => a.slug)
        .sort();

    expect(slugs('pt', before)).toEqual([]);
    expect(slugs('pt', after)).toEqual(['regras-do-xadrez-chines', 'xadrez-chines-contra-o-computador']);
    // Every Vietnamese page is published and live by 2026-12-05.
    expect(slugs('vi', after)).toEqual(sourceSlugs('vi'));
    // Nothing from another language, and no English or zh page.
    for (const lang of ['vi', 'pt'] as const)
      for (const a of contentLanguagePosts(articles, lang, at(after)))
        expect(a.sourceLang).toBe(lang);
    // A far-future moment lists every page of the language, no more.
    const far = Date.parse('2100-01-01T00:00:00Z');
    expect(slugs('vi', far)).toEqual(sourceSlugs('vi'));
    expect(slugs('pt', far)).toEqual(sourceSlugs('pt'));
  });

  it('a planted draft or future page stays off the list', () => {
    const vi0 = articles.find((a) => a.sourceLang === 'vi')!;
    const planted = [
      ...articles,
      { ...vi0, slug: 'vi-planted-draft', status: 'draft' as const },
      { ...vi0, slug: 'vi-planted-future', publishedAt: '2099-01-01' },
    ];
    const now = Date.parse('2026-12-05T16:00:00Z');
    const slugs = contentLanguagePosts(planted, 'vi', (a) => articleIsLive(a, now)).map(
      (a) => a.slug,
    );
    expect(slugs).not.toContain('vi-planted-draft');
    expect(slugs).not.toContain('vi-planted-future');
    // Without the clock (dev), both would show: the filter is the clock's.
    const dev = contentLanguagePosts(planted, 'vi', () => true).map((a) => a.slug);
    expect(dev).toContain('vi-planted-future');
  });

  it('the built page lists only its language, with page text in that language', () => {
    vi.stubEnv('DEV', false);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T16:00:00Z'));
    for (const index of CONTENT_LANGUAGE_INDEX_LIST) {
      const page = buildContentLanguageIndex(index.lang);
      expect(page.lang).toBe(index.lang);
      expect(page.querySelector('h1')?.textContent).toBe(index.heading);
      expect(page.textContent).toContain(index.intro);
      expect(cardSlugs(page).sort()).toEqual(sourceSlugs(index.lang));
      expect(page.querySelectorAll('.articles-index-list > li')).toHaveLength(
        sourceSlugs(index.lang).length,
      );
      // Card dates are chrome and stay English.
      for (const date of page.querySelectorAll('.articles-index-card-date'))
        expect(date.getAttribute('lang')).toBe('en');
    }
    // Before the Portuguese pages go live, the Portuguese list is empty.
    vi.setSystemTime(new Date('2026-12-05T15:59:00Z'));
    const empty = buildContentLanguageIndex('pt');
    expect(cardSlugs(empty)).toEqual([]);
    // The prerender skips baking a list whose markup reads exactly this.
    const emptyList = /<ul class="articles-index-list"><\/ul>/;
    expect(empty.outerHTML).toMatch(emptyList);
    expect(buildContentLanguageIndex('vi').outerHTML).not.toMatch(emptyList);
  });

  it('prerenders the client page under its own lang, canonical and no hreflang', async () => {
    vi.stubEnv('DEV', false);
    for (const index of CONTENT_LANGUAGE_INDEX_LIST) {
      const html = await renderContentLanguageIndexShellForPrerender(index.lang);
      const doc = new DOMParser().parseFromString(html, 'text/html');
      expect(doc.querySelector('main')?.outerHTML).toBe(
        buildContentLanguageIndex(index.lang).outerHTML,
      );
      const head = contentLanguageIndexPrerenderHead('https://mistboard.test', index);
      expect(head.url).toBe(`https://mistboard.test/blog/${index.slug}`);
      expect(head.htmlLang).toBe(index.lang);
      expect(head.headLinks).toBe(
        `<link rel="canonical" href="https://mistboard.test/blog/${index.slug}" />`,
      );
      expect(head.headLinks).not.toContain('hreflang');
    }
  });

  it('each Vietnamese and Portuguese article links to its own language`s list', () => {
    for (const lang of ['vi', 'pt'] as const) {
      for (const slug of sourceSlugs(lang)) {
        const page = buildArticlePage(slug);
        const link = page.querySelector<HTMLAnchorElement>('a.article-breadcrumb-language');
        expect(link?.getAttribute('href'), slug).toBe(contentLanguageIndexPath(lang));
        expect(link?.lang).toBe(lang);
        expect(link?.textContent).toBe(`← ${CONTENT_LANGUAGE_INDEXES[lang].linkText}`);
        // The back link is the only one: no English "All articles" beside it.
        expect(
          [...page.querySelectorAll('.article-breadcrumb a')].map((el) => el.getAttribute('href')),
          slug,
        ).toEqual([contentLanguageIndexPath(lang)]);
        expect(listLinks(page), slug).toEqual([contentLanguageIndexPath(lang)]);
      }
    }
  });

  it('/blog, the homepage and English and zh articles do not link to the lists', async () => {
    for (const lang of [undefined, 'zh-Hans', 'zh-Hant'] as const) {
      expect(listLinks(buildArticlesIndex(lang))).toEqual([]);
      expect(listLinks(buildArticlesIndex(lang, 'community'))).toEqual([]);
    }
    // The English source of every translated pair, in English and zh: the page
    // that names its vi or pt partner must not also name the list.
    const sources = CROSS_LANGUAGE_PAIRS.map((pair) => pair.en);
    expect(sources.length).toBeGreaterThan(0);
    for (const slug of sources) {
      expect(listLinks(buildArticlePage(slug)), slug).toEqual([]);
      expect(listLinks(buildArticlePage(slug, 'zh-Hans')), slug).toEqual([]);
    }
    await loadLandingContent();
    const shell = readFileSync('index.html', 'utf8');
    for (const lang of ['en', 'zh-Hans', 'zh-Hant'] as const) {
      const template = document.createElement('template');
      template.innerHTML = renderLandingPageForPrerender(shell, lang);
      expect(listLinks(template.content)).toEqual([]);
    }
  });

  // The DOM checks above see the pages they build; this sees every module, so
  // a nav, footer or homepage row that learned the path would fail here.
  it('only the article breadcrumb and its JSON-LD build a link to a list page', () => {
    const src = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return files(path);
        return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
      });
    const users = files(src)
      .filter((file) => {
        const code = readFileSync(file, 'utf-8');
        return (
          /contentLanguageIndexPath\(|[/'"`](?:co-tuong|xadrez-chines)['"`]/.test(code) &&
          !file.endsWith('content-language-index.ts')
        );
      })
      .map((file) => relative(src, file))
      .sort();
    // The breadcrumb's JSON-LD (#1353) names the same list page as the visible
    // breadcrumb, so it is the one other module allowed to build the path.
    expect(users).toEqual(['article-structured-data.ts', 'articles.ts']);
  });
});
