import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { mock } from 'node:test';
import { proveXiangqiMateGoal } from '../../packages/game/src/puzzles-xiangqi-mate.ts';
import {
  proveXiangqiMateAgainstEveryDefence,
  XiangqiDefenceProofRunBudget,
  type XiangqiMateOracle,
} from '../../packages/game/src/puzzles-xiangqi-mate-defences.ts';
import { makeXiangqiPuzzleInitial } from '../../packages/game/src/puzzles-xiangqi-mining.ts';
import type { XiangqiGameState, XiangqiMove } from '../../packages/game/src/variants-xiangqi.ts';
import {
  applyStandardXiangqiMove,
  createInitialStandardXiangqiState,
  getStandardXiangqiLegalMoves,
} from '../../packages/game/src/variants-xiangqi-standard.ts';
import { standardXiangqiEngineFen } from '../../packages/game/src/xiangqi-position.ts';
import { pikafishUciToXiangqiSquares } from '../../packages/game/src/xiangqi-uci.ts';

// xq_7c2dbfde after 52 moves: Red's i5-h7 mates in 6. The oracle answers were
// recorded once from Pikafish; the proof re-checks every defence itself.
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/long-mate-xq-7c2dbfde-52.json', import.meta.url), 'utf8'),
) as { moves: string[]; key: string; mateIn: number; oracle: Record<string, string> };
const square = (text: string): XiangqiMove => {
  const [from, to] = text.split('-') as [XiangqiMove['from'], XiangqiMove['to']];
  return { from, to };
};
const position = (): XiangqiGameState => {
  let state = createInitialStandardXiangqiState('xq-7c2dbfde');
  for (const move of fixture.moves) state = applyStandardXiangqiMove(state, square(move));
  return makeXiangqiPuzzleInitial(state, 'xq-7c2dbfde-52');
};
const key = square(fixture.key);
/** The recorded engine: its move where it was asked, nothing elsewhere. It
 * claims the mate the proof asks for, so only the board can fail a line. */
const scripted: XiangqiMateOracle = async (state, mateIn) => {
  const uci = fixture.oracle[standardXiangqiEngineFen(state)];
  const move = uci ? pikafishUciToXiangqiSquares(uci) : null;
  return move ? { move, mate: mateIn } : null;
};

test('the kernel alone finds no mate within three on the long-mate position', () => {
  const state = position();
  for (const mateIn of [1, 2, 3]) {
    // The default node cap still bounds the search; the default 3s clock is
    // what a loaded hosted runner ran out of (3.3s, 2026-12-04), so lift it.
    const proof = proveXiangqiMateGoal(state, mateIn, { maxTimeMs: 60_000 });
    assert.equal(proof.verdict, 'no-mate');
    assert.equal(proof.complete, true);
  }
});

test('i5-h7 is proved mate in 6 against every defence on xq_7c2dbfde', async () => {
  const before = JSON.stringify(position());
  const proof = await proveXiangqiMateAgainstEveryDefence(position(), key, 6, scripted);
  assert.equal(proof.verdict, 'proved');
  assert.equal(proof.reason, 'proved-against-every-defence');
  assert.deepEqual(proof.failedAt, []);
  assert.equal(proof.oracleCalls, Object.keys(fixture.oracle).length);
  assert.ok(proof.defenderNodes > 100, 'every defence was played, not just the PV');
  assert.equal(JSON.stringify(position()), before);
});

test('a defence proof with node-bounded leaves is the same on a slow machine; v2 leaves are not (#1310)', async () => {
  let now = 0;
  const slow = async <T>(fn: () => Promise<T>): Promise<T> => {
    const clock = mock.method(performance, 'now', () => (now += 100));
    try {
      return await fn();
    } finally {
      clock.mock.restore();
    }
  };
  const nodeBounded = () =>
    proveXiangqiMateAgainstEveryDefence(position(), key, 6, scripted, {
      kernelLeafMaxTimeMs: null,
    });
  const here = await nodeBounded();
  assert.equal(here.verdict, 'proved');
  assert.equal(here.limits.kernelLeafMaxTimeMs, null);
  assert.deepEqual(await slow(nodeBounded), here);
  // The v2 budget records no leaf field (its evidence keeps its shape), and
  // its 2 s leaves run out on the slow machine.
  const v2 = await proveXiangqiMateAgainstEveryDefence(position(), key, 6, scripted);
  assert.equal('kernelLeafMaxTimeMs' in v2.limits, false);
  const v2Slow = await slow(() =>
    proveXiangqiMateAgainstEveryDefence(position(), key, 6, scripted),
  );
  assert.notEqual(v2Slow.verdict, 'proved');
});

test('the same tree does not prove a mate in 5: a defence outlasts the bound', async () => {
  const proof = await proveXiangqiMateAgainstEveryDefence(position(), key, 5, scripted);
  assert.equal(proof.verdict, 'unresolved');
  assert.equal(proof.reason, 'defence-escapes');
  assert.ok(proof.failedAt.length >= 2);
  assert.deepEqual(proof.failedAt[0], key);
});

