// The prerender's build-time preload budget (scripts/prerender-preload-budget.mjs):
// a baked /blog or /rules page may preload only so many scripts, because
// Googlebot fetches each one to render the page (#1352). Blind spot, by
// design: it counts the baked <link rel="modulepreload"> tags, not the chunks
// the client imports later at runtime.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONTENT_PAGE_PRELOAD_BUDGET,
  isContentPage,
  isZhPage,
  modulePreloadCount,
  preloadBudgetMisses,
  prerenderedPreloadMisses,
  WIDGET_PAGE_PRELOAD_BUDGET,
} from '../scripts/prerender-preload-budget.mjs';

function page(preloads: number, { widget = false } = {}): string {
  const links = Array.from(
    { length: preloads },
    (_, i) => `<link rel="modulepreload" crossorigin href="/assets/chunk-${i}.js">`,
  ).join('');
  const body = widget
    ? '<figure data-pending-widget="xq-replay"><div class="article-interactive-target"></div></figure>'
    : '<figure class="article-figure article-figure-static"></figure>';
  return `<!doctype html><html><head><link rel="stylesheet" href="/assets/a.css">${links}</head><body>${body}</body></html>`;
}

describe('prerender preload budget', () => {
  it('counts modulepreload links and nothing else', () => {
    expect(modulePreloadCount(page(3))).toBe(3);
    expect(
      modulePreloadCount('<link rel="preload" href="/a.js"><script src="/b.js"></script>'),
    ).toBe(0);
  });

  it('fails an article that preloads what it did before #1352 (98 scripts, no widget)', () => {
    // The planted failure: blog/fog-future.html baked 98 modulepreloads on
    // revision d515b73c9, the replay code included, though it has no replay.
    const lines = preloadBudgetMisses([{ file: 'blog/fog-future.html', html: page(98) }]);
    expect(lines).toEqual([
      `blog/fog-future.html: 98 modulepreloads, budget ${CONTENT_PAGE_PRELOAD_BUDGET}`,
    ]);
  });

  it('passes the counts measured after the split', () => {
    expect(
      preloadBudgetMisses([
        { file: 'blog/fog-future.html', html: page(80) },
        { file: 'zh-hans/blog/fog-future.html', html: page(82) },
        {
          file: 'blog/puzzles-with-more-than-one-solution.html',
          html: page(100, { widget: true }),
        },
      ]),
    ).toEqual([]);
  });

  it('fails an English page that preloads the zh article dictionaries', () => {
    // The planted failure: every English article preloaded
    // /assets/article-i18n-<hash>.js (2.5 MB) before the second cut of #1352.
    const dictionaries =
      '<link rel="modulepreload" crossorigin href="/assets/article-i18n-CJ_t_vbu.js">';
    const facade =
      '<link rel="modulepreload" crossorigin href="/assets/article-i18n-runtime-B-wIH0et.js">';
    const withLinks = (links: string) => page(80).replace('</head>', `${links}</head>`);
    expect(
      preloadBudgetMisses([{ file: 'blog/fog-future.html', html: withLinks(dictionaries) }]),
    ).toEqual(['blog/fog-future.html: an English page preloads the zh article dictionaries']);
    expect(
      preloadBudgetMisses([
        { file: 'rules/xiangqi.html', html: withLinks(facade) },
        { file: 'zh-hans/blog/fog-future.html', html: withLinks(facade + dictionaries) },
        { file: 'zh-hant/rules.html', html: withLinks(dictionaries) },
      ]),
    ).toEqual([]);
    expect(isZhPage('zh-hant/blog/fog-future.html')).toBe(true);
    expect(isZhPage('blog/zh-hans-guide.html')).toBe(false);
  });

  it('gives a page with a widget the larger budget, and holds it to that', () => {
    expect(
      preloadBudgetMisses([
        { file: 'w.html', html: page(WIDGET_PAGE_PRELOAD_BUDGET, { widget: true }) },
      ]),
    ).toEqual([]);
    expect(
      preloadBudgetMisses([
        { file: 'w.html', html: page(WIDGET_PAGE_PRELOAD_BUDGET + 1, { widget: true }) },
      ]),
    ).toEqual([
      `w.html: ${WIDGET_PAGE_PRELOAD_BUDGET + 1} modulepreloads, budget ${WIDGET_PAGE_PRELOAD_BUDGET} (has a widget)`,
    ]);
  });

  it('checks blog and rules pages in every locale, and nothing else', () => {
    for (const path of [
      'blog.html',
      'rules.html',
      'blog/fog-future.html',
      'rules/xiangqi.html',
      'zh-hans/blog.html',
      'zh-hant/rules/jieqi.html',
    ]) {
      expect(isContentPage(path), path).toBe(true);
    }
    for (const path of [
      'index.html',
      'about.html',
      'zh-hans/index.html',
      'analysis-xiangqi.html',
    ]) {
      expect(isContentPage(path), path).toBe(false);
    }
  });

  describe('over a dist directory', () => {
    let dir = '';
    afterEach(async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
      dir = '';
    });

    it('reports the over-budget content page and skips the homepage', async () => {
      dir = await mkdtemp(join(tmpdir(), 'preload-budget-'));
      await mkdir(join(dir, 'blog'), { recursive: true });
      await mkdir(join(dir, 'assets'), { recursive: true });
      await writeFile(join(dir, 'index.html'), page(200));
      await writeFile(join(dir, 'blog', 'ok.html'), page(10));
      await writeFile(join(dir, 'blog', 'heavy.html'), page(98));
      await writeFile(join(dir, 'assets', 'stray.html'), page(200));
      const result = await prerenderedPreloadMisses(dir);
      expect(result.pages).toBe(2);
      expect(result.lines).toEqual([
        `blog/heavy.html: 98 modulepreloads, budget ${CONTENT_PAGE_PRELOAD_BUDGET}`,
      ]);
    });
  });
});
