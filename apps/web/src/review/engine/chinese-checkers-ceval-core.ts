// The Chinese checkers analysis engine's side of the review panel (#1232): turn
// a panel request into a kernel position, run the analysis engine
// (`chineseCheckersEngines.evaluate`) and report the result in the panel's
// line shape. Pure and synchronous apart from the engine's own promise, so the
// worker runs it and tests call it directly.
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_BOT_WIN_SCORE,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersEvaluation,
  type ChineseCheckersState,
  chineseCheckersEngines,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  parseChineseCheckersMove,
  parseChineseCheckersPosition,
} from '@mistboard/game';
import type { CevalEffort, CevalLine, CevalRequest, CevalUpdate } from './ceval-types.js';

/** Node budget per effort. The search runs about two million nodes a second
 *  on a laptop, so the default (standard) answers in well under a second and
 *  max in about two; all of it is off the main thread. */
export const CHINESE_CHECKERS_CEVAL_NODES: Record<Exclude<CevalEffort, 'infinite'>, number> = {
  quick: 50_000,
  standard: 400_000,
  deep: 1_500_000,
  max: 4_000_000,
};

/** A shallow first pass, so a line shows at once while the full budget runs. */
export const CHINESE_CHECKERS_CEVAL_FIRST_PASS = 20_000;

/** The node budgets one request searches, smallest first. `maxDepth` (a fixed
 *  sweep) maps onto the effort bands as Rapfi's does; infinite is max. */
export function chineseCheckersCevalLadder(
  req: Pick<CevalRequest, 'maxDepth' | 'effort'>,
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
    effort = req.effort === 'infinite' ? 'max' : (req.effort ?? 'standard');
  }
  const nodes = CHINESE_CHECKERS_CEVAL_NODES[effort];
  return nodes > CHINESE_CHECKERS_CEVAL_FIRST_PASS
    ? [CHINESE_CHECKERS_CEVAL_FIRST_PASS, nodes]
    : [nodes];
}

/** The kernel position a request names: its `initialFen` (the kernel position
 *  string, `chineseCheckersPosition`) or the start, with `movesUci` played
 *  through the kernel. Throws on a bad position or an illegal move. */
export function chineseCheckersCevalState(
  req: Pick<CevalRequest, 'initialFen' | 'movesUci'>,
): ChineseCheckersState {
  let state: ChineseCheckersState;
  if (req.initialFen) {
    const parsed = parseChineseCheckersPosition(req.initialFen);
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

const WIN = CHINESE_CHECKERS_BOT_WIN_SCORE;
const isFoundWin = (score: number): boolean => score > WIN - 1000;
const isFoundLoss = (score: number): boolean => score < -(WIN - 1000);
/** A centipawn score with no negative zero: negamax negates a level score of 0
 *  into -0, which the panel must never be handed as a signed value. */
const cp = (score: number): number => Math.round(score) || 0;

/** A search score as the panel's line score. Scores are already from the side
 *  to move; one unit is a tenth of a row of progress, shown as centipawns, so
 *  "+1.0" is ten rows ahead. A found finish is a mate in moves (plies / 2). */
function searchScore(score: number): Pick<CevalLine, 'scoreCp' | 'mate'> {
  if (isFoundWin(score)) return { scoreCp: null, mate: Math.max(1, Math.ceil((WIN - score) / 2)) };
  if (isFoundLoss(score))
    return { scoreCp: null, mate: -Math.max(1, Math.ceil((WIN + score) / 2)) };
  return { scoreCp: cp(score), mate: null };
}

/**
 * A race (the sides have passed each other) is searched one side at a time,
 * and its score is the mover's own progress, not a balance. So the other side
 * is searched too, from the same board, and the two compared: a found finish
 * in n own moves beats one in m when n <= m (the mover goes first), otherwise
 * the progress difference is the score.
 */
function raceScore(
  mover: ChineseCheckersEvaluation,
  other: ChineseCheckersEvaluation | null,
): Pick<CevalLine, 'scoreCp' | 'mate'> {
  const moverFinish = isFoundWin(mover.score) ? WIN - mover.score : null;
  const otherFinish = other && isFoundWin(other.score) ? WIN - other.score : null;
  if (moverFinish !== null && (otherFinish === null || moverFinish <= otherFinish))
    return { scoreCp: null, mate: Math.max(1, moverFinish) };
  if (otherFinish !== null) return { scoreCp: null, mate: -Math.max(1, otherFinish) };
  return { scoreCp: cp(mover.score - (other?.score ?? 0)), mate: null };
}

const EMPTY: CevalUpdate = { depth: 0, seldepth: 0, nodes: 0, nps: 0, lines: [] };

/** One search of `state` at `maxNodes`, in the panel's update shape. No lines
 *  when the game is over (the panel says so). In a race the best line is the
 *  best move alone: the engine's race line holds only the mover's moves, which
 *  the panel would number as if the sides alternated. */
export async function analyseChineseCheckersForCeval(
  state: ChineseCheckersState,
  maxNodes: number,
  now: () => number = () => performance.now(),
): Promise<CevalUpdate> {
  const started = now();
  const evaluation = await chineseCheckersEngines.evaluate(state, { maxNodes });
  if (!evaluation) return EMPTY;
  let nodes = evaluation.nodes;
  let score: Pick<CevalLine, 'scoreCp' | 'mate'>;
  let line = evaluation.line;
  if (evaluation.mode === 'race') {
    const other = await chineseCheckersEngines.evaluate(
      { ...state, turn: state.turn === 'red' ? 'blue' : 'red' },
      { maxNodes },
    );
    nodes += other?.nodes ?? 0;
    score = raceScore(evaluation, other);
    line = [evaluation.bestMove];
  } else {
    score = searchScore(evaluation.score);
  }
  const elapsed = Math.max(1, now() - started);
  return {
    depth: evaluation.depth,
    seldepth: evaluation.depth,
    nodes,
    nps: Math.round((nodes * 1000) / elapsed),
    lines: [
      {
        multipv: 1,
        depth: evaluation.depth,
        ...score,
        pvUci: line.map((move) => formatChineseCheckersMove(move, state.rules)),
      },
    ],
  };
}
