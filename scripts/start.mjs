import { spawn } from 'node:child_process';

const serviceName = process.env.RAILWAY_SERVICE_NAME ?? '';
const processKind = process.env.MISTBOARD_PROCESS ?? 'web';
const workerProcess = serviceName === 'engine-worker' || processKind === 'worker';
// The fog-only engine service: no DB, no loops, so its host can sleep it.
const fogEngineProcess = serviceName === 'fog-engine' || processKind === 'fog-engine';
// `--drain` is the scheduled job: play the queued games and exit. Without it the
// worker is the always-on service. Chosen by the service's start command.
const workerMode = process.argv.includes('--drain') ? '--drain' : '--loop';
const args = fogEngineProcess
  ? ['apps/server/dist/fog-engine-main.js']
  : workerProcess
    ? ['apps/server/dist/worker.js', '--execute', workerMode]
    : ['apps/server/dist/main.js'];

// Trial, 2026-12-26: the web process grows from about 0.6 GB after a restart to
// 1.0-1.3 GB in a day or two while its JS heap stays flat. glibc keeps freed
// memory in per-thread arenas; capping them tests whether that is the growth.
// glibc reads the variable at process start, so the --import can drop it before
// any engine is spawned: a multi-threaded engine must not inherit the cap.
const webProcess = !fogEngineProcess && !workerProcess;
const nodeArgs = webProcess
  ? ['--import', 'data:text/javascript,delete process.env.MALLOC_ARENA_MAX', ...args]
  : args;
const env = webProcess
  ? { ...process.env, MALLOC_ARENA_MAX: process.env.MALLOC_ARENA_MAX ?? '2' }
  : process.env;

const child = spawn(process.execPath, nodeArgs, { stdio: 'inherit', env });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
