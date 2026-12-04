// One list page per content language (#1332): /blog/co-tuong gathers every
// Vietnamese article and /blog/xadrez-chines every Portuguese one. A reader
// who arrives on one translated page from search has no other way to find the
// rest: /blog and the homepage never list these pages (articleListable), and
// that stays so.
//
// The page is an index view, not an article: it is not in articles-data, so it
// takes no slot in the per-language caps (vietnamese-cap.test.ts,
// portuguese-cap.test.ts), has no ARTICLE_META entry, and needs no TL;DR or
// thumbnail. The list is computed from the article data, so a new translation
// appears on its language's page with no edit here.
//
// The slug is the term that language's readers search, like the pages it
// lists, rather than a /vi or /pt prefix: prefixes belong to interface locales,
// and the interface stays en/zh-Hans/zh-Hant. Only the page text is in the
// language; the site chrome stays English. Linked only from that language's own
// article pages (the breadcrumb in articles.ts), never from /blog, the homepage,
// the nav or the footer. No hreflang: the page is not a translation of /blog.
//
// The server cannot import web code, so it keeps a copy of the slug, title and
// description for its shell fallback (CONTENT_LANGUAGE_INDEX_META in
// apps/server/src/server-static-pages.ts); seo-meta-length.test.ts keeps the two
// in step.

import type { ContentLanguage } from './language-pairs.js';
import type { Article } from './types.js';

export type ContentLanguageIndex = {
  lang: ContentLanguage;
  /** The page lives at /blog/<slug>. */
  slug: string;
  /** The <title>, " | Mistboard" included. */
  title: string;
  heading: string;
  intro: string;
  /** The meta description. */
  description: string;
  /** The link from each article page in this language to this list. */
  linkText: string;
};

export const CONTENT_LANGUAGE_INDEXES: Record<ContentLanguage, ContentLanguageIndex> = {
  vi: {
    lang: 'vi',
    slug: 'co-tuong',
    title: 'Bài viết tiếng Việt về cờ tướng và cờ úp | Mistboard',
    heading: 'Bài viết tiếng Việt',
    intro: 'Mọi bài viết của Mistboard đã có bản tiếng Việt, bài mới nhất ở trên cùng.',
    description:
      'Các bài viết của Mistboard bằng tiếng Việt về cờ tướng và cờ úp: luật chơi cho người mới học, khai cuộc, tàn cuộc, kỳ thủ nổi tiếng và chơi cờ với máy.',
    linkText: 'Tất cả bài viết tiếng Việt',
  },
  pt: {
    lang: 'pt',
    slug: 'xadrez-chines',
    title: 'Artigos em português sobre xadrez chinês | Mistboard',
    heading: 'Artigos em português',
    intro: 'Todos os artigos do Mistboard que já têm versão em português, os mais recentes primeiro.',
    description:
      'Os artigos do Mistboard em português sobre xadrez chinês (xiangqi): as regras explicadas para quem está começando e como jogar contra o computador no navegador.',
    linkText: 'Todos os artigos em português',
  },
};

export const CONTENT_LANGUAGE_INDEX_LIST: readonly ContentLanguageIndex[] =
  Object.values(CONTENT_LANGUAGE_INDEXES);

export function contentLanguageIndexPath(lang: ContentLanguage): string {
  return `/blog/${CONTENT_LANGUAGE_INDEXES[lang].slug}`;
}

/** The list page served at /blog/<slug>, or null when the slug is not one. */
export function contentLanguageIndexForSlug(slug: string): ContentLanguageIndex | null {
  return CONTENT_LANGUAGE_INDEX_LIST.find((index) => index.slug === slug) ?? null;
}

/**
 * The articles a language's list page shows, newest first. `isLive` is the
 * caller's clock: production and the prerender pass `articleIsLive` at their
 * moment, so a page dated ahead stays off the list until it goes live; dev
 * shows drafts and scheduled pages for review, as /blog does.
 */
export function contentLanguagePosts(
  all: readonly Article[],
  lang: ContentLanguage,
  isLive: (article: Article) => boolean,
): Article[] {
  return all
    .filter(
      (article) =>
        article.kind === 'article' &&
        article.sourceLang === lang &&
        article.showInIndex !== false &&
        article.noindex !== true &&
        isLive(article),
    )
    .sort(
      (a, b) =>
        (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || a.title.localeCompare(b.title),
    );
}
