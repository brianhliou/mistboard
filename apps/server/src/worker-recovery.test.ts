import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import type { EngineGameTask, EngineWorkerRun } from './engine-experiments.js';
import { isWorkerDbConnectionError } from './worker-db.js';

// Execute the entry point with isolated process state and database/service
// boundaries. This exercises its real retry, cleanup, shutdown and claim loop
// without a database, sockets, engine binaries or changes to process.env.
const workerSource = stripTypeScriptTypes(
  readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8'),
).replace(
  /^import ([\s\S]*?) from '([^']+)';/gm,
  (_statement, bindings: string, specifier: string) => {
    // Adapt the entry point's named/default imports to the isolated boundaries.
    const destructuring = bindings.startsWith('{') ? bindings : `{ default: ${bindings} }`;
    return `const ${destructuring} = require('${specifier}');`;
  },
);

async function runRecoveryScenario(kind: 'ambiguous-claim' | 'expired-heartbeat' | 'long-game') {
  let now = 0;
  let heartbeatAttempts = 0;
  let claimAttempts = 0;
  let orphan: { workerRunId: string; expiresAt: number } | null = null;
  let orphanCleaned = false;
  let serviceOpen = false;
  let serviceCloses = 0;
  const registrations: EngineWorkerRun[] = [];
  const cleanupTimes: number[] = [];
  const claimedRunIds: string[] = [];
  const executedRunIds: string[] = [];
  const stoppedRunIds: string[] = [];
  const logs: { kind: string; workerRunId?: string; error?: string }[] = [];
  const registrationInputs: unknown[] = [];
  const fakeProcess = {
    env: {
      DATABASE_URL: 'postgres://worker-test.invalid/worker-test',
      WORKER_PROVIDER: 'test-provider',
      WORKER_PROVIDER_RUN_ID: 'test-provider-run',
      WORKER_MAX_TASKS: kind === 'long-game' ? '2' : '1',
      WORKER_IDLE_SLEEP_MS: '60000',
      MISTBOARD_ENGINE_WARMUP_DISABLED: '1',
    },
    argv: ['node', 'worker.ts', '--execute', '--loop'],
    pid: 123,
    exitCode: 0,
    on: () => undefined,
    exit: () => assert.fail('unexpected process.exit'),
  };
  const modules: Record<string, unknown> = {
    'node:http': { createServer: () => assert.fail('unexpected health listener') },
    'node:os': { hostname: () => 'test-worker' },
    pg: {
      default: {
        Client: class {
          async connect() {}
          async end() {}
        },
      },
    },
    './worker-db.js': {
      createWorkerPool: () => ({ end: async () => undefined }),
      isWorkerDbConnectionError,
    },
    './engine-experiments.js': {
      registerWorkerRun: async (_pool: unknown, input: unknown) => {
        registrationInputs.push(input);
        const run = {
          id: `run-${registrations.length + 1}`,
          status: 'running',
          heartbeatAt: new Date(now),
        } as EngineWorkerRun;
        registrations.push(run);
        return { ...run };
      },
      heartbeatWorkerRun: async (_pool: unknown, id: string) => {
        const run = registrations.find((candidate) => candidate.id === id)!;
        heartbeatAttempts += 1;
        assert.ok(heartbeatAttempts < 20, 'the worker must recover within a bounded poll count');
        if (kind === 'expired-heartbeat' && now < 180_000) {
          // A peer resumes first after the outage and expires this worker's
          // two-minute heartbeat before our next retry reaches Postgres.
          if (now >= 120_000) run.status = 'failed';
          throw Object.assign(new Error('database unavailable'), { code: 'ECONNREFUSED' });
        }
        if (run.status !== 'running') throw new Error(`worker run ${id} is not active`);
        run.heartbeatAt = new Date(now);
        return { ...run };
      },
      cleanupStaleEngineGameTasks: async () => {
        cleanupTimes.push(now);
        const result = {
          retried: 0,
          failed: 0,
          aborted: 0,
          failedWorkerRuns: 0,
          staleWorkerRuns: 0,
        };
        if (orphan && now >= orphan.expiresAt) {
          registrations.find((run) => run.id === orphan!.workerRunId)!.status = 'failed';
          orphan = null;
          orphanCleaned = true;
          result.retried = 1;
          result.failedWorkerRuns = 1;
          // Another worker takes the requeued orphan. Our queue is empty
          // until a new task arrives on the next poll.
        }
        for (const run of registrations) {
          if (run.status === 'running' && run.heartbeatAt.getTime() < now - 120_000) {
            run.status = 'failed';
            result.staleWorkerRuns += 1;
          }
        }
        return result;
      },
      claimNextEngineGameTask: async (_pool: unknown, input: { workerRunId: string }) => {
        claimedRunIds.push(input.workerRunId);
        claimAttempts += 1;
        if (kind === 'ambiguous-claim') {
          if (claimAttempts === 1) {
            // COMMIT succeeded but its acknowledgement was lost: the local
            // task stays unknown while the database owns a five-minute lease.
            orphan = { workerRunId: input.workerRunId, expiresAt: now + 300_000 };
            throw Object.assign(new Error('connection reset after COMMIT'), { code: 'ECONNRESET' });
          }
          if (now <= 300_000) return null;
        }
        return { id: 'next-task', workerRunId: input.workerRunId, claimToken: 'claim' };
      },
      stopWorkerRun: async (_pool: unknown, id: string) => {
        stoppedRunIds.push(id);
      },
    },
    './engine-registry.js': {},
    './engine-runner.js': {
      runRandomLegalEngineGame: async (_pool: unknown, task: EngineGameTask) => {
        assert.equal(serviceOpen, true, 'live moves remain available through recovery');
        assert.equal(registrations.find((run) => run.id === task.workerRunId)?.status, 'running');
        executedRunIds.push(task.workerRunId!);
        // The runner refreshes the task lease, but not the worker heartbeat.
        if (kind === 'long-game' && executedRunIds.length === 1) now += 180_000;
        return { gameId: 'next-game', status: 'completed', plyCount: 1 };
      },
    },
    './engine-service.js': {
      startEngineHttpService: async () => {
        serviceOpen = true;
        return {
          close: async () => {
            serviceOpen = false;
            serviceCloses += 1;
          },
        };
      },
    },
    './live-engine-warmup.js': { warmupLiveEnginePools: async () => undefined },
    './migrate.js': { runMigrations: async () => [] },
    './obs.js': { startObservability: () => () => undefined },
    './python-pool.js': { disposeAllPythonPools: () => undefined },
    './variant-eve-registry.js': { eveWorkerCapabilities: () => ({ eve_test: true }) },
  };
  await runInNewContext(`(async () => { ${workerSource}\n })()`, {
    exports: {},
    require: (name: string) => {
      assert.ok(Object.hasOwn(modules, name), `unexpected dependency: ${name}`);
      return modules[name];
    },
    process: fakeProcess,
    console: { log: (line: string) => logs.push(JSON.parse(line)) },
    Error,
    Date: class extends Date {
      static override now() {
        return now;
      }
    },
    setTimeout: (callback: () => void, ms: number) => {
      now += ms;
      callback();
    },
  });
  return {
    exitCode: fakeProcess.exitCode,
    registrations,
    cleanupTimes,
    registrationInputs,
    claimedRunIds,
    executedRunIds,
    stoppedRunIds,
    logs,
    orphanCleaned,
    serviceCloses,
  };
}

