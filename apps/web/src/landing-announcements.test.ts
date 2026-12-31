import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localizeAnnouncement } from './announcement-i18n.js';
import {
  type Announcement,
  type AnnouncementKind,
  announcementSlug,
  announcements,
} from './announcements.js';
import { localizedArticleHref } from './article-i18n.js';
import { loadArticleI18n } from './article-i18n-runtime.js';
import { articleGoesLiveAt } from './articles/publish-time.js';
import { articles } from './articles-data.js';
import { localizedHref } from './i18n/locale.js';
import { buildLandingAnnouncements } from './landing-announcements.js';
import { newsDiscMarkForKind, newsDiscSvg } from './news-disc.js';
import { buildNewsPage } from './news-page.js';
import {
  rulesHrefPublicSurfaceEnabled,
  variantPublicSurfaceEnabled,
} from './variant-public-surfaces.js';
import { leaderboardVariants } from './variants.js';

// Article renders below call the zh dictionaries synchronously; the page
// mounts await this load before they render (#1352).
await loadArticleI18n('zh-Hans');

/** Where an entry's homepage row leads: its own place on /feed, or straight to
 *  what it announces when the entry says so (#1058). */
const railHref = (entry: Announcement, locale: 'en' | 'zh-Hant' = 'en') =>
  entry.rowLinksToHref && entry.href
    ? localizedHref(entry.href, locale)
    : `/feed#${announcementSlug(entry)}`;

const newestFirst = () =>
  [...announcements()]
    .filter((entry) => rulesHrefPublicSurfaceEnabled(entry.href))
    .sort((a, b) => b.date.localeCompare(a.date));

