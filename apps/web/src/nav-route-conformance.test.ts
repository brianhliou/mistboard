import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { isPlayIndexPath, playPageFromPath } from '@mistboard/game/play-pages';
import { renamedPlayerTeamKey } from '@mistboard/game/player-teams';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analysisVariantFromPath } from './analysis-catalog.js';
import { allAnnouncements } from './announcements.js';
import { contentLanguageIndexForSlug } from './articles/content-language-index.js';
import { editorVariantFromPath } from './editor/editor-catalog.js';
import { localizedHref, SUPPORTED_LOCALES } from './i18n/locale.js';
import type { NavItem } from './nav-items.js';

// Read the actual client table without booting main.ts (analytics, sockets and
// page mounts). Do not strip locale prefixes: only explicitly routed Chinese
// URLs work. A route-shape check complements announcement-links.test.ts, which
// verifies the existence and publication state of individual articles.
const source = readFileSync(resolve(__dirname, 'main.ts'), 'utf8');
// Top-level route declarations use `const name = expression;`. Like the
// server-policy parity test, fail loudly if main.ts adopts another shape.
const declarations = [...source.matchAll(/^const (\w+) =\s+([\s\S]*?);$/gm)].map((match) => ({
  name: match[1]!,
  expression: match[2]!,
}));
const routeExpressions = declarations
  .filter(({ name }) => name.startsWith('wants'))
  // These pages require an explicit dev/build gate and have no public nav.
  .filter(({ expression }) => !/import\.meta\.env\.DEV|coordinateTrainerEnabled/.test(expression))
  .map(({ expression }) => expression);
