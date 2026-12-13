import assert from 'node:assert/strict';
import test from 'node:test';

import { lowClockEmergencyMs, lowClockReserveMs, turnAllowanceMs } from './engine-low-clock.js';
import { replyPace } from './engine-reply-pacing.js';
import { budgetForMove, liveBotMoveTime } from './engine-time-budget.js';

// Fortress Strongest tier: node budget 800k anchors strength; movetime is the
// latency ceiling. Time controls in play: 1+1, 3+2, 5+5.
const CEIL = 6_000;

test('at 1+0 and 1+1 the bot always moves, and a pace hold stays within the turn allowance', () => {
  for (const incrementMs of [0, 1_000]) {
    let remainingMs = 60_000;
    for (let move = 0; move < 200; move++) {
      const input = {
        engineId: 'pikafish-xiangqi-level-8',
        roomId: 'reserve-regression',
        ply: move * 2,
        legalCount: 40,
        initialMs: 60_000,
        remainingMs,
        incrementMs,
        ceilingMs: CEIL,
        flatReserveMs: 1_000,
        floorMs: 50,
        engineVsEngine: false,
        pacingEnabled: true,
        variant: 'xiangqi',
      };
      const computeMs = liveBotMoveTime({ ...input, rule: 'flat' }).movetimeMs;
      assert.ok(computeMs > 0, `1+${incrementMs / 1000} move ${move}: movetime ${computeMs}`);
      const pace = replyPace({ ...input, computeMs, cp: null, mate: null, enabled: true });
      const allowanceMs = turnAllowanceMs(input);
      if (pace.waitMs > 0) {
        assert.ok(
          computeMs + pace.waitMs <= allowanceMs,
          `hold over the allowance at move ${move}`,
        );
        assert.ok(
          remainingMs - computeMs - pace.waitMs >= lowClockEmergencyMs('xiangqi'),
          `hold into the emergency band at move ${move}`,
        );
      }
      remainingMs -= computeMs;
      assert.ok(remainingMs > 0, `1+${incrementMs / 1000} move ${move}: ${remainingMs}`);
      remainingMs -= pace.waitMs;
      remainingMs += incrementMs;
    }
  }
});

test('disabled pacing, EvE and correspondence retain the existing flat budget', () => {
  const input = {
    engineId: 'pikafish-xiangqi-level-8',
    roomId: 'exclusions',
    ply: 20,
    legalCount: 40,
    initialMs: 60_000,
    remainingMs: 60_000,
    incrementMs: 1_000,
    ceilingMs: CEIL,
    flatReserveMs: 1_000,
    floorMs: 50,
    engineVsEngine: false,
  };
  // Every rule spends only the bank over the low-clock reserve; the reserve
  // (9.8 s here) also stands in for the 1 s flat margin.
  const reserveMs = lowClockReserveMs({ ...input, variant: 'xiangqi' });
  const expected = budgetForMove({
    ...input,
    remainingMs: input.remainingMs - reserveMs,
    reserveMs: 0,
  }).computeBudgetMs;
  for (const excluded of [
    { pacingEnabled: false },
    { pacingEnabled: true, engineVsEngine: true },
    { pacingEnabled: true, correspondence: true },
    { pacingEnabled: true, variant: 'unknown' },
  ]) {
    assert.equal(liveBotMoveTime({ ...input, ...excluded, rule: 'flat' }).movetimeMs, expected);
  }
});

test('queue waits come off the clock before the budget is allocated', () => {
  const input = {
    engineId: 'pikafish-xiangqi-level-8',
    roomId: 'queue',
    ply: 40,
    legalCount: 40,
    initialMs: 60_000,
    remainingMs: 14_000,
    waitedMs: 1_900,
    incrementMs: 1_000,
    ceilingMs: CEIL,
    flatReserveMs: 1_000,
    floorMs: 50,
    engineVsEngine: false,
    pacingEnabled: true,
    variant: 'xiangqi',
    rule: 'flat' as const,
  };
  const reserveMs = lowClockReserveMs(input);
  const expected = budgetForMove({
    remainingMs: 14_000 - 1_900 - reserveMs,
    incrementMs: 1_000,
    ceilingMs: CEIL,
    reserveMs: 0,
    floorMs: 50,
  }).computeBudgetMs;
  assert.equal(liveBotMoveTime(input).movetimeMs, expected);
  assert.ok(expected < liveBotMoveTime({ ...input, waitedMs: 0 }).movetimeMs);
  // A wait that takes the clock to the reserve leaves the cheapest move.
  assert.equal(liveBotMoveTime({ ...input, waitedMs: 14_000 - reserveMs }).lowClock, true);
});

