// The memory-arena cap is for the web server process alone: set when it starts,
// gone before it can spawn an engine, and never on the other two services.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const startScript = resolve(dirname(fileURLToPath(import.meta.url)), 'start.mjs');

// start.mjs spawns entry points relative to the cwd, so stubs stand in for them.
// `initial` is the environment the process was started with (what glibc reads);
// `engine` is what a child it spawns would inherit.
const STUB = `
const { execFileSync, spawnSync } = require('node:child_process');
const read = 'process.stdout.write(String(process.env.MALLOC_ARENA_MAX))';
const engine = execFileSync(process.execPath, ['-e', read], { encoding: 'utf8' });
const own = spawnSync('ps', ['eww', '-o', 'command=', '-p', String(process.pid)], { encoding: 'utf8' });
const initial = /(?:^|\\s)MALLOC_ARENA_MAX=(\\S+)/.exec(own.stdout)?.[1] ?? 'undefined';
console.log(JSON.stringify({ entry: require('node:path').basename(__filename), initial, engine, args: process.argv.slice(2) }));
`;

function start(overrides, args = []) {
  const root = mkdtempSync(join(tmpdir(), 'mistboard-start-'));
  try {
    const dist = join(root, 'apps/server/dist');
    mkdirSync(dist, { recursive: true });
    for (const name of ['main.js', 'worker.js', 'fog-engine-main.js']) {
      writeFileSync(join(dist, name), STUB);
    }
    const env = { ...process.env, ...overrides };
    if (!('MALLOC_ARENA_MAX' in overrides)) delete env.MALLOC_ARENA_MAX;
    if (!('RAILWAY_SERVICE_NAME' in overrides)) delete env.RAILWAY_SERVICE_NAME;
    if (!('MISTBOARD_PROCESS' in overrides)) delete env.MISTBOARD_PROCESS;
    return JSON.parse(
      execFileSync(process.execPath, [startScript, ...args], { cwd: root, env, encoding: 'utf8' }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('web starts with the arena cap and its engines do not inherit it', () => {
  assert.deepEqual(start({}), { entry: 'main.js', initial: '2', engine: 'undefined', args: [] });
});

test('a value set on the service wins over the default', () => {
  assert.equal(start({ MALLOC_ARENA_MAX: '4' }).initial, '4');
});

test('the engine worker and the fog engine start without the cap', () => {
  for (const [name, entry, args] of [
    ['engine-worker', 'worker.js', ['--execute', '--loop']],
    ['fog-engine', 'fog-engine-main.js', []],
  ]) {
    assert.deepEqual(start({ RAILWAY_SERVICE_NAME: name }), {
      entry,
      initial: 'undefined',
      engine: 'undefined',
      args,
    });
  }
});

test('--drain makes the engine worker a job, and means nothing to the other services', () => {
  const args = (name) => start({ RAILWAY_SERVICE_NAME: name }, ['--drain']).args;
  assert.deepEqual(args('engine-worker'), ['--execute', '--drain']);
  assert.deepEqual(args('web'), []);
  assert.deepEqual(args('fog-engine'), []);
});
