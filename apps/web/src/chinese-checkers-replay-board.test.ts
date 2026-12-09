// @vitest-environment happy-dom
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mountChineseCheckersReplayBoard,
  replayChineseCheckersLine,
} from './chinese-checkers-replay-board.js';

let animatedHoles: number[] = [];
const proto = Element.prototype as unknown as { animate?: unknown; getAnimations?: unknown };
const originalAnimate = proto.animate;
const originalGetAnimations = proto.getAnimations;

beforeEach(() => {
  animatedHoles = [];
  proto.animate = vi.fn(function (this: Element) {
    const hole = this.getAttribute('data-piece-hole');
    if (hole !== null) animatedHoles.push(Number(hole));
    return { addEventListener() {}, cancel() {}, finished: Promise.resolve() };
  });
  proto.getAnimations = () => [];
});

afterEach(() => {
  if (originalAnimate === undefined) delete proto.animate;
  else proto.animate = originalAnimate;
  if (originalGetAnimations === undefined) delete proto.getAnimations;
  else proto.getAnimations = originalGetAnimations;
});

function sampleTokens(count: number): string[] {
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const tokens: string[] = [];
  const line = replayChineseCheckersLine(state, []);
  void line;
  for (let i = 0; i < count; i++) {
    const moves = getChineseCheckersLegalMoves(state);
    const move = moves[0]!;
    tokens.push(formatChineseCheckersMove(move));
    state = replayChineseCheckersLine(state, [tokens.at(-1)!]).states.at(-1)!;
  }
  return tokens;
}

describe('Chinese Checkers study embed replay board motion', () => {
  it('animates single-ply steps forward and back, and skips motion on multi-ply jumps', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    const line = replayChineseCheckersLine(root, sampleTokens(4));
    const board = mountChineseCheckersReplayBoard(host, line, { onPlyChange: () => {} });

    expect(animatedHoles).toEqual([]);

    // Forward 1 ply: marble animates onto its landing hole.
    board.jumpToPly(1);
    expect(animatedHoles).toEqual([line.played[0]!.to]);

    // Forward 1 more ply.
    animatedHoles = [];
    board.jumpToPly(2);
    expect(animatedHoles).toEqual([line.played[1]!.to]);

    // Back 1 ply: marble animates back onto its origin hole.
    animatedHoles = [];
    board.jumpToPly(1);
    expect(animatedHoles).toEqual([line.played[1]!.from]);

    // Multi-ply jump: no slide.
    animatedHoles = [];
    board.jumpToPly(4);
    expect(animatedHoles).toEqual([]);

    board.destroy();
    host.remove();
  });
});
