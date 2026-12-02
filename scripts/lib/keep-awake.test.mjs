import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { keepAwakeForRelease, parsePmsetOnBattery } from './keep-awake.mjs';

const AC =
  "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining\n";
const BATTERY =
  "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t64%; discharging; 3:12 remaining\n";

function fakes({ pmset = AC } = {}) {
  const spawned = [];
  const warnings = [];
  return {
    spawned,
    warnings,
    deps: {
      pid: 4242,
      spawn: (cmd, args) => {
        spawned.push([cmd, ...args]);
        const child = new EventEmitter();
        child.unref = () => {};
        return child;
      },
      spawnSync: () => ({ status: 0, stdout: pmset }),
      warn: (line) => warnings.push(line),
      log: () => {},
    },
  };
}

test('on darwin the release starts caffeinate tied to its own pid', () => {
  const f = fakes();
  const result = keepAwakeForRelease({ ...f.deps, platform: 'darwin' });
  assert.deepEqual(f.spawned, [['caffeinate', '-is', '-w', '4242']]);
  assert.equal(result.caffeinated, true);
  assert.equal(result.onBattery, false);
  assert.deepEqual(f.warnings, []);
});

test('on darwin on battery it warns but still caffeinates', () => {
  const f = fakes({ pmset: BATTERY });
  const result = keepAwakeForRelease({ ...f.deps, platform: 'darwin' });
  assert.equal(result.caffeinated, true);
  assert.equal(result.onBattery, true);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /battery/);
});

test('off macOS neither caffeinate nor pmset is run', () => {
  const f = fakes();
  let pmsetCalls = 0;
  const result = keepAwakeForRelease({
    ...f.deps,
    platform: 'linux',
    spawnSync: () => {
      pmsetCalls += 1;
      return { status: 0, stdout: BATTERY };
    },
  });
  assert.deepEqual(f.spawned, []);
  assert.equal(pmsetCalls, 0);
  assert.equal(result.caffeinated, false);
  assert.match(result.skipped, /linux/);
});

test('a caffeinate spawn that throws is a warning, not a failure', () => {
  const f = fakes();
  const result = keepAwakeForRelease({
    ...f.deps,
    platform: 'darwin',
    spawn: () => {
      throw new Error('ENOENT');
    },
  });
  assert.equal(result.caffeinated, false);
  assert.match(f.warnings[0], /caffeinate failed/);
});

test('pmset output parses to battery, AC or unknown', () => {
  assert.equal(parsePmsetOnBattery(BATTERY), true);
  assert.equal(parsePmsetOnBattery(AC), false);
  assert.equal(parsePmsetOnBattery('No batteries'), null);
});