describe('landing announcements', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  // A dated entry goes live on its own, so the newest row changes with no commit.
  // Two tests here took the newest row for a /feed one and went red on
  // 2026-12-26 at 08:00, when an entry that links straight to /play went live.
  it('links every row where its entry says, on the day each entry goes live', () => {
    vi.stubEnv('DEV', false);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2100-01-01T00:00:00Z'));
    const dates = [...new Set(newestFirst().map((entry) => entry.date))].slice(0, 12);
    let direct = 0;
    for (const date of dates) {
      vi.setSystemTime(articleGoesLiveAt(date));
      expect(newestFirst()[0]?.date).toBe(date);
      for (const locale of ['en', 'zh-Hant'] as const) {
        const rows = [...buildLandingAnnouncements(locale).querySelectorAll('a.landing-news-link')];
        const expected = newestFirst().slice(0, rows.length);
        expect(rows.map((row) => row.getAttribute('href'))).toEqual(
          expected.map((entry) => railHref(entry, locale)),
        );
        direct += expected.filter((entry) => entry.rowLinksToHref).length;
      }
    }
    // The case that broke is among the days walked.
    expect(direct).toBeGreaterThan(0);
  });

  it('shows current launch announcements without old variant env flags', () => {
    vi.stubEnv('DEV', false);

    const panel = buildLandingAnnouncements();
    const hrefs = [...panel.querySelectorAll<HTMLAnchorElement>('a.landing-news-link')].map((row) =>
      row.getAttribute('href'),
    );

    // Xiangqi pivot: the News rail is gated by variantPublicSurfaceEnabled. The
    // retired variants are gone from public surfaces; the elevated Chinese-chess-family launches (dark-xiangqi,
    // banqi) now surface. The rail shows the newest MAX_FEED_ROWS entries.
    // Derived from the announcement data rather than pinned to specific posts:
    // this asserts the gating and ordering behaviour, and does not need editing
    // every time a new announcement ships.
    // Rows link to their own entry on /feed now, so this compares anchors
    // rather than feature hrefs; the assertion is still gating and ordering.
    const expected = newestFirst().slice(0, hrefs.length);
    expect(hrefs).toEqual(expected.map((entry) => railHref(entry)));
  });

  it('links the Play Brian row straight to /correspondence, not /feed (#1058)', () => {
    vi.stubEnv('DEV', false);
    const entry = announcements().find((item) => item.headline.startsWith('Play a correspondence'));
    expect(entry?.rowLinksToHref).toBe(true);
    const panel = buildLandingAnnouncements();
    const rows = [...panel.querySelectorAll<HTMLAnchorElement>('a.landing-news-link')];
    const row = rows.find((link) => link.textContent?.includes('Brian H. Liou'));
    if (row) {
      expect(row.getAttribute('href')).toBe('/correspondence');
      expect(row.dataset.directLink).toBe('');
    }
    for (const other of rows.filter((link) => link.dataset.directLink === undefined)) {
      expect(other.getAttribute('href')).toMatch(/^\/feed#/);
    }
  });

  it('uses the same variant flag for the homepage News rail and /feed archive', () => {
    vi.stubEnv('DEV', false);

    expect(variantPublicSurfaceEnabled('mahjong')).toBe(false);

    const landing = buildLandingAnnouncements();
    const news = buildNewsPage();

    for (const hidden of ['Reveal Chess', 'Kriegspiel', 'Luzhanqi', 'Draft960']) {
      expect(landing.textContent).not.toContain(hidden);
      expect(news.textContent).not.toContain(hidden);
    }
  });

  // Brian, 2026-10-02: the launch entry points at the board. It was written
  // while the rules page was held back; the page is public now and the entry
  // keeps the play link.
  it('keeps the Crazyhouse Xiangqi launch on /feed, linking to play', () => {
    vi.stubEnv('DEV', true);
    const entry = announcements().find((e) => e.headline === 'Crazyhouse Xiangqi has launched.');
    expect(entry?.href).toBe('/?play=computer&gameSpecId=crazyhouse-xiangqi');
    expect(rulesHrefPublicSurfaceEnabled('/rules/crazyhouse-xiangqi')).toBe(true);

    // The index shows the two newest months; the entry is read on its own month's page.
    const news = buildNewsPage(undefined, '2026-10');
    expect(news.textContent).toContain('Crazyhouse Xiangqi has launched.');
    const links = [...news.querySelectorAll<HTMLAnchorElement>('a')].map((a) =>
      a.getAttribute('href'),
    );
    expect(links).toContain('/?play=computer&gameSpecId=crazyhouse-xiangqi');
    expect(links).not.toContain('/rules/crazyhouse-xiangqi');
  });

  it('retires the Drop Mini Xiangqi launch announcement from the homepage News rail', () => {
    // Xiangqi pivot: drop-mini's public surface is off (variantPublicSurfaceEnabled
    // = false), so its launch row no longer shows on the homepage News rail (the
    // /rules/drop-mini-xiangqi page stays reachable by direct URL).
    vi.stubEnv('DEV', false);

    const panel = buildLandingAnnouncements();
    const row = [...panel.querySelectorAll<HTMLAnchorElement>('a.landing-news-link')].find((r) =>
      r.textContent?.includes('Drop Mini Xiangqi'),
    );

    expect(row).toBeUndefined();
  });

  it('keeps older launch items in the full announcements history', () => {
    const hrefs = new Set(announcements().map((entry) => entry.href));

    expect(hrefs).toContain('/forum');
    expect(hrefs).toContain('/rules/banqi');
    expect(hrefs).toContain('/rules/jieqi');
    expect(hrefs).toContain('/?play=computer');
  });

  it('reaches the archive from a linked header, the way Top studies does', () => {
    const panel = buildLandingAnnouncements();
    const top = panel.querySelector<HTMLAnchorElement>('a.site-box-top');

    // The affordance used to be a terminal ☆ row at the bottom of the timeline,
    // which the reader had to scroll to reach once the box overflowed.
    expect(top?.getAttribute('href')).toBe('/feed');
    expect(top?.querySelector('.site-box-more')?.textContent).toBe('More »');
    expect(panel.querySelector('.landing-news-all-updates')).toBeNull();
  });

  it('renders more rows than the box shows, and scrolls the rest', () => {
    const panel = buildLandingAnnouncements();
    const rows = panel.querySelectorAll('.landing-news-update[data-announcement-kind]');
    const visible = [
      ...panel.querySelectorAll<HTMLElement>(
        '.landing-news-update[data-announcement-kind] .landing-news-headline',
      ),
    ];

    // The box's height comes from the band beside it, so the cap is only there
    // to bound the DOM: it has to clear what any plausible box height shows.
    expect(rows.length).toBeGreaterThan(6);
    expect(visible).toHaveLength(rows.length);
  });

  it('makes each row one link to its own entry on the feed, the date its timeline mark', () => {
    // One target per row (list-row hover grammar): the date and the headline
    // were separate anchors to the same place, with two different hovers.
    const panel = buildLandingAnnouncements();
    const rows = [
      ...panel.querySelectorAll<HTMLElement>('.landing-news-update[data-announcement-kind]'),
    ];

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.tagName).toBe('A');
      expect(row.classList.contains('hover-row')).toBe(true);
      expect(row.querySelector('a')).toBeNull();

      const date = row.querySelector<HTMLElement>('.landing-news-date');
      expect(date?.tagName).toBe('SPAN');
      const stamp = date?.querySelector('time')?.dateTime ?? '';
      expect(stamp).toMatch(/^2026-\d{2}-\d{2}$/);
      // The anchor starts with this row's own date, so a row cannot link to a
      // different row's entry. A rowLinksToHref entry goes to its page instead.
      if (row.dataset.directLink === undefined) {
        expect(row.getAttribute('href')).toMatch(/^\/feed#2026-\d{2}-\d{2}-[a-z0-9-]+$/);
        expect(row.getAttribute('href')).toContain(`/feed#${stamp}-`);
      }
      expect(date?.getAttribute('title')).toMatch(/2026/);
      expect(row.querySelector('.landing-news-headline')?.classList.contains('hover-title')).toBe(
        true,
      );
    }
  });

  it('names each row by its date and headline, not the clamped body', () => {
    const panel = buildLandingAnnouncements();
    const row = panel.querySelector<HTMLElement>('.landing-news-update[data-announcement-kind]');
    const named = [...(row?.querySelectorAll<HTMLElement>('.landing-news-content > *') ?? [])]
      .filter((el) => el.getAttribute('aria-hidden') !== 'true')
      .map((el) => el.className.split(' ')[0]);
    expect(named).toEqual(['landing-news-date', 'landing-news-headline']);
    expect(row?.getAttribute('aria-label')).toBeNull();
  });

  it('sends the row to the entry on /feed, not to the feature it announces', () => {
    // The row clamps its body to one line, so every row ends in an ellipsis. A
    // reader clicking a truncated headline is asking to read the rest; before
    // this, the headline jumped to /import (or wherever) and the only route to
    // the full text was the small uppercase date.
    const panel = buildLandingAnnouncements();
    const links = [...panel.querySelectorAll<HTMLAnchorElement>('a.landing-news-link')];

    expect(links).toHaveLength(
      panel.querySelectorAll('.landing-news-update[data-announcement-kind]').length,
    );
    for (const link of links.filter((row) => row.dataset.directLink === undefined)) {
      expect(link.getAttribute('href')).toMatch(/^\/feed#2026-\d{2}-\d{2}-[a-z0-9-]+$/);
    }
  });

  it('gives every announcement a unique, locale-stable anchor', () => {
    // Two entries share 2026-08-30, so the date alone cannot identify a row.
    // The slug comes from the English headline, so a link shared from a zh page
    // resolves on an en one.
    const slugs = announcements().map((entry) => announcementSlug(entry));
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const entry of announcements()) {
      expect(announcementSlug(entry)).toMatch(/^2026-\d{2}-\d{2}(-[a-z0-9-]+)?$/);
    }
  });

  it('/feed carries the anchor every rail row links to', () => {
    // The rail's target only works if the entry it names exists on the page.
    // These are built in two different modules from the same slug function, so
    // nothing but this test stops a rail link pointing at a missing anchor.
    const panel = buildLandingAnnouncements();
    const news = buildNewsPage();
    const ids = new Set(
      [...news.querySelectorAll<HTMLElement>('.news-page-entry')].map((entry) => entry.id),
    );

    const targets = [...panel.querySelectorAll<HTMLAnchorElement>('a.landing-news-link')]
      .filter((link) => link.dataset.directLink === undefined)
      .map((link) => link.getAttribute('href')?.split('#')[1] ?? '');
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      expect(ids, `rail links to #${target}, which /feed does not render`).toContain(target);
    }
  });

  it('keeps English announcement copy free of Han script', () => {
    for (const entry of announcements()) {
      expect(`${entry.headline} ${entry.body ?? ''}`).not.toMatch(/\p{Script=Han}/u);
    }
  });

  it('marks feed rows by supported post type and renders disc markers', () => {
    const firstRow = buildLandingAnnouncements().querySelector<HTMLElement>('.landing-news-update');
    const marker = firstRow?.querySelector<HTMLElement>('.landing-news-marker');

    // The invariant is that the marker agrees with the row's own kind and
    // renders that kind's mark, whatever the newest announcement happens to be.
    const kind = firstRow?.dataset.announcementKind;
    expect(kind).toBeTruthy();
    expect(marker?.dataset.announcementKind).toBe(kind);
    // Resolved through the same mapping the view uses, rather than assuming the
    // mark is named after the kind, so the assertion survives a remap.
    const mark = newsDiscMarkForKind(kind as AnnouncementKind);
    const disc = marker?.querySelector<SVGSVGElement>('svg.landing-news-disc');
    expect(disc?.dataset.mark).toBe(mark);
    expect(disc?.classList.contains(`landing-news-disc-${mark}`)).toBe(true);
    // The drawing carries its own outline and fills, so the marker needs no
    // icon font or currentColor to render: nothing in it is a ui-icon.
    expect(marker?.querySelector('svg.ui-icon')).toBeNull();
  });

  it('ends the timeline on an archive disc that links to /feed', () => {
    const box = buildLandingAnnouncements();
    const rows = box.querySelectorAll<HTMLElement>('.landing-news-update');
    const last = rows[rows.length - 1];
    expect(last?.classList.contains('landing-news-more')).toBe(true);
    expect(last?.tagName).toBe('A');
    expect((last as HTMLAnchorElement).getAttribute('href')).toBe('/feed');
    expect(last?.querySelector('svg.landing-news-disc-more')).not.toBeNull();
    // The archive row is not an announcement: it carries no kind.
    expect(last?.dataset.announcementKind).toBeUndefined();
  });

  it('gives every announcement kind its own drawing', () => {
    const kinds: AnnouncementKind[] = ['release', 'update', 'article', 'status'];
    const marks = kinds.map((kind) => newsDiscMarkForKind(kind));
    expect(new Set(marks).size).toBe(kinds.length);
    const drawings = kinds.map((kind) => newsDiscSvg(kind).replace(/^<svg[^>]*>/, ''));
    expect(new Set(drawings).size).toBe(kinds.length);
  });

  it('localizes the News rail and feed chrome', () => {
    vi.stubEnv('DEV', false);

    const landing = buildLandingAnnouncements('zh-Hant');
    const firstRow = landing.querySelector<HTMLAnchorElement>('a.landing-news-link');
    const more = landing.querySelector<HTMLElement>('.site-box-more');
    const news = buildNewsPage('zh-Hant');

    // A row targets its own entry on /feed, so the expectation is the LOCALIZED
    // feed path plus the anchor. The anchor itself is not localized: it is
    // slugged from the English headline so one link resolves in every locale.
    const newestRailEntry = newestFirst()[0];
    // /feed is not a locale-prefixed content path (localizedHref leaves it
    // alone), and the anchor is slugged from English, so a /feed target is
    // identical in every locale. Only the row's TEXT is translated. A row that
    // links straight to its page goes to the page in the reader's language.
    const newestHref = newestRailEntry ? railHref(newestRailEntry, 'zh-Hant') : undefined;
    // The CTA on /feed itself still points at the feature, and IS localized
    // when it targets a translated article. That link is the reason the rail
    // can stop carrying one: the reader meets it with the full entry in view.
    const articleSlug = /^\/(?:blog|rules)\/([a-z0-9-]+)$/.exec(newestRailEntry?.href ?? '')?.[1];
    const article = articleSlug ? articles.find((a) => a.slug === articleSlug) : undefined;
    const newestFeatureHref = article
      ? localizedArticleHref(article, 'zh-Hant')
      : newestRailEntry
        ? localizedHref(newestRailEntry.href ?? '', 'zh-Hant')
        : undefined;

    expect(landing.getAttribute('aria-label')).toBe('新聞');
    expect(firstRow?.getAttribute('href')).toBe(newestHref);
    expect(more?.textContent).toBe('更多 »');
    expect(news.querySelector('.site-section-heading')?.textContent).toBe('Mistboard 更新');
    expect(news.querySelector('.news-page-intro')?.textContent).toBe(
      'Mistboard 的發布、狀態更新和公告。 訂閱 RSS',
    );
    expect(news.querySelector<HTMLAnchorElement>('.news-page-subscribe')?.href).toContain(
      '/feed.xml',
    );
    expect(news.querySelector<HTMLAnchorElement>('.news-page-link')?.getAttribute('href')).toBe(
      newestFeatureHref,
    );
    // The row is the one target, so nothing in it sends a reader somewhere
    // other than the update they clicked.
    expect(firstRow?.querySelectorAll('a')).toHaveLength(0);
    // Authored announcement copy (headline, body, CTA label) is translated by
    // announcement-i18n.ts, not the catalog, so the whole entry renders in zh.
    const newest = [...announcements()].sort((a, b) => b.date.localeCompare(a.date))[0];
    const localized = localizeAnnouncement(newest, 'zh-Hant');
    // An englishOnly entry keeps its English copy in every locale by design.
    if (newest?.englishOnly) expect(localized.headline).toBe(newest.headline);
    else expect(localized.headline).not.toBe(newest?.headline);
    const newestTranslated = [...announcements()]
      .filter((entry) => !entry.englishOnly)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    expect(localizeAnnouncement(newestTranslated, 'zh-Hant').headline).not.toBe(
      newestTranslated?.headline,
    );
    expect(news.querySelector('.news-page-link')?.textContent).toBe(localized.cta);
    expect(news.querySelector('.news-page-headline')?.textContent).toBe(localized.headline);
  });

  it('has a rules announcement for every launched leaderboard variant', () => {
    const announcementHrefs = new Set(announcements().map((entry) => entry.href));
    const readerFacingRuleSlugs: Record<string, string> = {
      'dark-chess': 'fog-chess',
      'dark-xiangqi': 'fog-xiangqi',
      // The rules page names its 32-tile set.
      'xiangqi-mahjong': 'xiangqi-mahjong-32',
    };

    for (const variant of leaderboardVariants) {
      // An unlisted variant (atomic xiangqi, during its rules rework) has no
      // public surface, News included, so there is nothing to require.
      if (!variantPublicSurfaceEnabled(variant.gameSpecId)) continue;
      const slug = readerFacingRuleSlugs[variant.gameSpecId] ?? variant.gameSpecId;
      // A launch may announce the rules page or the board. The board is the
      // only choice while a rules page is held back (a /rules link to an
      // unlisted page is filtered off News), and Crazyhouse Xiangqi's launch
      // keeps its play link now that its page is public (Brian, 2026-10-02).
      const rules = `/rules/${slug}`;
      const play = `/?play=computer&gameSpecId=${variant.gameSpecId}`;
      const accepted = rulesHrefPublicSurfaceEnabled(rules) ? [rules, play] : [play];
      expect(
        accepted.some((href) => announcementHrefs.has(href)),
        `${variant.gameSpecId}: no launch announcement linking ${accepted.join(' or ')}`,
      ).toBe(true);
    }
  });
});

