import { chineseCheckersHoleCenter } from '@mistboard/board-render';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_HOLES,
  type ChineseCheckersState,
  chineseCheckersMovePath,
  createChineseCheckersGame,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  animateChineseCheckersMove,
  CHINESE_CHECKERS_HOP_LIFT,
  CHINESE_CHECKERS_HOP_PACE,
  CHINESE_CHECKERS_HOP_SAMPLES,
  CHINESE_CHECKERS_MOVE_CAP_MS,
  CHINESE_CHECKERS_MOVE_MAX_MS,
  chineseCheckersAnimationPath,
  chineseCheckersMoveKeyframes,
  chineseCheckersMoveTiming,
  chineseCheckersShadowKeyframes,
} from './chinese-checkers-anim.js';
import { type DisplayPreferenceValue, writeDisplayPreference } from './display-preferences.js';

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
  it('slides a step in 180 ms, hops 210 ms, and later hops gather pace', () => {
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 250)).toEqual({
      legsMs: [180],
      totalMs: 180,
    });
    // One hop is also a two-hole path; it is two spacings long, so a hop.
    expect(chineseCheckersMoveTiming([hole('i9'), hole('k9')], 250).totalMs).toBe(210);
    const two = chineseCheckersMoveTiming([hole('i9'), hole('k9'), hole('k11')], 250);
    // 210 then 210 x 0.92.
    expect(CHINESE_CHECKERS_HOP_PACE).toBe(0.92);
    expect(two.totalMs).toBe(403);
    expect(two.legsMs[0]).toBeGreaterThan(two.legsMs[1]!);
    expect(sum(two.legsMs)).toBeCloseTo(two.totalMs, 6);
  });

  it('speeds up a long chain to fit the cap, first hop still the slowest', () => {
    const path = Array.from({ length: 9 }, (_, i) => i);
    const { legsMs, totalMs } = chineseCheckersMoveTiming(path, 250);
    expect(totalMs).toBe(CHINESE_CHECKERS_MOVE_CAP_MS);
    expect(CHINESE_CHECKERS_MOVE_CAP_MS).toBe(1100);
    expect(sum(legsMs)).toBeCloseTo(1100, 6);
    for (let leg = 1; leg < legsMs.length; leg += 1) {
      expect(legsMs[leg]).toBeLessThanOrEqual(legsMs[leg - 1]!);
    }
    // Before the fit, later hops stop gathering pace at 150 ms: the last three
    // of eight legs are equal.
    expect(legsMs[5]).toBeCloseTo(legsMs[7]!, 6);
    expect(legsMs[0]! / legsMs[1]!).toBeCloseTo(1 / 0.92, 6);
  });

  it('follows the piece speed preference, never past the hold, and stops for reduced motion', () => {
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 120).totalMs).toBe(86);
    expect(chineseCheckersMoveTiming([hole('i9'), hole('i10')], 500).totalMs).toBe(360);
    const long = Array.from({ length: 9 }, (_, i) => i);
    expect(chineseCheckersMoveTiming(long, 120).totalMs).toBe(528);
    // At slow a long chain would run 2200 ms; it stops at the hold.
    expect(chineseCheckersMoveTiming(long, 500).totalMs).toBe(CHINESE_CHECKERS_MOVE_MAX_MS);
    expect(CHINESE_CHECKERS_MOVE_MAX_MS).toBe(1800);
    // pieceAnimationDurationMs is 0 under prefers-reduced-motion and for 'none'.
    expect(chineseCheckersMoveTiming([hole('i9'), hole('k9'), hole('k11')], 0)).toEqual({
      legsMs: [],
      totalMs: 0,
    });
    expect(chineseCheckersMoveTiming([hole('i9')], 250).totalMs).toBe(0);
  });
});

// This happy-dom build ships no window.localStorage; back it with memory (the
// board-anim.test.ts idiom) so writeDisplayPreference persists and notifies.
const storageValues = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    get length() {
      return storageValues.size;
    },
    clear: () => storageValues.clear(),
    getItem: (key: string) => storageValues.get(key) ?? null,
    key: (index: number) => [...storageValues.keys()][index] ?? null,
    removeItem: (key: string) => void storageValues.delete(key),
    setItem: (key: string, value: string) => void storageValues.set(key, value),
  } satisfies Storage,
});

function setPieceAnimation(value: 'none' | 'fast' | 'normal' | 'slow'): void {
  writeDisplayPreference('pieceAnimation', value as DisplayPreferenceValue<'pieceAnimation'>);
}

/** Play a move on a one-marble board and return the duration the marble's
 * animation was given, or null when it was never animated. */
function playedMs(path: readonly number[]): { returned: number; animated: number | null } {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const marble = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  marble.setAttribute('data-piece-hole', String(path.at(-1)));
  svg.append(marble);
  let animated: number | null = null;
  (marble as unknown as { animate: unknown }).animate = (
    _frames: Keyframe[],
    options: KeyframeAnimationOptions,
  ) => {
    animated = Number(options.duration);
    return { addEventListener: () => {}, cancel: () => {} };
  };
  (marble as unknown as { getAnimations: unknown }).getAnimations = () => [];
  return { returned: animateChineseCheckersMove(svg, path, false), animated };
}

describe('Chinese checkers moves follow the piece speed setting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setPieceAnimation('normal');
  });

  const STEP = () => [hole('i9'), hole('i10')];
  const HOPS = () => [hole('i9'), hole('k9'), hole('k11')];

  it('scales steps and hops by the setting: fast x0.48, normal x1, slow x2', () => {
    const expected = {
      fast: { step: 86, hops: 194 },
      normal: { step: 180, hops: 403 },
      slow: { step: 360, hops: 806 },
    } as const;
    for (const speed of ['fast', 'normal', 'slow'] as const) {
      setPieceAnimation(speed);
      expect(playedMs(STEP())).toEqual({
        returned: expected[speed].step,
        animated: expected[speed].step,
      });
      expect(playedMs(HOPS())).toEqual({
        returned: expected[speed].hops,
        animated: expected[speed].hops,
      });
    }
  });

  it("does not animate at all for the 'none' setting or under reduced motion", () => {
    setPieceAnimation('none');
    expect(playedMs(STEP())).toEqual({ returned: 0, animated: null });
    expect(playedMs(HOPS())).toEqual({ returned: 0, animated: null });
    const original = window.matchMedia;
    window.matchMedia = vi
      .fn()
      .mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    try {
      setPieceAnimation('slow');
      expect(playedMs(STEP())).toEqual({ returned: 0, animated: null });
      expect(playedMs(HOPS())).toEqual({ returned: 0, animated: null });
    } finally {
      window.matchMedia = original;
    }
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
    // the middle landing the next hop is 8% quicker, with no pause.
    expect(gaps[0]).toBeGreaterThan(gaps[n]!);
    expect(gaps.at(-1)).toBeGreaterThan(gaps[n]!);
    expect(gaps[2 * n - 1]).toBeCloseTo(gaps[2 * n]! / CHINESE_CHECKERS_HOP_PACE, 3);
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
