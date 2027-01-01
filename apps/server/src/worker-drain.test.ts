// The engine worker as a scheduled job, end to end: the real process against the
// test database. Railway skips a scheduled run while the last one is still
// going, so a worker that plays its games and then does not exit would stop the
// queue for good.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './variant-tenant/register-tenants.js';
import {
  type BotVsBotVariantPlan,
  botVsBotLiveDeps,
  createBotVsBotScheduler,
} from './bot-vs-bot-scheduler.js';
import {
  abortClaimedEngineGameTask,
  claimNextEngineGameTask,
  createEngineGameTask,
  createExperimentJob,
  registerWorkerRun,
} from './engine-experiments.js';
import { getPool } from './persistence-db.js';
import { collectEngines } from './persistence-mistboard-readout.js';
import {
  assert,
  definePersistenceTests,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import { eveAdapterFor } from './variant-eve-registry.js';

// Variants whose random mover needs no engine binary.
const VARIANTS = ['xiangqi', 'jieqi', 'fortress-xiangqi'];

function randomPlan(variant: string): BotVsBotVariantPlan {
  const engineId = eveAdapterFor(variant)!.randomEngineId!;
  return {
    variant,
    targetActive: 1,
    maxPlies: 200,
    calibrationRatio: 0,
    dailyMax: 1,
    ladder: [engineId],
    anchorEngineId: null,
    requiredCapability: null,
    forcedPairing: { redEngineId: engineId, blackEngineId: engineId },
  };
}

async function queueOneGameEach(variants: string[]): Promise<void> {
  await createBotVsBotScheduler({
    ...botVsBotLiveDeps,
    enabled: () => true,
    config: () => ({ plans: variants.map(randomPlan), skipped: [] }),
    log: () => undefined,
  }).tick();
}

type Run = { code: number | null; signal: string | null; logs: Record<string, unknown>[] };

function runWorker(env: Record<string, string> = {}): Promise<Run> {
  const source = import.meta.url.endsWith('.ts');
  const entry = fileURLToPath(new URL(source ? './worker.ts' : './worker.js', import.meta.url));
  const child = spawn(
    process.execPath,
    [...(source ? ['--import', 'tsx'] : []), entry, '--execute', '--drain'],
    {
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: TEST_DATABASE_URL,
        // The always-on worker would bind these; a job must not.
        PORT: '1',
        MISTBOARD_ENGINE_SERVICE_PORT: '1',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
      // A worker that plays its games and never exits fails here.
      timeout: 60_000,
      killSignal: 'SIGKILL',
    },
  );
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      const logs = out
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      resolve({ code, signal, logs });
    });
  });
}

const last = (run: Run) => run.logs.at(-1);

async function taskStatuses(): Promise<Record<string, number>> {
  const { rows } = await getPool().query<{ status: string; count: number }>(
    'SELECT status, count(*)::int AS count FROM engine_game_tasks GROUP BY status',
  );
  return Object.fromEntries(rows.map((row) => [row.status, row.count]));
}

