import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { seoMetaLengthProblems, seoTextLength } from './seo-meta-length.js';
import {
  ARTICLES_INDEX_META,
  COMMUNITY_INDEX_META,
  CONTENT_LANGUAGE_INDEX_META,
  RULES_INDEX_META,
  SPA_ROUTE_META,
} from './server-static-pages.js';

test('seoTextLength counts a CJK character as two', () => {
  assert.equal(seoTextLength('规则 | Mistboard'), 16);
  assert.equal(seoTextLength('Rules | Mistboard'), 17);
});

// Bing Webmaster Tools flagged /streamer's description and the /api-docs,
// /zh-hant/videos and index titles as too short on 2026-10-15. Every route
// whose meta the server writes itself is held to the floors the prerendered
// pages are (apps/web/src/seo-meta-length.test.ts).
test('server route meta is long enough to describe the page', () => {
  const pages = [
    ...Object.entries(SPA_ROUTE_META).map(([page, meta]) => ({ page, meta })),
    ...Object.entries(ARTICLES_INDEX_META).map(([lang, meta]) => ({ page: `${lang} /blog`, meta })),
    ...Object.entries(COMMUNITY_INDEX_META).map(([lang, meta]) => ({
      page: `${lang} /blog/community`,
      meta,
    })),
    ...Object.entries(RULES_INDEX_META).map(([lang, meta]) => ({ page: `${lang} /rules`, meta })),
    ...Object.entries(CONTENT_LANGUAGE_INDEX_META).map(([slug, meta]) => ({
      page: `/blog/${slug}`,
      meta,
    })),
  ];
  const problems = pages.flatMap(({ page, meta }) => seoMetaLengthProblems(page, meta));
  if (process.env.SEO_DUMP) console.log(problems.join('\n'));
  assert.deepEqual(problems, []);
});

test('explicit prerender metadata meets the same length floors as server route metadata', () => {
  type LocaleMeta = Record<string, { title: string; description: string }>;
  const routes: Array<{
    route: string;
    metaByLocale?: LocaleMeta;
    metaByVariant?: Record<string, LocaleMeta>;
  }> = JSON.parse(
    readFileSync(new URL('../../../config/prerender-routes.json', import.meta.url), 'utf8'),
  );
  const localeProblems = (page: string, byLocale: LocaleMeta = {}) =>
    Object.entries(byLocale).flatMap(([locale, meta]) =>
      seoMetaLengthProblems(`${locale} ${page}`, meta),
    );
  // metaByVariant is a non-xiangqi board's own copy (/analysis/jieqi).
  const problems = routes.flatMap(({ route, metaByLocale, metaByVariant }) => [
    ...localeProblems(route, metaByLocale),
    ...Object.entries(metaByVariant ?? {}).flatMap(([variant, byLocale]) =>
      localeProblems(route.replace(':variant', variant), byLocale),
    ),
  ]);
  assert.deepEqual(problems, []);
});

// An analysis board is served two ways: its prerendered file on a bare URL and
// the server shell with SPA_ROUTE_META under a query. Until 2026-12-02 the two
// zh xiangqi titles differed (the prerender lacked 在线/線上); every board in
// every locale must now read the same either way.
test('prerendered analysis board and editor meta matches the server route meta', () => {
  type LocaleMeta = Record<string, { title: string; description: string }>;
  const routes: Array<{
    route: string;
    metaByLocale?: LocaleMeta;
    metaByVariant?: Record<string, LocaleMeta>;
  }> = JSON.parse(
    readFileSync(new URL('../../../config/prerender-routes.json', import.meta.url), 'utf8'),
  );
  const prefixes = { en: '', 'zh-Hans': '/zh-hans', 'zh-Hant': '/zh-hant' } as const;
  // The editors joined on 2026-12-03 (#1314).
  for (const surface of ['analysis', 'editor'] as const) {
    const row = routes.find(({ route }) => route === `/${surface}/:variant`)!;
    const boards: Array<[string, LocaleMeta | undefined]> = [
      ['xiangqi', row.metaByLocale],
      ...Object.entries(row.metaByVariant ?? {}),
    ];
    const checked = new Set<string>();
    for (const [variant, byLocale] of boards) {
      for (const [locale, prefix] of Object.entries(prefixes)) {
        const path = `${prefix}/${surface}/${variant}`;
        const served = SPA_ROUTE_META[path];
        if (!served) continue;
        checked.add(path);
        assert.deepEqual(
          byLocale?.[locale],
          { title: served.title, description: served.description },
          path,
        );
      }
    }
    // Every zh board the server serves has prerendered copy to match.
    const zh = new RegExp(`^/zh-han[st]/${surface}/`);
    for (const path of Object.keys(SPA_ROUTE_META))
      if (zh.test(path)) assert.ok(checked.has(path), path);
  }
});

test('metadata floors reject the former thin Chinese FAQ headings and opening questions', () => {
  // Planted regression: navigation labels and a single FAQ question were used
  // as the complete search snippet in both the server and prerender table.
  for (const [page, title, description] of [
    ['/zh-hans/faq', '常见问题 | Mistboard', '有网页版吗？需要下载吗？'],
    ['/zh-hant/faq', '常見問題 | Mistboard', '有網頁版嗎？需要下載嗎？'],
  ]) {
    assert.deepEqual(seoMetaLengthProblems(page!, { title: title!, description: description! }), [
      `${page}: title 20 < 25: ${title}`,
      `${page}: description 24 < 100: ${description}`,
    ]);
  }
});
