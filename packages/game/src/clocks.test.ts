import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceClock,
  clockPolicyKindFor,
  createClock,
  LAG_COMPENSATION,
  lagCreditForMove,
  nextClockForMove,
} from './clocks.js';
import { correspondenceTimeControl, DAY_MS } from './time-controls.js';
import type { ClockState } from './types.js';

// A clock already armed and ticking for white — the post-first-moves state
// the per-move transition operates on.
function armedClock(at: number, initialMs: number, incrementMs = 0): ClockState {
  return { ...createClock(at, initialMs, incrementMs), activeColor: 'white', runningSince: at };
}

test('clockPolicyKindFor selects days-per-move only when the allowance is present', () => {
  assert.equal(clockPolicyKindFor(undefined), 'live');
  assert.equal(clockPolicyKindFor(null), 'live');
  assert.equal(clockPolicyKindFor({}), 'live');
  assert.equal(clockPolicyKindFor({ daysPerMove: 3 }), 'days-per-move');
  assert.equal(clockPolicyKindFor(correspondenceTimeControl(1)), 'days-per-move');
});

test('days-per-move resets the mover to the full allowance after a completed move', () => {
  const clock = armedClock(0, 3 * DAY_MS);
  const next = advanceClock(
    clock,
    DAY_MS,
    'white',
    { type: 'playing', turn: 'black' },
    'days-per-move',
  );
  assert.ok(next);
  assert.equal(next.remainingMs.white, 3 * DAY_MS);
  assert.equal(next.remainingMs.black, 3 * DAY_MS);
  assert.equal(next.activeColor, 'black');
  assert.equal(next.runningSince, DAY_MS);
});

test('the default live policy still banks remaining time plus increment', () => {
  const clock = armedClock(0, 3 * DAY_MS, 5_000);
  const next = advanceClock(clock, DAY_MS, 'white', { type: 'playing', turn: 'black' });
  assert.ok(next);
  assert.equal(next.remainingMs.white, 2 * DAY_MS + 5_000);
});

test('days-per-move keeps the spent value on a game-ending move', () => {
  const clock = armedClock(0, 3 * DAY_MS);
  const next = advanceClock(
    clock,
    DAY_MS,
    'white',
    { type: 'finished', winner: 'white', reason: 'king-captured' },
    'days-per-move',
  );
  assert.ok(next);
  assert.equal(next.remainingMs.white, 2 * DAY_MS);
  assert.equal(next.activeColor, null);
  assert.equal(next.runningSince, null);
});

test('pregame arming is shared across policies', () => {
  const frozen = createClock(0, 3 * DAY_MS, 0);
  const afterWhite = nextClockForMove(
    frozen,
    10,
    'white',
    1,
    { type: 'playing', turn: 'black' },
    'days-per-move',
  );
  assert.ok(afterWhite);
  assert.equal(afterWhite.runningSince, null);
  const armed = nextClockForMove(
    afterWhite,
    20,
    'black',
    1,
    { type: 'playing', turn: 'white' },
    'days-per-move',
  );
  assert.ok(armed);
  assert.equal(armed.activeColor, 'white');
  assert.equal(armed.runningSince, 20);
  assert.equal(armed.remainingMs.white, 3 * DAY_MS);
  assert.equal(armed.remainingMs.black, 3 * DAY_MS);
});

// ── Lag compensation (#1411) ────────────────────────────────────────────────

const playing = (turn: 'white' | 'black') => ({ type: 'playing' as const, turn });

test('lag compensation: a move with a 300 ms reported lag is charged 300 ms less', () => {
  const clock = armedClock(0, 60_000, 0);
  const plain = nextClockForMove(clock, 5_000, 'white', 3, playing('black'));
  const lagged = nextClockForMove(clock, 5_000, 'white', 3, playing('black'), 'live', 300);
  assert.equal(plain?.remainingMs.white, 55_000);
  assert.equal(lagged?.remainingMs.white, 55_300);
  assert.equal(lagged?.runningSince, 5_000, 'the opponent still starts paying at arrival');
  assert.equal(lagCreditForMove(clock, 'white', 5_000, 300), 300);
});

