// Pure search-evidence checks shared by the native miner and packet publisher.
import type { XiangqiPuzzleSolverJudgment } from './puzzles-xiangqi-endpoint.js';
import { XIANGQI_MATE_GOAL_PROFILE } from './puzzles-xiangqi-mate.js';
import { XIANGQI_DEFENCE_MATE_PROFILE } from './puzzles-xiangqi-mate-defences.js';
import {
  classifyXiangqiSolverMoveUniqueness,
  XIANGQI_SOLVER_GATE_DEFAULTS,
  type XiangqiUciScore,
  type XiangqiVerifyLine,
  xiangqiSolverMoveCoverage,
  xiangqiUciScoreToCp,
} from './puzzles-xiangqi-mining.js';
import type { XiangqiGameState, XiangqiMove } from './variants-xiangqi.js';
import {
  applyStandardXiangqiMove,
  isStandardXiangqiLegalMove,
} from './variants-xiangqi-standard.js';
import { pikafishUciToXiangqiSquares } from './xiangqi-uci.js';
export type XiangqiScoredLine = {
  rank: number;
  score: XiangqiUciScore;
  pvUci: string[];
  depth?: number;
  nodes?: number;
};
export type XiangqiSolverPlyAnalysis = {
  lines: XiangqiScoredLine[];
  best: XiangqiVerifyLine | undefined;
  second: XiangqiVerifyLine | undefined;
  unique: boolean;
  reason: ReturnType<typeof classifyXiangqiSolverMoveUniqueness>['reason'];
  moveCoverage: ReturnType<typeof xiangqiSolverMoveCoverage>;
};
export function normalizeXiangqiSearchEvidence(
  state: XiangqiGameState,
  lines: XiangqiScoredLine[],
): XiangqiSolverPlyAnalysis {
  const moveCoverage = xiangqiSolverMoveCoverage(state);
  const convert = (line: XiangqiScoredLine | undefined): XiangqiVerifyLine | undefined => {
    if (!line) return undefined;
    const scoreCp = xiangqiUciScoreToCp(line.score);
    return scoreCp === null ? undefined : { scoreCp, mate: line.score.mate };
  };
  const normalized = lines.map(convert).filter((v): v is XiangqiVerifyLine => v !== undefined);
  const best = convert(lines[0]),
    second = convert(lines[1]);
  const verdict = classifyXiangqiSolverMoveUniqueness(best, second, XIANGQI_SOLVER_GATE_DEFAULTS, {
    lines: normalized,
    legalMoveCount: moveCoverage.legalMoveCount,
  });
  return { lines, best, second, unique: verdict.unique, reason: verdict.reason, moveCoverage };
}
export const XIANGQI_PUZZLE_VERIFICATION_PROFILE = {
  version: 'cc0-25m-selective-100m-mate-goal-v3',
  baselineNodes: [5_000_000, 25_000_000],
  baselineTimeMs: [30_000, 90_000],
  escalationNodes: 100_000_000,
  escalationTimeMs: 180_000,
  boundaryMargin: 0.03,
  minimumFinalDepth: 22,
  minimumMultiPv: 3,
  hashMb: 64,
  threads: 1,
} as const;

/**
 * Verification for mates past mate in 3 (#1254), set 2026-11-29. v3 let the
 * kernel's uniqueness within N stand in for the engine's at a mating key, so a
 * second move that also mated, more slowly, passed; and the kernel cannot
 * prove a mate past three. v4 splits the two questions:
 *
 * - Uniqueness, by the lichess rule, from the engine at EVERY solver ply: a
 *   ply whose runner-up also mates is rejected, except a ply that mates at
 *   once. The search ladder is v3's (MultiPV 3 at 5M/30 s, then 25M/90 s,
 *   25M matching lichess-puzzler's pair limit), and a key the engine scores as
 *   mate always runs the 100M/180 s search on top, so the runner-up of a long
 *   mate is read at four times lichess's budget.
 * - Soundness, from a board proof of the move the engine chose: the kernel's
 *   single-move proof up to mate in 3, else (or when it runs out) every
 *   defence played against an engine witness (`XIANGQI_DEFENCE_MATE_PROFILE`).
 *
 * The defender's reply in the shown line is the engine's best at 25M/90 s,
 * and a shown line shorter than the proved N is rejected, as in v3.
 */
export const XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4 = {
  version: 'cc0-25m-mate-key-100m-defence-proof-goal-rule-v4',
  baselineNodes: [5_000_000, 25_000_000],
  baselineTimeMs: [30_000, 90_000],
  escalationNodes: 100_000_000,
  escalationTimeMs: 180_000,
  /** A key whose baseline searches score a mate always escalates. */
  mateKeyEscalation: true,
  /** v3 judged later mating plies by the kernel alone. */
  engineUniquenessEveryPly: true,
  boundaryMargin: 0.03,
  minimumFinalDepth: 22,
  minimumMultiPv: 3,
  hashMb: 64,
  threads: 1,
  defenderReply: { nodes: 25_000_000, movetimeMs: 90_000, multipv: 1 },
  kernelProof: {
    version: XIANGQI_MATE_GOAL_PROFILE.version,
    maxMateIn: 3,
    maxNodes: XIANGQI_MATE_GOAL_PROFILE.maxNodes,
    maxTimeMs: XIANGQI_MATE_GOAL_PROFILE.maxTimeMs,
  },
  defenceProof: XIANGQI_DEFENCE_MATE_PROFILE,
  /** The witness: one search per new position, hash cleared first, so an
   * answer does not depend on the order the tree was walked. */
  oracle: { nodes: 1_000_000, movetimeMs: 20_000, multipv: 1, clearHash: true },
} as const;

