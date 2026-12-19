import { readFileSync } from 'node:fs';
import { FFQ_BANQI_SPEC_ID, gameSpecForId } from '@mistboard/game';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPageRenderer } from '../scripts/prerender-page.mjs';
import { loadArticleI18n } from './article-i18n-runtime.js';
import { ffqBanqiEngineOptions, setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import { ensureLocaleCatalog, t } from './i18n/catalog.js';
import { localizedHref, SUPPORTED_LOCALES } from './i18n/locale.js';
import {
  buildLandingStage,
  fetchPlayableEnginesOnce,
  loadLandingContent,
  loadPlayableEnginesWithRetry,
  PHONE_NEWS_ROWS,
  renderLandingPageForPrerender,
  renderLandingShellForPrerender,
  shouldUseBundledShowcaseDemos,
  watchHrefForTvGame,
} from './landing.js';
import { fallbackPlayableEngines } from './landing-play.js';
import { resetLiveStatsCacheForTests } from './live-stats-client.js';
import {
  setThreeKingdomsBanqiEngineOptions,
  threeKingdomsBanqiEngineOptions,
} from './three-kingdoms-banqi-access.js';
import { variantSupportsPve } from './variant-public-surfaces.js';
import { jungleFlipEngineOptions, setJungleFlipEngineOptions } from './variant-tenant/registry.js';

const ROSTER = [
  { id: 'python-v2-v1.0', name: 'Misty 1.0', familyName: 'Misty', kind: 'container' },
];

// /api/live-stats reads are shared through a module cache; start each test cold.
beforeAll(() => loadLandingContent());
beforeEach(() => resetLiveStatsCacheForTests());

// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

describe('playable engines loading', () => {
  it('offers FFQ computer levels only from the runtime roster, keeps them through a failure, withdraws them on an answer without them', async () => {
    const spec = gameSpecForId(FFQ_BANQI_SPEC_ID);
    const original = spec.publicSurface;
    spec.publicSurface = 'casual';
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    const options = [
      {
        id: 'misty-ffq-banqi-level-4',
        name: 'Misty Level 4',
        familyName: 'Misty',
        kind: 'container',
      },
    ];
    try {
      setFFQBanqiEngineOptions([]);
      expect(ffqBanqiEngineOptions()).toBeUndefined();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ engines: ROSTER, ffqBanqiEngines: options })),
      );
      await fetchPlayableEnginesOnce();
      expect(ffqBanqiEngineOptions()).toEqual(options);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('', { status: 503 })),
      );
      await fetchPlayableEnginesOnce();
      expect(ffqBanqiEngineOptions()).toEqual(options);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ engines: ROSTER })),
      );
      await fetchPlayableEnginesOnce();
      expect(ffqBanqiEngineOptions()).toBeUndefined();
    } finally {
      spec.publicSurface = original;
      setFFQBanqiEngineOptions([]);
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    window.history.replaceState(null, '', '/');
  });

  it('returns null on a non-ok response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 })),
    );
    expect(await fetchPlayableEnginesOnce()).toBeNull();
  });

  it('returns null on an empty roster (never the placeholder)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ engines: [] })),
    );
    expect(await fetchPlayableEnginesOnce()).toBeNull();
  });

  it('returns null when the fetch itself rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    expect(await fetchPlayableEnginesOnce()).toBeNull();
  });

  it('returns the roster on success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ engines: ROSTER })),
    );
    expect(await fetchPlayableEnginesOnce()).toEqual(ROSTER);
  });

  it('offers neural Flip Jungle L8 only after the server confirms it, keeps it through a failure, clears it when an answer drops it', async () => {
    const roster = jungleFlipEngineOptions(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ engines: ROSTER, jungleFlipEngines: roster })),
    );
    await fetchPlayableEnginesOnce();
    expect(jungleFlipEngineOptions()[0]!.id).toBe('misty-jungle-flip-level-8');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 })),
    );
    await fetchPlayableEnginesOnce();
    expect(jungleFlipEngineOptions()[0]!.id).toBe('misty-jungle-flip-level-8');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ engines: ROSTER, jungleFlipEngines: jungleFlipEngineOptions(false) }),
      ),
    );
    await fetchPlayableEnginesOnce();
    expect(jungleFlipEngineOptions().map((engine) => engine.id)).not.toContain(
      'misty-jungle-flip-level-8',
    );
  });

  it('keeps a loaded runtime roster while its own request is in flight', async () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    const tk = Array.from({ length: 8 }, (_, i) => ({
      id: `misty-three-kingdoms-banqi-level-${i + 1}`,
      name: `Misty Level ${i + 1}`,
      familyName: 'Misty',
      kind: 'container',
    }));
    // Another fetch (the hero panel's) already loaded both rosters.
    setThreeKingdomsBanqiEngineOptions(tk);
    setJungleFlipEngineOptions(jungleFlipEngineOptions(true));
    let respond: (resp: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))),
    );
    try {
      const pending = fetchPlayableEnginesOnce();
      await Promise.resolve();
      expect(threeKingdomsBanqiEngineOptions()?.map((engine) => engine.id)).toEqual(
        tk.map((engine) => engine.id),
      );
      expect(jungleFlipEngineOptions()[0]!.id).toBe('misty-jungle-flip-level-8');
      respond(
        jsonResponse({
          engines: ROSTER,
          threeKingdomsBanqiEngines: tk,
          jungleFlipEngines: jungleFlipEngineOptions(true),
        }),
      );
      expect(await pending).toEqual(ROSTER);
      expect(threeKingdomsBanqiEngineOptions()).toHaveLength(8);
    } finally {
      setThreeKingdomsBanqiEngineOptions([]);
      setJungleFlipEngineOptions([]);
    }
  });

  // Regression (2026-12-19): on a phone resume the focus refetch and the retry
  // loop overlapped; an older request that failed after a newer one succeeded
  // wiped the Three Kingdoms and Fanfanqi rosters, so the Play menu read
  // "Soon" for both until a reload.
  it('keeps a loaded roster when an older request fails after a newer one succeeded', async () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    const tk = Array.from({ length: 8 }, (_, i) => ({
      id: `misty-three-kingdoms-banqi-level-${i + 1}`,
      name: `Misty Level ${i + 1}`,
      familyName: 'Misty',
      kind: 'container',
    }));
    const settle: ((outcome: Response | Error) => void)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve, reject) =>
            settle.push((outcome) =>
              outcome instanceof Error ? reject(outcome) : resolve(outcome),
            ),
          ),
      ),
    );
    try {
      setThreeKingdomsBanqiEngineOptions([]);
      const older = fetchPlayableEnginesOnce();
      const newer = fetchPlayableEnginesOnce();
      settle[1]!(jsonResponse({ engines: ROSTER, threeKingdomsBanqiEngines: tk }));
      expect(await newer).toEqual(ROSTER);
      expect(variantSupportsPve('three-kingdoms-banqi')).toBe(true);
      settle[0]!(new Response('', { status: 503 }));
      expect(await older).toBeNull();
      expect(variantSupportsPve('three-kingdoms-banqi')).toBe(true);
      expect(threeKingdomsBanqiEngineOptions()).toHaveLength(8);
    } finally {
      setThreeKingdomsBanqiEngineOptions([]);
    }
  });

  it('never lets an older answer overwrite a newer one that already landed', async () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    const tier = (level: number) => ({
      id: `misty-three-kingdoms-banqi-level-${level}`,
      name: `Misty Level ${level}`,
      familyName: 'Misty',
      kind: 'container',
    });
    const settle: ((outcome: Response) => void)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => settle.push(resolve))),
    );
    try {
      setThreeKingdomsBanqiEngineOptions([]);
      const older = fetchPlayableEnginesOnce();
      const newer = fetchPlayableEnginesOnce();
      settle[1]!(jsonResponse({ engines: ROSTER, threeKingdomsBanqiEngines: [tier(1), tier(2)] }));
      await newer;
      settle[0]!(jsonResponse({ engines: ROSTER, threeKingdomsBanqiEngines: [tier(1)] }));
      await older;
      expect(threeKingdomsBanqiEngineOptions()?.map((engine) => engine.id)).toEqual([
        tier(1).id,
        tier(2).id,
      ]);
    } finally {
      setThreeKingdomsBanqiEngineOptions([]);
    }
  });

  it('keeps retrying past the first backoff run while the caller still wants the roster', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('', { status: 503 }));
    for (let i = 0; i < 7; i += 1)
      fetchSpy.mockResolvedValueOnce(new Response('', { status: 503 }));
    fetchSpy.mockResolvedValueOnce(jsonResponse({ engines: ROSTER }));
    vi.stubGlobal('fetch', fetchSpy);
    vi.useFakeTimers();

    const promise = loadPlayableEnginesWithRetry({ keepTrying: () => true });
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(await promise).toEqual(ROSTER);
    expect(fetchSpy).toHaveBeenCalledTimes(8);
  });

  it('retries transient failures and resolves once the roster is available', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValue(jsonResponse({ engines: ROSTER }));
    vi.stubGlobal('fetch', fetchSpy);
    vi.useFakeTimers();

    const promise = loadPlayableEnginesWithRetry();
    await vi.runAllTimersAsync();

    expect(await promise).toEqual(ROSTER);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('gives up and returns null after exhausting retries', async () => {
    const fetchSpy = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetchSpy);
    vi.useFakeTimers();

    const promise = loadPlayableEnginesWithRetry();
    await vi.runAllTimersAsync();

    expect(await promise).toBeNull();
    // initial attempt + one per backoff delay (4 delays) = 5 fetches
    expect(fetchSpy).toHaveBeenCalledTimes(5);
  });
});

