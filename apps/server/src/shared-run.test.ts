import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedRun } from './persistence-admin-metrics.js';

test('callers join the run that is going; a finished or failed run is not reused', async () => {
  const finish: Array<(value: number) => void> = [];
  const get = sharedRun(() => new Promise<number>((resolve) => finish.push(resolve)));
  const both = Promise.all([get(), get()]);
  assert.equal(finish.length, 1);
  finish[0]?.(1);
  assert.deepEqual(await both, [1, 1]);
  const next = get();
  assert.equal(finish.length, 2);
  finish[1]?.(2);
  assert.equal(await next, 2);

  let runs = 0;
  const flaky = sharedRun(async () => {
    runs += 1;
    if (runs === 1) throw new Error('down');
    return runs;
  }, 1_000);
  await assert.rejects(flaky(), /down/);
  assert.equal(await flaky(), 2);
});

test('a kept result is handed back until its time is up', async () => {
  let now = 0;
  let runs = 0;
  const get = sharedRun(
    async () => {
      runs += 1;
      return runs;
    },
    1_000,
    () => now,
  );
  assert.equal(await get(), 1);
  now = 999;
  assert.equal(await get(), 1);
  now = 1_000;
  assert.equal(await get(), 2);
});