function assertRecovered(result: Awaited<ReturnType<typeof runRecoveryScenario>>) {
  assert.equal(result.exitCode, 0, JSON.stringify(result.logs));
  assert.equal(result.registrations.length, 2, 'an expired run gets a fresh registration');
  assert.equal(result.registrations[0]!.status, 'failed', 'the expired run stays fenced');
  assert.deepEqual(result.registrationInputs[1], result.registrationInputs[0]);
  assert.deepEqual(result.executedRunIds, ['run-2']);
  assert.deepEqual(result.stoppedRunIds, ['run-2'], 'shutdown records the replacement run');
  const replacementClaim = result.claimedRunIds.indexOf('run-2');
  assert.ok(replacementClaim >= 0);
  assert.ok(result.claimedRunIds.slice(replacementClaim).every((id) => id === 'run-2'));
  assert.equal(result.serviceCloses, 1, 'the service closes only at normal worker shutdown');
  assert.equal(
    result.logs.some((entry) => entry.kind === 'worker_failed'),
    false,
  );
}

test('worker survives cleanup expiring an ambiguously committed claim', async () => {
  const result = await runRecoveryScenario('ambiguous-claim');
  assert.equal(result.orphanCleaned, true, 'the five-minute orphan lease was cleaned up');
  assertRecovered(result);
});

