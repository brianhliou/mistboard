import { describe, expect, it, vi } from 'vitest';
import {
  applyResourceOptions,
  type CevalEngineSettings,
  clampThreads,
  defaultEngineThreads,
  effortForSearchMs,
  engineTimeoutMessage,
  hashOptions,
  pickHash,
  requestEffort,
  searchMsForEffort,
  uciGoCommand,
  withEngineTimeout,
} from './ceval-types.js';

describe('search time (#1285)', () => {
  it('turns a request into its UCI go: depth, then unlimited, then movetime, then effort depth', () => {
    expect(uciGoCommand({ maxDepth: 9, searchMs: 3_000 })).toBe('go depth 9');
    expect(uciGoCommand({ effort: 'infinite', searchMs: 3_000 })).toBe('go infinite');
    expect(uciGoCommand({ searchMs: 3_000 })).toBe('go movetime 3000');
    expect(uciGoCommand({ searchMs: 0 })).toBe('go depth 18');
    expect(uciGoCommand({ effort: 'deep' })).toBe('go depth 22');
    expect(uciGoCommand({})).toBe('go depth 18');
  });

  it('puts a search time in the effort band of a node- or depth-budgeted engine', () => {
    expect(effortForSearchMs(1_000)).toBe('quick');
    expect(effortForSearchMs(2_000)).toBe('quick');
    expect(effortForSearchMs(3_000)).toBe('standard');
    expect(effortForSearchMs(5_000)).toBe('standard');
    expect(effortForSearchMs(8_000)).toBe('deep');
    expect(effortForSearchMs(12_000)).toBe('deep');
    expect(effortForSearchMs(20_000)).toBe('max');
    expect(effortForSearchMs(60_000)).toBe('max');
    expect(requestEffort({ searchMs: 8_000 })).toBe('deep');
    expect(requestEffort({ effort: 'infinite', searchMs: 8_000 })).toBe('infinite');
    expect(requestEffort({ effort: 'quick' })).toBe('quick');
    expect(requestEffort({})).toBe('standard');
  });

  it('migrates each effort to a search time inside its own band', () => {
    for (const effort of ['quick', 'standard', 'deep', 'max'] as const) {
      const ms = searchMsForEffort(effort);
      expect(ms).not.toBeNull();
      expect(effortForSearchMs(ms!)).toBe(effort);
    }
    expect(searchMsForEffort('infinite')).toBeNull();
  });
});

describe('engine resources (#1285)', () => {
  const settings: CevalEngineSettings = {
    threads: { max: 4, default: 4 },
    hashMb: { options: hashOptions(128), default: 64 },
  };

  it('offers hash sizes up to what the engine memory holds', () => {
    expect(hashOptions(256)).toEqual([16, 32, 64, 128, 256]);
    expect(hashOptions(100)).toEqual([16, 32, 64]);
  });

  it('clamps to what the engine offers, and asks nothing of one that offers none', () => {
    expect(clampThreads(9, settings)).toBe(4);
    expect(clampThreads(0, settings)).toBe(1);
    expect(clampThreads(3, {})).toBeUndefined();
    expect(pickHash(100, settings)).toBe(64);
    expect(pickHash(8, settings)).toBe(16);
    expect(pickHash(64, { threads: settings.threads })).toBeUndefined();
  });

  it('sends Threads and Hash only when they change', () => {
    const sent: string[] = [];
    const state = { threads: 4, hashMb: 64 };
    applyResourceOptions(state, { threads: 4, hashMb: 64 }, settings, (c) => sent.push(c));
    expect(sent).toEqual([]);
    applyResourceOptions(state, { threads: 2, hashMb: 128 }, settings, (c) => sent.push(c));
    expect(sent).toEqual(['setoption name Threads value 2', 'setoption name Hash value 128']);
    applyResourceOptions(state, {}, settings, (c) => sent.push(c));
    expect(sent).toHaveLength(2);
    expect(state).toEqual({ threads: 2, hashMb: 128 });
  });

  it('leaves one core for the page and caps at eight', () => {
    expect(defaultEngineThreads(undefined)).toBe(1);
    expect(defaultEngineThreads(1)).toBe(1);
    expect(defaultEngineThreads(4)).toBe(3);
    expect(defaultEngineThreads(32)).toBe(8);
  });
});

describe('withEngineTimeout (#1418)', () => {
  it('passes the answer through and rejects with the message once the time runs out', async () => {
    vi.useFakeTimers();
    try {
      await expect(withEngineTimeout(Promise.resolve('readyok'), 1_000, 'late')).resolves.toBe(
        'readyok',
      );
      const never = withEngineTimeout(new Promise<string>(() => {}), 1_000, 'late');
      const settled = never.then(
        () => 'resolved',
        (error: Error) => error.message,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(settled).resolves.toBe('late');
      expect(vi.getTimerCount()).toBe(0);
      expect(engineTimeoutMessage('ceval', 'readyok')).toBe('ceval: timed out waiting for readyok');
    } finally {
      vi.useRealTimers();
    }
  });
});
