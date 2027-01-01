import assert from 'node:assert/strict';
import test from 'node:test';
import { collectEngines, collectWeeklyTrend } from './persistence-mistboard-readout.js';

type Call = { sql: string; params: unknown[] };
function fakeDb(calls: Call[]) {
  return {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: [] };
    },
  } as never;
}

test('engine tasks are read for the period being reported, and a backfill reads no live state', async () => {
  const calls: Call[] = [];
  await collectEngines(fakeDb(calls), {
    asOf: new Date('2026-11-16T00:00:00Z'),
    now: new Date('2026-12-02T10:00:00Z'),
    backfill: true,
  });
  const tasks = calls.find((call) => call.sql.includes('engine_game_tasks'));
  assert.ok(tasks);
  assert.deepEqual(tasks.params, [
    new Date('2026-11-09T00:00:00Z'),
    new Date('2026-11-16T00:00:00Z'),
    true,
  ]);
  // Waiting tasks and stale ratings are the live moment, not the past week.
  assert.ok(!calls.some((call) => call.sql.includes("status = 'queued'")));
  assert.equal(calls.length, 1);
});

test('a live run still counts queued and running tasks and the ones left waiting', async () => {
  const calls: Call[] = [];
  const now = new Date('2026-12-02T10:00:00Z');
  await collectEngines(fakeDb(calls), { asOf: now, now }).catch(() => undefined);
  const tasks = calls.find((call) => call.sql.includes('engine_game_tasks'));
  assert.equal(tasks?.params[2], false);
  assert.deepEqual(calls.find((call) => call.sql.includes("waiting.status = 'queued'"))?.params, [
    now,
    3,
  ]);
});

test('the trend ends at the Monday on or before the period end', async () => {
  const calls: Call[] = [];
  await collectWeeklyTrend(fakeDb(calls), new Date('2026-12-02T10:00:00Z'));
  assert.deepEqual(calls[0]?.params, [new Date('2026-11-30T00:00:00Z'), 8]);
  assert.match(calls[0]?.sql ?? '', /ended_at < \$1/);
});
