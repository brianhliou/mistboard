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
  CHINESE_CHECKERS_HOP_SAMPLES,
  CHINESE_CHECKERS_MOVE_CAP_MS,
  CHINESE_CHECKERS_MOVE_MAX_MS,
  chineseCheckersAnimationPath,
  chineseCheckersMoveKeyframes,
  chineseCheckersMoveTiming,
  chineseCheckersShadowKeyframes,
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

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

describe('Chinese checkers move timing', () => {
  it('slides a step in 140 ms, hops 165 ms, and later hops gather pace', () => {
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 250)).toEqual({
      legsMs: [140],
      totalMs: 140,
    });
    // One hop is also a two-hole path; it is two spacings long, so a hop.
    expect(chineseCheckersMoveTiming([hole('i9'), hole('k9')], 250).totalMs).toBe(165);
    const two = chineseCheckersMoveTiming([hole('i9'), hole('k9'), hole('k11')], 250);
    expect(two.totalMs).toBe(314);
    expect(two.legsMs[0]).toBeGreaterThan(two.legsMs[1]!);
    expect(sum(two.legsMs)).toBeCloseTo(two.totalMs, 6);
  });

  it('speeds up a long chain to fit the cap, first hop still the slowest', () => {
    const path = Array.from({ length: 9 }, (_, i) => i);
    const { legsMs, totalMs } = chineseCheckersMoveTiming(path, 250);
    expect(totalMs).toBe(CHINESE_CHECKERS_MOVE_CAP_MS);
    expect(CHINESE_CHECKERS_MOVE_CAP_MS).toBe(800);
    expect(sum(legsMs)).toBeCloseTo(800, 6);
    for (let leg = 1; leg < legsMs.length; leg += 1) {
      expect(legsMs[leg]).toBeLessThanOrEqual(legsMs[leg - 1]!);
    }
  });

  it('follows the piece speed preference, never past the hold, and stops for reduced motion', () => {
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 120).totalMs).toBe(67);
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 500).totalMs).toBe(280);
    const long = Array.from({ length: 9 }, (_, i) => i);
    expect(chineseCheckersMoveTiming(long, 500).totalMs).toBe(1600);
    expect(chineseCheckersMoveTiming(long, 1000).totalMs).toBe(CHINESE_CHECKERS_MOVE_MAX_MS);
    // pieceAnimationDurationMs is 0 under prefers-reduced-motion and for 'none'.
    expect(chineseCheckersMoveTiming([hole('i9'), hole('k9'), hole('k11')], 0)).toEqual({
      legsMs: [],
      totalMs: 0,
    });
    expect(chineseCheckersMoveTiming([hole('i9')], 250).totalMs).toBe(0);
  });
});

describe('Chinese checkers move keyframes', () => {
  it('starts a step at its origin and ends at rest with the glide easing, no shadow', () => {
    const [from, to] = [hole('i9'), hole('i10')];
    const frames = chineseCheckersMoveKeyframes([from, to], false);
    expect(frames).toHaveLength(2);
    const a = chineseCheckersHoleCenter(from);
    const b = chineseCheckersHoleCenter(to);
    expect(translate(frames[0]!)).toEqual({ x: a.x - b.x, y: a.y - b.y, scale: 1 });
    expect(translate(frames[1]!)).toEqual({ x: 0, y: 0, scale: 1 });
    expect(chineseCheckersShadowKeyframes([from, to], false)).toEqual([]);
  });

  it('touches down on every hole of a turning chain and lifts between them', () => {
    const path = [hole('i9'), hole('k9'), hole('k11')];
    const n = CHINESE_CHECKERS_HOP_SAMPLES;
    for (const flip of [false, true]) {
      const frames = chineseCheckersMoveKeyframes(path, flip);
      expect(frames).toHaveLength(2 * n + 1);
      const end = chineseCheckersHoleCenter(path[2]!, flip);
      const offsetOf = (id: number) => {
        const p = chineseCheckersHoleCenter(id, flip);
        return {
          x: Math.round((p.x - end.x) * 100) / 100,
          y: Math.round((p.y - end.y) * 100) / 100,
        };
      };
      expect(translate(frames[0]!)).toEqual({ ...offsetOf(path[0]!), scale: 1 });
      expect(translate(frames[n]!)).toEqual({ ...offsetOf(path[1]!), scale: 1 });
      expect(translate(frames[2 * n]!)).toEqual({ x: 0, y: 0, scale: 1 });
      expect(frames[0]!.offset).toBe(0);
      expect(frames.at(-1)!.offset).toBe(1);
      // The top of each hop: grown and a little up the screen from the ground.
      const top = translate(frames[n / 2]!);
      expect(top.scale).toBe(CHINESE_CHECKERS_HOP_LIFT);
      const a = offsetOf(path[0]!);
      const b = offsetOf(path[1]!);
      expect(top.y).toBeLessThan((a.y + b.y) / 2);
      expect(translate(frames[n + n / 2]!).scale).toBe(CHINESE_CHECKERS_HOP_LIFT);
      // One linear run, no per-landing easing: nothing stops at a hole.
      expect(frames.every((frame) => frame.easing === undefined)).toBe(true);
      const shadow = chineseCheckersShadowKeyframes(path, flip);
      expect(shadow.map((frame) => frame.offset)).toEqual(frames.map((frame) => frame.offset));
      expect(shadow[0]!.opacity).toBe(0);
      expect(shadow[n]!.opacity).toBe(0);
      expect(Number(shadow[n / 2]!.opacity)).toBeGreaterThan(0);
    }
  });

  it('eases in at the start, out at the end, and keeps one pace through the landings', () => {
    const path = [hole('i9'), hole('k9'), hole('k11'), hole('m11')];
    const n = CHINESE_CHECKERS_HOP_SAMPLES;
    const frames = chineseCheckersMoveKeyframes(path, false);
    const offsets = frames.map((frame) => Number(frame.offset));
    const gaps = offsets.slice(1).map((value, i) => value - offsets[i]!);
    // Offsets rise strictly: the marble never rests on a hole.
    expect(gaps.every((gap) => gap > 0)).toBe(true);
    // The first and last samples take longest (slow start, slow finish); across
    // the middle landing the next hop is a tenth quicker, with no pause.
    expect(gaps[0]).toBeGreaterThan(gaps[n]!);
    expect(gaps.at(-1)).toBeGreaterThan(gaps[n]!);
    expect(gaps[2 * n - 1]).toBeCloseTo(gaps[2 * n]! / 0.9, 3);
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
