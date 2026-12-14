import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { displayPreferenceStorageKey, readDisplayPreferences } from './display-preferences.js';
import { fillMoveLabel, splitMovePieceLabel } from './move-piece-icons.js';
import {
  adoptAccountMovePieceNotation,
  movePieceFamilyForSpec,
  movePieceNotationChangedEvent,
  movePieceSymbolsOn,
  readMovePieceNotation,
  writeMovePieceNotation,
} from './move-piece-notation.js';
import { createMoveList } from './review/move-list.js';
import { writeStoredXiangqiNotation } from './xiangqi-appearance-storage.js';
import { pinXiangqiNotation } from './xiangqi-notation.js';

function cell(label: string, family: 'xiangqi' | 'banqi' | 'chess', side: 0 | 1 = 0) {
  const el = document.createElement('span');
  fillMoveLabel(el, label, family, side);
  return el;
}

function icon(el: HTMLElement): HTMLElement | null {
  return el.querySelector<HTMLElement>('.move-piece-icon');
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  pinXiangqiNotation(null);
  writeStoredXiangqiNotation('algebraic');
});

afterEach(() => {
  pinXiangqiNotation(null);
});

describe('splitMovePieceLabel', () => {
  it('finds the piece letter in xiangqi algebraic labels', () => {
    expect(splitMovePieceLabel('Che3', 'xiangqi', 0)).toMatchObject({
      before: '',
      letter: 'C',
      role: 'cannon',
      color: 'red',
      after: 'he3',
    });
    expect(splitMovePieceLabel('Hxe7+', 'xiangqi', 1)).toMatchObject({
      letter: 'H',
      role: 'horse',
      color: 'black',
      after: 'xe7+',
    });
    expect(splitMovePieceLabel('P@e5', 'xiangqi', 0)).toMatchObject({ role: 'soldier' });
  });

  it('finds the piece letter in WXF labels, tandem marks kept as text', () => {
    expect(splitMovePieceLabel('C2.5', 'xiangqi', 0)).toMatchObject({
      letter: 'C',
      after: '2.5',
    });
    expect(splitMovePieceLabel('+C.5', 'xiangqi', 1)).toMatchObject({
      before: '+',
      letter: 'C',
      color: 'black',
      after: '.5',
    });
  });

  it('leaves labels with no piece letter alone', () => {
    // A WXF soldier ordinal, Chinese notation and a coordinate label.
    expect(splitMovePieceLabel('25.4', 'xiangqi')).toBeNull();
    expect(splitMovePieceLabel('炮二平五', 'xiangqi')).toBeNull();
    expect(splitMovePieceLabel('h2e2', 'xiangqi')).toBeNull();
  });

  it('reads banqi flip labels by case and never a face-down flip', () => {
    expect(splitMovePieceLabel('f2(C)', 'banqi')).toMatchObject({
      before: 'f2(',
      letter: 'C',
      role: 'cannon',
      color: 'red',
      after: ')',
    });
    expect(splitMovePieceLabel('f2(c)', 'banqi', 0)).toMatchObject({ color: 'black' });
    expect(splitMovePieceLabel('f2(?)', 'banqi')).toBeNull();
    expect(splitMovePieceLabel('b1-b2', 'banqi')).toBeNull();
  });

  it('finds SAN pieces and promotion pieces, not pawn moves', () => {
    expect(splitMovePieceLabel('Nf3', 'chess', 0)).toMatchObject({
      role: 'knight',
      color: 'white',
      after: 'f3',
    });
    expect(splitMovePieceLabel('e8=Q+', 'chess', 1)).toMatchObject({
      before: 'e8=',
      role: 'queen',
      color: 'black',
      after: '+',
    });
    expect(splitMovePieceLabel('e4', 'chess')).toBeNull();
    expect(splitMovePieceLabel('O-O', 'chess')).toBeNull();
  });
});

