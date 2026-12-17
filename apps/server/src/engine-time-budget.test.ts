import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_LADDERS } from '@mistboard/game';

import { lowClockEmergencyMs, lowClockReserveMs, turnAllowanceMs } from './engine-low-clock.js';
import { replyPace } from './engine-reply-pacing.js';
import {
  budgetForMove,
  LONG_CLOCK,
  LONG_CLOCK_POOL_QUEUE_TIMEOUT_MS,
  LONG_CLOCK_TOP_ENGINE_IDS,
  liveBotMoveTime,
  longClockCeilingCapMs,
  longClockCeilingMs,
} from './engine-time-budget.js';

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

// Long clocks (decided 2026-12-17): only each variant's top rung may think past
// its tier ceiling, only at rapid or classical, and only up to the lower of 3x
// that ceiling and 10 s. Everything else budgets exactly as before.
const TOP = 'pikafish-xiangqi-level-8';
const TOP_CEILING = 4_000;
const LOWER = 'fairy-stockfish-xiangqi-level-7';

function flatMove(
  engineId: string,
  clock: { initialMs: number | null; remainingMs: number | null; incrementMs: number },
  extra: { correspondence?: boolean; ceilingMs?: number } = {},
): number {
  return liveBotMoveTime({
    variant: 'xiangqi',
    rule: 'flat',
    engineId,
    roomId: 'long-clock',
    ply: 20,
    legalCount: 40,
    ...clock,
    ceilingMs: extra.ceilingMs ?? TOP_CEILING,
    flatReserveMs: 1_000,
    floorMs: 300,
    engineVsEngine: false,
    pacingEnabled: false,
    ...(extra.correspondence ? { correspondence: true } : {}),
  }).movetimeMs;
}

test('a blitz or bullet game budgets the top rung exactly as before, at every clock', () => {
  for (const [initialMs, incrementMs] of [
    [180_000, 2_000],
    [180_000, 0],
    [60_000, 1_000],
    [300_000, 0],
  ] as const) {
    for (let remainingMs = initialMs; remainingMs > 0; remainingMs -= 7_000) {
      const clock = { initialMs, remainingMs, incrementMs };
      // A rung outside the set is today's rule; the top rung must match it.
      assert.equal(flatMove(TOP, clock), flatMove(LOWER, clock), `${initialMs}+${incrementMs}`);
    }
  }
  assert.equal(
    flatMove(TOP, { initialMs: 180_000, remainingMs: 180_000, incrementMs: 2_000 }),
    4_000,
  );
});

test('at 10+5 and 60+30 the top rung reaches its raised ceiling; a lower rung does not move', () => {
  const rapid = { initialMs: 600_000, remainingMs: 600_000, incrementMs: 5_000 };
  const classical = { initialMs: 3_600_000, remainingMs: 3_600_000, incrementMs: 30_000 };
  // min(3 x 4 s, 10 s)
  assert.equal(flatMove(TOP, rapid), 10_000);
  assert.equal(flatMove(TOP, classical), 10_000);
  assert.equal(flatMove(LOWER, rapid, { ceilingMs: 2_500 }), 2_500);
  assert.equal(flatMove(LOWER, classical, { ceilingMs: 2_500 }), 2_500);
  // A 3 s ceiling rises to 9 s, not 10.
  assert.equal(
    flatMove('misty-three-kingdoms-banqi-level-8', classical, { ceilingMs: 3_000 }),
    9_000,
  );
  // The clock share still rules a short bank: under the raised ceiling, over the old one.
  const lowBank = flatMove(TOP, { initialMs: 600_000, remainingMs: 40_000, incrementMs: 5_000 });
  assert.ok(lowBank > TOP_CEILING && lowBank < 10_000, `got ${lowBank}`);
});

test('untimed and correspondence games keep the tier ceiling at the top rung', () => {
  assert.equal(flatMove(TOP, { initialMs: null, remainingMs: null, incrementMs: 0 }), TOP_CEILING);
  const threeDays = 3 * 24 * 3_600_000;
  const corr = { initialMs: threeDays, remainingMs: threeDays, incrementMs: 0 };
  assert.equal(flatMove(TOP, corr, { correspondence: true }), TOP_CEILING);
  assert.equal(
    longClockCeilingMs({ engineId: TOP, correspondence: true, ...corr, ceilingMs: TOP_CEILING }),
    TOP_CEILING,
  );
});

test('the raised ceiling is the lower of 3x and 10 s, never under the tier ceiling', () => {
  assert.equal(longClockCeilingCapMs(TOP, 4_000), 10_000);
  assert.equal(longClockCeilingCapMs(TOP, 3_000), 9_000);
  assert.equal(longClockCeilingCapMs(TOP, 12_000), 12_000);
  assert.equal(longClockCeilingCapMs(LOWER, 4_000), 4_000);
  assert.ok(LONG_CLOCK_POOL_QUEUE_TIMEOUT_MS >= 2 * LONG_CLOCK.maxCeilingMs);
});

test('every long-clock engine is the top rung of a ladder, and every other ladder is named', () => {
  // Ladders whose top rung keeps its ceiling, each for a stated reason
  // (LONG_CLOCK_TOP_ENGINE_IDS): own clock rule, fog scaling, visit-bound,
  // fixed think, or no clock wired.
  const exempt = new Set([
    'go',
    'dark-xiangqi',
    'dark-chess',
    'jungle',
    'xiangqi-mahjong',
    'chinese-checkers',
  ]);
  const seen = new Set<string>();
  for (const ladder of BOT_LADDERS) {
    const top = ladder.rungs[ladder.rungs.length - 1]!;
    const ids = top.matchEngineIds.filter((id) => LONG_CLOCK_TOP_ENGINE_IDS.has(id));
    for (const id of ids) seen.add(id);
    assert.ok(
      ids.length > 0 || exempt.has(ladder.gameSpecId),
      `${ladder.gameSpecId}: top rung ${top.engineId} is neither raised nor exempt`,
    );
  }
  assert.deepEqual(
    [...LONG_CLOCK_TOP_ENGINE_IDS].filter((id) => !seen.has(id)),
    [],
  );
});
