/**
 * Post-game analysis as a job (#1478).
 *
 * The fog engine host sits behind a front door that answers 504 when the first
 * response byte takes too long, and an analysis takes minutes. These tests put
 * the real engine HTTP service behind a small stand-in for that front door and
 * drive it with the real client.
 *
 * Known blind spot: the stand-in only models the first-byte limit. A front
 * door that buffers, rate-limits or drops idle connections some other way is
 * not modelled here.
 */

import assert from 'node:assert/strict';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { startEngineHttpService } from './engine-service.js';
import { InternalEngineClientError, requestEngineAnalysisAt } from './internal-engine-client.js';

const TOKEN = 'test-token';
const PUBLICATION = { schema: 'test-publication', plies: 47 };
const DOCUMENT = { schema: 'misty-analysis/1', plies: [{ ply: 1 }, { ply: 2 }] };
const POLL = { pollIntervalMs: 20 };

test('an analysis longer than the front door allows comes back through the job routes', async () => {
  const seen: Array<{ options: unknown; publication: unknown }> = [];
  const service = await startEngineHttpService({
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    handler: unusedTurnHandler,
    analysisRunner: async (publication, options) => {
      seen.push({ publication, options });
      await delay(400);
      return DOCUMENT;
    },
  });
  const door = await startFrontDoor(service.port, 150);
  try {
    // Planted failure: the one-request route behind this front door is cut off,
    // which is what production did to every review over 120 seconds. A harness
    // that let this through would prove nothing below.
    const direct = await fetch(`${door.baseUrl}/internal/engine/analyze`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ publication: PUBLICATION }),
    });
    assert.equal(direct.status, 504);
    assert.equal(door.cutOff(), 1);

    const document = await requestEngineAnalysisAt(
      { baseUrl: door.baseUrl, token: TOKEN },
      { publication: PUBLICATION, options: { sfDepth: 12, search: false, seat: 'both' } },
      10_000,
      POLL,
    );
    assert.deepEqual(document, DOCUMENT);
    assert.equal(door.cutOff(), 1, 'no request of the job flow was cut off');
    assert.deepEqual(seen.at(-1)?.publication, PUBLICATION);
    const options = seen.at(-1)?.options as Record<string, unknown>;
    assert.equal(options.sfDepth, 12);
    assert.equal(options.search, false);
    assert.equal(options.seat, 'both');
  } finally {
    await door.close();
    await service.close();
  }
});

test('the job routes need the engine token, a publication and a free worker', async () => {
  let runs = 0;
  const service = await startEngineHttpService({
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    handler: unusedTurnHandler,
    analysisRunner: async () => {
      runs += 1;
      return DOCUMENT;
    },
  });
  const base = `http://127.0.0.1:${service.port}`;
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  try {
    const noToken = await fetch(`${base}/internal/engine/analyze/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ publication: PUBLICATION }),
    });
    assert.equal(noToken.status, 401);
    const noTokenRead = await fetch(`${base}/internal/engine/analyze/jobs/anything`);
    assert.equal(noTokenRead.status, 401);

    const noPublication = await fetch(`${base}/internal/engine/analyze/jobs`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ options: {} }),
    });
    assert.equal(noPublication.status, 400);

    const unknown = await fetch(`${base}/internal/engine/analyze/jobs/no-such-job`, {
      headers: auth,
    });
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: 'analysis_job_not_found' });

    // A live game holding a seat still outranks an analysis.
    const seat = await fetch(`${base}/internal/engine/reservations`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ engineId: 'python-v2', color: 'black' }),
    });
    assert.equal(seat.status, 201);
    const busy = await fetch(`${base}/internal/engine/analyze/jobs`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ publication: PUBLICATION }),
    });
    assert.equal(busy.status, 503);
    assert.equal(((await busy.json()) as { error: string }).error, 'engine_busy');
    assert.equal(runs, 0, 'nothing ran for a refused request');
  } finally {
    await service.close();
  }
});

test('a failed analysis job reaches the caller as the error the one-request route gave', async () => {
  const service = await startEngineHttpService({
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    handler: unusedTurnHandler,
    analysisRunner: async () => {
      await delay(30);
      throw new Error('analysis job exited 1');
    },
  });
  try {
    await assert.rejects(
      requestEngineAnalysisAt(
        { baseUrl: `http://127.0.0.1:${service.port}`, token: TOKEN },
        { publication: PUBLICATION },
        10_000,
        POLL,
      ),
      (err: unknown) => {
        assert.ok(err instanceof InternalEngineClientError);
        assert.equal(err.reason, 'http_error');
        assert.equal(err.status, 500);
        // The engine's own error text stays on the engine.
        assert.doesNotMatch(JSON.stringify(err.diagnostics), /exited 1/);
        return true;
      },
    );
  } finally {
    await service.close();
  }
});

