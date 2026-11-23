import { promises as fs } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { chineseCheckersEnabled } from './feature-flags.js';
import { serveNotFoundShell, setRobotsMeta } from './server-static-pages.js';

export const CHINESE_CHECKERS_RULES_SLUG = 'chinese-checkers';

/** The marker a flag-on /rules/chinese-checkers response carries; the client
 *  mounts the page only under it (apps/web/src/chinese-checkers-rules-route.ts). */
export const CHINESE_CHECKERS_RULES_PAGE_META =
  '<meta name="mistboard-chinese-checkers-rules" content="enabled">';

/** Whether this server answers /rules/chinese-checkers itself. With the flag
 *  off it does not: the request falls through to the article route, which
 *  has no such slug and serves the same not-found shell as any unknown one. */
export function servesChineseCheckersRulesPage(slug: string): boolean {
  return slug === CHINESE_CHECKERS_RULES_SLUG && chineseCheckersEnabled();
}

/**
 * /rules/chinese-checkers while the variant is unlaunched (#1232). The page is
 * outside the article registry (no ARTICLE_META entry, prerender, sitemap,
 * feed or index link). With the flag on, the plain path gets the app shell
 * with the marker above, uncached and noindex; a locale prefix (the page is
 * English only) gets the not-found shell.
 */
export async function serveChineseCheckersRulesPage(params: {
  response: ServerResponse;
  staticDir: string;
  langPrefix: string | undefined;
}): Promise<void> {
  const { response, staticDir } = params;
  if (params.langPrefix) {
    await serveNotFoundShell({ response, staticDir });
    return;
  }
  let html = await fs.readFile(resolve(staticDir, 'index.html'), 'utf-8');
  html = setRobotsMeta(html, 'noindex, nofollow').replace(
    '</head>',
    `${CHINESE_CHECKERS_RULES_PAGE_META}</head>`,
  );
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('x-robots-tag', 'noindex');
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(html);
}
