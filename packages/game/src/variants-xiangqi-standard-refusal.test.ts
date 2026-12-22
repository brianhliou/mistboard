import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialXiangqiState,
  standardXiangqiCheckRefusal,
  type XiangqiBoard,
} from './index.js';

// The board bubble's reason (#1468): a piece with moves by its own movement
// rule, all of which the check rule refuses.

test('a pinned horse with no legal move: every move would leave the general in check', () => {
  const board: XiangqiBoard = {
    e1: { color: 'red', role: 'general' },
    e3: { color: 'red', role: 'horse' },
    d10: { color: 'black', role: 'general' },
    e10: { color: 'black', role: 'chariot' },
  };
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e3'), 'exposes-general');
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e3', 'd5'), 'exposes-general');
});

test('a pinned chariot that can still slide along the pin has a legal move: no reason', () => {
  const board: XiangqiBoard = {
    e1: { color: 'red', role: 'general' },
    e5: { color: 'red', role: 'chariot' },
    d10: { color: 'black', role: 'general' },
    e10: { color: 'black', role: 'chariot' },
  };
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e5'), null);
  // One refused destination is still explained on its own.
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e5', 'd5'), 'exposes-general');
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e5', 'e4'), null);
});

test('the only piece between the generals: moving it would leave them facing', () => {
  const board: XiangqiBoard = {
    e1: { color: 'red', role: 'general' },
    e5: { color: 'red', role: 'horse' },
    e10: { color: 'black', role: 'general' },
  };
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e5'), 'generals-facing');
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e5', 'd7'), 'generals-facing');
});

test('general in check and this piece cannot stop it', () => {
  const board: XiangqiBoard = {
    e1: { color: 'red', role: 'general' },
    a1: { color: 'red', role: 'horse' },
    c3: { color: 'red', role: 'horse' },
    d10: { color: 'black', role: 'general' },
    e10: { color: 'black', role: 'chariot' },
  };
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'a1'), 'in-check');
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'a1', 'c2'), 'in-check');
  // The c3 horse can block on e2, so it has a legal move.
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'c3'), null);
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'c3', 'e2'), null);
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'c3', 'a4'), 'in-check');
});

test('a horse blocked in by its own pieces has no move at all: no reason', () => {
  const { board } = createInitialXiangqiState('blocked');
  const blocked: XiangqiBoard = { ...board };
  // The b-file cannon steps back to b2, hobbling the b1 horse's legs (b2, c1).
  delete blocked.b3;
  blocked.b2 = { color: 'red', role: 'cannon' };
  assert.equal(standardXiangqiCheckRefusal(blocked, 'red', 'b1'), null);
});

test('an ordinary piece with legal moves, an unreachable point, or the other side: no reason', () => {
  const { board } = createInitialXiangqiState('normal');
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'a1'), null);
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'b1', 'b5'), null);
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'a10'), null);
  assert.equal(standardXiangqiCheckRefusal(board, 'red', 'e5'), null);
});
