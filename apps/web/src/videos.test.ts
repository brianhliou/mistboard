import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as analytics from './analytics.js';
import { ensureLocaleCatalog } from './i18n/catalog.js';
import { SUPPORTED_LOCALES } from './i18n/locale.js';
import { VIDEOS_OPEN_IN_CN } from './nav-items.js';
import { isBanned, SANCTIONS, sanctionFor } from './players/sanctions.js';
import {
  buildVideoCard,
  buildVideosPage,
  filterVideos,
  mountVideos,
  pickFeatured,
  sortVideos,
  type VideoFilters,
  videoLanguageForLocale,
  videoThumbUrl,
  videoWatchUrl,
} from './videos.js';
import {
  type BilibiliVideo,
  bilibiliCatalogueIsDeep,
  FIRST_PARTY_VIDEOS,
  isShort,
  isVideoLive,
  OUR_CHANNEL_SHELF_ON,
  VIDEO_LANGUAGES,
  VIDEO_LEVELS,
  VIDEO_TAGS,
  VIDEOS,
  type VideoEntry,
  type VideoLanguage,
  type VideoLevel,
  type VideoTag,
  type VideoVariant,
  videoDisplayCopy,
  videoKey,
} from './videos-data.js';

// jsdom reports an English navigator locale, so a bare mount lands on the
// English shelf. The page opens on a featured pick and topic rows; tests that
// assert against a whole shelf reach the grid through its own "Browse all".
function mount(): HTMLElement {
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  mountVideos(root);
  return root;
}

function el<T extends HTMLElement>(root: HTMLElement, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

function browseAll(root: HTMLElement): void {
  el<HTMLButtonElement>(root, '.videos-browse-all').click();
}

function topicTab(root: HTMLElement, value: string): HTMLButtonElement {
  return el<HTMLButtonElement>(root, `.videos-topic[data-value="${value}"]`);
}

function filterInput(root: HTMLElement, value: string): HTMLInputElement {
  return el<HTMLInputElement>(root, `.videos-filter-option input[value="${value}"]`);
}

function languageOption(root: HTMLElement, value: VideoLanguage): HTMLButtonElement {
  return el<HTMLButtonElement>(root, `.videos-language-option[data-value="${value}"]`);
}

function pressedLanguages(root: HTMLElement): (string | undefined)[] {
  return [...root.querySelectorAll<HTMLButtonElement>('.videos-language-option')]
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.dataset.value);
}

function visibleTitles(root: HTMLElement): string[] {
  return [...root.querySelectorAll('.videos-catalog-grid .videos-card-title')].map(
    (node) => node.textContent ?? '',
  );
}

function gridCount(root: HTMLElement): number {
  return root.querySelectorAll('.videos-catalog-grid .videos-card-link').length;
}

function visibleLegends(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('.videos-filter-group')]
    .filter((group) => !group.hidden)
    .map((group) => group.querySelector('.videos-filter-legend')?.textContent ?? '');
}

function homeHrefs(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLAnchorElement>('.videos-home a[href]')].map(
    (link) => link.getAttribute('href') ?? '',
  );
}

const ENGLISH = VIDEOS.filter((video) => video.language === 'en');
const CHINESE = VIDEOS.filter((video) => video.language === 'zh');
const BILIBILI = VIDEOS.filter((video) => video.source === 'bilibili');

/** The "Start here" rule, spelled out independently of pickFeatured: the first
 *  xiangqi rules lesson for a beginner in editorial order. */
function expectedFeatured(shelf: readonly VideoEntry[]): VideoEntry {
  const pick = shelf.find(
    (video) =>
      video.variant === 'xiangqi' && video.tags.includes('basics') && video.level === 'intro',
  );
  if (!pick) throw new Error('expected a basics intro video on the shelf');
  return pick;
}

function noFilter(query = ''): VideoFilters {
  return {
    tags: new Set(),
    levels: new Set(),
    variants: new Set(),
    sources: new Set(),
    languages: new Set(),
    query,
  };
}

const MISTBOARD_FIXTURE: VideoEntry = {
  source: 'mistboard',
  slug: 'first-fog-game',
  url: '/video/first-fog-game',
  thumbnailUrl: '/img/videos/first-fog-game.jpg',
  title: 'Your first Fog of War game',
  author: 'Mistboard',
  tags: ['basics'],
  level: 'intro',
  variant: 'fog',
  language: 'en',
  addedAt: '2026-07-21',
};

const BILIBILI_FIXTURE: BilibiliVideo = {
  source: 'bilibili',
  bvid: 'BV1xx411c7mD',
  thumbnailUrl: 'https://i0.hdslb.com/bfs/archive/fixture.jpg',
  title: '揭棋入门',
  author: '象棋课堂',
  durationMinutes: 10,
  tags: ['basics'],
  level: 'intro',
  variant: 'jieqi',
  language: 'zh',
  addedAt: '2026-11-05',
};

type DeclinedVideoLedger = {
  declined: Record<string, string>;
  bilibiliDeclined?: Record<string, string>;
};

function declinedCatalogueProblems(
  videos: readonly VideoEntry[],
  ledger: DeclinedVideoLedger,
): string[] {
  return videos.flatMap((video) => {
    if (video.source === 'mistboard') return [];
    const id = video.source === 'youtube' ? video.id : video.bvid;
    const declined = video.source === 'youtube' ? ledger.declined : (ledger.bilibiliDeclined ?? {});
    const key =
      video.source === 'bilibili' && Object.hasOwn(declined, `bb:${id}`) ? `bb:${id}` : id;
    return Object.hasOwn(declined, key)
      ? [`${id} (${video.title}) is in the declined ledger: ${declined[key]}`]
      : [];
  });
}

const YOUTUBE_ONLY = VIDEOS.filter((video) => video.source === 'youtube');

/** The shelf never headlines a sanctioned player, on either host. Names in
 *  Chinese only: the finder (`scripts/videos-mine.mjs`) also matches the
 *  romanised aliases when it proposes a video. */
function sanctionedNameProblems(video: VideoEntry): string[] {
  if (video.source === 'mistboard') return [];
  const text = `${video.title} ${video.author}`;
  const id = video.source === 'youtube' ? video.id : video.bvid;
  return Object.keys(SANCTIONS)
    .filter((name) => isBanned(sanctionFor(name)) && text.includes(name))
    .map((name) => `banned player ${name}: ${id}`);
}

