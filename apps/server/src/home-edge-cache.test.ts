import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  carriesAccountSession,
  LOGGED_OUT_HOME_CACHE_CONTROL,
  SIGNED_IN_HOME_CACHE_CONTROL,
} from './home-edge-cache.js';
import { createHttpRequestHandler } from './server-http.js';

// #1336: Cloudflare may cache the logged-out homes only if their response sets
// no cookie and says it may be shared. Before 2026-12-13 every home navigation
// set mb_cc from CF-IPCountry and sent no Cache-Control, so the edge passed
// each one to the origin (and a cached copy would have handed one visitor's
// country to the next). Driven through the real request handler.

const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const HOMES: Record<string, string> = {
  '/': 'home.html',
  '/zh-hans': 'zh-hans-home.html',
  '/zh-hant': 'zh-hant-home.html',
};

async function withSite(
  run: (
    get: (path: string, headers?: Record<string, string>, method?: string) => Promise<Response>,
  ) => Promise<void>,
): Promise<void> {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-home-edge-cache-'));
  const routes = [
    ...Object.entries(HOMES).map(([route, file]) => ({ route, file })),
    { route: '/about', file: 'about.html' },
  ];
  for (const { route, file } of routes) {
    await writeFile(join(staticDir, file), `<html><body><p>${route}</p></body></html>`);
  }
  await writeFile(join(staticDir, 'prerender-routes.json'), JSON.stringify({ version: 1, routes }));
  const server = createServer(
    createHttpRequestHandler({
      staticDir,
      databaseRequired: false,
      persistenceErrors: [],
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run((path, headers = {}, method = 'GET') =>
      fetch(`${base}${path}`, {
        method,
        headers: { accept: HTML_ACCEPT, 'cf-ipcountry': 'CN', ...headers },
      }),
    );
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}

test('a logged-out home is shareable at the edge and sets no cookie', async () => {
  await withSite(async (get) => {
    for (const path of [...Object.keys(HOMES), '/?utm_source=x']) {
      for (const method of ['GET', 'HEAD']) {
        const response = await get(path, {}, method);
        assert.equal(response.status, 200, path);
        assert.equal(response.headers.get('cache-control'), LOGGED_OUT_HOME_CACHE_CONTROL, path);
        assert.equal(response.headers.get('set-cookie'), null, `${path} sets no cookie`);
        if (method === 'GET') assert.match(await response.text(), /<p>\//, path);
      }
    }
  });
});

test('a signed-in home stays out of every shared cache', async () => {
  await withSite(async (get) => {
    for (const path of Object.keys(HOMES)) {
      const response = await get(path, { cookie: 'mb_cc=CN; mistboard_session=s1.t1' });
      assert.equal(response.status, 200, path);
      const cacheControl = response.headers.get('cache-control') ?? '';
      assert.equal(cacheControl, SIGNED_IN_HOME_CACHE_CONTROL, path);
      assert.match(cacheControl, /\bprivate\b/, path);
      assert.doesNotMatch(cacheControl, /\bpublic\b|s-maxage/, path);
    }
  });
});

test('other pages keep the country cookie and no edge caching', async () => {
  await withSite(async (get) => {
    const response = await get('/about');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), null);
    assert.match(response.headers.get('set-cookie') ?? '', /^mb_cc=CN; Path=\/; Max-Age=86400/);
  });
});

test('/api/viewer-country stamps the cookie a cached home could not, once', async () => {
  await withSite(async (send) => {
    const get = (path: string, headers: Record<string, string> = {}) =>
      send(path, { accept: 'application/json', ...headers });
    const first = await get('/api/viewer-country');
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { country: 'CN' });
    assert.equal(first.headers.get('cache-control'), 'private, no-store');
    assert.match(first.headers.get('set-cookie') ?? '', /^mb_cc=CN; Path=\/; Max-Age=86400/);

    const holding = await get('/api/viewer-country', { cookie: 'mb_cc=CN' });
    assert.equal(holding.headers.get('set-cookie'), null, 'already holds this country');

    const travelled = await get('/api/viewer-country', { cookie: 'mb_cc=TW' });
    assert.match(travelled.headers.get('set-cookie') ?? '', /^mb_cc=CN;/, 'a stale country moves');

    const unknown = await get('/api/viewer-country', { 'cf-ipcountry': 'XX' });
    assert.deepEqual(await unknown.json(), { country: null });
    assert.equal(unknown.headers.get('set-cookie'), null);
  });
});

test('any session cookie counts as signed in, and only that name', () => {
  const withCookie = (cookie: string) => ({ headers: { cookie } });
  assert.equal(carriesAccountSession(withCookie('mistboard_session=a.b')), true);
  assert.equal(carriesAccountSession(withCookie('mb_cc=CN; mistboard_session=')), true);
  assert.equal(carriesAccountSession(withCookie('mb_cc=CN')), false);
  assert.equal(carriesAccountSession(withCookie('xmistboard_session=a.b')), false);
  assert.equal(carriesAccountSession({ headers: {} }), false);
});
