import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { buildMistboardReadout } from './mistboard-readout.js';
import type { HttpApiContext } from './routes/lib.js';
import {
  createReadoutJobRegistry,
  type ReadoutRouteDependencies,
  readoutGenerateForApi,
  readoutJobStatusForApi,
  startReadoutJob,
  tryHandle,
} from './routes/readouts.js';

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

const ctx = {
  databaseRequired: true,
  activeGameCount: () => 2,
  persistenceHealth: () => ({ count1m: 0, lastAt: null }),
} as unknown as HttpApiContext;

test('readout route rejects missing OIDC bearer before touching persistence', async () => {
  const response = captureResponse();
  const request = { method: 'POST', headers: {} } as IncomingMessage;
  const handled = await tryHandle(
    ctx,
    request,
    response,
    '/api/admin/readouts/generate',
    new URL('http://localhost/api/admin/readouts/generate'),
  );
  assert.equal(handled, true);
  assert.equal(response.status, 401);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(response.body), { error: 'unauthorized' });
});

test('readout route rejects the wrong method with explicit no-store headers', async () => {
  const response = captureResponse();
  const request = { method: 'GET', headers: {} } as IncomingMessage;
  const handled = await tryHandle(
    ctx,
    request,
    response,
    '/api/admin/readouts/generate',
    new URL('http://localhost/api/admin/readouts/generate'),
  );
  assert.equal(handled, true);
  assert.equal(response.status, 405);
  assert.equal(response.headers.allow, 'POST');
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('readout generation parses auto cadence and returns rendered aggregate data', async () => {
  const now = new Date('2026-07-20T17:23:00Z');
  const report = buildMistboardReadout({
    snapshotId: 'readout_route',
    trigger: 'weekly',
    now,
    runtime: {
      revision: null,
      activeGames: 2,
      databaseRequired: true,
      persistence: 'disabled',
      persistenceErrors: { count1m: 0, lastAt: null },
    },
    facts: {
      product: null,
      puzzles: null,
      mining: null,
      engines: null,
      collectorErrors: [{ section: 'product', code: 'collector_failed' }],
    },
  });
  const result = await readoutGenerateForApi(
    ctx,
    { trigger: 'auto', dryRun: true },
    {
      now: () => now,
      autoTrigger: async (at) => {
        assert.equal(at, now);
        return 'weekly' as const;
      },
      verifyToken: async () => ({}),
      generate: async (input) => {
        assert.equal(input.trigger, 'weekly');
        assert.equal(input.dryRun, true);
        // The broadcast viewer census is read off the context; this one has
        // none, so the runtime carries no fabricated peak.
        assert.equal(Object.hasOwn(input.runtime, 'broadcastViewersPeak'), false);
        return { report, reused: false, previousAlertKey: null };
      },
      latest: async () => report,
      list: async () => [],
      email: async () => ({ send: false as const, reason: 'dry-run' as const }),
      missingEngines: () => [],
    },
  );
  assert.equal(result.status, 200);
  assert.equal((result.payload.report as { snapshotId: string }).snapshotId, 'readout_route');
  assert.match(result.payload.markdown as string, /Mistboard Readout/);
  assert.deepEqual(result.payload.emailDelivery, { accepted: false, reason: 'dry-run' });
});

test('readout generation resolves auto from the stored weeklies, not the weekday', async () => {
  // A Monday whose weekly is already stored: auto is the daily, not a second weekly.
  const monday = new Date('2026-11-30T17:23:00Z');
  const triggers: string[] = [];
  const deps = (now: Date, stored: 'weekly' | 'daily') => ({
    now: () => now,
    autoTrigger: async () => stored,
    verifyToken: async () => ({}),
    generate: async (input: { trigger: string }) => {
      triggers.push(input.trigger);
      return {
        report: buildMistboardReadout({
          snapshotId: 'readout_auto',
          trigger: 'daily',
          now,
          runtime: {
            revision: null,
            activeGames: 0,
            databaseRequired: true,
            persistence: 'enabled',
            persistenceErrors: { count1m: 0, lastAt: null },
          },
          facts: { product: null, puzzles: null, mining: null, engines: null },
        }),
        reused: false,
        previousAlertKey: null,
      };
    },
    latest: async () => null,
    list: async () => [],
    email: async () => ({ send: false as const, reason: 'dry-run' as const }),
    missingEngines: () => [],
  });
  await readoutGenerateForApi(ctx, { trigger: 'auto', dryRun: true }, deps(monday, 'daily'));
  // A Tuesday after a missed Monday: auto is the weekly.
  const tuesday = new Date('2026-12-01T17:23:00Z');
  await readoutGenerateForApi(ctx, { dryRun: true }, deps(tuesday, 'weekly'));
  assert.deepEqual(triggers, ['daily', 'weekly']);
});

test('readout generation rejects network-supplied targets and malformed dry-run values', async () => {
  const deps = {
    now: () => new Date('2026-07-22T17:23:00Z'),
    autoTrigger: async () => 'daily' as const,
    verifyToken: async () => ({}),
    generate: async () => {
      throw new Error('must not generate');
    },
    latest: async () => null,
    list: async () => [],
    email: async () => ({ send: false as const, reason: 'disabled' as const }),
    missingEngines: () => [],
  };
  assert.deepEqual(await readoutGenerateForApi(ctx, { trigger: 'pilot-run-override' }, deps), {
    status: 400,
    payload: { error: 'invalid_trigger' },
  });
  assert.deepEqual(await readoutGenerateForApi(ctx, { dryRun: 'yes' }, deps), {
    status: 400,
    payload: { error: 'invalid_dry_run' },
  });
});

test('readout generation fills the broadcast viewer peak from the context census', async () => {
  const now = new Date('2026-07-20T17:23:00Z');
  const withCensus = {
    ...ctx,
    broadcastViewers: () => ({ current: 1, peakToday: 7, peakSinceBoot: 12 }),
  } as unknown as HttpApiContext;
  let seen: number | undefined;
  await readoutGenerateForApi(
    withCensus,
    { trigger: 'daily', dryRun: true },
    {
      now: () => now,
      autoTrigger: async () => 'daily' as const,
      verifyToken: async () => ({}),
      generate: async (input) => {
        seen = input.runtime.broadcastViewersPeak;
        return {
          report: buildMistboardReadout({
            snapshotId: 'readout_census',
            trigger: 'daily',
            now,
            runtime: input.runtime,
            facts: { product: null, puzzles: null, mining: null, engines: null },
          }),
          reused: false,
          previousAlertKey: null,
        };
      },
      latest: async () => null,
      list: async () => [],
      email: async () => ({ send: false as const, reason: 'dry-run' as const }),
      missingEngines: () => [],
    },
  );
  assert.equal(seen, 7);
});

test('readout generation carries the serving box missing engines into the runtime', async () => {
  const now = new Date('2026-10-06T17:23:00Z');
  let seen: unknown;
  await readoutGenerateForApi(
    ctx,
    { trigger: 'daily', dryRun: true },
    {
      now: () => now,
      autoTrigger: async () => 'daily' as const,
      verifyToken: async () => ({}),
      generate: async (input) => {
        seen = input.runtime.missingEngines;
        return {
          report: buildMistboardReadout({
            snapshotId: 'readout_engines',
            trigger: 'daily',
            now,
            runtime: input.runtime,
            facts: { product: null, puzzles: null, mining: null, engines: null },
          }),
          reused: false,
          previousAlertKey: null,
        };
      },
      latest: async () => null,
      list: async () => [],
      email: async () => ({ send: false as const, reason: 'dry-run' as const }),
      missingEngines: () => [{ variant: 'jieqi', binary: 'ab-jchess' }],
    },
  );
  assert.deepEqual(seen, [{ variant: 'jieqi', binary: 'ab-jchess' }]);
});

test('all snapshot reads remain admin-gated in production, including lookup by id', async () => {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    for (const suffix of [
      'latest?trigger=weekly',
      'history?trigger=weekly',
      'snapshot?id=readout_hidden',
      'generate/status?id=readout_job_hidden',
    ]) {
      const url = new URL(`http://localhost/api/admin/readouts/${suffix}`);
      const response = captureResponse();
      const handled = await tryHandle(
        ctx,
        { method: 'GET', headers: {} } as IncomingMessage,
        response,
        url.pathname,
        url,
      );
      assert.equal(handled, true);
      assert.equal(response.status, 401);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(JSON.parse(response.body), { error: 'unauthorized' });
    }
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
  }
});

// #1455: Cloudflare drops an origin response after about 100 s (HTTP 524), and a
// full readout can take longer, so the workflow starts a job and polls it.
function jobDeps(generate: () => Promise<{ snapshotId: string; reused?: boolean }>) {
  const now = new Date('2026-12-19T20:20:13Z');
  let calls = 0;
  const deps: ReadoutRouteDependencies = {
    now: () => now,
    autoTrigger: async () => 'daily' as const,
    verifyToken: async () => ({}),
    generate: async (input) => {
      calls += 1;
      const { snapshotId, reused = false } = await generate();
      return {
        report: buildMistboardReadout({
          snapshotId,
          trigger: 'daily',
          now,
          runtime: input.runtime,
          facts: { product: null, puzzles: null, mining: null, engines: null },
        }),
        reused,
        previousAlertKey: null,
      };
    },
    latest: async () => null,
    list: async () => [],
    email: async () => ({ send: true as const, reason: 'daily-alert' as const }),
    missingEngines: () => [],
  };
  return { deps, calls: () => calls };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('an async readout answers 202 before generation finishes, then reports done with the payload', async () => {
  const gate = deferred();
  const { deps } = jobDeps(async () => {
    await gate.promise;
    return { snapshotId: 'readout_async' };
  });
  const registry = createReadoutJobRegistry();
  const started = await startReadoutJob(ctx, { trigger: 'auto', async: true }, deps, registry);
  assert.equal(started.status, 202);
  assert.equal(started.payload.status, 'running');
  assert.equal(started.payload.trigger, 'daily');
  const jobId = started.payload.jobId as string;
  assert.match(jobId, /^readout_job_/);
  assert.equal(readoutJobStatusForApi(jobId, registry).payload.status, 'running');

  gate.resolve();
  await started.settled;
  const done = readoutJobStatusForApi(jobId, registry);
  assert.equal(done.status, 200);
  assert.equal(done.payload.status, 'done');
  // The same fields the synchronous answer carries, so the workflow routes it unchanged.
  assert.equal((done.payload.report as { snapshotId: string }).snapshotId, 'readout_async');
  assert.match(done.payload.markdown as string, /Mistboard Readout/);
  assert.equal(done.payload.reused, false);
  assert.deepEqual(done.payload.emailDelivery, { accepted: true, reason: 'daily-alert' });
});

test('an async readout that throws reports failed, with no internals in the payload', async () => {
  const { deps } = jobDeps(async () => {
    throw new Error('connection terminated: secret detail');
  });
  const registry = createReadoutJobRegistry();
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    const started = await startReadoutJob(ctx, { trigger: 'daily' }, deps, registry);
    await started.settled;
    const failed = readoutJobStatusForApi(started.payload.jobId as string, registry);
    assert.equal(failed.status, 200);
    assert.equal(failed.payload.status, 'failed');
    assert.equal(failed.payload.error, 'readout_generation_failed');
    assert.doesNotMatch(JSON.stringify(failed.payload), /secret detail/);
  } finally {
    console.warn = warn;
  }
});

test('a second ask while a readout is running joins it instead of generating again', async () => {
  const gate = deferred();
  const tracked = jobDeps(async () => {
    await gate.promise;
    return { snapshotId: 'readout_once' };
  });
  const registry = createReadoutJobRegistry();
  const first = await startReadoutJob(ctx, { trigger: 'daily' }, tracked.deps, registry);
  const retry = await startReadoutJob(ctx, { trigger: 'auto' }, tracked.deps, registry);
  assert.equal(retry.status, 202);
  assert.equal(retry.payload.jobId, first.payload.jobId);
  assert.equal(retry.payload.joined, true);
  // A dry run is a different job: it stores nothing, so it never joins a stored run.
  const dry = await startReadoutJob(
    ctx,
    { trigger: 'daily', dryRun: true },
    tracked.deps,
    registry,
  );
  assert.notEqual(dry.payload.jobId, first.payload.jobId);
  gate.resolve();
  await Promise.all([first.settled, dry.settled]);
  assert.equal(tracked.calls(), 2);
});

test('an async readout validates its input before starting, and an unknown job is 404', async () => {
  const { deps, calls } = jobDeps(async () => ({ snapshotId: 'never' }));
  const registry = createReadoutJobRegistry();
  assert.deepEqual(await startReadoutJob(ctx, { trigger: 'pilot-run-override' }, deps, registry), {
    status: 400,
    payload: { error: 'invalid_trigger' },
  });
  assert.equal(calls(), 0);
  assert.equal(registry.size, 0);
  assert.deepEqual(readoutJobStatusForApi('readout_job_missing', registry), {
    status: 404,
    payload: { error: 'job_not_found' },
  });
});
