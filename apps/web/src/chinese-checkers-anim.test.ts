import { chineseCheckersHoleCenter } from '@mistboard/board-render';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_HOLES,
  type ChineseCheckersState,
  chineseCheckersMovePath,
  createChineseCheckersGame,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  CHINESE_CHECKERS_HOP_LIFT,
  CHINESE_CHECKERS_MOVE_CAP_MS,
  CHINESE_CHECKERS_MOVE_MAX_MS,
  chineseCheckersAnimationPath,
  chineseCheckersMoveKeyframes,
  chineseCheckersMoveTiming,
} from './chinese-checkers-anim.js';

const hole = (name: string): number => {
  const found = CHINESE_CHECKERS_HOLES.find((entry) => entry.name === name);
  if (!found) throw new Error(name);
  return found.id;
};

/** Red i9 and k10, Blue j9 (and a far piece each so the position parses). */
function chain(): ChineseCheckersState {
  const start = createChineseCheckersGame();
  const board: (typeof start.board)[number][] = start.board.map(() => null);
  for (const name of ['i9', 'k10']) board[hole(name)] = 'red';
  for (const name of ['j9', 'e17']) board[hole(name)] = 'blue';
  return { ...start, board };
}

const translate = (frame: Keyframe) => {
  const match = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(
    String(frame.transform),
  );
  if (!match) throw new Error(String(frame.transform));
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) };
};

describe('Chinese checkers move timing', () => {
  it('slides a step in 200 ms and hops 220 ms a leg at the normal speed', () => {
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 250)).toEqual({
      legMs: 200,
      totalMs: 200,
    });
    // One hop is also a two-hole path; it is two spacings long, so a hop.
    expect(chineseCheckersMoveTiming([hole('i9'), hole('k9')], 250).totalMs).toBe(220);
    expect(chineseCheckersMoveTiming([hole('i9'), hole('k9'), hole('k11')], 250)).toEqual({
      legMs: 220,
      totalMs: 440,
    });
  });

  it('speeds up a long chain to fit the cap', () => {
    const path = Array.from({ length: 9 }, (_, i) => i);
    const { legMs, totalMs } = chineseCheckersMoveTiming(path, 250);
    expect(totalMs).toBe(CHINESE_CHECKERS_MOVE_CAP_MS);
    expect(legMs).toBe(150);
  });

  it('follows the piece speed preference, never past the hold, and stops for reduced motion', () => {
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 120).totalMs).toBe(96);
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 500).totalMs).toBe(400);
    const long = Array.from({ length: 9 }, (_, i) => i);
    expect(chineseCheckersMoveTiming(long, 500).totalMs).toBe(CHINESE_CHECKERS_MOVE_MAX_MS);
    // pieceAnimationDurationMs is 0 under prefers-reduced-motion and for 'none'.
    expect(chineseCheckersMoveTiming([hole('i9'), hole('k9'), hole('k11')], 0)).toEqual({
      legMs: 0,
      totalMs: 0,
    });
    expect(chineseCheckersMoveTiming([hole('i9')], 250).totalMs).toBe(0);
  });
});

describe('Chinese checkers move keyframes', () => {
  it('starts a step at its origin and ends at rest with the glide easing', () => {
    const [from, to] = [hole('i9'), hole('i10')];
    const frames = chineseCheckersMoveKeyframes([from, to], false);
    expect(frames).toHaveLength(2);
    const a = chineseCheckersHoleCenter(from);
    const b = chineseCheckersHoleCenter(to);
    expect(translate(frames[0]!)).toEqual({ x: a.x - b.x, y: a.y - b.y, scale: 1 });
    expect(translate(frames[1]!)).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it('passes every hole of a turning chain, lifting at each hop', () => {
    const path = [hole('i9'), hole('k9'), hole('k11')];
    for (const flip of [false, true]) {
      const frames = chineseCheckersMoveKeyframes(path, flip);
      expect(frames.map((frame) => frame.offset)).toEqual([0, 0.25, 0.5, 0.75, 1]);
      const end = chineseCheckersHoleCenter(path[2]!, flip);
      const offsetOf = (id: number) => {
        const p = chineseCheckersHoleCenter(id, flip);
        return {
          x: Math.round((p.x - end.x) * 100) / 100,
          y: Math.round((p.y - end.y) * 100) / 100,
        };
      };
      expect(translate(frames[0]!)).toEqual({ ...offsetOf(path[0]!), scale: 1 });
      expect(translate(frames[2]!)).toEqual({ ...offsetOf(path[1]!), scale: 1 });
      expect(translate(frames[4]!)).toEqual({ x: 0, y: 0, scale: 1 });
      expect(translate(frames[1]!).scale).toBe(CHINESE_CHECKERS_HOP_LIFT);
      expect(translate(frames[3]!).scale).toBe(CHINESE_CHECKERS_HOP_LIFT);
    }
  });
});

describe('Chinese checkers animation path', () => {
  it("takes the room's recorded path when it is this move", () => {
    const state = chain();
    const move = { from: hole('i9'), to: hole('k11') };
    const played = applyChineseCheckersMove(state, move);
    if (!played.ok) throw new Error('illegal');
    const recorded = { ...move, path: [hole('i9'), hole('k9'), hole('k11')] };
    expect(chineseCheckersAnimationPath(played.state, move, 'red', recorded)).toBe(recorded.path);
  });

  it('derives the shortest hop chain from the position after the move, with the turn in it', () => {
    const state = chain();
    const move = { from: hole('i9'), to: hole('k11') };
    const played = applyChineseCheckersMove(state, move);
    if (!played.ok) throw new Error('illegal');
    const path = chineseCheckersAnimationPath(played.state, move, 'red', null);
    expect(path).toEqual([hole('i9'), hole('k9'), hole('k11')]);
    expect(path).toEqual(chineseCheckersMovePath(state, move));
    // A recorded path for another move is not used.
    const other = { from: hole('k10'), to: hole('k11'), path: [hole('k10'), hole('k11')] };
    expect(chineseCheckersAnimationPath(played.state, move, 'red', other)).toEqual(path);
  });

  it('gives a neighbouring hole one slide, and nothing for a board the move did not make', () => {
    const state = chain();
    const step = { from: hole('i9'), to: hole('i10') };
    const played = applyChineseCheckersMove(state, step);
    if (!played.ok) throw new Error('illegal');
    expect(chineseCheckersAnimationPath(played.state, step, 'red', null)).toEqual([
      hole('i9'),
      hole('i10'),
    ]);
    expect(chineseCheckersAnimationPath(state, step, 'red', null)).toBeNull();
  });

  it('derives the path of the move that ended the game', () => {
    const state = chain();
    const move = { from: hole('i9'), to: hole('k11') };
    const played = applyChineseCheckersMove(state, move);
    if (!played.ok) throw new Error('illegal');
    const finished: ChineseCheckersState = {
      ...played.state,
      status: { type: 'finished', winner: 'red', reason: 'home' },
    };
    expect(chineseCheckersAnimationPath(finished, move, 'red', null)).toEqual([
      hole('i9'),
      hole('k9'),
      hole('k11'),
    ]);
  });
});
