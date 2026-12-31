import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasTranslation, isArticleTranslationPublished, translateArticle } from './article-i18n.js';
import { articleProse } from './article-prose.js';
import { threeKingdomsBanqiArticle } from './articles/content/three-kingdoms-banqi.js';
import { articleDiagramLabels } from './articles/svg-labels.js';
import { buildArticlePage } from './articles.js';
import type { Article } from './articles-data.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function playButtons(page: HTMLElement): (string | null)[][][] {
  return [...page.querySelectorAll('.article-cta-row')].map((row) =>
    [...row.querySelectorAll('a.article-cta')].map((a) => [a.textContent, a.getAttribute('href')]),
  );
}

describe('Three Kingdoms Banqi rules page buttons', () => {
  // The game's page asks the server which bots it can seat; this one does not,
  // so its buttons are final from the first paint and in the baked page.
  it('opens the game page and a friend game from both rows, without asking for bots', () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const both = [
      ['Play Three Kingdoms Banqi', '/play/three-kingdoms-banqi'],
      ['Play a friend', '/?play=friend&gameSpecId=three-kingdoms-banqi'],
    ];
    expect(playButtons(buildArticlePage('three-kingdoms-banqi'))).toEqual([both, both]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Three Kingdoms Banqi Chinese', () => {
  const article = threeKingdomsBanqiArticle as Extract<Article, { kind: 'rules' }>;

  it('publishes both Chinese rules pages', () => {
    expect(isArticleTranslationPublished(article.slug)).toBe(true);
  });

  it.each(['zh-Hans', 'zh-Hant'] as const)('%s has every string on the page', (lang) => {
    const texts = [
      ...articleProse(article).map(({ text }) => text),
      ...articleDiagramLabels(article).map(({ text }) => text),
      ...[article.tagline, article.audience, article.seoTitle, article.updateNote].filter(
        (text): text is string => Boolean(text),
      ),
    ];
    expect(texts.length).toBeGreaterThan(40);
    expect(texts.filter((text) => !hasTranslation(lang, text))).toEqual([]);
  });

  it('spots a string with no translation', () => {
    expect(hasTranslation('zh-Hans', 'A sentence nobody translated.')).toBe(false);
  });

  it('names the pieces as the banqi rules page does', () => {
    const diagramKeys = articleDiagramLabels(article).map(({ text }) => text);
    expect(diagramKeys).toEqual(expect.arrayContaining(['banqi soldier', 'banqi cannon']));
    for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
      const page = JSON.stringify(translateArticle(article, lang));
      expect(page).toContain('兵');
      expect(page).not.toContain('砲');
    }
  });
});
