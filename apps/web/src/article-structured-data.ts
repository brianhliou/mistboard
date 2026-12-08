// JSON-LD for the prerendered article and rules pages beyond the Article node
// (#1353), baked by scripts/prerender-articles.mjs into each page's head:
// - BreadcrumbList: Home > Rules > <game>, Home > Blog > <post>, or for a
//   Vietnamese or Portuguese post Home > <its language's list> > <post>. Names
//   come from the nav labels and the page's own title, in the page's language;
//   every URL is absolute and in the page's own locale.
// - Dataset: one per downloadable file the article declares (`datasets`), with
//   a DataDownload for the file itself.
//
// The zh labels need their catalog chunk loaded first: call
// ensureLocaleCatalog('zh-Hans') and ('zh-Hant') once before building them.
import type { ArticleLang } from './article-i18n.js';
import {
  CONTENT_LANGUAGE_INDEXES,
  contentLanguageIndexPath,
} from './articles/content-language-index.js';
import type { Article } from './articles/types.js';
import { t } from './i18n/catalog.js';

export type JsonLd = Record<string, unknown>;
export type Crumb = { name: string; url: string };

export function breadcrumbListLd(crumbs: readonly Crumb[]): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: crumb.url,
    })),
  };
}

const LOCALE_PREFIX: Record<ArticleLang, string> = {
  'zh-Hans': '/zh-hans',
  'zh-Hant': '/zh-hant',
};

/** The site's home in one locale, as the prerendered home pages answer it. */
export function localizedHomeUrl(host: string, lang: ArticleLang | null): string {
  return lang ? `${host}${LOCALE_PREFIX[lang]}` : `${host}/`;
}

/**
 * Home > section > page for one prerendered variant of an article. `article`
 * is the localized article (its title in the page's language), `url` the
 * page's own canonical URL.
 */
export function articleBreadcrumbLd(
  host: string,
  article: Article,
  lang: ArticleLang | null,
  url: string,
): JsonLd {
  const home: Crumb = { name: 'Mistboard', url: localizedHomeUrl(host, lang) };
  const prefix = lang ? LOCALE_PREFIX[lang] : '';
  const locale = lang ?? 'en';
  const section: Crumb =
    article.kind === 'rules'
      ? { name: t('nav.rules', {}, locale), url: `${host}${prefix}/rules` }
      : article.sourceLang
        ? {
            name: CONTENT_LANGUAGE_INDEXES[article.sourceLang].heading,
            url: `${host}${contentLanguageIndexPath(article.sourceLang)}`,
          }
        : { name: t('nav.blog', {}, locale), url: `${host}${prefix}/blog` };
  return breadcrumbListLd([home, section, { name: article.title, url }]);
}

/** A Dataset per file the article declares; empty when it declares none. */
export function articleDatasetsLd(host: string, article: Article, url: string): JsonLd[] {
  return (article.datasets ?? []).map((dataset) => ({
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: dataset.name,
    description: dataset.description,
    url,
    ...(dataset.license ? { license: dataset.license } : {}),
    isAccessibleForFree: true,
    creator: { '@type': 'Organization', name: 'Mistboard', url: `${host}/` },
    distribution: [
      {
        '@type': 'DataDownload',
        encodingFormat: dataset.encodingFormat,
        contentUrl: `${host}${dataset.contentPath}`,
      },
    ],
  }));
}
