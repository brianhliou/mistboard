#!/usr/bin/env node
// mobile-audit.mjs: mechanical phone-layout check over the site's top page
// templates, with a per-page report.
//
// Where mobile-loop.mjs takes screenshots for a person to read, this asserts
// rules (scripts/lib/mobile-audit-rules.mjs): no sideways page scroll, nothing
// off-screen, tap targets >= 40px, form fields >= 16px (iOS zoom), and on board
// pages whether the board and the previous/next move arrows fit in one screen.
//
// It only reads pages (GETs, no clicks that write), so the prod default is
// safe; analytics is blocked and DNT set so audit loads never reach PostHog's
// mobile numbers.
//
// Usage:
//   npm run mobile:audit                                  # prod, iPhone 13 + Galaxy S8
//   npm run mobile:audit -- --base http://127.0.0.1:3360  # a local pair
//   npm run mobile:audit -- --only broadcast-board,analysis-jieqi
//   npm run mobile:audit -- --device iphone --shots       # + one viewport shot per page
//   npm run mobile:audit -- --list                        # the page list
//   npm run mobile:audit -- --strict                      # exit 1 on any fail
//   npm run mobile:audit -- --path study=/study/abc       # a page's URL on a local pair
//   npm run mobile:audit -- --device iphone --sheet       # every screen on one page
//   npm run mobile:audit -- --device iphone --sheet --notes notes.json
//   npm run mobile:audit -- --base http://127.0.0.1:3360 --before https://mistboard.com \
//     --device iphone,desktop --sheet --only home,forum   # before/after pairs
//
// --before loads the same paths on a second build (main, usually prod) and
// pairs each screen with its baseline on the sheet, changed screens first.
// An unchanged screen with no fail or warn gets no card, only its name in one
// "Unchanged, not shown" line; an unchanged one with findings shows its after
// shot alone. --show-unchanged restores a full pair for every screen.
// "desktop" is a 1280x720 Chromium window, "laptop" 1440x900 and "desktop-hd"
// 1920x1080 (a 4K monitor at 200%); the phone rules judge none of them.
//
// Output: tmp/mobile-audit/<stamp>/report.md and report.json (+ shots/).
// --sheet takes full-page shots (capped at three screens) and writes
// sheet.html beside them: every page in one view, fold marked, findings under
// each, plus any reviewer notes ({ "<page>": "text" }). Publish the stamp
// directory as one artifact and republish it after the next run.
// Not wired into CI or the release gate (2026-10-14): the first run is a
// backlog, not a baseline. Page list ranked by PostHog mobile pageviews,
// 30 days to 2026-10-14 (docs-private/mobile-audit-2026-10.md).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { devices, webkit } from '@playwright/test';

import { resolveBaseUrl } from './lib/base-url.mjs';
import { launchChromium } from './lib/launch-browser.mjs';
import {
  INPUT_FONT_MIN,
  judgePage,
  measurePage,
  TAP_TARGET_MIN,
  TINY_TEXT_PX,
} from './lib/mobile-audit-rules.mjs';
import { layoutFingerprint, markUnchanged, renderSheet } from './lib/mobile-audit-sheet.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const DEVICES = {
  // Mobile p50 viewport on the site is 393px wide, p10 360px (PostHog, 30d).
  iphone: { name: 'iPhone 13 (WebKit)', engine: 'webkit', descriptor: devices['iPhone 13'] },
  android: { name: 'Galaxy S8 (Chromium)', engine: 'chromium', descriptor: devices['Galaxy S8'] },
  desktop: {
    name: 'Desktop 1280 (Chromium)',
    engine: 'chromium',
    descriptor: devices['Desktop Chrome'],
    phone: false,
  },
  // Bigger desktop windows (Brian, 2026-10-26: 1280x720 is smaller than what
  // he reads on): a 1440x900 laptop, and 1920x1080, which is also a 4K monitor
  // at 200% scaling. Same Chromium setup as `desktop`, phone rules off.
  laptop: desktopDevice('Laptop 1440x900 (Chromium)', 1440, 900),
  'desktop-hd': desktopDevice('Desktop 1920x1080 (Chromium)', 1920, 1080),
};

