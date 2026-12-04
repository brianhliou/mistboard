import assert from 'node:assert/strict';
import test from 'node:test';
import { ffqBanqiStateToDealtFen, parseFFQBanqiFen } from './ffq-banqi-dealt-fen.js';
import { ffqBanqiStateToFen } from './ffq-banqi-fen.js';
import {
  applyFFQBanqiMove,
  createInitialFFQBanqiState,
  FFQ_BANQI_FACE_UP_SQUARES,
  type FFQBanqiState,
  getFFQBanqiLegalMoves,
} from './variants-ffq-banqi.js';

function seeded(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 0x100000000;
  };
}

/** Play the first legal move `plies` times: flips, steps and captures alike. */
function playOn(state: FFQBanqiState, plies: number, pick = 0): FFQBanqiState {
  let out = state;
  for (let i = 0; i < plies && out.status.type === 'playing'; i += 1) {
    const moves = getFFQBanqiLegalMoves(out);
    out = applyFFQBanqiMove(out, moves[(pick + i) % moves.length]!);
  }
  return out;
}

test('a dealt FFQ FEN is the public snapshot plus one hidden char per covered tile', () => {
  const state = createInitialFFQBanqiState('deal', 800);
  const dealt = ffqBanqiStateToDealtFen(state);
  const fields = dealt.split(' ');
  assert.equal(fields.length, 12);
  assert.equal(fields.slice(0, 11).join(' '), ffqBanqiStateToFen(state));
  assert.equal(fields[11]!.length, 32 - FFQ_BANQI_FACE_UP_SQUARES.length);
});

test('the dealt start round-trips: every covered tile keeps its identity', () => {
  const state = createInitialFFQBanqiState('deal', 800);
  const parsed = parseFFQBanqiFen(ffqBanqiStateToDealtFen(state), { gameId: 'deal' });
  assert.ok(parsed.ok);
  assert.equal(parsed.sampled, false);
  assert.deepEqual(parsed.state.board, state.board);
  assert.deepEqual(parsed.state.status, { type: 'playing', turn: 'red' });
  assert.equal(parsed.state.ply, 0);
  assert.equal(ffqBanqiStateToDealtFen(parsed.state), ffqBanqiStateToDealtFen(state));
});

test('a flip from a parsed deal turns up the piece the hidden field put there', () => {
  const state = createInitialFFQBanqiState('deal', 1234);
  const parsed = parseFFQBanqiFen(ffqBanqiStateToDealtFen(state));
  assert.ok(parsed.ok);
  const covered = state.board.findIndex((piece) => piece?.faceDown);
  const flipped = applyFFQBanqiMove(parsed.state, { from: covered, to: covered });
  const { color, role } = state.board[covered]!;
  assert.deepEqual(flipped.board[covered], { color, role, faceDown: false });
});

test('a played middlegame round-trips: HP, clocks, chases, turn and the deal', () => {
  const state = playOn(createInitialFFQBanqiState('mid', 77), 40, 3);
  assert.equal(state.status.type, 'playing');
  assert.ok(state.captures.length > 0 && state.chaseCounts.black > 0);
  const parsed = parseFFQBanqiFen(ffqBanqiStateToDealtFen(state));
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.error);
  assert.deepEqual(parsed.state.board, state.board);
  assert.deepEqual(parsed.state.hp, state.hp);
  assert.equal(parsed.state.ply, state.ply);
  assert.equal(parsed.state.moveNumber, state.moveNumber);
  assert.equal(parsed.state.noProgressClock, state.noProgressClock);
  assert.deepEqual(parsed.state.chaseCounts, state.chaseCounts);
  assert.equal(parsed.state.captures.length, state.captures.length);
  assert.equal(ffqBanqiStateToFen(parsed.state), ffqBanqiStateToFen(state));
});

test('a public FEN samples the covered tiles from the pool, reproducibly per rng', () => {
  const state = createInitialFFQBanqiState('pub', 9);
  const pub = ffqBanqiStateToFen(state);
  const a = parseFFQBanqiFen(pub, { rng: seeded(5) });
  const b = parseFFQBanqiFen(pub, { rng: seeded(5) });
  assert.ok(a.ok && b.ok);
  assert.equal(a.sampled, true);
  assert.deepEqual(a.state.board, b.state.board);
  assert.equal(ffqBanqiStateToFen(a.state), pub);
});

test('bad FFQ FENs say what is wrong', () => {
  const dealt = ffqBanqiStateToDealtFen(createInitialFFQBanqiState('bad', 3)).split(' ');
  const with_ = (i: number, value: string) => dealt.map((f, k) => (k === i ? value : f)).join(' ');
  const cases: [string, RegExp][] = [
    ['', /Empty/],
    [dealt.slice(0, 6).join(' '), /11 or 12/],
    [with_(1, '-'), /side to move/],
    [with_(2, '59'), /HP must follow/],
    [with_(5, 'x'), /chase count/],
    [with_(9, '1'), /private captures/],
    [with_(7, '0'), /move number/],
    [with_(11, dealt[11]!.slice(1)), /hidden field/],
  ];
  for (const [fen, error] of cases) {
    const parsed = parseFFQBanqiFen(fen);
    assert.equal(parsed.ok, false, fen);
    if (!parsed.ok) assert.match(parsed.error, error, fen);
  }
});
