// The jqe-v2 stamp: a perpetual check or chase is lost only on the offender's
// own move. Same boards and cycles under jqe-v1 pin what stays unchanged.
import assert from 'node:assert/strict';
import { createJieqiChasePosition } from './jieqi-chase.js';
import {
  applyJieqiMove,
  createInitialJieqiState,
  getJieqiLegalMoves,
  getJieqiPlayerView,
  type JieqiAdjudicationRule,
  type JieqiBoard,
  type JieqiColor,
  type JieqiGameState,
  type JieqiMove,
  type JieqiPieceRole,
  jieqiNoCapturePlyLimit,
  jieqiRepetitionPositionKey,
  parseJieqiAdjudicationRule,
} from './variants-jieqi.js';

const test: (name: string, fn: () => void | Promise<void>) => unknown = (
  process.env.VITEST ? await import('vitest') : await import('node:test')
).test;

const up = (color: JieqiColor, role: JieqiPieceRole) => ({ color, role, faceDown: false });
const parse = (line: string): JieqiMove[] =>
  line.split(' ').map((token) => {
    const [from, to] = token.split('-');
    return { from, to } as JieqiMove;
  });

const checkBoard: JieqiBoard = {
  d1: up('red', 'general'),
  f10: up('black', 'general'),
  e8: up('red', 'chariot'),
};
const checkCycle = parse('e8-f8 f10-e10 f8-e8 e10-f10');
const chaseBoard: JieqiBoard = {
  d1: up('red', 'general'),
  e10: up('black', 'general'),
  b2: up('red', 'chariot'),
  a6: up('black', 'horse'),
  h8: up('black', 'horse'),
};
const chaseCycle = parse('b2-a2 a6-b4 a2-b2 b4-a6');
const quietBoard: JieqiBoard = { d1: up('red', 'general'), f10: up('black', 'general') };
const quietCycle = parse('d1-d2 f10-f9 d2-d1 f9-f10');

function position(
  board: JieqiBoard,
  rule: JieqiAdjudicationRule | undefined,
  turn: JieqiColor = 'red',
  clock = 0,
): JieqiGameState {
  const key = jieqiRepetitionPositionKey(board, turn, rule);
  return {
    ...createInitialJieqiState('own-move', undefined, {
      repetition: true,
      ...(rule ? { adjudicationRule: rule } : {}),
    }),
    board,
    status: { type: 'playing', turn },
    noCaptureClock: clock,
    positionCounts: { [key]: 1 },
    repetitionLog: [{ key, ...(rule ? { chase: createJieqiChasePosition(board) } : {}) }],
  };
}
function play(state: JieqiGameState, moves: readonly JieqiMove[]): JieqiGameState {
  let at = state;
  for (const move of moves) {
    const next = applyJieqiMove(at, move);
    assert.notEqual(next, at, `rejected ${move.from}-${move.to}: ${JSON.stringify(at.status)}`);
    at = next;
  }
  return at;
}
const twice = (cycle: readonly JieqiMove[]) => [...cycle, ...cycle];

const CASES = [
  { name: 'check', board: checkBoard, cycle: checkCycle, reason: 'chasing' },
  { name: 'chase', board: chaseBoard, cycle: chaseCycle, reason: 'perpetual-chase' },
] as const;