definePersistenceTests('worker drain', () => {
  test('one run plays every queued variant, closes its worker row and exits by itself', async () => {
    await queueOneGameEach(VARIANTS);
    assert.deepEqual(await taskStatuses(), { queued: VARIANTS.length });

    const run = await runWorker();
    assert.deepEqual([run.code, run.signal], [0, null], JSON.stringify(run.logs));
    assert.deepEqual(await taskStatuses(), { completed: VARIANTS.length });
    const { rows: games } = await getPool().query<{ variant: string }>(
      `SELECT variant FROM games WHERE status = 'completed' AND mode = 'eve' ORDER BY variant`,
    );
    assert.deepEqual(
      games.map((game) => game.variant),
      [...VARIANTS].sort(),
    );
    assert.equal(last(run)?.kind, 'worker_stopped', 'nothing had to force the exit');
    assert.equal(last(run)?.reason, 'queue-empty');
    assert.equal(last(run)?.processedTasks, VARIANTS.length);
    const { rows: workers } = await getPool().query(
      'SELECT status, stopped_at IS NOT NULL AS closed, failure_reason FROM engine_worker_runs',
    );
    assert.deepEqual(workers, [{ status: 'stopped', closed: true, failure_reason: null }]);

    // The next hour, with nothing queued.
    const idle = await runWorker();
    assert.deepEqual([idle.code, last(idle)?.processedTasks], [0, 0]);
  });

  test('the time limit stops new games and 0 lifts it', async () => {
    await queueOneGameEach(['xiangqi']);
    const limited = await runWorker({ WORKER_DRAIN_MAX_MINUTES: '0.000001' });
    assert.deepEqual([limited.code, last(limited)?.reason], [0, 'time-limit']);
    assert.deepEqual(await taskStatuses(), { queued: 1 }, 'the game waits for the next run');
    const lifted = await runWorker({ WORKER_DRAIN_MAX_MINUTES: '0' });
    assert.deepEqual([lifted.code, last(lifted)?.reason], [0, 'queue-empty']);
    assert.deepEqual(await taskStatuses(), { completed: 1 });
  });

  test('something left open cannot keep a finished run alive', async () => {
    // The planted leak: a timer that holds the event loop open for good.
    const leak = encodeURIComponent('setInterval(() => {}, 60_000)');
    const run = await runWorker({ NODE_OPTIONS: `--import=data:text/javascript,${leak}` });
    assert.deepEqual([run.code, run.signal], [0, null], JSON.stringify(run.logs));
    assert.equal(last(run)?.kind, 'worker_exit_forced', 'and it says so');
  });

  test('a run that cannot reach the database exits non-zero', async () => {
    const run = await runWorker({ DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none' });
    assert.equal(run.code, 1);
    assert.equal(last(run)?.kind, 'worker_failed');
  });

  test('giving up a claimed game aborts the game and the task and closes the job', async () => {
    await queueOneGameEach(['xiangqi']);
    const worker = await registerWorkerRun(getPool(), { provider: 'local' });
    const task = await claimNextEngineGameTask(getPool(), {
      workerRunId: worker.id,
      workerId: 'test',
      provider: 'local',
    });
    await getPool().query(
      `INSERT INTO games (room_id, variant, mode, status, ply_count, started_at)
       VALUES ('given-up', 'xiangqi', 'eve', 'running', 0, now())`,
    );
    await getPool().query(`UPDATE engine_game_tasks SET game_id = 'given-up' WHERE id = $1`, [
      task!.id,
    ]);
    await assert.rejects(
      abortClaimedEngineGameTask(getPool(), task!.id, 'someone-else', 'worker-shutdown'),
      /not claimed by this worker/,
    );
    await abortClaimedEngineGameTask(getPool(), task!.id, task!.claimToken!, 'worker-shutdown');
    assert.deepEqual(await taskStatuses(), { aborted: 1 });
    const { rows } = await getPool().query(
      `SELECT status, termination, aborted_reason FROM games WHERE room_id = 'given-up'`,
    );
    assert.deepEqual(rows, [
      { status: 'aborted', termination: 'worker-aborted', aborted_reason: 'worker-shutdown' },
    ]);
  });

  test('the readout counts games the worker stopped taking, not ones in a moving line', async () => {
    const job = await createExperimentJob(getPool(), {
      purpose: 'calibration',
      targetGames: 9,
      config: {},
    });
    let index = 0;
    const task = async (hoursWaiting: number, startedHoursAgo?: number) => {
      const { id } = await createEngineGameTask(getPool(), {
        jobId: job.id,
        gameIndex: index++,
        seed: index,
        timeControl: { kind: 'none' },
      });
      await getPool().query(
        `UPDATE engine_game_tasks
            SET scheduled_at = now() - $2::int * interval '1 hour',
                started_at = now() - $3::int * interval '1 hour',
                finished_at = now() - $3::int * interval '1 hour',
                status = CASE WHEN $3::int IS NULL THEN 'queued' ELSE 'completed' END
          WHERE id = $1`,
        [id, hoursWaiting, startedHoursAgo ?? null],
      );
      return id;
    };
    const unclaimed = async () => {
      const now = new Date();
      return (await collectEngines(getPool(), { asOf: now, now })).unclaimedTasks;
    };

    await task(2);
    assert.equal(await unclaimed(), 0, 'up to three hours is a wait');

    // The planted failure: queued four hours ago and the worker has not run since.
    await task(4);
    assert.equal(await unclaimed(), 1);

    // A later game was played an hour ago, so the worker runs and passes this one
    // over (its engine is missing): still owed.
    await task(3, 1);
    assert.equal(await unclaimed(), 1);

    // A long batch: a game ahead of it started within three hours, so the line moves.
    await task(5, 1);
    assert.equal(await unclaimed(), 0);
  });
});