function desktopDevice(name, width, height) {
  return {
    name,
    engine: 'chromium',
    descriptor: {
      ...devices['Desktop Chrome'],
      viewport: { width, height },
      screen: { width: Math.max(width, 1920), height: Math.max(height, 1080) },
    },
    phone: false,
  };
}

const DEVICE_LIST = `${Object.keys(DEVICES).join(', ')}, all`;

// Finished games come from the live recent-games feed, so the list never
// points at a deleted room. A resolver returns a path or null (skip).
async function recentGame(base, predicate) {
  try {
    const res = await fetch(new URL('/api/games/recent', base));
    if (!res.ok) return null;
    const { games = [] } = await res.json();
    return games.find(predicate) ?? null;
  } catch {
    return null;
  }
}

// Ordered by mobile pageviews, 30 days to 2026-10-14. `board: true` turns on
// the board + move-arrows rule.
export const PAGES = [
  {
    name: 'room-finished',
    template: 'play/room',
    board: true,
    resolve: async (base) => {
      const g = await recentGame(base, (x) => x.plyCount >= 40);
      return g ? `/room/${g.roomId}` : null;
    },
  },
  { name: 'analysis-jieqi', template: 'analysis', board: true, path: '/analysis/jieqi' },
  { name: 'editor-jieqi', template: 'editor', board: true, path: '/editor/jieqi' },
  { name: 'home', template: 'home', path: '/' },
  { name: 'home-zh-hans', template: 'home', path: '/zh-hans/' },
  {
    name: 'review-jieqi',
    template: 'review',
    board: true,
    resolve: async (base) => {
      const g = await recentGame(base, (x) => x.variant === 'jieqi' && x.plyCount >= 40);
      return g ? `/jieqi/game/${g.roomId}` : null;
    },
  },
  { name: 'article-zh', template: 'article', path: '/zh-hans/blog/jieqi-platform' },
  { name: 'account', template: 'account', path: '/account' },
  { name: 'article-en', template: 'article', path: '/blog/pikafish' },
  { name: 'analysis-xiangqi', template: 'analysis', board: true, path: '/analysis/xiangqi' },
  { name: 'bot-page', template: 'bot', path: '/bot/pikafish' },
  { name: 'study', template: 'study', board: true, path: '/study/vx8oxfxi' },
  { name: 'puzzles', template: 'puzzles', board: true, path: '/puzzles' },
  { name: 'rules-zh-hant', template: 'rules', path: '/zh-hant/rules/banqi' },
  {
    name: 'broadcast-board',
    template: 'broadcast',
    board: true,
    path: '/broadcast/xiangqi/board/2026-asian-individual-men-2026-asian-individual-men-r01-r01t01',
  },
  {
    name: 'broadcast-event',
    template: 'broadcast',
    path: '/broadcast/xiangqi/2026-asian-individual-men',
  },
  { name: 'rules-en', template: 'rules', path: '/rules/jieqi' },
  {
    name: 'review-xiangqi',
    template: 'review',
    board: true,
    resolve: async (base) => {
      const g = await recentGame(base, (x) => x.variant === 'xiangqi' && x.plyCount >= 40);
      return g ? `/xiangqi/game/${g.roomId}` : null;
    },
  },
  { name: 'watch', template: 'watch', path: '/watch' },
  { name: 'feed', template: 'feed', path: '/feed' },
  { name: 'correspondence', template: 'correspondence', path: '/correspondence' },
  { name: 'games-search', template: 'games', path: '/games/search' },
  { name: 'play', template: 'play', path: '/play' },
  { name: 'play-game', template: 'play/room', path: '/play/jieqi', board: true },
  { name: 'blog-index', template: 'article', path: '/blog' },
  // Added 2026-10-17 for the one-page sheet: menu destinations with no rank
  // in the 10-14 pageview list.
  { name: 'bots', template: 'bot', path: '/bots' },
  { name: 'study-index', template: 'study', path: '/study' },
  { name: 'forum', template: 'forum', path: '/forum' },
  { name: 'leaderboard', template: 'leaderboard', path: '/leaderboard' },
  { name: 'learn', template: 'learn', path: '/learn/xiangqi' },
  { name: 'profile', template: 'profile', path: '/@/mistboard' },
];

