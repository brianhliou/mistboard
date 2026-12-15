import assert from 'node:assert/strict';
import test from 'node:test';
import { ENGINE_SEAT_LOST, ENGINE_SEAT_WON } from './persistence-games.js';

// The engine roster's win/loss SQL is hand-written per seat colour. Chinese
// checkers (#1232) seats Red against Blue and stores a Blue win as blue-wins;
// without its clauses an engine's Chinese checkers games counted as neither.
function clauses(sql: string): Set<string> {
  const found = new Set<string>();
  for (const m of sql.matchAll(/engine_seats\.color = '(\w+)' AND games\.result = '([\w-]+)'/g)) {
    found.add(`${m[1]}:${m[2]}`);
  }
  return found;
}

test('engine seat results: a Chinese checkers blue seat wins on blue-wins and loses on red-wins', () => {
  const won = clauses(ENGINE_SEAT_WON);
  const lost = clauses(ENGINE_SEAT_LOST);
  assert.ok(won.has('blue:blue-wins'), 'blue seat wins on blue-wins');
  assert.ok(lost.has('blue:red-wins'), 'blue seat loses on red-wins');
  assert.ok(lost.has('red:blue-wins'), 'red seat loses on blue-wins');
});

test('engine seat results: every two-seat pairing has a win and a loss for both seats', () => {
  const won = clauses(ENGINE_SEAT_WON);
  const lost = clauses(ENGINE_SEAT_LOST);
  for (const [first, second] of [
    ['white', 'black'],
    ['red', 'black'],
    ['red', 'blue'],
  ]) {
    assert.ok(won.has(`${first}:${first}-wins`), `${first} wins`);
    assert.ok(won.has(`${second}:${second}-wins`), `${second} wins`);
    assert.ok(lost.has(`${first}:${second}-wins`), `${first} loses to ${second}`);
    assert.ok(lost.has(`${second}:${first}-wins`), `${second} loses to ${first}`);
  }
});
