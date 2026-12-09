import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeJsonResult, pgnResult } from './game-export-shared.js';

// Chinese checkers (#1232) stores a Blue win as `blue-wins`. PGN scores the
// first seat, so a win for the second seat (Blue) is 0-1, as black-wins is.
test('pgnResult scores a Chinese checkers blue-wins as 0-1', () => {
  assert.equal(pgnResult('blue-wins'), '0-1');
  assert.equal(pgnResult('red-wins'), '1-0');
  assert.equal(pgnResult('black-wins'), '0-1');
  assert.equal(pgnResult('draw'), '1/2-1/2');
});

test('normalizeJsonResult names blue as the winner of a blue-wins game', () => {
  assert.equal(normalizeJsonResult('blue-wins'), 'blue');
  assert.equal(normalizeJsonResult('red-wins'), 'red');
});
