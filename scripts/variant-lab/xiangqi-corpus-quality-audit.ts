// Read-only, snapshot-based corpus audit. No database or serving-state writes.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  validateStandardXiangqiPuzzle,
  type XiangqiPuzzle,
} from '../../packages/game/src/puzzles-xiangqi.ts';
import {
  decideXiangqiPuzzleAudit,
  XIANGQI_PUZZLE_ENDPOINT_VERSION,
  type XiangqiPuzzleSolverJudgment,
} from '../../packages/game/src/puzzles-xiangqi-endpoint.ts';
import {
  XIANGQI_PUZZLE_MINIMUM_ROOT_MOVES,
  XIANGQI_PUZZLE_ROOT_CHOICE_VERSION,
  XIANGQI_SOLVER_GATE_DEFAULTS,
  XIANGQI_SOLVER_GATE_VERSION,
  XIANGQI_SOLVER_SCORE_PROFILE,
  xiangqiPuzzleHasStartingChoice,
} from '../../packages/game/src/puzzles-xiangqi-mining.ts';
import type { XiangqiGameState, XiangqiMove } from '../../packages/game/src/variants-xiangqi.ts';
import {
  applyStandardXiangqiMove,
  isStandardXiangqiLegalMove,
} from '../../packages/game/src/variants-xiangqi-standard.ts';
import { pikafishUciToXiangqiSquares } from '../../packages/game/src/xiangqi-uci.ts';
import {
  analyzeXiangqiSolverPly,
  PikafishEngine,
  type XiangqiSolverPlyAnalysis,
} from './xiangqi-pikafish-uci.ts';

const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const coordinate = (move: XiangqiMove) =>
  `${move.from[0]}${Number(move.from.slice(1)) - 1}${move.to[0]}${Number(move.to.slice(1)) - 1}`;
const unknown = new Set([
  'missing-best',
  'missing-alternative',
  'invalid-score',
  'immediate-mate-alternatives-unchecked',
]);

