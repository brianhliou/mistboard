// Article slug -> page meta, for the server (share cards, the shell served for
// drafts, the og route, rules-vs-blog canonical URLs, sitemap indexability).
//
// The per-article half is GENERATED: article-meta.generated.json is rendered
// from apps/web/src/articles-data.ts by apps/web/src/article-server-meta.ts
// (`npm run articles:meta`), because the server cannot import the web article
// modules. Never hand-edit the JSON; apps/web/src/articles-meta-sync.test.ts
// fails when it is stale. `kind` decides the canonical URL space: kind 'rules'
// lives under /rules/<slug>, everything else under /blog/<slug>.
//
// The hand-kept sets below are site policy about slugs, not article data.
import { type GameSpecId, isPublicGameSpec, PLAYTEST_GAME_SPEC_IDS } from '@mistboard/game';
import generated from './article-meta.generated.json' with { type: 'json' };

export type ArticleKind = 'rules' | 'article';

/** The published zh titles, keyed by route prefix: present only for an article
 *  whose translation is published (its zh pages exist). */
export type ArticleZhTitles = { 'zh-hans': string; 'zh-hant': string };

type GeneratedArticleMeta = {
  title: string;
  kind: ArticleKind;
  description: string;
  status: 'outline' | 'draft' | 'published';
  zhTitles?: ArticleZhTitles;
  zhDescriptions?: ArticleZhTitles;
  publishedAt?: string;
  liveAt?: number;
};

const GENERATED = generated as Record<string, GeneratedArticleMeta>;

// The rules page of each playtest variant (PLAYTEST_GAME_SPEC_IDS). The web's
// RULES_GAME_SPEC_BY_SLUG holds the same aliases; articles-meta-sync.test.ts
// fails when the two sides disagree about any rules page.
const PLAYTEST_RULES_SLUG: Readonly<Record<string, string>> = {
  mahjong: 'mahjong',
  'xiangqi-mahjong': 'xiangqi-mahjong-32',
  gomoku: 'gomoku',
  'three-kingdoms-banqi': 'three-kingdoms-banqi',
};

/** The playtest rules slugs kept out of the index under a public predicate:
 *  every hidden playtest spec's page. Pure, so a test can flip the switch. */
export function playtestRulesSlugs(isPublic: (id: GameSpecId) => boolean): string[] {
  return PLAYTEST_GAME_SPEC_IDS.filter((id) => !isPublic(id)).map((id) => {
    const slug = PLAYTEST_RULES_SLUG[id];
    if (!slug) throw new Error(`playtest spec ${id} has no rules slug in article-meta.ts`);
    return slug;
  });
}

// Reachable by URL, deliberately unlisted and unindexed. (/rules/shogi4, a
// guest page, was here until 2026-11-28; it is now indexed but still unlisted.)
// A hidden playtest spec's page stays here through playtestRulesSlugs above
// until the variant goes public, and articles-meta-sync.test.ts fails if the
// two disagree. /rules/mahjong stays through the same list since the variant
// retired on 2026-11-06. A public variant's rules page held back for
// polish goes here and in HIDDEN_RULES_SLUGS on the web side, and leaves both
// sets together (/rules/crazyhouse-xiangqi did, 2026-10-02). /rules/atomic-
// xiangqi (unlisted 2026-10-06) and /rules/fortress-xiangqi are here because
// both variants retired on 2026-10-11: closed to new games, rules pages kept up
// by URL (web side `false` for both). A retired variant's
// rules page belongs here, not in RETIRED_RULES_SLUGS below, until its code is
// deleted.
const NON_INDEXED_ARTICLE_SLUGS = new Set([
  'atomic-xiangqi',
  'fortress-xiangqi',
  // The Atomic Xiangqi launch post, served by URL only since the variant
  // retired (web side: `noindex: true` on the article).
  'atomic-xiangqi-build',
  // The playtest variants' rules pages, while the variant is hidden: they
  // follow the launch switch (the spec's publicSurface), as the web side's
  // rulesSlugPublicSurfaceEnabled does.
  ...playtestRulesSlugs(isPublicGameSpec),
]);

