import { createServer, type Server } from 'node:http';
import { hostname } from 'node:os';
import pg from 'pg';
import {
  abortClaimedEngineGameTask,
  claimNextEngineGameTask,
  cleanupStaleEngineGameTasks,
  type EngineGameTask,
  finishEngineGameTask,
  heartbeatWorkerRun,
  reconcileExperimentJob,
  registerWorkerRun,
  releaseEngineGameTaskClaim,
  stopWorkerRun,
} from './engine-experiments.js';
import { runRandomLegalEngineGame } from './engine-runner.js';
import { type EngineHttpService, startEngineHttpService } from './engine-service.js';
import { warmupLiveEnginePools } from './live-engine-warmup.js';
import { runMigrations } from './migrate.js';
import { startObservability } from './obs.js';
import { disposeAllPythonPools } from './python-pool.js';
import { eveWorkerCapabilities } from './variant-eve-registry.js';
import { createWorkerPool, isWorkerDbConnectionError } from './worker-db.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required to run the engine worker');
  process.exit(1);
}

const provider = process.env.WORKER_PROVIDER ?? 'local';
const providerRunId = process.env.WORKER_PROVIDER_RUN_ID ?? null;
const workerId = process.env.WORKER_ID ?? `${hostname()}:${process.pid}`;
const execute = process.argv.includes('--execute');
const loop = process.argv.includes('--loop');
// The scheduled job (`start.mjs --drain` on a Railway cron): play what is queued,
// one game after another, and exit. No HTTP service, no pool warmup, no health
// listener. `--loop` is the always-on service.
const drain = process.argv.includes('--drain');
if (loop && drain) {
  console.error('--loop and --drain are different ways to run the worker; pass one');
  process.exit(1);
}
const dryRun = !execute;
const repeat = loop || (drain && !dryRun);
const maxTasks =
  parsePositiveInteger(process.env.WORKER_MAX_TASKS) ?? (repeat ? Number.POSITIVE_INFINITY : 1);
// How long a drain keeps claiming new games. The game in hand always finishes.
// 0 lifts the limit, for a one-off run of a big batch.
const drainLimitMs = minutesFromEnv(process.env.WORKER_DRAIN_MAX_MINUTES, 50);
// A game that outlasts this is given up: Railway skips every later run while one
// is still going, so a hung game would otherwise stop the queue for good. 0 lifts it.
const drainGameLimitMs = minutesFromEnv(process.env.WORKER_GAME_MAX_MINUTES, 60);
// After SIGTERM the game in hand gets this long, then its claim is released.
// Must stay under drainingSeconds (.railway/engine-worker.json), or the SIGKILL
// comes first and the claim waits for the next run's cleanup.
const DRAIN_SHUTDOWN_GRACE_MS = 45_000;
// A drain exits by itself once everything is closed. Past this, it says what was
// still open and exits anyway.
const DRAIN_EXIT_GRACE_MS = 5_000;
const idleSleepMs = parsePositiveInteger(process.env.WORKER_IDLE_SLEEP_MS) ?? 5_000;
const cleanupIntervalMs = parsePositiveInteger(process.env.WORKER_CLEANUP_INTERVAL_MS) ?? 60_000;
// engine_games, plus one flag per variant whose engine is a binary this image may
// lack (banqi-engine, jungle-engine: railpack fetches them behind build flags).
// A scheduled game of such a variant requires its flag, so a worker without the
// binary never claims it (#488).
const workerCapabilities = { engine_games: true, ...eveWorkerCapabilities() };
const workerResourceLimits = {
  concurrency: Number.parseInt(process.env.WORKER_CONCURRENCY ?? '1', 10),
};
const engineHttpEnabled = loop && process.env.MISTBOARD_ENGINE_HTTP_DISABLED !== '1';
const engineHttpPort =
  parsePositiveInteger(process.env.MISTBOARD_ENGINE_SERVICE_PORT) ??
  parsePositiveInteger(process.env.PORT) ??
  3001;
