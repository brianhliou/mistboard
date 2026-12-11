// Shared, bounded verification for mining and read-only corpus audits.
import type { XiangqiPuzzleGoal } from '../../packages/game/src/puzzles-xiangqi.ts';
import type { XiangqiPuzzleSolverJudgment } from '../../packages/game/src/puzzles-xiangqi-endpoint.ts';
import {
  proveXiangqiMateGoalWithRetry,
  type XiangqiMateGoalEvidence,
} from '../../packages/game/src/puzzles-xiangqi-mate.ts';
import {
  proveXiangqiMateAgainstEveryDefence,
  type XiangqiDefenceMateEvidence,
  type XiangqiDefenceProofRunBudget,
  type XiangqiMateOracle,
} from '../../packages/game/src/puzzles-xiangqi-mate-defences.ts';
import {
  XIANGQI_SOLVER_GATE_DEFAULTS,
  type XiangqiSolverUniquenessOptions,
  xiangqiSolverLineWinRate,
} from '../../packages/game/src/puzzles-xiangqi-mining.ts';
import type { XiangqiGameState, XiangqiMove } from '../../packages/game/src/variants-xiangqi.ts';
import {
  applyStandardXiangqiMove,
  isStandardXiangqiLegalMove,
} from '../../packages/game/src/variants-xiangqi-standard.ts';
import { pikafishUciToXiangqiSquares } from '../../packages/game/src/xiangqi-uci.ts';
import {
  analyzeXiangqiSolverPly,
  type PikafishEngine,
  type XiangqiSolverPlyAnalysis,
} from './xiangqi-pikafish-uci.ts';

export {
  judgeXiangqiSearchEvidence,
  verifyXiangqiSearchPvs,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5,
} from '../../packages/game/src/puzzles-xiangqi-search.ts';

import {
  judgeXiangqiSearchEvidence,
  verifyXiangqiSearchPvs,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
  type XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
  type XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5,
} from '../../packages/game/src/puzzles-xiangqi-search.ts';

const unknown = new Set([
  'missing-best',
  'missing-alternative',
  'invalid-score',
  'immediate-mate-alternatives-unchecked',
]);
const coordinate = (move: XiangqiMove) =>
  `${move.from[0]}${Number(move.from.slice(1)) - 1}${move.to[0]}${Number(move.to.slice(1)) - 1}`;
/** Only later turns may use the grader's immediate-mate exception. A rule
 * forfeit or a positive engine mate score is not a board-verified mate. */
export function completesXiangqiMateGoal(
  state: XiangqiGameState,
  move: XiangqiMove,
  solutionPly: number,
  goal?: XiangqiPuzzleGoal,
): boolean {
  if (
    solutionPly === 0 ||
    goal?.type !== 'checkmate' ||
    state.status.type !== 'playing' ||
    (goal.winner && goal.winner !== state.status.turn) ||
    !isStandardXiangqiLegalMove(state, move)
  )
    return false;
  const after = applyStandardXiangqiMove(state, move);
  return (
    after.status.type === 'finished' &&
    after.status.winner === state.status.turn &&
    (after.status.reason === 'checkmate' || after.status.reason === 'stalemate')
  );
}

export function xiangqiSearchEscalationReasons(
  solutionPly: number,
  stored: XiangqiMove,
  searches: readonly XiangqiSolverPlyAnalysis[],
  gate: XiangqiSolverUniquenessOptions = XIANGQI_SOLVER_GATE_DEFAULTS,
): string[] {
  const judgment = judgeXiangqiSearchEvidence(solutionPly, stored, searches);
  const reasons =
    judgment.verdict === 'unresolved' || judgment.reason === 'stored-answer-mismatch'
      ? [judgment.reason]
      : [];
  const deep = searches[searches.length - 1];
  if (deep?.best) {
    const rate = xiangqiSolverLineWinRate(deep.best, gate.winRateK);
    const margin = XIANGQI_PUZZLE_VERIFICATION_PROFILE.boundaryMargin;
    if (Math.abs(rate - gate.winHi) <= margin) reasons.push('near-winning-floor');
    if (deep.second) {
      const second = xiangqiSolverLineWinRate(deep.second, gate.winRateK);
      if (Math.abs(rate - second - gate.minWinRateGap) <= margin)
        reasons.push('near-separation-cutoff');
      if (deep.best.mate === 1 && Math.abs(second - gate.mateInOneMaxWinRate) <= margin)
        reasons.push('near-immediate-mate-cutoff');
    }
  }
  return reasons;
}