// Rules pages for DELETED variants (docs-private/variant-retirement-plan.md,
// #396). A variant that is only retired (runtimeStatus 'retired' in
// packages/game) keeps its rules page up, unindexed, and is listed in
// NON_INDEXED_ARTICLE_SLUGS above instead; it moves here in the commit that
// deletes its code. The server answers 410 Gone for these paths (server-http.ts): the id is
// known and the page is not coming back, which is what a crawler should hear
// rather than a 404 it will keep retrying. The set also keeps them out of the
// sitemap. The content files go with their variants in Stage 2 of the plan;
// a slug whose variant has been DELETED stays here for good, because without
// it an unknown /rules/<slug> 301s to /blog/<slug> and serves the app shell
// as a soft 404.
//
// This is a second copy of a list the server cannot import, so it is only safe
// because articles-meta-sync.test.ts fails when the two disagree. Do not edit
// one end alone.
const RETIRED_RULES_SLUGS = new Set([
  // deleted (Stage 2)
  'crossroads-chess',
  'dark-crazyhouse',
  'dark-crossroads-chess',
  'dark-mini-xiangqi',
  'dark-shogi',
  'drop-mini-xiangqi',
  'kriegspiel',
  'mini-xiangqi',
  'dark-draft960',
  'reveal-chess',
  'shogi',
]);

/** A rules page whose variant has been deleted: served as 410 Gone. */
export function articleIsRetired(slug: string): boolean {
  return RETIRED_RULES_SLUGS.has(slug);
}

// Slugs that exist in articles-data but are not published yet. A draft is
// hidden in the production web build (the route 404s client-side), but the
// server still answers /blog/<slug> with a 200 shell and injects its title +
// description, so without this set a crawler sees a live page for an
// unpublished article. Derived from each article's status in the generated
// file, so promoting an article to 'published' (and regenerating) removes it.
const UNPUBLISHED_ARTICLE_SLUGS = new Set(
  Object.entries(GENERATED)
    .filter(([, meta]) => meta.status !== 'published')
    .map(([slug]) => slug),
);

export function articleIsUnpublished(slug: string): boolean {
  return UNPUBLISHED_ARTICLE_SLUGS.has(slug);
}

export function articleIsIndexable(slug: string): boolean {
  return (
    !NON_INDEXED_ARTICLE_SLUGS.has(slug) &&
    !UNPUBLISHED_ARTICLE_SLUGS.has(slug) &&
    !RETIRED_RULES_SLUGS.has(slug)
  );
}

export const ARTICLE_META: Record<
  string,
  { title: string; description: string; kind: ArticleKind; zhTitles?: ArticleZhTitles }
> = Object.fromEntries(
  Object.entries(GENERATED).map(([slug, { title, description, kind, zhTitles }]) => [
    slug,
    { title, description, kind, ...(zhTitles ? { zhTitles } : {}) },
  ]),
);

export function canonicalArticleBase(slug: string): 'blog' | 'rules' {
  return ARTICLE_META[slug]?.kind === 'rules' ? 'rules' : 'blog';
}

/** A published article as the weekly email shows it, in the reader's language.
 *  Null for one that is not published, or not translated. */
export function articleForEmail(
  slug: string,
  lang: 'en' | 'zh-hans' | 'zh-hant',
): { title: string; summary: string; path: string; liveAt: number } | null {
  const meta = GENERATED[slug];
  if (meta?.status !== 'published' || meta.liveAt === undefined) return null;
  const title = lang === 'en' ? meta.title : meta.zhTitles?.[lang];
  const summary = lang === 'en' ? meta.description : meta.zhDescriptions?.[lang];
  if (!title || !summary) return null;
  const path = `/${canonicalArticleBase(slug)}/${slug}`;
  return { title, summary, path, liveAt: meta.liveAt };
}

/** Generated inventory for aggregate reporting, evaluated at the window end. */
export function reportingArticles(
  at: Date,
  metadata: Record<string, GeneratedArticleMeta> = GENERATED,
) {
  return Object.entries(metadata)
    .filter(
      ([, meta]) =>
        meta.kind === 'article' &&
        meta.status === 'published' &&
        (meta.liveAt === undefined ||
          (Number.isFinite(meta.liveAt) && meta.liveAt <= at.getTime())),
    )
    .map(([slug, meta]) => ({
      slug,
      title: meta.title,
      publishedAt: meta.publishedAt ?? null,
      liveAt: meta.liveAt ?? null,
    }));
}