test('worker re-registers when a peer expires its heartbeat during a database outage', async () => {
  assertRecovered(await runRecoveryScenario('expired-heartbeat'));
});

test('worker refreshes its heartbeat before cleanup after a game longer than two minutes', async () => {
  const result = await runRecoveryScenario('long-game');
  assert.equal(result.exitCode, 0, JSON.stringify(result.logs));
  assert.deepEqual(result.cleanupTimes, [0, 180_000], 'cleanup runs after the long game');
  assert.equal(result.registrations.length, 1, 'a healthy worker keeps its original run');
  assert.equal(result.registrations[0]!.status, 'running', 'cleanup must not fence the worker');
  assert.deepEqual(result.executedRunIds, ['run-1', 'run-1']);
  assert.deepEqual(result.stoppedRunIds, ['run-1']);
  assert.equal(result.serviceCloses, 1);
  assert.equal(
    result.logs.some((entry) => entry.kind === 'worker_stale_tasks_cleaned'),
    false,
  );
});

type DrainScenario = 'plays-two' | 'hung-game' | 'hung-game-limit-lifted' | 'sigterm';

// The scheduled job, with a game that never ends: what it does then is the
// whole point of its limits, and no real game can be made to hang on cue.
async function runDrainScenario(kind: DrainScenario) {
  let now = 0;
  const logs: Record<string, unknown>[] = [];
  const aborted: string[] = [];
  const stopped: string[][] = [];
  const handlers = new Map<string, () => void>();
  let claims = 0;
  const openTimers = new Set<object>();
  const fakeProcess = {
    env: {
      DATABASE_URL: 'postgres://worker-test.invalid/worker-test',
      ...(kind === 'hung-game-limit-lifted' ? { WORKER_GAME_MAX_MINUTES: '0' } : {}),
    } as Record<string, string>,
    argv: ['node', 'worker.ts', '--execute', '--drain'],
    pid: 123,
    exitCode: 0,
    on: (signal: string, handler: () => void) => handlers.set(signal, handler),
    exit: () => assert.fail('unexpected process.exit'),
  };
  const never = (what: string) => () => assert.fail(`a drain must not start ${what}`);
  const timer = (run: () => boolean) => {
    const handle = { unref: () => openTimers.delete(handle) };
    openTimers.add(handle);
    const step = () => {
      if (!openTimers.has(handle)) return;
      if (run()) openTimers.delete(handle);
      else setImmediate(step);
    };
    setImmediate(step);
    return handle;
  };
  const modules: Record<string, unknown> = {
    'node:http': { createServer: never('a health listener') },
    'node:os': { hostname: () => 'test-worker' },
    pg: {
      default: {
        Client: class {
          async connect() {}
          async end() {}
        },
      },
    },
    './worker-db.js': {
      createWorkerPool: () => ({ end: async () => undefined }),
      isWorkerDbConnectionError,
    },
    './engine-experiments.js': {
      registerWorkerRun: async () => ({ id: 'run-1' }),
      heartbeatWorkerRun: async () => ({ id: 'run-1' }),
      cleanupStaleEngineGameTasks: async () => ({}),
      claimNextEngineGameTask: async () => {
        claims += 1;
        return claims <= 2 ? { id: `task-${claims}`, claimToken: 'claim' } : null;
      },
      abortClaimedEngineGameTask: async (
        _pool: unknown,
        id: string,
        _token: string,
        reason: string,
      ) => aborted.push(`${id}:${reason}`),
      finishEngineGameTask: () => assert.fail('a given-up game is aborted, not failed'),
      stopWorkerRun: async (_pool: unknown, _id: string, ...rest: string[]) => stopped.push(rest),
    },
    './engine-runner.js': {
      runRandomLegalEngineGame: async () => {
        if (kind === 'plays-two') return { gameId: 'game', status: 'completed', plyCount: 9 };
        if (kind === 'sigterm') setImmediate(() => handlers.get('SIGTERM')!());
        if (kind === 'hung-game-limit-lifted') {
          // Ten hours, then it ends by itself.
          while (now < 36_000_000) await new Promise((resolve) => setImmediate(resolve));
          return { gameId: 'game', status: 'completed', plyCount: 9 };
        }
        return new Promise(() => undefined);
      },
    },
    './engine-service.js': { startEngineHttpService: never('the HTTP service') },
    './live-engine-warmup.js': { warmupLiveEnginePools: never('the engine pools') },
    './migrate.js': { runMigrations: async () => [] },
    './obs.js': { startObservability: never('the service metrics') },
    './python-pool.js': { disposeAllPythonPools: () => undefined },
    './variant-eve-registry.js': { eveWorkerCapabilities: () => ({}) },
  };
  await runInNewContext(`(async () => { ${workerSource}\n })()`, {
    exports: {},
    require: (name: string) => {
      assert.ok(Object.hasOwn(modules, name), `unexpected dependency: ${name}`);
      return modules[name];
    },
    process: fakeProcess,
    console: { log: (line: string) => logs.push(JSON.parse(line)) },
    Error,
    Date: class extends Date {
      static override now() {
        return now;
      }
    },
    setInterval: (callback: () => void) =>
      timer(() => {
        // A minute passes per look, except while the shutdown grace is measured.
        now += kind === 'sigterm' ? 0 : 60_000;
        callback();
        return false;
      }),
    clearInterval: (handle: object) => openTimers.delete(handle),
    setTimeout: (callback: () => void, ms: number) =>
      timer(() => {
        now += ms;
        callback();
        return true;
      }),
    clearTimeout: (handle: object) => openTimers.delete(handle),
  });
  const last = logs.find((entry) => entry.kind === 'worker_stopped');
  return { exitCode: fakeProcess.exitCode, aborted, stopped, claims, last, openTimers, now };
}