describe('homepage TV widget link', () => {
  // Regression (2026-08-14): the widget's href was baked once as
  // /watch?channel=top, so clicking the board landed the visitor on whatever
  // game the channel's own head happened to be — a different game than the one
  // they had just been looking at.
  it('hands /watch the exact room a frozen or aired board is showing', () => {
    expect(watchHrefForTvGame('frozen', 'xq_a16ddaaa')).toBe('/watch?channel=top&game=xq_a16ddaaa');
    expect(watchHrefForTvGame('replay', 'jgf_1234')).toBe('/watch?channel=top&game=jgf_1234');
  });

  it('links a LIVE board to the bare channel so /watch re-elects the live game', () => {
    // ?game= resolves against the COMPLETED feed only; a still-running room is
    // not in it, and /watch runs the same top-election poll anyway.
    expect(watchHrefForTvGame('live', 'xq_live')).toBe('/watch?channel=top');
  });

  it('escapes the room id', () => {
    expect(watchHrefForTvGame('frozen', 'a b&c')).toBe('/watch?channel=top&game=a%20b%26c');
  });
});

describe('landing shell', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    setThreeKingdomsBanqiEngineOptions([]);
  });
  it('prerenders the exact English home description and Open Graph description', () => {
    const shell = readFileSync('index.html', 'utf8');
    const html = renderLandingPageForPrerender(shell, 'en');
    // Template contents stay inert, including the real shell's stylesheet.
    const template = document.createElement('template');
    template.innerHTML = html;
    const parsed = template.content;
    const description =
      'Bringing people together across cultures through Chinese chess. Play xiangqi, jieqi and banqi online for free, against a bot or a friend, no sign-up.';
    for (const selector of ['meta[name="description"]', 'meta[property="og:description"]']) {
      expect(parsed.querySelectorAll(selector)).toHaveLength(1);
      expect(parsed.querySelector(selector)?.getAttribute('content')).toBe(description);
    }
    expect(parsed.querySelector('#app h1')?.textContent).toBe(
      'Bringing people together across cultures through Chinese chess.',
    );
  });

  it('uses bundled showcase games only when a demo is explicitly requested', () => {
    expect(shouldUseBundledShowcaseDemos('')).toBe(false);
    expect(shouldUseBundledShowcaseDemos('?only=xiangqi')).toBe(false);
    expect(shouldUseBundledShowcaseDemos('?demo=engine-v2-g0000')).toBe(true);
  });

  it.each(['true', 'false'])(
    'prerenders first-paint TK rows without a roster (%s), Gomoku in place and Fog absent on both tabs',
    (flag) => {
      vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
      vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', flag);
      setThreeKingdomsBanqiEngineOptions([]);
      const fetchSpy = vi.fn(() => {
        throw new Error('prerender must not fetch a roster');
      });
      vi.stubGlobal('fetch', fetchSpy);
      const shell = document.createElement('div');
      shell.innerHTML = renderLandingPageForPrerender(readFileSync('index.html', 'utf8'), 'en');
      for (const selector of ['.pp-row-bot', '.pp-person-rows .pp-tile']) {
        const specs = [...shell.querySelectorAll<HTMLElement>(selector)].map(
          (el) => el.dataset.gameSpec,
        );
        expect(specs.includes('three-kingdoms-banqi')).toBe(flag === 'true');
        if (selector === '.pp-row-bot') {
          // The computer tab lists eight games in the default order
          // (decided 2026-12-13); Gomoku is the third.
          expect(specs).toHaveLength(8);
          expect(specs.slice(0, 3)).toEqual(['jieqi', 'xiangqi', 'gomoku']);
        } else {
          expect(specs.at(-1)).toBe('gomoku');
          if (flag === 'true') {
            expect(specs.indexOf('three-kingdoms-banqi')).toBe(specs.indexOf('banqi') + 1);
          }
        }
        for (const spec of ['dark-xiangqi', 'dark-chess', 'ffq-banqi']) {
          expect(specs).not.toContain(spec);
        }
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("bakes each home's own locale default into the nav's pieces button, whatever rendered first", async () => {
    // The build renders English articles before the homes. Each page gets its
    // own window (prerender-page.mjs); this stand-in window carries only what
    // the renderers read, a URL and storage, so a leak between pages shows.
    const realStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const memory = (): Storage => {
      const values = new Map<string, string>();
      return {
        get length() {
          return values.size;
        },
        clear: () => values.clear(),
        getItem: (key: string) => values.get(key) ?? null,
        key: (index: number) => [...values.keys()][index] ?? null,
        removeItem: (key: string) => values.delete(key),
        setItem: (key: string, value: string) => values.set(key, value),
      };
    };
    class PageWindow {
      readonly localStorage = memory();
      readonly sessionStorage = memory();
      readonly happyDOM = { close: () => {} };
      constructor(readonly options: { url: string }) {}
    }
    const install = (page: PageWindow) => {
      window.history.replaceState(null, '', new URL(page.options.url).pathname);
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: page.localStorage,
      });
    };
    const bakedPieceSet = () => {
      const holder = document.createElement('div');
      holder.innerHTML = renderLandingShellForPrerender();
      return holder.querySelector<HTMLElement>('.site-nav-quick-piece')?.dataset.pieceSet;
    };
    const host = 'https://mistboard.com';
    try {
      await ensureLocaleCatalog('zh-Hans');
      await ensureLocaleCatalog('zh-Hant');
      const renderPage = createPageRenderer({
        Window: PageWindow,
        bootstrap: new PageWindow({ url: host }),
        install,
      });
      expect(await renderPage(`${host}/`, bakedPieceSet)).toBe('international');
      expect(await renderPage(`${host}/zh-hans`, bakedPieceSet)).toBe('traditional');
      expect(await renderPage(`${host}/zh-hant`, bakedPieceSet)).toBe('traditional');
      expect(await renderPage(`${host}/`, bakedPieceSet)).toBe('international');

      // The old carry-over, one storage for every page: the English page's
      // remembered first locale made the zh home bake the English default.
      const shared = new PageWindow({ url: host });
      const sharedRender = createPageRenderer({
        Window: class extends PageWindow {
          override readonly localStorage = shared.localStorage;
        },
        bootstrap: shared,
        install,
      });
      await sharedRender(`${host}/`, bakedPieceSet);
      expect(await sharedRender(`${host}/zh-hans`, bakedPieceSet)).toBe('international');
    } finally {
      if (realStorage) Object.defineProperty(window, 'localStorage', realStorage);
      else Reflect.deleteProperty(window, 'localStorage');
      window.history.replaceState(null, '', '/');
    }
  });

  it('bakes no admin menu into the signed-out prerender, in any language', async () => {
    // The prerender is what crawlers index; a hidden admin menu still put
    // 管理 / 数据库 / 运营简报 / 转播运维 into the Chinese home page's HTML.
    const { ensureLocaleCatalog } = await import('./i18n/catalog.js');
    try {
      for (const path of ['/', '/zh-hans', '/zh-hant']) {
        window.history.replaceState(null, '', path);
        if (path !== '/') await ensureLocaleCatalog(path === '/zh-hans' ? 'zh-Hans' : 'zh-Hant');
        const html = renderLandingShellForPrerender();
        expect(html).toContain('site-nav-links');
        expect(html, path).not.toContain('data-admin-only');
        for (const label of [
          'Admin',
          'Readouts',
          'Broadcast ops',
          '管理',
          '运营简报',
          '營運簡報',
          '转播运维',
          '轉播運維',
          'href="/database"',
          'href="/readouts"',
          'href="/ops"',
          'href="/broadcast/xiangqi/ops"',
        ]) {
          expect(html, `${path}: ${label}`).not.toContain(label);
        }
      }
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('prerenders the viewer and broadcast slots at their size, so nothing pops in', () => {
    // The viewer slot used to ship empty and the broadcast slot collapsed until
    // the index answered (~1s); both then grew and pushed band 1 around.
    const wrap = document.createElement('div');
    wrap.innerHTML = renderLandingShellForPrerender();
    expect(wrap.querySelector('#landing-replay > .watch-replay-skeleton')).not.toBeNull();
    expect(
      wrap.querySelector('.landing-event-banners.landing-event-banners--pending'),
    ).not.toBeNull();
  });

  it('draws every variant marker from its small copy, so they leave the bandwidth to the board', () => {
    // 2026-11-25: the homepage asked for its 24 to 40px markers at size 100,
    // which read the 1254px masks, and on a slow connection that 1.4 MB came in
    // ahead of the board's piece art.
    const wrap = document.createElement('div');
    wrap.innerHTML = renderLandingShellForPrerender();
    wrap.append(buildLandingStage(fallbackPlayableEngines(), { skipLiveWidgets: true }).el);
    const masks = [...wrap.querySelectorAll<HTMLElement>('.variant-marker')].map((marker) =>
      marker.style.getPropertyValue('--variant-marker-mask'),
    );
    expect(masks.length).toBeGreaterThan(0);
    for (const mask of masks) expect(mask).toMatch(/^url\('\/variant-markers\/final\/128\//);
  });

  it('bakes the phone mission beside the desktop counts, so a phone first paint has its box', () => {
    // 2026-11-25: the shell had no mission, so a phone painted the desktop
    // activity line and twelve News rows, then the mount swapped in the
    // mission and collapsed News, moving everything under the Play button.
    const wrap = document.createElement('div');
    wrap.innerHTML = renderLandingShellForPrerender();
    const mission = wrap.querySelector('.landing-demo > .landing-phone-mission');
    expect(mission?.querySelector('.landing-activity-value')?.textContent).toBe('–');
    expect(mission?.querySelector('.landing-activity-label')?.textContent).toBe('games played');
    // Desktop keeps its own line in the play rail.
    const activity = wrap.querySelector<HTMLElement>('.landing-play-stack .landing-activity');
    expect(activity?.hidden).toBe(false);
    expect(activity?.querySelector('.landing-activity-value')?.textContent).toBe('–');
  });

  it('keeps the grid-area hooks the homepage band CSS keys on', () => {
    // landing.css places the bands via these class names (grid-areas
    // left/panel/play, puzzle/forum/chat, news/blogs+learn/studies); renaming
    // them in the DOM without updating landing.css would silently break the
    // layout.
    const wrap = document.createElement('div');
    wrap.innerHTML = renderLandingShellForPrerender();

    const demo = wrap.querySelector('.landing-demo');
    expect(demo).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-left-column')).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-lobby-panel')).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-play-column')).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-puzzle-column')).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-forum-column')).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-chat-column')).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-articles-row')).not.toBeNull();
    // Side rails: News (band 2 right) and Top studies (band 3 left).
    expect(demo?.querySelector(':scope > .landing-news-column')).not.toBeNull();
    expect(demo?.querySelector(':scope > .landing-studies-column')).not.toBeNull();
    // Band 4: the deep-dives row sits in its own grid-area above the blog row
    // (on top since 2026-10-26), and the player pages are in it, not in the
    // blog row below.
    const deepDives = demo?.querySelector(':scope > .landing-dives-row');
    expect(deepDives).not.toBeNull();
    // The row holds the newest deep dives, so which player pages show moves
    // as new ones publish; a player page is never in the blog row below.
    expect(deepDives?.querySelector('.landing-article-card')).not.toBeNull();
    for (const slug of ['yin-sheng', 'zuo-wenjing', 'tang-dan']) {
      expect(
        demo?.querySelector(
          `:scope > .landing-articles-row:not(.landing-dives-row) .landing-article-card[href="/blog/${slug}"]`,
        ),
      ).toBeNull();
    }
    expect(deepDives?.querySelector('.landing-row-label')?.textContent).toBe('Xiangqi deep dives');
    // The other row is labelled too, and its label line links to the blog index.
    const latest = demo?.querySelector(':scope > .landing-articles-row:not(.landing-dives-row)');
    expect(latest?.querySelector('.landing-row-label')?.textContent).toBe('From the blog');
    expect(
      latest?.querySelector('.landing-row-header a.landing-row-more')?.getAttribute('href'),
    ).toBe('/blog');
    // The deep-dives row links on only while it holds posts back, which depends on
    // the live corpus (blog-topic-filter.test.ts pins when it shows); when it
    // does, it opens the filtered blog, not the whole index.
    const divesMore = deepDives?.querySelector('.landing-row-more');
    if (divesMore) expect(divesMore.getAttribute('href')).toBe('/blog?topic=deep-dives');
    expect(demo?.querySelector('.landing-learn-row')).toBeNull();
    expect(demo?.querySelector('.landing-left-column .landing-board-column')).not.toBeNull();
    // The support/store pair left the homepage (patronage stays in the nav).
    expect(demo?.querySelector('.landing-support-row')).toBeNull();
  });

  it('leads the left rail with the viewer and parks the event spotlight under the play stats', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = renderLandingShellForPrerender();

    const leftColumn = wrap.querySelector('.landing-left-column');
    // The TV strip naming the board heads the rail; the viewer follows it.
    expect(leftColumn?.firstElementChild?.classList.contains('landing-tv-strip')).toBe(true);
    expect(
      leftColumn?.firstElementChild?.nextElementSibling?.classList.contains(
        'landing-viewer-column',
      ),
    ).toBe(true);
    expect(leftColumn?.querySelector('.landing-event-banners')).toBeNull();
    // The event-banner slot (collapses via CSS when empty) is the play column's
    // last child, after the centred tagline/button/stats group, so it sits at
    // the column's bottom edge and never moves the Play button.
    const playColumn = wrap.querySelector('.landing-play-column');
    expect(playColumn?.firstElementChild?.classList.contains('landing-play-center')).toBe(true);
    expect(playColumn?.lastElementChild?.classList.contains('landing-event-banners')).toBe(true);
    // The News feed is back on the homepage, in the bands-3/4 left rail (not
    // band 1); chat left the play rail for the band-2 right slot.
    expect(wrap.querySelector('.landing-left-column .landing-announcements')).toBeNull();
    expect(wrap.querySelector('.landing-news-column .landing-announcements')).not.toBeNull();
    expect(wrap.querySelector('.landing-play-column .landing-chat-mount')).toBeNull();
    expect(wrap.querySelector('.landing-chat-column .landing-chat-mount')).not.toBeNull();
  });

  it('mounts the band-2 widgets and the single unified Play button', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = renderLandingShellForPrerender();

    expect(wrap.querySelector('.landing-forum-column .landing-forum')).not.toBeNull();
    // Top studies moved down to the bands-3/4 right rail; chat took its band-2 slot.
    expect(wrap.querySelector('.landing-studies-column .landing-study-widget')).not.toBeNull();
    // One action, the unified Play button (the 2026-10-03 correspondence card
    // was removed 2026-10-20).
    const actions = wrap.querySelectorAll('.landing-play-column .landing-play-action');
    expect(actions.length).toBe(1);
    expect(actions[0]?.classList.contains('landing-play-action-primary')).toBe(true);
  });

  it('keeps the Your move card under Play on a phone and leaves desktop to the panel tab', () => {
    // 2026-11-11: desktop lists these games in the Play panel (its
    // Correspondence tab since 2026-12-02), so the rail card is phone-only there; the phone home has no panel and
    // keeps the card at every width.
    const desktop = buildLandingStage(fallbackPlayableEngines(), {
      skipLiveWidgets: true,
      phone: false,
    }).el;
    expect(desktop.querySelector('.landing-lobby-panel .pp-tab-corr')).not.toBeNull();
    expect(
      desktop
        .querySelector('.landing-play-stack .landing-corr-moves')
        ?.classList.contains('is-phone-only'),
    ).toBe(true);
    const phone = buildLandingStage(fallbackPlayableEngines(), {
      skipLiveWidgets: true,
      phone: true,
    }).el;
    expect(phone.querySelector('.pp-board')).toBeNull();
    const card = phone.querySelector('.landing-play-stack .landing-corr-moves');
    expect(card).not.toBeNull();
    expect(card?.classList.contains('is-phone-only')).toBe(false);
  });

  describe.each(SUPPORTED_LOCALES)('%s intro', (locale) => {
    it.each(['client', 'prerender'])('renders the same three-line %s structure', async (mode) => {
      await ensureLocaleCatalog(locale);
      window.history.replaceState(null, '', localizedHref('/', locale));
      try {
        const wrap = document.createElement('div');
        if (mode === 'prerender') {
          wrap.innerHTML = renderLandingShellForPrerender();
        } else {
          wrap.append(
            buildLandingStage(fallbackPlayableEngines(), {
              skipLiveWidgets: true,
              phone: false,
            }).el,
          );
        }
        const intro = wrap.querySelector('.landing-play-intro');
        const about = intro?.querySelector('.landing-about');
        const heading = about?.querySelector('h1');
        const summary = about?.nextElementSibling;
        const link = summary?.nextElementSibling;

        expect(wrap.querySelectorAll('h1')).toHaveLength(1);
        expect(heading?.textContent).toBe(t('home.tagline', {}, locale));
        expect(about?.textContent).toBe(heading?.textContent);
        expect(heading?.querySelector('a')).toBeNull();
        expect(summary?.className).toBe('landing-play-summary');
        const phrases = Array.from(
          summary?.querySelectorAll('.landing-play-summary-phrase') ?? [],
          (phrase) => phrase.textContent,
        );
        expect(phrases).toHaveLength(3);
        expect(phrases).toEqual(t('home.playSummary', {}, locale).split(' · '));
        expect(link?.matches('a.hover-link.landing-about-more')).toBe(true);
        expect(link?.parentElement).toBe(intro);
        expect(link?.getAttribute('href')).toBe(localizedHref('/about', locale));
        expect(link?.textContent).toBe(t('home.missionAbout', {}, locale));
        expect(link?.nextElementSibling).toBeNull();
      } finally {
        window.history.replaceState(null, '', '/');
      }
    });
  });
});

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status: init.status ?? 200,
  });
}

