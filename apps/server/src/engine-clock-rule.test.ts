/**
 * The one clock rule every live bot follows (engine-time-budget.ts CLOCK_RULE,
 * decided 2026-12-13): it plays faster as its clock drops and never stops
 * moving. Each family is simulated on a sudden-death clock with the wall time
 * its moves really cost beyond the movetime (measured, engine-low-clock.ts), and
 * with the reply pacing hold on, against an opponent who moves instantly. The
 * low-clock reserve (engine-low-clock.ts) is what lets it last 300 bot moves at
 * 30+0 and 150 at 15+0, the hold included.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { LOW_CLOCK_OVERHEAD_MS, lowClockReserveMs, turnAllowanceMs } from './engine-low-clock.js';
import { replyPace } from './engine-reply-pacing.js';
import { type BotTimeRule, budgetForMove, liveBotMoveTime } from './engine-time-budget.js';
import { RAPFI_MOVE_OVERHEAD_MS } from './gomoku-engine.js';
import { jieqiLiveMoveBudgetMs } from './server-jieqi-engine.js';

type Family = {
  name: string;
  variant: string;
  engineId: string;
  /** The level's nominal time per move. */
  ceilingMs: number;
  /** Wall time a move really costs beyond its movetime, in the simulation. */
  overheadMs: number;
  /** What the loop tells the allocator (gomoku passes its process start-up). */
  moveOverheadMs?: number;
  rules: readonly BotTimeRule[];
  /**
   * Bot moves the family must survive with no increment, paced or not, at 15+0,
   * 30+0 and 1+0 (seconds): 150, 300 and 300 (Decided 2026-12-13: a bot never
   * loses on time). Gomoku stops at the board: the bot fills at most 112 of the
   * 225 points.
   */
  survives: { 15: number; 30: number; 60: number };
  /** One live move's movetime, as the family's loop computes it. */
  movetime?: (input: LiveInput) => number;
};

type LiveInput = Parameters<typeof liveBotMoveTime>[0];

const LONG_GAME = { 15: 150, 30: 300, 60: 300 } as const;

const FAMILIES: readonly Family[] = [
  {
    // Warm UCI session; prod xq_7fe6c5c9 measured 15-25 ms a move.
    name: 'xiangqi Pikafish L8',
    variant: 'xiangqi',
    engineId: 'pikafish-xiangqi-level-8',
    ceilingMs: 4_000,
    overheadMs: LOW_CLOCK_OVERHEAD_MS.warmUci,
    rules: ['flat', 'phase', 'native'],
    survives: LONG_GAME,
  },
  {
    name: 'xiangqi FSF L8',
    variant: 'xiangqi',
    engineId: 'fairy-stockfish-xiangqi-level-8',
    ceilingMs: 4_000,
    overheadMs: LOW_CLOCK_OVERHEAD_MS.warmUci,
    rules: ['flat', 'phase', 'native'],
    survives: LONG_GAME,
  },
  {
    name: 'jieqi',
    variant: 'jieqi',
    engineId: 'jqe-jieqi',
    ceilingMs: 5_000,
    overheadMs: LOW_CLOCK_OVERHEAD_MS.warmUci,
    rules: ['flat', 'phase'],
    survives: LONG_GAME,
    movetime: (input) =>
      jieqiLiveMoveBudgetMs({
        ceilingMs: input.ceilingMs,
        remainingMs: input.remainingMs,
        incrementMs: input.incrementMs,
        live: {
          variant: input.variant,
          rule: input.rule ?? 'flat',
          engineId: input.engineId,
          roomId: input.roomId,
          ply: input.ply,
          legalCount: input.legalCount,
          initialMs: input.initialMs ?? null,
          engineVsEngine: input.engineVsEngine,
        },
      }),
  },
  {
    // A Misty process started per move: 26-28 ms measured (jungle-flip), 30 here.
    name: 'banqi',
    variant: 'banqi',
    engineId: 'misty-banqi-level-8',
    ceilingMs: 3_000,
    overheadMs: LOW_CLOCK_OVERHEAD_MS.freshMisty,
    rules: ['flat'],
    survives: LONG_GAME,
  },
  {
    // Misty Jungle. KataGo (Jungle L8) has no move under 850 ms, so no +0 clock
    // can carry it 300 moves; jungle-katago-time.test.ts keeps it off such paces.
    name: 'jungle',
    variant: 'jungle',
    engineId: 'misty-jungle-level-2',
    ceilingMs: 3_000,
    overheadMs: LOW_CLOCK_OVERHEAD_MS.freshMisty,
    rules: ['flat'],
    survives: LONG_GAME,
  },
  {
    // A fresh process per move: 54-56 ms measured through the live provider.
    name: 'gomoku Rapfi L8',
    variant: 'gomoku',
    engineId: 'rapfi-level-8',
    ceilingMs: 5_000,
    overheadMs: RAPFI_MOVE_OVERHEAD_MS,
    moveOverheadMs: RAPFI_MOVE_OVERHEAD_MS,
    rules: ['flat'],
    survives: { 15: 112, 30: 112, 60: 112 },
  },
];

