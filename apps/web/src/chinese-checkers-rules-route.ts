import type { ArticleLang } from './article-i18n.js';
import type { Article } from './articles/types.js';
import { chineseCheckersEnabled } from './feature-flags.js';

export const CHINESE_CHECKERS_RULES_HREF = '/rules/chinese-checkers';

const LOCALIZED_PATHS: Readonly<Record<ArticleLang, string>> = {
  'zh-Hans': '/zh-hans/rules/chinese-checkers',
  'zh-Hant': '/zh-hant/rules/chinese-checkers',
};

/** Set by the server on a flag-on /rules/chinese-checkers response
 *  (apps/server/src/chinese-checkers-rules-page.ts). */
export function chineseCheckersRulesPageMarked(doc: Document = document): boolean {
  return (
    doc.querySelector('meta[name="mistboard-chinese-checkers-rules"][content="enabled"]') !== null
  );
}

export type ChineseCheckersRulesRouteGate = {
  /** The client build's flag (dev.mjs mirrors the server one into it). */
  readonly offered: () => boolean;
  /** The server's word for this response. A Vite dev pair serves every path
   *  without the server, so there the build flag alone decides. */
  readonly admitted: () => boolean;
};

const defaultGate: ChineseCheckersRulesRouteGate = {
  offered: chineseCheckersEnabled,
  admitted: () => import.meta.env.DEV || chineseCheckersRulesPageMarked(),
};

/**
 * The unlaunched Chinese checkers rules page (#1232) for this route, or null.
 * It is not in the article registry, so /rules/chinese-checkers is otherwise
 * the not-found page. With the server flag off the server answers the path
 * with the not-found shell, which carries no marker, so a client built with
 * the flag on still shows not-found. Supports English, zh-Hans and zh-Hant.
 */
export async function chineseCheckersRulesArticleForRoute(
  slug: string,
  lang: string | null | undefined,
  pathname: string,
  gate: ChineseCheckersRulesRouteGate = defaultGate,
): Promise<Article | null> {
  if (slug !== 'chinese-checkers') return null;
  const articleLang: ArticleLang | null =
    lang === 'zh-Hans' || lang === 'zh-Hant' ? lang : lang ? null : null;
  if (lang && !articleLang) return null;
  const expectedPath = articleLang ? LOCALIZED_PATHS[articleLang] : CHINESE_CHECKERS_RULES_HREF;
  if (pathname !== expectedPath) return null;
  if (!gate.offered() || !gate.admitted()) return null;
  const base = (await import('./chinese-checkers-rules-article.js')).CHINESE_CHECKERS_RULES_ARTICLE;
  if (!articleLang) return base;
  const { translateChineseCheckersRulesArticle } = await import('./chinese-checkers-rules-i18n.js');
  return translateChineseCheckersRulesArticle(base, articleLang);
}
