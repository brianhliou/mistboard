import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_LADDERS } from '@mistboard/game';

import { lowClockEmergencyMs, lowClockReserveMs, turnAllowanceMs } from './engine-low-clock.js';
import { replyPace } from './engine-reply-pacing.js';
import {
  budgetForMove,
  LONG_CLOCK,
  LONG_CLOCK_CEILING_MULTIPLES,
  LONG_CLOCK_EXEMPT_LADDERS,
  LONG_CLOCK_POOL_QUEUE_TIMEOUT_MS,
  LONG_CLOCK_UNRAISED_RUNGS,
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

// Long clocks (decided 2026-12-17): only each variant's top three rungs may think
// past their tier ceiling, only at rapid or classical, by 3x, 2x and 1.5x down the
// ladder and never over 10 s. Everything else budgets exactly as before.
const TOP = 'pikafish-xiangqi-level-8';
const SECOND = 'fairy-stockfish-xiangqi-level-8';
const THIRD = 'fairy-stockfish-xiangqi-level-7';
const FOURTH = 'fairy-stockfish-xiangqi-level-6';
const RUNGS = [TOP, SECOND, THIRD, FOURTH] as const;
const TOP_CEILING = 4_000;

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

test('a blitz or bullet game budgets every rung exactly as before, at every clock', () => {
  for (const [initialMs, incrementMs] of [
    [180_000, 2_000],
    [180_000, 0],
    [60_000, 1_000],
    [300_000, 0],
  ] as const) {
    for (let remainingMs = initialMs; remainingMs > 0; remainingMs -= 7_000) {
      const clock = { initialMs, remainingMs, incrementMs };
      // An id on no ladder is today's rule; every rung must match it.
      const today = flatMove('not-a-ladder-engine', clock);
      for (const id of RUNGS) {
        assert.equal(flatMove(id, clock), today, `${id} ${initialMs}+${incrementMs}`);
      }
    }
  }
  for (const id of RUNGS) {
    assert.equal(
      flatMove(id, { initialMs: 180_000, remainingMs: 180_000, incrementMs: 2_000 }),
      TOP_CEILING,
      id,
    );
  }
});

test('at 10+5 and 60+30 the raise tapers down the ladder: 3x, 2x, 1.5x, then none', () => {
  const rapid = { initialMs: 600_000, remainingMs: 600_000, incrementMs: 5_000 };
  const classical = { initialMs: 3_600_000, remainingMs: 3_600_000, incrementMs: 30_000 };
  for (const clock of [rapid, classical]) {
    // A 3 s ceiling: 9 s, 6 s, 4.5 s, 3 s.
    assert.deepEqual(
      RUNGS.map((id) => flatMove(id, clock, { ceilingMs: 3_000 })),
      [9_000, 6_000, 4_500, 3_000],
    );
    // A 4 s ceiling: the top rung meets the 10 s cap (not 12 s); 8 s, 6 s, 4 s.
    assert.deepEqual(
      RUNGS.map((id) => flatMove(id, clock, { ceilingMs: 4_000 })),
      [10_000, 8_000, 6_000, 4_000],
    );
  }
  // Each variant's real ceilings: Pikafish 4 s, FSF L8 6 s, FSF L7 0.5 s, FSF L6 0.4 s.
  assert.deepEqual(
    [
      flatMove(TOP, classical, { ceilingMs: 4_000 }),
      flatMove(SECOND, classical, { ceilingMs: 6_000 }),
      flatMove(THIRD, classical, { ceilingMs: 500 }),
      flatMove(FOURTH, classical, { ceilingMs: 400 }),
    ],
    [10_000, 10_000, 750, 400],
  );
  // FFQ banqi's top rung is level 7, so its taper is levels 7, 6 and 5.
  assert.deepEqual(
    [7, 6, 5, 4].map((level) =>
      flatMove(
        level === 4 ? 'misty-ffq-banqi-level-4' : `misty-ffq-banqi-classical-level-${level}`,
        classical,
        { ceilingMs: 3_000 },
      ),
    ),
    [9_000, 6_000, 4_500, 3_000],
  );
  // The clock share still rules a short bank: under the raised ceiling, over the old one.
  const lowBank = flatMove(TOP, { initialMs: 600_000, remainingMs: 40_000, incrementMs: 5_000 });
  assert.ok(lowBank > TOP_CEILING && lowBank < 10_000, `got ${lowBank}`);
});

test('untimed and correspondence games keep the tier ceiling on every rung', () => {
  const threeDays = 3 * 24 * 3_600_000;
  const corr = { initialMs: threeDays, remainingMs: threeDays, incrementMs: 0 };
  for (const id of RUNGS) {
    assert.equal(flatMove(id, { initialMs: null, remainingMs: null, incrementMs: 0 }), TOP_CEILING);
    assert.equal(flatMove(id, corr, { correspondence: true }), TOP_CEILING);
    assert.equal(
      longClockCeilingMs({ engineId: id, correspondence: true, ...corr, ceilingMs: TOP_CEILING }),
      TOP_CEILING,
    );
  }
});

test('the raised ceiling is the tapered multiple capped at 10 s, never under the tier ceiling', () => {
  assert.equal(longClockCeilingCapMs(TOP, 4_000), 10_000);
  assert.equal(longClockCeilingCapMs(TOP, 3_000), 9_000);
  assert.equal(longClockCeilingCapMs(TOP, 12_000), 12_000);
  assert.equal(longClockCeilingCapMs(SECOND, 4_000), 8_000);
  assert.equal(longClockCeilingCapMs(SECOND, 6_000), 10_000);
  assert.equal(longClockCeilingCapMs(THIRD, 4_000), 6_000);
  assert.equal(longClockCeilingCapMs(THIRD, 333), 500);
  assert.equal(longClockCeilingCapMs(FOURTH, 4_000), 4_000);
  // The retired FFQ level 8 resolves under level 7 but keeps its old cap.
  assert.equal(longClockCeilingCapMs('misty-ffq-banqi-level-8', 3_000), 3_000);
  assert.deepEqual([...LONG_CLOCK.taper], [3, 2, 1.5]);
  assert.ok(LONG_CLOCK_POOL_QUEUE_TIMEOUT_MS >= 2 * LONG_CLOCK.maxCeilingMs);
});

test('the Misty rung above the Duck Xiangqi ladder leaves its long-clock ceilings as they were', () => {
  const multiple = (id: string) => LONG_CLOCK_CEILING_MULTIPLES.get(id);
  assert.deepEqual(
    [8, 7, 6, 5].map((level) => multiple(`fairy-stockfish-duck-xiangqi-level-${level}`)),
    [3, 2, 1.5, undefined],
  );
  assert.equal(multiple('misty-duck-xiangqi-level-8'), undefined);
  // Every id left out is a real rung, so the list cannot hide a renamed one.
  const rungs = new Set(BOT_LADDERS.flatMap((ladder) => ladder.rungs.map((rung) => rung.engineId)));
  for (const id of LONG_CLOCK_UNRAISED_RUNGS) assert.ok(rungs.has(id), id);
});

test('the top three rungs of every ladder are raised by the taper, and every other ladder is named', () => {
  const seen = new Set<string>();
  for (const ladder of BOT_LADDERS) {
    const exempt = LONG_CLOCK_EXEMPT_LADDERS.has(ladder.gameSpecId);
    const rungs = ladder.rungs.filter((rung) => !LONG_CLOCK_UNRAISED_RUNGS.has(rung.engineId));
    rungs.forEach((rung, index) => {
      const fromTop = rungs.length - 1 - index;
      const expected = exempt ? undefined : LONG_CLOCK.taper[fromTop];
      const raised = rung.matchEngineIds.filter((id) => LONG_CLOCK_CEILING_MULTIPLES.has(id));
      for (const id of raised) {
        seen.add(id);
        assert.equal(LONG_CLOCK_CEILING_MULTIPLES.get(id), expected, `${ladder.gameSpecId} ${id}`);
      }
      if (expected !== undefined) {
        assert.ok(raised.length > 0, `${ladder.gameSpecId}: ${rung.engineId} is not raised`);
      }
    });
  }
  assert.deepEqual(
    [...LONG_CLOCK_CEILING_MULTIPLES.keys()].filter((id) => !seen.has(id)),
    [],
  );
  // Every exempt ladder still exists, so the list cannot hide a renamed one.
  const ladders = new Set(BOT_LADDERS.map((ladder) => ladder.gameSpecId));
  assert.deepEqual(
    [...LONG_CLOCK_EXEMPT_LADDERS].filter((id) => !ladders.has(id)),
    [],
  );
});