test('untimed game thinks for the full ceiling', () => {
  const b = budgetForMove({ remainingMs: null, incrementMs: 0, ceilingMs: CEIL });
  assert.equal(b.computeBudgetMs, CEIL);
  assert.ok(b.watchdogTimeoutMs >= CEIL);
});

test('healthy clock (5+5 start) lets the budget reach toward the ceiling', () => {
  // 300s bank / 30 moves ≈ 10s → clamped to the 6s ceiling.
  const b = budgetForMove({ remainingMs: 300_000, incrementMs: 5_000, ceilingMs: CEIL });
  assert.equal(b.computeBudgetMs, CEIL);
});

test('blitz start (3+2) allocates proportionally under the ceiling', () => {
  // (180000-1000)/30 ≈ 5967 + 0.8*2000 = 1600 → 7567, clamped to 6000.
  const b = budgetForMove({ remainingMs: 180_000, incrementMs: 2_000, ceilingMs: CEIL });
  assert.equal(b.computeBudgetMs, CEIL);
});

test('bullet start (1+1) is smaller but still substantial', () => {
  // (60000-1000)/30 ≈ 1967 + 0.8*1000 = 800 → ~2767.
  const b = budgetForMove({ remainingMs: 60_000, incrementMs: 1_000, ceilingMs: CEIL });
  assert.ok(b.computeBudgetMs > 2_000 && b.computeBudgetMs < 3_200, `got ${b.computeBudgetMs}`);
});

test('increment increases the budget', () => {
  const noInc = budgetForMove({ remainingMs: 60_000, incrementMs: 0, ceilingMs: CEIL });
  const withInc = budgetForMove({ remainingMs: 60_000, incrementMs: 3_000, ceilingMs: CEIL });
  assert.ok(withInc.computeBudgetMs > noInc.computeBudgetMs);
});

test('time pressure shrinks the budget and never exceeds usable clock', () => {
  // 2.5s left, 1s reserve → 1.5s usable: 50 ms share less 50 ms overhead, so the
  // clock-scaled floor (2500/60 ≈ 42 ms) holds.
  const b = budgetForMove({
    remainingMs: 2_500,
    incrementMs: 0,
    ceilingMs: CEIL,
    reserveMs: 1_000,
  });
  assert.ok(b.computeBudgetMs <= 1_500, `budget ${b.computeBudgetMs} exceeds usable 1500`);
  assert.equal(b.computeBudgetMs, 42);
});

test('severe time pressure (margin spent) still searches, on a floor scaled to the clock', () => {
  const b = budgetForMove({
    remainingMs: 800,
    incrementMs: 0,
    ceilingMs: CEIL,
    reserveMs: 1_000,
    floorMs: 50,
  });
  // 800 / 60 ≈ 13 ms: never zero, and shrinking with the clock.
  assert.equal(b.computeBudgetMs, 13);
});

test('a custom floor shrinks with the clock when the margin is nearly spent', () => {
  // usable = 200; the floor is min(500, 1200/60) = 20.
  const b = budgetForMove({
    remainingMs: 1_200,
    incrementMs: 0,
    ceilingMs: CEIL,
    reserveMs: 1_000,
    floorMs: 500,
  });
  assert.equal(b.computeBudgetMs, 20);
});

test('watchdog never exceeds remaining + grace nor the absolute cap', () => {
  const b = budgetForMove({
    remainingMs: 300_000,
    incrementMs: 5_000,
    ceilingMs: CEIL,
    clockGraceMs: 2_000,
    maxWatchdogMs: 60_000,
  });
  assert.ok(b.watchdogTimeoutMs <= 60_000);
  assert.ok(b.watchdogTimeoutMs <= 300_000 + 2_000);
  assert.ok(b.watchdogTimeoutMs >= b.computeBudgetMs);
});

test('lower tier ceiling caps the budget even with a healthy clock', () => {
  // Amateur-like 1500ms ceiling: node budget binds long before, movetime just guards latency.
  const b = budgetForMove({ remainingMs: 300_000, incrementMs: 5_000, ceilingMs: 1_500 });
  assert.equal(b.computeBudgetMs, 1_500);
});