type Run = { moves: number; flaggedAt: number | null; lowestMs: number; firstMs: number };

/** Play `maxMoves` bot moves from `startMs`; stop at the first flag. */
function simulate(
  family: Family,
  opts: {
    initialMs: number;
    incrementMs: number;
    startMs?: number;
    rule: BotTimeRule;
    paced: boolean;
    maxMoves: number;
    /**
     * The engine returns before its movetime (a node-bound level), so the hold
     * fills the rest of the reply: the case where pacing costs the most.
     */
    quickSearchMs?: number;
  },
): Run {
  let remainingMs = opts.startMs ?? opts.initialMs;
  let lowestMs = remainingMs;
  let firstMs = 0;
  for (let move = 0; move < opts.maxMoves; move++) {
    const input: LiveInput = {
      variant: family.variant,
      rule: opts.rule,
      engineId: family.engineId,
      roomId: `clock-rule-${family.name}`,
      ply: move * 2 + 1,
      // Every gomoku move fills a point; the loop passes the empty points.
      legalCount: family.variant === 'gomoku' ? 224 - move * 2 : 40,
      initialMs: opts.initialMs,
      remainingMs,
      incrementMs: opts.incrementMs,
      ceilingMs: family.ceilingMs,
      flatReserveMs: 1_000,
      floorMs: 50,
      ...(family.moveOverheadMs !== undefined ? { moveOverheadMs: family.moveOverheadMs } : {}),
      engineVsEngine: false,
      pacingEnabled: opts.paced,
    };
    const movetimeMs = family.movetime ? family.movetime(input) : liveBotMoveTime(input).movetimeMs;
    // A loop reads a movetime of 0 or less as "skip this turn", which flags the bot.
    assert.ok(
      movetimeMs > 0,
      `${family.name} move ${move}: movetime ${movetimeMs} at ${remainingMs}`,
    );
    if (move === 0) firstMs = movetimeMs;
    const searchMs =
      opts.quickSearchMs === undefined ? movetimeMs : Math.min(movetimeMs, opts.quickSearchMs);
    const spentMs = searchMs + family.overheadMs;
    const pace = replyPace({
      ...input,
      computeMs: spentMs,
      cp: 0,
      mate: null,
      enabled: opts.paced,
    });
    remainingMs -= spentMs + pace.waitMs;
    lowestMs = Math.min(lowestMs, remainingMs);
    if (remainingMs <= 0) return { moves: move, flaggedAt: move, lowestMs, firstMs };
    remainingMs += opts.incrementMs;
  }
  return { moves: opts.maxMoves, flaggedAt: null, lowestMs, firstMs };
}