const literals = new Set(
  routeExpressions.flatMap((expression) =>
    // #1314: zh-prefixed sections compare a prefix-stripped copy (playersPath, broadcastPath).
    [...expression.matchAll(/(?:\bpath|[a-z]Path) === '(\/[^']*)'/g)].map((match) => match[1]!),
  ),
);
// The final homepage branch is not a wants* declaration.
for (const match of source.matchAll(/else if \((path === '[^\n]+)\) \{/g)) {
  for (const literal of match[1]!.matchAll(/path === '(\/[^']*)'/g)) literals.add(literal[1]!);
}
const inlinePatterns = declarations.flatMap(({ expression }) =>
  [
    ...expression.matchAll(/\/(\^.*?)\/\.exec\((?:path|[a-z]+Path)\)/g),
    ...expression.matchAll(/path\.match\(\/(.*?)\/\)/g),
  ].map((match) => new RegExp(match[1]!)),
);
const prefixes = declarations.flatMap(({ expression }) =>
  [...expression.matchAll(/path\.startsWith\('(\/[^']*)'\)/g)].map((match) => match[1]!),
);

// main.ts keeps these parsers local. Compile their real bodies, and require a
// table binding AND a dispatch branch so an orphaned helper cannot bless a URL.
const parserNames = [
  ['articleSlugFromPath', 'articleSlug'],
  ['articleIndexViewFromPath', 'wantsArticlesIndex'],
  ['puzzleIdFromPath', 'wantsPuzzles'],
  // #1314: the tour parser reads the path with its zh prefix stripped.
  ['xiangqiBroadcastTourSlugFromPath', 'xiangqiBroadcastTourSlug', 'broadcastPath'],
];
const parsers = parserNames.map(([name, dispatch, argument = 'path']) => {
  const binding = declarations.find(({ expression }) => expression === `${name}(${argument})`);
  expect(binding, `${name} must be bound in main.ts`).toBeDefined();
  expect(source).toContain(`else if (${dispatch})`);
  const fn = new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm').exec(source)?.[0];
  expect(fn, `${name} must exist in main.ts`).toBeDefined();
  const js = stripTypeScriptTypes(fn!);
  // A parser may call a module import; hand the real one in by name (#1332:
  // the article parser asks which slugs are a content language's list page).
  return new Function('contentLanguageIndexForSlug', `${js}; return ${name};`)(
    contentLanguageIndexForSlug,
  ) as (path: string) => unknown;
});
for (const call of [
  'analysisVariantFromPath(path)',
  'editorVariantFromPath(path)',
  'playPageFromPath(path)',
  'isPlayIndexPath(path)',
]) {
  expect(
    declarations.some(({ expression }) => expression.split(' || ').includes(call)),
    call,
  ).toBe(true);
}

// #1314: main.ts strips the zh prefix for some sections into a copy
// (`const playersPath = /^\/zh-han[st](...)$/.exec(path)?.[1] ?? path;`) and
// routes on that copy. Apply the same strips so a zh URL is judged as main.ts sees it.
const prefixStrips = declarations
  .filter(({ name }) => /[a-z]Path$/.test(name))
  .flatMap(({ expression }) => {
    const match = /^\/(\^.*?)\/\.exec\( ?path,? ?\)\?\.\[1\] \?\? path$/.exec(
      expression.replace(/\s+/g, ' ').trim(),
    );
    return match ? [new RegExp(match[1]!)] : [];
  });
expect(prefixStrips.length).toBeGreaterThanOrEqual(2);

function isCanonicalDestination(href: string): boolean {
  const url = new URL(href, 'https://mistboard.com');
  if (url.origin !== 'https://mistboard.com') return false;
  const rawPath = url.pathname.replace(/\/+$/, '') || '/';
  const stripped = prefixStrips.map((strip) => strip.exec(rawPath)?.[1]).find(Boolean);
  const path = stripped ?? rawPath;
  // Accepted for old bookmarks, but new links must use the destination itself.
  if (
    /^\/(?:zh-hans\/|zh-hant\/)?(?:leaderboard|news|challenges)$/.test(path) ||
    /^\/historical-xiangqi(?:\/games)?$/.test(path) ||
    renamedPlayerTeamKey(/^\/players\/teams\/([^/]+)$/.exec(path)?.[1] ?? '') !== null ||
    path === '/metrics' ||
    path === '/readouts' ||
    url.searchParams.has('page')
  )
    return false;
  return (
    literals.has(path) ||
    inlinePatterns.some((pattern) => pattern.test(path)) ||
    prefixes.some((prefix) => path.startsWith(prefix) && path.length > prefix.length) ||
    parsers.some((parse) => parse(path) !== null) ||
    analysisVariantFromPath(path) !== null ||
    editorVariantFromPath(path) !== null ||
    playPageFromPath(path) !== null ||
    isPlayIndexPath(path)
  );
}

afterEach(() => {
  vi.doUnmock('./streamers-data.js');
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe('navigation and news route conformance', () => {
  it.each([false, true])(
    'routes every nav list, with optional links enabled=%s',
    async (enabled) => {
      vi.resetModules();
      vi.stubEnv('VITE_SHOW_ENGINE_LAB_NAV', enabled ? 'true' : 'false');
      vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
      vi.doMock('./streamers-data.js', () => ({
        STREAMERS: enabled ? [{ name: 'Streamer' }] : [],
      }));
      const nav = await import('./nav-items.js');
      // Discover every list/single-item export, including future lists. Constants
      // (e.g. the unused Discord invite) are not rendered nav destinations.
      const items = Object.values(nav)
        .filter((value) => typeof value === 'function')
        .flatMap((build) => {
          const result = build({ admin: true });
          const entries = Array.isArray(result) ? result : [result];
          return entries.flatMap((entry) =>
            'items' in entry ? entry.items : [entry],
          ) as NavItem[];
        });
      expect(items.length).toBeGreaterThan(50);
      expect(items.some((item) => item.href === '/streamer')).toBe(enabled);
      expect(items.some((item) => item.href === '/accounts')).toBe(true);
      const invalid = items
        .filter((item) => !item.external)
        .flatMap((item) =>
          SUPPORTED_LOCALES.map((locale) => localizedHref(item.href, locale)).filter(
            (href) => !isCanonicalDestination(href),
          ),
        );
      expect([...new Set(invalid)]).toEqual([]);
    },
  );

  it('routes every news destination in every supported locale, including scheduled entries', () => {
    const invalid = allAnnouncements().flatMap((entry) =>
      entry.href
        ? SUPPORTED_LOCALES.map((locale) => localizedHref(entry.href!, locale))
            .filter((href) => !isCanonicalDestination(href))
            .map((href) => `${entry.date}: ${href}`)
        : [],
    );
    expect(invalid).toEqual([]);
  });

  it.each([
    '/play/chess',
    '/zh-hans/play/dark-chess',
    '/leaderboard?variant=xiangqi',
    '/news',
    '/zh-hans/challenges',
    '/historical-xiangqi/games',
    '/learn',
    '/lab',
    '/missing',
    '/zh-hans/missing',
    '/zh-hans/player',
    '/zh-hant/puzzles',
    '/analysis/unknown',
    '/editor/unknown',
    '/?page=play',
  ])('rejects redirect aliases and missing routes: %s', (href) => {
    expect(isCanonicalDestination(href)).toBe(false);
  });

  it.each([
    '/?play=computer&gameSpecId=jieqi',
    '/puzzles?mode=streak',
    '/zh-hans',
    '/zh-hant/rules/xiangqi',
    '/zh-hans/blog/pikafish',
    '/zh-hant/study/Ab12cd',
    '/player',
    '/player/rating-stats',
    '/learn/xiangqi',
    '/broadcast/xiangqi/2026-league-qualifier',
  ])('accepts canonical localized and query destinations: %s', (href) => {
    expect(isCanonicalDestination(href)).toBe(true);
  });
});
