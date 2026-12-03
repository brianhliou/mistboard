// One analysis of a Chinese checkers position, scored the way every reader of
// it shows the score (#1232): the review panel's engine line and the stored
// whole-game analysis both call this, so one position reads the same in both.
// Scores are from the side to move; one unit is a tenth of a row of progress,
// carried as centipawns, so +100 is ten rows ahead. A found finish is a mate
// counted in the finisher's own moves.
import { CHINESE_CHECKERS_BOT_WIN_SCORE } from './chinese-checkers-bot.js';
import type { ChineseCheckersEvaluation } from './chinese-checkers-engine.js';
import { chineseCheckersEngines } from './chinese-checkers-engine-registry.js';
import type { ChineseCheckersMove, ChineseCheckersState } from './variants-chinese-checkers.js';

export type ChineseCheckersScore = { cp: number | null; mate: number | null };

export type ChineseCheckersPositionAnalysis = ChineseCheckersScore & {
  /** The engine's best move from the position. */
  bestMove: ChineseCheckersMove;
  /** The line to show. In a race it is the best move alone: the engine's race
   *  line holds only the mover's own moves, which a reader would number as if
   *  the sides alternated. */
  line: readonly ChineseCheckersMove[];
  depth: number;
  /** Nodes searched, both searches of a race included. */
  nodes: number;
  mode: ChineseCheckersEvaluation['mode'];
};

const WIN = CHINESE_CHECKERS_BOT_WIN_SCORE;
const isFoundWin = (score: number): boolean => score > WIN - 1000;
const isFoundLoss = (score: number): boolean => score < -(WIN - 1000);
/** A centipawn score with no negative zero: negamax negates a level score of 0
 *  into -0, which a reader must never be handed as a signed value. */
const toCp = (score: number): number => Math.round(score) || 0;

/** A two-sided search score from the side to move. A found finish is a mate in
 *  moves (plies / 2, at least one). */
export function chineseCheckersSearchScore(score: number): ChineseCheckersScore {
  if (isFoundWin(score)) return { cp: null, mate: Math.max(1, Math.ceil((WIN - score) / 2)) };
  if (isFoundLoss(score)) return { cp: null, mate: -Math.max(1, Math.ceil((WIN + score) / 2)) };
  return { cp: toCp(score), mate: null };
}

/**
 * A race (the sides have passed each other) is searched one side at a time,
 * and its score is the mover's own progress, not a balance. So the other side
 * is searched too, from the same board, and the two compared: a found finish
 * in n own moves beats one in m when n <= m (the mover goes first), otherwise
 * the progress difference is the score.
 */
export function chineseCheckersRaceScore(
  mover: Pick<ChineseCheckersEvaluation, 'score'>,
  other: Pick<ChineseCheckersEvaluation, 'score'> | null,
): ChineseCheckersScore {
  const moverFinish = isFoundWin(mover.score) ? WIN - mover.score : null;
  const otherFinish = other && isFoundWin(other.score) ? WIN - other.score : null;
  if (moverFinish !== null && (otherFinish === null || moverFinish <= otherFinish))
    return { cp: null, mate: Math.max(1, moverFinish) };
  if (otherFinish !== null) return { cp: null, mate: -Math.max(1, otherFinish) };
  return { cp: toCp(mover.score - (other?.score ?? 0)), mate: null };
}

/** The analysis engine's search of `state` at a fixed node budget, scored from
 *  the side to move. Deterministic for a given budget (no clock, no noise).
 *  Null when the game is over. The engine search itself is synchronous CPU
 *  work: a server runs this off its event loop. */
export async function analyseChineseCheckersForScore(
  state: ChineseCheckersState,
  maxNodes: number,
): Promise<ChineseCheckersPositionAnalysis | null> {
  const evaluation = await chineseCheckersEngines.evaluate(state, { maxNodes });
  if (!evaluation) return null;
  if (evaluation.mode !== 'race') {
    return {
      ...chineseCheckersSearchScore(evaluation.score),
      bestMove: evaluation.bestMove,
      line: evaluation.line,
      depth: evaluation.depth,
      nodes: evaluation.nodes,
      mode: evaluation.mode,
    };
  }
  const other = await chineseCheckersEngines.evaluate(
    { ...state, turn: state.turn === 'red' ? 'blue' : 'red' },
    { maxNodes },
  );
  return {
    ...chineseCheckersRaceScore(evaluation, other),
    bestMove: evaluation.bestMove,
    line: [evaluation.bestMove],
    depth: evaluation.depth,
    nodes: evaluation.nodes + (other?.nodes ?? 0),
    mode: evaluation.mode,
  };
}