test('lag compensation: a forged 10 s lag gains at most the per-move cap and the quota', () => {
  let clock: ClockState | undefined = armedClock(0, 600_000, 0);
  let at = 0;
  const credits: number[] = [];
  // White claims 10 s on every move after a 5 s think; black reports nothing.
  for (let i = 0; i < 4; i += 1) {
    at += 5_000;
    const credit = lagCreditForMove(clock, 'white', at, 10_000);
    assert.ok(credit !== undefined);
    credits.push(credit);
    clock = nextClockForMove(clock, at, 'white', 3, playing('black'), 'live', credit);
    at += 5_000;
    clock = nextClockForMove(clock, at, 'black', 3, playing('white'));
  }
  // Quota 1000 -> 500 -> 500 ...: the cap bounds the first, the refill the rest.
  assert.deepEqual(credits, [
    LAG_COMPENSATION.perMoveCapMs,
    LAG_COMPENSATION.quotaGainPerMoveMs,
    LAG_COMPENSATION.quotaGainPerMoveMs,
    LAG_COMPENSATION.quotaGainPerMoveMs,
  ]);
  assert.equal(clock?.remainingMs.white, 600_000 - 4 * 5_000 + 2_500);
  assert.equal(clock?.remainingMs.black, 600_000 - 4 * 5_000, 'no credit for the silent side');
});

test('lag compensation: the quota refills over moves and holds at its maximum', () => {
  let clock: ClockState | undefined = armedClock(0, 600_000, 0);
  let at = 0;
  const quotas: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    at += 5_000;
    clock = nextClockForMove(clock, at, 'white', 3, playing('black'), 'live', 100);
    quotas.push(clock?.lagQuotaMs?.white ?? -1);
    at += 5_000;
    clock = nextClockForMove(clock, at, 'black', 3, playing('white'));
  }
  assert.deepEqual(quotas, [1_400, 1_800, 2_200, 2_600, 3_000, 3_000]);
  // A full quota still pays at most the per-move cap.
  assert.ok(clock);
  assert.equal(lagCreditForMove(clock, 'white', at + 5_000, 10_000), 1_000);
});

test('lag compensation: the credit never exceeds the time elapsed on the move', () => {
  const clock = armedClock(0, 60_000, 0);
  assert.equal(lagCreditForMove(clock, 'white', 200, 900), 200);
  const next = nextClockForMove(clock, 200, 'white', 3, playing('black'), 'live', 900);
  assert.equal(next?.remainingMs.white, 60_000, 'a credit can refund the move, never add time');
});

test('lag compensation: a missing or garbage lag credits nothing and leaves the clock as before', () => {
  const clock = armedClock(0, 60_000, 0);
  const plain = nextClockForMove(clock, 5_000, 'white', 3, playing('black'));
  for (const garbage of [undefined, null, -300, 0, Number.NaN, Number.POSITIVE_INFINITY, '300']) {
    assert.equal(lagCreditForMove(clock, 'white', 5_000, garbage), undefined, String(garbage));
    const next = nextClockForMove(
      clock,
      5_000,
      'white',
      3,
      playing('black'),
      'live',
      garbage as number,
    );
    assert.deepEqual(next, plain, String(garbage));
  }
});

test('lag compensation: correspondence, a frozen clock and the waiting side get no credit', () => {
  const clock = armedClock(0, 3 * DAY_MS, 0);
  assert.equal(lagCreditForMove(clock, 'white', DAY_MS, 300, 'days-per-move'), undefined);
  assert.equal(lagCreditForMove(clock, 'black', DAY_MS, 300), undefined);
  assert.equal(lagCreditForMove(createClock(0, 60_000, 0), 'white', 5_000, 300), undefined);
  const next = nextClockForMove(clock, DAY_MS, 'white', 3, playing('black'), 'days-per-move', 300);
  assert.equal(next?.remainingMs.white, 3 * DAY_MS);
  assert.equal(next?.lagQuotaMs, undefined);
});
