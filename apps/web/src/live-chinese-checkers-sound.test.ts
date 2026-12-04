import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLES,
  type ChineseCheckersPlayerView,
  createChineseCheckersRoomState,
  getChineseCheckersPlayerView,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chineseCheckersLandingTimesMs,
  chineseCheckersMoveKeyframes,
  chineseCheckersMoveTiming,
} from './chinese-checkers-anim.js';
import {
  type ChineseCheckersSoundDeps,
  cancelChineseCheckersMoveSounds,
  chineseCheckersMoveSoundTimesMs,
  chineseCheckersTerminalSoundKey,
  maybePlayChineseCheckersTerminalSound,
  playChineseCheckersMoveSounds,
  resetChineseCheckersSoundState,
} from './live-chinese-checkers-sound.js';
import type { SoundKind } from './live-state.js';

const hole = (name: string): number => {
  const found = CHINESE_CHECKERS_HOLES.find((entry) => entry.name === name);
  if (!found) throw new Error(name);
  return found.id;
};

const STEP = [hole('c7'), hole('c8')];
const ONE_HOP = [hole('c7'), hole('e7')];
const CHAIN = [hole('c7'), hole('e7'), hole('e9')];

/** Timers run by hand: `advance(ms)` fires every click due by then. */
function fakeDeps() {
  const played: { kind: SoundKind; at: number }[] = [];
  let now = 0;
  let queue: { id: number; due: number; run: () => void }[] = [];
  let nextId = 1;
  const deps: ChineseCheckersSoundDeps = {
    play: (kind) => played.push({ kind, at: now }),
    schedule: (run, ms) => {
      const id = nextId++;
      queue.push({ id, due: now + ms, run });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    cancel: (handle) => {
      queue = queue.filter((entry) => entry.id !== (handle as unknown as number));
    },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = queue.filter((entry) => entry.due <= until).sort((a, b) => a.due - b.due)[0];
      if (!due) break;
      queue = queue.filter((entry) => entry !== due);
      now = due.due;
      due.run();
    }
    now = until;
  };
  return { deps, played, advance, pending: () => queue.length };
}

afterEach(() => {
  resetChineseCheckersSoundState();
});

describe('Chinese checkers landing times', () => {
  it('lands a step once, as its slide ends', () => {
    expect(chineseCheckersMoveTiming(STEP, 250).totalMs).toBe(180);
    expect(chineseCheckersLandingTimesMs(STEP, 180)).toEqual([180]);
  });

  it('lands a single hop once, at the end', () => {
    expect(chineseCheckersMoveTiming(ONE_HOP, 250).totalMs).toBe(210);
    expect(chineseCheckersLandingTimesMs(ONE_HOP, 210)).toEqual([210]);
  });

  it('lands a chain on every hole it passes, at its keyframes, the last at the end', () => {
    const { totalMs } = chineseCheckersMoveTiming(CHAIN, 250);
    const landings = chineseCheckersLandingTimesMs(CHAIN, totalMs);
    expect(landings).toHaveLength(2);
    expect(landings[1]).toBe(totalMs);
    // The first touchdown is the keyframe that puts the marble on the middle hole.
    const frames = chineseCheckersMoveKeyframes(CHAIN, false);
    const middle = frames[8]!;
    expect(Math.abs(landings[0]! - Number(middle.offset) * totalMs)).toBeLessThanOrEqual(1);
    expect(landings[0]).toBeGreaterThan(0);
    expect(landings[0]).toBeLessThan(totalMs);
  });

  it('scales with the piece speed: a slower glide lands later', () => {
    const normal = chineseCheckersLandingTimesMs(
      CHAIN,
      chineseCheckersMoveTiming(CHAIN, 250).totalMs,
    );
    const slow = chineseCheckersLandingTimesMs(
      CHAIN,
      chineseCheckersMoveTiming(CHAIN, 500).totalMs,
    );
    expect(slow[0]).toBeGreaterThan(normal[0]!);
    expect(slow[1]).toBeGreaterThan(normal[1]!);
  });

  it('has no landings when nothing moves', () => {
    expect(chineseCheckersLandingTimesMs(CHAIN, 0)).toEqual([]);
    expect(chineseCheckersLandingTimesMs([hole('c7')], 200)).toEqual([]);
  });
});

describe('Chinese checkers move sound times', () => {
  it('clicks once at once with no motion (reduced motion, piece speed none)', () => {
    expect(chineseCheckersMoveSoundTimesMs(CHAIN, 0)).toEqual([0]);
    expect(chineseCheckersMoveSoundTimesMs(STEP, 0)).toEqual([0]);
  });

  it('clicks once at once when the move has no path to time it by', () => {
    expect(chineseCheckersMoveSoundTimesMs(null, 0)).toEqual([0]);
  });

  it('clicks per landing when the move animates', () => {
    expect(chineseCheckersMoveSoundTimesMs(STEP, 180)).toEqual([180]);
    expect(chineseCheckersMoveSoundTimesMs(CHAIN, 300)).toHaveLength(2);
  });
});

