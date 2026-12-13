import { describe, expect, it } from 'vitest';
import { captureRow } from './capture-render.js';
import { parseCapturedLook, resolveCapturedLook } from './captured-look.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe('captured look flag', () => {
  it('parses a and b, treats off and current as the default, ignores the rest', () => {
    expect(parseCapturedLook('a')).toBe('a');
    expect(parseCapturedLook(' B ')).toBe('b');
    expect(parseCapturedLook('off')).toBe('current');
    expect(parseCapturedLook('current')).toBe('current');
    expect(parseCapturedLook('c')).toBeNull();
    expect(parseCapturedLook(null)).toBeNull();
  });

  it('keeps the default look with no flag and nothing stored', () => {
    expect(resolveCapturedLook('', memoryStorage())).toBe('current');
    expect(resolveCapturedLook('?captured=zzz', memoryStorage())).toBe('current');
  });

  it('stores a chosen look so a route that rewrites its URL keeps it', () => {
    const storage = memoryStorage();
    expect(resolveCapturedLook('?captured=b', storage)).toBe('b');
    expect(resolveCapturedLook('?game=x', storage)).toBe('b');
    expect(resolveCapturedLook('?captured=off', storage)).toBe('current');
    expect(storage.data.size).toBe(0);
    expect(resolveCapturedLook('', storage)).toBe('current');
  });

  it('survives storage that throws', () => {
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(resolveCapturedLook('?captured=a', throwing)).toBe('a');
    expect(resolveCapturedLook('', throwing)).toBe('current');
  });
});

describe('captureRow looks', () => {
  const roles = ['pawn', 'rook', 'pawn', 'queen', 'pawn'] as const;

  it('default look keeps one tile per role with a count badge', () => {
    const row = captureRow([...roles], 'black', 'current')!;
    expect(row.dataset.capturedLook).toBeUndefined();
    const tiles = [...row.querySelectorAll('.captures-piece')];
    expect(tiles.map((tile) => tile.getAttribute('aria-label'))).toEqual([
      'black queen',
      'black rook',
      'black pawn x3',
    ]);
    expect(tiles[2]!.querySelector('.captures-count-badge')?.textContent).toBe('3');
  });

  it('look a draws every piece, stacked per role, with no badge', () => {
    const row = captureRow([...roles], 'black', 'a')!;
    expect(row.dataset.capturedLook).toBe('a');
    const stacks = [...row.querySelectorAll('.captures-stack')];
    expect(stacks.map((stack) => stack.getAttribute('aria-label'))).toEqual([
      'black queen',
      'black rook',
      'black pawn x3',
    ]);
    expect(stacks.map((stack) => stack.querySelectorAll('.captures-piece').length)).toEqual([
      1, 1, 3,
    ]);
    expect(stacks[2]!.querySelectorAll('piece.black.pawn')).toHaveLength(3);
    expect(row.querySelector('.captures-count-badge')).toBeNull();
  });

  it('look b draws one piece per role with a muted ×N tally', () => {
    const row = captureRow([...roles], 'white', 'b')!;
    expect(row.dataset.capturedLook).toBe('b');
    const groups = [...row.querySelectorAll('.captures-group')];
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'white queen',
      'white rook',
      'white pawn x3',
    ]);
    expect(
      groups.map((group) => group.querySelector('.captures-tally')?.textContent ?? ''),
    ).toEqual(['', '', '×3']);
    expect(row.querySelector('.captures-count-badge')).toBeNull();
  });

  it('returns null for an empty haul in every look', () => {
    expect(captureRow([], 'white', 'current')).toBeNull();
    expect(captureRow([], 'white', 'a')).toBeNull();
    expect(captureRow([], 'white', 'b')).toBeNull();
  });
});
