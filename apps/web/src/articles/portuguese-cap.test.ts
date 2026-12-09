import { describe, expect, it } from 'vitest';
import { articles } from '../articles-data.js';
import { CONTENT_LANGUAGE_INDEXES } from './content-language-index.js';

// Brazilian Portuguese content is a search test, capped at three pages
// (#1325). The test opened with two; a third is the session's call inside the
// cap, and a fourth is a decision to raise the cap here first. The cap counts
// articles only: the list page /blog/xadrez-chines (#1332) is an index of these
// pages, not a page of content, and takes no slot.
const PORTUGUESE_CAP = 3;
const PORTUGUESE_PAGES = ['regras-do-xadrez-chines', 'xadrez-chines-contra-o-computador'];

/** The Portuguese slugs past the cap; empty when the set fits. */
function overCap(slugs: readonly string[], cap: number): string[] {
  return slugs.length > cap ? [...slugs].sort().slice(cap) : [];
}

function portugueseSlugs(list: readonly { slug: string; sourceLang?: string }[]): string[] {
  return list
    .filter((a) => a.sourceLang === 'pt')
    .map((a) => a.slug)
    .sort();
}

describe('Portuguese content cap', () => {
  it('holds no more than three pages', () => {
    const portuguese = portugueseSlugs(articles);
    expect(overCap(portuguese, PORTUGUESE_CAP)).toEqual([]);
  });

  it('does not count the Portuguese list page, which is not an article', () => {
    const slug = CONTENT_LANGUAGE_INDEXES.pt.slug;
    expect(articles.some((a) => a.slug === slug)).toBe(false);
    expect(portugueseSlugs(articles)).not.toContain(slug);
  });

  it('holds exactly the pages the test opened with', () => {
    expect(portugueseSlugs(articles)).toEqual(PORTUGUESE_PAGES);
  });

  it('catches a planted fourth page', () => {
    const planted = [
      ...articles,
      { slug: 'pt-planted-a', sourceLang: 'pt' },
      { slug: 'pt-planted-b', sourceLang: 'pt' },
    ];
    expect(portugueseSlugs(planted)).toHaveLength(4);
    expect(overCap(portugueseSlugs(planted), PORTUGUESE_CAP)).toHaveLength(1);
  });

  it('lets a third page in under the cap', () => {
    const third = [...articles, { slug: 'pt-planted-third', sourceLang: 'pt' }];
    expect(overCap(portugueseSlugs(third), PORTUGUESE_CAP)).toEqual([]);
  });

  it('does not count Vietnamese pages against it', () => {
    const vietnamese = articles.filter((a) => a.sourceLang === 'vi');
    expect(vietnamese.length).toBeGreaterThan(PORTUGUESE_CAP);
    expect(overCap(portugueseSlugs(vietnamese), PORTUGUESE_CAP)).toEqual([]);
  });
});