export function parseArgs(argv) {
  const args = {
    base: undefined,
    only: null,
    devices: ['iphone', 'android'],
    shots: false,
    sheet: false,
    notes: null,
    before: null,
    showUnchanged: false,
    strict: false,
    list: false,
    concurrency: 3,
    settleMs: 2500,
    navWaitMs: 10_000,
    paths: new Map(),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === '--base') args.base = next();
    else if (a === '--only')
      args.only = new Set(
        next()
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    else if (a === '--device') {
      const v = next();
      args.devices = v === 'all' ? Object.keys(DEVICES) : v.split(',').map((s) => s.trim());
      for (const d of args.devices)
        if (!DEVICES[d]) throw new Error(`unknown device ${d} (${DEVICE_LIST})`);
    } else if (a === '--shots') args.shots = true;
    else if (a === '--sheet') {
      args.sheet = true;
      args.shots = true;
    } else if (a === '--notes') args.notes = next();
    else if (a === '--before') args.before = next();
    else if (a === '--show-unchanged') args.showUnchanged = true;
    else if (a === '--strict') args.strict = true;
    else if (a === '--list') args.list = true;
    else if (a === '--concurrency')
      args.concurrency = Math.max(1, Number.parseInt(next(), 10) || 1);
    else if (a === '--path') {
      // A local pair has no prod study slug and few long games in its recent
      // feed: point a page at a row that exists there (--path study=/study/abc).
      const v = next();
      const eq = v.indexOf('=');
      if (eq < 1 || !v.slice(eq + 1).startsWith('/'))
        throw new Error(`--path wants <page>=/path (got ${v})`);
      args.paths.set(v.slice(0, eq), v.slice(eq + 1));
    } else if (a === '--settle-ms') args.settleMs = Math.max(0, Number.parseInt(next(), 10) || 0);
    else if (a === '--help' || a === '-h') {
      console.log(readHelp());
      process.exit(0);
    } else throw new Error(`unknown argument ${a}`);
  }
  return args;
}

export function readHelp() {
  return [
    `npm run mobile:audit -- [--base URL] [--only a,b] [--device ${Object.keys(DEVICES).join('|')}|all]`,
    '                        [--shots] [--sheet [--notes file.json] [--before URL [--show-unchanged]]]',
    '                        [--strict] [--list]',
    '                        [--concurrency N] [--settle-ms MS]',
    '                        [--path <page>=/path ...]   (override a page URL, e.g. on a local pair)',
    '',
    'Pages:',
    ...PAGES.map(
      (p) =>
        `  ${p.name.padEnd(18)} ${p.template.padEnd(14)} ${p.path ?? '(resolved from /api/games/recent)'}`,
    ),
  ].join('\n');
}

const BOARD_NAV_SELECTOR =
  '.move-nav-bar__button, [aria-label="Next move"], [aria-label="Previous move"]';

// PostHog, direct or through a same-origin /ingest proxy.
const ANALYTICS_HOST = /posthog|\/ingest\//i;