// The rail used to be one line on the list, inset a fixed 16px from its top.
// Each marker is centred on a row taller than the disc, so the first disc sat
// below the inset and a stub of rail showed above it (Brian, 2026-10-28). The
// rail is drawn per row from the marker's centre, so it cannot run past the
// first or last disc whatever the drawing or the row height. happy-dom has no
// layout, so this pins the stylesheet's shape; the pixel check was a browser
// measurement on the branch.
describe('News rail geometry', () => {
  const css = readFileSync('src/landing-announcements.css', 'utf8');
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Every block whose selector list ends in this selector, joined.
    return [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
      .map((match) => match[1])
      .join('\n');
  };

  it('draws no list-wide rail with a fixed inset', () => {
    expect(css).not.toMatch(/\.landing-news-updates::(?:before|after)/);
  });

  it('runs the rail from the first marker centre to the last, row by row', () => {
    // A row's marker is centred in it, so 50% of the row is the marker centre.
    const up = rule('.landing-news-update:not(:first-child)::before');
    expect(up).toMatch(/bottom: 50%;/);
    expect(up).toMatch(
      /top: calc\(2 \* var\(--landing-feed-row-pad\) - var\(--landing-feed-row-gap\)\);/,
    );
    const down = rule('.landing-news-update:not(:last-child)::after');
    expect(down).toMatch(/top: 50%;/);
    expect(down).toMatch(/bottom: 0;/);
    // The gap the upward half crosses is the margin between row boxes: the row
    // gap less both rows' hover padding, the same sum the upward half spans.
    expect(rule('.landing-news-update')).toMatch(
      /margin-top: calc\(var\(--landing-feed-row-gap\) - 2 \* var\(--landing-feed-row-pad\)\);/,
    );
    expect(rule('.landing-news-update')).toMatch(/position: relative;/);
    // The marker stays centred in its row, which the 50% anchors rely on.
    expect(rule('.landing-news-marker')).toMatch(/align-self: center;/);
  });
});
