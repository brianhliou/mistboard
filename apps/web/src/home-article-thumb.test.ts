import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { articles } from './articles-data.js';
import { homeArticleThumbSrc, mountLazyBackgrounds } from './home-article-thumb.js';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('homepage article photos', () => {
  const photos = [
    ...new Set(
      articles.flatMap((article) =>
        article.thumbnail?.kind === 'image' ? [article.thumbnail.src] : [],
      ),
    ),
  ];

  it('has photo thumbnails to check', () => {
    expect(photos.length).toBeGreaterThanOrEqual(5);
  });

  // The homepage reads a small WebP copy; run `npm run thumbs:home` for a new one.
  it.each(photos)('has a committed homepage copy of %s', (src) => {
    const copy = homeArticleThumbSrc(src);
    expect(copy).toMatch(/^\/article-thumbs\/home\/.+\.webp$/);
    expect(existsSync(`public${copy}`), `missing public${copy}: npm run thumbs:home`).toBe(true);
  });

  it('passes a URL outside the thumbnail folder through', () => {
    expect(homeArticleThumbSrc('/icons/mist-heart.png')).toBe('/icons/mist-heart.png');
  });
});

describe('mountLazyBackgrounds', () => {
  const card = (src: string): HTMLElement => {
    const el = document.createElement('div');
    el.dataset.lazyBg = src;
    document.body.append(el);
    return el;
  };

  it('sets a background only when its card nears the viewport', () => {
    let fire: ((entries: Partial<IntersectionObserverEntry>[]) => void) | undefined;
    const observed: Element[] = [];
    const unobserved: Element[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
          fire = callback;
        }
        observe(el: Element) {
          observed.push(el);
        }
        unobserve(el: Element) {
          unobserved.push(el);
        }
        disconnect() {}
      },
    );
    const near = card('/article-thumbs/home/a.webp');
    const far = card('/article-thumbs/home/b.webp');
    mountLazyBackgrounds(document.body);
    expect(observed).toEqual([near, far]);
    expect(near.style.backgroundImage).toBe('');

    fire?.([
      { target: near, isIntersecting: true },
      { target: far, isIntersecting: false },
    ]);
    expect(near.style.backgroundImage).toContain('/article-thumbs/home/a.webp');
    expect(near.dataset.lazyBg).toBeUndefined();
    expect(unobserved).toEqual([near]);
    expect(far.style.backgroundImage).toBe('');
  });

  it('sets every background at once without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const el = card('/article-thumbs/home/a.webp');
    mountLazyBackgrounds(document.body);
    expect(el.style.backgroundImage).toContain('/article-thumbs/home/a.webp');
  });
});
