import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  GITHUB_ACTIONS_OIDC_ISSUER,
  GITHUB_READOUT_REF,
  GITHUB_READOUT_REPOSITORY,
  GITHUB_READOUT_WORKFLOW,
  MISTBOARD_READOUT_OIDC_AUDIENCE,
} from './mistboard-readout-oidc.js';
import {
  FAIR_PLAY_SCAN_PATH,
  type FairPlayScanRouteDependencies,
  tryHandle,
} from './routes/fair-play-scan.js';

type ResponseCapture = { body: string; headers: Record<string, string>; status: number | null };

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    headers: {} as Record<string, string>,
    status: null as number | null,
    writeHead(status: number, headers?: Record<string, string>) {
      capture.status = status;
      capture.headers = headers ?? {};
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}

function request(method: string, headers: Record<string, string> = {}, body?: unknown) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  return Object.assign(stream, { method, headers }) as unknown as IncomingMessage;
}

const NOW = new Date('2026-12-20T17:23:00.000Z');

function deps(overrides: Partial<FairPlayScanRouteDependencies> = {}) {
  const calls = { loads: 0, filed: 0 };
  const value: FairPlayScanRouteDependencies = {
    loadSeats: async () => {
      calls.loads += 1;
      return [];
    },
    loadPuzzlePace: async () => [{ accountId: 'user_secret', solves: 8, fastSolves: 8 }],
    fileReport: async () => {
      calls.filed += 1;
      return true;
    },
    verifyToken: async () => ({
      iss: GITHUB_ACTIONS_OIDC_ISSUER,
      aud: MISTBOARD_READOUT_OIDC_AUDIENCE,
      repository: GITHUB_READOUT_REPOSITORY,
      ref: GITHUB_READOUT_REF,
      workflow: GITHUB_READOUT_WORKFLOW,
      sub: `repo:${GITHUB_READOUT_REPOSITORY}:ref:${GITHUB_READOUT_REF}`,
      event_name: 'schedule',
    }),
    isAdmin: async () => false,
    persistenceReady: () => true,
    now: () => NOW,
    ...overrides,
  };
  return { value, calls };
}

async function call(req: IncomingMessage, routeDeps: FairPlayScanRouteDependencies) {
  const response = captureResponse();
  const handled = await tryHandle(null, req, response, FAIR_PLAY_SCAN_PATH, undefined, routeDeps);
  return { handled, response, body: JSON.parse(response.body || 'null') };
}

test('the scan route refuses a request with no workflow token or admin session', async () => {
  const { value, calls } = deps();
  const { handled, response, body } = await call(request('POST'), value);
  assert.equal(handled, true);
  assert.equal(response.status, 401);
  assert.deepEqual(body, { error: 'unauthorized' });
  assert.equal(calls.loads, 0);

  const wrongWorkflow = deps({
    verifyToken: async () => {
      throw new Error('bad signature');
    },
  });
  const forged = await call(
    request('POST', { authorization: 'Bearer forged' }),
    wrongWorkflow.value,
  );
  assert.equal(forged.response.status, 401);
  assert.equal(wrongWorkflow.calls.loads, 0);
});

test('the scan route takes only POST and leaves other paths alone', async () => {
  const { value } = deps();
  const { response } = await call(request('GET'), value);
  assert.equal(response.status, 405);
  assert.equal(
    await tryHandle(
      null,
      request('POST'),
      captureResponse(),
      '/api/admin/readouts/generate',
      undefined,
      value,
    ),
    false,
  );
});

test('the workflow token runs the scan and gets counts back, never an account', async () => {
  const { value, calls } = deps();
  const { response, body } = await call(
    request('POST', { authorization: 'Bearer token' }, { dryRun: false }),
    value,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(body.found, { overlapping_games: 0, fast_moves: 0, fast_puzzles: 1 });
  assert.equal(body.filed, 1);
  assert.equal(calls.filed, 1);
  assert.doesNotMatch(response.body, /user_secret/);
});

test('an admin session can dry-run the scan by hand', async () => {
  const { value, calls } = deps({ isAdmin: async () => true });
  const { response, body } = await call(request('POST', {}, { dryRun: true }), value);
  assert.equal(response.status, 200);
  assert.equal(body.dryRun, true);
  assert.equal(body.found.fast_puzzles, 1);
  assert.equal(calls.filed, 0);

  const bad = await call(request('POST', {}, { dryRun: 'yes' }), value);
  assert.equal(bad.response.status, 400);
  const off = await call(
    request('POST', {}, {}),
    deps({ isAdmin: async () => true, persistenceReady: () => false }).value,
  );
  assert.equal(off.response.status, 503);
});