/** What #895 keeps out of the Bilibili shelf. Repost status is not in the entry,
 *  so that one is checked on each video's own page when it is curated. */
function bilibiliProblems(video: BilibiliVideo | VideoEntry): string[] {
  if (video.source !== 'bilibili') return [];
  const problems = sanctionedNameProblems(video);
  if (/引擎|安装|下载|软件/.test(video.title)) problems.push(`engine guide: ${video.bvid}`);
  if (!/^BV[0-9A-Za-z]{10}$/.test(video.bvid)) problems.push(`bad id: ${video.bvid}`);
  if (!/^https:\/\/i\d\.hdslb\.com\/bfs\/archive\//.test(video.thumbnailUrl)) {
    problems.push(`thumbnail: ${video.bvid}`);
  }
  return problems;
}

async function pageWithCatalogue(
  videos: readonly VideoEntry[],
  locale: 'en' | 'zh-Hans' | 'zh-Hant' = 'en',
): Promise<HTMLElement> {
  vi.resetModules();
  vi.doMock('./videos-data.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./videos-data.js')>()),
    VIDEOS: videos,
    FIRST_PARTY_VIDEOS: [...FIRST_PARTY_VIDEOS, MISTBOARD_FIXTURE],
    // The shelf is off in production (2026-12-13); these fixtures test how it
    // behaves when it is switched back on.
    OUR_CHANNEL_SHELF_ON: true,
  }));
  const { buildVideosPage: build } = await import('./videos.js');
  await ensureLocaleCatalog(locale);
  return build(locale);
}

afterEach(() => {
  document.cookie = 'mb_cc=; Max-Age=0; Path=/';
  vi.restoreAllMocks();
  vi.doUnmock('./videos-data.js');
  vi.resetModules();
});

describe('country routing', () => {
  it.each(SUPPORTED_LOCALES)(
    'never builds YouTube destinations or thumbnails for CN (%s)',
    (locale) => {
      document.cookie = 'mb_cc=CN; Path=/';
      // Inspect assignments as well as the finished DOM: hiding cards after they
      // start fetching their art would still flash broken YouTube thumbnails.
      const imageSource = vi.spyOn(HTMLImageElement.prototype, 'src', 'set');
      const page = buildVideosPage(locale);
      const bilibili = VIDEOS.filter((video) => video.source === 'bilibili');
      // The opening view (featured pick and rows) and the full grid behind it.
      expect(page.querySelector('.videos-featured')).not.toBeNull();
      expect(homeHrefs(page).every((href) => href.startsWith('https://www.bilibili.com/'))).toBe(
        true,
      );
      browseAll(page);
      expect(page.querySelectorAll('.videos-catalog-grid .videos-card')).toHaveLength(
        bilibili.length,
      );
      expect(page.querySelector('.videos-ours')).toBeNull();
      expect(page.querySelector('.videos-subscribe')).toBeNull();
      expect(page.innerHTML).not.toMatch(/youtube\.com|youtu\.be/i);
      const requested = imageSource.mock.calls.map(([src]) => src);
      expect(requested.filter((src) => !src.includes('.hdslb.com/'))).toEqual([]);
    },
  );

  it.each([null, 'US', 'HK', 'TW', 'SG', 'MY', 'MO'])(
    'preserves YouTube in Chinese locales outside CN (%s)',
    (country) => {
      if (country) document.cookie = `mb_cc=${country}; Path=/`;
      const page = buildVideosPage('zh-Hant');
      expect(pressedLanguages(page)).toEqual(['zh']);
      browseAll(page);
      expect(page.querySelectorAll('.videos-catalog-grid .videos-card')).toHaveLength(
        CHINESE.length,
      );
      expect(page.querySelector('.videos-catalog-grid a[href*="youtube.com"]')).not.toBeNull();
      // Our channel shelf is off, so no locale or country shows it.
      expect(page.querySelector('.videos-ours')).toBeNull();
      expect(page.querySelector('.videos-subscribe')).toBeNull();
    },
  );

  it('derives CN facets and counts from reachable videos and keeps local first-party cards', async () => {
    document.cookie = 'mb_cc=CN; Path=/';
    const page = await pageWithCatalogue([...YOUTUBE_ONLY, BILIBILI_FIXTURE]);
    // One reachable video is too few for rows, so the page opens on the grid.
    expect(page.querySelector('.videos-featured')).toBeNull();
    expect(visibleTitles(page)).toEqual([BILIBILI_FIXTURE.title]);
    expect(page.querySelector('.videos-count')?.textContent).toBe('1 video');
    expect(page.querySelectorAll('.videos-ours-grid .videos-card')).toHaveLength(1);
    expect(page.querySelector('.videos-ours-grid a')?.getAttribute('href')).toBe(
      MISTBOARD_FIXTURE.url,
    );
    expect(page.querySelector('.videos-shorts-grid')).toBeNull();
    expect(page.querySelector('.videos-subscribe')).toBeNull();
    // Every control is derived from what the viewer can reach: no language
    // switch, no Level or Game group with one option, only the topics present.
    expect(page.querySelector('.videos-language')).toBeNull();
    expect(visibleLegends(page)).toEqual(['Sort']);
    const tabs = [...page.querySelectorAll<HTMLButtonElement>('.videos-topic')]
      .filter((tab) => !tab.hidden)
      .map((tab) => tab.dataset.value);
    expect(tabs).toEqual(['all', 'basics']);
    expect(page.querySelector('.videos-note')?.textContent).toContain('Bilibili');
    expect(page.innerHTML).not.toMatch(/youtube\.com|youtu\.be/i);
    const search = page.querySelector<HTMLInputElement>('.videos-search')!;
    search.value = 'no match';
    search.dispatchEvent(new Event('input'));
    expect(visibleTitles(page)).toEqual([]);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    expect(visibleTitles(page)).toEqual([BILIBILI_FIXTURE.title]);
  });

  it('lets a mixed source catalogue switch to Chinese and narrow to Jieqi', async () => {
    const pool = [...YOUTUBE_ONLY, BILIBILI_FIXTURE, MISTBOARD_FIXTURE];
    const page = await pageWithCatalogue(pool);
    // A checkbox fires no change event while it is out of the document.
    document.body.replaceChildren(page);
    expect(pressedLanguages(page)).toEqual(['en']);
    languageOption(page, 'zh').click();
    expect(pressedLanguages(page)).toEqual(['zh']);
    filterInput(page, 'jieqi').click();
    const expected = pool.filter((video) => video.language === 'zh' && video.variant === 'jieqi');
    expect(visibleTitles(page)).toEqual(expected.map((video) => video.title));
    expect(visibleTitles(page)).toContain(BILIBILI_FIXTURE.title);
    expect(page.querySelector('.videos-filters-count')?.textContent).toBe('1');
  });

  it('never flashes a blocked card when the CN SPA route mounts', () => {
    document.cookie = 'mb_cc=CN; Path=/';
    const root = mount();
    expect(root.querySelector('.videos-page')).not.toBeNull();
    expect(root.querySelectorAll('.videos-card').length).toBeGreaterThanOrEqual(12);
    expect(root.innerHTML).not.toMatch(/youtube\.com|youtu\.be/i);
  });

  it('shows a mainland viewer no language switch, only the Bilibili shelf', () => {
    document.cookie = 'mb_cc=CN; Path=/';
    const root = mount();
    expect(root.querySelector('.videos-language')).toBeNull();
    expect(root.querySelector('.videos-language-option')).toBeNull();
    expect(root.querySelector('.videos-featured-link')?.getAttribute('href')).toBe(
      videoWatchUrl(expectedFeatured(BILIBILI)),
    );
  });

  it('starts a mainland viewer on a rules lesson, not the top-ranked opening', () => {
    document.cookie = 'mb_cc=CN; Path=/';
    const root = mount();
    const pick = expectedFeatured(BILIBILI);
    expect(pick.source).toBe('bilibili');
    expect(root.querySelector('.videos-featured-title')?.textContent).toBe(pick.title);
    // The Bilibili ranking opens on openings; the pick is the first basics
    // lesson below it, and it is not repeated in the rows.
    expect(BILIBILI[0]?.tags).not.toContain('basics');
    expect(homeHrefs(root).filter((href) => href === videoWatchUrl(pick))).toHaveLength(1);
  });

  it('offers a mainland viewer no topic tab or filter that leads to an empty page', () => {
    document.cookie = 'mb_cc=CN; Path=/';
    const root = mount();
    const tabs = [...root.querySelectorAll<HTMLButtonElement>('.videos-topic')].filter(
      (tab) => !tab.hidden,
    );
    expect(tabs.length).toBeGreaterThan(4);
    for (const tab of tabs) {
      tab.click();
      expect(root.querySelectorAll('.videos-card').length, tab.textContent ?? '').toBeGreaterThan(
        0,
      );
    }
    topicTab(root, 'all').click();
    const inputs = [...root.querySelectorAll<HTMLElement>('.videos-filter-group')]
      .filter((group) => !group.hidden)
      .flatMap((group) => [...group.querySelectorAll<HTMLInputElement>('input')]);
    expect(inputs.length).toBeGreaterThan(4);
    for (const input of inputs) {
      input.click();
      expect(root.querySelectorAll('.videos-card').length, input.value).toBeGreaterThan(0);
      el<HTMLButtonElement>(root, '.videos-filters-clear').click();
    }
    expect(root.querySelector('.videos-intro')?.textContent).toBe(
      'Curated Chinese-language xiangqi and jieqi videos: rules, openings, tactics, and strategy.',
    );
  });

  it('keeps the homepage free of video rows and blocked thumbnails', async () => {
    document.cookie = 'mb_cc=CN; Path=/';
    const { loadLandingContent, renderLandingShellForPrerender } = await import('./landing.js');
    await loadLandingContent();
    const html = renderLandingShellForPrerender();
    expect(html).not.toMatch(/videos-card|videos-grid|videos-ours|youtube\.com|youtu\.be/i);
    expect(html).toContain('landing-play');
  });

  it('keeps /videos on an empty SPA shell with only modulepreload hints before JS mounts', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const shell = readFileSync(resolve(here, '../index.html'), 'utf8');
    const prerender = readFileSync(resolve(here, '../scripts/prerender-articles.mjs'), 'utf8');
    expect(shell).toContain('<div id="app"></div>');
    expect(shell).not.toMatch(/videos-card|youtube\.com|youtu\.be/i);
    expect(prerender).toContain("{ pattern: '^/videos$', module: 'src/videos.ts' }");
    expect(prerender).not.toMatch(/ssrLoadModule\([^)]*videos\.ts/);
    expect(prerender).not.toContain('videos.html');
  });
});