export async function verifyXiangqiSolverTurn(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'> &
    Partial<Pick<PikafishEngine, 'lastSearch' | 'hashMb'>>,
  state: XiangqiGameState,
  solutionPly: number,
  stored?: XiangqiMove,
  goal?: XiangqiPuzzleGoal,
  gate: XiangqiSolverUniquenessOptions = XIANGQI_SOLVER_GATE_DEFAULTS,
  /** Stored mate tasks derive this from their remaining solution length.
   * A miner without a stored line must first obtain a coherent engine hint. */
  mateIn?: number,
) {
  const searches: XiangqiSolverPlyAnalysis[] = [];
  const budgets: number[] = [];
  const transcripts: NonNullable<PikafishEngine['lastSearch']>[] = [];
  let mateGoalEvidence: XiangqiMateGoalEvidence | undefined;
  let mateGoalAttempts: XiangqiMateGoalEvidence[] = [];
  const proveMate = (
    bound: number,
    answer?: XiangqiMove,
    engineEscalationReasons: string[] = [],
  ) => {
    const verified = proveXiangqiMateGoalWithRetry(state, bound);
    mateGoalEvidence = verified.proof;
    mateGoalAttempts = verified.attempts;
    const proof = mateGoalEvidence;
    let judgment: XiangqiPuzzleSolverJudgment;
    if (proof.verdict === 'unresolved')
      judgment = { solutionPly, verdict: 'unresolved', reason: proof.reason };
    else if (proof.verdict !== 'unique')
      judgment = { solutionPly, verdict: 'fail', reason: proof.reason };
    else if (answer && coordinate(proof.winningMoves[0]!) !== coordinate(answer))
      judgment = { solutionPly, verdict: 'fail', reason: 'stored-answer-mismatch' };
    else judgment = { solutionPly, verdict: 'pass', reason: proof.reason };
    return {
      transcripts,
      searches,
      budgets,
      escalationReasons: [
        ...engineEscalationReasons,
        ...(mateGoalAttempts.length > 1 ? ['mate-goal-30s-retry'] : []),
      ],
      mateGoalEvidence,
      mateGoalAttempts,
      judgment,
    };
  };
  if (mateIn !== undefined && goal?.type !== 'checkmate')
    throw new Error('A mate bound requires a checkmate goal');
  if (goal?.winner && (state.status.type !== 'playing' || goal.winner !== state.status.turn))
    throw new Error('Mate goal winner does not match the solver');
  if (mateIn !== undefined && (!Number.isSafeInteger(mateIn) || mateIn < 1))
    return proveMate(mateIn, stored);
  if (stored && completesXiangqiMateGoal(state, stored, solutionPly, goal))
    return {
      mateGoalEvidence,
      mateGoalAttempts,
      transcripts,
      searches,
      budgets,
      escalationReasons: [],
      judgment: { solutionPly, verdict: 'pass' as const, reason: 'kernel-mate-goal-completed' },
    };
  if (goal?.type === 'checkmate' && mateIn !== undefined) return proveMate(mateIn, stored);
  const profile = XIANGQI_PUZZLE_VERIFICATION_PROFILE;
  if (engine.hashMb !== undefined && engine.hashMb !== profile.hashMb)
    throw new Error(`Puzzle verification requires engine hash ${profile.hashMb} MB`);
  let timeCapped = false;
  const search = async (nodes: number, movetimeMs: number) => {
    const result = await analyzeXiangqiSolverPly(
      engine,
      state,
      { nodes, movetimeMs },
      gate,
      profile.minimumMultiPv,
    );
    if (!verifyXiangqiSearchPvs(state, result)) throw new Error('illegal-engine-pv');
    if (engine.lastSearch) {
      transcripts.push(engine.lastSearch);
      const actualNodes = Math.max(
        0,
        ...engine.lastSearch.rawInfo.map((line) => Number(/\bnodes (\d+)/.exec(line)?.[1] ?? 0)),
      );
      if (actualNodes < nodes && engine.lastSearch.elapsedMs >= movetimeMs - 1000)
        timeCapped = true;
    }
    searches.push(result);
    budgets.push(nodes);
  };
  for (const [i, nodes] of profile.baselineNodes.entries())
    await search(nodes, profile.baselineTimeMs[i]!);
  const token = searches[1]?.lines[0]?.pvUci[0];
  const answer = stored ?? (token ? pikafishUciToXiangqiSquares(token) : null);
  if (!answer)
    return {
      mateGoalEvidence,
      mateGoalAttempts,
      transcripts,
      searches,
      budgets,
      escalationReasons: ['missing-best'],
      judgment: {
        solutionPly,
        verdict: 'unresolved' as const,
        reason: 'incomplete-search-evidence',
      },
    };
  const escalationReasons = xiangqiSearchEscalationReasons(solutionPly, answer, searches, gate);
  if (timeCapped) escalationReasons.push('search-time-cap');
  if (escalationReasons.length) await search(profile.escalationNodes, profile.escalationTimeMs);
  // Mining has no stored mate bound yet. Engine scores can propose the N,
  // but admission requires an independent all-defences board proof. A general
  // winning-advantage task never acquires a mating objective from its scores.
  const inferred = searches.at(-1)?.best?.mate;
  if (
    goal?.type !== 'winning-advantage' &&
    inferred !== null &&
    inferred !== undefined &&
    inferred > 0 &&
    !timeCapped &&
    searches.every(
      (s) =>
        !unknown.has(s.reason) &&
        s.best?.mate === inferred &&
        s.lines[0]?.pvUci[0] === coordinate(answer),
    )
  )
    return proveMate(inferred, answer, escalationReasons);
  if (
    goal?.type !== 'winning-advantage' &&
    !timeCapped &&
    searches.some((s) => s.best?.mate !== null && (s.best?.mate ?? 0) > 0)
  )
    return {
      mateGoalEvidence,
      mateGoalAttempts,
      transcripts,
      searches,
      budgets,
      escalationReasons,
      judgment: { solutionPly, verdict: 'unresolved' as const, reason: 'mate-goal-bound-unstable' },
    };
  return {
    mateGoalEvidence,
    mateGoalAttempts,
    transcripts,
    searches,
    budgets,
    escalationReasons,
    judgment: timeCapped
      ? { solutionPly, verdict: 'unresolved' as const, reason: 'search-time-cap' }
      : judgeXiangqiSearchEvidence(solutionPly, answer, searches),
  };
}

