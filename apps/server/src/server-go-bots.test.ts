import assert from 'node:assert/strict';
import test from 'node:test';
import { goBotMoveBudget, goKatagoFailureEvent } from './server-go-bots.js';

const at = { roomId: 'go_budget', ply: 30, engineId: 'go-katago-level-8' };
const blitz = (remainingMs: number) => ({
  remainingMs,
  incrementMs: 0,
  initialMs: 30_000,
  correspondence: false,
});

// Prod game go_27dd05f1 lost on time at 30+0: the bot thought about 1.5 s a
// move whatever its clock said.
test('at 30+0 the bot budget shrinks with the bank and stays inside it', () => {
  const healthy = goBotMoveBudget(blitz(30_000), at);
  assert.ok(healthy.searchMs > 500 && healthy.searchMs <= 2_000, `${healthy.searchMs}`);

  let previous = healthy.searchMs;
  for (const remainingMs of [20_000, 10_000, 5_000, 3_000, 1_500, 800]) {
    const budget = goBotMoveBudget(blitz(remainingMs), at);
    assert.ok(budget.searchMs <= previous, `search grows at ${remainingMs}`);
    previous = budget.searchMs;
    // The hard deadline, the search and the reply hold all fit in the bank.
    assert.ok(budget.limitMs < remainingMs, `limit ${budget.limitMs} of ${remainingMs}`);
    assert.ok(budget.searchMs <= budget.limitMs);
    assert.ok(budget.holdMs <= budget.searchMs);
  }
  const nearlyEmpty = goBotMoveBudget(blitz(1_500), at);
  assert.ok(nearlyEmpty.searchMs <= 100, `${nearlyEmpty.searchMs}`);
  assert.ok(nearlyEmpty.limitMs <= 1_000);
});

test('time spent waiting for the engine to start comes out of the bank', () => {
  const fresh = goBotMoveBudget(blitz(3_000), at);
  const waited = goBotMoveBudget(blitz(3_000), { ...at, waitedMs: 1_500 });
  assert.ok(waited.limitMs < 1_500, `${waited.limitMs}`);
  assert.ok(waited.searchMs <= fresh.searchMs);
});

test('an untimed game searches the full budget', () => {
  const budget = goBotMoveBudget(
    { remainingMs: null, incrementMs: 0, initialMs: null, correspondence: false },
    at,
  );
  assert.equal(budget.searchMs, 2_000);
  assert.ok(budget.limitMs >= 3_000);
});

test('a KataGo failure aborts before both sides have moved, else forfeits the bot seat', () => {
  const state = (moveNumber: number) => ({ id: 'go_fail', moveNumber }) as never;
  assert.deepEqual(goKatagoFailureEvent(state(1), 'black', 5), {
    type: 'game-aborted',
    at: 5,
    roomId: 'go_fail',
    reason: 'engine-unavailable',
  });
  assert.deepEqual(goKatagoFailureEvent(state(2), 'white', 5), {
    type: 'seat-forfeited',
    at: 5,
    roomId: 'go_fail',
    color: 'white',
  });
});
