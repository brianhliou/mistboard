import { beforeAll, describe, expect, it } from 'vitest';
import { translateArticle } from './article-i18n.js';
import { articleBreadcrumbLd, articleDatasetsLd, type JsonLd } from './article-structured-data.js';
import type { Article } from './articles/types.js';
import { articles, findArticle } from './articles-data.js';
import { ensureLocaleCatalog } from './i18n/catalog.js';

const host = 'https://mistboard.com';

// Round-trips through the same serialization the prerender writes into the
// page head, so the test reads what a crawler reads.
function parsed(doc: JsonLd): JsonLd {
  const script = `<script type="application/ld+json">${JSON.stringify(doc).replace(/</g, '\\u003c')}</script>`;
  const body = /<script type="application\/ld\+json">(.*)<\/script>/.exec(script)?.[1] ?? '';
  return JSON.parse(body) as JsonLd;
}

function crumbs(doc: JsonLd): [string, string][] {
  expect(doc['@type']).toBe('BreadcrumbList');
  const items = doc.itemListElement as { position: number; name: string; item: string }[];
  expect(items.map((entry) => entry.position)).toEqual(items.map((_, index) => index + 1));
  return items.map((entry) => [entry.name, entry.item]);
}

function article(slug: string): Article {
  const found = findArticle(slug);
  if (!found) throw new Error(`no article ${slug}`);
  return found;
}

/** Site paths of every /article-data CSV the article links anywhere in its content. */
function linkedCsvPaths(a: Article): string[] {
  const text = JSON.stringify({ ...a, datasets: undefined });
  return [...new Set(text.match(/\/article-data\/[^\s)"'`\\]+\.csv/g) ?? [])];
}

function undeclaredCsvLinks(a: Article): string[] {
  const declared = new Set((a.datasets ?? []).map((d) => d.contentPath));
  return linkedCsvPaths(a).filter((path) => !declared.has(path));
}

beforeAll(async () => {
  await Promise.all([ensureLocaleCatalog('zh-Hans'), ensureLocaleCatalog('zh-Hant')]);
});

describe('article BreadcrumbList', () => {
  it('rules: Home > Rules > game, in each locale', () => {
    const banqi = article('banqi');
    const en = parsed(articleBreadcrumbLd(host, banqi, null, `${host}/rules/banqi`));
    expect(crumbs(en)).toEqual([
      ['Mistboard', `${host}/`],
      ['Rules', `${host}/rules`],
      [banqi.title, `${host}/rules/banqi`],
    ]);
    const hans = translateArticle(banqi, 'zh-Hans');
    const zh = parsed(articleBreadcrumbLd(host, hans, 'zh-Hans', `${host}/zh-hans/rules/banqi`));
    expect(crumbs(zh)).toEqual([
      ['Mistboard', `${host}/zh-hans`],
      ['规则', `${host}/zh-hans/rules`],
      [hans.title, `${host}/zh-hans/rules/banqi`],
    ]);
    expect(hans.title).not.toBe(banqi.title);
  });

  it('blog: Home > Blog > post, with the zh-Hant label and URLs', () => {
    const post = article('chess960-starting-positions');
    const en = parsed(
      articleBreadcrumbLd(host, post, null, `${host}/blog/chess960-starting-positions`),
    );
    expect(crumbs(en)).toEqual([
      ['Mistboard', `${host}/`],
      ['Blog', `${host}/blog`],
      [post.title, `${host}/blog/chess960-starting-positions`],
    ]);
    const hant = translateArticle(post, 'zh-Hant');
    const zh = parsed(
      articleBreadcrumbLd(
        host,
        hant,
        'zh-Hant',
        `${host}/zh-hant/blog/chess960-starting-positions`,
      ),
    );
    expect(crumbs(zh)).toEqual([
      ['Mistboard', `${host}/zh-hant`],
      ['網誌', `${host}/zh-hant/blog`],
      [hant.title, `${host}/zh-hant/blog/chess960-starting-positions`],
    ]);
  });

  it('vi and pt posts: Home > their language list > post', () => {
    const vi = article('luat-co-tuong');
    expect(
      crumbs(parsed(articleBreadcrumbLd(host, vi, null, `${host}/blog/luat-co-tuong`))),
    ).toEqual([
      ['Mistboard', `${host}/`],
      ['Bài viết tiếng Việt', `${host}/blog/co-tuong`],
      [vi.title, `${host}/blog/luat-co-tuong`],
    ]);
    const pt = article('regras-do-xadrez-chines');
    expect(
      crumbs(parsed(articleBreadcrumbLd(host, pt, null, `${host}/blog/regras-do-xadrez-chines`))),
    ).toEqual([
      ['Mistboard', `${host}/`],
      ['Artigos em português', `${host}/blog/xadrez-chines`],
      [pt.title, `${host}/blog/regras-do-xadrez-chines`],
    ]);
  });
});

describe('article Dataset', () => {
  it('the chess960 CSV is a Dataset with a CSV DataDownload under CC BY 4.0', () => {
    const post = article('chess960-starting-positions');
    const url = `${host}/blog/chess960-starting-positions`;
    const docs = articleDatasetsLd(host, post, url).map(parsed);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Chess960 starting position evaluations',
      url,
      creator: { '@type': 'Organization', name: 'Mistboard' },
      distribution: [
        {
          '@type': 'DataDownload',
          encodingFormat: 'text/csv',
          contentUrl: `${host}/article-data/chess960-starting-position-evals.csv`,
        },
      ],
    });
    expect(String(docs[0]?.description)).toContain('960');
    expect(docs[0]?.license).toBe('https://creativecommons.org/licenses/by/4.0/');
  });

  it('an article without datasets emits none', () => {
    expect(articleDatasetsLd(host, article('banqi'), `${host}/rules/banqi`)).toEqual([]);
  });

  it('every article that links an /article-data CSV declares it as a dataset', () => {
    const missing = articles.flatMap((a) =>
      undeclaredCsvLinks(a).map((path) => `${a.slug}: ${path}`),
    );
    expect(missing).toEqual([]);
    expect(articles.some((a) => linkedCsvPaths(a).length > 0)).toBe(true);
  });

  it('the coverage check catches a CSV link with no dataset (planted)', () => {
    const planted = {
      ...article('chess960-starting-positions'),
      datasets: undefined,
    } as Article;
    expect(undeclaredCsvLinks(planted)).toEqual([
      '/article-data/chess960-starting-position-evals.csv',
    ]);
  });
});
