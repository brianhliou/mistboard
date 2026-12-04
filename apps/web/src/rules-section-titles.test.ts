import { describe, expect, it } from 'vitest';
import type { Article } from './articles/types.js';
import { articles } from './articles-data.js';

// Rules pages title their sections with short topic labels ("The board and
// setup", "Draws"), not sentences (decided 2026-12-04). The table of contents
// and the section anchors are built from these titles, so a sentence there
// reads as body text. The longest label in use is 40 characters.
const MAX_RULES_SECTION_TITLE = 40;

/** Every English section title on a rules page over the limit, as `slug: title (n)`. */
function longRulesSectionTitles(list: readonly Article[], max = MAX_RULES_SECTION_TITLE): string[] {
  return list
    .filter((article) => article.kind === 'rules' && !article.sourceLang)
    .flatMap((article) =>
      article.sections
        .filter((section) => section.heading.length > max)
        .map((section) => `${article.slug}: ${section.heading} (${section.heading.length})`),
    );
}

describe('rules page section titles', () => {
  it('flags a planted rules page whose section title is a sentence', () => {
    const rulesBase = articles.find((article) => article.kind === 'rules' && !article.sourceLang);
    const blogBase = articles.find((article) => article.kind === 'article' && !article.sourceLang);
    if (!rulesBase || !blogBase) throw new Error('no rules page or blog post to plant from');
    const long = 'Advisors and elephants move on their own half'; // 45 characters
    const exact = 'x'.repeat(MAX_RULES_SECTION_TITLE);
    const sections = [
      { heading: exact, blocks: [] },
      { heading: long, blocks: [] },
    ];
    const planted: Article = { ...rulesBase, slug: 'planted-rules-page', sections };
    // A blog post with the same titles is out of scope.
    const blogPost: Article = { ...blogBase, slug: 'planted-blog-post', sections };
    expect(longRulesSectionTitles([planted, blogPost])).toEqual([
      `planted-rules-page: ${long} (${long.length})`,
    ]);
  });

  it('keeps every rules page section title to a short label', () => {
    expect(articles.some((article) => article.kind === 'rules')).toBe(true);
    expect(longRulesSectionTitles(articles)).toEqual([]);
  });
});
