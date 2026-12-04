import assert from 'node:assert/strict';
import test from 'node:test';
import { DRAIN_LOST_EXIT, sleepJumpThresholdMs, waitForDrainToZero } from './drain-wait.mjs';

// A fake clock the injected sleep advances: `jumps` maps a poll number (1-based)
// to the extra wall time that passes during that sleep, i.e. the machine slept.
function fakeClock({ jumps = {} } = {}) {
  let t = 1_000_000;
  let sleeps = 0;
  return {
    now: () => t,
    sleep: async (ms) => {
      sleeps += 1;
      t += ms + (jumps[sleeps] ?? 0);
    },
    get sleeps() {
      return sleeps;
    },
  };
}

function statuses(bodies) {
  const calls = [];
  return {
    calls,
    fetchStatus: async () => {
      const body = bodies[Math.min(calls.length, bodies.length - 1)];
      calls.push(body);
      return { status: 200, body };
    },
  };
}

const quiet = { log: () => {}, logError: () => {} };

test('drain wait returns once active games reach zero', async () => {
  const clock = fakeClock();
  const server = statuses([
    { activeGames: 1, restartAt: 5 },
    { activeGames: 0, restartAt: 5 },
  ]);
  const result = await waitForDrainToZero({
    initialActive: 2,
    windowMs: 900_000,
    pollMs: 30_000,
    fetchStatus: server.fetchStatus,
    now: clock.now,
    sleep: clock.sleep,
    ...quiet,
  });
  assert.deepEqual(result, { remainingActive: 0 });
  assert.equal(server.calls.length, 2);
});

test('drain wait fails fast when the server reports restartAt null', async () => {
  const clock = fakeClock();
  const server = statuses([
    { activeGames: 3, restartAt: 5 },
    { activeGames: 3, restartAt: null },
    { activeGames: 3, restartAt: 5 },
  ]);
  await assert.rejects(
    waitForDrainToZero({
      initialActive: 3,
      windowMs: 900_000,
      pollMs: 30_000,
      fetchStatus: server.fetchStatus,
      now: clock.now,
      sleep: clock.sleep,
      ...quiet,
    }),
    (err) => err.exitCode === DRAIN_LOST_EXIT && /restartAt is null/.test(err.message),
  );
  // Stopped on the second poll, not at the end of the 15-minute window.
  assert.equal(server.calls.length, 2);
});

test('drain wait fails fast when the wall clock jumps (the machine slept)', async () => {
  // Second sleep: 30s poll plus 40 minutes asleep.
  const clock = fakeClock({ jumps: { 2: 40 * 60_000 } });
  const server = statuses([{ activeGames: 3, restartAt: 5 }]);
  await assert.rejects(
    waitForDrainToZero({
      initialActive: 3,
      windowMs: 900_000,
      pollMs: 30_000,
      fetchStatus: server.fetchStatus,
      now: clock.now,
      sleep: clock.sleep,
      ...quiet,
    }),
    (err) => err.exitCode === DRAIN_LOST_EXIT && /machine slept/.test(err.message),
  );
  // The post-wake status read never happens: the drain may already be gone.
  assert.equal(server.calls.length, 1);
});

test('a late timer inside the threshold is not read as sleep', async () => {
  // 50s late on a 30s poll: under the 90s threshold, so it is just a slow tick.
  assert.equal(sleepJumpThresholdMs(30_000), 90_000);
  const clock = fakeClock({ jumps: { 1: 50_000 } });
  const server = statuses([{ activeGames: 0, restartAt: 5 }]);
  const result = await waitForDrainToZero({
    initialActive: 1,
    windowMs: 900_000,
    pollMs: 30_000,
    fetchStatus: server.fetchStatus,
    now: clock.now,
    sleep: clock.sleep,
    ...quiet,
  });
  assert.equal(result.remainingActive, 0);
});

test('drain wait still ends at the window with games left', async () => {
  const clock = fakeClock();
  const server = statuses([{ activeGames: 1, restartAt: 5 }]);
  const result = await waitForDrainToZero({
    initialActive: 1,
    windowMs: 90_000,
    pollMs: 30_000,
    fetchStatus: server.fetchStatus,
    now: clock.now,
    sleep: clock.sleep,
    ...quiet,
  });
  assert.equal(result.remainingActive, 1);
  assert.equal(clock.sleeps, 3);
});
