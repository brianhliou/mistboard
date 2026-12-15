// The v4 line builder (#1254) on a real long mate: xq_7c2dbfde after 52
// moves, where Red's i5-h7 mates in 6. The engine is scripted from the
// recorded oracle answers, so the test needs no Pikafish; every defence is
// still played on the board by the proof.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  applyStandardXiangqiMove,
  createInitialStandardXiangqiState,
  getStandardXiangqiLegalMoves,
  makeXiangqiPuzzleInitial,
  pikafishUciToXiangqiSquares,
  standardXiangqiEngineFen,
  type XiangqiGameState,
  type XiangqiMove,
  xiangqiMoveToPikafishUci,
} from '../../packages/game/src/index.ts';
import {
  DPXQ_RESERVE_MINING_PROFILE_V2,
  DPXQ_RESERVE_MINING_PROFILE_V4,
  xiangqiCorpusMinerOptions,
} from './xiangqi-corpus-mine.ts';
import type { XiangqiScoredLine } from './xiangqi-pikafish-uci.ts';
import { buildDefenceProvedLine } from './xiangqi-puzzle-miner.ts';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/long-mate-xq-7c2dbfde-52.json', import.meta.url), 'utf8'),
) as { moves: string[]; key: string; mateIn: number; oracle: Record<string, string> };
const square = (text: string): XiangqiMove => {
  const [from, to] = text.split('-') as [XiangqiMove['from'], XiangqiMove['to']];
  return { from, to };
};
const gameAt52 = (): XiangqiGameState => {
  let state = createInitialStandardXiangqiState('xq-7c2dbfde');
  for (const move of fixture.moves) state = applyStandardXiangqiMove(state, square(move));
  return state;
};
/** What the builder asks the engine about: the history-free puzzle start. */
const puzzleAt52 = () => makeXiangqiPuzzleInitial(gameAt52(), 'xq-7c2dbfde-52');
const same = (a: XiangqiMove, b: XiangqiMove) => a.from === b.from && a.to === b.to;
const opts = xiangqiCorpusMinerOptions(DPXQ_RESERVE_MINING_PROFILE_V2);

/** The recorded tree, read back: for each solver position the oracle's move
 * and its mate distance in that tree, and for each defender position the
 * defence that lasts longest (the engine's best defence). */
function recordedTree() {
  const solver = new Map<string, { state: XiangqiGameState; move: XiangqiMove; mate: number }>();
  const defence = new Map<string, { move: XiangqiMove; mate: number }>();
  const visit = (state: XiangqiGameState, depth = 0): number => {
    const fen = standardXiangqiEngineFen(state);
    const known = solver.get(fen);
    if (known) return known.mate;
    // The proof is handed the key; the oracle was asked only below it.
    const uci = depth === 0 ? xiangqiMoveToPikafishUci(square(fixture.key)) : fixture.oracle[fen];
    if (!uci) return 1; // the proof's kernel leaf: a mate in one
    const move = pikafishUciToXiangqiSquares(uci)!;
    const after = applyStandardXiangqiMove(state, { from: move.from, to: move.to });
    let longest = 0;
    let best: XiangqiMove | null = null;
    if (after.status.type === 'playing')
      for (const reply of getStandardXiangqiLegalMoves(after)) {
        const next = applyStandardXiangqiMove(after, reply);
        const left = next.status.type === 'playing' ? visit(next, depth + 1) : 0;
        if (left > longest || !best) [longest, best] = [left, reply];
      }
    const mate = 1 + longest;
    solver.set(fen, { state, move: { from: move.from, to: move.to }, mate });
    if (best) defence.set(standardXiangqiEngineFen(after), { move: best, mate: longest });
    return mate;
  };
  visit(puzzleAt52());
  return { solver, defence };
}
const tree = recordedTree();