async function auditPage(context, base, page, args, shotsDir, deviceKey, prefix = '') {
  const viewport = DEVICES[deviceKey].descriptor.viewport;
  const phone = DEVICES[deviceKey].phone !== false;
  const path = args.paths.get(page.name) ?? page.path ?? (await page.resolve(base));
  if (!path)
    return {
      page: page.name,
      template: page.template,
      device: deviceKey,
      skipped: 'no URL resolved',
    };
  const tab = await context.newPage();
  const url = new URL(path, base).toString();
  try {
    const res = await tab.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await tab.waitForLoadState('load', { timeout: 20_000 }).catch(() => {});
    await tab.waitForTimeout(args.settleMs);
    if (page.board) {
      // The move tree and its arrow bar mount after the game record loads,
      // seconds after `load` on a busy tab. Give them a bounded wait; a page
      // with no arrows (the editor) just times out and is judged as it is.
      await tab
        .waitForSelector(BOARD_NAV_SELECTOR, { state: 'visible', timeout: args.navWaitMs })
        .catch(() => {});
    }
    const status = res?.status() ?? 0;
    const measured = await tab.evaluate(measurePage, {
      tapMin: TAP_TARGET_MIN,
      inputFontMin: INPUT_FONT_MIN,
      tinyTextPx: TINY_TEXT_PX,
      deviceWidth: viewport.width,
      deviceHeight: viewport.height,
    });
    const judged = phone
      ? judgePage(measured, { boardPage: Boolean(page.board) })
      : { verdict: 'shot', findings: [] };
    let shot = null;
    let shotFile = null;
    let shotHeight = null;
    let layout = null;
    if (shotsDir && args.sheet) {
      // CSS pixels and JPEG keep a 30-page sheet a few MB; three screens is
      // enough to judge what follows the fold without a 20-screen article.
      shotFile = `${prefix}${deviceKey}-${page.name}.jpg`;
      shot = join(shotsDir, shotFile);
      shotHeight = Math.min(measured.docHeight ?? viewport.height, viewport.height * 3);
      // Content that mounts only near the viewport (finished-game boards, lazy
      // images) is blank in a full-page capture taken from the top. Walk the
      // captured range once, come back, and give the mounts a moment.
      await tab
        .evaluate(
          async ({ maxHeight, step }) => {
            for (let y = 0; y < maxHeight; y += step) {
              window.scrollTo(0, y);
              await new Promise((resolve) => setTimeout(resolve, 200));
            }
            window.scrollTo(0, 0);
          },
          { maxHeight: shotHeight, step: Math.max(200, Math.floor(viewport.height / 2)) },
        )
        .catch(() => {});
      await tab.waitForTimeout(1500);
      layout = await tab.evaluate(layoutFingerprint, { maxHeight: shotHeight }).catch(() => null);
      await tab.screenshot({
        path: shot,
        fullPage: true,
        clip: { x: 0, y: 0, width: viewport.width, height: shotHeight },
        scale: 'css',
        type: 'jpeg',
        quality: 80,
      });
    } else if (shotsDir) {
      shot = join(shotsDir, `${deviceKey}-${page.name}.png`);
      await tab.screenshot({ path: shot });
    }
    return {
      page: page.name,
      template: page.template,
      device: deviceKey,
      url: path,
      status,
      ...judged,
      measured,
      shot,
      shotFile,
      shotHeight,
      layout,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
    };
  } catch (error) {
    return {
      page: page.name,
      template: page.template,
      device: deviceKey,
      url: path,
      error: String(error?.message ?? error).split('\n')[0],
    };
  } finally {
    await tab.close().catch(() => {});
  }
}

async function runDevice(deviceKey, base, pages, args, shotsDir, prefix = '') {
  const device = DEVICES[deviceKey];
  const browser = device.engine === 'webkit' ? await webkit.launch() : await launchChromium();
  const { defaultBrowserType: _ignored, ...descriptor } = device.descriptor;
  // A fresh context per page: a zh page stores the locale, and every later
  // page in a shared context would render in Chinese (and its arrows lose the
  // English labels the board rule looks for).
  const newContext = async () => {
    const context = await browser.newContext({ ...descriptor, extraHTTPHeaders: { DNT: '1' } });
    await context.addInitScript(() => {
      try {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { get: () => '1' });
      } catch {}
    });
    await context.route(
      (u) => ANALYTICS_HOST.test(u.href),
      (route) => route.abort(),
    );
    return context;
  };
  const results = [];
  const queue = [...pages];
  const workers = Array.from({ length: Math.min(args.concurrency, queue.length) }, async () => {
    while (queue.length) {
      const p = queue.shift();
      const context = await newContext();
      const r = await auditPage(context, base, p, args, shotsDir, deviceKey, prefix);
      await context.close().catch(() => {});
      process.stdout.write(
        `  ${deviceKey.padEnd(10)} ${p.name.padEnd(18)} ${r.skipped ? 'skip' : r.error ? 'ERROR' : r.verdict}\n`,
      );
      results.push(r);
    }
  });
  await Promise.all(workers);
  await browser.close();
  const order = new Map(pages.map((p, i) => [p.name, i]));
  return results.sort((a, b) => order.get(a.page) - order.get(b.page));
}

function boardCell(r) {
  const b = r.boardNav;
  if (!b) return '';
  if (b.status === 'fits') return `fits (${b.span}/${b.vh})`;
  if (b.status === 'split') return `**split** ${b.span}/${b.vh}px, arrows +${b.gap}px`;
  return b.status;
}

