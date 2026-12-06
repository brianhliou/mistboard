import { chineseCheckersHoleCenter } from '@mistboard/board-render';
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountChineseCheckersReview } from './chinese-checkers-review.js';

// Stepping the review record plays the game page's own motion (#1232): the
// marble that moved animates, forward onto its landing hole and back onto its
// origin. happy-dom has no WAAPI, so animate is stubbed.

let animate: ReturnType<typeof vi.fn>;
beforeEach(() => {
  animate = vi.fn(() => ({ addEventListener() {}, finished: Promise.resolve() }));
  Object.assign(Element.prototype, { animate, getAnimations: () => [] });
});
afterEach(() => {
  delete (Element.prototype as { animate?: unknown }).animate;
  delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
  document.body.replaceChildren();
});

function key(name: string): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
  );
}

/** Holes of the marbles a motion started on. */
function animatedHoles(): number[] {
  return animate.mock.contexts
    .map((ctx) => ctx as Element)
    .filter((ctx) => ctx.hasAttribute('data-piece-hole'))
    .map((ctx) => Number(ctx.getAttribute('data-piece-hole')));
}

/** Keyframes of the one marble motion started. */
function marbleKeyframes(): Keyframe[] {
  const index = animate.mock.contexts.findIndex((ctx) =>
    (ctx as Element).hasAttribute('data-piece-hole'),
  );
  return (animate.mock.calls[index]?.[0] as Keyframe[] | undefined) ?? [];
}

function mount(move: ChineseCheckersMove): void {
  const root = document.createElement('div');
  document.body.append(root);
  mountChineseCheckersReview(root, {
    ariaLabel: 'test',
    title: 'Chinese Checkers',
    summary: 'test',
    moves: [move],
    analysis: null,
    rules: CHINESE_CHECKERS_DEFAULT_RULES,
  });
}

const start = chineseCheckersKernelState(
  createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES),
);
const opening = getChineseCheckersLegalMoves(start);

describe('Chinese checkers review glides', () => {
  it('a step slides the marble back to its origin and out again', () => {
    const step = opening.find((move) => {
      const a = chineseCheckersHoleCenter(move.from);
      const b = chineseCheckersHoleCenter(move.to);
      return Math.hypot(a.x - b.x, a.y - b.y) < 60;
    });
    expect(step).toBeDefined();
    mount(step!);
    // A review opens on the mainline tip: back one plays the marble home.
    key('ArrowLeft');
    expect(animatedHoles()).toEqual([step!.from]);
    expect(marbleKeyframes()).toHaveLength(2);
    animate.mockClear();
    key('ArrowRight');
    expect(animatedHoles()).toEqual([step!.to]);
  });

  it('a hop arcs over the marble it jumps, both ways', () => {
    const hop = opening.find((move) => {
      const a = chineseCheckersHoleCenter(move.from);
      const b = chineseCheckersHoleCenter(move.to);
      return Math.hypot(a.x - b.x, a.y - b.y) > 60;
    });
    expect(hop).toBeDefined();
    mount(hop!);
    key('ArrowLeft');
    expect(animatedHoles()).toEqual([hop!.from]);
    // The hop's arc, sampled, not the two-frame slide of a step.
    expect(marbleKeyframes().length).toBeGreaterThan(2);
    animate.mockClear();
    key('ArrowRight');
    expect(animatedHoles()).toEqual([hop!.to]);
    expect(marbleKeyframes().length).toBeGreaterThan(2);
  });
});