describe('videos data', () => {
  it.each([
    [11, false],
    [12, true],
  ] as const)('checks Bilibili catalogue depth at %i entries', (count, expected) => {
    const videos = Array.from({ length: count }, () => BILIBILI_FIXTURE);
    expect(bilibiliCatalogueIsDeep(videos)).toBe(expected);
  });

  it('counts only Bilibili entries toward catalogue depth', () => {
    const videos = Array.from({ length: 11 }, () => BILIBILI_FIXTURE);
    const youtube = VIDEOS.find((video) => video.source === 'youtube')!;
    expect(bilibiliCatalogueIsDeep([...videos, youtube, MISTBOARD_FIXTURE])).toBe(false);
  });

  it('keeps the manual CN nav gate in sync with the catalogue depth', () => {
    expect(VIDEOS_OPEN_IN_CN).toBe(bilibiliCatalogueIsDeep(VIDEOS));
  });

  it.each(['nav-items.ts', 'viewer-geo.ts'])(
    'keeps the eager shell free of videos-data imports in %s',
    (file) => {
      const here = dirname(fileURLToPath(import.meta.url));
      const source = readFileSync(resolve(here, file), 'utf8');
      expect(source).not.toMatch(/\bimport\b[^;]*['"][^'"]*videos-data(?:\.[cm]?[jt]s)?['"]/);
    },
  );

  it('holds verified, well-formed entries', () => {
    expect(VIDEOS.length).toBeGreaterThanOrEqual(12);
    for (const video of VIDEOS) {
      expect(video.title.trim()).not.toBe('');
      expect(video.author.trim()).not.toBe('');
      expect(VIDEO_LANGUAGES).toContain(video.language);
      expect(video.tags.length).toBeGreaterThan(0);
      for (const tag of video.tags) expect(VIDEO_TAGS).toContain(tag);
      expect(VIDEO_LEVELS).toContain(video.level);
      expect(['xiangqi', 'jieqi', 'fog']).toContain(video.variant);
      if (video.source === 'youtube') expect(video.id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      else if (video.source === 'bilibili') {
        expect(video.bvid).toMatch(/^BV[A-Za-z0-9]{10}$/);
        expect(video.thumbnailUrl.trim()).not.toBe('');
      } else {
        expect(video.slug.trim()).not.toBe('');
        expect(video.url.trim()).not.toBe('');
        expect(video.thumbnailUrl.trim()).not.toBe('');
      }
    }
    // Keys are unique across sources.
    expect(new Set(VIDEOS.map(videoKey)).size).toBe(VIDEOS.length);
  });

  it('ships Bilibili entries that pass the catalogue filters', () => {
    const bilibili = VIDEOS.filter((video) => video.source === 'bilibili');
    expect(bilibili.length).toBeGreaterThanOrEqual(12);
    expect(bilibili.flatMap(bilibiliProblems)).toEqual([]);
    expect(new Set(bilibili.map((video) => video.bvid)).size).toBe(bilibili.length);
  });

  it('names no sanctioned player on a YouTube card either', () => {
    expect(YOUTUBE_ONLY.flatMap(sanctionedNameProblems)).toEqual([]);
    expect(
      sanctionedNameProblems({ ...YOUTUBE_ONLY[0], title: '象棋名局复盘：王天一vs许银川' }),
    ).not.toEqual([]);
  });

  it.each([
    ['a banned player in the title', { title: '王天一讲棋' }],
    ['a banned player as uploader', { author: '赵鑫鑫' }],
    ['an engine install guide', { title: '揭棋引擎安装教程' }],
    ['a thumbnail off Bilibili', { thumbnailUrl: 'https://example.com/a.jpg' }],
    ['a malformed id', { bvid: 'av12345' }],
  ])('rejects %s', (_label, planted) => {
    expect(bilibiliProblems(BILIBILI_FIXTURE)).toEqual([]);
    expect(bilibiliProblems({ ...BILIBILI_FIXTURE, ...planted })).not.toEqual([]);
  });

  // The length sorts push an unknown duration to the end of the list, so a
  // catalogue that is mostly unknown does not sort badly, it does not sort at
  // all: two of the three sort modes degrade to one bucket. That is what this
  // was before `scripts/videos-audit.mjs` backfilled 36 of the entries from
  // YouTube. Run `npm run videos:audit -- --missing --write` when this fails.
  it("knows every entry's runtime, so the length sorts mean something", () => {
    for (const video of VIDEOS) {
      expect(video.durationMinutes, `${video.title} has no durationMinutes`).toBeGreaterThan(0);
    }
  });

  it('covers every topic tag and difficulty level with at least one entry', () => {
    for (const tag of VIDEO_TAGS) {
      expect(VIDEOS.some((video) => video.tags.includes(tag))).toBe(true);
    }
    for (const level of VIDEO_LEVELS) {
      expect(VIDEOS.some((video) => video.level === level)).toBe(true);
    }
  });

  // Replaces the old blanket `language === 'en'` assertion. That check was the
  // editorial English-first guarantee wearing a schema check's clothes; widening
  // the type would have dropped the guarantee silently, so it is restated here as
  // what it always meant: English is the largest shelf, not merely a present one.
  it('keeps English the deepest shelf and ships no token language', () => {
    // Counted over what a visitor outside mainland China browses. Bilibili is
    // the mainland shelf, where YouTube is blocked, so it widens Chinese for
    // those visitors without competing with the English shelf anywhere.
    const counts = new Map<VideoLanguage, number>();
    for (const video of VIDEOS) {
      if (video.source === 'bilibili') continue;
      counts.set(video.language, (counts.get(video.language) ?? 0) + 1);
    }

    const english = counts.get('en') ?? 0;
    for (const [language, count] of counts) {
      if (language !== 'en') expect(english).toBeGreaterThan(count);
      // A language thin enough to look accidental should not get a facet chip.
      expect(count).toBeGreaterThanOrEqual(4);
      // The locale default lands a beginner somewhere useful in every language.
      expect(
        VIDEOS.some((video) => video.language === language && video.tags.includes('basics')),
      ).toBe(true);
    }
  });

  // A cut has to stay cut. The declined ledger already stopped `videos:mine`
  // re-PROPOSING what was judged, but nothing stopped a session ACCEPTING it
  // back, and nothing put the July banned-player removals in the ledger at all
  // — so 386e9256 removed `aUPyuAv-Hhs` and 73cc8104, the commit that built the
  // miner, restored it. This closes that loop from the other side: the ledger is
  // the list of ids this catalogue may not contain, whatever the reason for the
  // cut, and it fails here rather than shipping.
  it.each([BILIBILI_FIXTURE.bvid, `bb:${BILIBILI_FIXTURE.bvid}`])(
    'refuses a rejected Bilibili video (%s) pasted back into a catalogue fixture',
    (key) => {
      const reason = 'rejected during review';
      const ledger: DeclinedVideoLedger = { declined: {}, bilibiliDeclined: { [key]: reason } };
      expect(declinedCatalogueProblems(YOUTUBE_ONLY, ledger)).toEqual([]);
      expect(declinedCatalogueProblems([...YOUTUBE_ONLY, BILIBILI_FIXTURE], ledger)).toEqual([
        `${BILIBILI_FIXTURE.bvid} (${BILIBILI_FIXTURE.title}) is in the declined ledger: ${reason}`,
      ]);
    },
  );

  it('contains nothing the declined ledger has ruled out', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const ledger = JSON.parse(
      readFileSync(resolve(here, '../../../scripts/data/videos-declined.json'), 'utf8'),
    ) as DeclinedVideoLedger;

    expect(Object.keys(ledger.declined).length).toBeGreaterThan(0);
    for (const id of Object.keys(ledger.declined)) expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(declinedCatalogueProblems(VIDEOS, ledger)).toEqual([]);
  });
});