describe('fillMoveLabel', () => {
  it('keeps plain text with Letters (the default)', () => {
    expect(readMovePieceNotation()).toBe('letters');
    for (const [label, family] of [
      ['Che3', 'xiangqi'],
      ['f2(C)', 'banqi'],
      ['Nf3', 'chess'],
    ] as const) {
      const el = cell(label, family);
      expect(icon(el)).toBeNull();
      expect(el.textContent).toBe(label);
    }
  });

  it('draws an icon with Symbols, keeping the text and an accessible name', () => {
    writeMovePieceNotation('symbols');
    const xiangqi = cell('Hxe7+', 'xiangqi', 1);
    expect(icon(xiangqi)?.getAttribute('role')).toBe('img');
    expect(icon(xiangqi)?.getAttribute('aria-label')).toBeTruthy();
    expect(icon(xiangqi)?.querySelector('svg')).not.toBeNull();
    expect(xiangqi.textContent).toBe('Hxe7+');

    const wxf = cell('+C.5', 'xiangqi', 0);
    expect(icon(wxf)).not.toBeNull();
    expect(wxf.textContent).toBe('+C.5');

    const banqi = cell('f2(c)', 'banqi');
    expect(icon(banqi)).not.toBeNull();
    expect(banqi.textContent).toBe('f2(c)');
    expect(icon(cell('f2(?)', 'banqi'))).toBeNull();

    const chess = cell('Nf3', 'chess', 0);
    expect(icon(chess)?.classList.contains('move-piece-icon-chess')).toBe(true);
    expect(chess.textContent).toBe('Nf3');
    expect(icon(cell('e4', 'chess'))).toBeNull();
  });

  it('keeps xiangqi letters under Chinese notation and under an embed pin', () => {
    writeMovePieceNotation('symbols');
    writeStoredXiangqiNotation('wxf');
    expect(movePieceSymbolsOn('xiangqi')).toBe(true);
    writeStoredXiangqiNotation('chinese');
    expect(movePieceSymbolsOn('xiangqi')).toBe(false);
    writeStoredXiangqiNotation('algebraic');
    pinXiangqiNotation('algebraic');
    expect(movePieceSymbolsOn('xiangqi')).toBe(false);
    expect(movePieceSymbolsOn('chess')).toBe(false);
    expect(icon(cell('Che3', 'xiangqi'))).toBeNull();
  });

  it('draws nothing for a list that did not opt in', () => {
    writeMovePieceNotation('symbols');
    const el = document.createElement('span');
    fillMoveLabel(el, 'Che3', undefined);
    expect(el.textContent).toBe('Che3');
    expect(icon(el)).toBeNull();
  });
});

describe('the Symbols / Letters preference', () => {
  it('persists in this browser and fires the relabel event', () => {
    let fired = 0;
    const onChange = () => {
      fired += 1;
    };
    window.addEventListener(movePieceNotationChangedEvent, onChange);
    writeMovePieceNotation('symbols');
    window.removeEventListener(movePieceNotationChangedEvent, onChange);
    expect(fired).toBe(1);
    expect(readMovePieceNotation()).toBe('symbols');
    expect(readDisplayPreferences().pieceNotation).toBe('symbols');
    expect(window.localStorage.getItem(displayPreferenceStorageKey)).toContain('symbols');
  });

  it('adopts the account value and ignores junk', () => {
    adoptAccountMovePieceNotation('symbols');
    expect(readMovePieceNotation()).toBe('symbols');
    adoptAccountMovePieceNotation('figurines');
    expect(readMovePieceNotation()).toBe('symbols');
    adoptAccountMovePieceNotation('letters');
    expect(readMovePieceNotation()).toBe('letters');
  });

  it('maps only open-information lettered games to a family', () => {
    expect(movePieceFamilyForSpec('xiangqi')).toBe('xiangqi');
    expect(movePieceFamilyForSpec('duck-xiangqi')).toBe('xiangqi');
    expect(movePieceFamilyForSpec('banqi')).toBe('banqi');
    expect(movePieceFamilyForSpec('chess')).toBe('chess');
    for (const hidden of ['dark-xiangqi', 'dark-chess', 'jieqi', 'ffq-banqi', 'jungle-flip']) {
      expect(movePieceFamilyForSpec(hidden)).toBeUndefined();
    }
  });

  it('relabels an open move list without a rebuild', () => {
    const list = createMoveList(
      [
        { ply: 1, label: 'Che3' },
        { ply: 2, label: 'Hg8' },
      ],
      { pieceIcons: 'xiangqi' },
    );
    document.body.append(list.el);
    expect(list.el.querySelectorAll('.move-piece-icon').length).toBe(0);
    writeMovePieceNotation('symbols');
    const icons = list.el.querySelectorAll('.move-piece-icon');
    expect(icons.length).toBe(2);
    // The second ply is black's.
    expect(icons[1]?.classList.contains('move-piece-icon-xiangqi')).toBe(true);
    writeMovePieceNotation('letters');
    expect(list.el.querySelectorAll('.move-piece-icon').length).toBe(0);
    list.el.remove();
  });
});

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}
