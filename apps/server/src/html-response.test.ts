import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { pickHtmlEncoding, sendHtml } from './html-response.js';
import { writeJson } from './routes/lib.js';
import { createHttpRequestHandler } from './server-http.js';

const PAGE = `<!doctype html><html><head><title>t</title></head><body>${'<p>xiangqi</p>'.repeat(400)}</body></html>`;
const TINY = '<!doctype html><p>hi</p>';

const STUDY = { name: '象棋', moves: Array.from({ length: 400 }, (_, i) => `move ${i}`) };

let headersSentAfterJson = false;
let server: Server;
let port = 0;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/json') {
      writeJson(res, 201, STUDY, { vary: 'Cookie', 'set-cookie': ['a=1', 'b=2'] });
      headersSentAfterJson = res.headersSent;
      return;
    }
    if (req.url === '/json-tiny') return writeJson(res, 200, { ok: true });
    const html = req.url === '/tiny' ? TINY : PAGE;
    void sendHtml(res, req.url === '/gone' ? 410 : 200, html, { 'x-robots-tag': 'noindex' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});

// Raw bytes and headers, with no client-side decompression in the way.
function get(
  path: string,
  acceptEncoding?: string,
): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }> {
  return new Promise((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on('error', fail);
    req.end();
  });
}

describe('pickHtmlEncoding', () => {
  it('prefers brotli, falls back to gzip, honours q=0', () => {
    assert.equal(pickHtmlEncoding('gzip, deflate, br'), 'br');
    assert.equal(pickHtmlEncoding('gzip'), 'gzip');
    assert.equal(pickHtmlEncoding('br;q=0, gzip;q=0.8'), 'gzip');
    assert.equal(pickHtmlEncoding('BR'), 'br');
    assert.equal(pickHtmlEncoding(['gzip', 'br']), 'br');
    assert.equal(pickHtmlEncoding('identity'), null);
    assert.equal(pickHtmlEncoding('br;q=0,gzip;q=0'), null);
    assert.equal(pickHtmlEncoding(undefined), null);
    assert.equal(pickHtmlEncoding(''), null);
  });
});

describe('sendHtml', () => {
  it('sends brotli to a client that accepts it, and the page decodes intact', async () => {
    const res = await get('/', 'gzip, deflate, br');
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'br');
    assert.equal(res.headers.vary, 'Accept-Encoding');
    assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(res.headers['x-robots-tag'], 'noindex');
    assert.equal(Number(res.headers['content-length']), res.body.length);
    assert.ok(res.body.length < Buffer.byteLength(PAGE) / 5);
    assert.equal(brotliDecompressSync(res.body).toString('utf-8'), PAGE);
  });

  it('sends gzip when brotli is not offered, keeping the status', async () => {
    const res = await get('/gone', 'gzip');
    assert.equal(res.status, 410);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(res.body).toString('utf-8'), PAGE);
  });

  it('sends the page as before to a client that asks for no encoding', async () => {
    const res = await get('/');
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.body.toString('utf-8'), PAGE);
  });

  it('leaves a page under 1 KB uncompressed', async () => {
    const res = await get('/tiny', 'br');
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.body.toString('utf-8'), TINY);
  });

  it('writes plainly to a response with no request (the unit-test fakes)', async () => {
    const calls: { status?: number; headers?: Record<string, unknown>; body?: unknown } = {};
    const fake = {
      writeHead(status: number, headers: Record<string, unknown>) {
        calls.status = status;
        calls.headers = headers;
      },
      end(body: unknown) {
        calls.body = body;
      },
    };
    await sendHtml(fake as never, 404, PAGE);
    assert.equal(calls.status, 404);
    assert.equal(calls.headers?.['content-encoding'], undefined);
    assert.equal(calls.body, PAGE);
  });
});

// The request handler's real home-page path, so the wiring and not only the
// helper is pinned: before 2026-12-12 '/' went out as raw text to every client.
describe('the home page through the request handler', () => {
  it('goes out brotli-compressed when the browser accepts it', async () => {
    const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-html-encoding-'));
    await writeFile(join(staticDir, 'home.html'), PAGE);
    const handler = createHttpRequestHandler({
      staticDir,
      databaseRequired: false,
      persistenceErrors: [],
      drainController: { isDraining: () => false },
    } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
    const home = createServer((req, res) => handler(req, res));
    await new Promise<void>((done) => home.listen(0, '127.0.0.1', done));
    const homePort = (home.address() as AddressInfo).port;
    try {
      const res = await new Promise<{ headers: Record<string, unknown>; body: Buffer }>(
        (done, fail) => {
          const req = request(
            {
              host: '127.0.0.1',
              port: homePort,
              path: '/',
              agent: false,
              headers: {
                accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'accept-encoding': 'gzip, deflate, br, zstd',
              },
            },
            (r) => {
              const chunks: Buffer[] = [];
              r.on('data', (c: Buffer) => chunks.push(c));
              r.on('end', () => done({ headers: r.headers, body: Buffer.concat(chunks) }));
            },
          );
          req.on('error', fail);
          req.end();
        },
      );
      assert.equal(res.headers['content-encoding'], 'br');
      assert.match(brotliDecompressSync(res.body).toString('utf-8'), /<p>xiangqi<\/p>/);
    } finally {
      await new Promise<void>((done) => home.close(() => done()));
    }
  });
});

describe('writeJson', () => {
  it('compresses a JSON body for a client that accepts it', async () => {
    for (const [accept, decode] of [
      ['gzip, br', brotliDecompressSync],
      ['gzip', gunzipSync],
    ] as const) {
      headersSentAfterJson = false;
      const res = await get('/json', accept);
      assert.equal(res.status, 201);
      assert.equal(res.headers['content-type'], 'application/json');
      assert.equal(res.headers['content-encoding'], accept === 'gzip' ? 'gzip' : 'br');
      assert.equal(res.headers.vary, 'Cookie, Accept-Encoding');
      assert.deepEqual(res.headers['set-cookie'], ['a=1', 'b=2']);
      assert.deepEqual(JSON.parse(decode(res.body).toString('utf-8')), STUDY);
      assert.ok(res.body.length < JSON.stringify(STUDY).length / 2);
      // Callers read headersSent to tell an answered request from an open one.
      assert.equal(headersSentAfterJson, true);
    }
  });

  it('sends the plain body with no Accept-Encoding, and a small body always', async () => {
    const plain = await get('/json');
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers.vary, 'Cookie');
    assert.deepEqual(JSON.parse(plain.body.toString('utf-8')), STUDY);
    const tiny = await get('/json-tiny', 'br');
    assert.equal(tiny.headers['content-encoding'], undefined);
    assert.equal(tiny.body.toString('utf-8'), '{"ok":true}');
  });
});
