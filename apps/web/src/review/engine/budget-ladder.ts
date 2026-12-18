// A search time for engines that budget by nodes or playouts, not the clock
// (Chinese checkers' alpha-beta, Go's Monte Carlo search). Each step searches
// the position afresh at a larger budget and shows its line; the last step is
// sized to end on the search time, from the rate the step before it measured. With no search time (unlimited) the budget keeps
// doubling up to the engine's cap, and the page stops it by ending the worker.

export type BudgetLadderPlan = {
  /** The first, small step, so a line shows at once. */
  readonly first: number;
  /** The second step; each later one doubles. */
  readonly start: number;
  /** Milliseconds to search, or null to search until stopped (or the cap). */
  readonly searchMs: number | null;
  /** The largest budget one step may search (memory or sanity bound). */
  readonly cap: number;
};

/** What one step reports back: the nodes it searched. */
export type BudgetStepResult = { readonly nodes: number };

/** Under this share of its budget searched, a step ended on its own (a solved
 *  or nearly finished position) and a bigger budget would find nothing new. */
const FINISHED_EARLY = 0.5;

/** A step sized to the time left still has to search at least this much more
 *  than the step before it, or it is not worth starting. */
const MIN_GROWTH = 1.25;

/** Leave a little of the search time spare, so the last line lands before the
 *  progress bar fills. */
const TIME_MARGIN = 0.95;

/** Run the ladder: `search` each budget in turn, `onStep` every step but the
 *  last, and return the last step's result. */
export async function runBudgetLadder<R extends BudgetStepResult>(
  plan: BudgetLadderPlan,
  search: (budget: number) => R | Promise<R>,
  onStep: (result: R) => void,
  now: () => number = () => performance.now(),
): Promise<R> {
  const startedAt = now();
  let budget = Math.min(plan.first, plan.cap);
  for (;;) {
    const stepStarted = now();
    const result = await search(budget);
    const stepMs = Math.max(1, now() - stepStarted);
    const next = nextBudget(plan, budget, result.nodes, stepMs, now() - startedAt);
    if (next === null) return result;
    onStep(result);
    budget = next;
  }
}

/** The budget after a step of `budget` that searched `nodes` in `stepMs`, with
 *  `elapsedMs` of the search time gone; null when the search should end. */
export function nextBudget(
  plan: BudgetLadderPlan,
  budget: number,
  nodes: number,
  stepMs: number,
  elapsedMs: number,
): number | null {
  if (nodes < budget * FINISHED_EARLY) return null;
  if (budget >= plan.cap) return null;
  let next = Math.min(plan.cap, budget < plan.start ? plan.start : budget * 2);
  if (plan.searchMs === null) return next;
  const left = plan.searchMs * TIME_MARGIN - elapsedMs;
  if (left <= 0) return null;
  const rate = Math.max(nodes, 1) / stepMs;
  const fits = Math.floor(rate * left);
  // When the time left after the doubled step could not hold another, larger
  // one, this step takes all of it, so the search ends near its time.
  if (fits < next * 3) next = Math.min(plan.cap, fits);
  return next >= budget * MIN_GROWTH ? next : null;
}
