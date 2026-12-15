import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import type { FairPlayMode, FairPlaySwitchState } from '../fair-play-switch.js';
import { setFairPlaySwitchForApi, tryHandle, wireSwitch } from './fair-play-admin.js';

const ROUTES: [string, string][] = [
  ['GET', '/api/admin/fair-play/switch'],
  ['POST', '/api/admin/fair-play/switch'],
  ['GET', '/api/admin/fair-play/summary'],
];

test('the switch and summary routes require an admin session in production', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    for (const [method, path] of ROUTES) {
      const response = captureResponse();
      const handled = await tryHandle(
        {},
        { method, headers: {} } as IncomingMessage,
        response,
        path,
      );
      assert.equal(handled, true, `${method} ${path}`);
      assert.equal(response.statusCode, 403, `${method} ${path}`);
      assert.deepEqual(JSON.parse(response.body), { error: 'admin_required' });
    }
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('the summary refuses a write and the switch any other method', async () => {
  for (const [method, path] of [
    ['POST', '/api/admin/fair-play/summary'],
    ['DELETE', '/api/admin/fair-play/switch'],
  ] as const) {
    const response = captureResponse();
    assert.equal(
      await tryHandle({}, { method, headers: {} } as IncomingMessage, response, path),
      true,
    );
    assert.equal(response.statusCode, 405);
  }
});

test('only the three modes are accepted, and the writer gets the admin id', async () => {
  const writes: [FairPlayMode, string | null][] = [];
  const write = async (
    mode: FairPlayMode,
    adminId: string | null,
  ): Promise<FairPlaySwitchState> => {
    writes.push([mode, adminId]);
    return {
      mode,
      effectiveMode: mode,
      hardKilled: false,
      changedAt: new Date('2026-12-13T12:00:00Z'),
      changedBy: adminId,
      onSince: new Date('2026-12-13T12:00:00Z'),
    };
  };
  for (const bad of [{}, { mode: 'on' }, { mode: 'FULL' }, { mode: 1 }]) {
    const result = await setFairPlaySwitchForApi(bad, 'admin_1', write);
    assert.deepEqual(result, { status: 400, payload: { error: 'invalid_mode' } });
  }
  assert.equal(writes.length, 0);
  const ok = await setFairPlaySwitchForApi({ mode: 'timing' }, 'admin_1', write);
  assert.equal(ok.status, 200);
  assert.deepEqual(writes, [['timing', 'admin_1']]);
  // The wire carries no admin id.
  assert.deepEqual(ok.payload, {
    switch: {
      mode: 'timing',
      effectiveMode: 'timing',
      hardKilled: false,
      changedAt: '2026-12-13T12:00:00.000Z',
      onSince: '2026-12-13T12:00:00.000Z',
    },
  });
});

test('a hard-killed switch says so on the wire', () => {
  const wire = wireSwitch({
    mode: 'full',
    effectiveMode: 'off',
    hardKilled: true,
    changedAt: null,
    changedBy: null,
    onSince: null,
  });
  assert.equal(wire.mode, 'full');
  assert.equal(wire.effectiveMode, 'off');
  assert.equal(wire.hardKilled, true);
});

test('other paths fall through', async () => {
  const handled = await tryHandle(
    {},
    { method: 'GET', headers: {} } as IncomingMessage,
    captureResponse(),
    '/api/admin/fair-play/flagged',
  );
  assert.equal(handled, false);
});

type ResponseCapture = { statusCode: number; body: string };

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: '',
    writeHead(statusCode: number, headers: Record<string, string | string[]> = {}) {
      this.statusCode = statusCode;
      this.headers = headers;
      return this;
    },
    setHeader() {
      return this;
    },
    end(chunk?: string) {
      if (chunk) this.body += chunk;
      return this;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}
