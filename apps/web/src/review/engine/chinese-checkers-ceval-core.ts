// The Chinese checkers analysis engine's side of the review panel (#1232): turn
// a panel request into a kernel position, run the analysis engine
// (`analyseChineseCheckersForScore`, shared with the stored analysis) and report the result in the panel's
// line shape. Pure and synchronous apart from the engine's own promise, so the
// worker runs it and tests call it directly.
import {
  analyseChineseCheckersForScore,
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersRules,
  type ChineseCheckersState,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  parseChineseCheckersMove,
  parseChineseCheckersPosition,
} from '@mistboard/game';
import type { BudgetLadderPlan } from './budget-ladder.js';
import type { CevalEffort, CevalRequest, CevalUpdate } from './ceval-types.js';
import { requestEffort } from './ceval-types.js';

/** Node budget per effort. The analysis engine (the progress evaluation the
 *  bots play) searches about 750k nodes a second on a laptop, so the default
 *  (standard) answers in about half a second and max in about five; all of it
 *  is off the main thread. */
export const CHINESE_CHECKERS_CEVAL_NODES: Record<Exclude<CevalEffort, 'infinite'>, number> = {
  quick: 50_000,
  standard: 400_000,
  deep: 1_500_000,
  max: 4_000_000,
};

/** A shallow first pass, so a line shows at once while the full budget runs. */
export const CHINESE_CHECKERS_CEVAL_FIRST_PASS = 20_000;

/** The most nodes one timed or unlimited step searches: a few minutes. */
export const CHINESE_CHECKERS_CEVAL_MAX_NODES = 200_000_000;

/** A search time or unlimited request as a growing node ladder that ends on
 *  the time (budget-ladder.ts); null for a fixed depth or a bare effort, which
 *  keep their fixed ladder (chineseCheckersCevalLadder). */
export function chineseCheckersCevalPlan(
  req: Pick<CevalRequest, 'maxDepth' | 'effort' | 'searchMs'>,
): BudgetLadderPlan | null {
  if (req.maxDepth !== undefined) return null;
  const timed = req.searchMs !== undefined && Number.isFinite(req.searchMs) && req.searchMs > 0;
  if (!timed && req.effort !== 'infinite') return null;
  return {
    first: CHINESE_CHECKERS_CEVAL_FIRST_PASS,
    start: CHINESE_CHECKERS_CEVAL_NODES.quick,
    searchMs: timed ? (req.searchMs as number) : null,
    cap: CHINESE_CHECKERS_CEVAL_MAX_NODES,
  };
}

/** The node budgets one request searches, smallest first. `maxDepth` (a fixed
 *  sweep) maps onto the effort bands as Rapfi's does; a search time picks its
 *  effort's band (#1285); infinite is max. */
export function chineseCheckersCevalLadder(
  req: Pick<CevalRequest, 'maxDepth' | 'effort' | 'searchMs'>,
): number[] {
  let effort: Exclude<CevalEffort, 'infinite'>;
  if (req.maxDepth !== undefined) {
    if (!Number.isSafeInteger(req.maxDepth) || req.maxDepth < 1)
      throw new Error('Invalid Chinese checkers depth effort');
    effort =
      req.maxDepth <= 14
        ? 'quick'
        : req.maxDepth <= 18
          ? 'standard'
          : req.maxDepth <= 22
            ? 'deep'
            : 'max';
  } else {
    const requested = requestEffort(req);
    effort = requested === 'infinite' ? 'max' : requested;
  }
  const nodes = CHINESE_CHECKERS_CEVAL_NODES[effort];
  return nodes > CHINESE_CHECKERS_CEVAL_FIRST_PASS
    ? [CHINESE_CHECKERS_CEVAL_FIRST_PASS, nodes]
    : [nodes];
}

/** A request's `initialFen` split into the kernel position string and, when
 *  the review sends them (`chineseCheckersCevalPosition`), the ply, the
 *  starting-corner deadline ("-" for none) and the win rule. A bare position
 *  string keeps the current rules and counts from ply 0. Throws on a malformed
 *  tail, an unknown win rule included. */
export function chineseCheckersCevalFen(text: string): {
  position: string;
  ply: number;
  rules: Partial<Pick<ChineseCheckersRules, 'homeDeadlineMove' | 'winRule'>>;
} {
  const fields = text.trim().split(/\s+/);
  if (fields.length === 2) return { position: fields.join(' '), ply: 0, rules: {} };
  const [board, turn, plyText, deadlineText, winRule] = fields;
  if (
    fields.length !== 5 ||
    !/^\d+$/.test(plyText ?? '') ||
    !(deadlineText === '-' || /^[1-9]\d*$/.test(deadlineText ?? '')) ||
    !(winRule === 'all-pieces-home' || winRule === 'filled-target')
  )
    throw new Error(`Invalid Chinese checkers position: ${text}`);
  return {
    position: `${board} ${turn}`,
    ply: Number(plyText),
    rules: { homeDeadlineMove: deadlineText === '-' ? null : Number(deadlineText), winRule },
  };
}

/** The kernel position a request names: its `initialFen` (the kernel position
 *  string, `chineseCheckersPosition`, optionally with the ply, deadline and
 *  win rule) or
 *  the start, with `movesUci` played through the kernel. Throws on a bad
 *  position or an illegal move. */
export function chineseCheckersCevalState(
  req: Pick<CevalRequest, 'initialFen' | 'movesUci'>,
): ChineseCheckersState {
  let state: ChineseCheckersState;
  if (req.initialFen) {
    const { position, ply, rules } = chineseCheckersCevalFen(req.initialFen);
    const parsed = parseChineseCheckersPosition(position, rules, ply);
    if (!parsed.ok) throw new Error(`Invalid Chinese checkers position: ${parsed.error}`);
    state = parsed.state;
  } else {
    state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  }
  for (const uci of req.movesUci) {
    const move = parseChineseCheckersMove(uci, state.rules);
    if (!move) throw new Error(`Invalid Chinese checkers move ${uci}`);
    const result = applyChineseCheckersMove(state, move);
    if (!result.ok) throw new Error(`Illegal Chinese checkers move ${uci}: ${result.reason}`);
    state = result.state;
  }
  return state;
}

const EMPTY: CevalUpdate = { depth: 0, seldepth: 0, nodes: 0, nps: 0, lines: [] };

/** One search of `state` at `maxNodes`, in the panel's update shape. No lines
 *  when the game is over (the panel says so). The score and line come from
 *  the shared `analyseChineseCheckersForScore`, which the stored whole-game
 *  analysis also reads, so a position scores the same in both. */
export async function analyseChineseCheckersForCeval(
  state: ChineseCheckersState,
  maxNodes: number,
  now: () => number = () => performance.now(),
): Promise<CevalUpdate> {
  const started = now();
  const analysis = await analyseChineseCheckersForScore(state, maxNodes);
  if (!analysis) return EMPTY;
  const elapsed = Math.max(1, now() - started);
  return {
    depth: analysis.depth,
    seldepth: analysis.depth,
    nodes: analysis.nodes,
    nps: Math.round((analysis.nodes * 1000) / elapsed),
    lines: [
      {
        multipv: 1,
        depth: analysis.depth,
        scoreCp: analysis.cp,
        mate: analysis.mate,
        pvUci: analysis.line.map((move) => formatChineseCheckersMove(move, state.rules)),
      },
    ],
  };
}