test('a drain plays the queue and exits without the service, the pools or a listener', async () => {
  const result = await runDrainScenario('plays-two');
  assert.equal(result.exitCode, 0);
  assert.equal(result.last?.reason, 'queue-empty');
  assert.equal(result.last?.processedTasks, 2);
  assert.deepEqual(result.stopped, [['stopped']], 'the run is closed, not left to go stale');
  assert.equal(result.openTimers.size, 0, 'no timer holds the process open');
});

test('a hung game is given up after an hour and the run fails', async () => {
  const result = await runDrainScenario('hung-game');
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.aborted, ['task-1:game-time-limit']);
  assert.deepEqual(result.stopped, [['failed', 'game-time-limit']]);
  assert.equal(result.claims, 1, 'no second game beside the one still running');
  assert.equal(result.now, 3_600_000);
  assert.equal(result.openTimers.size, 0);
});

test('the per-game limit can be lifted', async () => {
  const result = await runDrainScenario('hung-game-limit-lifted');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.aborted, []);
});

test('SIGTERM during a game releases its claim and exits cleanly', async () => {
  const result = await runDrainScenario('sigterm');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.aborted, ['task-1:worker-shutdown']);
  assert.deepEqual(result.stopped, [['stopped']]);
  assert.equal(result.last?.reason, 'shutdown');
  assert.equal(result.claims, 1);
  assert.equal(result.now, 45_000, 'after the grace, before the drain window closes');
});