test('an analysis that outlasts its ceiling times out', async () => {
  let release: () => void = () => undefined;
  const service = await startEngineHttpService({
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    handler: unusedTurnHandler,
    analysisRunner: () =>
      new Promise((resolve) => {
        release = () => resolve(DOCUMENT);
      }),
  });
  try {
    await assert.rejects(
      requestEngineAnalysisAt(
        { baseUrl: `http://127.0.0.1:${service.port}`, token: TOKEN },
        { publication: PUBLICATION },
        150,
        POLL,
      ),
      (err: unknown) => {
        assert.ok(err instanceof InternalEngineClientError);
        assert.equal(err.reason, 'timeout');
        assert.equal(err.timeoutMs, 150);
        return true;
      },
    );
  } finally {
    release();
    await service.close();
  }
});

test('an engine service without the job routes gets the one long request', async () => {
  const requests: string[] = [];
  const stub = await startStub((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === '/internal/engine/analyze') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(DOCUMENT));
      return;
    }
    // What the older engine service answers for any path it does not know.
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });
  try {
    const document = await requestEngineAnalysisAt(
      { baseUrl: stub.baseUrl, token: TOKEN },
      { publication: PUBLICATION },
      10_000,
      POLL,
    );
    assert.deepEqual(document, DOCUMENT);
    assert.deepEqual(requests, [
      'POST /internal/engine/analyze/jobs',
      'POST /internal/engine/analyze',
    ]);
  } finally {
    await stub.close();
  }
});

test('a job the engine no longer holds fails without a second analysis', async () => {
  const requests: string[] = [];
  const stub = await startStub((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && req.url === '/internal/engine/analyze/jobs') {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jobId: 'job-1', status: 'running' }));
      return;
    }
    // The engine restarted between the start and the read.
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'analysis_job_not_found' }));
  });
  try {
    await assert.rejects(
      requestEngineAnalysisAt(
        { baseUrl: stub.baseUrl, token: TOKEN },
        { publication: PUBLICATION },
        10_000,
        POLL,
      ),
      (err: unknown) => {
        assert.ok(err instanceof InternalEngineClientError);
        assert.equal(err.reason, 'http_error');
        assert.equal(err.status, 404);
        return true;
      },
    );
    assert.deepEqual(requests, [
      'POST /internal/engine/analyze/jobs',
      'GET /internal/engine/analyze/jobs/job-1',
    ]);
  } finally {
    await stub.close();
  }
});

test('a read lost on the way does not fail a running job', async () => {
  let reads = 0;
  const stub = await startStub((req, res) => {
    if (req.method === 'POST') {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jobId: 'job-2', status: 'running' }));
      return;
    }
    reads += 1;
    if (reads === 1) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'running' }));
      return;
    }
    if (reads === 2) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('bad gateway');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'done', document: DOCUMENT }));
  });
  try {
    const document = await requestEngineAnalysisAt(
      { baseUrl: stub.baseUrl, token: TOKEN },
      { publication: PUBLICATION },
      10_000,
      POLL,
    );
    assert.deepEqual(document, DOCUMENT);
    assert.equal(reads, 3);
  } finally {
    await stub.close();
  }
});

const unusedTurnHandler = async (): Promise<never> => {
  throw new Error('no engine turn is expected in these tests');
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type Stub = { baseUrl: string; close: () => Promise<void> };

async function startStub(handler: Parameters<typeof createServer>[1]): Promise<Stub> {
  const server = createServer(handler);
  await listen(server);
  return { baseUrl: `http://127.0.0.1:${serverPort(server)}`, close: () => close(server) };
}

/**
 * A stand-in for the engine host's HTTPS front door: forwards a request to the
 * engine service, and answers 504 itself when the service has not started its
 * response within `firstByteLimitMs`.
 */
async function startFrontDoor(
  targetPort: number,
  firstByteLimitMs: number,
): Promise<Stub & { cutOff: () => number }> {
  let cutOff = 0;
  const server = createServer((req, res) => {
    const upstream = httpRequest(
      {
        host: '127.0.0.1',
        port: targetPort,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (upstreamRes) => {
        if (res.headersSent) {
          upstreamRes.resume();
          return;
        }
        clearTimeout(timer);
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    const timer = setTimeout(() => {
      cutOff += 1;
      res.writeHead(504, { 'content-type': 'text/plain' });
      res.end('first byte timeout');
      upstream.destroy();
    }, firstByteLimitMs);
    upstream.on('error', () => {
      if (res.headersSent) return;
      clearTimeout(timer);
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('bad gateway');
    });
    req.pipe(upstream);
  });
  await listen(server);
  return {
    baseUrl: `http://127.0.0.1:${serverPort(server)}`,
    close: () => close(server),
    cutOff: () => cutOff,
  };
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
    server.closeAllConnections();
  });
}

function serverPort(server: Server): number {
  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.notEqual(address, null);
  return (address as AddressInfo).port;
}
