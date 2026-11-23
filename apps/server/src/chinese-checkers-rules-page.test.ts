import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { ARTICLE_META } from './article-meta.js';
import { CHINESE_CHECKERS_RULES_PAGE_META } from './chinese-checkers-rules-page.js';
import { createHttpRequestHandler } from './server-http.js';

// /rules/chinese-checkers while the variant is unlaunched (#1232): with the
// flag off nothing distinguishes it from a slug that never existed.
const FLAG = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
const PAGE_PATHS = [
  '/rules/chinese-checkers',
  '/zh-hans/rules/chinese-checkers',
  '/zh-hant/rules/chinese-checkers',
];
const UNKNOWN_PATHS = [
  '/rules/no-such-rules-page',
  '/zh-hans/rules/no-such-rules-page',
  '/zh-hant/rules/no-such-rules-page',
];

type Result = { status: number; body: string; headers: Record<string, unknown> };
type Handler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

async function invoke(run: Handler, url: string): Promise<Result> {
  const headers: Record<string, unknown> = {};
  let status = 0;
  let body = '';
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const request = { method: 'GET', url, headers: {} } as IncomingMessage;
  const response = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        body += chunk.toString();
        callback();
      },
    }),
    {
      headersSent: false,
      setHeader(key: string, value: unknown) {
        headers[key.toLowerCase()] = value;
        return this;
      },
      writeHead(code: number, values: Record<string, unknown> = {}) {
        status = code;
        for (const [key, value] of Object.entries(values ?? {})) headers[key.toLowerCase()] = value;
        return this;
      },
    },
  ) as unknown as ServerResponse;
  response.on('finish', finish);
  await run(request, response);
  await done;
  return { status, body, headers };
}

async function fixture(t: TestContext, flag: boolean): Promise<Handler> {
  const previous = process.env[FLAG];
  if (flag) process.env[FLAG] = 'true';
  else delete process.env[FLAG];
  const staticDir = await mkdtemp(join(tmpdir(), 'cc-rules-shell-'));
  await writeFile(
    join(staticDir, 'index.html'),
    '<!doctype html><html><head><title>Shell fixture</title></head><body><div id="app"></div></body></html>',
  );
  // A build record with one registered rules page, so the sitemap read below
  // is a real list. The sitemap trusts this record; the page stays out of it
  // because the prerender never bakes it (chinese-checkers-rules-article.test.ts).
  await writeFile(
    join(staticDir, 'prerender-sitemap.json'),
    JSON.stringify([{ path: '/rules/banqi', lastmod: '2026-11-01' }]),
  );
  t.after(async () => {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
    await rm(staticDir, { recursive: true, force: true });
  });
  return createHttpRequestHandler({
    rooms: new Map(),
    inMemoryGameSummary: () => null,
    publicHost: 'https://mistboard.com',
    staticDir,
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
}

/** What separates a response from the unknown-slug answer, or [] when nothing does. */
function differences(page: Result, unknown: Result): string[] {
  const found: string[] = [];
  if (page.status !== unknown.status) found.push(`status ${page.status} vs ${unknown.status}`);
  if (page.body !== unknown.body) found.push('body');
  if (JSON.stringify(page.headers) !== JSON.stringify(unknown.headers)) {
    found.push(`headers ${JSON.stringify(page.headers)} vs ${JSON.stringify(unknown.headers)}`);
  }
  return found;
}

test('Chinese checkers rules page, flag off: every path answers exactly like an unknown rules slug', async (t) => {
  const handler = await fixture(t, false);
  for (const [index, path] of PAGE_PATHS.entries()) {
    const page = await invoke(handler, path);
    const unknown = await invoke(handler, UNKNOWN_PATHS[index]!);
    assert.equal(page.status, 404, path);
    assert.deepEqual(differences(page, unknown), [], path);
    assert.ok(!page.body.includes('mistboard-chinese-checkers-rules'), path);
  }
});

test('Chinese checkers rules page: the comparison catches the page leaking with the flag off (planted)', async (t) => {
  // Planted failure: the flag-on page stands in for a leak. If the comparison
  // above could not tell it from the unknown-slug answer, it would pass a leak.
  const offHandler = await fixture(t, false);
  const unknown = await invoke(offHandler, '/rules/no-such-rules-page');
  process.env[FLAG] = 'true';
  const leaked = await invoke(offHandler, '/rules/chinese-checkers');
  assert.equal(leaked.status, 200);
  assert.notDeepEqual(differences(leaked, unknown), []);
});

test('Chinese checkers rules page, flag on: the plain path gets the marked shell, uncached and noindex', async (t) => {
  const handler = await fixture(t, true);
  const page = await invoke(handler, '/rules/chinese-checkers');
  assert.equal(page.status, 200);
  assert.ok(
    page.body.includes(CHINESE_CHECKERS_RULES_PAGE_META),
    'the client mounts only under it',
  );
  assert.match(page.body, /<meta name="robots" content="noindex, nofollow">/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-robots-tag'], 'noindex');
  for (const path of PAGE_PATHS.slice(1)) {
    const localized = await invoke(handler, path);
    assert.equal(localized.status, 404, path);
    assert.ok(!localized.body.includes(CHINESE_CHECKERS_RULES_PAGE_META), path);
  }
});

for (const flag of [false, true]) {
  test(`Chinese checkers rules page, flag ${flag ? 'on' : 'off'}: absent from the rules index and the sitemap`, async (t) => {
    const handler = await fixture(t, flag);
    assert.equal(Object.hasOwn(ARTICLE_META, 'chinese-checkers'), false);
    for (const path of ['/rules', '/zh-hans/rules', '/sitemap.xml', '/sitemap-pages.xml']) {
      const result = await invoke(handler, path);
      assert.ok(result.status < 400, `${path} ${result.status}`);
      assert.ok(!result.body.includes('chinese-checkers'), path);
      assert.ok(!/chinese checkers/i.test(result.body), path);
      // The read is real: the pages sitemap lists the registered rules page.
      if (path === '/sitemap-pages.xml') assert.match(result.body, /\/rules\/banqi</);
    }
  });
}
