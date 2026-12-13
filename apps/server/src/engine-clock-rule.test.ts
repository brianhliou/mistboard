/**
 * The one clock rule every live bot follows (engine-time-budget.ts CLOCK_RULE,
 * decided 2026-12-13): it plays faster as its clock drops and never stops
 * moving. Each family is simulated on a sudden-death clock with the wall time
 * its moves really cost beyond the movetime, and with the reply pacing hold on
 * top, against an opponent who moves instantly.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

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
   * Bot moves the family must survive with no increment, paced, at 15+0, 30+0
   * and 1+0 (seconds). A sudden-death clock always runs out in a long enough
   * game, since every move costs its overhead; these are longer than nearly
   * every game of the variant (prod xq_7fe6c5c9 flagged after 64 bot moves).
   */
  survives: { 15: number; 30: number; 60: number };
  /** One live move's movetime, as the family's loop computes it. */
  movetime?: (input: LiveInput) => number;
};

type LiveInput = Parameters<typeof liveBotMoveTime>[0];

const FAMILIES: readonly Family[] = [
  {
    // Warm UCI session; prod xq_7fe6c5c9 measured 15-25 ms a move, doubled here.
    name: 'xiangqi Pikafish L8',
    variant: 'xiangqi',
    engineId: 'pikafish-xiangqi-level-8',
    ceilingMs: 4_000,
    overheadMs: 50,
    rules: ['flat', 'phase', 'native'],
    survives: { 15: 75, 30: 90, 60: 100 },
  },
  {
    name: 'xiangqi FSF L8',
    variant: 'xiangqi',
    engineId: 'fairy-stockfish-xiangqi-level-8',
    ceilingMs: 4_000,
    overheadMs: 50,
    rules: ['flat', 'phase', 'native'],
    survives: { 15: 75, 30: 90, 60: 100 },
  },
  {
    name: 'jieqi',
    variant: 'jieqi',
    engineId: 'jqe-jieqi',
    ceilingMs: 5_000,
    overheadMs: 50,
    rules: ['flat', 'phase'],
    survives: { 15: 75, 30: 90, 60: 100 },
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
    // Engine-worker and Misty-family searches: more overhead than the rule assumes.
    name: 'banqi',
    variant: 'banqi',
    engineId: 'misty-banqi-level-8',
    ceilingMs: 3_000,
    overheadMs: 100,
    rules: ['flat'],
    survives: { 15: 55, 30: 65, 60: 75 },
  },
  {
    name: 'jungle',
    variant: 'jungle',
    engineId: 'katago-jungle-level-8',
    ceilingMs: 3_000,
    overheadMs: 100,
    rules: ['flat'],
    survives: { 15: 55, 30: 65, 60: 75 },
  },
  {
    // A fresh process per move: about 300 ms of start-up on prod.
    name: 'gomoku Rapfi L8',
    variant: 'gomoku',
    engineId: 'rapfi-level-8',
    ceilingMs: 5_000,
    overheadMs: RAPFI_MOVE_OVERHEAD_MS,
    moveOverheadMs: RAPFI_MOVE_OVERHEAD_MS,
    rules: ['flat'],
    survives: { 15: 30, 30: 45, 60: 60 },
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
      legalCount: 40,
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
    const spentMs = movetimeMs + family.overheadMs;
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
  test(`${family.name}: outlasts a long game at 15+0, 30+0 and 1+0, paced or not`, () => {
    for (const rule of family.rules) {
      for (const paced of [false, true]) {
        for (const seconds of [15, 30, 60] as const) {
          const run = simulate(family, {
            initialMs: seconds * 1_000,
            incrementMs: 0,
            rule,
            paced,
            maxMoves: family.survives[seconds],
          });
          assert.equal(
            run.flaggedAt,
            null,
            `${family.name} ${rule} paced=${paced} ${seconds}+0 flagged at move ${run.flaggedAt}`,
          );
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
  for (const family of FAMILIES.filter((f) => f.overheadMs <= 50)) {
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
