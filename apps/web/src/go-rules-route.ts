import type { ArticleLang } from './article-i18n.js';
import type { Article } from './articles/types.js';
import { goOffered } from './go-access.js';

export const GO_RULES_HREF = '/rules/go';

const LOCALIZED_PATHS: Readonly<Record<ArticleLang, string>> = {
  'zh-Hans': '/zh-hans/rules/go',
  'zh-Hant': '/zh-hant/rules/go',
};

/** Set by the server on an admitted /rules/go response (go-http.ts GO_RULES_PAGE_META). */
export function goRulesPageAdmitted(doc: Document = document): boolean {
  return doc.querySelector('meta[name="mistboard-go-rules"][content="admitted"]') !== null;
}

export type GoRulesRouteGate = {
  /** The client's own hint: the Go build flag or an admin account. */
  readonly offered: () => boolean;
  /** The server's word for this response. A Vite dev pair serves every path
   *  without the server, so there the hint alone decides. */
  readonly admitted: () => boolean;
};

const defaultGate: GoRulesRouteGate = {
  offered: goOffered,
  admitted: () => import.meta.env.DEV || goRulesPageAdmitted(),
};

/**
 * The admin-only Go rules page (#1231) for this route, or null. It is not in
 * the article registry, so /rules/go is otherwise the not-found page. The
 * server answers /rules/go with a 404 not-found shell to anyone it does not
 * admit (go-http.ts serveGoRulesPage), and that shell carries no marker, so a
 * forged admin hint still gets the not-found page. Serves English, zh-Hans and
 * zh-Hant, each on its own path.
 */
export async function goRulesArticleForRoute(
  slug: string,
  lang: string | null | undefined,
  pathname: string,
  gate: GoRulesRouteGate = defaultGate,
): Promise<Article | null> {
  if (slug !== 'go') return null;
  if (lang && lang !== 'zh-Hans' && lang !== 'zh-Hant') return null;
  const articleLang = (lang || null) as ArticleLang | null;
  if (pathname !== (articleLang ? LOCALIZED_PATHS[articleLang] : GO_RULES_HREF)) return null;
  if (!gate.offered() || !gate.admitted()) return null;
  const { GO_RULES_ARTICLE } = await import('./go-rules-article.js');
  if (!articleLang) return GO_RULES_ARTICLE;
  return (await import('./go-rules-i18n.js')).translateGoRulesArticle(
    GO_RULES_ARTICLE,
    articleLang,
  );
}