// ── v4 (#1254): engine uniqueness at every ply, board proof of the move ─────

export type XiangqiSolverTurnV4 = {
  searches: XiangqiSolverPlyAnalysis[];
  budgets: number[];
  escalationReasons: string[];
  /** The deepest search's best move: the line's solver move. */
  answer: XiangqiMove | null;
  /** The mate the deepest search scores for it, when every search agrees the
   * same move mates; null for a winning-advantage turn. */
  mateIn: number | null;
  judgment: XiangqiPuzzleSolverJudgment;
};

/**
 * One solver turn under `XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4`: the v3
 * search ladder and the lichess rule (`judgeXiangqiSearchEvidence`), with no
 * kernel shortcut. Under a profile with `mateKeyEscalation`, a turn the
 * engine scores as mate always takes the 100M search, so a runner-up that
 * also mates is read at the deepest budget. The
 * caller proves the returned move on the board.
 */
export async function verifyXiangqiSolverTurnV4(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'> &
    Partial<Pick<PikafishEngine, 'lastSearch' | 'hashMb'>>,
  state: XiangqiGameState,
  solutionPly: number,
  gate: XiangqiSolverUniquenessOptions = XIANGQI_SOLVER_GATE_DEFAULTS,
  profile: XiangqiLineMateProfile = XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
): Promise<XiangqiSolverTurnV4> {
  if (engine.hashMb !== undefined && engine.hashMb !== profile.hashMb)
    throw new Error(`Puzzle verification requires engine hash ${profile.hashMb} MB`);
  const searches: XiangqiSolverPlyAnalysis[] = [];
  const budgets: number[] = [];
  let timeCapped = false;
  const search = async (nodes: number, movetimeMs: number) => {
    const result = await analyzeXiangqiSolverPly(
      engine,
      state,
      { nodes, movetimeMs },
      gate,
      profile.minimumMultiPv,
    );
    if (!verifyXiangqiSearchPvs(state, result)) throw new Error('illegal-engine-pv');
    if (engine.lastSearch) {
      const actualNodes = Math.max(
        0,
        ...engine.lastSearch.rawInfo.map((line) => Number(/\bnodes (\d+)/.exec(line)?.[1] ?? 0)),
      );
      if (actualNodes < nodes && engine.lastSearch.elapsedMs >= movetimeMs - 1000)
        timeCapped = true;
    }
    searches.push(result);
    budgets.push(nodes);
  };
  const done = (
    answer: XiangqiMove | null,
    mateIn: number | null,
    escalationReasons: string[],
    judgment: XiangqiPuzzleSolverJudgment,
  ): XiangqiSolverTurnV4 => ({ searches, budgets, escalationReasons, answer, mateIn, judgment });
  for (const [i, nodes] of profile.baselineNodes.entries())
    await search(nodes, profile.baselineTimeMs[i]!);
  const baselineToken = searches[1]?.lines[0]?.pvUci[0];
  const baselineAnswer = baselineToken ? pikafishUciToXiangqiSquares(baselineToken) : null;
  if (!baselineAnswer)
    return done(null, null, ['missing-best'], {
      solutionPly,
      verdict: 'unresolved',
      reason: 'incomplete-search-evidence',
    });
  const escalationReasons = xiangqiSearchEscalationReasons(
    solutionPly,
    baselineAnswer,
    searches,
    gate,
  );
  if (timeCapped) escalationReasons.push('search-time-cap');
  if (profile.mateKeyEscalation && searches.some((s) => (s.best?.mate ?? 0) > 0))
    escalationReasons.push('mate-score');
  if (escalationReasons.length) await search(profile.escalationNodes, profile.escalationTimeMs);
  const deep = searches.at(-1)!;
  const token = deep.lines[0]?.pvUci[0];
  const answer = token ? pikafishUciToXiangqiSquares(token) : null;
  if (!answer)
    return done(null, null, escalationReasons, {
      solutionPly,
      verdict: 'unresolved',
      reason: 'incomplete-search-evidence',
    });
  const move = { from: answer.from, to: answer.to };
  if (timeCapped)
    return done(move, null, escalationReasons, {
      solutionPly,
      verdict: 'unresolved',
      reason: 'search-time-cap',
    });
  const judgment = judgeXiangqiSearchEvidence(solutionPly, move, searches);
  const deepMate = deep.best?.mate ?? null;
  const sawMate = searches.some((s) => (s.best?.mate ?? 0) > 0);
  if (deepMate === null || deepMate <= 0)
    return done(
      move,
      null,
      escalationReasons,
      sawMate && judgment.verdict === 'pass'
        ? { solutionPly, verdict: 'unresolved', reason: 'mate-goal-bound-unstable' }
        : judgment,
    );
  // Every search must see a mate with the same move; the length is the
  // deepest search's, since a deeper search may find a faster mate.
  const stable = searches.every(
    (s) => !unknown.has(s.reason) && (s.best?.mate ?? 0) > 0 && s.lines[0]?.pvUci[0] === token,
  );
  return done(
    move,
    deepMate,
    escalationReasons,
    !stable && judgment.verdict === 'pass'
      ? { solutionPly, verdict: 'unresolved', reason: 'mate-goal-bound-unstable' }
      : judgment,
  );
}

