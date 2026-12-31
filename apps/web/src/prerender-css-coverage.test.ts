// The prerender's build-time CSS check (scripts/prerender-css-coverage.mjs):
// a baked page that does not link the stylesheet styling its markup paints
// unstyled until a lazy chunk brings it, which is how every /rules and /blog
// page flashed before 2026-10-16.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  linkedStylesheets,
  markupClasses,
  prerenderedCssMisses,
  selectorClassSets,
  stylesheetSelectors,
  unlinkedMatchingRules,
} from '../scripts/prerender-css-coverage.mjs';

const page = (links: string[], app: string) =>
  `<!doctype html><html><head>${links
    .map((href) => `<link rel="stylesheet" crossorigin href="/${href}">`)
    .join(
      '',
    )}</head><body><div id="app" class="landing-page articles-route">${app}</div></body></html>`;

const ARTICLE_MARKUP =
  '<nav class="site-nav"></nav><main class="article-page"><aside class="article-variant-sidebar"></aside>' +
  '<article class="article-sheet"><svg><circle class="xq-marker xq-shape--green"/></svg></article></main>';

const sheets = new Map([
  [
    'assets/index-a.css',
    stylesheetSelectors('.landing-page{background:#fff}.site-nav{display:flex}'),
  ],
  [
    'assets/articles-b.css',
    stylesheetSelectors(
      '@media (min-width:900px){.article-page{display:grid}}.articles-route .article-sheet{max-width:70ch}',
    ),
  ],
  [
    'assets/board-annotations-c.css',
    stylesheetSelectors('.xq-arrow--draw.xq-shape--green,.xq-marker.xq-shape--green{fill:#15803d}'),
  ],
  // Rules that cannot match the page: scoped by a class it never uses, an id it
  // lacks, or only negating one of its classes.
  [
    'assets/current-games-d.css',
    stylesheetSelectors(
      '.current-games .xq-marker{filter:none}.landing-page #landing-replay{gap:0}.x:not(.article-page){color:red}',
    ),
  ],
]);