describe('videoLanguageForLocale', () => {
  it('maps every supported locale, folding both Chinese scripts onto one spoken language', () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(VIDEO_LANGUAGES).toContain(videoLanguageForLocale(locale));
    }
    expect(videoLanguageForLocale('en')).toBe('en');
    expect(videoLanguageForLocale('zh-Hans')).toBe('zh');
    expect(videoLanguageForLocale('zh-Hant')).toBe('zh');
    // Every site locale has a catalog behind it: no locale maps to a language
    // the library does not stock, which is what keeps the default non-empty.
    for (const locale of SUPPORTED_LOCALES) {
      expect(VIDEOS.some((video) => video.language === videoLanguageForLocale(locale))).toBe(true);
    }
  });
});

describe('source-dispatched watch + thumbnail', () => {
  it('namespaces every source and uses the Bilibili watch destination and curated thumbnail', () => {
    expect(videoKey(BILIBILI_FIXTURE)).toBe('bb:BV1xx411c7mD');
    expect(videoWatchUrl(BILIBILI_FIXTURE)).toBe('https://www.bilibili.com/video/BV1xx411c7mD/');
    expect(videoThumbUrl(BILIBILI_FIXTURE)).toBe(BILIBILI_FIXTURE.thumbnailUrl);
    expect(videoKey(MISTBOARD_FIXTURE)).toBe('mb:first-fog-game');
    const yt = VIDEOS.find((video) => video.source === 'youtube')!;
    expect(videoKey(yt)).toMatch(/^yt:/);
  });
  it('derives YouTube URLs from the id', () => {
    const yt = VIDEOS.find((v) => v.source === 'youtube' && v.firstParty !== true);
    if (!yt || yt.source !== 'youtube') throw new Error('expected a youtube video');
    expect(videoWatchUrl(yt)).toBe(`https://www.youtube.com/watch?v=${yt.id}`);
    expect(videoThumbUrl(yt)).toBe(`https://img.youtube.com/vi/${yt.id}/hqdefault.jpg`);
  });

  it('uses the explicit URL + thumbnail for first-party videos', () => {
    expect(videoWatchUrl(MISTBOARD_FIXTURE)).toBe('/video/first-fog-game');
    expect(videoThumbUrl(MISTBOARD_FIXTURE)).toBe('/img/videos/first-fog-game.jpg');
  });
});

