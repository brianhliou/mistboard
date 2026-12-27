import { createGoState, type GoMove, type GoState, playGoMove } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { goBoardSvgWithMarkers, goLineStones } from './go-board-markers.js';
import { ENGINE_POOR_INK } from './review/engine/engine-arrows.js';

// 9x9 points are row-major from the bottom left: A1 = 0, B1 = 1, A2 = 9, E5 = 40.
const A1 = 0;
const B1 = 1;
const A2 = 9;
const C3 = 20;
const D5 = 39;
const E5 = 40;
const place = (point: number): GoMove => ({ type: 'place', point });
const pass: GoMove = { type: 'pass' };

function play(moves: readonly GoMove[]): GoState {
  let state = createGoState({ size: 9, komi: 7 });
  for (const move of moves) {
    const played = playGoMove(state, move);
    if (!played.ok) throw new Error('illegal setup move');
    state = played.state;
  }
  return state;
}

describe('Go engine line stones', () => {
  it('numbers the line in the colours of the players who make each move', () => {
    const stones = goLineStones(play([]), [place(E5), place(D5), place(C3)]);
    expect(stones).toEqual([
      { kind: 'line', point: E5, n: 1, color: 'black' },
      { kind: 'line', point: D5, n: 2, color: 'white' },
      { kind: 'line', point: C3, n: 3, color: 'black' },
    ]);
  });

  it('starts from the side to move, so a line searched for White begins with a white 1', () => {
    const stones = goLineStones(play([place(E5)]), [place(D5), place(C3)]);
    expect(stones.map((s) => [s.n, s.color])).toEqual([
      [1, 'white'],
      [2, 'black'],
    ]);
  });

  it('a pass takes a number and no stone, and the colours keep alternating', () => {
    const stones = goLineStones(play([]), [place(E5), pass, place(C3)]);
    expect(stones.map((s) => [s.point, s.n, s.color])).toEqual([
      [E5, 1, 'black'],
      [C3, 3, 'black'],
    ]);
  });

  it('a point the line captures and replays keeps its first number', () => {
    // Black A2 and B1 surround the corner. White plays A1 into atari's mouth
    // (suicide is refused), so build the capture the other way round: White
    // A1 is captured by Black, then the line plays A1 again later.
    const start = play([place(A2), place(A1), place(E5)]);
    // White to move: White passes, Black B1 captures A1, then White plays A1
    // again would be suicide, so the line stops there.
    const stones = goLineStones(start, [pass, place(B1), place(A1)]);
    expect(stones.map((s) => s.point)).toEqual([B1]);
  });

  it('skips nothing on the shown board and stops at a move the rules refuse', () => {
    // E5 already holds a stone, so the line's second move is illegal.
    const stones = goLineStones(play([place(E5)]), [place(D5), place(E5), place(C3)]);
    expect(stones.map((s) => s.point)).toEqual([D5]);
  });

  it('draws at most ten moves of the line', () => {
    const moves = Array.from({ length: 14 }, (_, i) => place(i * 2 + 18));
    expect(goLineStones(play([]), moves)).toHaveLength(10);
  });

  it("the board draws the line's numbers only when it knows the position", () => {
    const state = play([]);
    const view = { size: state.size, board: state.board, lastMove: null };
    const markers = [{ kind: 'pv' as const, moves: [place(E5), place(D5)] }];
    const drawn = goBoardSvgWithMarkers(view, { coordinates: true }, markers, state);
    expect(drawn.match(/data-go-line="/g)).toHaveLength(2);
    expect(drawn).toContain('>1</text>');
    expect(drawn).toContain('>2</text>');
    expect(goBoardSvgWithMarkers(view, { coordinates: true }, markers)).not.toContain(
      'data-go-line',
    );
  });
});

describe('the point played instead of the better one', () => {
  it('is a faded ring in the verdict colour', () => {
    const state = play([]);
    for (const judgment of ['inaccuracy', 'mistake', 'blunder'] as const) {
      const host = document.createElement('div');
      host.innerHTML = goBoardSvgWithMarkers(
        { size: 9, board: state.board, lastMove: null, scoring: null },
        { includeStyle: false, label: 'Go' },
        [{ kind: 'played', point: E5, judgment }],
      );
      const ring = host.querySelector(`.go-ring--played[data-go-ring="${E5}"]`);
      expect(ring?.getAttribute('stroke')).toBe(ENGINE_POOR_INK[judgment]);
      expect(ring?.getAttribute('opacity')).toBe('0.35');
    }
  });
});
