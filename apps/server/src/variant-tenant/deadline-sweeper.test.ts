import assert from 'node:assert/strict';
import test from 'node:test';
import { startTenantDeadlineSweeper } from './deadline-sweeper.js';
import type { VariantTenantRegistration } from './registry.js';

// Tick routing only — enforcement semantics are pinned in deadline.test.ts,
// and the registry lookup itself in registry.test.ts. Dependencies are
// injected so no process-global registration leaks into other suites.

function registrationStub(
  swept: string[],
  options: { failFor?: string } = {},
): VariantTenantRegistration {
  return {
    kind: 'sweeper-test-tenant',
    gameSpecId: 'sweeper-test-tenant',
    roomIdPrefix: 'sweeptest_',
    ownsSpecRouting: true,
    errorPrefix: 'sweeper_test_tenant',
    enabled: () => true,
    rooms: new Map(),
    activeGameCount: () => 0,
    getOrLoadRoom: async () => null,
    attachWebSocket: async () => {
      throw new Error('unexpected ws attach in sweeper test');
    },
    clearRuntimeTimers: () => {},
    pauseOnShutdown: async () => 0,
    clearRooms: () => {},
    http: {
      matchesCreateRequest: () => false,
      handleCreate: async () => {
        throw new Error('unexpected http create in sweeper test');
      },
    },
    lobby: null,
    sweepDueDeadline: async (roomId) => {
      if (roomId === options.failFor) throw new Error(`sweep failed for ${roomId}`);
      swept.push(roomId);
    },
    createCorrespondenceGameForSeek: null,
  };
}

test('the sweeper routes due rows to their registration and survives failures', async () => {
  const swept: string[] = [];
  const registration = registrationStub(swept, { failFor: 'sweeptest_boom' });
  const sweeper = startTenantDeadlineSweeper({
    intervalMs: 3_600_000,
    isPersistenceInitialized: () => true,
    listDue: async () => [
      { roomId: 'sweeptest_a', gameSpecId: 'sweeper-test-tenant' },
      { roomId: 'sweeptest_boom', gameSpecId: 'sweeper-test-tenant' },
      { roomId: 'orphan_room', gameSpecId: 'gone-tenant' },
      { roomId: 'sweeptest_b', gameSpecId: 'sweeper-test-tenant' },
    ],
    listExpiredInvites: async () => [
      { roomId: 'sweeptest_invite', gameSpecId: 'sweeper-test-tenant' },
      { roomId: 'sweeptest_a', gameSpecId: 'sweeper-test-tenant' },
    ],
    registrationFor: (roomId) => (roomId.startsWith('sweeptest_') ? registration : null),
  });
  try {
    await sweeper.tick();
  } finally {
    sweeper.stop();
  }

  // The failing room and the orphan row are logged and skipped; every other
  // due row is still swept in order.
  assert.deepEqual(swept, ['sweeptest_a', 'sweeptest_b', 'sweeptest_invite']);
});

test('the sweeper sends inbox notices on the same tick after turn digests', async () => {
  const calls: string[] = [];
  const sweeper = startTenantDeadlineSweeper({
    intervalMs: 3_600_000,
    isPersistenceInitialized: () => true,
    listDue: async () => [],
    listExpiredInvites: async () => [],
    registrationFor: () => null,
    warnDeadlines: async () => {
      calls.push('warn');
    },
    digestTurns: async () => {
      calls.push('digest');
    },
    emailInbox: async (at) => {
      assert.equal(at.getTime(), 123456);
      calls.push('inbox');
    },
    emailWeekly: async (at) => {
      assert.equal(at.getTime(), 123456);
      calls.push('weekly');
    },
    now: () => 123456,
    sweepExpiredSeeks: async () => {
      calls.push('sweep');
      return 3;
    },
  });
  try {
    await sweeper.tick();
  } finally {
    sweeper.stop();
  }

  // The digest sees this tick's warnings. The weekly email paces itself, so it
  // runs after everything that has a clock on it.
  assert.deepEqual(calls, ['warn', 'digest', 'inbox', 'sweep', 'weekly']);
});

test('inbox failures do not delay reclaim or future ticks, and digest failures do not skip inbox', async () => {
  let inboxCalls = 0;
  let reclaimCalls = 0;
  let weeklyCalls = 0;
  const sweeper = startTenantDeadlineSweeper({
    intervalMs: 3_600_000,
    isPersistenceInitialized: () => true,
    listDue: async () => [],
    listExpiredInvites: async () => [],
    warnDeadlines: async () => {},
    digestTurns: async () => {
      throw new Error('digest unavailable');
    },
    emailInbox: async () => {
      inboxCalls++;
      throw new Error('inbox unavailable');
    },
    sweepExpiredSeeks: async () => {
      reclaimCalls++;
      return 0;
    },
    emailWeekly: async () => {
      weeklyCalls++;
      throw new Error('weekly unavailable');
    },
  });
  try {
    await sweeper.tick();
    await sweeper.tick();
  } finally {
    sweeper.stop();
  }
  assert.equal(inboxCalls, 2);
  assert.equal(reclaimCalls, 2);
  assert.equal(weeklyCalls, 2);
});

test('a failing expired-seek sweep is swallowed, not propagated', async () => {
  let warned = false;
  const sweeper = startTenantDeadlineSweeper({
    intervalMs: 3_600_000,
    isPersistenceInitialized: () => true,
    listDue: async () => [],
    listExpiredInvites: async () => [],
    registrationFor: () => null,
    warnDeadlines: async () => {
      warned = true;
    },
    sweepExpiredSeeks: async () => {
      throw new Error('reap boom');
    },
  });
  try {
    await sweeper.tick(); // must not throw
  } finally {
    sweeper.stop();
  }

  assert.equal(warned, true);
});

test('the sweeper does nothing while persistence is uninitialized', async () => {
  let listed = 0;
  let emailed = 0;
  const sweeper = startTenantDeadlineSweeper({
    intervalMs: 3_600_000,
    isPersistenceInitialized: () => false,
    listDue: async () => {
      listed += 1;
      return [];
    },
    registrationFor: () => null,
    emailInbox: async () => {
      emailed++;
    },
  });
  try {
    await sweeper.tick();
  } finally {
    sweeper.stop();
  }

  assert.equal(listed, 0);
  assert.equal(emailed, 0);
});