describe('scheduled Shorts', () => {
  const short: VideoEntry = {
    source: 'youtube',
    id: 'abcDEF12345',
    short: true,
    title: 'A Chinese Chess Puzzle',
    author: 'Mistboard',
    firstParty: true,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-10-16',
    publishAt: '2026-10-21T16:00:00Z',
  };

  it('hides a Short until YouTube publishes it', () => {
    expect(isVideoLive(short, Date.parse('2026-10-21T15:59:59Z'))).toBe(false);
    expect(isVideoLive(short, Date.parse('2026-10-21T16:00:00Z'))).toBe(true);
    expect(isVideoLive({ ...short, publishAt: undefined }, 0)).toBe(true);
  });

  it('links a Short to its Shorts player, not the watch page', () => {
    expect(isShort(short)).toBe(true);
    expect(videoWatchUrl(short)).toBe('https://www.youtube.com/shorts/abcDEF12345');
  });

  it('enters every first-party Short with its publish instant', () => {
    // An entry without one would appear the moment it ships, before YouTube makes it public.
    for (const video of FIRST_PARTY_VIDEOS.filter(isShort)) {
      expect(video.publishAt, video.title).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(video.thumbnailUrl, video.title).toBeTruthy();
    }
  });
});

describe('video card', () => {
  it.each([
    ['en', 'Bilibili'],
    ['zh-Hans', '哔哩哔哩'],
    ['zh-Hant', '嗶哩嗶哩'],
  ] as const)(
    'links out to Bilibili with localized copy and analytics (%s)',
    async (locale, label) => {
      await ensureLocaleCatalog(locale);
      const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
      const card = buildVideoCard(BILIBILI_FIXTURE, locale);
      const link = card.querySelector<HTMLAnchorElement>('.videos-card-link')!;
      expect(link.getAttribute('href')).toBe(videoWatchUrl(BILIBILI_FIXTURE));
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener noreferrer');
      // The host is named quietly in the meta line, not badged on the art.
      expect(card.querySelector('.videos-source-badge')).toBeNull();
      expect(card.querySelector('.videos-card-source')?.textContent).toBe(label);
      link.addEventListener('click', (event) => event.preventDefault());
      link.dispatchEvent(new MouseEvent('click', { cancelable: true }));
      expect(track).toHaveBeenCalledWith('video_clicked', {
        kind: 'card',
        source: 'bilibili',
        video_key: videoKey(BILIBILI_FIXTURE),
        first_party: false,
        level: 'intro',
        language: 'zh',
      });
    },
  );

  it.each([BILIBILI_FIXTURE, VIDEOS[0]!, FIRST_PARTY_VIDEOS[0]!])(
    'falls back once to local art without a referrer ($source)',
    (video) => {
      const card = buildVideoCard(video);
      const img = card.querySelector('img')!;
      expect(img.referrerPolicy).toBe('no-referrer');
      expect(img.getAttribute('src')).toBe(videoThumbUrl(video));
      img.dispatchEvent(new Event('error'));
      expect(img.getAttribute('src')).toBe('/video-thumbs/unavailable.svg');
      const here = dirname(fileURLToPath(import.meta.url));
      expect(readFileSync(resolve(here, `../public${img.getAttribute('src')}`), 'utf8')).toContain(
        '<svg',
      );
      // A second error must not reassign src and retry forever.
      const source = vi.spyOn(img, 'src', 'set');
      img.dispatchEvent(new Event('error'));
      expect(source).not.toHaveBeenCalled();
      expect(card.querySelector('.videos-card-link')?.getAttribute('href')).toBe(
        videoWatchUrl(video),
      );
    },
  );
  it('hides our channel shelf and its Subscribe link while the shelf is off', () => {
    // Off since 2026-12-13: the page no longer promotes our own channel.
    expect(OUR_CHANNEL_SHELF_ON).toBe(false);
    const root = mount();
    expect(root.querySelector('.videos-ours')).toBeNull();
    expect(root.querySelector('.videos-subscribe')).toBeNull();
    expect(root.innerHTML).not.toContain('youtube.com/@Mistboard');
    for (const video of VIDEOS) expect(video.firstParty).not.toBe(true);
  });

  it('shelves our own episodes above the catalogue, never inside it, when the shelf is on', async () => {
    // A first-party entry appearing in the catalogue would double-render it and
    // shift every count and facet the page derives from that list.
    const page = await pageWithCatalogue(VIDEOS);
    const ours = page.querySelectorAll('.videos-ours-grid .videos-card');
    expect(ours.length).toBe(
      FIRST_PARTY_VIDEOS.filter((v) => !isShort(v) && isVideoLive(v)).length + 1,
    );
    expect(page.querySelector('.videos-ours-grid .videos-source-badge')).not.toBeNull();
    const subscribe = page.querySelector<HTMLAnchorElement>('.videos-subscribe');
    expect(subscribe?.href).toContain('youtube.com/@Mistboard');
  });

  it('renders a YouTube card as an outbound new-tab link', () => {
    const yt = VIDEOS.find((v) => v.source === 'youtube' && v.firstParty !== true);
    if (!yt || yt.source !== 'youtube') throw new Error('expected a youtube video');
    const card = buildVideoCard(yt, 'en');
    const link = card.querySelector<HTMLAnchorElement>('.videos-card-link');
    expect(link?.getAttribute('href')).toBe(`https://www.youtube.com/watch?v=${yt.id}`);
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toBe('noopener noreferrer');
    expect(card.querySelector('.videos-source-badge')).toBeNull();
  });

  it('renders a first-party card as an internal link with a Mistboard badge', () => {
    const card = buildVideoCard(MISTBOARD_FIXTURE, 'en');
    const link = card.querySelector<HTMLAnchorElement>('.videos-card-link');
    expect(link?.getAttribute('href')).toBe('/video/first-fog-game');
    expect(link?.target).toBe('');
    expect(link?.getAttribute('rel')).toBeNull();
    expect(card.querySelector('.videos-source-badge')?.textContent).toBe('Mistboard');
    expect(card.querySelector('img')?.getAttribute('src')).toBe('/img/videos/first-fog-game.jpg');
  });

  it('keeps a card to its art, a duration, the title and an author · host line', () => {
    const yt = VIDEOS.find((v) => v.source === 'youtube' && v.firstParty !== true);
    if (!yt) throw new Error('expected a video');
    const card = buildVideoCard(yt, 'en');
    expect(card.querySelector('.videos-thumb .videos-duration')?.textContent).toBe(
      `${yt.durationMinutes} min`,
    );
    expect(card.querySelector('.videos-card-title')?.textContent).toBe(yt.title);
    expect(card.querySelector('.videos-card-meta')?.textContent).toBe(`${yt.author} · YouTube`);
    // No level, topic or language badges on the card any more.
    expect(card.querySelector('.videos-card-tags, .videos-card-tag')).toBeNull();
  });
});