for (const { name, board, cycle, reason } of CASES) {
  const loss = { type: 'finished', winner: 'black', reason };

  test(`${name}: the innocent side completing the third occurrence no longer ends the game`, () => {
    // jqe-v1 ends here, on Black's move.
    assert.deepEqual(play(position(board, 'jqe-v1'), twice(cycle)).status, loss);
    const continued = play(position(board, 'jqe-v2'), twice(cycle));
    assert.deepEqual(continued.status, { type: 'playing', turn: 'red' });
    const key = continued.repetitionLog!.at(-1)!.key;
    assert.equal(continued.positionCounts![key], 3);
    assert.equal(continued.repetitionLog!.length, 9);
    // The offender repeating its own position now loses, on its own move.
    assert.deepEqual(play(continued, [cycle[0]!]).status, loss);
  });

  test(`${name}: a cycle that starts after the offender's move still loses at its third`, () => {
    const start = play(position(board, 'jqe-v2'), [cycle[0]!]).board;
    const rotated = [...cycle.slice(1), cycle[0]!];
    for (const rule of ['jqe-v1', 'jqe-v2'] as const) {
      const before = play(position(start, rule, 'black'), twice(rotated).slice(0, 7));
      assert.deepEqual(before.status, { type: 'playing', turn: 'red' });
      assert.deepEqual(play(before, [cycle[0]!]).status, loss);
    }
  });

  test(`${name}: the offender can vary, and the clock still ends the continued game`, () => {
    const continued = play(position(board, 'jqe-v2'), twice(cycle));
    const losing = getJieqiLegalMoves(continued).filter((move) => {
      const status = applyJieqiMove(continued, move).status;
      return status.type === 'finished' && status.winner === 'black';
    });
    assert.deepEqual(losing, [cycle[0]]);
    const varied = play(continued, parse('d1-d2'));
    assert.deepEqual(varied.status, { type: 'playing', turn: 'black' });
    // The same line reaches 80 on the innocent side's completing move: a draw.
    assert.deepEqual(play(position(board, 'jqe-v2', 'red', 72), twice(cycle)).status, {
      type: 'finished',
      winner: null,
      reason: 'no-capture-clock',
    });
    // One ply short of it, the offender's own repeat at 80 is still a loss,
    // and a varying move is the clock draw.
    const last = play(position(board, 'jqe-v2', 'red', 71), twice(cycle));
    assert.equal(last.status.type, 'playing');
    assert.deepEqual(play(last, [cycle[0]!]).status, loss);
    assert.deepEqual(play(last, parse('d1-d2')).status, {
      type: 'finished',
      winner: null,
      reason: 'no-capture-clock',
    });
  });

  test(`${name}: an offender that varies and comes back faces the last three occurrences`, () => {
    // Red leaves the cycle once (a quiet general shuffle), then the innocent
    // side completes the position a fourth time. The last three occurrences now
    // contain quiet Red moves, so nobody is at fault and it is a draw.
    const idle =
      name === 'check' ? parse('d1-d2 f10-f9 d2-d1 f9-f10') : parse('b2-b1 a6-c5 b1-b2 c5-a6');
    const continued = play(position(board, 'jqe-v2'), twice(cycle));
    const back = play(continued, idle);
    assert.deepEqual(back.status, { type: 'finished', winner: null, reason: 'repetition' });
  });
}

test('draws by repetition still come at the third occurrence, whoever moves', () => {
  const legacy = play(position(quietBoard, 'jqe-v1'), twice(quietCycle));
  for (const rule of ['jqe-v1', 'jqe-v2'] as const) {
    const end = play(position(quietBoard, rule), twice(quietCycle));
    assert.deepEqual(end.status, { type: 'finished', winner: null, reason: 'repetition' });
    assert.deepEqual(end.status, legacy.status);
    const start = play(position(quietBoard, rule), [quietCycle[0]!]).board;
    const other = [...quietCycle.slice(1), quietCycle[0]!];
    assert.deepEqual(play(position(start, rule, 'black'), twice(other)).status, end.status);
  }
});

test('Black as the offender is treated the same way', () => {
  const board: JieqiBoard = {
    f1: up('red', 'general'),
    d10: up('black', 'general'),
    e3: up('black', 'chariot'),
  };
  const cycle = parse('e3-f3 f1-e1 f3-e3 e1-f1');
  const continued = play(position(board, 'jqe-v2', 'black'), twice(cycle));
  assert.deepEqual(continued.status, { type: 'playing', turn: 'black' });
  assert.deepEqual(play(continued, [cycle[0]!]).status, {
    type: 'finished',
    winner: 'red',
    reason: 'chasing',
  });
});

test('jqe-v2 keeps the 80-ply clock and the stamp parser stays closed', () => {
  assert.equal(parseJieqiAdjudicationRule('jqe-v1'), 'jqe-v1');
  assert.equal(parseJieqiAdjudicationRule('jqe-v2'), 'jqe-v2');
  assert.equal(parseJieqiAdjudicationRule(undefined), undefined);
  for (const value of ['jqe-v3', 'jqe', '', null, false, 2])
    assert.throws(() => parseJieqiAdjudicationRule(value), /adjudication/);
  assert.equal(jieqiNoCapturePlyLimit({ adjudicationRule: 'jqe-v2' }), 80);
});

test('unstamped games still stop at the third occurrence, whoever moves', () => {
  // The server tenant turns this bare draw into the perpetual-check loss.
  assert.deepEqual(play(position(checkBoard, undefined), twice(checkCycle)).status, {
    type: 'finished',
    winner: null,
    reason: 'repetition',
  });
});

test('a continued repetition says nothing about face-down pieces', () => {
  const states = (['horse', 'cannon'] as const).map((role) =>
    play(
      position(
        {
          ...chaseBoard,
          c1: { color: 'red', role, faceDown: true },
          g1: { color: 'red', role: role === 'horse' ? 'cannon' : 'horse', faceDown: true },
        },
        'jqe-v2',
      ),
      twice(chaseCycle),
    ),
  );
  assert.equal(states[0]!.status.type, 'playing');
  assert.equal(
    JSON.stringify([states[0]!.repetitionLog, states[0]!.positionCounts]),
    JSON.stringify([states[1]!.repetitionLog, states[1]!.positionCounts]),
  );
  for (const seat of ['red', 'black'] as const)
    assert.equal(
      JSON.stringify(getJieqiPlayerView(states[0]!, seat)),
      JSON.stringify(getJieqiPlayerView(states[1]!, seat)),
    );
});
