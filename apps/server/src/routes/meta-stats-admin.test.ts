import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import type { HttpApiContext } from './lib.js';
import { tryHandle } from './meta.js';

// /api/stats/admin now carries the per-mode split that left /api/stats/public
// (decided 2026-12-02), so its gate is what keeps that split private.
async function getAdminStats(
  headers: Record<string, string>,
  path: string,
): Promise<{ status: number | null; body: string }> {
  const capture = { status: null as number | null, body: '' };
  const request = { method: 'GET', headers } as unknown as IncomingMessage;
  const response = {
    writeHead(status: number) {
      capture.status = status;
      return this;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
    },
  } as unknown as ServerResponse;
  const handled = await tryHandle(
    {} as HttpApiContext,
    request,
    response,
    path,
    new URL(path, 'https://mistboard.com'),
  );
  assert.equal(handled, true);
  return capture;
}

test('/api/stats/admin refuses a visitor with no admin session or token in production', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const attempts: Array<Record<string, string>> = [{}, { authorization: 'Bearer not-the-token' }];
    for (const path of ['/api/stats/admin', '/api/stats/admin/variant-outcomes']) {
      for (const headers of attempts) {
        const { status, body } = await getAdminStats(headers, path);
        assert.equal(status, 401, path);
        assert.deepEqual(JSON.parse(body), { error: 'unauthorized' });
      }
    }
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