/**
 * v4 with every board proof bounded by nodes alone (#1310). v4's kernel stops
 * at 3 s (retry 30 s) and its defence leaves at 2 s, before their node caps on
 * a slow or busy machine, so a `mate-goal-budget-exhausted` verdict depended
 * on the CPU it ran on. Here the kernel never reads the clock. The node caps
 * are what the wall-clock caps reached on an M3 Max on 2026-12-03: about
 * 40k kernel nodes/s on the mate-goal regression fixtures (median of eleven
 * runs, 31k-52k), so 3 s is 120k nodes and 30 s is 1.2M. The leaf keeps v4's
 * 50k nodes: 2 s reached about 80k, so its node cap already bound first.
 * Everything else is v4's.
 */
export const XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED = {
  ...XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
  version: 'cc0-25m-mate-key-100m-defence-proof-goal-rule-v4-node-bounded',
  kernelProof: {
    version: XIANGQI_MATE_GOAL_PROFILE.version,
    maxMateIn: 3,
    maxNodes: 120_000,
    maxTimeMs: null,
    retryMateIn: XIANGQI_MATE_GOAL_PROFILE.retryMateIn,
    retryMaxNodes: 1_200_000,
    retryMaxTimeMs: null,
  },
  defenceProof: { ...XIANGQI_DEFENCE_MATE_PROFILE, kernelLeafMaxTimeMs: null },
} as const;

/**
 * v4 node-bounded without the automatic 100M search on a mating key
 * (decided 2026-12-04). A key the engine scores as mate is judged at 25M,
 * lichess-puzzler's limit; the 100M search still runs when the baseline
 * searches disagree, fall short, or hit their clock. Replayed from stored
 * searches over the 1,538-game re-mine, the 100M search changed 12 of 4,149
 * uniqueness verdicts in both directions and no puzzle among the 1,511 games
 * the replay could judge, while taking 71% of verification time.
 */
export const XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5 = {
  ...XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
  version: 'cc0-25m-defence-proof-goal-rule-v5-node-bounded',
  mateKeyEscalation: false,
} as const;

const unknown = new Set([
  'missing-best',
  'missing-alternative',
  'invalid-score',
  'immediate-mate-alternatives-unchecked',
]);
const coordinate = (move: XiangqiMove) =>
  `${move.from[0]}${Number(move.from.slice(1)) - 1}${move.to[0]}${Number(move.to.slice(1)) - 1}`;

export function judgeXiangqiSearchEvidence(
  solutionPly: number,
  stored: XiangqiMove,
  searches: readonly XiangqiSolverPlyAnalysis[],
  minimumDepth = XIANGQI_PUZZLE_VERIFICATION_PROFILE.minimumFinalDepth as number,
): XiangqiPuzzleSolverJudgment {
  const result = (verdict: XiangqiPuzzleSolverJudgment['verdict'], reason: string) => ({
    solutionPly,
    verdict,
    reason,
  });
  if (
    searches.length < 2 ||
    searches.length > 3 ||
    searches.some((s) => unknown.has(s.reason) || !s.lines.length)
  )
    return result('unresolved', 'incomplete-search-evidence');
  const deep = searches[searches.length - 1]!;
  const immediate = new Set(deep.moveCoverage.immediateWins.map(coordinate));
  const best = (s: XiangqiSolverPlyAnalysis) => s.lines[0]?.pvUci[0] ?? '';
  const equivalent = (a: string, b: string) => a === b || (immediate.has(a) && immediate.has(b));
  const allLegalWinNow = deep.moveCoverage.legalMoveCount === immediate.size;
  if (!allLegalWinNow && deep.lines.some((line) => (line.depth ?? 0) < minimumDepth))
    return result('unresolved', 'search-under-depth');
  if (!searches.every((s) => equivalent(best(s), best(deep))))
    return result('unresolved', 'best-move-unstable');
  if (!searches.every((s) => s.unique === deep.unique))
    return result('unresolved', 'separation-unstable');
  if (!deep.unique) return result('fail', deep.reason);
  if (!searches.every((s) => equivalent(best(s), coordinate(stored))))
    return result('fail', 'stored-answer-mismatch');
  return result('pass', deep.reason);
}

export function verifyXiangqiSearchPvs(
  state: XiangqiGameState,
  analysis: XiangqiSolverPlyAnalysis,
): boolean {
  for (const line of analysis.lines) {
    let current = { ...state, positionCounts: {}, progressClock: 0 };
    for (const token of line.pvUci) {
      if (current.status.type !== 'playing') break;
      const move = pikafishUciToXiangqiSquares(token);
      if (!move || !isStandardXiangqiLegalMove(current, move)) return false;
      current = applyStandardXiangqiMove(current, move);
    }
  }
  return true;
}
