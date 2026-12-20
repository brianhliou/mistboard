import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  gameLoadingLabel,
  gameLoadingPhase,
  gameLoadingStage,
  LOADING_REVEAL_DELAY_MS,
  noteLoadingStage,
  steadyLoadingPhase,
  syncLoadingReveal,
} from './game-loading.js';

describe('gameLoadingPhase', () => {
  it.each([
    ['connecting', 'loading'],
    ['connected', 'loading'],
    ['reconnecting', 'reconnecting'],
    ['disconnected', 'reconnecting'],
    ['rejected', null],
    ['displaced', null],
  ] as const)('%s with no board is %s', (state, phase) => {
    expect(gameLoadingPhase(state, false)).toBe(phase);
  });

  it('is never a load once a board is on screen', () => {
    for (const state of ['connecting', 'connected', 'reconnecting', 'disconnected']) {
      expect(gameLoadingPhase(state, true)).toBeNull();
    }
  });
});

describe('gameLoadingLabel', () => {
  it('is one short line in player words', () => {
    expect(gameLoadingLabel('loading')).toBe('Loading game');
    expect(gameLoadingLabel('reconnecting')).toBe('Reconnecting');
  });

  it('never names the transport', () => {
    for (const phase of ['loading', 'reconnecting'] as const) {
      expect(gameLoadingLabel(phase)).not.toMatch(/socket|server|room state/i);
    }
  });
});

describe('gameLoadingStage', () => {
  it('keeps the technical stage for developers', () => {
    expect(gameLoadingStage('connecting')).toBe('socket-opening');
    expect(gameLoadingStage('connected', { hasClientId: false })).toBe(
      'socket-open-awaiting-hello',
    );
    expect(gameLoadingStage('connected', { hasClientId: true })).toBe('awaiting-first-state');
    expect(gameLoadingStage('reconnecting', { reconnectAttempt: 3 })).toBe(
      'reconnecting-attempt-3',
    );
    expect(gameLoadingStage('disconnected')).toBe('disconnected');
  });
});

describe('syncLoadingReveal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits out the delay before showing the line', () => {
    const el = document.createElement('div');
    syncLoadingReveal(el, 'delayed');
    vi.advanceTimersByTime(LOADING_REVEAL_DELAY_MS - 1);
    expect(el.hasAttribute('data-revealed')).toBe(false);
    vi.advanceTimersByTime(1);
    expect(el.hasAttribute('data-revealed')).toBe(true);
  });

  it('the threshold is about 300 ms', () => {
    expect(LOADING_REVEAL_DELAY_MS).toBe(300);
  });

  it('re-renders during the wait do not restart the countdown', () => {
    const el = document.createElement('div');
    syncLoadingReveal(el, 'delayed');
    vi.advanceTimersByTime(200);
    syncLoadingReveal(el, 'delayed');
    vi.advanceTimersByTime(100);
    expect(el.hasAttribute('data-revealed')).toBe(true);
  });

  it('a fast load flashes nothing', () => {
    const el = document.createElement('div');
    syncLoadingReveal(el, 'delayed');
    vi.advanceTimersByTime(150);
    syncLoadingReveal(el, 'off');
    vi.advanceTimersByTime(LOADING_REVEAL_DELAY_MS);
    expect(el.hasAttribute('data-revealed')).toBe(false);
  });

  it('a refusal shows at once', () => {
    const el = document.createElement('div');
    syncLoadingReveal(el, 'delayed');
    syncLoadingReveal(el, 'now');
    expect(el.hasAttribute('data-revealed')).toBe(true);
    vi.advanceTimersByTime(LOADING_REVEAL_DELAY_MS);
    expect(el.hasAttribute('data-revealed')).toBe(true);
  });

  it('a revealed line stays up while the load continues', () => {
    const el = document.createElement('div');
    syncLoadingReveal(el, 'delayed');
    vi.advanceTimersByTime(LOADING_REVEAL_DELAY_MS);
    syncLoadingReveal(el, 'delayed');
    expect(el.hasAttribute('data-revealed')).toBe(true);
  });
});

describe('noteLoadingStage', () => {
  it('records the stage on the element and logs each change once', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const el = document.createElement('div');
      noteLoadingStage(el, 'socket-opening');
      noteLoadingStage(el, 'socket-opening');
      expect(el.dataset.loadingStage).toBe('socket-opening');
      expect(debug).toHaveBeenCalledTimes(1);
      noteLoadingStage(el, null);
      expect(el.dataset.loadingStage).toBeUndefined();
    } finally {
      debug.mockRestore();
    }
  });
});

describe('steadyLoadingPhase', () => {
  it('keeps saying Reconnecting through a retry until the board arrives', () => {
    const el = document.createElement('div');
    expect(steadyLoadingPhase(el, 'loading')).toBe('loading');
    expect(steadyLoadingPhase(el, 'reconnecting')).toBe('reconnecting');
    // The retry reopens the socket: the state reads "connecting" again.
    expect(steadyLoadingPhase(el, 'loading')).toBe('reconnecting');
    expect(steadyLoadingPhase(el, null)).toBeNull();
    expect(steadyLoadingPhase(el, 'loading')).toBe('loading');
  });
});
