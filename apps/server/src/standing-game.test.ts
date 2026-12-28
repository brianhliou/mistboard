import assert from 'node:assert/strict';
import { test } from 'node:test';
import { standingGame } from './standing-game.js';

const ev = (type: string, at: number) => ({ type, at });

test('a log without an undo comes back as the same array', () => {
  const log = [ev('room-created', 1), ev('move-played', 5)];
  assert.equal(standingGame(log), log);
});

test('times run on as if what was taken back had never been played', () => {
  const log = [
    ev('room-created', 0),
    ev('clock-started', 10),
    ev('move-played', 20),
    ev('move-played', 25),
    ev('move-undone', 40),
    ev('clock-paused', 41),
    ev('clock-resumed', 90),
    ev('move-undone', 95),
    ev('position-restored', 100),
    ev('move-played', 103),
    ev('clock-paused', 104),
    ev('clock-resumed', 120),
    ev('move-played', 121),
  ];
  assert.deepEqual(standingGame(log), [
    ev('room-created', 0),
    ev('clock-started', 10),
    ev('move-played', 20),
    ev('move-played', 25),
    ev('move-played', 28),
    ev('clock-paused', 29),
    ev('clock-resumed', 45),
    ev('move-played', 46),
  ]);
});

test('an undo of a move played after an undo adds up', () => {
  const log = [
    ev('clock-started', 0),
    ev('move-undone', 10),
    ev('move-undone', 12),
    ev('position-restored', 20),
    ev('move-undone', 30),
    ev('move-undone', 32),
    ev('position-restored', 50),
    ev('move-played', 57),
    ev('seat-resigned', 60),
  ];
  assert.deepEqual(standingGame(log), [
    ev('clock-started', 0),
    ev('move-played', 7),
    ev('seat-resigned', 10),
  ]);
});
