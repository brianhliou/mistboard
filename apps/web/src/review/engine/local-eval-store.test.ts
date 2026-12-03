import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalEvalStore, LOCAL_EVAL_STORAGE_KEY, localEvalKey } from './local-eval-store.js';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

afterEach(() => vi.useRealTimers());

describe('localEvalKey', () => {
  it('separates every field the engine searched', () => {
    const base = { movesUci: ['h2e2'], initialFen: 'fen-a' };
    const key = localEvalKey('xiangqi', base);
    expect(localEvalKey('xiangqi', { ...base })).toBe(key);
    expect(localEvalKey('jieqi', base)).not.toBe(key);
    expect(localEvalKey('xiangqi', { ...base, initialFen: 'fen-b' })).not.toBe(key);
    expect(localEvalKey('xiangqi', { ...base, movesUci: ['h2e2', 'h9g7'] })).not.toBe(key);
    expect(localEvalKey('xiangqi', { ...base, noProgressLimit: 50 })).not.toBe(key);
    expect(localEvalKey('xiangqi', { ...base, jieqiRule: 'jqe-v1' })).not.toBe(key);
    // Move boundaries count: ["ab", "c"] is not ["a", "bc"].
    expect(localEvalKey('xiangqi', { movesUci: ['ab', 'c'] })).not.toBe(
      localEvalKey('xiangqi', { movesUci: ['a', 'bc'] }),
    );
  });
});

describe('createLocalEvalStore', () => {
  it('keeps the deepest result and lets an equal depth settle the score', () => {
    const store = createLocalEvalStore({ storage: () => null });
    expect(store.record('k', { depth: 10, cp: 30, mate: null })).toBe(true);
    expect(store.record('k', { depth: 8, cp: 90, mate: null })).toBe(false);
    expect(store.get('k')).toEqual({ depth: 10, cp: 30, mate: null });
    expect(store.record('k', { depth: 10, cp: 45, mate: null })).toBe(true);
    expect(store.record('k', { depth: 10, cp: 45, mate: null })).toBe(false);
    expect(store.record('k', { depth: 14, cp: null, mate: 3 })).toBe(true);
    expect(store.get('k')).toEqual({ depth: 14, cp: null, mate: 3 });
    // A line with no score is not a result.
    expect(store.record('k2', { depth: 20, cp: null, mate: null })).toBe(false);
    expect(store.get('k2')).toBeUndefined();
  });

  it('survives a reload through storage, written once per burst', () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, 'setItem');
    const first = createLocalEvalStore({ storage: () => storage, flushMs: 500 });
    for (let depth = 1; depth <= 12; depth++) first.record('k', { depth, cp: depth, mate: null });
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(setItem).toHaveBeenCalledTimes(1);

    const reloaded = createLocalEvalStore({ storage: () => storage });
    expect(reloaded.get('k')).toEqual({ depth: 12, cp: 12, mate: null });
  });

  it('does not let a stale tab overwrite a deeper eval another tab wrote', () => {
    const storage = memoryStorage();
    const tabA = createLocalEvalStore({ storage: () => storage });
    const tabB = createLocalEvalStore({ storage: () => storage });
    tabA.record('k', { depth: 20, cp: 10, mate: null });
    tabA.record('a', { depth: 5, cp: 1, mate: null });
    tabA.flush();
    tabB.record('k', { depth: 9, cp: -40, mate: null });
    tabB.record('b', { depth: 6, cp: 2, mate: null });
    tabB.flush();
    const reloaded = createLocalEvalStore({ storage: () => storage });
    expect(reloaded.get('k')).toEqual({ depth: 20, cp: 10, mate: null });
    expect(reloaded.get('a')?.depth).toBe(5);
    expect(reloaded.get('b')?.depth).toBe(6);
  });

  it('drops the least recently scored positions past the cap', () => {
    const storage = memoryStorage();
    const store = createLocalEvalStore({ storage: () => storage, maxEntries: 3 });
    for (const key of ['a', 'b', 'c']) store.record(key, { depth: 5, cp: 0, mate: null });
    // Re-scoring "a" makes it recent, so "b" is the oldest when "d" arrives.
    store.record('a', { depth: 6, cp: 0, mate: null });
    store.record('d', { depth: 5, cp: 0, mate: null });
    expect(store.get('b')).toBeUndefined();
    store.flush();
    const reloaded = createLocalEvalStore({ storage: () => storage, maxEntries: 3 });
    expect(['a', 'b', 'c', 'd'].map((k) => reloaded.get(k) !== undefined)).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });

  it('keeps working in memory when storage throws or holds junk', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    } as unknown as Storage;
    const store = createLocalEvalStore({ storage: () => throwing });
    expect(store.record('k', { depth: 7, cp: 5, mate: null })).toBe(true);
    expect(() => store.flush()).not.toThrow();
    expect(store.get('k')?.depth).toBe(7);

    const noStorage = createLocalEvalStore({
      storage: () => {
        throw new Error('SecurityError');
      },
    });
    expect(noStorage.record('k', { depth: 1, cp: 0, mate: null })).toBe(true);
    expect(() => noStorage.flush()).not.toThrow();

    const junk = memoryStorage();
    junk.setItem(LOCAL_EVAL_STORAGE_KEY, '{not json');
    expect(createLocalEvalStore({ storage: () => junk }).get('k')).toBeUndefined();
    junk.setItem(
      LOCAL_EVAL_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        e: [
          ['ok', 4, 10, null],
          ['bad', 'x', 1, null],
          ['nil', 3, null, null],
        ],
      }),
    );
    const parsed = createLocalEvalStore({ storage: () => junk });
    expect(parsed.get('ok')).toEqual({ depth: 4, cp: 10, mate: null });
    expect(parsed.get('bad')).toBeUndefined();
    expect(parsed.get('nil')).toBeUndefined();
  });
});
