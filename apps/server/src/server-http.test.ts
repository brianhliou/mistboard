import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { CRAWLER_CONTENT_MANIFEST } from './crawler-content-manifest.js';
import { LOGGED_OUT_HOME_CACHE_CONTROL } from './home-edge-cache.js';
import { logger } from './obs.js';
import {
  createHttpRequestHandler,
  isHashedBuildAssetPath,
  isIsolatedEngineAssetPath,
  isPageNavigationRequest,
  isVersionedArtAssetUrl,
  robotsTxt,
} from './server-http.js';
import {
  localeAlternates,
  SITEMAP_STATIC_ROUTES,
  sitemapPathIsTracked,
} from './sitemap-content.js';

const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

async function withRequestHandler(
  options: Partial<Parameters<typeof createHttpRequestHandler>[0]>,
  run: (send: (path: string, method?: string) => Promise<number>) => Promise<void>,
): Promise<void> {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-http-path-'));
  const handler = createHttpRequestHandler({
    staticDir,
    databaseRequired: false,
    persistenceErrors: [],
    drainController: { isDraining: () => false },
    ...options,
  } as Parameters<typeof createHttpRequestHandler>[0]);
  const escaped: unknown[] = [];
  const server = createServer((req, res) => {
    // Record escapes instead of crashing the test runner. Production registers
    // handler directly; any entry here is a failure of its error boundary.
    try {
      handler(req, res);
    } catch (err) {
      escaped.push(err);
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const send = (path: string, method = 'GET') =>
    new Promise<number>((resolve, reject) => {
      // Pass the raw target, including malformed authorities, without fetch's
      // URL normalization or client-side URL validation.
      const req = request({ host: '127.0.0.1', port, path, method, agent: false }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(2000, () => req.destroy(new Error('request timed out')));
      req.end();
    });
  try {
    await run(send);
    assert.deepEqual(escaped, [], 'no exception may escape the HTTP request handler');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}

test('malformed request targets return 400 and leave the HTTP server healthy', async () => {
  await withRequestHandler({}, async (send) => {
    for (const path of [
      '/og/article/%ZZ.png',
      '/game/%ZZ',
      '//[bad',
      '/og/game/%ZZ.png',
      '/og/broadcast/board/%ZZ.png',
      '/og/player/%ZZ.png',
      '/og/rivalry/%ZZ/bo.png',
      '/@/%ZZ/vs/bo',
      '/og/study/%ZZ.png',
      '/og/study/valid/%ZZ.png',
      '/study/%ZZ',
      '/study/valid/%ZZ',
      '/zh-hans/study/valid/%ZZ',
      '/blog/%ZZ',
      '/articles/%ZZ',
      '/rules/%ZZ',
      '/thumb/article/%ZZ.png',
      '/og/article/%.png',
      '/og/article/%E0%A4%A.png',
      '/og/article/%C0%AF.png',
      '/api/games/%ZZ',
    ]) {
      assert.equal(await send(path), 400, path);
      assert.equal(await send('/health'), 200, `healthy after ${path}`);
    }
    // Valid escapes stay encoded for routing; a literal percent is not decoded twice.
    assert.equal(await send('/og/article/%25.png'), 302);
    assert.equal(await send('/og/article/%E4%B8%AD.png'), 302);
  });
});

// The /correspondence card (#1357) needs no database: it answers with the
// card from the built web bundle, and with the site card when the bundle has
// no host photo, never an error.
test('/og/correspondence.png answers without persistence', async () => {
  const webPublic = resolve(import.meta.dirname, '../../web/public');
  await withRequestHandler({ staticDir: webPublic }, async (send) => {
    assert.equal(await send('/og/correspondence.png'), 200);
  });
  await withRequestHandler({}, async (send) => {
    assert.equal(await send('/og/correspondence.png'), 302);
  });
});

test('request boundary contains synchronous and deferred dispatch decoding failures', async () => {
  await withRequestHandler(
    {
      rooms: new Map(),
      drainController: {
        isDraining: () => {
          throw new URIError('invalid route component');
        },
      } as unknown as Parameters<typeof createHttpRequestHandler>[0]['drainController'],
    },
    async (send) => {
      for (const path of ['/unknown', '/game/known']) {
        assert.equal(await send(path, 'POST'), 400, path);
        assert.equal(await send('/health'), 200, `healthy after ${path}`);
      }
    },
  );
});

test('request boundary contains unexpected synchronous failures', async (t) => {
  const errors = t.mock.method(logger, 'error', () => {});
  await withRequestHandler(
    {
      drainController: {
        isDraining: () => {
          throw new Error('unexpected dispatch failure');
        },
      } as unknown as Parameters<typeof createHttpRequestHandler>[0]['drainController'],
    },
    async (send) => {
      assert.equal(await send('/unknown', 'POST'), 500);
      assert.equal(await send('/health'), 200);
    },
  );
  assert.equal(errors.mock.callCount(), 1);
});

test('embed widgets stay frameable but carry noindex in HTML and HTTP headers', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-embed-indexing-'));
  await writeFile(
    join(staticDir, 'index.html'),
    '<html lang="en"><head><title>shell</title><meta name="robots" content="max-image-preview:large"></head><body><div id="app"></div></body></html>',
  );
  const server = createServer(
    createHttpRequestHandler({
      staticDir,
      publicHost: 'https://mistboard.com',
      crawlerSources: { gameMeta: async () => null },
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const path of [
      '/embed/broadcast/xiangqi/board/2026-xiangqi-league-2026-xiangqi-league-r11-r11m05t136g1',
      '/embed/study/Study1/Chapter1',
      '/embed/game/Game1',
      '/embed/puzzle/Puzzle1',
      '/embed/analysis/xiangqi',
      '/embed/line/xiangqi',
      '/embed/tv',
    ]) {
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(`${base}${path}?theme=dark&ply=2`, { method });
        assert.equal(response.status, 200, `${method} ${path}`);
        assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow', path);
        assert.equal(response.headers.get('x-frame-options'), null, path);
        assert.equal(response.headers.get('content-security-policy'), null, path);
        assert.equal(response.headers.get('cache-control'), 'no-cache', path);
        const body = await response.text();
        if (method === 'GET') {
          assert.match(body, /<meta name="robots" content="noindex, follow">/, path);
          assert.equal((body.match(/<meta name="robots"/g) ?? []).length, 1, path);
        }
      }
    }
    const fullPage = await fetch(`${base}/analysis/xiangqi`);
    assert.equal(fullPage.headers.get('x-robots-tag'), null);
    assert.doesNotMatch(await fullPage.text(), /<meta name="robots"[^>]*noindex/);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('page trailing slashes redirect before the generic shell, preserving queries', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-canonical-'));
  await writeFile(join(staticDir, 'index.html'), '<html><head><title>shell</title></head></html>');
  await mkdir(join(staticDir, 'rules'), { recursive: true });
  await writeFile(
    join(staticDir, 'rules', 'banqi.html'),
    '<html><head><link rel="canonical" href="https://mistboard.com/rules/banqi"></head><body><h1>Banqi rules</h1></body></html>',
  );
  const server = createServer(
    createHttpRequestHandler({
      staticDir,
      publicHost: 'https://mistboard.com',
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const path of [
      '/rules/banqi/',
      '/blog/pikafish/',
      '/articles/pikafish/',
      '/zh-hant/rules/banqi/',
      '/zh-hans/blog/pikafish/',
      '/zh-hant/study/',
      '/study/S1/c1/',
      '/analysis/xiangqi/',
      '/players/',
      '/zh-hans/',
    ]) {
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(`${base}${path}?utm_source=audit&fen=a%2Fb`, {
          method,
          redirect: 'manual',
          headers: { accept: HTML_ACCEPT },
        });
        assert.equal(response.status, 301, `${method} ${path}`);
        assert.equal(
          response.headers.get('location'),
          `${path.slice(0, -1)}?utm_source=audit&fen=a%2Fb`,
          path,
        );
        await response.text();
      }
    }
    const article = await fetch(`${base}/rules/banqi/?utm_source=audit`);
    assert.equal(article.url, `${base}/rules/banqi?utm_source=audit`);
    assert.equal(article.status, 200);
    assert.match(await article.text(), /<h1>Banqi rules<\/h1>/);
    // Root, API, asset and mutation requests retain their own handlers.
    for (const [path, method] of [
      ['/', 'GET'],
      ['/api/nope/', 'GET'],
      ['/assets/nope.js/', 'GET'],
      ['/rules/banqi/', 'POST'],
    ]) {
      const response = await fetch(`${base}${path}`, { method, redirect: 'manual' });
      assert.notEqual(response.status, 301, `${method} ${path}`);
      await response.text();
    }
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('legacy and renamed page redirects keep a tagged link’s utm_* query', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-redirect-query-'));
  await writeFile(join(staticDir, 'index.html'), '<html><head><title>shell</title></head></html>');
  await mkdir(join(staticDir, 'blog'), { recursive: true });
  await writeFile(join(staticDir, 'blog', 'pikafish.html'), '<h1>Pikafish</h1>');
  const server = createServer(
    createHttpRequestHandler({
      staticDir,
      publicHost: 'https://mistboard.com',
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const query = '?utm_source=x&utm_campaign=y';
  try {
    for (const [path, status, target] of [
      ['/news', 301, '/feed'],
      ['/challenges', 301, '/champions'],
      ['/zh-hant/challenges', 301, '/zh-hant/champions'],
      ['/historical-xiangqi', 301, '/games/search'],
      ['/players/teams/chinese-taipei', 301, '/players/teams/taiwan'],
      ['/articles', 301, '/blog'],
      ['/zh-hans/articles', 301, '/zh-hans/blog'],
      ['/articles/pikafish', 301, '/blog/pikafish'],
      ['/zh-hans/articles/pikafish', 301, '/zh-hans/blog/pikafish'],
      ['/rules/pikafish', 301, '/blog/pikafish'],
      ['/blog/xiangqi', 301, '/rules/xiangqi'],
      ['/rules/xiangqi-rules-primer', 301, '/rules/xiangqi'],
      ['/zh-hans/blog/pikafish', 302, '/blog/pikafish'],
      ['/leaderboard', 308, '/player'],
    ] as const) {
      const response = await fetch(`${base}${path}${query}`, {
        redirect: 'manual',
        headers: { accept: HTML_ACCEPT },
      });
      assert.equal(response.status, status, path);
      assert.equal(response.headers.get('location'), `${target}${query}`, path);
      await response.text();
    }
    // No query in, no stray '?' out.
    const bare = await fetch(`${base}/news`, { redirect: 'manual' });
    assert.equal(bare.headers.get('location'), '/feed');
    await bare.text();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('page navigation: extensionless GET asking for HTML → true', () => {
  assert.equal(
    isPageNavigationRequest({ method: 'GET', headers: { accept: HTML_ACCEPT } }, '/asdfasdf'),
    true,
  );
});

test('page navigation: direct hit with no Accept header → true', () => {
  assert.equal(isPageNavigationRequest({ method: 'GET', headers: {} }, '/nope'), true);
  assert.equal(isPageNavigationRequest({ method: 'HEAD', headers: {} }, '/nope/deeper'), true);
});

test('missing asset: extensioned path → false (falls through to real asset 404)', () => {
  assert.equal(
    isPageNavigationRequest({ method: 'GET', headers: { accept: HTML_ACCEPT } }, '/assets/app.js'),
    false,
  );
  assert.equal(
    isPageNavigationRequest({ method: 'GET', headers: { accept: '*/*' } }, '/img/missing.png'),
    false,
  );
});

test('data fetch to an unknown page path (no text/html) → false', () => {
  assert.equal(
    isPageNavigationRequest({ method: 'GET', headers: { accept: 'application/json' } }, '/data'),
    false,
  );
});

test('non-idempotent methods are never page navigations', () => {
  assert.equal(
    isPageNavigationRequest({ method: 'POST', headers: { accept: HTML_ACCEPT } }, '/asdfasdf'),
    false,
  );
});

test('isolated engine assets: every vendored engine dir gets COEP, not just fairy-stockfish', () => {
  assert.equal(isIsolatedEngineAssetPath('/engine/fairy-stockfish/stockfish.wasm'), true);
  assert.equal(isIsolatedEngineAssetPath('/engine/misty-banqi/worker.js'), true);
  assert.equal(isIsolatedEngineAssetPath('/engine/misty-jungle/engine.wasm'), true);
  assert.equal(isIsolatedEngineAssetPath('/engine/misty-jungle-flip/worker.js'), true);
  assert.equal(isIsolatedEngineAssetPath('/engine/pikafish-jieqi/worker.js'), true);
  assert.equal(isIsolatedEngineAssetPath('/engine/ab-jchess/worker.js'), true);
  assert.equal(isIsolatedEngineAssetPath('/engine/ab-jchess/abjchess-20261030.nnue'), true);
});

// The engine assets are served immutable for a year, which is only true while
// every URL built for them carries a ?v=. Each engine interpolates its own base
// into a template literal; if one of those ever loses the query, a stale worker
// or wasm pins itself into browsers for a year and nothing reports it. The
// contract lives in the client, so this reads it there. Checked against a
// deliberately broken copy before it was committed: dropping the query from
// pikafishEngineAsset fails this test.
test('every engine asset URL the client builds carries a version query', () => {
  const engineDir = resolve(import.meta.dirname, '..', '..', 'web', 'src', 'review', 'engine');
  const offenders: string[] = [];
  for (const file of readdirSync(engineDir)) {
    if (!file.endsWith('.ts') || file.includes('.test.')) continue;
    for (const line of readFileSync(join(engineDir, file), 'utf-8').split('\n')) {
      // A URL is a template that OPENS with the engine directory: `${ENGINE_BASE}…`
      // or `${this.config.base}…`. UCI commands interpolate a `base` too
      // (`position ${base} moves …`) but never in first place, and the plain
      // declarations are string literals rather than templates.
      if (!/`\$\{(?:ENGINE_BASE|[A-Za-z_.]*\bbase)\}/.test(line)) continue;
      if (line.includes('?v=')) continue;
      offenders.push(`${file}: ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, [], `engine asset URLs without a ?v=:\n${offenders.join('\n')}`);
});

test('isolated engine assets: the /engine/:id admin document stays non-isolated', () => {
  assert.equal(isIsolatedEngineAssetPath('/engine/misty-banqi'), false);
  assert.equal(isIsolatedEngineAssetPath('/engine/pikafish-xiangqi-level-5'), false);
  assert.equal(isIsolatedEngineAssetPath('/engines'), false);
  assert.equal(isIsolatedEngineAssetPath('/engine/'), false);
});

// The /data downloads are built in the live web process on first request; a
// crawler walking /data's links would trigger every build. Game exports and
// embed frames can never rank (#1348). The rest of /api stays open because
// client-rendered pages load their content from it.
test('robots.txt blocks downloads and embed frames, and nothing a page renders from', () => {
  const text = robotsTxt('https://mistboard.com');
  assert.equal(
    text,
    [
      'User-agent: ExaSearchBot',
      'Allow: /',
      'Disallow: /api/data/',
      'Disallow: /api/games/*/export.',
      'Disallow: /api/historical-xiangqi/games/*/export.',
      'Disallow: /api/xiangqi/broadcasts/boards/*/export$',
      'Disallow: /embed/',
      'Disallow: /api/studies/',
      '',
      'User-agent: *',
      'Allow: /',
      'Disallow: /api/data/',
      'Disallow: /api/games/*/export.',
      'Disallow: /api/historical-xiangqi/games/*/export.',
      'Disallow: /api/xiangqi/broadcasts/boards/*/export$',
      'Disallow: /embed/',
      'Sitemap: https://mistboard.com/sitemap.xml',
      '',
    ].join('\n'),
  );
  for (const blocked of [
    '/api/data/games-2026-11.jsonl.gz',
    '/api/games/abc123/export.pgn',
    '/api/games/abc123/export.json',
    '/api/historical-xiangqi/games/dpxq-42/export.pgn',
    '/api/xiangqi/broadcasts/boards/board-1/export',
    '/embed/study/AbCd/EfGh',
    '/embed/game/abc123',
    '/embed/puzzle',
    '/embed/analysis/xiangqi?fen=x',
  ]) {
    assert.ok(robotsBlocks(text, blocked), blocked);
  }
  for (const open of [
    '/',
    '/api/data',
    '/api/games/abc123',
    '/api/games/abc123/events',
    '/api/games/abc123/summary',
    '/api/xiangqi/broadcasts',
    '/api/xiangqi/broadcasts/boards/board-1',
    '/api/xiangqi/broadcasts/boards/board-1/export?x=1',
    '/room/abc123',
    '/game/abc123',
    '/database',
    '/engines',
    '/accounts',
    '/blog/some-article',
  ]) {
    assert.ok(!robotsBlocks(text, open), open);
  }
});

test("Exa's crawler skips study data and keeps the pages; no other crawler is touched", () => {
  const text = robotsTxt('mistboard.com');
  assert.ok(robotsBlocks(text, '/api/studies/fb5Wqzbs', 'ExaSearchBot'));
  assert.ok(!robotsBlocks(text, '/api/studies/fb5Wqzbs'));
  for (const page of ['/', '/study/fb5Wqzbs', '/study/fb5Wqzbs/XrZ5msr8', '/blog/some-article']) {
    assert.ok(!robotsBlocks(text, page, 'ExaSearchBot'), page);
  }
  // Its own group replaces the shared one, so it must repeat every shared rule.
  const [exaGroup, starGroup] = text.split('User-agent: *');
  const shared = [...starGroup!.matchAll(/^Disallow: (.+)$/gm)].map((m) => m[1]);
  assert.ok(shared.length > 0);
  for (const path of shared) assert.ok(exaGroup!.includes(`Disallow: ${path}\n`), path);
});

// The matcher the robots tests read: RFC 9309 as Google and Bing apply it.
// `*` matches any run of characters, a closing `$` anchors the end, rules match
// from the start of path+query, and the longest matching rule wins, Allow on a tie.
// Only the group addressed to `agent` counts, as a crawler with its own group
// ignores the `*` one.
function robotsBlocks(robots: string, pathAndQuery: string, agent = '*'): boolean {
  let best: { length: number; allow: boolean } | null = null;
  let inGroup = false;
  for (const line of robots.split('\n')) {
    const group = /^User-agent:\s*(\S+)$/.exec(line);
    if (group) inGroup = group[1] === agent;
    if (!inGroup) continue;
    const rule = /^(Allow|Disallow):\s*(\S*)$/.exec(line);
    if (!rule?.[2]) continue;
    const pattern = rule[2];
    const anchored = pattern.endsWith('$');
    const body = anchored ? pattern.slice(0, -1) : pattern;
    const source = body
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    if (!new RegExp(`^${source}${anchored ? '$' : ''}`).test(pathAndQuery)) continue;
    const allow = rule[1] === 'Allow';
    if (
      !best ||
      pattern.length > best.length ||
      (pattern.length === best.length && allow && !best.allow)
    )
      best = { length: pattern.length, allow };
  }
  return best ? !best.allow : false;
}

// No page that can rank may fall under a Disallow (#1348). The crawler
// manifest holds every sitemap section's routes (static pages, articles, rules,
// and an example study, player, broadcast, archive game and puzzle), each with
// the locale alternates the sitemap advertises beside it.
test('robots.txt blocks no sitemap page or its locale alternates', () => {
  const text = robotsTxt('https://mistboard.com');
  const sitemapPaths = new Set<string>(SITEMAP_STATIC_ROUTES);
  for (const entry of CRAWLER_CONTENT_MANIFEST)
    if (sitemapPathIsTracked(entry.path)) sitemapPaths.add(entry.path);
  for (const path of [...sitemapPaths])
    for (const alternate of localeAlternates(path)) sitemapPaths.add(alternate.path);
  assert.ok(sitemapPaths.size > 50, `only ${sitemapPaths.size} sitemap paths`);
  const blocked = [...sitemapPaths].filter(
    (path) => robotsBlocks(text, path) || robotsBlocks(text, path, 'ExaSearchBot'),
  );
  assert.deepEqual(blocked, []);
  // Planted: a rule over the rules pages must surface here, localized ones included.
  const planted = text.replaceAll('Disallow: /embed/', 'Disallow: /embed/\nDisallow: /*rules/');
  const caught = [...sitemapPaths].filter((path) => robotsBlocks(planted, path));
  assert.ok(caught.includes('/rules/xiangqi'), 'planted rule missed /rules/xiangqi');
  assert.ok(caught.includes('/zh-hans/rules/xiangqi'), 'planted rule missed a locale alternate');
});

// Search Console listed 133 /api/games/* and /api/xiangqi/broadcasts URLs as
// "Crawled - currently not indexed" (2026-10-17). robots.txt can't block them
// (pages render from them), so the header keeps the JSON out of the index.
test('every /api response carries x-robots-tag noindex; pages do not', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>x</title>', 'utf-8');
  await writeFile(join(staticDir, 'home.html'), '<!doctype html><title>home</title>', 'utf-8');
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const path of ['/api/games/no-such-game', '/api/xiangqi/broadcasts', '/api/nope']) {
      const api = await fetch(`${base}${path}`);
      assert.equal(api.headers.get('x-robots-tag'), 'noindex', path);
      await api.text();
    }
    const page = await fetch(`${base}/`, { headers: { accept: 'text/html' } });
    assert.equal(page.headers.get('x-robots-tag'), null);
    await page.text();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

// #290: the hardening headers are set once at the top of the handler, so every
// response carries them: the SPA shell, an API answer, a static asset, and the
// embed shells that drop the framing lock but keep the rest. Driven over the
// real handler so a route that writes its own headers cannot quietly drop them.
test('every response carries nosniff and a referrer policy; only embeds drop the framing lock', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'assets'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>x</title>', 'utf-8');
  await writeFile(join(staticDir, 'home.html'), '<!doctype html><title>home</title>', 'utf-8');
  await writeFile(join(staticDir, 'assets', 'index-CkdYnPwB.js'), 'console.log(1);', 'utf-8');
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const cases = [
      { path: '/', accept: HTML_ACCEPT, framed: true },
      { path: '/account/settings', accept: HTML_ACCEPT, framed: true },
      { path: '/api/games/no-such-game', accept: 'application/json', framed: true },
      { path: '/assets/index-CkdYnPwB.js', accept: '*/*', framed: true },
      { path: '/embed/puzzle', accept: HTML_ACCEPT, framed: false },
    ];
    for (const { path, accept, framed } of cases) {
      const res = await fetch(`${base}${path}`, { headers: { accept } });
      await res.text();
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', path);
      assert.equal(res.headers.get('x-frame-options'), framed ? 'SAMEORIGIN' : null, path);
      assert.equal(
        res.headers.get('content-security-policy'),
        framed ? "frame-ancestors 'self'" : null,
        path,
      );
    }
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('hashed build assets: only Vite-named files under /assets qualify', () => {
  assert.equal(isHashedBuildAssetPath('/assets/index-CkdYnPwB.js'), true);
  assert.equal(isHashedBuildAssetPath('/assets/account-profile-C4OBlOPq.css'), true);
  assert.equal(isHashedBuildAssetPath('/assets/worker-a_b-C9d8.wasm'), true);
  assert.equal(isHashedBuildAssetPath('/assets/readme.js'), false);
  assert.equal(isHashedBuildAssetPath('/assets/nested/index-CkdYnPwB.js'), false);
  assert.equal(isHashedBuildAssetPath('/index-CkdYnPwB.js'), false);
  assert.equal(isHashedBuildAssetPath('/feed.xml'), false);
});

test('homepage prerender survives a missing build manifest (socketless)', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-home-'));
  const home = '<!doctype html><title>home</title><h1>Mistboard</h1>';
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>shell</title>');
  await writeFile(join(staticDir, 'home.html'), home);
  for (const withManifest of [false, true]) {
    const expected = withManifest ? home.replace('Mistboard', 'Current home') : home;
    if (withManifest) {
      await writeFile(join(staticDir, 'current-home.html'), expected);
      await writeFile(
        join(staticDir, 'prerender-routes.json'),
        JSON.stringify({ version: 1, routes: [{ route: '/', file: 'current-home.html' }] }),
      );
    }
    const handler = createHttpRequestHandler({
      staticDir,
      publicHost: 'https://mistboard.com',
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
    for (const path of ['/', '/unknown-page']) {
      const headers = new Map<string, string>();
      let status = 200;
      const result = await new Promise<{ status: number; body: string }>((done) => {
        const response = {
          setHeader(name: string, value: string) {
            headers.set(name.toLowerCase(), value);
          },
          writeHead(code: number) {
            status = code;
          },
          end(body: string) {
            done({ status, body });
          },
        } as unknown as ServerResponse;
        handler(
          { url: path, method: 'GET', headers: { accept: HTML_ACCEPT } } as IncomingMessage,
          response,
        );
      });
      assert.equal(result.status, path === '/' ? 200 : 404, `${withManifest}: ${path}`);
      if (path === '/') assert.equal(result.body, expected);
      // Only the logged-out home is edge-cacheable (#1336); a 404 never is.
      assert.equal(
        headers.get('cache-control'),
        path === '/' ? LOGGED_OUT_HOME_CACHE_CONTROL : undefined,
      );
    }
  }
});

// The build bakes /videos before it knows a visitor's country, so mainland
// China gets its own file, without the YouTube cards it cannot load (#895).
test('a baked page with a country file serves it to that country only (socketless)', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-country-'));
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>shell</title>');
  await writeFile(join(staticDir, 'videos.html'), '<h1>everyone</h1>');
  await writeFile(join(staticDir, 'videos-cn.html'), '<h1>mainland</h1>');
  await writeFile(
    join(staticDir, 'prerender-routes.json'),
    JSON.stringify({
      version: 1,
      routes: [{ route: '/videos', file: 'videos.html', countryFiles: { CN: 'videos-cn.html' } }],
    }),
  );
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  for (const [country, expected] of [
    ['CN', 'mainland'],
    ['US', 'everyone'],
    ['HK', 'everyone'],
    ['TW', 'everyone'],
    [undefined, 'everyone'],
  ] as const) {
    const body = await new Promise<string>((done) => {
      const response = {
        setHeader() {},
        writeHead() {},
        end: done,
      } as unknown as ServerResponse;
      const headers = { accept: HTML_ACCEPT, ...(country ? { 'cf-ipcountry': country } : {}) };
      handler({ url: '/videos', method: 'GET', headers } as unknown as IncomingMessage, response);
    });
    assert.equal(body, `<h1>${expected}</h1>`, country ?? 'no country');
  }
});

// Drives the real handler over a temp build: a hashed chunk is pinned for a
// year, while the HTML that names the chunks (and a chunk this build lacks)
// must never be.
test('hashed build assets are served immutable; HTML and missing chunks are not', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'assets'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>x</title>', 'utf-8');
  await writeFile(join(staticDir, 'home.html'), '<!doctype html><title>home</title>', 'utf-8');
  await writeFile(join(staticDir, 'assets', 'index-CkdYnPwB.js'), 'console.log(1);', 'utf-8');
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const asset = await fetch(`${base}/assets/index-CkdYnPwB.js`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    await asset.text();

    const missing = await fetch(`${base}/assets/index-Zz9Yy8Xx.js`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), null);
    await missing.text();

    // The home is held at the edge for minutes (#1336), never pinned for a year.
    const page = await fetch(`${base}/`, { headers: { accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), LOGGED_OUT_HOME_CACHE_CONTROL);
    await page.text();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('versioned art: only /piece-sets/ and /flair/ files asked for with a ?v= qualify', () => {
  assert.equal(isVersionedArtAssetUrl('/flair/zodiac/zodiac-rat.webp?v=1'), true);
  assert.equal(isVersionedArtAssetUrl('/flair/zodiac/zodiac-rat.webp'), false);
  assert.equal(isVersionedArtAssetUrl('/flair/zodiac/?v=1'), false);
  assert.equal(isVersionedArtAssetUrl('/flairs/zodiac-rat.webp?v=1'), false);
  assert.equal(isVersionedArtAssetUrl('/piece-sets/jungle/dobutsu/red-rat.png?v=2'), true);
  assert.equal(
    isVersionedArtAssetUrl('/piece-sets/xiangqi/international/red-general.png?x=1&v=18'),
    true,
  );
  assert.equal(isVersionedArtAssetUrl('/piece-sets/jungle/dobutsu/red-rat.png'), false);
  assert.equal(isVersionedArtAssetUrl('/piece-sets/jungle/dobutsu/red-rat.png?v='), false);
  assert.equal(isVersionedArtAssetUrl('/piece-sets/jungle/dobutsu/red-rat.png?x=2'), false);
  assert.equal(isVersionedArtAssetUrl('/piece-sets/jungle/?v=2'), false);
  assert.equal(isVersionedArtAssetUrl('/rules/jungle?v=2'), false);
  assert.equal(isVersionedArtAssetUrl('/assets/piece-sets/x.png?v=2'), false);
});

// #1295: the sixteen Jungle animals were revalidated on every visit. Over the
// real handler: a versioned piece is pinned for a year; the same file without
// ?v=, and a versioned file this build lacks, keep today's absent header.
test('versioned piece art is served immutable; unversioned and missing pieces are not', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  const pieces = join(staticDir, 'piece-sets', 'jungle', 'dobutsu');
  await mkdir(pieces, { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>x</title>', 'utf-8');
  await writeFile(join(staticDir, 'home.html'), '<!doctype html><title>home</title>', 'utf-8');
  await writeFile(join(pieces, 'red-rat.png'), 'png', 'utf-8');
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const versioned = await fetch(`${base}/piece-sets/jungle/dobutsu/red-rat.png?v=2`);
    assert.equal(versioned.status, 200);
    assert.equal(versioned.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    await versioned.text();

    const bare = await fetch(`${base}/piece-sets/jungle/dobutsu/red-rat.png`);
    assert.equal(bare.status, 200);
    assert.equal(bare.headers.get('cache-control'), null);
    await bare.text();

    const missing = await fetch(`${base}/piece-sets/jungle/dobutsu/red-unicorn.png?v=2`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), null);
    await missing.text();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

// #276: WebKit ignores COEP credentialless, so the review routes must send
// require-corp to every browser, or no iPhone/iPad browser and no desktop
// Safari ever isolates and the threaded engines never start. One policy for
// every user agent, not a WebKit-only branch: the UA must not change it.
test('review routes send COOP same-origin + COEP require-corp to every browser', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'engine', 'fairy-stockfish'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>x</title>', 'utf-8');
  await writeFile(join(staticDir, 'engine', 'fairy-stockfish', 'stockfish.worker.js'), '', 'utf-8');
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const userAgents = {
    iphoneChrome:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1',
    iphoneSafari:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
    macSafari:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    chrome:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
    firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:143.0) Gecko/20100101 Firefox/143.0',
  };
  const reviewRoutes = [
    '/analysis',
    '/analysis/xiangqi',
    '/analysis/jieqi',
    '/game/abc123',
    '/xiangqi/game/abc123',
    '/historical-xiangqi/game/abc123',
    '/study/AbC123',
    '/zh-hans/study/AbC123/Ch1',
    '/practice/position',
    '/puzzles',
    '/puzzles/42',
    '/broadcast/xiangqi/some-event',
  ];
  try {
    for (const [name, userAgent] of Object.entries(userAgents)) {
      for (const route of reviewRoutes) {
        const page = await fetch(`${base}${route}`, {
          headers: { accept: HTML_ACCEPT, 'user-agent': userAgent },
        });
        await page.text();
        assert.equal(
          page.headers.get('cross-origin-opener-policy'),
          'same-origin',
          `${name} ${route}`,
        );
        assert.equal(
          page.headers.get('cross-origin-embedder-policy'),
          'require-corp',
          `${name} ${route}`,
        );
      }
      // The rest of the site stays non-isolated.
      for (const route of ['/', '/videos', '/broadcast/xiangqi/ops', '/engine/misty-banqi']) {
        const page = await fetch(`${base}${route}`, {
          headers: { accept: HTML_ACCEPT, 'user-agent': userAgent },
        });
        await page.text();
        assert.equal(page.headers.get('cross-origin-opener-policy'), null, `${name} ${route}`);
        assert.equal(page.headers.get('cross-origin-embedder-policy'), null, `${name} ${route}`);
      }
      // The engine worker isolates itself and is loadable from a require-corp document.
      const worker = await fetch(`${base}/engine/fairy-stockfish/stockfish.worker.js?v=1`, {
        headers: { 'user-agent': userAgent },
      });
      await worker.text();
      assert.equal(worker.headers.get('cross-origin-embedder-policy'), 'require-corp', name);
      assert.equal(worker.headers.get('cross-origin-resource-policy'), 'same-origin', name);
    }
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

// The feeds' <media:content> links /thumb/article/<slug>.png?v=<hash>; the
// route renders the build's SVG, and a post without one goes to its OG card.
test('/thumb/article/<slug>.png renders the build thumbnail, else redirects to the OG card', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'thumb', 'article'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>x</title>', 'utf-8');
  await writeFile(
    join(staticDir, 'thumb', 'article', 'some-post.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><rect x="40" y="40" width="400" height="220" fill="#e0b341"/></svg>',
    'utf-8',
  );
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const hit = await fetch(`${base}/thumb/article/some-post.png?v=0123abcd`);
    const body = Buffer.from(await hit.arrayBuffer());
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get('content-type'), 'image/png');
    assert.deepEqual([body.readUInt32BE(16), body.readUInt32BE(20)], [480, 300]);
    const miss = await fetch(`${base}/thumb/article/no-such-post.png`, { redirect: 'manual' });
    await miss.text();
    assert.equal(miss.status, 302);
    assert.equal(miss.headers.get('location'), '/og/article/no-such-post.png');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

// The server must read the localized file, rather than falling through to a
// shell that silently discards the locale's body.
test('Washington Xiangqi serves each locale prerender and localized fallback meta', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-club-'));
  await writeFile(
    join(staticDir, 'index.html'),
    '<html lang="en"><head><title>shell</title><meta name="description" content="old"></head><body><div id="app"></div></body></html>',
  );
  const routes = ['', '/zh-hans', '/zh-hant'];
  for (const prefix of routes) {
    await mkdir(join(staticDir, prefix), { recursive: true });
    await writeFile(
      join(staticDir, prefix, 'washington-xiangqi.html'),
      `<h1>club ${prefix || 'en'}</h1>`,
    );
  }
  await writeFile(
    join(staticDir, 'prerender-routes.json'),
    JSON.stringify({
      version: 1,
      routes: routes.map((prefix) => ({
        route: `${prefix}/washington-xiangqi`,
        file: `${prefix ? `${prefix.slice(1)}/` : ''}washington-xiangqi.html`,
      })),
    }),
  );
  const handler = createHttpRequestHandler({
    staticDir,
    publicHost: 'https://mistboard.com',
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const prefix of routes) {
      for (const suffix of ['', '/']) {
        const response = await fetch(`${base}${prefix}/washington-xiangqi${suffix}`);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), `<h1>club ${prefix || 'en'}</h1>`);
      }
    }
    const { unlink } = await import('node:fs/promises');
    await unlink(join(staticDir, 'zh-hant', 'washington-xiangqi.html'));
    const fallback = await fetch(`${base}/zh-hant/washington-xiangqi`);
    assert.equal(fallback.status, 200);
    assert.match(
      await fallback.text(),
      /<title>華州象棋 Washington Xiangqi：大西雅圖地區的象棋<\/title>/,
    );
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

// /blog/co-tuong and /blog/xadrez-chines (#1332) are reserved blog paths, like
// /blog/community: the list page answers, not the article route's 404. The
// interface locales have no copy, so a zh prefix stays an unknown article.
test('the content-language list pages are routed ahead of the article route', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-language-index-route-'));
  await writeFile(
    join(staticDir, 'index.html'),
    '<html lang="en"><head><title>shell</title></head><body><div id="app"></div></body></html>',
  );
  const server = createServer(
    createHttpRequestHandler({
      staticDir,
      publicHost: 'https://mistboard.com',
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const [path, lang] of [
      ['/blog/co-tuong', 'vi'],
      ['/blog/xadrez-chines', 'pt'],
    ] as const) {
      const response = await fetch(`${base}${path}`, { headers: { accept: HTML_ACCEPT } });
      const body = await response.text();
      assert.equal(response.status, 200, path);
      assert.match(body, new RegExp(`<html lang="${lang}">`), path);
      assert.ok(body.includes(`<link rel="canonical" href="https://mistboard.com${path}">`), path);
    }
    const prefixed = await fetch(`${base}/zh-hans/blog/co-tuong`, {
      headers: { accept: HTML_ACCEPT },
    });
    await prefixed.text();
    assert.equal(prefixed.status, 404);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});