describe('videos page', () => {
  it('opens on a featured pick and topic rows, each video shown once', () => {
    const root = mount();
    const first = expectedFeatured(ENGLISH);
    expect(root.querySelector('.videos-featured-title')?.textContent).toBe(first.title);
    expect(root.querySelector('.videos-featured-eyebrow')?.textContent).toBe('Start here');
    expect(root.querySelector('.videos-featured-link')?.getAttribute('href')).toBe(
      videoWatchUrl(first),
    );

    const rows = [...root.querySelectorAll<HTMLElement>('.videos-shelf')];
    expect(rows[0]?.dataset.row).toBe('intro');
    expect(rows[0]?.querySelector('.videos-shelf-heading')?.textContent).toBe('For beginners');
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const row of rows) {
      const cards = row.querySelectorAll('.videos-row .videos-card').length;
      expect(cards, row.dataset.row).toBeGreaterThanOrEqual(3);
      // Four, what the widest layout shows and what a phone lists: a row claims
      // its videos, so one no width shows would be kept out of later rows.
      expect(cards, row.dataset.row).toBeLessThanOrEqual(4);
      expect(row.querySelector('.videos-shelf-more')?.textContent).toBe('See all');
    }
    // Topic rows follow the beginners row; basics is left to it.
    const topics = rows.slice(1).map((row) => row.dataset.row);
    expect(topics).not.toContain('basics');
    for (const topic of topics) {
      expect(VIDEO_TAGS as readonly (string | undefined)[]).toContain(topic);
    }

    const hrefs = homeHrefs(root);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(root.querySelector('.videos-catalog-grid')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.videos-count')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('.videos-browse-all')?.textContent).toBe(
      `Browse all ${ENGLISH.length} videos`,
    );
  });

  it('tracks a click on the featured pick like a card click', () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    const root = mount();
    const first = expectedFeatured(ENGLISH);
    const link = el<HTMLAnchorElement>(root, '.videos-featured-link');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    link.addEventListener('click', (event) => event.preventDefault());
    link.dispatchEvent(new MouseEvent('click', { cancelable: true }));
    expect(track).toHaveBeenCalledWith('video_clicked', {
      kind: 'card',
      source: first.source,
      video_key: videoKey(first),
      first_party: false,
      level: first.level,
      language: first.language,
    });
  });

  it('shows a grid of just that topic when a topic tab is picked, and All goes home', () => {
    const root = mount();
    const openings = topicTab(root, 'openings');
    openings.click();
    expect(openings.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.videos-featured')).toBeNull();
    expect(visibleTitles(root)).toEqual(
      ENGLISH.filter((v) => v.tags.includes('openings')).map((v) => v.title),
    );
    topicTab(root, 'all').click();
    expect(openings.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('.videos-featured')).not.toBeNull();
    expect(gridCount(root)).toBe(0);
  });

  it("opens a row's topic from its See all", () => {
    const root = mount();
    const row = el<HTMLElement>(root, '.videos-shelf[data-row="tactics"]');
    el<HTMLButtonElement>(row, '.videos-shelf-more').click();
    expect(topicTab(root, 'tactics').getAttribute('aria-pressed')).toBe('true');
    expect(gridCount(root)).toBe(ENGLISH.filter((v) => v.tags.includes('tactics')).length);
  });

  it('opens every beginner video from the beginners row', () => {
    const root = mount();
    const row = el<HTMLElement>(root, '.videos-shelf[data-row="intro"]');
    el<HTMLButtonElement>(row, '.videos-shelf-more').click();
    expect(filterInput(root, 'intro').checked).toBe(true);
    expect(root.querySelector('.videos-filters-count')?.textContent).toBe('1');
    expect(gridCount(root)).toBe(ENGLISH.filter((v) => v.level === 'intro').length);
  });

  it('renders the whole shelf in editorial order behind Browse all', () => {
    const root = mount();
    browseAll(root);
    expect(visibleTitles(root)).toEqual(ENGLISH.map((v) => v.title));
    expect(root.querySelector('.videos-count')?.textContent).toBe(`${ENGLISH.length} videos`);
    expect(root.querySelector('.videos-empty')?.hasAttribute('hidden')).toBe(true);
    languageOption(root, 'zh').click();
    browseAll(root);
    expect(visibleTitles(root)).toEqual(CHINESE.map((v) => v.title));
  });

  it('keeps level, game and sort in one Filters menu with an active count', () => {
    const root = mount();
    expect(root.querySelector('.videos-tag-chip, .videos-facet')).toBeNull();
    const menu = el<HTMLDetailsElement>(root, 'details.videos-filters');
    expect(menu.open).toBe(false);
    // English is all xiangqi, so no Game group; Chinese adds jieqi.
    expect(visibleLegends(root)).toEqual(['Level', 'Sort']);
    languageOption(root, 'zh').click();
    expect(visibleLegends(root)).toEqual(['Level', 'Game', 'Sort']);
    const badge = el<HTMLElement>(root, '.videos-filters-count');
    expect(badge.hidden).toBe(true);
    filterInput(root, 'intro').click();
    filterInput(root, 'jieqi').click();
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('2');
    expect(menu.classList).toContain('is-active');
    el<HTMLButtonElement>(root, '.videos-filters-clear').click();
    expect(badge.hidden).toBe(true);
    expect(root.querySelector('.videos-featured')).not.toBeNull();
  });

  it('intersects topic and level', () => {
    const root = mount();
    topicTab(root, 'games').click();
    filterInput(root, 'advanced').click();
    const expected = ENGLISH.filter((v) => v.tags.includes('games') && v.level === 'advanced');
    expect(expected.length).toBeGreaterThan(0);
    expect(visibleTitles(root)).toEqual(expected.map((v) => v.title));
  });

  it('narrows by text across title and author, case-insensitively', () => {
    const root = mount();
    const search = el<HTMLInputElement>(root, '.videos-search');
    search.value = 'CHECKMATE';
    search.dispatchEvent(new Event('input'));
    // Author too, which is what this test is named for and did not check: the
    // expectation filtered titles only, and passed until a channel called
    // `iwantcheckmate` joined the catalogue and the page correctly returned one
    // more card than the test predicted.
    const expected = ENGLISH.filter((v) =>
      `${v.title} ${v.author}`.toLowerCase().includes('checkmate'),
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.some((v) => !v.title.toLowerCase().includes('checkmate'))).toBe(true);
    expect(new Set(visibleTitles(root))).toEqual(new Set(expected.map((v) => v.title)));
  });

  it('reorders by the sort option', () => {
    const root = mount();
    filterInput(root, 'shortest').click();
    expect(visibleTitles(root)).toEqual(sortVideos(ENGLISH, 'shortest').map((v) => v.title));
    expect(root.querySelector('.videos-filters-count')?.textContent).toBe('1');
  });

  it('shows the empty state when no entry matches', () => {
    const root = mount();
    const search = el<HTMLInputElement>(root, '.videos-search');
    search.value = 'zzzz-no-match';
    search.dispatchEvent(new Event('input'));
    expect(gridCount(root)).toBe(0);
    expect(root.querySelector('.videos-count')?.textContent).toBe('0 videos');
    expect(root.querySelector('.videos-empty')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('.videos-empty')?.textContent).toBe('No videos match your filters.');
  });

  it('localizes page chrome for zh-Hant', () => {
    const page = buildVideosPage('zh-Hant');
    expect(page.querySelector('.site-section-heading')?.textContent).toBe('影片庫');
    expect(page.querySelector('.videos-empty')?.textContent).toBe('沒有符合篩選條件的影片。');
    expect(page.querySelector('.videos-featured-eyebrow')?.textContent).toBe('從這裡開始');
    expect(visibleLegends(page)).toContain('難度');
    // First option is the default sort, which is the editorial ranking.
    expect(page.querySelector('input[value="featured"]')?.nextElementSibling?.textContent).toBe(
      '推薦',
    );
  });
});