type Script = {
  /** Replace the lines the engine gives for one solver position. */
  solverLines?: (fen: string, honest: XiangqiScoredLine[]) => XiangqiScoredLine[];
  defence?: (fen: string, honest: XiangqiMove) => XiangqiMove;
};
const line = (rank: number, move: XiangqiMove, score: XiangqiScoredLine['score']) => ({
  rank,
  score,
  depth: 30,
  pvUci: [xiangqiMoveToPikafishUci(move)],
});
function scriptedEngine(script: Script = {}) {
  const calls: { fen: string; nodes: number; ranks: number }[] = [];
  return {
    calls,
    newGame: async () => {},
    analyzeFen: async (fen: string, limits: { nodes?: number }, ranks: number) => {
      calls.push({ fen, nodes: limits.nodes ?? 0, ranks });
      const atSolver = tree.solver.get(fen);
      if (atSolver) {
        // The recorded move mates; the runners-up are quiet and well behind.
        const others = getStandardXiangqiLegalMoves(atSolver.state)
          .filter((m) => !same(m, atSolver.move))
          .slice(0, 2);
        const honest = [
          line(1, atSolver.move, { cp: null, mate: atSolver.mate }),
          ...others.map((m, i) => line(i + 2, m, { cp: -100 * (i + 1), mate: null })),
        ] as XiangqiScoredLine[];
        return (script.solverLines?.(fen, honest) ?? honest).slice(0, ranks);
      }
      const atDefence = tree.defence.get(fen);
      if (atDefence) {
        const move = script.defence?.(fen, atDefence.move) ?? atDefence.move;
        return [line(1, move, { cp: null, mate: -atDefence.mate })] as XiangqiScoredLine[];
      }
      return [];
    },
  };
}
const rootFen = standardXiangqiEngineFen(puzzleAt52());

test('the recorded tree is a mate in 6 with i5-h7', () => {
  const root = tree.solver.get(rootFen);
  assert.ok(root);
  assert.equal(root.mate, fixture.mateIn);
  assert.deepEqual(root.move, square(fixture.key));
});

test('the v4 builder proves i5-h7 against every defence, then refuses the line: at three left a second move mates', async () => {
  // Found 2026-11-29 building #1254: the game's own mate in 6 is not a
  // lichess-unique puzzle. Along the longest defences, with three moves left,
  // f2-f10 mates as well as the shown h7-g9, so the rule rejects the line
  // after the defence proof has passed at 6, 5 and 4. That holds under #1039's
  // goal rule too: both mate within the three moves left.
  const engine = scriptedEngine();
  const result = await buildDefenceProvedLine(engine, gameAt52(), opts);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'mate-not-unique');
  const proofs = result.proofs ?? [];
  assert.deepEqual(
    proofs.map((p) => [p.mateIn, p.method, p.verdict]),
    [
      [6, 'defences', 'pass'],
      [5, 'defences', 'pass'],
      [4, 'defences', 'pass'],
      [3, 'kernel', 'fail'],
    ],
  );
  assert.ok((proofs[0]?.defences?.defenderNodes ?? 0) > 100, 'every defence was played');
  assert.deepEqual((proofs[3]?.kernel?.winningMoves ?? []).map((m) => `${m.from}-${m.to}`).sort(), [
    'f2-f10',
    'h7-g9',
  ]);
  // Every mating solver turn read its runners-up at the deepest budget.
  const deep = engine.calls.filter((c) => c.nodes === 100_000_000);
  assert.equal(deep.length, 4);
  assert.ok(deep.every((c) => c.ranks === 3));
});

const atRoot = (second: XiangqiScoredLine['score']) =>
  scriptedEngine({
    solverLines: (fen, honest) =>
      fen === rootFen ? [honest[0]!, { ...honest[1]!, score: second }, honest[2]!] : honest,
  });

test('planted: a runner-up that also mates within the goal rejects the key before any proof (#1039)', async () => {
  const result = await buildDefenceProvedLine(atRoot({ cp: null, mate: 6 }), gameAt52(), opts);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'mate-not-unique');
  assert.equal(result.ok || result.proofs, undefined, 'rejected before any proof ran');
});

for (const [name, second] of [
  ['mates slower (mate in 8 against a mate in 6)', { cp: null, mate: 8 }],
  ['wins outright without a mate', { cp: 2900, mate: null }],
] as const)
  test(`planted: a runner-up that ${name} does not reject the key (#1039)`, async () => {
    // The old any-second-mate and win-gap rules rejected this at the root.
    // Under the goal rule the key is proved, and the line fails only where a
    // second move mates within the moves left (three left, as above).
    const result = await buildDefenceProvedLine(atRoot(second), gameAt52(), opts);
    assert.equal(!result.ok && result.reason, 'mate-not-unique');
    assert.deepEqual(
      (result.proofs ?? []).map((p) => [p.mateIn, p.verdict]),
      [
        [6, 'pass'],
        [5, 'pass'],
        [4, 'pass'],
        [3, 'fail'],
      ],
    );
  });

