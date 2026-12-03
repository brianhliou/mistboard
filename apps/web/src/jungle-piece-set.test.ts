// @vitest-environment happy-dom
import { JUNGLE_GLYPH_PATHS } from '@mistboard/board-render';
import type { JunglePieceRole } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentJunglePieceSkin } from './jungle-appearance-storage.js';
import { renderJungleFlipBoardSvg } from './jungle-flip-render.js';
import {
  DEFAULT_JUNGLE_PIECE_SET,
  junglePieceSetStorageKey,
  readStoredJunglePieceSet,
  writeStoredJunglePieceSet,
} from './jungle-piece-set.js';
import { renderJungleBoardSvg } from './jungle-render.js';
import { characterTokenSvg, JUNGLE_CHARACTER_INK, jungleRoleGlyph } from './jungle-skins.js';
import {
  JUNGLE_ROOM_ID_PREFIXES,
  orderPieceFamilies,
  pieceFamilyForLocation,
} from './piece-family-order.js';
import { webVariantTenants } from './variant-tenant/registry.js';

const ROLES: JunglePieceRole[] = [
  'rat',
  'cat',
  'dog',
  'wolf',
  'leopard',
  'tiger',
  'lion',
  'elephant',
];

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

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('Jungle piece-set storage', () => {
  it('defaults to Dobutsu when nothing is stored, so existing players see no change', () => {
    expect(readStoredJunglePieceSet()).toBe('dobutsu');
    expect(DEFAULT_JUNGLE_PIECE_SET).toBe('dobutsu');
    expect(currentJunglePieceSkin()).toBe('animals');
  });

  it('round-trips Character and stores the default as no key', () => {
    writeStoredJunglePieceSet('character');
    expect(window.localStorage.getItem(junglePieceSetStorageKey)).toBe('character');
    expect(readStoredJunglePieceSet()).toBe('character');
    expect(currentJunglePieceSkin()).toBe('characters');
    writeStoredJunglePieceSet('dobutsu');
    expect(window.localStorage.getItem(junglePieceSetStorageKey)).toBeNull();
    expect(readStoredJunglePieceSet()).toBe('dobutsu');
  });

  it('ignores a garbage stored value', () => {
    window.localStorage.setItem(junglePieceSetStorageKey, 'bogus');
    expect(readStoredJunglePieceSet()).toBe('dobutsu');
  });

  it('never touches the xiangqi piece set, and the reverse', () => {
    window.localStorage.setItem('mistboard.xiangqiPieceSet', 'wood');
    writeStoredJunglePieceSet('character');
    expect(window.localStorage.getItem('mistboard.xiangqiPieceSet')).toBe('wood');
    window.localStorage.removeItem('mistboard.xiangqiPieceSet');
    expect(readStoredJunglePieceSet()).toBe('character');
  });

  it('lets the ?junglePieces= preview win over the stored pick', () => {
    writeStoredJunglePieceSet('character');
    window.history.replaceState(null, '', '/?junglePieces=animals');
    expect(currentJunglePieceSkin()).toBe('animals');
  });
});