const engineHttpHost = process.env.MISTBOARD_ENGINE_SERVICE_HOST ?? '::';
// Railway's deploy healthcheck probes PORT. When the engine service listens on
// MISTBOARD_ENGINE_SERVICE_PORT instead, a health-only listener answers there,
// bound after warmup like the service itself, so "healthy" still means "can
// serve a move" (#477).
const railwayHealthPort = parsePositiveInteger(process.env.PORT);

const pool = createWorkerPool({ connectionString: databaseUrl });
let engineHttpService: EngineHttpService | null = null;
let engineHttpClosing: Promise<void> | null = null;
let healthServer: Server | null = null;
let stopObs: (() => void) | null = null;
let activeWorkerRunId: string | null = null;
let activeTask: EngineGameTask | null = null;
let shuttingDown = false;
let onShutdown: (() => void) | null = null;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    shuttingDown = true;
    log('worker_shutdown_requested', { signal });
    stopObservability();
    void closeEngineHttpService();
    onShutdown?.();
  });
}

try {
  if (engineHttpEnabled) {
    // R1-prevent: warm the live engine pool(s) BEFORE binding the port, so the
    // worker self-test (FOW_WORKER_SELFTEST) runs at deploy time. If an engine
    // can't actually serve a move (e.g. Stockfish missing — the move-1 forfeit,
    // room 81e7b246), we refuse to come up: the port never binds, the bad deploy
    // fails, and the previous healthy worker keeps serving. No broken config
    // reaches a live game.
    await warmupLiveEnginePools(log);
    engineHttpService = await startEngineHttpService({
      host: engineHttpHost,
      port: engineHttpPort,
    });
    if (railwayHealthPort !== null && railwayHealthPort !== engineHttpPort && !shuttingDown) {
      healthServer = await startHealthListener(engineHttpHost, railwayHealthPort);
    }
    stopObs = startObservability({ roomCount: () => 0, wsClientCount: () => 0 });
  }
  const startedAt = Date.now();
  await migrate(databaseUrl);
  await cleanupStaleTasks();
  let nextCleanupAt = Date.now() + cleanupIntervalMs;

  const workerRunOptions = {
    provider,
    providerRunId,
    capabilities: workerCapabilities,
    resourceLimits: workerResourceLimits,
  };
  let workerRun = await registerWorkerRun(pool, workerRunOptions);
  activeWorkerRunId = workerRun.id;

  log('worker_started', {
    workerRunId: workerRun.id,
    workerId,
    provider,
    providerRunId,
    dryRun,
    loop,
    drain,
    maxTasks: Number.isFinite(maxTasks) ? maxTasks : 'unbounded',
    capabilities: workerCapabilities,
  });
  // Say so once when a binary is missing: that variant's scheduled games will
  // wait in the queue until a worker that has it comes up.
  const missingEngines = Object.entries(workerCapabilities)
    .filter(([, present]) => !present)
    .map(([capability]) => capability);
  if (missingEngines.length > 0) {
    log('worker_engine_binaries_missing', { capabilities: missingEngines });
  }

  let processedTasks = 0;
  let abandonedGame: string | null = null;
  let stopReason = 'max-tasks';
  while (!shuttingDown && processedTasks < maxTasks) {
    if (drain && Date.now() - startedAt >= drainLimitMs) {
      stopReason = 'time-limit';
      break;
    }
    let task: EngineGameTask | null;
    try {
      try {
        await heartbeatWorkerRun(pool, workerRun.id);
      } catch (err) {
        if (
          !repeat ||
          !(err instanceof Error) ||
          err.message !== `worker run ${workerRun.id} is not active`
        ) {
          throw err;
        }
        // Cleanup (ours or a peer's) may fence this run after an outage or
        // an unacknowledged claim expires. Keep going and use
        // a fresh run for subsequent claims; never revive the fenced run.
        const previousWorkerRunId = workerRun.id;
        workerRun = await registerWorkerRun(pool, workerRunOptions);
        activeWorkerRunId = workerRun.id;
        log('worker_run_reregistered', { previousWorkerRunId, workerRunId: workerRun.id });
      }

      // Refresh our heartbeat first so cleanup cannot fence us after a long game.
      if (Date.now() >= nextCleanupAt) {
        await cleanupStaleTasks();
        nextCleanupAt = Date.now() + cleanupIntervalMs;
      }

      task = await claimNextEngineGameTask(pool, {
        workerRunId: workerRun.id,
        workerId,
        provider,
        providerRunId,
        capabilities: workerCapabilities,
      });
    } catch (err) {
      if (!loop || !isWorkerDbConnectionError(err)) throw err;
      log('worker_db_poll_retry', {
        workerRunId: workerRun.id,
        error: (err as Error).message,
        retryMs: idleSleepMs,
      });
      await sleep(idleSleepMs);
      continue;
    }
    activeTask = task;

    if (!task) {
      log('worker_no_task', { workerRunId: workerRun.id });
      if (!loop) {
        stopReason = 'queue-empty';
        break;
      }
      await sleep(idleSleepMs);
      continue;
    }

    log('worker_task_claimed', {
      workerRunId: workerRun.id,
      taskId: task.id,
      jobId: task.jobId,
      gameIndex: task.gameIndex,
      dryRun,
    });

    if (dryRun) {
      await releaseEngineGameTaskClaim(pool, task.id, task.claimToken!, { decrementAttempt: true });
      log('worker_task_released', {
        workerRunId: workerRun.id,
        taskId: task.id,
        reason: 'dry-run',
      });
    } else {
      try {
        const game = runRandomLegalEngineGame(pool, task);
        const result = drain ? await finishedOrGivenUp(game) : await game;
        if (typeof result === 'string') {
          // The abandoned game is still running in this process: play no other.
          if (!shuttingDown) abandonedGame = result;
          await abortClaimedEngineGameTask(pool, task.id, task.claimToken!, result);
          log('worker_task_aborted', {
            workerRunId: workerRun.id,
            taskId: task.id,
            reason: result,
          });
        } else {
          log('worker_task_finished', {
            workerRunId: workerRun.id,
            taskId: task.id,
            gameId: result.gameId,
            status: result.status,
            plyCount: result.plyCount,
          });
        }
      } catch (taskErr) {
        const error = (taskErr as Error).message;
        await finishFailedTask(task, error);
        log('worker_task_failed', {
          workerRunId: workerRun.id,
          taskId: task.id,
          error,
        });
      }
    }

    processedTasks += 1;
    activeTask = null;
    if (abandonedGame) throw new Error(abandonedGame);
    if (!repeat) break;
  }

  // A clean exit closes the run's row, so it never reads as a dead worker.
  await stopWorkerRun(pool, workerRun.id, 'stopped');
  activeWorkerRunId = null;
  log('worker_stopped', {
    workerRunId: workerRun.id,
    processedTasks,
    shuttingDown,
    reason: shuttingDown ? 'shutdown' : stopReason,
  });
} catch (err) {
  const error = (err as Error).message;
  if (activeTask?.claimToken) {
    await finishFailedTask(activeTask, error);
  }
  if (activeWorkerRunId) {
    try {
      await stopWorkerRun(pool, activeWorkerRunId, 'failed', error);
    } catch (stopErr) {
      log('worker_stop_failed', { error: (stopErr as Error).message });
    }
  }
  log('worker_failed', { error });
  process.exitCode = 1;
} finally {
  if (drain) forceExitIfStuck();
  stopObservability();
  // Waits for in-flight turns when SIGTERM already started the close: the
  // python pools must outlive the last move they are computing.
  await closeEngineHttpService();
  disposeAllPythonPools();
  await pool.end();
}

