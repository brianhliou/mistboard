import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { displayPreferenceStorageKey, readDisplayPreferences } from './display-preferences.js';
import { fillMoveLabel, markMoveIconList, splitMovePieceLabel } from './move-piece-icons.js';
import {
  adoptAccountMovePieceNotation,
  applyMovePieceNotationAttribute,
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
    // A WXF soldier ordinal and a coordinate label.
    expect(splitMovePieceLabel('25.4', 'xiangqi')).toBeNull();
    expect(splitMovePieceLabel('h2e2', 'xiangqi')).toBeNull();
  });

  it('draws the piece character of Chinese labels, simplified and traditional', () => {
    // Red writes hanzi numerals, black Arabic; only the piece character moves.
    for (const [label, side, letter, role, after] of [
      ['炮二平五', 0, '炮', 'cannon', '二平五'],
      ['马8进7', 1, '马', 'horse', '8进7'],
      ['馬二進三', 0, '馬', 'horse', '二進三'],
      ['車1平2', 1, '車', 'chariot', '1平2'],
      ['包8平5', 1, '包', 'cannon', '8平5'],
      ['砲２平５', 1, '砲', 'cannon', '２平５'],
      ['相三进五', 0, '相', 'elephant', '三进五'],
      ['象3進5', 1, '象', 'elephant', '3進5'],
      ['仕四进五', 0, '仕', 'advisor', '四进五'],
      ['士4进5', 1, '士', 'advisor', '4进5'],
      ['帅五平四', 0, '帅', 'general', '五平四'],
      ['帥五進一', 0, '帥', 'general', '五進一'],
      ['将5平6', 1, '将', 'general', '5平6'],
      ['將5退1', 1, '將', 'general', '5退1'],
      ['兵七进一', 0, '兵', 'soldier', '七进一'],
      ['卒3进1', 1, '卒', 'soldier', '3进1'],
    ] as const) {
      expect(splitMovePieceLabel(label, 'xiangqi', side), label).toMatchObject({
        before: '',
        letter,
        role,
        color: side === 0 ? 'red' : 'black',
        after,
      });
    }
  });

  it('keeps a positional prefix of a Chinese label as text', () => {
    for (const [label, side, before, letter, after] of [
      ['前马进七', 0, '前', '马', '进七'],
      ['后车平四', 0, '后', '车', '平四'],
      ['後車退1', 1, '後', '車', '退1'],
      ['中兵进一', 0, '中', '兵', '进一'],
      ['二兵平四', 0, '二', '兵', '平四'],
      ['3卒平4', 1, '3', '卒', '平4'],
      ['前炮进4+', 1, '前', '炮', '进4+'],
    ] as const) {
      expect(splitMovePieceLabel(label, 'xiangqi', side), label).toMatchObject({
        before,
        letter,
        after,
      });
    }
  });

  it('leaves a Chinese label it cannot read with confidence as text', () => {
    // An ink that contradicts the mover, a stray character, a broken move.
    expect(splitMovePieceLabel('帅五平四', 'xiangqi', 1)).toBeNull();
    expect(splitMovePieceLabel('卒3进1', 'xiangqi', 0)).toBeNull();
    expect(splitMovePieceLabel('包8平5', 'xiangqi', 0)).toBeNull();
    expect(splitMovePieceLabel('王五平四', 'xiangqi', 0)).toBeNull();
    expect(splitMovePieceLabel('炮二五', 'xiangqi', 0)).toBeNull();
    expect(splitMovePieceLabel('炮', 'xiangqi', 0)).toBeNull();
    expect(splitMovePieceLabel('前马七', 'xiangqi', 0)).toBeNull();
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

  it('draws Chinese labels too, keeping the character for copy and the name for readers', () => {
    writeMovePieceNotation('symbols');
    writeStoredXiangqiNotation('chinese');
    expect(movePieceSymbolsOn('xiangqi')).toBe(true);
    const el = cell('前马进七', 'xiangqi', 0);
    expect(icon(el)?.getAttribute('aria-label')).toBeTruthy();
    expect(icon(el)?.querySelector('.move-piece-letter')?.textContent).toBe('马');
    expect(el.textContent).toBe('前马进七');
    const unread = cell('帅五平四', 'xiangqi', 1);
    expect(icon(unread)).toBeNull();
    expect(unread.textContent).toBe('帅五平四');
  });

  it('keeps xiangqi letters under an embed pin', () => {
    writeMovePieceNotation('symbols');
    writeStoredXiangqiNotation('wxf');
    expect(movePieceSymbolsOn('xiangqi')).toBe(true);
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
  it('switches the move-size tokens through one attribute on the root', () => {
    const root = document.documentElement;
    applyMovePieceNotationAttribute();
    expect(root.dataset.pieceNotation).toBe('letters');
    writeMovePieceNotation('symbols');
    expect(root.dataset.pieceNotation).toBe('symbols');
    pinXiangqiNotation('algebraic');
    applyMovePieceNotationAttribute();
    expect(root.dataset.pieceNotation).toBe('letters');
    pinXiangqiNotation(null);
    writeMovePieceNotation('letters');
    expect(root.dataset.pieceNotation).toBe('letters');
  });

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

  it('opts into the Symbols sizes only a list that draws pieces', () => {
    const marked = (opts: { pieceIcons?: 'xiangqi' }) =>
      createMoveList([{ ply: 1, label: 'Che3' }], opts).el.getAttribute('data-move-icons');
    // A Go or jieqi list has no family: it keeps its Letters sizes with Symbols on.
    expect(marked({})).toBeNull();
    expect(marked({ pieceIcons: 'xiangqi' })).toBe('on');
    const reused = document.createElement('ol');
    markMoveIconList(reused, 'chess');
    markMoveIconList(reused, undefined);
    expect(reused.hasAttribute('data-move-icons')).toBe(false);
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