export function renderMarkdown(base, results, startedAt) {
  const lines = [
    `# Mobile audit ${startedAt}`,
    '',
    `Base: ${base.origin}. Rules: scripts/lib/mobile-audit-rules.mjs.`,
    '',
    '| page | template | device | verdict | fails | warns | board + arrows |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const r of results) {
    const verdict = r.skipped ? `skip: ${r.skipped}` : r.error ? `ERROR: ${r.error}` : r.verdict;
    lines.push(
      `| ${r.page} | ${r.template} | ${r.device} | ${verdict} | ${r.fails ?? ''} | ${r.warns ?? ''} | ${boardCell(r)} |`,
    );
  }
  lines.push('');
  for (const r of results) {
    if (!r.findings?.length) continue;
    lines.push(`## ${r.page} (${r.device}) ${r.url}`, '');
    for (const f of r.findings) lines.push(`- **${f.severity}** \`${f.rule}\`: ${f.detail}`);
    lines.push('');
  }
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    console.log(readHelp());
    return;
  }
  const base = resolveBaseUrl(args.base);
  // A --path name the list doesn't have is a page of its own (a forum
  // thread, a new route), audited after the listed ones. A room or game path
  // is a board page, so --path room-bq=/room/<id> gets the board rules.
  const extra = [...args.paths]
    .filter(([name]) => !PAGES.some((p) => p.name === name))
    .map(([name, path]) => ({
      name,
      template: 'extra',
      path,
      board: /^\/(?:room|game)\//.test(path),
    }));
  const all = [...PAGES, ...extra];
  const pages = args.only
    ? all.filter((p) => args.only.has(p.name) || p.template === 'extra')
    : all;
  if (args.only) {
    const unknown = [...args.only].filter((n) => !all.some((p) => p.name === n));
    if (unknown.length)
      throw new Error(`unknown page(s): ${unknown.join(', ')} (--list shows them)`);
  }
  const startedAt = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = join(REPO_ROOT, 'tmp', 'mobile-audit', startedAt);
  const shotsDir = args.shots ? join(outDir, 'shots') : null;
  await mkdir(shotsDir ?? outDir, { recursive: true });

  console.log(
    `mobile audit: ${pages.length} page(s) x ${args.devices.join(', ')} on ${base.origin}`,
  );
  const results = [];
  for (const d of args.devices) results.push(...(await runDevice(d, base, pages, args, shotsDir)));

  // The baseline loads the paths the branch run resolved, so a page picked
  // from the recent-games feed is the same game on both builds.
  let beforeBase = null;
  let beforeResults = null;
  if (args.before && args.sheet) {
    beforeBase = resolveBaseUrl(args.before);
    console.log(`baseline: ${beforeBase.origin}`);
    beforeResults = [];
    for (const d of args.devices) {
      const paths = new Map(
        results.filter((r) => r.device === d && r.url).map((r) => [r.page, r.url]),
      );
      const beforeArgs = { ...args, paths: new Map([...args.paths, ...paths]) };
      beforeResults.push(
        ...(await runDevice(d, beforeBase, pages, beforeArgs, shotsDir, 'before-')),
      );
    }
  }
  const sheetResults = beforeResults ? markUnchanged(results, beforeResults) : results;

  await writeFile(
    join(outDir, 'report.json'),
    `${JSON.stringify({ base: base.origin, startedAt, results }, null, 2)}\n`,
  );
  const md = renderMarkdown(base, results, startedAt);
  await writeFile(join(outDir, 'report.md'), `${md}\n`);

  if (args.sheet) {
    const notes = args.notes ? JSON.parse(await readFile(args.notes, 'utf8')) : {};
    // One page for every device, so a review is one link.
    const html = renderSheet({
      base: base.origin,
      startedAt,
      results: sheetResults,
      notes,
      beforeBase: beforeBase?.origin ?? null,
      beforeResults,
      showUnchanged: args.showUnchanged,
    });
    await writeFile(join(outDir, 'sheet.html'), html);
    console.log(`sheet: ${join(outDir, 'sheet.html')}`);
  }

  const fails = results.filter((r) => r.verdict === 'fail').length;
  const warns = results.filter((r) => r.verdict === 'warn').length;
  const errors = results.filter((r) => r.error).length;
  console.log(`\n${fails} fail, ${warns} warn, ${errors} error of ${results.length} page loads`);
  console.log(`report: ${join(outDir, 'report.md')}`);
  if (args.strict && (fails || errors)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
