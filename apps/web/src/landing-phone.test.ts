import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLandingStage, loadLandingContent, PHONE_NEWS_ROWS } from './landing.js';
import { buildLandingPhoneTiles, buildLandingTvStrip, isPhoneHome } from './landing-phone.js';
import { fallbackPlayableEngines } from './landing-play.js';
import { resetLiveStatsCacheForTests } from './live-stats-client.js';
import { landingPhoneMediaQuery, navPhoneMediaQuery } from './site-shell.js';

// The phone home builds its own small set (mobile pass #576, #1437): the TV,
// Play, the tiles, its own puzzle and forum boxes, News, the article strips,
// the chat room and the mission. The desktop-only widgets are never built
// there, so they never fetch.
beforeAll(() => loadLandingContent());

describe('phone home widget set', () => {
  // Endpoints owned by widgets the phone home leaves out. The day's puzzle and
  // the forum topics are fetched on a phone too, by its own boxes (#1437).
  const DESKTOP_ONLY_FETCHES = [
    '/api/studies/public', // latest studies
    '/api/xiangqi/broadcasts', // event banners
  ];
  const SHARED_FETCHES = ['/api/puzzles/daily', '/api/forum/topics'];
  const DESKTOP_ONLY_SELECTORS = [
    '.landing-lobby-panel',
    '.landing-event-banners',
    '.landing-puzzle-column',
    '.landing-forum-column',
    '.landing-studies-column',
  ];

  let fetchSpy: ReturnType<typeof vi.fn>;
  const fetchedUrls = (): string[] => fetchSpy.mock.calls.map((call) => String(call[0]));
  const stubViewport = (phone: boolean): void => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: phone && query === landingPhoneMediaQuery,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    );
  };
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  beforeEach(() => {
    resetLiveStatsCacheForTests();
    fetchSpy = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the site header phone breakpoint', () => {
    stubViewport(true);
    expect(isPhoneHome()).toBe(true);
    stubViewport(false);
    expect(isPhoneHome()).toBe(false);
  });

  it('on a phone, mounts none of the widgets below the blog strip and fetches none of their data', async () => {
    stubViewport(true);
    fetchSpy.mockImplementation(async (url: unknown) =>
      String(url).startsWith('/api/live-stats')
        ? new Response(
            JSON.stringify({
              playing: 0,
              totalCompletedGames: 4_888,
              last30dCompletedGames: 4_267,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : new Response('', { status: 503 }),
    );
    const stage = buildLandingStage(fallbackPlayableEngines());
    await flush();

    for (const selector of DESKTOP_ONLY_SELECTORS) {
      expect(stage.el.querySelector(selector), selector).toBeNull();
    }
    for (const url of DESKTOP_ONLY_FETCHES) {
      expect(
        fetchedUrls().some((fetched) => fetched.startsWith(url)),
        url,
      ).toBe(false);
    }
    // What the phone home keeps: TV, a single Play button and the
    // games-played line, tiles, one article row, the chat room and the footer.
    expect(stage.el.querySelector('.landing-tv-strip')).not.toBeNull();
    expect(stage.el.querySelector('.landing-play-quick')).toBeNull();
    expect(stage.el.querySelectorAll('.landing-play-action')).toHaveLength(1);
    expect(stage.el.querySelector('.landing-phone-tiles')).not.toBeNull();
    // One article row (#1437): blog posts and deep dives together, newest
    // first, each card led by its kind. No separate deep-dives row.
    expect(stage.el.querySelector('.landing-dives-row')).toBeNull();
    const articleRows = stage.el.querySelectorAll('.landing-articles-row');
    expect(articleRows).toHaveLength(1);
    const phoneRow = articleRows[0]!;
    expect(phoneRow.classList.contains('landing-phone-articles-row')).toBe(true);
    expect(phoneRow.querySelector('.landing-row-label')?.textContent).toBe('Articles');
    expect(phoneRow.querySelector('.landing-row-more')?.getAttribute('href')).toBe('/blog');
    const phoneCards = [...phoneRow.querySelectorAll<HTMLElement>('a.landing-article-card')];
    expect(phoneCards.length).toBeGreaterThan(0);
    expect(phoneCards.length).toBeLessThanOrEqual(8);
    const phoneHrefs = phoneCards.map((card) => card.getAttribute('href'));
    expect(new Set(phoneHrefs).size).toBe(phoneHrefs.length);
    const phoneDates = phoneCards.map((card) => card.dataset.date ?? '');
    expect(phoneDates).toEqual([...phoneDates].sort().reverse());
    expect(new Set(phoneCards.map((card) => card.dataset.phoneKind))).toEqual(
      new Set(['blog', 'deep-dive']),
    );
    for (const card of phoneCards) {
      expect(card.querySelector('.landing-article-card-kind')?.textContent).toBe(
        card.dataset.phoneKind === 'deep-dive' ? 'Deep dive' : 'Blog',
      );
    }
    expect(stage.el.querySelector('.landing-activity-value')?.textContent).toBe('4,888');
    expect(stage.el.querySelector('.landing-chat-column .landing-chat-mount')).not.toBeNull();
    expect(stage.el.querySelector(':scope > .landing-demo + *')).not.toBeNull();
    // The h1 tagline stays in the DOM (search, screen readers) though the phone
    // hides it; the mission closes the phone home, just above the footer,
    // with a link to /about (#1437).
    expect(stage.el.querySelector('.landing-play-intro .landing-about h1')?.textContent).toBe(
      'Bringing people together across cultures through Chinese chess.',
    );
    expect(
      stage.el.querySelector('.landing-play-intro > .landing-about-more')?.getAttribute('href'),
    ).toBe('/about');
    const mission = stage.el.querySelector('.landing-demo > .landing-phone-mission');
    expect(mission?.querySelector('.landing-phone-mission-text')?.textContent).toBe(
      "Bring people together across cultures through Chinese chess and the world's classic strategy games.",
    );
    expect(mission?.querySelector('.landing-phone-mission-about')?.getAttribute('href')).toBe(
      '/about',
    );
    const totals = mission?.querySelector('.landing-activity-primary');
    expect(totals?.textContent).toBe('4,888games played (4,267 in the last 30 days)');
    expect(totals?.querySelector('a')?.getAttribute('href')).toBe('/stats');
    expect(totals?.parentElement?.previousElementSibling?.className).toBe(
      'landing-phone-mission-text',
    );
    expect(totals?.parentElement?.nextElementSibling?.className).toBe(
      'landing-phone-mission-about',
    );
    expect(stage.el.querySelector('.landing-play-stack .landing-activity-primary')).toBeNull();
    expect(stage.el.querySelector<HTMLElement>('.landing-activity')?.hidden).toBe(true);
    expect(fetchedUrls().filter((url) => url === '/api/live-stats')).toHaveLength(1);
    expect(
      stage.el.querySelectorAll(':scope > .landing-footer .landing-footer-links a'),
    ).toHaveLength(4);
    // The three newest News entries (2026-11-08). News is static data, so it
    // costs the phone no fetch.
    expect(
      stage.el.querySelectorAll(
        '.landing-news-column .landing-news-update:not(.landing-news-more)',
      ),
    ).toHaveLength(PHONE_NEWS_ROWS);
    // The header's More » leads on; no closing row under three entries.
    expect(stage.el.querySelector('.landing-news-column .landing-news-more')).toBeNull();
  });

  it('reserves the phone mission totals in the prerendered shell without fetching', () => {
    stubViewport(true);
    const stage = buildLandingStage(fallbackPlayableEngines(), { skipLiveWidgets: true });
    expect(
      stage.el.querySelector('.landing-phone-mission .landing-activity-value')?.textContent,
    ).toBe('–');
    expect(
      stage.el.querySelector('.landing-phone-mission .landing-activity-label')?.textContent,
    ).toBe('games played');
    expect(stage.el.querySelector('.landing-play-stack .landing-activity-primary')).toBeNull();
    expect(fetchedUrls()).not.toContain('/api/live-stats');
  });

  it('holds the puzzle box its place until the first puzzle lands, in the shell too (#1437)', async () => {
    stubViewport(true);
    const stage = buildLandingStage(fallbackPlayableEngines());
    const slot = stage.el.querySelector('.landing-demo > .landing-phone-puzzle-slot');
    expect(slot?.classList.contains('is-pending')).toBe(true);
    expect(slot?.childElementCount).toBe(0);
    // The prerendered shell is a desktop build; it carries the slot for a phone.
    stubViewport(false);
    const shell = buildLandingStage(fallbackPlayableEngines(), {
      skipLiveWidgets: true,
      phone: false,
    });
    expect(
      shell.el
        .querySelector('.landing-demo > .landing-phone-puzzle-slot')
        ?.classList.contains('is-pending'),
    ).toBe(true);
    await flush();
  });

  it('on desktop, still mounts every widget and fetches its data', async () => {
    stubViewport(false);
    // Forum and studies fetch when they near the viewport (2026-12-04);
    // happy-dom's observer never fires, so take the no-observer path, which
    // fetches after the first paint.
    vi.stubGlobal('IntersectionObserver', undefined);
    const stage = buildLandingStage(fallbackPlayableEngines());

    for (const selector of DESKTOP_ONLY_SELECTORS) {
      expect(stage.el.querySelector(selector), selector).not.toBeNull();
    }
    // The phone's own boxes are never built on desktop.
    for (const selector of [
      '.landing-phone-play-again',
      '.landing-phone-puzzle',
      '.landing-phone-forum',
    ]) {
      expect(stage.el.querySelector(selector), selector).toBeNull();
    }
    expect(stage.el.querySelector('.landing-chat-column .landing-chat-mount')).not.toBeNull();
    // Desktop keeps its two article rows, the blog row and the deep dives,
    // with no kind label on the cards (#1437 merges them on the phone only).
    expect(stage.el.querySelector('.landing-phone-articles-row')).toBeNull();
    expect(
      stage.el.querySelector('.landing-articles-row:not(.landing-dives-row) .landing-article-card'),
    ).not.toBeNull();
    expect(stage.el.querySelector('.landing-dives-row .landing-article-card')).not.toBeNull();
    expect(stage.el.querySelector('.landing-article-card-kind')).toBeNull();
    await vi.waitFor(() => {
      for (const url of [...DESKTOP_ONLY_FETCHES, ...SHARED_FETCHES]) {
        expect(
          fetchedUrls().some((fetched) => fetched.startsWith(url)),
          url,
        ).toBe(true);
      }
    });
  });
});

describe('phone home TV strip', () => {
  it('names Mistboard TV before a game loads, with no link of its own', () => {
    const strip = buildLandingTvStrip('en');
    expect(strip.el.querySelector('.landing-tv-strip-label')?.textContent).toBe('Mistboard TV');
    // The board under the strip is the way to the TV (2026-11-08).
    expect(strip.el.querySelector('a')).toBeNull();
    // Nothing claims to be live until the TV says so.
    expect(strip.el.querySelector<HTMLElement>('.landing-tv-strip-live')?.hidden).toBe(true);
    expect(strip.el.classList).not.toContain('is-live');
  });

  it('shows Live only for a live game and follows the game the TV switches to', () => {
    const strip = buildLandingTvStrip('en');
    const live = () => strip.el.querySelector<HTMLElement>('.landing-tv-strip-live');
    const label = () => strip.el.querySelector('.landing-tv-strip-label')?.textContent;

    strip.update({ mode: 'live', variantLabel: 'Xiangqi' });
    expect(live()?.hidden).toBe(false);
    expect(live()?.textContent).toBe('Live');
    expect(strip.el.classList).toContain('is-live');
    expect(label()).toBe('Mistboard TV · Xiangqi');

    strip.update({ mode: 'frozen', variantLabel: 'Jieqi' });
    expect(live()?.hidden).toBe(true);
    expect(strip.el.classList).not.toContain('is-live');
    expect(label()).toBe('Mistboard TV · Jieqi');
  });

  it('localizes', () => {
    const strip = buildLandingTvStrip('zh-Hant');
    strip.update({ mode: 'live', variantLabel: '象棋' });
    expect(strip.el.querySelector('.landing-tv-strip-live')?.textContent).toBe('直播');
    expect(strip.el.querySelector('.landing-tv-strip-label')?.textContent).toBe(
      'Mistboard 電視 · 象棋',
    );
  });
});

describe('phone home shortcut tiles', () => {
  // One row (#1437): Puzzles, Forum and Watch have their own boxes and the TV.
  it('links the three destinations in order, each with an icon', () => {
    const nav = buildLandingPhoneTiles('en');
    expect(nav.tagName).toBe('NAV');
    expect(nav.getAttribute('aria-label')).toBe('More on Mistboard');
    const tiles = [...nav.querySelectorAll<HTMLAnchorElement>('a.landing-phone-tile')];
    expect(tiles.map((tile) => [tile.textContent, tile.getAttribute('href')])).toEqual([
      ['Rules', '/rules'],
      ['Study', '/study'],
      ['Analysis', '/analysis/xiangqi'],
    ]);
    expect(
      tiles.map((tile) =>
        tile.querySelector('svg.landing-phone-tile-art')?.getAttribute('data-art'),
      ),
    ).toEqual(['rules', 'study', 'analysis']);
  });

  it('localizes labels and hrefs', () => {
    const nav = buildLandingPhoneTiles('zh-Hans');
    const tiles = [...nav.querySelectorAll<HTMLAnchorElement>('a.landing-phone-tile')];
    expect(tiles[2]?.textContent).toBe('分析');
    expect(tiles[0]?.getAttribute('href')).toBe('/zh-hans/rules');
    expect(tiles[1]?.getAttribute('href')).toBe('/zh-hans/study');
  });
});

// 2026-12-16: between 601 and 719px the home was a third layout, the desktop
// boxes stacked in one column with ragged edges, under the phone home's order.
// The phone home now covers every one-column width; the top bar keeps its own
// 600px phone edge, shared with every other page.
describe('phone home breakpoint', () => {
  const maxWidth = (query: string): number => Number(/max-width: (\d+)px/.exec(query)?.[1]);

  it('is 719px for the home while the top bar stays at 600px', () => {
    expect(landingPhoneMediaQuery).toBe('(max-width: 719px)');
    expect(navPhoneMediaQuery).toBe('(max-width: 600px)');
  });

  it('mounts the phone home at a width between the two', () => {
    const width = 650;
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: width <= maxWidth(query),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    );
    expect(window.matchMedia(navPhoneMediaQuery).matches).toBe(false);
    expect(isPhoneHome()).toBe(true);
    vi.unstubAllGlobals();
  });

  it('keys every landing stylesheet on the same edge, and the two columns start right above it', () => {
    const edge = maxWidth(landingPhoneMediaQuery);
    const sheets = readdirSync('src').filter((name) => /^landing.*\.css$/.test(name));
    expect(sheets).toContain('landing.css');
    for (const name of sheets) {
      const css = readFileSync(`src/${name}`, 'utf8');
      // No phone block left on the header's edge, and none between it and ours.
      expect(css, name).not.toMatch(/@media[^{]*\(max-width: 600px\)/);
      expect(css, name).not.toMatch(/@media[^{]*\(min-width: 601px\)/);
    }
    const landing = readFileSync('src/landing.css', 'utf8');
    expect(landing).toContain(`@media (max-width: ${edge}px) {\n  .landing-stage {`);
    expect(landing).toContain(`@media (min-width: ${edge + 1}px) and (max-width: 1240px) {`);
  });
});
