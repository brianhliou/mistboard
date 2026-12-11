// Mate-in-N proofs past the exhaustive kernel's reach (#1254).
//
// `proveXiangqiMateGoal` searches every attacking move, which stops paying at
// mate in 3. This proof splits the work: an injected oracle (Pikafish, in the
// miner) names the solver's mating move at each solver turn, and the kernel
// plays EVERY legal defence against it. A key is proved only when every branch
// of that tree ends in a kernel checkmate (or xiangqi stalemate win) within
// 2N-1 plies, on the path's own repetition and progress history. The oracle is
// trusted for nothing: a move it names is only a move to try, and a branch it
// cannot finish is a failure, never a pass.
//
// What it proves: the key forces a board mate within N moves against every
// defence. What it does not prove: that no other first move also mates. The
// miner judges that with the engine's MultiPV under the lichess rule.

import { proveXiangqiMateGoal } from './puzzles-xiangqi-mate.js';
import type { XiangqiGameState, XiangqiMove } from './variants-xiangqi.js';
import {
  applyStandardXiangqiMove,
  getStandardXiangqiLegalMoves,
  isStandardXiangqiLegalMove,
} from './variants-xiangqi-standard.js';

export const XIANGQI_DEFENCE_MATE_PROFILE = {
  version: 'oracle-witness-every-defence-v1',
  /** lichess-puzzler probes mates up to 15 moves (`mate_soon = Mate(15)`). */
  maxMateIn: 15,
  /** Solver turns with this many moves or fewer left are searched by the
   * exhaustive kernel instead of the oracle: exact, and cheaper there.
   * Measured 2026-11-29 on the xq-7c2dbfde mate in 6 (1M-node oracle, CPU
   * shared with a mining run): a mate-in-2 leaf took 7.2 s, 94k kernel nodes
   * and 188 oracle calls; a mate-in-1 leaf 4.5 s, 85 nodes and 222 calls.
   * From two moves out the oracle is the cheaper search. */
  kernelLeafMateIn: 1,
  kernelLeafMaxNodes: 50_000,
  kernelLeafMaxTimeMs: 2_000,
  /** Per candidate. Hitting any of them rejects the candidate. The mate in 6
   * used 447 tree nodes and 222 oracle calls. `maxTimeMs` counts the oracle's
   * charged search time (`XiangqiMateOracleAnswer.elapsedMs`), never the wall
   * clock, so a replay from stored searches stops where the live run did. */
  maxTreeNodes: 20_000,
  maxKernelNodes: 1_000_000,
  maxOracleCalls: 1_500,
  maxTimeMs: 180_000,
} as const;

/** The longest mate a puzzle may set: mate in 15 is 29 plies. */
export const XIANGQI_PUZZLE_MAX_MATE_SOLUTION_PLIES =
  2 * XIANGQI_DEFENCE_MATE_PROFILE.maxMateIn - 1;
/** A winning-advantage line keeps the earlier cap. */
export const XIANGQI_PUZZLE_MAX_ADVANTAGE_SOLUTION_PLIES = 7;

export type XiangqiDefenceMateLimits = {
  maxTreeNodes: number;
  maxKernelNodes: number;
  maxOracleCalls: number;
  maxTimeMs: number;
  kernelLeafMateIn: number;
  /** The kernel leaf's wall-clock cap. Omitted, the profile's 2 s, and it is
   * not recorded; `null` bounds the leaf by nodes alone, so a leaf's verdict
   * does not depend on the machine (#1310). */
  kernelLeafMaxTimeMs?: number | null;
};

/** What the oracle says at a solver turn: its best move and the mate it sees
 * (moves, solver's side positive; null when it sees none). */
export type XiangqiMateOracleAnswer = {
  move: XiangqiMove;
  mate: number | null;
  /** The search time this answer is charged against `maxTimeMs`: the time
   * the engine search took when it was run, the same when it is answered
   * from stored evidence; 0 or absent when no search ran (a repeated
   * position). The proof's clock is the sum of these, so a verdict is a
   * function of the answers and never of how fast they arrived. */
  elapsedMs?: number;
};

/** Asked only at solver turns, with the moves still allowed. */
export type XiangqiMateOracle = (
  state: XiangqiGameState,
  mateIn: number,
) => Promise<XiangqiMateOracleAnswer | null>;

/** Shared by every candidate of one run. A run that has spent it rejects the
 * rest as `run-budget`, which is not a verdict on the position. */
export class XiangqiDefenceProofRunBudget {
  spentTreeNodes = 0;
  spentKernelNodes = 0;
  spentOracleCalls = 0;
  constructor(
    readonly maxTreeNodes: number,
    readonly maxKernelNodes: number,
    readonly maxOracleCalls: number,
  ) {}
  get exhausted(): boolean {
    return (
      this.spentTreeNodes >= this.maxTreeNodes ||
      this.spentKernelNodes >= this.maxKernelNodes ||
      this.spentOracleCalls >= this.maxOracleCalls
    );
  }
}

