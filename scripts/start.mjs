import { spawn } from 'node:child_process';

const serviceName = process.env.RAILWAY_SERVICE_NAME ?? '';
const processKind = process.env.MISTBOARD_PROCESS ?? 'web';
const workerProcess = serviceName === 'engine-worker' || processKind === 'worker';
// The fog-only engine service: no DB, no loops, so its host can sleep it.
const fogEngineProcess = serviceName === 'fog-engine' || processKind === 'fog-engine';
const args = fogEngineProcess
  ? ['apps/server/dist/fog-engine-main.js']
  : workerProcess
    ? ['apps/server/dist/worker.js', '--execute', '--loop']
    : ['apps/server/dist/main.js'];

const child = spawn(process.execPath, args, { stdio: 'inherit' });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
