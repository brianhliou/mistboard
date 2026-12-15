import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ladderStepArm, resetLadderStepArmForTests } from './ladder-step-split.js';

const KEY = 'mistboard.ladderStepArm';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

function blockedStorage(): Storage {
  const fail = () => {
    throw new DOMException('blocked', 'SecurityError');
  };
  return {
    length: 0,
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  };
}

function useStorage(storage: Storage): void {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
}

// The web test setup pins control before every test, so a post-game panel
// test does not pass or fail on the coin flip.
describe('ladder step arm in tests', () => {
  it('starts every test in the control arm', () => {
    expect(ladderStepArm(() => 0.99)).toBe('control');
  });

  // A room test that calls vi.resetModules() gets a fresh copy of the module.
  it('keeps the control pin in a fresh copy of the module', async () => {
    vi.resetModules();
    const fresh = await import('./ladder-step-split.js');
    expect(fresh.ladderStepArm(() => 0.99)).toBe('control');
  });
});

describe('ladderStepArm (#1432)', () => {
  beforeEach(() => {
    useStorage(memoryStorage());
    resetLadderStepArmForTests();
  });
  afterEach(() => {
    useStorage(memoryStorage());
    resetLadderStepArmForTests();
  });

  it('splits at 0.5: under it is control, 0.5 and up is test', () => {
    expect(ladderStepArm(() => 0)).toBe('control');
    resetLadderStepArmForTests();
    expect(ladderStepArm(() => 0.4999)).toBe('control');
    resetLadderStepArmForTests();
    expect(ladderStepArm(() => 0.5)).toBe('test');
    resetLadderStepArmForTests();
    expect(ladderStepArm(() => 0.9999)).toBe('test');
  });

  it('draws once and keeps the arm across calls and page loads', () => {
    let draws = 0;
    const random = () => {
      draws += 1;
      return 0.7;
    };
    expect(ladderStepArm(random)).toBe('test');
    expect(window.localStorage.getItem(KEY)).toBe('test');
    // A later call, even with a source that would say control, keeps it.
    expect(ladderStepArm(() => 0)).toBe('test');
    expect(draws).toBe(1);
    // A fresh page (module state gone) reads the stored arm, no new draw.
    const stored = window.localStorage.getItem(KEY);
    resetLadderStepArmForTests();
    window.localStorage.setItem(KEY, stored ?? '');
    expect(ladderStepArm(() => 0)).toBe('test');
  });

  it('reads an arm stored by an earlier visit without drawing', () => {
    window.localStorage.setItem(KEY, 'control');
    expect(
      ladderStepArm(() => {
        throw new Error('must not draw');
      }),
    ).toBe('control');
  });

  it('draws again over a value it does not know', () => {
    window.localStorage.setItem(KEY, 'unassigned');
    expect(ladderStepArm(() => 0.6)).toBe('test');
    expect(window.localStorage.getItem(KEY)).toBe('test');
  });

  it('holds its draw for the page when storage is blocked', () => {
    useStorage(blockedStorage());
    resetLadderStepArmForTests();
    expect(ladderStepArm(() => 0.8)).toBe('test');
    // A source that would now say control does not flip the page.
    expect(ladderStepArm(() => 0.1)).toBe('test');
    expect(ladderStepArm(() => 0.1)).toBe('test');
  });

  it('holds its draw when there is no Storage at all', () => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: undefined });
    resetLadderStepArmForTests();
    expect(ladderStepArm(() => 0.2)).toBe('control');
    expect(ladderStepArm(() => 0.9)).toBe('control');
  });
});