async function migrate(connectionString: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const applied = await runMigrations(client);
    if (applied.length > 0) log('worker_migrations_applied', { applied });
  } finally {
    await client.end();
  }
}

async function cleanupStaleTasks(): Promise<void> {
  const cleanup = await cleanupStaleEngineGameTasks(pool);
  if (hasStaleCleanupWork(cleanup)) {
    log('worker_stale_tasks_cleaned', cleanup);
  }
}

function hasStaleCleanupWork(
  cleanup: Awaited<ReturnType<typeof cleanupStaleEngineGameTasks>>,
): boolean {
  return (
    cleanup.retried > 0 ||
    cleanup.failed > 0 ||
    cleanup.aborted > 0 ||
    cleanup.failedWorkerRuns > 0 ||
    cleanup.staleWorkerRuns > 0
  );
}

async function finishFailedTask(task: EngineGameTask, error: string): Promise<void> {
  if (!task.claimToken) return;
  try {
    await finishEngineGameTask(pool, task.id, task.claimToken, 'failed', error);
    await reconcileExperimentJob(pool, task.jobId);
  } catch (finishErr) {
    log('worker_task_failure_record_failed', { error: (finishErr as Error).message });
  }
}

function parsePositiveInteger(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function minutesFromEnv(value: string | undefined, fallbackMinutes: number): number {
  const parsed = value?.trim() ? Number(value) : fallbackMinutes;
  const minutes = Number.isFinite(parsed) && parsed >= 0 ? parsed : fallbackMinutes;
  return minutes === 0 ? Number.POSITIVE_INFINITY : minutes * 60_000;
}

/**
 * The game's result, or the reason it was given up: it outlasted the per-game
 * limit, or a shutdown's grace ran out. The timer also holds the event loop
 * open, which nothing else does in a drain: idle engine children are unref'd.
 */
function finishedOrGivenUp<T>(game: Promise<T>): Promise<T | string> {
  // Given up or not, a late failure must not become an unhandled rejection.
  game.catch(() => undefined);
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let graceTimer: NodeJS.Timeout | undefined;
    const watch = setInterval(() => {
      if (Date.now() - startedAt >= drainGameLimitMs) settle(() => resolve('game-time-limit'));
    }, 1_000);
    const settle = (done: () => void) => {
      clearInterval(watch);
      clearTimeout(graceTimer);
      onShutdown = null;
      done();
    };
    onShutdown = () => {
      graceTimer ??= setTimeout(
        () => settle(() => resolve('worker-shutdown')),
        DRAIN_SHUTDOWN_GRACE_MS,
      );
    };
    if (shuttingDown) onShutdown();
    game.then(
      (result) => settle(() => resolve(result)),
      (err) => settle(() => reject(err)),
    );
  });
}

