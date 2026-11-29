import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  type DuckXiangqiGameState,
  type DuckXiangqiTurn,
} from '@mistboard/game';
import {
  duckXiangqiAnalysisFsfMoves,
  duckXiangqiAnalysisKey,
  duckXiangqiAnalysisPliesToKeys,
  duckXiangqiFsfPvToTurns,
  duckXiangqiFsfTokenToTurn,
} from './duck-xiangqi-analysis-pv.js';
import type { SweepPlyEval } from './game-analysis-sweep.js';

// Every FSF string below is real output from the shipped duckxiangqi build (pin
// 1b5bdd40 + its MAX_MOVES patch, duck-xiangqi.ini, classical eval), captured
// 2026-11-28. None is hand-written, so the tests pin the dialect FSF actually
// speaks rather than the one we assume it speaks.

// Startpos, `go depth 6`: `bestmove b3e3,e3h9`, and the PV's third turn is a
// capture (the cannon on e3 takes the soldier on e7 over Red's own e4 soldier).
const STARTPOS_DEPTH6_PV = [
  'b3e3,e3h9',
  'd10e9,e9b2',
  'e3e7,e7d10',
  'e9d8,d8b2',
  'h1g3,g3g8',
  'e10e9,e9e2',
];

// A 20-turn line (seeded random opening, then FSF at 20k nodes). In the position
// after it FSF reported `score mate 1 … pv d8e10,e10c8`: the horse on d8 takes
// the black general on e10. The game ends on that capture, so the kernel's turn
// is `{d8, e10, duckTo: null}`; FSF still spells it with a duck half.
const LINE_20 = [
  'b3b7,b7b3',
  'b8b9,b9d3',
  'e4e5,e5h2',
  'b9c9,c9e2',
  'a4a5,a5b8',
  'h10g8,g8e9',
  'b7b8,b8e8',
  'i10i8,i8i10',
  'b1a3,a3c8',
  'c9e9,e9b3',
  'a3b5,b5e8',
  'c7c6,c6b1',
  'b8d8,d8h7',
  'h8d8,d8e8',
  'b5d4,d4c8',
  'd8e8,e8b6',
  'd4c6,c6c8',
  'e8d8,d8i6',
  'c6d8,d8d9',
  'i8h8,h8b1',
];

function start(): DuckXiangqiGameState {
  return createInitialDuckXiangqiState('pv-test');
}

function replay(turns: readonly DuckXiangqiTurn[]): DuckXiangqiGameState {
  return turns.reduce((state, turn) => applyDuckXiangqiTurn(state, turn), start());
}

function line20Turns(): DuckXiangqiTurn[] {
  const turns = duckXiangqiFsfPvToTurns(start(), LINE_20);
  assert.equal(turns.length, LINE_20.length, 'every token of the real line converts');
  return turns;
}

test('the first turn of the game converts (no duck on the board yet)', () => {
  assert.deepEqual(duckXiangqiFsfTokenToTurn(start(), 'b3e3,e3h9'), {
    from: 'b3',
    to: 'e3',
    duckTo: 'h9',
  });
});

test('a whole real PV converts, through a capture, to review keys', () => {
  const turns = duckXiangqiFsfPvToTurns(start(), STARTPOS_DEPTH6_PV);
  assert.deepEqual(turns.map(duckXiangqiAnalysisKey), [
    'b3e3@h9',
    'd10e9@b2',
    'e3e7@d10',
    'e9d8@b2',
    'h1g3@g8',
    'e10e9@e2',
  ]);
  // The capture really is one: e7 held a black soldier and now holds the cannon.
  const beforeCapture = replay(turns.slice(0, 2));
  assert.equal(beforeCapture.board.e7?.color, 'black');
  assert.equal(replay(turns.slice(0, 3)).board.e7?.role, 'cannon');
});

test('ten-rank squares parse (rank 10 is two digits)', () => {
  const turns = line20Turns();
  assert.deepEqual(turns[5], { from: 'h10', to: 'g8', duckTo: 'e9' });
  assert.deepEqual(turns[7], { from: 'i10', to: 'i8', duckTo: 'i10' });
});

test('a general capture converts to the kernel turn with no duck, whatever duck FSF named', () => {
  const state = replay(line20Turns());
  assert.equal(state.board.e10?.role, 'general');
  for (const token of ['d8e10,e10c8', 'd8e10,e10a2']) {
    const turn = duckXiangqiFsfTokenToTurn(state, token);
    assert.deepEqual(turn, { from: 'd8', to: 'e10', duckTo: null }, token);
    assert.equal(duckXiangqiAnalysisKey(turn), 'd8e10');
  }
  // And a PV stops after it: the game is over, nothing can follow.
  const pv = duckXiangqiFsfPvToTurns(state, ['d8e10,e10c8', 'e9e8,e8a1']);
  assert.deepEqual(pv.map(duckXiangqiAnalysisKey), ['d8e10']);
});