describe('homepage band layout (CSS)', () => {
  const css = readFileSync('src/landing.css', 'utf8');

  it('makes band 3 five compact forum topics, flatter than band 2', () => {
    // Brian, 2026-10-27: the forum showed three or four two-line-excerpt
    // topics in a box as tall as the puzzle band.
    const forum = readFileSync('src/landing-forum-preview.css', 'utf8');
    expect(css).toMatch(/--landing-forum-height: calc\(42px \+ 5 \* 65px\);/);
    expect(forum).toMatch(
      /height: var\(--landing-forum-height, var\(--landing-lower-widget-height/,
    );
    expect(forum).toMatch(/\.landing-forum-topic-excerpt \{[^}]*-webkit-line-clamp: 1;/);
  });

  it('fits Play a person without a scrollbar', () => {
    // 2026-10-27: the person tab must not scroll. Since the shared pace bar
    // (2026-11-11) the tiles sit in a grid that flexes into the height left
    // under the open games, rows from their content up to 46px.
    const panel = readFileSync('src/landing-play-panel.css', 'utf8');
    expect(panel).toMatch(
      /\.pp-person-rows \{\s*flex: 1 1 auto;\s*min-height: 0;\s*grid-auto-rows: minmax\(min-content, 46px\);/,
    );
    // One control row (2026-11-17) and a note that never wraps.
    expect(panel).not.toMatch(/\.pp-control\b/);
    expect(panel).toMatch(/\.pp-note \{[^}]*white-space: nowrap;/);
  });

  it('puts the deep-dives row above the blog row at every width', () => {
    // Brian, 2026-10-26: deep dives go above the laptop fold. The three grid
    // layouts (desktop, two columns, narrow two columns) and the phone flex
    // order, which serves every one-column width, must all agree.
    const areas = [...css.matchAll(/grid-template-areas:([^;]*);/g)].map((m) => m[1] ?? '');
    const withRows = areas.filter((a) => a.includes('dives') && a.includes('blogs'));
    expect(withRows).toHaveLength(3);
    for (const a of withRows) expect(a.indexOf('dives')).toBeLessThan(a.indexOf('blogs'));
    const order = (selector: string) =>
      Number(
        css.match(new RegExp(`${selector.replace(/[.()]/g, '\\$&')} \\{\\s*order: (\\d+);`))?.[1],
      );
    expect(order('.landing-demo .landing-dives-row')).toBeLessThan(
      order('.landing-demo .landing-articles-row:not(.landing-dives-row)'),
    );
  });

  it('gives the prerendered shell the phone mount boxes at phone width', () => {
    // Hidden above the breakpoint with the other phone-only pieces, shown at it.
    const hidden = '.landing-phone-tiles,\n.landing-phone-mission {\n  display: none;\n}';
    expect(css).toContain(hidden);
    const phone = css.slice(css.indexOf(hidden));
    expect(phone).toMatch(/\.landing-phone-mission \{\s*display: block;/);
    // The mission holds the counts, so the play rail's line steps aside.
    expect(phone).toMatch(
      /\.landing-demo:has\(> \.landing-phone-mission\) \.landing-activity \{\s*display: none;/,
    );
    // News shows the rows a phone mount builds, and no closing row.
    expect(phone).toContain(
      `.landing-news-column .landing-news-update:nth-child(n + ${PHONE_NEWS_ROWS + 1}) {\n    display: none;`,
    );
  });

  it('reads News before Top studies at every width', () => {
    // Brian, 2026-10-26: News matters more than Top studies, so it takes the
    // band-2 right rail (under the play column) and studies drops to band 3.
    const areas = [...css.matchAll(/grid-template-areas:([^;]*);/g)].map((m) => m[1] ?? '');
    const withBoth = areas.filter((a) => /\bnews\b/.test(a) && /\bstudies\b/.test(a));
    expect(withBoth).toHaveLength(3);
    for (const a of withBoth) expect(a.search(/\bnews\b/)).toBeLessThan(a.search(/\bstudies\b/));
    const desktop = withBoth[0] ?? '';
    expect(desktop).toMatch(/"puzzle\s+dives\s+news"/);
    expect(desktop).toMatch(/"studies\s+forum\s+chat"/);
  });

  it('keeps the "more broadcasts" link out of the cards\' equal-height rows', () => {
    // .landing-event-banners is grid-auto-rows: 1fr, so the link in flow took a
    // card-tall row: a ~70px gap under the cards that also stretched band 1.
    expect(css).toMatch(
      /^\.landing-play-column > \.landing-event-banners > \.landing-event-banners-more \{[^}]*position: absolute;/m,
    );
    // The cards sit right on the link (Brian, 2026-10-27): bottom-aligned in
    // the column, with only the link's own room below them.
    expect(css).toMatch(
      /^\.landing-play-column > \.landing-event-banners \{\s*margin-top: auto;\s*\}/m,
    );
    expect(css).not.toMatch(/landing-event-banners[^{]*\{[^}]*margin-block: auto;/);
    expect(css).toMatch(
      /^\.landing-play-column:has\(> \.landing-event-banners > \.landing-event-banners-more\),[^{]*\{[^}]*padding-bottom: calc\(var\(--landing-event-more-height\) \+ var\(--landing-event-more-gap\)\);/m,
    );
  });

  it('sizes the broadcast card for one line of name and keeps the square icon slot', () => {
    // 2026-10-26: 84px two-line cards made the play column the band's tallest
    // column. The name is one line at 13px; the icon slot stays 34px square
    // for the illustrated card art.
    const banners = readFileSync('src/landing-event-banners.css', 'utf8');
    const rule = (selector: string) =>
      banners.match(new RegExp(`^${selector.replace(/[.]/g, '\\$&')} \\{([^}]*)\\}`, 'm'))?.[1] ??
      '';
    expect(rule('.landing-event-banner')).toMatch(/padding: 8px 12px;/);
    expect(rule('.landing-event-banner-title')).toMatch(/font-size: 13px;/);
    expect(rule('.landing-event-banner-title')).toMatch(/-webkit-line-clamp: 2;/);
    expect(rule('.landing-event-banner-icon')).toMatch(/width: 34px;\s*height: 34px;/);
  });

  it('sizes the phone shortcut tiles for their drawings with one 6px gutter', () => {
    // Compact tiles below the single Play entry keep the larger drawings.
    const phone = css.slice(css.indexOf('@media (max-width: 719px)'));
    const rule = (selector: string) =>
      phone.match(new RegExp(`^  ${selector.replace(/[.]/g, '\\$&')} \\{([^}]*)\\}`, 'm'))?.[1] ??
      '';
    expect(rule('.landing-phone-tiles')).toMatch(/gap: 6px;/);
    expect(phone).not.toContain('.landing-play-quick');
    expect(rule('.landing-phone-tile')).toMatch(/height: 84px;/);
    expect(rule('.landing-phone-tile')).toMatch(/font-size: 15px;/);
    expect(rule('.landing-phone-tile-art')).toMatch(/width: 52px;\s*height: 52px;/);
  });

  it('runs the Play a game label a couple of px above the old clamp, same height', () => {
    const play = readFileSync('src/landing-play.css', 'utf8');
    const rule =
      play.match(/^\.landing-play-action\.landing-play-action-primary \{([^}]*)\}/m)?.[1] ?? '';
    expect(rule).toMatch(/font-size: clamp\(19px, 1\.35vw, 22px\);/);
    expect(rule).toMatch(/min-height: 76px;/);
  });
});
