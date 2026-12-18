// The Go analysis worker. Each `analyse` message searches one position at a
// rising ladder of playout budgets, fixed or timed (budget-ladder.ts), and
// posts an update after each. The search is synchronous, so the page cancels
// by terminating the worker; the request id keeps a late message from a
// replaced search out.
import { type BudgetLadderPlan, runBudgetLadder } from './budget-ladder.js';
import type { CevalUpdate } from './ceval-types.js';
import { analyseGoForCeval, goCevalState } from './go-ceval-core.js';

export type GoWorkerRequest = {
  readonly type: 'analyse';
  readonly id: number;
  readonly initialFen?: string;
  readonly movesUci: readonly string[];
} & (
  | { readonly ladder: readonly number[]; readonly plan?: undefined }
  | { readonly plan: BudgetLadderPlan; readonly ladder?: undefined }
);

export type GoWorkerMessage =
  | { readonly type: 'update' | 'done'; readonly id: number; readonly update: unknown }
  | { readonly type: 'error'; readonly id: number; readonly error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GoWorkerRequest>) => void) | null;
  postMessage(message: GoWorkerMessage): void;
};

scope.onmessage = ({ data }) => {
  if (data?.type !== 'analyse') return;
  void (async () => {
    try {
      const state = goCevalState({
        movesUci: [...data.movesUci],
        ...(data.initialFen ? { initialFen: data.initialFen } : {}),
      });
      const post = (update: CevalUpdate) =>
        scope.postMessage({ type: 'update', id: data.id, update });
      let update: CevalUpdate | null = null;
      if (data.plan) {
        update = await runBudgetLadder(
          data.plan,
          (playouts) => analyseGoForCeval(state, playouts),
          post,
        );
      } else {
        for (const [index, playouts] of data.ladder.entries()) {
          update = analyseGoForCeval(state, playouts);
          if (index < data.ladder.length - 1) post(update);
        }
      }
      scope.postMessage({ type: 'done', id: data.id, update });
    } catch (error) {
      scope.postMessage({
        type: 'error',
        id: data.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();
};
