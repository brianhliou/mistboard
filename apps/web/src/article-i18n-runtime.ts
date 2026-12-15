// The browser's door to article-i18n.ts (#1352). That module holds every zh
// dictionary, about 2.5 MB, and an English page never reads it: with no zh
// language, publishedArticleLang is undefined, translateArticleText returns
// its input and localizedArticleHref is the plain English path. So the client
// imports it only for a zh locale, through loadArticleI18n, and the article
// renderer calls these wrappers, which answer an English page without it.
//
// A zh render that reaches a wrapper before the load throws instead of
// quietly rendering English. Server code (article-meta, the prerender's own
// lookups) keeps importing article-i18n.ts directly.
import type * as ArticleI18nModule from './article-i18n.js';
import type { ArticleLang } from './article-i18n.js';
import type { Article } from './articles-data.js';
import { type Locale, localizedHref } from './i18n/locale.js';

let loaded: typeof ArticleI18nModule | null = null;

function zhLang(locale: Locale | null | undefined): ArticleLang | undefined {
  return locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : undefined;
}

/** Loads the zh dictionaries when `locale` is a zh locale; a no-op otherwise.
 *  Await it before rendering article content for that locale. */
export async function loadArticleI18n(locale: Locale | null | undefined): Promise<void> {
  if (!zhLang(locale) || loaded) return;
  loaded = await import('./article-i18n.js');
}

/** Whether the zh dictionaries are loaded (tests, and callers that branch). */
export function articleI18nLoaded(): boolean {
  return loaded !== null;
}

function i18n(): typeof ArticleI18nModule {
  if (!loaded) {
    throw new Error('article-i18n is not loaded: await loadArticleI18n(locale) before a zh render');
  }
  return loaded;
}

export function publishedArticleLang(
  slug: string,
  requested: ArticleLang | undefined,
): ArticleLang | undefined {
  return requested ? i18n().publishedArticleLang(slug, requested) : undefined;
}

export function translateArticle(article: Article, lang: ArticleLang): Article {
  return i18n().translateArticle(article, lang);
}

export function translateArticleText(lang: ArticleLang | undefined, text: string): string {
  return lang ? i18n().translateArticleText(lang, text) : text;
}

export function localizedArticleHref(article: Article, locale: Locale): string {
  if (zhLang(locale)) return i18n().localizedArticleHref(article, locale);
  return localizedHref(`/${article.kind === 'rules' ? 'rules' : 'blog'}/${article.slug}`, locale);
}
