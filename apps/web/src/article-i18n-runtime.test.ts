// The article-i18n facade (#1352): English renders never load the zh
// dictionaries, and a zh render that skipped the load fails loudly instead of
// falling back to English text.
import { describe, expect, it } from 'vitest';
import {
  articleI18nLoaded,
  loadArticleI18n,
  localizedArticleHref,
  publishedArticleLang,
  translateArticleText,
} from './article-i18n-runtime.js';
import { findArticle } from './articles-data.js';

describe('article-i18n runtime facade', () => {
  it('serves English without loading the dictionaries, then loads them for zh', async () => {
    const article = findArticle('fog-future');
    if (!article) throw new Error('fog-future article missing');

    await loadArticleI18n('en');
    await loadArticleI18n(null);
    expect(articleI18nLoaded()).toBe(false);
    expect(publishedArticleLang('fog-future', undefined)).toBeUndefined();
    expect(translateArticleText(undefined, 'Play')).toBe('Play');
    expect(localizedArticleHref(article, 'en')).toBe('/blog/fog-future');

    // The planted failure: a zh render before the load throws.
    expect(() => publishedArticleLang('fog-future', 'zh-Hans')).toThrow(/not loaded/);

    await loadArticleI18n('zh-Hant');
    expect(articleI18nLoaded()).toBe(true);
    const i18n = await import('./article-i18n.js');
    expect(publishedArticleLang('fog-future', 'zh-Hans')).toBe(
      i18n.publishedArticleLang('fog-future', 'zh-Hans'),
    );
    expect(localizedArticleHref(article, 'zh-Hans')).toBe(
      i18n.localizedArticleHref(article, 'zh-Hans'),
    );
  });
});
