import { afterEach, expect, it, vi } from 'vitest';
import { mountLanding } from './landing.js';
import { landingPhoneMediaQuery } from './site-shell.js';

// Its own file: the homepage content chunk loads once per file, and a phone
// mount only reuses the prerendered rows while that chunk has not loaded yet,
// which is the case on every real first visit.
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it('on a phone, the mount keeps the prerendered News and article cards in place', () => {
  // 2026-11-25: a phone mount dropped them, so News collapsed to nothing until
  // the content chunk landed and then grew back by three rows, moving the chat
  // and footer under it twice. Since #1437 the phone shows one article row: the
  // mount moves the two prerendered rows' cards into it, newest first.
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === landingPhoneMediaQuery,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 503 })),
  );
  const card = (href: string, date: string) =>
    `<a class="landing-article-card" href="${href}" data-date="${date}"><span class="landing-article-card-title">${href}</span></a>`;
  const root = document.createElement('div');
  root.innerHTML = [
    '<main class="landing-stage"><section class="landing-demo">',
    '<div class="landing-news-column"><aside class="landing-announcements held"></aside></div>',
    `<div class="landing-articles-row held">${card('/blog/a', '2026-12-10')}${card('/blog/c', '2026-11-01')}</div>`,
    `<div class="landing-articles-row landing-dives-row held">${card('/blog/b', '2026-12-05')}${card('/blog/a', '2026-12-10')}</div>`,
    '</section></main>',
  ].join('');
  document.body.append(root);
  const news = root.querySelector('.landing-announcements.held');
  const [blogA, blogC] = root.querySelectorAll(
    '.landing-articles-row.held:not(.landing-dives-row) a',
  );
  const [diveB] = root.querySelectorAll('.landing-dives-row.held a');

  // Everything before the mount's first await runs now: the stage is rebuilt.
  void mountLanding(root).catch(() => undefined);

  expect(root.querySelector('.landing-stage-phone')).not.toBeNull();
  expect(root.querySelector('.landing-news-column > *')).toBe(news);
  expect(root.querySelector('.landing-dives-row')).toBeNull();
  const rows = root.querySelectorAll('.landing-demo > .landing-articles-row');
  expect(rows).toHaveLength(1);
  expect(rows[0]!.classList.contains('landing-phone-articles-row')).toBe(true);
  // The same card nodes, newest first, the duplicate shown once.
  expect([...rows[0]!.querySelectorAll('a.landing-article-card')]).toEqual([blogA, diveB, blogC]);
  expect(
    [...rows[0]!.querySelectorAll('.landing-article-card')].map(
      (el) => (el as HTMLElement).dataset.phoneKind,
    ),
  ).toEqual(['blog', 'deep-dive', 'blog']);
});