/** Unref'd: it only fires when something else is keeping the process alive. */
function forceExitIfStuck(): void {
  setTimeout(() => {
    log('worker_exit_forced', { open: process.getActiveResourcesInfo() });
    process.exit();
  }, DRAIN_EXIT_GRACE_MS).unref();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Idempotent: SIGTERM starts the close and the main loop's `finally` awaits
 * the same promise, so in-flight turns finish before the pools are disposed.
 * Railway's drainingSeconds (.railway/engine-worker.json) bounds the wait.
 */
function closeEngineHttpService(): Promise<void> {
  const service = engineHttpService;
  const health = healthServer;
  engineHttpService = null;
  healthServer = null;
  // Nothing new to close (a second call, or SIGTERM before the port bound):
  // hand back the close already in flight.
  if (!service && !health) return engineHttpClosing ?? Promise.resolve();
  const previous = engineHttpClosing ?? Promise.resolve();
  engineHttpClosing = previous.then(async () => {
    health?.close();
    health?.closeIdleConnections();
    if (!service) return;
    const startedAt = Date.now();
    try {
      await service.close();
      log('engine_http_stopped', { port: service.port, drain_ms: Date.now() - startedAt });
    } catch (err) {
      log('engine_http_stop_failed', { error: (err as Error).message });
    }
  });
  return engineHttpClosing;
}

function startHealthListener(host: string, port: number): Promise<Server> {
  const server = createServer((req, res) => {
    const draining = shuttingDown || engineHttpService === null;
    const ok = req.method === 'GET' && req.url === '/health' && !draining;
    const status = ok ? 200 : req.url === '/health' ? 503 : 404;
    const body = JSON.stringify(ok ? { ok: true, service: 'engine-worker' } : { ok: false });
    res.writeHead(status, {
      'content-length': Buffer.byteLength(body),
      'content-type': 'application/json; charset=utf-8',
    });
    res.end(body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      log('engine_health_listener_started', { port });
      resolve(server);
    });
  });
}

function stopObservability(): void {
  if (!stopObs) return;
  const stop = stopObs;
  stopObs = null;
  stop();
}

function log(kind: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ level: 'info', kind, at: new Date().toISOString(), ...data }));
}