export type XiangqiLineMateProof = {
  move: XiangqiMove;
  mateIn: number;
  method: 'kernel' | 'defences';
  verdict: 'pass' | 'fail' | 'unresolved';
  reason: string;
  kernel?: XiangqiMateGoalEvidence;
  defences?: XiangqiDefenceMateEvidence;
};

/** The profiles whose board proofs `proveXiangqiLineMateMove` runs. */
export type XiangqiLineMateProfile =
  | typeof XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4
  | typeof XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED
  | typeof XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5;

/**
 * Prove that `move` forces mate within `mateIn` against every defence. Up to
 * mate in 3 the exhaustive kernel decides (and also rejects a second move that
 * mates within N, which the engine may have missed); past it, or when the
 * kernel runs out, every defence is played against the engine witness. Under
 * the node-bounded profile no kernel search reads the clock (#1310).
 */
export async function proveXiangqiLineMateMove(
  state: XiangqiGameState,
  move: XiangqiMove,
  mateIn: number,
  oracle: XiangqiMateOracle,
  run?: XiangqiDefenceProofRunBudget,
  profile: XiangqiLineMateProfile = XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
): Promise<XiangqiLineMateProof> {
  const kp = profile.kernelProof;
  let kernel: XiangqiMateGoalEvidence | undefined;
  if (mateIn <= kp.maxMateIn) {
    kernel = (
      'retryMaxNodes' in kp
        ? proveXiangqiMateGoalWithRetry(state, mateIn, undefined, {
            first: { maxNodes: kp.maxNodes, maxTimeMs: kp.maxTimeMs },
            retry: { maxNodes: kp.retryMaxNodes, maxTimeMs: kp.retryMaxTimeMs },
          })
        : proveXiangqiMateGoalWithRetry(state, mateIn)
    ).proof;
    const base = { move, mateIn, method: 'kernel' as const, kernel };
    if (kernel.verdict === 'no-mate')
      return { ...base, verdict: 'fail', reason: 'kernel-no-mate-within-goal' };
    // The lichess exception: a ply that mates at once may have company.
    if (
      kernel.verdict === 'ambiguous' &&
      mateIn === 1 &&
      kernel.winningMoves.some((m) => coordinate(m) === coordinate(move))
    )
      return { ...base, verdict: 'pass', reason: 'mate-in-one-alternatives-allowed' };
    if (kernel.verdict === 'ambiguous')
      return { ...base, verdict: 'fail', reason: 'mate-not-unique' };
    if (kernel.verdict === 'unique')
      return coordinate(kernel.winningMoves[0]!) === coordinate(move)
        ? { ...base, verdict: 'pass', reason: kernel.reason }
        : { ...base, verdict: 'fail', reason: 'kernel-engine-key-mismatch' };
  }
  const defences = await proveXiangqiMateAgainstEveryDefence(
    state,
    move,
    mateIn,
    oracle,
    profile.defenceProof.kernelLeafMaxTimeMs === null ? { kernelLeafMaxTimeMs: null } : {},
    run,
  );
  return {
    move,
    mateIn,
    method: 'defences',
    verdict: defences.verdict === 'proved' ? 'pass' : 'unresolved',
    // One prefix, so a reject reads `defence-time-cap` and `defence-escapes`.
    reason:
      defences.verdict === 'proved' || defences.reason.startsWith('defence-')
        ? defences.reason
        : `defence-${defences.reason}`,
    ...(kernel ? { kernel } : {}),
    defences,
  };
}

