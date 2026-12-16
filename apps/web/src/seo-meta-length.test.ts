import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isArticleTranslationPublished, translateArticle } from './article-i18n.js';
import { CONTENT_LANGUAGE_INDEX_LIST } from './articles/content-language-index.js';
import { articles } from './articles-data.js';
import { clubWashingtonPrerenderHead } from './club-washington-page.js';
import {
  articlesIndexPrerenderHead,
  contentLanguageIndexPrerenderHead,
  rulesIndexPrerenderHead,
} from './pages-static.js';
import {
  SEO_DESCRIPTION_MIN,
  SEO_TITLE_MAX,
  SEO_TITLE_MIN,
  SEO_ZH_DESCRIPTION_MIN_CHARS,
  seoMetaLengthProblems,
  seoTextLength,
} from './seo-meta-length.js';
import { articleIsNoindex } from './variant-public-surfaces.js';

const appsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

it('describes the searched rules in the zh-Hant banqi search snippet', () => {
  const banqi = articles.find((article) => article.slug === 'banqi')!;
  const localized = translateArticle(banqi, 'zh-Hant');
  // These are the title and description inputs used by the prerenderer.
  expect({
    title: `${localized.seoTitle ?? localized.title} | Mistboard`,
    description: localized.summary,
  }).toEqual({
    title: '暗棋規則與玩法：大小順序、炮怎麼吃、能不能連吃 | Mistboard',
    description:
      '暗棋規則一次看懂：大小順序是將、士、象、車、馬、炮、兵，只能吃同級或更小的子；兵能吃將，將卻不能吃兵；炮隔一子可吃任何翻開的敵子。標準暗棋不能連吃，台灣常見的連吃玩法另有說明。免註冊，直接和電腦對弈。',
  });
});

// Pages over the title ceiling when it landed (#1349, 2026-12-08), each
// waiting on its own retitle through a shorter seoTitle. Remove a page here
// when its title is fixed; the test fails on a listed page that now fits and
// on any page over the ceiling that is not listed, so the list only shrinks.
// Emptied by #1351, when the last 31 blog pages got shorter seoTitles; it
// stays so a future ceiling change can land the same way.
const OVER_TITLE_CEILING: ReadonlySet<string> = new Set<string>();

describe('seoTextLength', () => {
  // Planted failure: /bot/misty's title before #1349, which listed every game.
  it('flags a title over the ceiling, and one at it passes', () => {
    const description = 'd'.repeat(SEO_DESCRIPTION_MIN);
    const long =
      'Play Misty · fog chess, fog xiangqi, banqi, jungle chess, flip jungle and xiangqi mahjong bot | Mistboard';
    expect(seoMetaLengthProblems('/bot/misty', { title: long, description })).toEqual([
      `/bot/misty: title ${seoTextLength(long)} > ${SEO_TITLE_MAX}: ${long}`,
    ]);
    const atCeiling = `${'x'.repeat(SEO_TITLE_MAX - 12)} | Mistboard`;
    expect(seoMetaLengthProblems('/x', { title: atCeiling, description })).toEqual([]);
    // Thirty CJK characters are sixty wide: a zh title is held to the same width.
    const zh = `${'暗'.repeat(30)} | Mistboard`;
    expect(seoMetaLengthProblems('/zh', { title: zh, description })).toHaveLength(1);
  });

  // Planted failure: /zh-hans/blog/pikafish's description before #1441, 86
  // characters (172 wide), one of the zh pages Bing's 2026-12-15 scan flagged.
  it('flags a zh description under the character floor though it is wide enough', () => {
    const title = '皮卡鱼象棋在线免费对弈 | Mistboard';
    const thin =
      '皮卡鱼象棋在线免费对弈，不用注册、不用安装。摆好局面或导入棋谱，皮卡鱼就在浏览器里分析，给出评分和最佳着法；另有八个较容易的电脑级别。想下载引擎，页面附皮卡鱼官方项目链接。';
    expect(seoTextLength(thin)).toBeGreaterThanOrEqual(SEO_DESCRIPTION_MIN);
    expect(seoMetaLengthProblems('/zh-hans/blog/pikafish', { title, description: thin })).toEqual([
      `/zh-hans/blog/pikafish: zh description ${[...thin].length} chars < ${SEO_ZH_DESCRIPTION_MIN_CHARS}: ${thin}`,
    ]);
    const full = `${thin}${'棋'.repeat(SEO_ZH_DESCRIPTION_MIN_CHARS - [...thin].length)}`;
    expect(seoMetaLengthProblems('/zh-hans/blog/pikafish', { title, description: full })).toEqual(
      [],
    );
  });

  it('counts a CJK character as two and everything else as one', () => {
    expect(seoTextLength('Rules | Mistboard')).toBe(17);
    expect(seoTextLength('规则 | Mistboard')).toBe(16);
    expect(seoTextLength('象棋，规则。')).toBe(12);
    expect(seoTextLength('Lại Lý Huynh')).toBe(12);
  });

  // The server checks its own route tables with a copy of this module (it
  // cannot import web code); the two must measure the same way.
  it('matches its server twin below the header comment', () => {
    const code = (path: string) => readFileSync(path, 'utf-8').replace(/^(\/\/.*\n)+/, '');
    expect(code(resolve(appsDir, 'server/src/seo-meta-length.ts'))).toBe(
      code(resolve(appsDir, 'web/src/seo-meta-length.ts')),
    );
  });
});