export type XiangqiDefenceMateReason =
  | 'proved-against-every-defence'
  | 'invalid-mate-goal'
  | 'illegal-key'
  | 'mate-goal-beyond-cap'
  /** The oracle saw no mate, or none within the moves left. */
  | 'engine-no-mate'
  | 'engine-mate-beyond-goal'
  | 'engine-move-illegal'
  /** A defence survives the line the oracle chose: a complete kernel search
   * at a leaf finds no mate, the bound runs out, or the game ends without the
   * solver's board win. It refutes the oracle's line, not every line. */
  | 'defence-escapes'
  | 'tree-node-cap'
  | 'kernel-node-cap'
  | 'oracle-cap'
  | 'time-cap'
  | 'run-budget';

export type XiangqiDefenceMateEvidence = {
  version: typeof XIANGQI_DEFENCE_MATE_PROFILE.version;
  mateIn: number;
  key: XiangqiMove;
  /** Anything short of a proof is unresolved: the oracle chose the line, so
   * a failure says nothing about the moves it did not choose. */
  verdict: 'proved' | 'unresolved';
  reason: XiangqiDefenceMateReason;
  /** The line to the failing node: the escaping defence, or the turn the
   * oracle could not answer. Empty on a proof. */
  failedAt: XiangqiMove[];
  solverNodes: number;
  defenderNodes: number;
  kernelNodes: number;
  oracleCalls: number;
  elapsedMs: number;
  limits: XiangqiDefenceMateLimits;
};

class Stop extends Error {
  constructor(readonly reason: XiangqiDefenceMateReason) {
    super(reason);
  }
}

const solverWon = (state: XiangqiGameState, solver: string) =>
  state.status.type === 'finished' &&
  state.status.winner === solver &&
  (state.status.reason === 'checkmate' || state.status.reason === 'stalemate');

/**
 * Prove that `key` forces a board mate within `mateIn` moves against every
 * legal defence, the oracle naming each later solver move. Anything else is
 * `unresolved` with the reason the proof stopped, and is never a pass.
 */