describe('language switch', () => {
  it("opens on the visitor's language instead of a mixed list", () => {
    const root = mount();
    expect(pressedLanguages(root)).toEqual(['en']);
    browseAll(root);
    expect(gridCount(root)).toBe(ENGLISH.length);
    expect(gridCount(root)).toBeLessThan(VIDEOS.length);
  });

  it('is one click from the other shelf, and has no mixed option', () => {
    const root = mount();
    const options = [...root.querySelectorAll<HTMLButtonElement>('.videos-language-option')];
    expect(options.map((button) => button.dataset.value)).toEqual(['en', 'zh']);
    // Each language is named in its own script, whatever the page locale.
    expect(options.map((button) => button.textContent)).toEqual(['English', '中文']);
    languageOption(root, 'zh').click();
    expect(pressedLanguages(root)).toEqual(['zh']);
    expect(root.querySelector('.videos-featured-title')?.textContent).toBe(
      expectedFeatured(CHINESE).title,
    );
  });

  it('opens a Chinese-locale visitor on Chinese-language video', () => {
    const page = buildVideosPage('zh-Hant');
    expect(pressedLanguages(page)).toEqual(['zh']);
    expect(CHINESE.length).toBeGreaterThan(0);
    browseAll(page);
    expect(gridCount(page)).toBe(CHINESE.length);
  });

  // The guard that makes a default-on filter safe: no locale may land on the
  // empty state, which would read as a broken library rather than as a filter.
  it('never opens on an empty page for any supported locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const page = buildVideosPage(locale);
      expect(page.querySelectorAll('.videos-card').length, locale).toBeGreaterThan(0);
      expect(page.querySelector('.videos-empty')?.hasAttribute('hidden')).toBe(true);
    }
  });
});

describe('pickFeatured', () => {
  const base: VideoEntry = { ...MISTBOARD_FIXTURE, variant: 'xiangqi' };
  const opening: VideoEntry = { ...base, slug: 'opening', tags: ['openings'], level: 'intro' };
  const advancedBasics: VideoEntry = {
    ...base,
    slug: 'advanced-basics',
    tags: ['basics'],
    level: 'advanced',
  };
  const lesson: VideoEntry = {
    ...base,
    slug: 'lesson',
    tags: ['tactics', 'basics'],
    level: 'intro',
  };
  const laterLesson: VideoEntry = { ...base, slug: 'later', tags: ['basics'], level: 'intro' };
  const jieqiLesson: VideoEntry = {
    ...base,
    slug: 'jieqi-lesson',
    tags: ['basics'],
    level: 'intro',
    variant: 'jieqi',
  };

  it('skips a beginner lesson for another variant', () => {
    expect(pickFeatured([jieqiLesson, lesson])).toBe(lesson);
  });

  it('takes the first basics video at intro level in editorial order', () => {
    expect(pickFeatured([opening, advancedBasics, lesson, laterLesson])).toBe(lesson);
  });

  it('falls back to the first video when no beginner lesson exists', () => {
    expect(pickFeatured([opening, advancedBasics])).toBe(opening);
    expect(pickFeatured([])).toBeUndefined();
  });

  it('finds a lesson on every real shelf, mainland included', () => {
    for (const shelf of [ENGLISH, CHINESE, BILIBILI]) {
      expect(pickFeatured(shelf)).toBe(expectedFeatured(shelf));
    }
  });
});

