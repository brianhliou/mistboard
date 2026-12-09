// Build-time guard for prerendered content pages (/blog, /rules and their zh
// copies): each one may preload only so many scripts. Googlebot fetches every
// modulepreload to render a page, and an article once preloaded 98 of them,
// the replay code included on pages that have no replay (#1352). A page whose
// baked markup carries a widget (`data-pending-widget`) also preloads the
// widget chunk, so it gets the larger budget.
import { promises as fs } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Measured 2026-12-08: 79-80 on a page without a widget, 99-100 with one.
// After the zh dictionaries left English pages (2026-12-09): 80 on an English
// article (3.07 MB, was 5.55 MB), 82 on its zh-Hans copy.
// The headroom absorbs ordinary growth; a module pulled back into the
// articles chunk's static graph (one replay brings about twenty) trips it.
export const CONTENT_PAGE_PRELOAD_BUDGET = 88;
export const WIDGET_PAGE_PRELOAD_BUDGET = 110;

/** Number of `<link rel="modulepreload">` tags in a page. */
export function modulePreloadCount(html) {
  return (html.match(/<link\b[^>]*\brel=["']?modulepreload\b[^>]*>/gi) ?? []).length;
}

/** Whether the baked markup carries an interactive article widget. */
export function hasArticleWidget(html) {
  return html.includes('data-pending-widget=');
}

// The zh article dictionaries (`article-i18n-<hash>.js`, about 2.5 MB) are for
// zh pages only; an English page reaches them only when a reader's stored
// locale is zh, and then loads them at runtime (#1352). The small
// `article-i18n-runtime-<hash>.js` facade is not the dictionaries.
const ARTICLE_I18N_DICTIONARY =
  /<link\b[^>]*\bhref=["']?[^"'>\s]*\/article-i18n-(?!runtime-)[^"'>\s/]+\.js/i;

/** Whether a page path is a zh copy (zh-hans/ or zh-hant/). */
export function isZhPage(relPath) {
  return /^zh-han[st][\\/]/.test(relPath);
}

/** Whether a page preloads the zh article dictionaries. */
export function preloadsArticleDictionaries(html) {
  return ARTICLE_I18N_DICTIONARY.test(html);
}

/**
 * The over-budget pages among `pages` ({ file, html }), one line each, plus
 * any English page that preloads the zh article dictionaries.
 */
export function preloadBudgetMisses(
  pages,
  { budget = CONTENT_PAGE_PRELOAD_BUDGET, widgetBudget = WIDGET_PAGE_PRELOAD_BUDGET } = {},
) {
  const lines = [];
  for (const { file, html } of pages) {
    const count = modulePreloadCount(html);
    const widget = hasArticleWidget(html);
    const limit = widget ? widgetBudget : budget;
    if (count > limit) {
      lines.push(
        `${file}: ${count} modulepreloads, budget ${limit}${widget ? ' (has a widget)' : ''}`,
      );
    }
    if (!isZhPage(file) && preloadsArticleDictionaries(html)) {
      lines.push(`${file}: an English page preloads the zh article dictionaries`);
    }
  }
  return lines;
}

/** True for a baked content page: blog.html, rules.html, or under blog/ or rules/. */
export function isContentPage(relPath) {
  const parts = relPath.split(/[\\/]/);
  const tail = parts[0] === 'zh-hans' || parts[0] === 'zh-hant' ? parts.slice(1) : parts;
  if (tail.length === 1) return tail[0] === 'blog.html' || tail[0] === 'rules.html';
  return tail[0] === 'blog' || tail[0] === 'rules';
}

async function htmlFiles(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'assets') out.push(...(await htmlFiles(path)));
    } else if (entry.name.endsWith('.html')) {
      out.push(path);
    }
  }
  return out;
}

/** Checks every baked content page under `distDir`. */
export async function prerenderedPreloadMisses(distDir, budgets) {
  const pages = [];
  for (const path of await htmlFiles(distDir)) {
    const file = relative(distDir, path);
    if (!isContentPage(file)) continue;
    pages.push({ file, html: await fs.readFile(path, 'utf-8') });
  }
  return { pages: pages.length, lines: preloadBudgetMisses(pages, budgets) };
}

// `node scripts/prerender-preload-budget.mjs <html file>...` checks pages by
// hand, e.g. an older build's output.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const pages = [];
  for (const file of process.argv.slice(2)) {
    pages.push({ file, html: await fs.readFile(file, 'utf-8') });
  }
  const lines = preloadBudgetMisses(pages);
  for (const { file, html } of pages) console.log(`${file}: ${modulePreloadCount(html)}`);
  if (lines.length) {
    console.error(`over the preload budget:\n  ${lines.join('\n  ')}`);
    process.exitCode = 1;
  }
}
