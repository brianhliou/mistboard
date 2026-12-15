import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EDGE_CACHED_URLS,
  MISTBOARD_ZONE_ID,
  purgeEdgeCache,
  resolvePurgeToken,
} from './lib/edge-cache-purge.mjs';

const TOKEN = 'planted-purge-token-s3cr3t';

function recordingFetch(status = 200, body = { success: true, errors: [] }) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { calls, fetchImpl };
}

test('the environment beats the Keychain, and an empty value falls through', () => {
  const keychain = () => 'from-keychain';
  assert.equal(
    resolvePurgeToken({ env: { CLOUDFLARE_PURGE_TOKEN: TOKEN }, readKeychain: keychain }),
    TOKEN,
  );
  assert.equal(
    resolvePurgeToken({ env: { CLOUDFLARE_PURGE_TOKEN: ' ' }, readKeychain: keychain }),
    'from-keychain',
  );
  assert.equal(resolvePurgeToken({ env: {}, readKeychain: () => null }), null);
});

test('purges the three homepage URLs on the mistboard zone with the token as a bearer', async () => {
  const { calls, fetchImpl } = recordingFetch();
  const result = await purgeEdgeCache({ token: TOKEN, fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `https://api.cloudflare.com/client/v4/zones/${MISTBOARD_ZONE_ID}/purge_cache`,
  );
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    files: [
      'https://mistboard.com/',
      'https://mistboard.com/zh-hans',
      'https://mistboard.com/zh-hant',
    ],
  });
  assert.deepEqual(EDGE_CACHED_URLS, JSON.parse(calls[0].init.body).files);
});

test('no token warns with the by-hand step and makes no request', async () => {
  const { calls, fetchImpl } = recordingFetch();
  const result = await purgeEdgeCache({ token: null, fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 0);
  assert.match(result.message, /^warning: edge cache not purged/);
  assert.match(result.message, /Purge cache/);
});

test('a refused token or a 200 without success is a warning, and no message carries the token', async () => {
  const cases = [
    recordingFetch(403, {
      success: false,
      errors: [{ code: 10000, message: 'Authentication error' }],
    }),
    recordingFetch(200, { success: false, errors: [] }),
    {
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    },
    {
      fetchImpl: async () => {
        throw Object.assign(new Error('t'), { name: 'TimeoutError' });
      },
    },
  ];
  const messages = [];
  for (const { fetchImpl } of cases) {
    const result = await purgeEdgeCache({ token: TOKEN, fetchImpl });
    assert.equal(result.ok, false);
    assert.match(result.message, /^warning: edge cache purge/);
    messages.push(result.message);
  }
  assert.match(messages[0], /returned 403 \(Cloudflare error 10000\)/);
  assert.match(messages[1], /returned 200;/);
  assert.match(messages[2], /failed to connect/);
  assert.match(messages[3], /timed out/);
  for (const message of messages) assert.ok(!message.includes(TOKEN));
});
