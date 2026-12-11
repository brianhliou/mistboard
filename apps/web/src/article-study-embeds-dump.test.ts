import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// The study embeds of every served article version, for
// scripts/check-article-study-charts.mjs (`npm run articles:study-charts`),
// which runs this file with ARTICLE_STUDY_EMBEDS_OUT=<file> and judges the
// written list against the live studies. The article modules need the web test
// environment to load, so the test is the extractor, like articles:meta.
// Without the variable it still checks that every study embed path parses.
// ARTICLE_STUDY_REFS_OUT=<file> writes every study each article embeds or links,
// with the article's live moment, for scripts/check-article-study-release.mjs.
import { collectStudyEmbeds } from '../../../scripts/lib/article-study-charts.mjs';
import {
  type ArticleStudyRefs,
  collectStudyIds,
} from '../../../scripts/lib/article-study-release.mjs';
import { ARTICLE_LANGS, isArticleTranslationPublished, translateArticle } from './article-i18n.js';
import { articleGoesLiveAt } from './articles/publish-time.js';
import { articles } from './articles-data.js';

/** Every version a reader can be served: the source, plus each published zh translation. */
function servedVersions() {
  return articles
    .filter((article) => article.status === 'published')
    .flatMap((article) => [
      { slug: article.slug, lang: article.sourceLang ?? 'en', article },
      ...(isArticleTranslationPublished(article.slug)
        ? ARTICLE_LANGS.map((lang) => ({
            slug: article.slug,
            lang,
            article: translateArticle(article, lang),
          }))
        : []),
    ]);
}

/** One row per article: its live moment and the studies any served version shows. */
function studyRefs(): ArticleStudyRefs[] {
  const ids = new Map<string, Set<string>>();
  for (const { slug, article } of servedVersions()) {
    const of = ids.get(slug) ?? new Set();
    for (const id of collectStudyIds(article)) of.add(id);
    ids.set(slug, of);
  }
  return articles
    .filter((article) => ids.has(article.slug))
    .map(({ slug, publishedAt }) => ({
      slug,
      liveAt: publishedAt ? new Date(articleGoesLiveAt(publishedAt)).toISOString() : null,
      studyIds: [...ids.get(slug)!],
    }));
}

describe('article study embeds', () => {
  it('lists every embedded study among the studies an article shows', () => {
    const refs = studyRefs();
    const out = process.env.ARTICLE_STUDY_REFS_OUT;
    if (out) writeFileSync(out, `${JSON.stringify(refs, null, 1)}\n`);
    const shown = new Map(refs.map((row) => [row.slug, row.studyIds]));
    const missed = collectStudyEmbeds(servedVersions())
      .filter((e) => !e.studyId || !shown.get(e.slug)?.includes(e.studyId))
      .map((e) => `${e.slug} [${e.lang}] ${e.path}`);
    expect(missed, 'embedded studies the release check would not see').toEqual([]);
  });

  it('every study embed in a served article parses to a study and chapter', () => {
    const embeds = collectStudyEmbeds(servedVersions());
    const out = process.env.ARTICLE_STUDY_EMBEDS_OUT;
    if (out) writeFileSync(out, `${JSON.stringify(embeds, null, 1)}\n`);
    expect(embeds.length).toBeGreaterThan(0);
    const broken = embeds
      .filter((e) => !e.studyId || !e.chapterId)
      .map((e) => `${e.slug} [${e.lang}] ${e.path}`);
    expect(broken, 'study embeds without a study and chapter id').toEqual([]);
  });
});