test('planted: a runner-up that mates later in the line is followup-not-unique', async () => {
  const later = [...tree.solver.entries()].find(([, v]) => v.mate === 4)?.[0];
  const engine = scriptedEngine({
    solverLines: (fen, honest) =>
      fen !== rootFen && tree.solver.get(fen)?.mate === 4
        ? [honest[0]!, { ...honest[1]!, score: { cp: null, mate: 4 } }, honest[2]!]
        : honest,
  });
  assert.ok(later);
  const result = await buildDefenceProvedLine(engine, gameAt52(), opts);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'followup-not-unique');
});

// Decided 2026-12-03: v4 ends an advantage line once the material is won. A
// mate line is not an advantage line, so v4 rejects it on ambiguity exactly as
// before, at the root and later in the line.
const optsV4 = xiangqiCorpusMinerOptions(DPXQ_RESERVE_MINING_PROFILE_V4);

test('v4: a mate line with a second mate three moves from the end still rejects as mate-not-unique', async () => {
  const result = await buildDefenceProvedLine(scriptedEngine(), gameAt52(), optsV4);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'mate-not-unique');
});

test('v4: a mate line with a runner-up that mates later still rejects as followup-not-unique', async () => {
  const engine = scriptedEngine({
    solverLines: (fen, honest) =>
      fen !== rootFen && tree.solver.get(fen)?.mate === 4
        ? [honest[0]!, { ...honest[1]!, score: { cp: null, mate: 4 } }, honest[2]!]
        : honest,
  });
  const result = await buildDefenceProvedLine(engine, gameAt52(), optsV4);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'followup-not-unique');
});

test('v4: a mate line whose runner-up mates at the root still rejects before any proof', async () => {
  const result = await buildDefenceProvedLine(atRoot({ cp: null, mate: 6 }), gameAt52(), optsV4);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'mate-not-unique');
});

test('planted: an engine claiming mate with a move that does not mate is not admitted', async () => {
  const honestKey = square(fixture.key);
  const quiet = getStandardXiangqiLegalMoves(gameAt52()).find(
    (m) => !same(m, honestKey) && !gameAt52().board[m.to],
  )!;
  const engine = scriptedEngine({
    solverLines: (fen, honest) =>
      fen === rootFen
        ? ([line(1, quiet, { cp: null, mate: 6 }), ...honest.slice(1)] as XiangqiScoredLine[])
        : honest,
  });
  const result = await buildDefenceProvedLine(engine, gameAt52(), opts);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.reason.startsWith('defence-'), !result.ok ? result.reason : '');
  assert.equal(!result.ok && result.proofs?.[0]?.verdict, 'unresolved');
});

test('planted: a mate claimed one move too short is refused: the best defence outlasts it', async () => {
  const engine = scriptedEngine({
    solverLines: (fen, honest) =>
      fen === rootFen
        ? [{ ...honest[0]!, score: { cp: null, mate: 5 } }, ...honest.slice(1)]
        : honest,
  });
  const result = await buildDefenceProvedLine(engine, gameAt52(), opts);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'defence-engine-mate-beyond-goal');
});

test('planted: a mate past the cap (mate in 16) is refused before any proof', async () => {
  const engine = scriptedEngine({
    solverLines: (fen, honest) =>
      fen === rootFen
        ? [{ ...honest[0]!, score: { cp: null, mate: 16 } }, ...honest.slice(1)]
        : honest,
  });
  const result = await buildDefenceProvedLine(engine, gameAt52(), opts);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'mate-goal-beyond-cap');
  assert.equal(!result.ok && result.proofs, undefined);
});

test('planted: a shown defence that gives up early makes the line too short for its title', async () => {
  // At the first defender turn, play the defence that is mated fastest.
  const afterKey = applyStandardXiangqiMove(puzzleAt52(), square(fixture.key));
  const firstDefenceFen = standardXiangqiEngineFen(afterKey);
  const fastest = getStandardXiangqiLegalMoves(afterKey)
    .map((m) => {
      const next = applyStandardXiangqiMove(afterKey, m);
      return { m, left: tree.solver.get(standardXiangqiEngineFen(next))?.mate ?? 1 };
    })
    .sort((a, b) => a.left - b.left)[0]!;
  assert.ok(fastest.left < 5, 'some defence shortens the mate');
  const engine = scriptedEngine({
    defence: (fen, honest) => (fen === firstDefenceFen ? fastest.m : honest),
  });
  const result = await buildDefenceProvedLine(engine, gameAt52(), opts);
  assert.equal(result.ok, false);
  assert.ok(
    !result.ok && /mate-goal-length-mismatch|defence-|unique|unresolved/.test(result.reason),
    !result.ok ? result.reason : '',
  );
});