// Every title and description the prerender bakes from these sources. Bing
// Webmaster Tools flagged 35 descriptions and 13 titles as too short on
// 2026-10-15, most of them zh pages whose summary was a third shorter than the
// English it translates; a raw character count calls those fine, so the floor
// is measured in seoTextLength. The server's own routes (SPA_ROUTE_META and the
// index shells) are checked by apps/server/src/seo-meta-length.test.ts.
describe('prerendered page meta is long enough to describe the page', () => {
  const pages: Array<{ page: string; title: string; description: string }> = [];
  for (const article of articles) {
    // A noindex page (a retired variant's rules) is out of search results.
    if (article.status !== 'published' || articleIsNoindex(article)) continue;
    const base = article.kind === 'rules' ? 'rules' : 'blog';
    const langs =
      !article.sourceLang && isArticleTranslationPublished(article.slug)
        ? ([null, 'zh-Hans', 'zh-Hant'] as const)
        : ([null] as const);
    for (const lang of langs) {
      const localized = lang ? translateArticle(article, lang) : article;
      pages.push({
        page: `${lang ? `/${lang.toLowerCase()}` : ''}/${base}/${article.slug}`,
        // Same expressions as the article loop in scripts/prerender-articles.mjs.
        title: `${localized.seoTitle ?? localized.title} | Mistboard`,
        description: localized.summary,
      });
    }
  }
  for (const lang of [null, 'zh-Hans', 'zh-Hant'] as const) {
    for (const head of [
      articlesIndexPrerenderHead('https://mistboard.com', lang),
      articlesIndexPrerenderHead('https://mistboard.com', lang, 'community'),
      rulesIndexPrerenderHead('https://mistboard.com', lang),
      clubWashingtonPrerenderHead('https://mistboard.com', lang ?? 'en'),
    ]) {
      pages.push({ page: head.url.replace('https://mistboard.com', ''), ...head });
    }
  }
  // Each content language's list page (#1332), baked once in its own language.
  const languageIndexPaths = new Set<string>();
  for (const index of CONTENT_LANGUAGE_INDEX_LIST) {
    const head = contentLanguageIndexPrerenderHead('https://mistboard.com', index);
    const page = head.url.replace('https://mistboard.com', '');
    languageIndexPaths.add(page);
    pages.push({ page, title: head.title, description: head.description });
  }
  // Pages whose meta the prerender script spells out as literals: the two zh
  // homepages. /player, /feed, /changelog, /learn/xiangqi, /puzzles and /patron
  // now bake from the server's SPA_ROUTE_META, which the server's own
  // seo-meta-length test checks.
  const prerender = readFileSync(resolve(appsDir, 'web/scripts/prerender-articles.mjs'), 'utf-8');
  const unquote = (s: string) => s.replace(/\\(.)/g, '$1');
  const literal = [
    ...prerender.matchAll(/title: '((?:[^'\\]|\\.)*)',\s*description:\s*'((?:[^'\\]|\\.)*)'/g),
  ];
  for (const [, title, description] of literal) {
    pages.push({
      page: `prerender-articles.mjs "${unquote(title)}"`,
      title: unquote(title),
      description: unquote(description),
    });
  }

  it('finds the literal meta in the prerender script', () => {
    expect(literal.length).toBeGreaterThanOrEqual(2);
  });

  // The server's ARTICLES_INDEX_META, RULES_INDEX_META and
  // CONTENT_LANGUAGE_INDEX_META serve the same indexes when the baked file is
  // missing; a copy edit has to land in both.
  it('the index meta matches the server shell fallback', () => {
    const server = readFileSync(resolve(appsDir, 'server/src/server-static-pages.ts'), 'utf-8');
    expect(languageIndexPaths).toEqual(new Set(['/blog/co-tuong', '/blog/xadrez-chines']));
    for (const p of pages.filter(
      (p) =>
        /\/(blog|blog\/community|rules|washington-xiangqi)$/.test(p.page) ||
        languageIndexPaths.has(p.page),
    )) {
      expect(server, `${p.page} title`).toContain(`title: '${p.title}'`);
      expect(server, `${p.page} description`).toContain(`'${p.description}'`);
    }
  });

  it(`titles run ${SEO_TITLE_MIN} to ${SEO_TITLE_MAX} and descriptions reach ${SEO_DESCRIPTION_MIN} (CJK counts double)`, () => {
    const problems = pages.flatMap((p) => seoMetaLengthProblems(p.page, p));
    if (process.env.SEO_DUMP) console.log(problems.join('\n'));
    const excused = (problem: string) =>
      OVER_TITLE_CEILING.has(problem.split(': ')[0]!) && / title \d+ > /.test(problem);
    expect(problems.filter((problem) => !excused(problem))).toEqual([]);
  });

  it('every page excused from the title ceiling is still over it', () => {
    const fits = [...OVER_TITLE_CEILING].filter((page) => {
      const p = pages.find((candidate) => candidate.page === page);
      return !p || seoTextLength(p.title) <= SEO_TITLE_MAX;
    });
    expect(fits).toEqual([]);
  });
});
