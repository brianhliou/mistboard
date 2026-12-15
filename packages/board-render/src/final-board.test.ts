import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeFinalBoardRows,
  encodeFinalBoardRows,
  FINAL_BOARD_SHAPES,
  type FinalBoardCell,
  type FinalBoardPlacementVariant,
} from './final-board.js';

test('a placement reads back as the cells it was written from', () => {
  const cells: FinalBoardCell[] = [
    { file: 4, rank: 10, kind: 'piece', color: 'black', role: 'general' },
    { file: 0, rank: 7, kind: 'face-down', color: 'black' },
    { file: 3, rank: 5, kind: 'duck' },
    { file: 4, rank: 1, kind: 'piece', color: 'red', role: 'general' },
    { file: 8, rank: 1, kind: 'face-down', color: 'red' },
  ];
  const rows = encodeFinalBoardRows('jieqi', cells);
  assert.equal(rows, '4k4/9/9/x8/9/3*5/9/9/9/4K3X');
  assert.deepEqual(decodeFinalBoardRows('jieqi', rows), cells);
});

test('every role of every variant has its own letter', () => {
  for (const [variant, shape] of Object.entries(FINAL_BOARD_SHAPES)) {
    for (const role of Object.values(shape.alphabet.roles)) {
      for (const color of shape.alphabet.colors) {
        const cell: FinalBoardCell = { file: 1, rank: 1, kind: 'piece', color, role };
        const id = variant as FinalBoardPlacementVariant;
        assert.deepEqual(decodeFinalBoardRows(id, encodeFinalBoardRows(id, [cell])), [cell]);
      }
    }
  }
});

test('a placement that does not fill its board is refused', () => {
  assert.equal(decodeFinalBoardRows('banqi', '8/8/8'), null);
  assert.equal(decodeFinalBoardRows('banqi', '8/8/8/7'), null);
  assert.equal(decodeFinalBoardRows('banqi', '8/8/8/7Z'), null);
  assert.throws(() => encodeFinalBoardRows('banqi', [{ file: 8, rank: 1, kind: 'hidden' }]));
  assert.throws(() =>
    encodeFinalBoardRows('xiangqi', [
      { file: 0, rank: 1, kind: 'piece', color: 'red', role: 'queen' },
    ]),
  );
});