export function judgeXiangqiSearchEvidence(
  solutionPly: number,
  stored: XiangqiMove,
  searches: readonly XiangqiSolverPlyAnalysis[],
  minimumDepth = 22,
): XiangqiPuzzleSolverJudgment {
  const result = (verdict: XiangqiPuzzleSolverJudgment['verdict'], reason: string) => ({
    solutionPly,
    verdict,
    reason,
  });
  if (searches.length !== 2 || searches.some((s) => unknown.has(s.reason) || !s.lines.length))
    return result('unresolved', 'incomplete-search-evidence');
  const [shallow, deep] = searches as [XiangqiSolverPlyAnalysis, XiangqiSolverPlyAnalysis];
  const immediate = new Set(deep.moveCoverage.immediateWins.map(coordinate));
  const best = (s: XiangqiSolverPlyAnalysis) => s.lines[0]?.pvUci[0] ?? '';
  const equivalent = (a: string, b: string) => a === b || (immediate.has(a) && immediate.has(b));
  const allLegalWinNow = deep.moveCoverage.legalMoveCount === immediate.size;
  if (!allLegalWinNow && deep.lines.some((line) => (line.depth ?? 0) < minimumDepth))
    return result('unresolved', 'search-under-depth');
  if (!equivalent(best(shallow), best(deep))) return result('unresolved', 'best-move-unstable');
  if (shallow.unique !== deep.unique) return result('unresolved', 'separation-unstable');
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

export async function auditXiangqiCorpusPuzzle(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'>,
  puzzle: XiangqiPuzzle,
) {
  const judgments: XiangqiPuzzleSolverJudgment[] = [];
  const evidence: {
    solutionPly: number;
    searches: XiangqiSolverPlyAnalysis[];
    elapsedMs: number;
  }[] = [];
  const validation = validateStandardXiangqiPuzzle(puzzle);
  if (!validation.ok)
    return {
      id: puzzle.id,
      puzzleHash: sha(JSON.stringify(puzzle)),
      judgments,
      evidence,
      decision: {
        disposition: 'needs-review',
        reason: 'invalid-stored-puzzle',
        firstProblemPly: null,
      },
    };
  if (!xiangqiPuzzleHasStartingChoice(puzzle.initial))
    return {
      id: puzzle.id,
      puzzleHash: sha(JSON.stringify(puzzle)),
      judgments,
      evidence,
      decision: {
        disposition: 'withhold-candidate',
        reason: 'no-choice-at-root',
        firstProblemPly: 0,
      },
    };
  let state = puzzle.initial;
  for (const [ply, move] of puzzle.solution.entries()) {
    if (ply % 2 === 0) {
      const started = Date.now();
      const searches: XiangqiSolverPlyAnalysis[] = [];
      let judgment: XiangqiPuzzleSolverJudgment;
      try {
        for (const nodes of [1_000_000, 5_000_000]) {
          const search = await analyzeXiangqiSolverPly(
            engine,
            state,
            { nodes, movetimeMs: 30_000 },
            XIANGQI_SOLVER_GATE_DEFAULTS,
            3,
          );
          if (!verifyXiangqiSearchPvs(state, search)) throw new Error('illegal-engine-pv');
          searches.push(search);
        }
        judgment = judgeXiangqiSearchEvidence(ply, move, searches);
      } catch (error) {
        judgment = {
          solutionPly: ply,
          verdict: 'unresolved',
          reason: error instanceof Error ? error.message : 'search-error',
        };
      }
      evidence.push({ solutionPly: ply, searches, elapsedMs: Date.now() - started });
      judgments.push(judgment);
      // Once a stored line fails, later moves cannot make it admissible. The
      // verified prefix is sufficient to plan a shorter replacement separately.
      if (judgment.verdict !== 'pass') break;
    }
    state = applyStandardXiangqiMove(state, move);
  }
  return {
    id: puzzle.id,
    puzzleHash: sha(JSON.stringify(puzzle)),
    judgments,
    evidence,
    decision: decideXiangqiPuzzleAudit(puzzle, judgments),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      input: { type: 'string' },
      binary: { type: 'string' },
      net: { type: 'string' },
      'expected-net-sha256': { type: 'string' },
    },
  });
  if (
    !values.binary ||
    !values.net ||
    values['expected-net-sha256'] !== XIANGQI_SOLVER_SCORE_PROFILE.networkSha256
  )
    throw new Error('Pinned CC0 binary/net arguments required');
  if (sha(readFileSync(values.net)) !== XIANGQI_SOLVER_SCORE_PROFILE.networkSha256)
    throw new Error('Network does not match the solver score profile');
  const input = JSON.parse(readFileSync(values.input ?? 0, 'utf8')) as {
    rows: { id: string; puzzle: XiangqiPuzzle }[];
  };
  if (!Array.isArray(input.rows) || input.rows.length > 500)
    throw new Error('A shard must contain at most 500 puzzles');
  const emit = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
  emit({
    type: 'policy-profile',
    rootChoiceVersion: XIANGQI_PUZZLE_ROOT_CHOICE_VERSION,
    minimumRootLegalMoves: XIANGQI_PUZZLE_MINIMUM_ROOT_MOVES,
    solverGateVersion: XIANGQI_SOLVER_GATE_VERSION,
    endpointVersion: XIANGQI_PUZZLE_ENDPOINT_VERSION,
    scoreProfile: XIANGQI_SOLVER_SCORE_PROFILE,
    gateOptions: XIANGQI_SOLVER_GATE_DEFAULTS,
    budgets: {
      nodes: [1_000_000, 5_000_000],
      movetimeMs: 30_000,
      minimumFinalDepth: 22,
      minimumMultiPv: 3,
      hashMb: 64,
      threads: 1,
    },
  });
  let engine = new PikafishEngine(values.binary, values.net, 64);
  await engine.init();
  const started = Date.now();
  try {
    for (const row of input.rows) {
      if (row.id !== row.puzzle.id) throw new Error('Snapshot id mismatch');
      if (Date.now() - started > 7_000_000) {
        emit({ type: 'budget-stop' });
        return;
      }
      const result = await auditXiangqiCorpusPuzzle(engine, row.puzzle);
      emit({ type: 'puzzle', ...result });
      if (
        result.judgments.some(
          (p) => p.verdict === 'unresolved' && /timeout|exited|search-error/i.test(p.reason),
        )
      ) {
        engine.kill();
        engine = new PikafishEngine(values.binary, values.net, 64);
        await engine.init();
      }
    }
    emit({
      type: 'complete',
      puzzles: input.rows.length,
      wallSeconds: (Date.now() - started) / 1000,
    });
  } finally {
    engine.quit();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