test('malformed or illegal tokens convert to nothing, never to a guess', () => {
  const s = start();
  // Duck half that does not start where the piece landed.
  assert.equal(duckXiangqiFsfTokenToTurn(s, 'b3e3,e4h9'), null);
  // Off-board square, garbage, empty.
  assert.equal(duckXiangqiFsfTokenToTurn(s, 'b3b11,b11a1'), null);
  assert.equal(duckXiangqiFsfTokenToTurn(s, '(none)'), null);
  assert.equal(duckXiangqiFsfTokenToTurn(s, ''), null);
  // Duck onto an occupied point (Red's chariot on a1).
  assert.equal(duckXiangqiFsfTokenToTurn(s, 'b3e3,e3a1'), null);
  // An ordinary turn with its duck half missing is not rescued as a capture.
  assert.equal(duckXiangqiFsfTokenToTurn(s, 'b3e3'), null);
  // Black piece on Red's turn.
  assert.equal(duckXiangqiFsfTokenToTurn(s, 'b8e8,e8h2'), null);
});

test('a PV is cut at its first token that does not convert', () => {
  const turns = duckXiangqiFsfPvToTurns(start(), ['b3e3,e3h9', 'zz', 'd10e9,e9b2']);
  assert.deepEqual(turns.map(duckXiangqiAnalysisKey), ['b3e3@h9']);
});

test('sweep input: every turn is a full FSF token, a general capture included', () => {
  const turns = [...line20Turns(), { from: 'd8', to: 'e10', duckTo: null } as DuckXiangqiTurn];
  const moves = duckXiangqiAnalysisFsfMoves(turns);
  assert.deepEqual(moves.slice(0, 20), LINE_20);
  // FSF refuses the bare `d8e10` and silently stops applying the list there, so
  // the capture must carry a duck half FSF accepts. Whichever point it names, it
  // must read back as the same kernel turn.
  const last = moves[20]!;
  assert.match(last, /^d8e10,e10[a-i](?:10|[1-9])$/);
  assert.deepEqual(duckXiangqiFsfTokenToTurn(replay(turns.slice(0, 20)), last), turns[20]);
});

test('sweep input stops at the first turn the kernel refuses', () => {
  const turns = line20Turns().slice(0, 3);
  const illegal: DuckXiangqiTurn = { from: 'a1', to: 'a9', duckTo: 'e5' };
  assert.deepEqual(duckXiangqiAnalysisFsfMoves([...turns, illegal, ...turns]), LINE_20.slice(0, 3));
});

test('plies are rewritten in the position each was searched in; scores pass through', () => {
  const turns = line20Turns();
  const plies: SweepPlyEval[] = [
    { ply: 0, cp: 104, mate: null, best: 'b3e3,e3h9', pv: STARTPOS_DEPTH6_PV },
    { ply: 20, cp: null, mate: 1, best: 'd8e10,e10c8', pv: ['d8e10,e10c8'] },
    // An engine with nothing to say (FSF `bestmove (none)` reaches us as null).
    { ply: 21, cp: 30000, mate: null, best: null },
  ];
  const out = duckXiangqiAnalysisPliesToKeys(
    [...turns, { from: 'd8', to: 'e10', duckTo: null }],
    plies,
  );
  assert.deepEqual(out, [
    {
      ply: 0,
      cp: 104,
      mate: null,
      best: 'b3e3@h9',
      pv: ['b3e3@h9', 'd10e9@b2', 'e3e7@d10', 'e9d8@b2', 'h1g3@g8', 'e10e9@e2'],
    },
    { ply: 20, cp: null, mate: 1, best: 'd8e10', pv: ['d8e10'] },
    { ply: 21, cp: 30000, mate: null, best: null },
  ]);
});

test('a ply whose best does not parse keeps its score and drops the move and the pv', () => {
  const out = duckXiangqiAnalysisPliesToKeys(
    [],
    [{ ply: 0, cp: 12, mate: null, best: 'b3e3,e4h9', pv: ['zz'], unstable: true }],
  );
  assert.deepEqual(out, [{ ply: 0, cp: 12, mate: null, best: null, unstable: true }]);
});

test('a ply past the replayable game keeps its score with no move', () => {
  const out = duckXiangqiAnalysisPliesToKeys(
    [],
    [{ ply: 3, cp: 5, mate: null, best: 'b3e3,e3h9', pv: ['b3e3,e3h9'] }],
  );
  assert.deepEqual(out, [{ ply: 3, cp: 5, mate: null, best: null }]);
});