/** The engine witness for the defence proof: one MultiPV-1 search per new
 * position at the v4 oracle budget, hash cleared first, memoised by FEN. The
 * memo only saves engine time: the proof re-checks every answer on the board.
 * Each answer is charged the search's recorded time (`lastSearch.elapsedMs`,
 * which a stored search replays as recorded) and a memo hit nothing, so the
 * proof's time cap falls at the same answer live and on a replay. An engine
 * that keeps no transcript is charged nothing, live and replayed alike. */
export function pikafishXiangqiMateOracle(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'> &
    Partial<Pick<PikafishEngine, 'lastSearch'>>,
  fen: (state: XiangqiGameState) => string,
): XiangqiMateOracle & { calls: () => number } {
  const { nodes, movetimeMs, multipv } = XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4.oracle;
  const memo = new Map<string, { move: XiangqiMove; mate: number | null } | null>();
  let calls = 0;
  const oracle = async (state: XiangqiGameState) => {
    const key = fen(state);
    if (memo.has(key)) return memo.get(key)!;
    calls += 1;
    await engine.newGame();
    const [line] = await engine.analyzeFen(key, { nodes, movetimeMs }, multipv);
    const move = line?.pvUci[0] ? pikafishUciToXiangqiSquares(line.pvUci[0]) : null;
    const answer = move ? { move: { from: move.from, to: move.to }, mate: line!.score.mate } : null;
    memo.set(key, answer);
    return answer ? { ...answer, elapsedMs: engine.lastSearch?.elapsedMs ?? 0 } : null;
  };
  return Object.assign(oracle, { calls: () => calls });
}
