import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sweepPlyEvals } from './game-analysis-sweep.js';
import type { UciMultiPvEval } from './uci-engine-harness.js';
import {
  analyzeXiangqiGame,
  XIANGQI_ANALYSIS_ENGINE_ID,
  XIANGQI_ANALYSIS_ENGINE_VERSION,
} from './xiangqi-analysis.js';
import { type XiangqiAnalysisSearch, xiangqiAnalysisEvaluator } from './xiangqi-pikafish-engine.js';

test('analyzeXiangqiGame evaluates one point per ply cursor (0..N)', async () => {
  const seen: string[][] = [];
  const evals = await analyzeXiangqiGame(['h2e2', 'h9g7', 'b2e2'], {
    depth: 4,
    evaluate: async (moves) => {
      seen.push([...moves]);
      return { cp: moves.length * 10, mate: null, best: 'x0x0', depth: 4 };
    },
  });
  // N=3 plies -> 4 evals (startpos + after each move).
  assert.equal(evals.length, 4);
  assert.deepEqual(
    evals.map((e) => e.ply),
    [0, 1, 2, 3],
  );
  // Each eval sees the truncated prefix of the move list.
  assert.deepEqual(seen, [[], ['h2e2'], ['h2e2', 'h9g7'], ['h2e2', 'h9g7', 'b2e2']]);
  // Series carries the evaluator's Red-POV score through unchanged.
  assert.deepEqual(
    evals.map((e) => e.cp),
    [0, 10, 20, 30],
  );
});

test('analyzeXiangqiGame handles an empty game (start position only)', async () => {
  const evals = await analyzeXiangqiGame([], {
    evaluate: async () => ({ cp: 25, mate: null, best: 'h2e2', depth: 4 }),
  });
  assert.equal(evals.length, 1);
  assert.deepEqual(evals[0], { ply: 0, cp: 25, mate: null, best: 'h2e2' });
});

test('CC0 analysis uses cache version @6', () => {
  assert.equal(XIANGQI_ANALYSIS_ENGINE_VERSION, 6);
  assert.equal(XIANGQI_ANALYSIS_ENGINE_ID, 'pikafish-xiangqi-analysis@6');
});

/** A search that records each position command and answers, in call order,
 *  with SIDE-TO-MOVE scores (what Pikafish reports). */
function scriptedSearch(
  commands: string[],
  answers: ReadonlyArray<{ cp: number | null; mate?: number | null; second?: number }>,
): XiangqiAnalysisSearch {
  return async ({ positionCommand, goCommand }) => {
    commands.push(`${positionCommand} | ${goCommand}`);
    const answer = answers[commands.length - 1];
    assert.ok(answer, `unexpected search ${commands.length}: ${positionCommand}`);
    const mate = answer.mate ?? null;
    const lines: UciMultiPvEval['lines'] = [
      { index: 1, move: 'a0a1', cp: answer.cp, mate, depth: 9, pv: ['a0a1'], bound: null },
    ];
    if (answer.second !== undefined) {
      lines.push({
        index: 2,
        move: 'b0b1',
        cp: answer.second,
        mate: null,
        depth: 9,
        pv: ['b0b1'],
        bound: null,
      });
    }
    return { best: 'a0a1', cp: answer.cp, mate, depth: 9, pv: ['a0a1'], lines };
  };
}

test('a sweep from a Black-to-move FEN sends position fen and keeps every ply in Red POV', async () => {
  const fen = '1r2kab2/4a4/2n1b1c2/p1c1p3p/2p6/P4NP2/2P1P3P/2N1BC3/9/R2AKAB2 b - - 0 1';
  const line = ['c6c3', 'a4a5', 'c5c4'];
  const commands: string[] = [];
  // Red-POV truth: -50, -80, -60, mate in 3 for Black. Black is to move at
  // plies 0 and 2, Red at 1 and 3, so the side-to-move answers are:
  const evaluate = xiangqiAnalysisEvaluator(
    scriptedSearch(commands, [
      { cp: 50 },
      { cp: -80, second: -100 },
      { cp: 60 },
      { cp: null, mate: -3 },
    ]),
    { nodes: 1000, rootFen: fen },
  );
  const plies = await sweepPlyEvals(line, (moves) => evaluate(moves), 0);
  assert.deepEqual(commands, [
    `position fen ${fen} | go nodes 1000`,
    `position fen ${fen} moves c6c3 | go nodes 1000`,
    `position fen ${fen} moves c6c3 a4a5 | go nodes 1000`,
    `position fen ${fen} moves c6c3 a4a5 c5c4 | go nodes 1000`,
  ]);
  assert.deepEqual(
    plies.map((entry) => [entry.ply, entry.cp, entry.mate]),
    [
      [0, -50, null],
      [1, -80, null],
      [2, -60, null],
      [3, null, -3],
    ],
  );
  // The runner-up shares its row's POV.
  assert.deepEqual(plies[1]?.second, { move: 'b0b1', cp: -100, mate: null });
});

test('a sweep from the standard start still sends position startpos with Red-first parity', async () => {
  const commands: string[] = [];
  const evaluate = xiangqiAnalysisEvaluator(scriptedSearch(commands, [{ cp: 20 }, { cp: -30 }]), {
    nodes: 1000,
  });
  const plies = await sweepPlyEvals(['h2e2'], (moves) => evaluate(moves), 0);
  assert.deepEqual(commands, [
    'position startpos | go nodes 1000',
    'position startpos moves h2e2 | go nodes 1000',
  ]);
  assert.deepEqual(
    plies.map((entry) => entry.cp),
    [20, 30],
  );
});

test('a Red-to-move FEN keeps Red-first parity', async () => {
  const fen = '1r2kab2/4a4/2n1b1c2/p1c1p3p/2p6/5NP2/P1P1P3P/2N1BC3/9/R2AKAB2 w - - 0 1';
  const commands: string[] = [];
  const evaluate = xiangqiAnalysisEvaluator(scriptedSearch(commands, [{ cp: 40 }, { cp: 70 }]), {
    nodes: 1000,
    rootFen: fen,
  });
  const plies = await sweepPlyEvals(['a3a4'], (moves) => evaluate(moves), 0);
  assert.equal(commands[1], `position fen ${fen} moves a3a4 | go nodes 1000`);
  assert.deepEqual(
    plies.map((entry) => entry.cp),
    [40, -70],
  );
});