test('planted: an engine that names a non-mating move claiming mate is not trusted', async () => {
  let lied = false;
  const liar: XiangqiMateOracle = async (state, mateIn) => {
    const honest = await scripted(state, mateIn);
    if (lied || !honest) return honest;
    lied = true;
    // A quiet legal move that is not the recorded mating move.
    const other = getStandardXiangqiLegalMoves(state).find(
      (m) =>
        (m.from !== honest.move.from || m.to !== honest.move.to) &&
        !state.board[m.to] &&
        !proveXiangqiMateGoal(applyStandardXiangqiMove(state, m), 1).winningMoves.length,
    );
    assert.ok(other);
    return { move: other, mate: mateIn };
  };
  const proof = await proveXiangqiMateAgainstEveryDefence(position(), key, 6, liar);
  assert.equal(lied, true);
  assert.equal(proof.verdict, 'unresolved');
  assert.ok(
    proof.reason === 'defence-escapes' || proof.reason === 'engine-no-mate',
    `unexpected ${proof.reason}`,
  );
});

test('planted: one defence the engine cannot answer rejects the key', async () => {
  // Drop one recorded answer deep in the tree: that defence now escapes.
  const fens = Object.keys(fixture.oracle);
  const dropped = fens[Math.floor(fens.length / 2)]!;
  const partial: XiangqiMateOracle = async (state, mateIn) =>
    standardXiangqiEngineFen(state) === dropped ? null : scripted(state, mateIn);
  const proof = await proveXiangqiMateAgainstEveryDefence(position(), key, 6, partial);
  assert.equal(proof.verdict, 'unresolved');
  assert.equal(proof.reason, 'engine-no-mate');
  assert.ok(proof.failedAt.length >= 3, 'the failure names the escaping defence line');
});

test('planted: engine answers that are illegal, too slow or not mate are rejected', async () => {
  const cases: [XiangqiMateOracle, string][] = [
    [async () => ({ move: { from: 'a1', to: 'a2' }, mate: 3 }), 'engine-move-illegal'],
    [async (s, n) => ({ ...(await scripted(s, n))!, mate: n + 1 }), 'engine-mate-beyond-goal'],
    [async (s, n) => ({ ...(await scripted(s, n))!, mate: null }), 'engine-no-mate'],
    [async (s, n) => ({ ...(await scripted(s, n))!, mate: -2 }), 'engine-no-mate'],
  ];
  for (const [oracle, reason] of cases) {
    const proof = await proveXiangqiMateAgainstEveryDefence(position(), key, 6, oracle);
    assert.equal(proof.verdict, 'unresolved');
    assert.equal(proof.reason, reason);
  }
});

test('planted: each per-candidate cap and the run budget reject instead of passing', async () => {
  const capped = async (limits: Parameters<typeof proveXiangqiMateAgainstEveryDefence>[4]) =>
    proveXiangqiMateAgainstEveryDefence(position(), key, 6, scripted, limits);
  assert.equal((await capped({ maxOracleCalls: 10 })).reason, 'oracle-cap');
  assert.equal((await capped({ maxTreeNodes: 50 })).reason, 'tree-node-cap');
  assert.equal(
    (await capped({ maxKernelNodes: 20, kernelLeafMateIn: 2 })).reason,
    'kernel-node-cap',
  );
  // The clock is the answers' charged search time, never the wall clock:
  // five answers charged a second each spend a five-second cap.
  const slow = await proveXiangqiMateAgainstEveryDefence(
    position(),
    key,
    6,
    async (s, n) => {
      const answer = await scripted(s, n);
      return answer ? { ...answer, elapsedMs: 1_000 } : null;
    },
    { maxTimeMs: 5_000 },
  );
  assert.equal(slow.reason, 'time-cap');
  assert.equal(slow.verdict, 'unresolved');
  assert.equal(slow.oracleCalls, 5);
  assert.equal(slow.elapsedMs, 5_000);

  const run = new XiangqiDefenceProofRunBudget(1_000_000, 1_000_000, 300);
  const first = await proveXiangqiMateAgainstEveryDefence(position(), key, 6, scripted, {}, run);
  assert.equal(first.verdict, 'proved');
  const second = await proveXiangqiMateAgainstEveryDefence(position(), key, 6, scripted, {}, run);
  assert.equal(second.verdict, 'unresolved');
  assert.equal(second.reason, 'run-budget');
  assert.equal(run.exhausted, true);
});

test('invalid goals and keys are unresolved before any engine call', async () => {
  const never: XiangqiMateOracle = async () => {
    throw new Error('no oracle call expected');
  };
  const state = position();
  assert.equal(
    (await proveXiangqiMateAgainstEveryDefence(state, key, 16, never)).reason,
    'mate-goal-beyond-cap',
  );
  assert.equal(
    (await proveXiangqiMateAgainstEveryDefence(state, key, 0, never)).reason,
    'invalid-mate-goal',
  );
  assert.equal(
    (await proveXiangqiMateAgainstEveryDefence(state, { from: 'a1', to: 'a2' }, 6, never)).reason,
    'illegal-key',
  );
});
