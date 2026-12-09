import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArticleLang } from './article-i18n.js';
import { loadArticleI18n } from './article-i18n-runtime.js';
import type { Article } from './articles/types.js';
import { buildArticlePage, buildRulesIndex, listedRulesArticles } from './articles.js';
import { articles } from './articles-data.js';

// The left rail on rules pages lists every rules page /rules lists, in the
// same order and with the same names, in the page's language. These tests hold
// the rail to the landing's tile grid, which is the /rules list.

const LOCALES: { lang: ArticleLang | undefined; prefix: string }[] = [
  { lang: undefined, prefix: '' },
  { lang: 'zh-Hans', prefix: '/zh-hans' },
  { lang: 'zh-Hant', prefix: '/zh-hant' },
];

function railLinks(page: HTMLElement): HTMLAnchorElement[] {
  return [
    ...page.querySelectorAll<HTMLAnchorElement>('.article-variant-sidebar a.article-variant-link'),
  ];
}

function landingTiles(lang: ArticleLang | undefined): { href: string; label: string }[] {
  return [...buildRulesIndex(lang).querySelectorAll<HTMLAnchorElement>('.rules-landing-tile')].map(
    (tile) => ({
      href: tile.getAttribute('href') ?? '',
      label: tile.querySelector('.rules-landing-tile-label')?.textContent ?? '',
    }),
  );
}

afterEach(() => vi.unstubAllEnvs());

// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

