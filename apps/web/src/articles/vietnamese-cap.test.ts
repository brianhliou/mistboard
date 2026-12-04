import { describe, expect, it } from 'vitest';
import { articles } from '../articles-data.js';
import { CONTENT_LANGUAGE_INDEXES } from './content-language-index.js';

// Vietnamese content is capped, not gated (docs-private/language-policy.md,
// "Vietnamese content cap"): four pages set by Brian on 2026-09-25, raised to
// five on 2026-10-22 when he kept the Lại Lý Huynh page, and raised to eight on
// 2026-11-30 for a four-week Vietnamese search test (the xiangqi rules,
// endgames and Meng Fanrui pages). A ninth page is a decision for Brian, not a
// session: raise the cap there first, then here. The cap counts articles only:
// the list page /blog/co-tuong (#1332) is an index of these pages, not a page
// of content, and takes no slot.
const VIETNAMESE_CAP = [
  'choi-co-tuong-voi-may',
  'co-up',
  'khai-cuoc-co-up',
  'lai-ly-huynh-co-tuong',
  'luat-co-tuong',
  'luat-co-up',
  'manh-phon-due-co-tuong',
  'tan-cuoc-co-tuong',
];

describe('Vietnamese content cap', () => {
  it('holds exactly the eight pages Brian approved', () => {
    const vietnamese = articles
      .filter((a) => a.sourceLang === 'vi')
      .map((a) => a.slug)
      .sort();
    expect(vietnamese).toEqual(VIETNAMESE_CAP);
  });

  it('does not count the Vietnamese list page, which is not an article', () => {
    const slug = CONTENT_LANGUAGE_INDEXES.vi.slug;
    expect(articles.some((a) => a.slug === slug)).toBe(false);
    expect(VIETNAMESE_CAP).not.toContain(slug);
  });
});
