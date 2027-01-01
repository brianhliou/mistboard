// Railway deploy settings that only show their worth on a restart, so nothing
// else would catch them drifting (#477). The engine-worker holds live games'
// seats in memory: a deploy that SIGKILLs it mid-turn, or swaps traffic before
// the replacement has warmed its engines, forfeits bot games.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { engineWorkerDeployIssues, readRailwayServiceConfig } from './lib/railway-config.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// .railway/<service>.json (#980); railway-config-sync.test.mjs keeps the
// legacy Config as Code files equal to them until the cutover.
const readService = (service) => readRailwayServiceConfig(repoRoot, service);
const engineService = readFileSync(resolve(repoRoot, 'apps/server/src/engine-service.ts'), 'utf8');
const worker = readFileSync(resolve(repoRoot, 'apps/server/src/worker.ts'), 'utf8');

function maxWorkerWatchdogMs() {
  const match = engineService.match(/const MAX_ENGINE_SERVICE_TIMEOUT_MS = ([\d_]+);/);
  assert.ok(match, 'engine-service.ts declares MAX_ENGINE_SERVICE_TIMEOUT_MS');
  return Number(match[1].replaceAll('_', ''));
}

test('engine-worker starts node directly, so SIGTERM reaches the worker', () => {
  const { deploy } = readService('engine-worker');
  // The default `npm start` runs node under `sh -c`, which drops SIGTERM: the
  // same failure web had until 2026-09-26 (runbook § Graceful shutdown).
  assert.match(deploy?.startCommand, /^node scripts\/start\.mjs( --drain)?$/);
});

test('engine-worker drains longer than the longest turn the worker will run', () => {
  const { deploy } = readService('engine-worker');
  const watchdogS = maxWorkerWatchdogMs() / 1000;
  assert.ok(
    deploy?.drainingSeconds > watchdogS,
    `drainingSeconds (${deploy?.drainingSeconds}) must exceed the ${watchdogS}s turn cap`,
  );
});

test('the always-on worker is healthy only once its engines are warm', () => {
  assert.match(engineService, /const HEALTH_PATH = '\/health';/);
  const warmup = worker.indexOf('await warmupLiveEnginePools(');
  const bind = worker.indexOf('engineHttpService = await startEngineHttpService(');
  assert.ok(warmup > 0 && bind > 0, 'worker.ts warms its pools and starts the service');
  assert.ok(warmup < bind, 'the port binds only after warmup, so /health means "can serve a move"');
});

const ALWAYS_ON = {
  startCommand: 'node scripts/start.mjs',
  healthcheckPath: '/health',
  healthcheckTimeout: 120,
  drainingSeconds: 75,
};
const HOURLY = {
  cronSchedule: '17 * * * *',
  restartPolicyType: 'NEVER',
  startCommand: 'node scripts/start.mjs --drain',
  healthcheckPath: null,
  healthcheckTimeout: null,
  drainingSeconds: 75,
};

test('engine-worker has the settings of one mode, never a mix of the two', () => {
  assert.deepEqual(engineWorkerDeployIssues(readService('engine-worker').deploy), []);
  assert.deepEqual(engineWorkerDeployIssues(ALWAYS_ON), []);
  assert.deepEqual(engineWorkerDeployIssues({ ...ALWAYS_ON, restartPolicyType: 'ON_FAILURE' }), []);
  assert.deepEqual(engineWorkerDeployIssues(HOURLY), []);
  const planted = [
    // A cron whose worker never exits: Railway skips every later run.
    [{ ...HOURLY, startCommand: ALWAYS_ON.startCommand }, /--drain/],
    // A drain nothing schedules: the queue is played once.
    [{ ...HOURLY, cronSchedule: null }, /always-on/],
    [{ ...HOURLY, healthcheckPath: '/health' }, /health check/],
    [{ ...HOURLY, restartPolicyType: 'ON_FAILURE' }, /never a restart/],
    [{ ...HOURLY, cronSchedule: '* * * * *' }, /once an hour/],
    [{ ...HOURLY, cronSchedule: '0 * * * *' }, /off the hour/],
    [{ ...ALWAYS_ON, healthcheckPath: null }, /\/health/],
    [{ ...ALWAYS_ON, healthcheckTimeout: 5 }, /healthcheckTimeout/],
    [{ ...ALWAYS_ON, restartPolicyType: 'NEVER' }, /restarts/],
  ];
  for (const [deploy, message] of planted) {
    assert.match(engineWorkerDeployIssues(deploy).join('; '), message, JSON.stringify(deploy));
  }
});

test('a stopped drain releases its game before Railway kills it', () => {
  const grace = Number(
    worker.match(/const DRAIN_SHUTDOWN_GRACE_MS = ([\d_]+);/)?.[1].replaceAll('_', ''),
  );
  assert.ok(grace > 0, 'worker.ts declares DRAIN_SHUTDOWN_GRACE_MS');
  const { drainingSeconds } = readService('engine-worker').deploy;
  assert.ok(grace / 1000 + 15 <= drainingSeconds, `${grace} ms against ${drainingSeconds} s`);
});
