// The Chinese checkers analysis worker (#1232). Each `analyse` message searches
// one position at a rising ladder of node budgets, fixed or timed
// (budget-ladder.ts), and posts an update after each. The search is synchronous, so the page cancels by terminating the
// worker; the request id keeps a late message from a replaced search out.
import '../../legacy-polyfills.js';
import { type BudgetLadderPlan, runBudgetLadder } from './budget-ladder.js';
import type { CevalUpdate } from './ceval-types.js';
import {
  analyseChineseCheckersForCeval,
  chineseCheckersCevalState,
} from './chinese-checkers-ceval-core.js';

export type ChineseCheckersWorkerRequest = {
  readonly type: 'analyse';
  readonly id: number;
  readonly initialFen?: string;
  readonly movesUci: readonly string[];
} & (
  | { readonly ladder: readonly number[]; readonly plan?: undefined }
  | { readonly plan: BudgetLadderPlan; readonly ladder?: undefined }
);

export type ChineseCheckersWorkerMessage =
  | { readonly type: 'update' | 'done'; readonly id: number; readonly update: unknown }
  | { readonly type: 'error'; readonly id: number; readonly error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ChineseCheckersWorkerRequest>) => void) | null;
  postMessage(message: ChineseCheckersWorkerMessage): void;
};

scope.onmessage = ({ data }) => {
  if (!data || data.type !== 'analyse') return;
  void (async () => {
    try {
      const state = chineseCheckersCevalState({
        movesUci: [...data.movesUci],
        ...(data.initialFen ? { initialFen: data.initialFen } : {}),
      });
      const post = (update: CevalUpdate) =>
        scope.postMessage({ type: 'update', id: data.id, update });
      let update: CevalUpdate | null = null;
      if (data.plan) {
        update = await runBudgetLadder(
          data.plan,
          (nodes) => analyseChineseCheckersForCeval(state, nodes),
          post,
        );
      } else {
        for (const [index, nodes] of data.ladder.entries()) {
          update = await analyseChineseCheckersForCeval(state, nodes);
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