describe('prerender CSS coverage', () => {
  it('counts a :has() argument as required, so a rule keyed on a page part skips pages without it', () => {
    // The study phone dock rule `:has(> .study-phone-dock) > .site-nav` styles
    // the nav only beside the dock; read without its :has() argument it claimed
    // every page with a nav (the 2026-11-15 batch build).
    expect(selectorClassSets(':has(> .study-phone-dock) > .site-nav')).toEqual([
      ['.site-nav', '.study-phone-dock'],
    ]);
    expect(selectorClassSets('.a:has(.b .c)')).toEqual([['.a', '.b', '.c']]);
    // Alternatives inside :has() are not each required.
    expect(selectorClassSets('.a:has(.b, .c)')).toEqual([['.a']]);
    const dock = new Map([
      [
        'assets/study-e.css',
        stylesheetSelectors(':has(> .study-phone-dock) > .site-nav{height:44px}'),
      ],
    ]);
    expect(unlinkedMatchingRules(page([], ARTICLE_MARKUP), dock)).toEqual([]);
  });

  it('reads what selectors require, ignoring negations and attribute values', () => {
    expect(selectorClassSets('.a.b > .c, #d .e:not(.f), [href$=".pdf"]')).toEqual([
      ['.a', '.b', '.c'],
      ['#d', '.e'],
    ]);
    expect(stylesheetSelectors('@keyframes spin{0%{opacity:0}}/* .gone{} */.k{x:1}')).toEqual([
      { selector: '.k', classes: ['.k'] },
    ]);
    expect([...markupClasses('<p class="a  b" id="c"></p>')]).toEqual(['.a', '.b', '#c']);
    expect(linkedStylesheets(page(['assets/x.css'], ''))).toEqual(['assets/x.css']);
  });

  it('counts a data attribute as required, so a rule for a review-only state skips a live board', () => {
    // The play pages bake a live room; `.review-shell[data-phone-notes]` styles
    // only a finished game, and read without its attribute it claimed them all.
    expect(selectorClassSets('.shell[data-phone-notes] .moves')).toEqual([
      ['.shell', '.moves', '[data-phone-notes]'],
    ]);
    expect(selectorClassSets('.row:not([data-over])')).toEqual([['.row']]);
    const review = new Map([
      ['assets/review-f.css', stylesheetSelectors('.shell[data-phone-notes] .moves{height:0}')],
    ]);
    expect(
      unlinkedMatchingRules(page([], '<div class="shell"><ol class="moves"></ol></div>'), review),
    ).toEqual([]);
    // Planted failure: the same rule on a page that carries the attribute.
    expect(
      unlinkedMatchingRules(
        page([], '<div class="shell" data-phone-notes="open"><ol class="moves"></ol></div>'),
        review,
      ).map((miss) => miss.stylesheet),
    ).toEqual(['assets/review-f.css']);
  });

  it('reads :is() as the selectors it stands for', () => {
    // `.table:is(.table--a, .table--b) .seat` styles two games' tables. Dropped
    // as an argument, it claimed every table on the site.
    expect(selectorClassSets('.table:is(.table--a, .table--b) .seat')).toEqual([
      ['.table', '.table--a', '.seat'],
      ['.table', '.table--b', '.seat'],
    ]);
    const games = new Map([
      ['assets/a-g.css', stylesheetSelectors('.table:is(.table--a, .table--b) .seat{gap:0}')],
    ]);
    const table = (name: string) =>
      page([], `<div class="table ${name}"><p class="seat"></p></div>`);
    expect(unlinkedMatchingRules(table('table--c'), games)).toEqual([]);
    // Planted failure: either alternative on its own still counts.
    for (const name of ['table--a', 'table--b'])
      expect(unlinkedMatchingRules(table(name), games)).toHaveLength(1);
  });

  it('flags a page that leaves out the stylesheet of the chunk that renders it', () => {
    const misses = unlinkedMatchingRules(page(['assets/index-a.css'], ARTICLE_MARKUP), sheets);
    expect(misses.map((m) => m.stylesheet)).toEqual([
      'assets/articles-b.css',
      'assets/board-annotations-c.css',
    ]);
    expect(misses[0]!.selectors).toEqual(['.article-page', '.articles-route .article-sheet']);
  });

  it('takes a rule the page carries in its own <style> as styled', () => {
    const own = (css: string) =>
      page(['assets/index-a.css'], `<style>${css}</style><main class="article-page"></main>`);
    const grid = new Map([
      ['assets/articles-b.css', stylesheetSelectors('.article-page{display:grid}')],
    ]);
    expect(unlinkedMatchingRules(own('.article-page { display: grid; }'), grid)).toEqual([]);
    // A minifier joins two rules with one body into a list the source never had.
    const joined = new Map([
      ['assets/articles-b.css', stylesheetSelectors('.article-page,.article-sheet{gap:0}')],
    ]);
    expect(
      unlinkedMatchingRules(own('.article-page { gap: 0; } .article-sheet { gap: 0; }'), joined),
    ).toEqual([]);
    expect(unlinkedMatchingRules(own('.article-sheet { gap: 0; }'), joined)).toHaveLength(1);
    // Planted failure: a <style> with other rules covers nothing.
    expect(unlinkedMatchingRules(own('.article-sheet { gap: 0; }'), grid)).toHaveLength(1);
  });

  it('passes a page that links them, whatever unrelated sheets exist', () => {
    const linked = [
      'assets/index-a.css',
      'assets/articles-b.css',
      'assets/board-annotations-c.css',
    ];
    expect(unlinkedMatchingRules(page(linked, ARTICLE_MARKUP), sheets)).toEqual([]);
  });

  describe('over a dist directory', () => {
    let dist = '';
    afterEach(async () => {
      if (dist) await rm(dist, { recursive: true, force: true });
    });

    it('checks baked pages, skips the empty shell, and names the page and sheet', async () => {
      dist = await mkdtemp(join(tmpdir(), 'css-coverage-'));
      await mkdir(join(dist, 'assets'));
      await mkdir(join(dist, 'rules'));
      await mkdir(join(dist, 'blog'));
      await mkdir(join(dist, 'zh-hans'));
      await writeFile(join(dist, 'assets', 'index-a.css'), '.landing-page{color:red}');
      await writeFile(join(dist, 'assets', 'articles-b.css'), '.article-page{display:grid}');
      await writeFile(
        join(dist, 'index.html'),
        '<html><head></head><body><div id="app"></div></body></html>',
      );
      await writeFile(
        join(dist, 'rules', 'banqi.html'),
        page(['assets/index-a.css'], ARTICLE_MARKUP),
      );
      await writeFile(
        join(dist, 'rules.html'),
        page(['assets/index-a.css', 'assets/articles-b.css'], ARTICLE_MARKUP),
      );
      // Planted locale regression: a protected copy still needs its route CSS.
      await writeFile(
        join(dist, 'zh-hans', 'about.html'),
        page(['assets/index-a.css'], `<div class="crawler-copy">${ARTICLE_MARKUP}</div>`),
      );
      // Planted #964 regression: nested community files remain in the CSS scan.
      await writeFile(
        join(dist, 'blog', 'community.html'),
        page(['assets/index-a.css'], `<div class="crawler-copy">${ARTICLE_MARKUP}</div>`),
      );
      expect(await prerenderedCssMisses(dist)).toEqual({
        pages: 4,
        lines: [
          'blog/community.html: /assets/articles-b.css (.article-page)',
          'rules/banqi.html: /assets/articles-b.css (.article-page)',
          'zh-hans/about.html: /assets/articles-b.css (.article-page)',
        ],
      });
    });
  });
});
