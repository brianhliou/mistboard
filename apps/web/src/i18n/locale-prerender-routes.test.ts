import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLAY_PAGE_SLUGS } from '@mistboard/game/play-pages';
import { describe, expect, it } from 'vitest';
import { expandPrerenderRoutes } from '../../scripts/prerender-routes.mjs';
import { ABOUT_NAV_GROUPS } from '../about-nav-items.js';
import { ANALYSIS_VARIANTS, LOCALIZED_ANALYSIS_VARIANT_IDS } from '../analysis-catalog.js';
import { EDITOR_VARIANT_IDS, LOCALIZED_EDITOR_VARIANT_IDS } from '../editor/editor-catalog.js';
import { localeSwitchNavigation, localizedHref } from './locale.js';

// The prerender route table decides which pages exist at /zh-hans and /zh-hant;
// localizedHref decides where links, the About rail and the language switcher
// send a Chinese reader. They are two lists, so this test reads the table and
// holds localizedHref to it in both directions: a zh page every link skips is
// unreachable, and a prefix on a page with no zh copy is a 404.
const table = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../config/prerender-routes.json'), 'utf8'),
);
const rows = expandPrerenderRoutes(table, {
  analysis: ANALYSIS_VARIANTS.map(({ id }) => id),
  analysisLocalized: LOCALIZED_ANALYSIS_VARIANT_IDS,
  editor: EDITOR_VARIANT_IDS,
  editorLocalized: LOCALIZED_EDITOR_VARIANT_IDS,
  play: PLAY_PAGE_SLUGS,
});
const englishRows = rows.filter((row) => row.locale === 'en');
const zhPaths = new Set(
  englishRows.filter((row) => row.locales.includes('zh-Hans')).map((row) => row.route),
);

describe('localizedHref follows the prerender route table', () => {
  it('reads a table with zh pages in it', () => {
    // Guards the guard: an empty read would pass every check below.
    expect(zhPaths.has('/about')).toBe(true);
    expect(englishRows.some((row) => row.locales.length === 1)).toBe(true);
  });

  for (const row of englishRows) {
    const zh = row.locales.includes('zh-Hans');
    it(`${row.route} ${zh ? 'links to its zh pages' : 'stays on the bare path'}`, () => {
      expect(row.locales.includes('zh-Hant')).toBe(zh);
      expect(localizedHref(row.route, 'zh-Hans')).toBe(zh ? `/zh-hans${row.route}` : row.route);
      expect(localizedHref(row.route, 'zh-Hant')).toBe(zh ? `/zh-hant${row.route}` : row.route);
      expect(localizedHref(`/zh-hans${row.route}`, 'en')).toBe(row.route);
    });
  }

  it('sends every About rail link to a zh page only when the table has one', () => {
    for (const item of ABOUT_NAV_GROUPS.flat()) {
      const path = item.href.split(/[?#]/)[0]!;
      const expected = zhPaths.has(path) ? `/zh-hans${item.href}` : item.href;
      expect(localizedHref(item.href, 'zh-Hans'), item.href).toBe(expected);
    }
  });

  it('switches language on a static page by URL, and reloads where there is no zh URL', () => {
    expect(localeSwitchNavigation('/about', 'zh-Hant')).toEqual({
      kind: 'navigate',
      href: '/zh-hant/about',
    });
    expect(localeSwitchNavigation('/zh-hans/data/about', 'en')).toEqual({
      kind: 'navigate',
      href: '/data/about',
    });
    expect(localeSwitchNavigation('/contact', 'zh-Hans')).toEqual({ kind: 'reload' });
  });
});
