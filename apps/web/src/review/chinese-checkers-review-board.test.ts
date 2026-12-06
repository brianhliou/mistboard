import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  chineseCheckersKernelState,
  chineseCheckersMovePath,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  getChineseCheckersPlayerView,
} from '@mistboard/game';
import { afterEach, describe, expect, it } from 'vitest';
import {
  chineseCheckersBestMoveArrow,
  chineseCheckersEngineArrows,
} from './chinese-checkers-review.js';
import { createChineseCheckersReviewBoard } from './chinese-checkers-review-board.js';
import type { CevalLine } from './engine/ceval-types.js';
import { BEST_STYLE } from './engine/engine-arrows.js';

// The engine's first move on the Chinese checkers analysis board (#1232): the
// line maps to the best-move arrow every analysis board draws, and the board
// draws it as a move on the shown position, through each hop of a chain.

afterEach(() => {
  document.body.replaceChildren();
});

const line = (pv: string[]): CevalLine => ({
  multipv: 1,
  depth: 6,
  scoreCp: 12,
  mate: null,
  pvUci: pv,
});

const pathOf = (room: ChineseCheckersRoomState, move: ChineseCheckersMove): number[] =>
  chineseCheckersMovePath(chineseCheckersKernelState(room), move) ?? [];

/** A position whose side to move has a hop chain, reached by always playing the
 *  move that travels through the most holes. Deterministic. */
function chainPosition(): { room: ChineseCheckersRoomState; chain: ChineseCheckersMove } {
  let room = createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES);
  for (let ply = 0; ply < 60; ply += 1) {
    const moves = getChineseCheckersLegalMoves(chineseCheckersKernelState(room));
    const chain = moves.find((move) => pathOf(room, move).length > 2);
    if (chain) return { room, chain };
    const longest = moves.reduce((a, b) =>
      pathOf(room, b).length > pathOf(room, a).length ? b : a,
    );
    const next = applyChineseCheckersRoomMove(room, longest);
    if (!next.ok) break;
    room = next.state;
  }
  throw new Error('no hop chain reached');
}

function mountBoard(room: ChineseCheckersRoomState) {
  const board = document.createElement('div');
  document.body.append(board);
  const view = getChineseCheckersPlayerView(room, 'red', true);
  const handle = createChineseCheckersReviewBoard({
    board,
    getInteractionView: () => view,
    getPerspective: () => 'red',
    seatFor: () => null,
    enabled: () => false,
    onMove: () => {},
  });
  handle.render(view, 'red');
  return { board, handle };
}

const layer = (board: HTMLElement) => board.querySelector('.cc-arrows')!;

describe('Chinese checkers engine arrows', () => {
  it('maps the line to its first move in the best-move ink, and nothing without a line', () => {
    const room = createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES);
    const [first, second] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room));
    const token = formatChineseCheckersMove(first!);
    const [from, to] = token.split('-');
    const arrows = chineseCheckersEngineArrows([line([token, formatChineseCheckersMove(second!)])]);
    expect(arrows).toEqual([expect.objectContaining({ from, to, className: 'xq-arrow--pv1' })]);
    expect(chineseCheckersEngineArrows([])).toEqual([]);
    expect(chineseCheckersEngineArrows([line([])])).toEqual([]);
    expect(chineseCheckersEngineArrows([line([`zz-${to}`])])).toEqual([]);
    expect(chineseCheckersBestMoveArrow(token)).toEqual([
      expect.objectContaining({ from, to, className: 'xq-arrow--best' }),
    ]);
    expect(chineseCheckersBestMoveArrow(null)).toEqual([]);
  });

  it('draws a step as one arrow under the tap targets and clears on an empty set', () => {
    const room = createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES);
    const step = getChineseCheckersLegalMoves(chineseCheckersKernelState(room)).find(
      (move) => pathOf(room, move).length === 2,
    )!;
    const { board, handle } = mountBoard(room);
    expect(layer(board).children).toHaveLength(0);
    handle.setArrows(chineseCheckersEngineArrows([line([formatChineseCheckersMove(step)])]));
    const arrow = layer(board).querySelector('g.xq-arrow.xq-arrow--pv1');
    expect(arrow).not.toBeNull();
    expect(arrow!.querySelector('line')).not.toBeNull();
    expect(arrow!.querySelector('polygon')).not.toBeNull();
    // Over the marbles, under the hit circles, so taps still reach the holes.
    expect(layer(board).nextElementSibling?.getAttribute('class')).toBe('cc-hits');
    handle.setArrows([]);
    expect(layer(board).children).toHaveLength(0);
  });

  it('keeps the arrow through a redraw of the same position', () => {
    const room = createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES);
    const step = getChineseCheckersLegalMoves(chineseCheckersKernelState(room))[0]!;
    const { board, handle } = mountBoard(room);
    handle.setArrows(chineseCheckersEngineArrows([line([formatChineseCheckersMove(step)])]));
    handle.render(getChineseCheckersPlayerView(room, 'red', true), 'red');
    expect(layer(board).querySelector('.xq-arrow--pv1')).not.toBeNull();
  });

  it('draws a hop chain through each hop, with the head on the last leg', () => {
    const { room, chain } = chainPosition();
    const path = pathOf(room, chain);
    const { board, handle } = mountBoard(room);
    handle.setArrows(chineseCheckersEngineArrows([line([formatChineseCheckersMove(chain)])]));
    const group = layer(board).querySelector('g.cc-arrow-chain.xq-arrow--pv1');
    expect(group).not.toBeNull();
    const shaft = group!.querySelector('polyline')!.getAttribute('points')!.split(' ');
    // The inset start plus every hop before the last leg.
    expect(shaft).toHaveLength(path.length - 1);
    expect(group!.querySelector('polygon')).not.toBeNull();
    // One group carries the opacity; the head's own group does not add to it.
    expect(group!.getAttribute('opacity')).toBe(String(BEST_STYLE.opacity));
    expect(group!.querySelector('g')!.getAttribute('opacity')).toBe('1');
  });

  it('draws nothing for a move that is not legal on the shown position', () => {
    const room = createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES);
    const red = getChineseCheckersLegalMoves(chineseCheckersKernelState(room))[0]!;
    const next = applyChineseCheckersRoomMove(room, red);
    if (!next.ok) throw new Error('setup');
    const { board, handle } = mountBoard(next.state);
    // Red's move from the position before: Blue is to move now.
    handle.setArrows(chineseCheckersEngineArrows([line([formatChineseCheckersMove(red)])]));
    expect(layer(board).children).toHaveLength(0);
  });
});