describe('rules page rail', () => {
  it.each(LOCALES)('lists exactly the /rules list in $prefix', ({ lang }) => {
    const expected = landingTiles(lang);
    expect(expected.length).toBeGreaterThan(5);
    for (const slug of ['xiangqi', 'jieqi', 'gomoku', 'banqi']) {
      const page = buildArticlePage(slug, lang);
      const got = railLinks(page).map((link) => ({
        href: link.getAttribute('href') ?? '',
        label: link.querySelector('.article-variant-label')?.textContent ?? '',
      }));
      expect(got, slug).toEqual(expected);
    }
  });

  it.each(LOCALES)('marks only the current page in $prefix', ({ lang, prefix }) => {
    const page = buildArticlePage('jieqi', lang);
    const current = page.querySelectorAll('.article-variant-sidebar [aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute('href')).toBe(`${prefix}/rules/jieqi`);
    expect(current[0]?.classList.contains('active')).toBe(true);
  });

  it.each(LOCALES)(
    'is a labelled nav headed by a link to /rules in $prefix',
    ({ lang, prefix }) => {
      const page = buildArticlePage('xiangqi', lang);
      const rail = page.querySelector('.article-variant-sidebar');
      expect(rail?.tagName).toBe('NAV');
      expect(rail?.getAttribute('aria-label')).toBeTruthy();
      // One landmark: no unnamed nav nested inside the labelled one.
      expect(rail?.querySelectorAll('nav')).toHaveLength(0);
      const heading = rail?.querySelector<HTMLAnchorElement>('a.article-variant-rail-heading');
      expect(heading?.getAttribute('href')).toBe(`${prefix}/rules`);
      expect(heading?.hasAttribute('aria-current')).toBe(false);
      // On /rules itself the heading is the page you are on.
      const landingHeading = buildRulesIndex(lang).querySelector(
        '.article-variant-sidebar a.article-variant-rail-heading',
      );
      expect(landingHeading?.getAttribute('aria-current')).toBe('page');
    },
  );

  it.each(LOCALES.filter((l) => l.lang))(
    'links $prefix pages to $prefix rules URLs',
    ({ lang, prefix }) => {
      const links = railLinks(buildArticlePage('xiangqi', lang));
      expect(links.length).toBeGreaterThan(5);
      for (const link of links) {
        expect(link.getAttribute('href')).toMatch(new RegExp(`^${prefix}/rules/[^/]+$`));
      }
      // Xiangqi leads the list; in Chinese its name is 象棋, never the English.
      expect(links[0]?.querySelector('.article-variant-label')?.textContent).toBe('象棋');
    },
  );

  it('opts rules pages into the narrower rail breakpoint, and nothing else', () => {
    expect(buildArticlePage('xiangqi').classList.contains('article-page-with-rail')).toBe(true);
    expect(buildRulesIndex().classList.contains('article-page-with-rail')).toBe(false);
    expect(
      buildArticlePage('fog-chess-concepts').classList.contains('article-page-with-rail'),
    ).toBe(false);
    expect(buildArticlePage('fog-chess-concepts').querySelector('.article-variant-sidebar')).toBe(
      null,
    );
  });
});

describe('rules page rail gating', () => {
  const plants: Article[] = [];

  afterEach(() => {
    for (const plant of plants.splice(0)) {
      const index = articles.indexOf(plant);
      if (index >= 0) articles.splice(index, 1);
    }
  });

  function plant(slug: string, gameSpecId: Article['gameSpecId']): void {
    const source = articles.find((article) => article.slug === 'xiangqi');
    if (!source) throw new Error('xiangqi rules article missing');
    const planted = { ...source, slug, title: `Planted ${slug} Rules`, gameSpecId } as Article;
    plants.push(planted);
    articles.push(planted);
  }

  // The planted entry is the failure the gate must catch: a rules page for a
  // variant whose public surface is off (mahjong's spec is publicSurface
  // 'hidden'). The control plant, identical but for an ungated variant, shows
  // the planting reaches the rail at all.
  it('leaves out a rules page whose variant is not launched', () => {
    plant('planted-gated', 'mahjong');
    plant('planted-open', 'xiangqi');
    for (const surface of [buildArticlePage('xiangqi'), buildRulesIndex()]) {
      expect(surface.querySelector('a[href="/rules/planted-gated"]')).toBeNull();
      expect(surface.querySelector('a[href="/rules/planted-open"]')).not.toBeNull();
    }
    const slugs = listedRulesArticles().map((article) => article.slug);
    expect(slugs).not.toContain('planted-gated');
    expect(slugs).toContain('planted-open');
  });

  it('leaves out retired variants in production', () => {
    vi.stubEnv('DEV', false);
    const hrefs = railLinks(buildArticlePage('xiangqi')).map((link) => link.getAttribute('href'));
    expect(hrefs).not.toContain('/rules/fortress-xiangqi');
    expect(hrefs).not.toContain('/rules/atomic-xiangqi');
  });
});

describe('rules page back link', () => {
  it.each(LOCALES)('links a rules page to $prefix/rules', ({ lang, prefix }) => {
    for (const slug of ['xiangqi', 'gomoku']) {
      const page = buildArticlePage(slug, lang);
      const links = page.querySelectorAll<HTMLAnchorElement>(
        '.article-sheet .article-rules-back a',
      );
      expect(links, slug).toHaveLength(1);
      expect(links[0]?.getAttribute('href')).toBe(`${prefix}/rules`);
      // Same words as the rail's heading, in the page's language.
      const heading = page.querySelector('.article-variant-sidebar a.article-variant-rail-heading');
      expect(links[0]?.textContent).toBe(`← ${heading?.textContent}`);
      // It sits at the top of the sheet, before the title.
      expect(page.querySelector('.article-sheet')?.firstElementChild?.classList).toContain(
        'article-rules-back',
      );
    }
  });

  it('is not on a blog article or the /rules list', () => {
    const post = buildArticlePage('fog-chess-concepts');
    expect(post.querySelector('.article-rules-back')).toBeNull();
    expect(post.querySelector('a[href="/rules"]')).toBeNull();
    for (const lang of LOCALES.map((l) => l.lang)) {
      expect(buildRulesIndex(lang).querySelector('.article-rules-back')).toBeNull();
    }
  });
});

describe('rules rail styles', () => {
  const css = readFileSync('src/articles.css', 'utf8');

  function px(value: string | undefined): number {
    if (!value) throw new Error('breakpoint not found in articles.css');
    return Number(value);
  }

  // The back link and the rail must swap at one width: both shown wastes the
  // top of the page, both hidden leaves a rules page with no way back to
  // /rules. Each value is read where it is declared, so moving one without the
  // other fails here.
  it('hides the back link exactly where the rail starts', () => {
    const narrowRail = css.match(
      /@media \(min-width: (\d+)px\) and \(max-width: (\d+(?:\.\d+)?)px\) \{\s*\.article-page-with-rail > \.article-variant-sidebar \{[^}]*display: block;/,
    );
    const wideRail = css.match(
      /@media \(min-width: (\d+)px\) \{\s*\.article-toc-sidebar,\s*\.article-variant-sidebar \{/,
    );
    const linkHidden = css.match(
      /@media \(min-width: (\d+)px\) \{\s*\.article-page-with-rail \.article-rules-back \{\s*display: none;/,
    );
    const railStart = px(narrowRail?.[1]);
    // The narrow range runs up to where the wide rail begins, with no gap.
    expect(px(narrowRail?.[2])).toBeLessThan(px(wideRail?.[1]));
    expect(px(narrowRail?.[2])).toBeGreaterThan(px(wideRail?.[1]) - 1);
    expect(px(linkHidden?.[1])).toBe(railStart);
    // Nothing else may show or hide the link at another width.
    expect(css.match(/\.article-rules-back/g)?.length).toBe(3);
  });

  it('gives the back link a 44px tap target', () => {
    const block = css.match(/\.article-rules-back a \{([^}]*)\}/);
    expect(block?.[1]).toMatch(/min-height:\s*44px;/);
    expect(block?.[1]).toMatch(/display:\s*inline-flex;/);
  });

  // The rail's narrower range must keep the sheet at the width the range gave
  // it before the rail (.site-section's 760px cap less 16px padding a side).
  it('pins the sheet column at 728px in the narrower range', () => {
    const block = css.match(
      /@media \(min-width: 1100px\) and \(max-width: 1279\.98px\) \{\s*\.article-shell\.article-page-with-rail \{([^}]*)\}/,
    );
    expect(block?.[1]).toMatch(/grid-template-columns:\s*max-content minmax\(0, 728px\);/);
  });
});