describe('sticky topic tabs', () => {
  it("publishes the site nav's height for the tabs to stick under", () => {
    // Other parts of the shell observe sizes too; keep the callback per target.
    const callbacks = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly callback: () => void;
        constructor(callback: () => void) {
          this.callback = callback;
        }
        observe(target: Element) {
          callbacks.set(target, this.callback);
        }
        disconnect() {}
      },
    );
    try {
      const root = mount();
      const nav = el<HTMLElement>(root, '.site-nav');
      const notify = callbacks.get(nav);
      expect(notify).toBeDefined();
      Object.defineProperty(nav, 'offsetHeight', { configurable: true, value: 69 });
      notify?.();
      expect(root.style.getPropertyValue('--videos-nav-h')).toBe('69px');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('sortVideos', () => {
  it('leaves the editorial order alone under `featured`', () => {
    expect(sortVideos(VIDEOS, 'featured')).toEqual([...VIDEOS]);
    // A copy, not the array itself: callers sort and slice the result freely.
    expect(sortVideos(VIDEOS, 'featured')).not.toBe(VIDEOS);
  });

  // The point of ranking by array order rather than by a score is that a
  // filtered view stays ranked. Sorting a subset must not reshuffle it into
  // whatever order the filter happened to produce.
  it('keeps a filtered subset in catalogue order', () => {
    const english = VIDEOS.filter((video) => video.language === 'en');
    expect(sortVideos(english, 'featured')).toEqual(english);
    expect(english.length).toBeGreaterThan(1);
  });

  // Guards a specific regression: if someone re-sorts videos-data.ts by
  // addedAt, or reverts the default sort, `featured` silently becomes `newest`
  // and the curation is gone with no test failing. These differ today, and the
  // catalogue is ranked, so they should keep differing.
  it('is a real ranking, not the curation date in disguise', () => {
    expect(sortVideos(VIDEOS, 'featured')).not.toEqual(sortVideos(VIDEOS, 'newest'));
  });

  it('orders by length in both directions', () => {
    const longest = sortVideos(VIDEOS, 'longest').map((v) => v.durationMinutes ?? 0);
    const shortest = sortVideos(VIDEOS, 'shortest').map((v) => v.durationMinutes ?? 0);
    expect(longest).toEqual([...longest].sort((a, b) => b - a));
    expect(shortest).toEqual([...shortest].sort((a, b) => a - b));
  });
});

describe('filterVideos', () => {
  it('treats selected topics as OR and trims the query', () => {
    const filters: VideoFilters = {
      ...noFilter('  '),
      tags: new Set<VideoTag>(['openings', 'endgames']),
    };
    const matches = filterVideos(VIDEOS, filters);
    const expected = VIDEOS.filter((v) =>
      v.tags.some((tag) => tag === 'openings' || tag === 'endgames'),
    );
    expect(matches).toEqual(expected);
  });

  it('intersects tag, level, variant, source, and language selections', () => {
    const pool: readonly VideoEntry[] = [...VIDEOS, MISTBOARD_FIXTURE];
    const filters: VideoFilters = {
      tags: new Set<VideoTag>(['basics']),
      levels: new Set<VideoLevel>(['intro']),
      variants: new Set<VideoVariant>(['fog']),
      sources: new Set(['mistboard']),
      languages: new Set<VideoLanguage>(['en']),
      query: '',
    };
    expect(filterVideos(pool, filters)).toEqual([MISTBOARD_FIXTURE]);
  });

  it('treats selected languages as OR', () => {
    // Selecting every language is the same list as selecting none.
    const all = filterVideos(VIDEOS, {
      ...noFilter(),
      languages: new Set<VideoLanguage>(VIDEO_LANGUAGES),
    });
    expect(all).toEqual(VIDEOS);

    const chinese = filterVideos(VIDEOS, {
      ...noFilter(),
      languages: new Set<VideoLanguage>(['zh']),
    });
    expect(chinese.length).toBeGreaterThan(0);
    expect(chinese).toEqual(VIDEOS.filter((v) => v.language === 'zh'));
  });
});

it('shows page-script names in video cards while preserving the verbatim catalog', () => {
  const catalogEntry = VIDEOS.find((v) => v.source === 'youtube' && v.language === 'zh')!;
  expect(catalogEntry).toBeDefined();
  const video: VideoEntry = { ...catalogEntry, title: '楊官璘名局', author: '楊官璘' };
  const before = JSON.stringify(VIDEOS);
  const hans = buildVideoCard(video, 'zh-Hans');
  const hant = buildVideoCard(video, 'zh-Hant');
  expect(hans.querySelector('.videos-card-title')?.textContent).toContain('杨官璘');
  expect(hans.querySelector('.videos-card-meta')?.textContent).toContain('杨官璘');
  expect(hant.querySelector('.videos-card-title')?.textContent).toContain('楊官璘');
  expect(hant.querySelector('.videos-card-meta')?.textContent).toContain('楊官璘');
  expect(videoDisplayCopy(video, 'en')).toEqual({ title: video.title, author: video.author });
  const fixture = { title: '党斐对于幼华、孙勇征', author: '杨官璘' };
  expect(videoDisplayCopy(fixture, 'zh-Hant')).toEqual({
    title: '党斐对于幼華、孫勇征',
    author: '楊官璘',
  });
  expect(JSON.stringify(VIDEOS)).toBe(before);
  const filters: VideoFilters = {
    query: '杨官璘',
    tags: new Set(),
    levels: new Set(),
    variants: new Set(),
    sources: new Set(),
    languages: new Set(),
  };
  expect(filterVideos([...VIDEOS, video], filters)).toContain(video);
  expect(hans.querySelector('a')?.getAttribute('href')).toBe(videoWatchUrl(video));
});
