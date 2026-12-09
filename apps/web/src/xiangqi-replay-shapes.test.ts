// The study embed's xiangqi board draws the chapter's arrows: an
// engine-annotated study stores the engine's move as a green arrow on the
// position before each judged move, and the board showed none of them.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mountXiangqiReplayBoard } from './xiangqi-replay.js';

const spec = {
  iccs: 'h2e2 b9c7',
  red: 'Red',
  black: 'Black',
  event: 'Shapes',
  resultText: '*',
  // On the position after ply 1: the engine wanted the other horse.
  shapes: { 1: [{ orig: 'h10', dest: 'g8', brush: 'green' }] },
};

let el: HTMLElement;
beforeEach(() => {
  el = document.createElement('div');
  document.body.appendChild(el);
});
afterEach(() => el.remove());

const arrows = () => el.querySelectorAll('.xq-arrow--draw.xq-shape--green').length;

describe('mountXiangqiReplayBoard shapes', () => {
  test('draws the arrow on its own ply only', () => {
    const board = mountXiangqiReplayBoard(el, spec);
    board.jumpToPly(0);
    expect(arrows()).toBe(0);
    board.jumpToPly(1);
    expect(arrows()).toBe(1);
    board.jumpToPly(2);
    expect(arrows()).toBe(0);
  });

  test('a board with no shapes draws none, and a malformed shape is skipped', () => {
    const board = mountXiangqiReplayBoard(el, {
      ...spec,
      shapes: {
        1: [
          { orig: 'z9', dest: 'g8', brush: 'green' },
          { orig: 'a1', brush: 'green' },
        ],
      },
    });
    board.jumpToPly(1);
    expect(el.querySelectorAll('.xq-arrow--draw').length).toBe(0);
  });
});
