import type { XiangqiGameState, XiangqiMove } from '../../packages/game/src/variants-xiangqi.ts';
import {
  applyStandardXiangqiMove,
  isStandardXiangqiLegalMove,
} from '../../packages/game/src/variants-xiangqi-standard.ts';
import { formatXiangqiAlgebraicMove } from '../../packages/game/src/xiangqi-notation-format.ts';
import { pikafishUciToXiangqiSquares } from '../../packages/game/src/xiangqi-uci.ts';

export type ReviewLine = {
  rank: number;
  score: { cp: number | null; mate: number | null };
  depth?: number;
  pvUci: string[];
  forced?: { score: { cp: number | null; mate: number | null }; depth?: number; pvUci: string[] };
};
export type ReviewPosition = {
  solutionPly: number;
  source: 'corpus' | 'pilot' | 'experiment';
  searches: {
    lines: ReviewLine[];
    experiment?: { nodes: number; elapsedMs: number; stopReason: string };
  }[];
};
export type AssistantReview = {
  puzzleHash: string;
  verdict: 'retire' | 'keep' | 'shorten' | 'deepen' | 'curate';
  confidence: 'high' | 'moderate';
  reason: string;
  observations: string[];
  preferredPly?: number;
};
export type ReviewSummary = {
  title: string;
  recommendation: string;
  findings: {
    title: string;
    evidence: string;
    action: string;
    code: string;
    puzzleHash: string;
    ply: number;
  }[];
  nextSteps: string[];
};
export type ReviewCase = {
  id: string;
  code: string;
  puzzleHash: string;
  puzzle: {
    title: string;
    initial: XiangqiGameState;
    solution: XiangqiMove[];
    goal: { type: string };
    sourceGame?: { ply: number };
  };
  decision: {
    disposition: string;
    reason: string;
    firstProblemPly: number | null;
    replacement?: { solution: XiangqiMove[]; endpointKind: string };
  };
  positions: ReviewPosition[];
  sampleGroup?: string;
};

export function positionAt(puzzle: ReviewCase['puzzle'], ply: number): XiangqiGameState {
  if (!Number.isInteger(ply) || ply < 0 || ply >= puzzle.solution.length)
    throw new Error('Invalid puzzle position');
  let state = puzzle.initial;
  for (const move of puzzle.solution.slice(0, ply)) {
    if (state.status.type !== 'playing' || !isStandardXiangqiLegalMove(state, move))
      throw new Error('Invalid stored puzzle prefix');
    state = applyStandardXiangqiMove(state, move);
  }
  return state;
}

export function traceLine(initial: XiangqiGameState, tokens: readonly string[]) {
  const states: XiangqiGameState[] = [{ ...initial, progressClock: 0, positionCounts: {} }];
  const steps: {
    move: XiangqiMove;
    san: string;
    side: 'red' | 'black';
    captured?: string;
    mover: string;
  }[] = [];
  for (const token of tokens) {
    const state = states.at(-1)!;
    if (state.status.type !== 'playing') break;
    const move = pikafishUciToXiangqiSquares(token);
    if (!move || !isStandardXiangqiLegalMove(state, move))
      throw new Error(`Illegal continuation: ${token}`);
    const piece = state.board[move.from]!;
    steps.push({
      move,
      san: formatXiangqiAlgebraicMove(state, move) ?? `${move.from}-${move.to}`,
      side: state.status.turn,
      mover: piece.role,
      captured: state.board[move.to]?.role,
    });
    states.push(applyStandardXiangqiMove(state, move));
  }
  return { states, steps };
}

export function scoreLabel(score: ReviewLine['score']): string {
  if (score.mate !== null) return `Mate ${score.mate}`;
  if (score.cp === null) return 'Unknown';
  return `${score.cp >= 0 ? '+' : ''}${(score.cp / 100).toFixed(2)}`;
}

export function chance(score: ReviewLine['score'] | undefined): number | null {
  if (!score) return null;
  if (score.mate !== null) return score.mate > 0 ? 1 : 0;
  return score.cp === null ? null : 1 / (1 + Math.exp(-0.00465696 * score.cp));
}

export const verdictLabels = {
  retire: 'Recommend retiring',
  keep: 'Keep',
  shorten: 'Shorter exercise',
  deepen: 'Needs more analysis',
  curate: 'Useful tactic; review the rule',
} as const;
