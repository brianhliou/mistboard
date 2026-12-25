import { afterEach, expect, it, vi } from 'vitest';
import { ffqBanqiEngineOptions, setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import {
  loadRuntimeEngineRosters,
  resetRuntimeEngineRosterLoadForTests,
} from './playable-engines-fetch.js';

afterEach(() => {
  resetRuntimeEngineRosterLoadForTests();
  setFFQBanqiEngineOptions([]);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// Regression (2026-12-19): one failed roster fetch was cached for the life of
// the tab, so every later page offered no bot until a reload.
it('does not keep a failed roster load: the next caller fetches again', async () => {
  vi.stubEnv('DEV', true);
  vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
  let up = false;
  const roster = [{ id: 'misty-ffq-banqi-level-4', label: 'Misty L4' }];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      up
        ? Response.json({ engines: [], ffqBanqiEngines: roster })
        : new Response('', { status: 503 }),
    ),
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const failed = loadRuntimeEngineRosters();
  await vi.advanceTimersByTimeAsync(60_000);
  await failed;
  expect(ffqBanqiEngineOptions() ?? []).toEqual([]);
  up = true;
  await loadRuntimeEngineRosters();
  expect(ffqBanqiEngineOptions()).toEqual(roster);
});