export async function proveXiangqiMateAgainstEveryDefence(
  state: XiangqiGameState,
  key: XiangqiMove,
  mateIn: number,
  oracle: XiangqiMateOracle,
  limits: Partial<XiangqiDefenceMateLimits> = {},
  run?: XiangqiDefenceProofRunBudget,
): Promise<XiangqiDefenceMateEvidence> {
  const profile = XIANGQI_DEFENCE_MATE_PROFILE;
  const budget: XiangqiDefenceMateLimits = {
    maxTreeNodes: limits.maxTreeNodes ?? profile.maxTreeNodes,
    maxKernelNodes: limits.maxKernelNodes ?? profile.maxKernelNodes,
    maxOracleCalls: limits.maxOracleCalls ?? profile.maxOracleCalls,
    maxTimeMs: limits.maxTimeMs ?? profile.maxTimeMs,
    kernelLeafMateIn: limits.kernelLeafMateIn ?? profile.kernelLeafMateIn,
    ...(limits.kernelLeafMaxTimeMs !== undefined
      ? { kernelLeafMaxTimeMs: limits.kernelLeafMaxTimeMs }
      : {}),
  };
  const leafMaxTimeMs =
    budget.kernelLeafMaxTimeMs === undefined
      ? profile.kernelLeafMaxTimeMs
      : budget.kernelLeafMaxTimeMs;
  /** Charged search time: the sum of the oracle answers' `elapsedMs`. Kernel
   * leaves charge nothing; their own node caps bound them. */
  let spentMs = 0;
  let solverNodes = 0;
  let defenderNodes = 0;
  let kernelNodes = 0;
  let oracleCalls = 0;
  let failedAt: XiangqiMove[] = [];
  const result = (
    verdict: XiangqiDefenceMateEvidence['verdict'],
    reason: XiangqiDefenceMateReason,
  ): XiangqiDefenceMateEvidence => ({
    version: profile.version,
    mateIn,
    key: { from: key.from, to: key.to },
    verdict,
    reason,
    failedAt,
    solverNodes,
    defenderNodes,
    kernelNodes,
    oracleCalls,
    elapsedMs: Math.round(spentMs),
    limits: budget,
  });
  if (
    state.status.type !== 'playing' ||
    !Number.isSafeInteger(mateIn) ||
    mateIn < 1 ||
    [budget.maxTreeNodes, budget.maxKernelNodes, budget.maxOracleCalls, budget.maxTimeMs].some(
      (v) => !Number.isFinite(v) || v <= 0,
    ) ||
    !Number.isSafeInteger(budget.kernelLeafMateIn) ||
    budget.kernelLeafMateIn < 0
  )
    return result('unresolved', 'invalid-mate-goal');
  if (mateIn > profile.maxMateIn) return result('unresolved', 'mate-goal-beyond-cap');
  if (!isStandardXiangqiLegalMove(state, key)) return result('unresolved', 'illegal-key');
  if (run?.exhausted) return result('unresolved', 'run-budget');
  const solver = state.status.turn;

  const tick = (kind: 'solver' | 'defender') => {
    if (kind === 'solver') solverNodes += 1;
    else defenderNodes += 1;
    if (run) run.spentTreeNodes += 1;
    if (solverNodes + defenderNodes > budget.maxTreeNodes) throw new Stop('tree-node-cap');
    if (spentMs >= budget.maxTimeMs) throw new Stop('time-cap');
    if (run?.exhausted) throw new Stop('run-budget');
  };
  /** Path from the root to the current node, for `failedAt`. */
  const path: XiangqiMove[] = [];
  const fail = (reason: XiangqiDefenceMateReason): XiangqiDefenceMateReason => {
    failedAt = [...path];
    return reason;
  };

  // Solver to move with `left` moves allowed. Returns null when proved.
  async function solverTurn(
    s: XiangqiGameState,
    left: number,
  ): Promise<XiangqiDefenceMateReason | null> {
    tick('solver');
    if (s.status.type !== 'playing') return solverWon(s, solver) ? null : fail('defence-escapes');
    if (left <= 0) return fail('defence-escapes');
    if (left <= budget.kernelLeafMateIn) {
      const room = budget.maxKernelNodes - kernelNodes;
      if (room <= 0) throw new Stop('kernel-node-cap');
      const proof = proveXiangqiMateGoal(s, left, {
        maxNodes: Math.min(profile.kernelLeafMaxNodes, room),
        maxTimeMs: leafMaxTimeMs,
      });
      kernelNodes += proof.nodes;
      if (run) run.spentKernelNodes += proof.nodes;
      // Each returned winning move carries a complete proof against every
      // defence, also when the search stopped at a second one.
      if (proof.winningMoves.length > 0) return null;
      if (proof.complete) return fail('defence-escapes');
      if (kernelNodes >= budget.maxKernelNodes) throw new Stop('kernel-node-cap');
      // An exhausted leaf falls through to the oracle.
    }
    // One oracle answer per solver turn. Following the oracle's own PV as a
    // hint was measured on the xq-7c2dbfde mate in 6 and cost more than it
    // saved (442 solver nodes and 267 oracle calls against 224 and 222).
    if (oracleCalls >= budget.maxOracleCalls) throw new Stop('oracle-cap');
    if (run?.exhausted) throw new Stop('run-budget');
    oracleCalls += 1;
    if (run) run.spentOracleCalls += 1;
    const answer = await oracle(s, left);
    const charged = answer?.elapsedMs ?? 0;
    // A cost that is not a time is an oracle fault, like a dead engine.
    if (!Number.isFinite(charged) || charged < 0)
      throw new Error(`oracle search cost error: ${charged}`);
    spentMs += charged;
    if (spentMs >= budget.maxTimeMs) throw new Stop('time-cap');
    if (!answer || answer.mate === null || answer.mate <= 0) return fail('engine-no-mate');
    if (answer.mate > left) return fail('engine-mate-beyond-goal');
    if (!isStandardXiangqiLegalMove(s, answer.move)) return fail('engine-move-illegal');
    path.push(answer.move);
    const outcome = await defenderTurn(applyStandardXiangqiMove(s, answer.move), left - 1);
    path.pop();
    return outcome;
  }

  // Defender to move, the solver then having `left` moves.
  async function defenderTurn(
    s: XiangqiGameState,
    left: number,
  ): Promise<XiangqiDefenceMateReason | null> {
    tick('defender');
    if (s.status.type !== 'playing') return solverWon(s, solver) ? null : fail('defence-escapes');
    if (left <= 0) return fail('defence-escapes');
    const defences = getStandardXiangqiLegalMoves(s);
    if (!defences.length) return fail('defence-escapes');
    // Order only decides which refutation is found first; every defence is
    // still played before a branch passes. Captures, then general moves.
    const value = (move: XiangqiMove) => {
      const role = s.board[move.to]?.role;
      return role === 'chariot' ? 9 : role === 'cannon' || role === 'horse' ? 4 : role ? 1 : 0;
    };
    defences.sort(
      (a, b) =>
        value(b) - value(a) ||
        Number(s.board[b.from]?.role === 'general') - Number(s.board[a.from]?.role === 'general'),
    );
    for (const defence of defences) {
      path.push(defence);
      const outcome = await solverTurn(applyStandardXiangqiMove(s, defence), left);
      path.pop();
      if (outcome !== null) return outcome;
    }
    return null;
  }

  try {
    path.push(key);
    const outcome = await defenderTurn(applyStandardXiangqiMove(state, key), mateIn - 1);
    path.pop();
    if (outcome === null) {
      failedAt = [];
      return result('proved', 'proved-against-every-defence');
    }
    return result('unresolved', outcome);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    failedAt = [...path];
    return result('unresolved', error.reason);
  }
}