for (const family of FAMILIES) {
  test(`${family.name}: outlasts 150 moves at 15+0 and 300 at 30+0 and 1+0, paced or not`, () => {
    for (const rule of family.rules) {
      for (const paced of [false, true]) {
        for (const quickSearchMs of [undefined, 30]) {
          for (const seconds of [15, 30, 60] as const) {
            const run = simulate(family, {
              initialMs: seconds * 1_000,
              incrementMs: 0,
              rule,
              paced,
              maxMoves: family.survives[seconds],
              ...(quickSearchMs === undefined ? {} : { quickSearchMs }),
            });
            assert.equal(
              run.flaggedAt,
              null,
              `${family.name} ${rule} paced=${paced} quick=${quickSearchMs} ${seconds}+0 flagged at move ${run.flaggedAt}`,
            );
          }
        }
      }
    }
  });

  test(`${family.name}: with 1 s left it keeps moving on a shrinking budget`, () => {
    for (const rule of family.rules) {
      const run = simulate(family, {
        initialMs: 30_000,
        incrementMs: 0,
        startMs: 1_000,
        rule,
        paced: true,
        maxMoves: 1,
      });
      assert.equal(run.flaggedAt, null, `${family.name} ${rule}`);
      // A low clock gets a fast move, not the level's nominal time.
      assert.ok(run.firstMs < 100, `${family.name} ${rule}: ${run.firstMs} ms with 1 s left`);
    }
  });

  test(`${family.name}: an increment keeps it alive indefinitely at 15+1`, () => {
    for (const rule of family.rules) {
      const run = simulate(family, {
        initialMs: 15_000,
        incrementMs: 1_000,
        rule,
        paced: true,
        maxMoves: 300,
      });
      assert.equal(run.flaggedAt, null, `${family.name} ${rule} flagged at ${run.flaggedAt}`);
    }
  });
}

test('the warm engines last at least 12 moves from 1 s left', () => {
  for (const family of FAMILIES.filter((f) => f.overheadMs <= 30)) {
    const run = simulate(family, {
      initialMs: 30_000,
      incrementMs: 0,
      startMs: 1_000,
      rule: 'flat',
      paced: true,
      maxMoves: 12,
    });
    assert.equal(run.flaggedAt, null, `${family.name} flagged at ${run.flaggedAt}`);
  }
});

// Prod xq_7fe6c5c9 (Pikafish L8, 30+0, paced): the bot's clock reached the
// pacing reserve (5 s at 30+0), the allocator returned a movetime of 0, the loop
// skipped the turn, and the bot sat until it flagged with about 5.1 s left.
test('regression xq_7fe6c5c9: a bot at the pacing reserve still gets a positive movetime', () => {
  for (const rule of ['flat', 'phase', 'native'] as const) {
    for (const remainingMs of [5_095, 5_000, 4_000, 800]) {
      const r = liveBotMoveTime({
        variant: 'xiangqi',
        rule,
        engineId: 'pikafish-xiangqi-level-8',
        roomId: 'xq_7fe6c5c9',
        ply: 128,
        legalCount: 30,
        initialMs: 30_000,
        remainingMs,
        incrementMs: 0,
        ceilingMs: 4_000,
        flatReserveMs: 1_000,
        floorMs: 50,
        engineVsEngine: false,
        pacingEnabled: true,
      });
      assert.ok(r.movetimeMs > 0, `${rule} at ${remainingMs}: ${r.movetimeMs}`);
      assert.ok(r.movetimeMs < remainingMs, `${rule} at ${remainingMs}: ${r.movetimeMs}`);
    }
  }
});

