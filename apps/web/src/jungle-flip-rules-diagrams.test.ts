import {
  ALL_JUNGLE_FLIP_SQUARES,
  applyJungleFlipMove,
  createInitialJungleFlipState,
  DEFAULT_JUNGLE_FLIP_NO_PROGRESS_PLY_LIMIT,
  DEFAULT_JUNGLE_FLIP_REPETITION_DRAW_COUNT,
  jungleFlipIsDeadPosition,
  jungleFlipResolveCapture,
  STANDARD_JUNGLE_FLIP_DEAL,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  JUNGLE_FLIP_CAPTURE_AFTER,
  JUNGLE_FLIP_CAPTURE_BEFORE,
  JUNGLE_FLIP_CAPTURE_EXAMPLE,
  JUNGLE_FLIP_FIRST_FLIP,
  JUNGLE_FLIP_MUTUAL_AFTER,
  JUNGLE_FLIP_MUTUAL_BEFORE,
  JUNGLE_FLIP_MUTUAL_EXAMPLE,
  JUNGLE_FLIP_SETUP_PAIR,
  jungleFlipRulesAfterState,
} from './jungle-flip-rules-diagrams.js';

describe('Flip Jungle rules diagrams', () => {
  it('renders every Flip Jungle before/after diagram as valid SVG', () => {
    for (const [name, svg] of [
      ['setup-pair', JUNGLE_FLIP_SETUP_PAIR],
      ['first-flip', JUNGLE_FLIP_FIRST_FLIP],
      ['capture-before', JUNGLE_FLIP_CAPTURE_BEFORE],
      ['capture-after', JUNGLE_FLIP_CAPTURE_AFTER],
      ['mutual-before', JUNGLE_FLIP_MUTUAL_BEFORE],
      ['mutual-after', JUNGLE_FLIP_MUTUAL_AFTER],
    ] as const) {
      expect(svg, name).toContain('<svg');
      expect(svg, name).toContain('</svg>');
    }
  });

  it('first flip binds the opener to the revealed color', () => {
    const initial = createInitialJungleFlipState('flip-diagram-init', STANDARD_JUNGLE_FLIP_DEAL);
    expect(ALL_JUNGLE_FLIP_SQUARES).toHaveLength(16);
    expect(initial.firstColor).toBeNull();
    const revealedColor = initial.board.b2?.color;
    const after = applyJungleFlipMove(initial, { from: 'b2', to: 'b2' });
    expect(after.firstColor).toBe(revealedColor);
    expect(after.board.b2?.faceDown).toBe(false);
    expect(JUNGLE_FLIP_FIRST_FLIP).toContain('jungle-last-move-flip');
  });

  it('higher-rank capture moves the lion onto b3 and removes the wolf', () => {
    const after = jungleFlipRulesAfterState(
      JUNGLE_FLIP_CAPTURE_EXAMPLE.board,
      JUNGLE_FLIP_CAPTURE_EXAMPLE.move,
    );
    expect(after.board.b2).toBeUndefined();
    expect(after.board.b3).toEqual({ color: 'red', role: 'lion', faceDown: false });
    expect(after.captures).toEqual([{ owner: 'black', role: 'wolf' }]);
  });

  it('equal-rank trade removes both wolves and leaves both squares empty', () => {
    const after = jungleFlipRulesAfterState(
      JUNGLE_FLIP_MUTUAL_EXAMPLE.board,
      JUNGLE_FLIP_MUTUAL_EXAMPLE.move,
    );
    expect(after.board.b2).toBeUndefined();
    expect(after.board.b3).toBeUndefined();
    expect(after.captures).toEqual([
      { owner: 'black', role: 'wolf' },
      { owner: 'red', role: 'wolf' },
    ]);
  });

  it('matches kernel capture asymmetry, draw limits, and equal-rank dead positions', () => {
    expect(jungleFlipResolveCapture('rat', 'elephant')).toBe('capture');
    expect(jungleFlipResolveCapture('elephant', 'rat')).toBe('blocked');
    expect(jungleFlipResolveCapture('wolf', 'wolf')).toBe('trade');
    expect(DEFAULT_JUNGLE_FLIP_NO_PROGRESS_PLY_LIMIT).toBe(40);
    expect(DEFAULT_JUNGLE_FLIP_REPETITION_DRAW_COUNT).toBe(3);

    expect(
      jungleFlipIsDeadPosition({
        id: 'dead-equal',
        board: {
          a1: { color: 'red', role: 'tiger', faceDown: false },
          d4: { color: 'black', role: 'tiger', faceDown: false },
        },
        status: { type: 'playing', turn: 'red' },
        ply: 2,
        firstColor: 'red',
        moveNumber: 2,
        noProgressClock: 0,
        repCounts: {},
        captures: [],
      }),
    ).toBe(true);
  });
});
