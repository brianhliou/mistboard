import { describe, expect, it } from 'vitest';
import { type BudgetLadderPlan, nextBudget, runBudgetLadder } from './budget-ladder.js';

/** A search that takes `perNodeMs` of a fake clock per node and searches its
 *  whole budget, unless `finishAt` says the position runs out sooner. */
function fakeEngine(perNodeMs: number, finishAt = Number.POSITIVE_INFINITY) {
  let clock = 0;
  const steps: number[] = [];
  return {
    steps,
    now: () => clock,
    search: (budget: number) => {
      steps.push(budget);
      const nodes = Math.min(budget, finishAt);
      clock += nodes * perNodeMs;
      return { nodes };
    },
    get clock() {
      return clock;
    },
  };
}

const plan = (searchMs: number | null, cap = 1e12): BudgetLadderPlan => ({
  first: 20_000,
  start: 50_000,
  searchMs,
  cap,
});

describe('runBudgetLadder', () => {
  it('uses the search time it is given, ending just short of it', async () => {
    // 750k nodes a second, the Chinese checkers search on a laptop. The fixed
    // ladder this replaces stopped at 400k nodes, about half a second.
    for (const searchMs of [2_000, 5_000, 12_000, 30_000]) {
      const engine = fakeEngine(1 / 750);
      const shown: number[] = [];
      const last = await runBudgetLadder(
        plan(searchMs),
        engine.search,
        (r) => shown.push(r.nodes),
        engine.now,
      );
      expect(engine.clock).toBeGreaterThan(searchMs * 0.85);
      expect(engine.clock).toBeLessThanOrEqual(searchMs);
      // Every step but the last is shown as it lands; each searches more.
      expect(shown).toEqual(engine.steps.slice(0, -1));
      expect(last.nodes).toBe(engine.steps.at(-1));
      for (let i = 1; i < engine.steps.length; i++)
        expect(engine.steps[i]!).toBeGreaterThan(engine.steps[i - 1]!);
    }
  });

  it('ends when a step finishes well inside its budget (nothing more to find)', async () => {
    const engine = fakeEngine(1 / 750, 22_000);
    await runBudgetLadder(plan(30_000), engine.search, () => {}, engine.now);
    expect(engine.steps).toEqual([20_000, 50_000]);
    expect(engine.clock).toBeLessThan(1_000);
  });

  it('with no search time doubles until the cap, then ends', async () => {
    const engine = fakeEngine(1 / 750);
    await runBudgetLadder(plan(null, 400_000), engine.search, () => {}, engine.now);
    expect(engine.steps).toEqual([20_000, 50_000, 100_000, 200_000, 400_000]);
  });

  it('never searches past the cap to fill a long search time', async () => {
    const engine = fakeEngine(1 / 750);
    await runBudgetLadder(plan(30_000, 300_000), engine.search, () => {}, engine.now);
    expect(Math.max(...engine.steps)).toBe(300_000);
  });
});

describe('nextBudget', () => {
  it('stops once the time is spent, or when what is left buys no bigger step', () => {
    expect(nextBudget(plan(5_000), 400_000, 400_000, 500, 4_900)).toBeNull();
    expect(nextBudget(plan(5_000), 400_000, 400_000, 500, 4_400)).toBeNull();
  });

  it('a step past the first goes to the start budget, then doubles while time allows', () => {
    expect(nextBudget(plan(30_000), 20_000, 20_000, 27, 27)).toBe(50_000);
    expect(nextBudget(plan(30_000), 50_000, 50_000, 67, 100)).toBe(100_000);
  });
});