test('planted failure: the old reserve clamp would have stopped the bot', () => {
  // The pre-2026-12-13 flat branch: budgetForMove on the pacing reserve, clamped to
  // remaining - reserve. The simulation must catch a rule shaped like it.
  const oldRule = (remainingMs: number) => {
    const reserveMs = 5_000;
    const capMs = Math.max(0, remainingMs - reserveMs);
    const { computeBudgetMs } = budgetForMove({
      remainingMs,
      incrementMs: 0,
      ceilingMs: 4_000,
      reserveMs,
      floorMs: 50,
    });
    return Math.min(computeBudgetMs, capMs);
  };
  const planted: Family = { ...FAMILIES[0]!, movetime: (input) => oldRule(input.remainingMs ?? 0) };
  assert.throws(
    () =>
      simulate(planted, {
        initialMs: 30_000,
        incrementMs: 0,
        rule: 'flat',
        paced: true,
        maxMoves: 120,
      }),
    /movetime 0/,
  );
});

test('planted failure: the 2026-12-13 rule without the low-clock reserve misses the bar', () => {
  // c4f5b2373's flat branch: bank/30 with no low-clock reserve. Its floor of
  // bank/60 keeps every move alive in theory, but each move's measured overhead
  // is paid on top, so the clock ran out at 30+0 well inside 300 moves.
  const noReserve = (input: LiveInput) =>
    budgetForMove({
      remainingMs: input.remainingMs ?? 0,
      incrementMs: input.incrementMs ?? 0,
      ceilingMs: input.ceilingMs,
      reserveMs: input.flatReserveMs,
      floorMs: input.floorMs,
    }).computeBudgetMs;
  const planted: Family = { ...FAMILIES[0]!, movetime: noReserve };
  for (const paced of [false, true]) {
    const run = simulate(planted, {
      initialMs: 30_000,
      incrementMs: 0,
      rule: 'flat',
      paced,
      maxMoves: 300,
    });
    assert.ok(run.flaggedAt !== null, `paced=${paced}: the planted rule survived 300 moves`);
  }
});

test('the low-clock reserve covers the moves left at the cheapest cost, capped at 40% of the clock', () => {
  const base = { variant: 'xiangqi', engineId: 'pikafish-xiangqi-level-8', legalCount: 40 };
  // 300 moves left at 35 ms (25 overhead + 10 search) is 10.5 s, under 40% of 30 s.
  assert.equal(lowClockReserveMs({ ...base, ply: 1, initialMs: 30_000 }), 10_500);
  // At 15+0 the cap holds it to 6 s.
  assert.equal(lowClockReserveMs({ ...base, ply: 1, initialMs: 15_000 }), 6_000);
  // Untimed games reserve nothing.
  assert.equal(lowClockReserveMs({ ...base, ply: 1, initialMs: null }), 0);
  // The allowance shrinks with the bank: the hold, search and overhead share it.
  const at = (remainingMs: number) =>
    turnAllowanceMs({ ...base, ply: 101, initialMs: 30_000, remainingMs, incrementMs: 0 });
  assert.ok(at(30_000) > at(15_000) && at(15_000) > at(5_000));
});

test('above the reserve a gomoku search never drops under the 40 ms Rapfi needs', () => {
  // Ply 100 with 125 empty points: 63 bot moves x 100 ms is a 6.3 s reserve. With
  // 1.5 s over it, the clock floor (bank/60) alone gives 25 ms, where Rapfi's
  // candidate levels return no move (measured 2026-12-13: L1 fails at 30 ms).
  const input = {
    variant: 'gomoku',
    engineId: 'rapfi-level-1',
    roomId: 'gomoku-floor',
    ply: 100,
    legalCount: 125,
    initialMs: 30_000,
    incrementMs: 0,
    ceilingMs: 1_000,
    flatReserveMs: 1_000,
    floorMs: 50,
    moveOverheadMs: RAPFI_MOVE_OVERHEAD_MS,
    engineVsEngine: false,
    pacingEnabled: false,
  };
  const reserveMs = lowClockReserveMs(input);
  assert.equal(reserveMs, 6_300);
  for (const rule of ['flat', 'phase'] as const) {
    const move = liveBotMoveTime({ ...input, rule, remainingMs: reserveMs + 1_500 });
    assert.equal(move.lowClock, undefined, rule);
    assert.ok(move.movetimeMs >= 40, `${rule}: ${move.movetimeMs}`);
  }
});
