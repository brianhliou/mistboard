import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReadoutCliArgs, readoutCliPlan } from './report-mistboard-readout-args.js';

// Wednesday 2026-12-02; the last completed week ended Monday 2026-11-30.
const now = new Date('2026-12-02T10:00:00Z');

test('--period-end builds a weekly for that completed week', async () => {
  const args = parseReadoutCliArgs({ 'period-end': '2026-11-16' }, now);
  assert.equal(args.trigger, 'weekly');
  assert.equal(args.periodEnd?.toISOString(), '2026-11-16T00:00:00.000Z');
  const plan = await readoutCliPlan(args, now, async () => {
    throw new Error('a backfill must not resolve auto');
  });
  assert.deepEqual(plan, { trigger: 'weekly', now, periodEnd: args.periodEnd });
  // The current week's own Monday is completed and allowed.
  assert.equal(
    parseReadoutCliArgs({ 'period-end': '2026-11-30' }, now).periodEnd?.toISOString(),
    '2026-11-30T00:00:00.000Z',
  );
});

test('--period-end refuses a non-Monday, a future week, a bad date and another trigger', () => {
  assert.throws(() => parseReadoutCliArgs({ 'period-end': '2026-11-17' }, now), /Monday/);
  assert.throws(() => parseReadoutCliArgs({ 'period-end': '2026-12-07' }, now), /completed week/);
  assert.throws(() => parseReadoutCliArgs({ 'period-end': '2026-02-30' }, now), /real date/);
  assert.throws(() => parseReadoutCliArgs({ 'period-end': '11/16/2026' }, now), /YYYY-MM-DD/);
  assert.throws(
    () => parseReadoutCliArgs({ 'period-end': '2026-11-16', trigger: 'daily' }, now),
    /leave out --trigger/,
  );
});

test('auto on the CLI asks the store which cadence is missing', async () => {
  const args = parseReadoutCliArgs({ trigger: 'auto' }, now);
  assert.equal((await readoutCliPlan(args, now, async () => 'weekly')).trigger, 'weekly');
  assert.equal((await readoutCliPlan(args, now, async () => 'daily')).trigger, 'daily');
  assert.equal(parseReadoutCliArgs({}, now).trigger, 'manual');
});