describe('playChineseCheckersMoveSounds', () => {
  it('plays one move click at once for an unanimated move', () => {
    const fake = fakeDeps();
    playChineseCheckersMoveSounds([0], () => true, fake.deps);
    expect(fake.played).toEqual([{ kind: 'move', at: 0 }]);
    expect(fake.pending()).toBe(0);
  });

  it('plays a step as one move click when the marble lands', () => {
    const fake = fakeDeps();
    playChineseCheckersMoveSounds([140], () => true, fake.deps);
    expect(fake.played).toEqual([]);
    fake.advance(140);
    expect(fake.played).toEqual([{ kind: 'move', at: 140 }]);
  });

  it('plays a chain as one move click per landing, never a capture', () => {
    const fake = fakeDeps();
    const times = chineseCheckersMoveSoundTimesMs(CHAIN, 300);
    playChineseCheckersMoveSounds(times, () => true, fake.deps);
    fake.advance(1000);
    expect(fake.played).toEqual(times.map((at) => ({ kind: 'move', at })));
  });

  it('drops the landings a redrawn board never shows, but sounds the arrival', () => {
    const fake = fakeDeps();
    let moving = true;
    playChineseCheckersMoveSounds([100, 200, 300], () => moving, fake.deps);
    fake.advance(100);
    moving = false;
    fake.advance(500);
    expect(fake.played).toEqual([
      { kind: 'move', at: 100 },
      { kind: 'move', at: 300 },
    ]);
  });

  it('drops the clicks still due from the move before when a new move sounds', () => {
    const fake = fakeDeps();
    playChineseCheckersMoveSounds([100, 400], () => true, fake.deps);
    fake.advance(150);
    playChineseCheckersMoveSounds([0], () => true, fake.deps);
    fake.advance(1000);
    expect(fake.played.map((entry) => entry.at)).toEqual([100, 150]);
  });

  it('plays nothing after a cancel', () => {
    const fake = fakeDeps();
    playChineseCheckersMoveSounds([100, 200], () => true, fake.deps);
    cancelChineseCheckersMoveSounds();
    fake.advance(1000);
    expect(fake.played).toEqual([]);
  });
});

function view(
  status: ChineseCheckersPlayerView['status'],
  moveNumber = 30,
): ChineseCheckersPlayerView {
  const base = getChineseCheckersPlayerView(
    createChineseCheckersRoomState('ccp_test', CHINESE_CHECKERS_DEFAULT_RULES),
    'red',
  );
  return { ...base, status, moveNumber };
}

describe('Chinese checkers game end sound', () => {
  const playing = view({ type: 'playing', turn: 'red' });
  const redWins = view({ type: 'finished', winner: 'red', reason: 'home' });
  const blueWins = view({ type: 'finished', winner: 'blue', reason: 'home' });
  const drawn = view({ type: 'finished', winner: null, reason: 'repetition' });

  it('keys win, lose and draw for a seated player only', () => {
    expect(chineseCheckersTerminalSoundKey(playing, 'red')).toBeNull();
    expect(chineseCheckersTerminalSoundKey(redWins, 'red')).toBe('win:30');
    expect(chineseCheckersTerminalSoundKey(redWins, 'blue')).toBe('lose:30');
    expect(chineseCheckersTerminalSoundKey(drawn, 'blue')).toBe('draw:30');
    expect(chineseCheckersTerminalSoundKey(redWins, 'spectator')).toBeNull();
    expect(chineseCheckersTerminalSoundKey(redWins, null)).toBeNull();
    const aborted = view({ type: 'aborted', reason: 'no-first-move' } as never);
    expect(chineseCheckersTerminalSoundKey(aborted, 'red')).toBeNull();
  });

  it('plays the result once when the game ends while the room is open', () => {
    const plan = vi.fn();
    maybePlayChineseCheckersTerminalSound(playing, 'blue', plan);
    maybePlayChineseCheckersTerminalSound(playing, 'blue', plan);
    expect(plan).not.toHaveBeenCalled();
    maybePlayChineseCheckersTerminalSound(redWins, 'blue', plan);
    maybePlayChineseCheckersTerminalSound(redWins, 'blue', plan);
    expect(plan).toHaveBeenCalledTimes(1);
    expect(plan).toHaveBeenCalledWith('lose', null);
  });

  it('plays win and draw for the seat they belong to', () => {
    const plan = vi.fn();
    maybePlayChineseCheckersTerminalSound(playing, 'blue', plan);
    maybePlayChineseCheckersTerminalSound(blueWins, 'blue', plan);
    expect(plan).toHaveBeenLastCalledWith('win', null);
    resetChineseCheckersSoundState();
    maybePlayChineseCheckersTerminalSound(playing, 'red', plan);
    maybePlayChineseCheckersTerminalSound(drawn, 'red', plan);
    expect(plan).toHaveBeenLastCalledWith('draw', null);
  });

  it('stays silent when a finished game loads or the room remounts on one', () => {
    const plan = vi.fn();
    maybePlayChineseCheckersTerminalSound(redWins, 'red', plan);
    maybePlayChineseCheckersTerminalSound(redWins, 'red', plan);
    resetChineseCheckersSoundState();
    maybePlayChineseCheckersTerminalSound(redWins, 'red', plan);
    expect(plan).not.toHaveBeenCalled();
  });

  it('stays silent for a spectator', () => {
    const plan = vi.fn();
    maybePlayChineseCheckersTerminalSound(playing, 'spectator', plan);
    maybePlayChineseCheckersTerminalSound(redWins, 'spectator', plan);
    expect(plan).not.toHaveBeenCalled();
  });
});