describe('piece family order', () => {
  it('puts the current family first and never lists chess', () => {
    expect(orderPieceFamilies('jungle')).toEqual(['jungle', 'xiangqi']);
    expect(orderPieceFamilies('xiangqi')).toEqual(['xiangqi', 'jungle']);
    expect(orderPieceFamilies(null)).toEqual(['xiangqi', 'jungle']);
  });

  it('knows every Jungle room id prefix the tenant registry uses', () => {
    const prefixes = webVariantTenants()
      .filter((tenant) => tenant.roomIdPrefix.startsWith('jg'))
      .map((tenant) => tenant.roomIdPrefix)
      .sort();
    expect(prefixes).toEqual([...JUNGLE_ROOM_ID_PREFIXES].sort());
  });

  it.each([
    ['/room/jgl_03af366f', '', 'xiangqi', 'jungle'],
    ['/room/jgf_03af366f', '', 'xiangqi', 'jungle'],
    ['/room/xq_03af366f', '', 'xiangqi', 'xiangqi'],
    ['/jungle/game/abc', '', 'xiangqi', 'jungle'],
    ['/jungle-flip/game/abc', '', 'xiangqi', 'jungle'],
    ['/zh-hans/analysis/jungle-flip', '', 'xiangqi', 'jungle'],
    ['/zh-hant/rules/jungle', '', undefined, 'jungle'],
    ['/', '?play=computer&gameSpecId=jungle-flip', 'xiangqi', 'jungle'],
    ['/xiangqi/game/abc', '', 'xiangqi', 'xiangqi'],
    ['/rules/jungle-chess-tips', '', 'xiangqi', 'xiangqi'],
    ['/chess/game/abc', '', 'chess', null],
    ['/', '', undefined, null],
  ] as const)('%s%s reads as %s', (path, search, boardFamily, expected) => {
    expect(pieceFamilyForLocation(path, search, boardFamily)).toBe(expected);
  });
});

describe('Jungle character tokens', () => {
  it('draws every role from baked paths with its character and rank', () => {
    for (const role of ROLES) {
      const svg = characterTokenSvg({ cx: 50, cy: 50, size: 90, ink: 'red', role });
      expect(JUNGLE_GLYPH_PATHS[jungleRoleGlyph(role)]).toBeDefined();
      expect(svg).toContain(JUNGLE_GLYPH_PATHS[jungleRoleGlyph(role)]?.d);
      expect(svg).toContain(JUNGLE_GLYPH_PATHS[String(ROLES.indexOf(role) + 1)]?.d);
      expect(svg).toMatch(/data-jungle-glyph/);
      expect(svg).toMatch(/data-jungle-rank/);
      // No font dependency: nothing is drawn as text.
      expect(svg).not.toMatch(/<text/);
    }
  });

  it('inks the two sides in distinct colours', () => {
    const red = characterTokenSvg({ cx: 50, cy: 50, size: 90, ink: 'red', role: 'tiger' });
    const blue = characterTokenSvg({ cx: 50, cy: 50, size: 90, ink: 'black', role: 'tiger' });
    expect(red).toContain(JUNGLE_CHARACTER_INK.red);
    expect(blue).toContain(JUNGLE_CHARACTER_INK.black);
    expect(JUNGLE_CHARACTER_INK.red).not.toBe(JUNGLE_CHARACTER_INK.black);
  });

  it('renders a Jungle board in the Character set', () => {
    const svg = renderJungleBoardSvg(
      { a1: { color: 'red', role: 'elephant' }, g9: { color: 'black', role: 'rat' } },
      { pieceSkin: 'characters', boardSkin: 'bare' },
    );
    expect(svg.match(/data-jungle-glyph/g)).toHaveLength(2);
  });

  it('keeps a face-down Flip Jungle tile blank in the Character set', () => {
    const svg = renderJungleFlipBoardSvg(
      {
        b2: { faceDown: true },
        c3: { faceDown: true },
        d4: { faceDown: false, color: 'red', role: 'lion' },
      },
      { pieceSkin: 'characters', boardSkin: 'bare' },
    );
    // Only the one revealed piece carries a character or rank.
    expect(svg.match(/data-jungle-glyph/g)).toHaveLength(1);
    expect(svg.match(/data-jungle-rank/g)).toHaveLength(1);
    const down = renderJungleFlipBoardSvg(
      { b2: { faceDown: true } },
      { pieceSkin: 'characters', boardSkin: 'bare' },
    );
    expect(down).toBe(
      renderJungleFlipBoardSvg(
        { b2: { faceDown: true } },
        { pieceSkin: 'animals', boardSkin: 'bare' },
      ),
    );
    for (const glyph of Object.values(JUNGLE_GLYPH_PATHS)) expect(down).not.toContain(glyph.d);
  });
});
