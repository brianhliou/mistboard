// @vitest-environment happy-dom
import { JUNGLE_GLYPH_PATHS } from '@mistboard/board-render';
import type { JunglePieceRole } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOKEN_PIECE_RATIO } from './board-metrics.js';
import { currentJunglePieceSkin, currentJungleRankNumbers } from './jungle-appearance-storage.js';
import { framedTokenSvg, jungleTokenSize } from './jungle-art.js';
import { jungleFlipPieceGhostSvg, renderJungleFlipBoardSvg } from './jungle-flip-render.js';
import {
  DEFAULT_JUNGLE_PIECE_SET,
  DEFAULT_JUNGLE_RANK_NUMBERS,
  junglePieceSetStorageKey,
  jungleRankNumbersStorageKey,
  readStoredJunglePieceSet,
  readStoredJungleRankNumbers,
  writeStoredJunglePieceSet,
  writeStoredJungleRankNumbers,
} from './jungle-piece-set.js';
import { junglePieceGhostSvg, renderJungleBoardSvg } from './jungle-render.js';
import {
  characterTokenSvg,
  JUNGLE_CHARACTER_INK,
  junglePieceTilePreview,
  jungleRoleGlyph,
} from './jungle-skins.js';
import {
  JUNGLE_ROOM_ID_PREFIXES,
  orderPieceFamilies,
  pieceFamilyForLocation,
} from './piece-family-order.js';
import { colorOptionButton, updateColorOptionButton } from './setup-panel-parts.js';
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

type Box = { x1: number; y1: number; x2: number; y2: number };
type Disc = { cx: number; cy: number; r: number };

/** The on-screen ink box of a baked glyph path, read back out of its transform
 *  (translate(a b) scale(s) translate(c d)) and the baked box. */
function inkBox(svg: string, marker: 'data-jungle-glyph' | 'data-jungle-rank'): Box {
  const match = new RegExp(
    `<path ${marker}(?:="[^"]*")? d="([^"]*)" fill="[^"]*" transform="([^"]*)"`,
  ).exec(svg);
  if (!match) throw new Error(`${marker} missing`);
  const [, d, transform] = match;
  const baked = Object.values(JUNGLE_GLYPH_PATHS).find((g) => g.d === d);
  if (!baked) throw new Error(`${marker} path is not a baked glyph`);
  const nums = (transform ?? '').match(/-?\d+(\.\d+)?(e-?\d+)?/g)?.map(Number) ?? [];
  const [a = 0, b = 0, s = 1, c = 0, e = 0] = nums;
  const [x1, y1, x2, y2] = baked.box;
  return {
    x1: a + s * (x1 + c),
    y1: b + s * (y1 + e),
    x2: a + s * (x2 + c),
    y2: b + s * (y2 + e),
  };
}

/** The badge disc's outer edge (radius plus half its stroke), or null. */
function badgeDisc(svg: string): Disc | null {
  const match =
    /<circle data-cue-badge cx="([^"]*)" cy="([^"]*)" r="([^"]*)"[^>]*stroke-width="([^"]*)"/.exec(
      svg,
    );
  if (!match) return null;
  return {
    cx: Number(match[1]),
    cy: Number(match[2]),
    r: Number(match[3]) + Number(match[4]) / 2,
  };
}

/** Distance from a box to a disc's edge; negative when they overlap. */
function boxToDiscGap(box: Box, disc: Disc): number {
  const dx = Math.max(box.x1 - disc.cx, 0, disc.cx - box.x2);
  const dy = Math.max(box.y1 - disc.cy, 0, disc.cy - box.y2);
  return Math.hypot(dx, dy) - disc.r;
}

/** Separation of two boxes along whichever axis separates them; <= 0 overlaps. */
function boxGap(a: Box, b: Box): number {
  return Math.max(a.x1 - b.x2, b.x1 - a.x2, a.y1 - b.y2, b.y1 - a.y2);
}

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

  it('defaults Jungle rank numbers on and stores the default as no key', () => {
    expect(DEFAULT_JUNGLE_RANK_NUMBERS).toBe(true);
    expect(readStoredJungleRankNumbers()).toBe(true);
    expect(currentJungleRankNumbers()).toBe(true);

    writeStoredJungleRankNumbers(false);
    expect(window.localStorage.getItem(jungleRankNumbersStorageKey)).toBe('off');
    expect(readStoredJungleRankNumbers()).toBe(false);
    expect(currentJungleRankNumbers()).toBe(false);

    writeStoredJungleRankNumbers(true);
    expect(window.localStorage.getItem(jungleRankNumbersStorageKey)).toBeNull();
    expect(readStoredJungleRankNumbers()).toBe(true);

    window.localStorage.setItem(jungleRankNumbersStorageKey, 'bogus');
    expect(readStoredJungleRankNumbers()).toBe(true);

    window.history.replaceState(null, '', '/?jungleRanks=off');
    expect(currentJungleRankNumbers()).toBe(false);
  });
});

describe('piece family order', () => {
  it('keeps Xiangqi above Jungle on every page and never lists chess', () => {
    expect(orderPieceFamilies('jungle')).toEqual(['xiangqi', 'jungle']);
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
    expect(svg.match(/data-jungle-rank/g)).toHaveLength(2);
  });

  it('draws baked rank numerals on Animal Dobutsu tokens and omits them when showRank is false', () => {
    for (const role of ROLES) {
      for (const ink of ['red', 'black'] as const) {
        const withRank = framedTokenSvg({ cx: 50, cy: 50, size: 90, ink, role });
        expect(withRank).toContain(JUNGLE_GLYPH_PATHS[String(ROLES.indexOf(role) + 1)]?.d);
        expect(withRank).toContain(`fill="${JUNGLE_CHARACTER_INK[ink]}"`);
        expect(withRank).toContain('data-jungle-rank');
        expect(withRank).toContain('paint-order="stroke"');
        expect(withRank).not.toMatch(/<text/);

        const withoutRank = framedTokenSvg({
          cx: 50,
          cy: 50,
          size: 90,
          ink,
          role,
          showRank: false,
        });
        expect(withoutRank).not.toContain('data-jungle-rank');
      }
    }
    const charOff = characterTokenSvg({
      cx: 50,
      cy: 50,
      size: 90,
      ink: 'red',
      role: 'elephant',
      showRank: false,
    });
    expect(charOff).toContain('data-jungle-glyph');
    expect(charOff).not.toContain('data-jungle-rank');
  });

  it('keeps the animal art the same size and place with rank numbers on and off', () => {
    // 2026-12-13: the art shrank and shifted when ranks were on, so the toggle
    // moved every animal. One size for both states; the toggle only adds the digit.
    const imageTag = (svg: string) => svg.match(/<image [^>]*>/)?.[0];
    for (const role of ROLES) {
      for (const ink of ['red', 'black'] as const) {
        const on = imageTag(framedTokenSvg({ cx: 50, cy: 50, size: 90, ink, role }));
        const off = imageTag(
          framedTokenSvg({ cx: 50, cy: 50, size: 90, ink, role, showRank: false }),
        );
        expect(on).toBeDefined();
        expect(on).toBe(off);
      }
    }
  });

  it('wires the stored rank-numbers preference through boards, ghosts, and tile previews', () => {
    const board = { a1: { color: 'red' as const, role: 'elephant' as const } };
    const flipBoard = {
      a1: { faceDown: false as const, color: 'red' as const, role: 'lion' as const },
      b2: { faceDown: true as const },
    };

    for (const pieceSkin of ['animals', 'characters'] as const) {
      writeStoredJungleRankNumbers(true);
      expect(renderJungleBoardSvg(board, { pieceSkin }).match(/data-jungle-rank/g)).toHaveLength(1);
      expect(
        renderJungleFlipBoardSvg(flipBoard, { pieceSkin }).match(/data-jungle-rank/g),
      ).toHaveLength(1);
      expect(
        renderJungleFlipBoardSvg(flipBoard, { pieceSkin, tile3d: true }).match(/data-jungle-rank/g),
      ).toHaveLength(1);
      expect(junglePieceTilePreview(pieceSkin)).toContain('data-jungle-rank');

      writeStoredJungleRankNumbers(false);
      expect(renderJungleBoardSvg(board, { pieceSkin })).not.toContain('data-jungle-rank');
      expect(renderJungleFlipBoardSvg(flipBoard, { pieceSkin })).not.toContain('data-jungle-rank');
      expect(renderJungleFlipBoardSvg(flipBoard, { pieceSkin, tile3d: true })).not.toContain(
        'data-jungle-rank',
      );
      expect(junglePieceTilePreview(pieceSkin)).not.toContain('data-jungle-rank');
      // Explicit override still wins over stored preference.
      expect(renderJungleBoardSvg(board, { pieceSkin, showRank: true })).toContain(
        'data-jungle-rank',
      );
    }

    writeStoredJungleRankNumbers(true);
    expect(junglePieceGhostSvg({ color: 'red', role: 'tiger' })).toContain('data-jungle-rank');
    expect(jungleFlipPieceGhostSvg({ color: 'black', role: 'rat' })).toContain('data-jungle-rank');
    writeStoredJungleRankNumbers(false);
    expect(junglePieceGhostSvg({ color: 'red', role: 'tiger' })).not.toContain('data-jungle-rank');
    expect(jungleFlipPieceGhostSvg({ color: 'black', role: 'rat' })).not.toContain(
      'data-jungle-rank',
    );

    // Both skins produce well-formed XML under strict image/svg+xml parsing.
    writeStoredJungleRankNumbers(true);
    for (const pieceSkin of ['animals', 'characters'] as const) {
      const svg = renderJungleBoardSvg(board, { pieceSkin, cueBadges: false });
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      expect(doc.querySelector('parsererror'), pieceSkin).toBeNull();
      expect(doc.querySelectorAll('[data-jungle-rank]'), pieceSkin).toHaveLength(1);
    }
  });

  it('keeps the character clear of the river and jump badges and the rank at every token size', () => {
    // Every badge-bearing role, at the board's own proportions (token from
    // jungleTokenSize, badge from 0.9 of the cell) across phone to desktop
    // cells, and at the lab's badge-from-token proportion.
    const badgeRoles = ROLES.filter((role) =>
      /data-cue-badge/.test(
        characterTokenSvg({ cx: 50, cy: 50, size: 90, ink: 'red', role, cueBadge: true }),
      ),
    );
    expect(badgeRoles.sort()).toEqual(['lion', 'rat', 'tiger']);
    for (let cell = 24; cell <= 120; cell += 4) {
      const size = jungleTokenSize(cell);
      for (const badgeSize of [cell * TOKEN_PIECE_RATIO, size]) {
        for (const role of ROLES) {
          for (const ink of ['red', 'black'] as const) {
            const svg = characterTokenSvg({
              cx: 0,
              cy: 0,
              size,
              ink,
              role,
              cueBadge: true,
              badgeSize,
            });
            const glyph = inkBox(svg, 'data-jungle-glyph');
            const rank = inkBox(svg, 'data-jungle-rank');
            const minGap = 0.02 * size;
            const badge = badgeDisc(svg);
            if (badge)
              expect(boxToDiscGap(glyph, badge), `${role} at ${cell}`).toBeGreaterThan(minGap);
            expect(boxGap(glyph, rank), `${role} rank at ${cell}`).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it('the clearance check catches a character under the badge (planted)', () => {
    // The first placement (0.52 of the token, nudged 0.035/0.05 bottom-right)
    // ran under the badge; the check must fail it.
    const cell = 48;
    const size = jungleTokenSize(cell);
    const svg = characterTokenSvg({
      cx: 0,
      cy: 0,
      size,
      ink: 'red',
      role: 'lion',
      cueBadge: true,
      badgeSize: cell * TOKEN_PIECE_RATIO,
    });
    const glyph = JUNGLE_GLYPH_PATHS[jungleRoleGlyph('lion')];
    if (!glyph) throw new Error('lion glyph missing');
    const [x1, y1, x2, y2] = glyph.box;
    const planted = svg.replace(
      /(<path data-jungle-glyph(?:="[^"]*")? d="[^"]*" fill="[^"]*" transform=")[^"]*"/,
      `$1translate(${0.035 * size} ${0.05 * size}) scale(${0.0122 * size}) ` +
        `translate(${-(x1 + x2) / 2} ${-(y1 + y2) / 2})"`,
    );
    expect(planted).not.toBe(svg);
    const badge = badgeDisc(planted);
    if (!badge) throw new Error('lion badge missing');
    expect(boxToDiscGap(inkBox(planted, 'data-jungle-glyph'), badge)).toBeLessThan(0);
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

describe('Play a game side picker', () => {
  const pickerTiles = (value: 'red' | 'black' | 'random') => {
    const button = colorOptionButton(value === 'red' ? 'white' : value, value, false);
    updateColorOptionButton(button, value, value, 'jungle');
    return [...button.querySelectorAll<HTMLElement>('.landing-color-piece.jungle')];
  };

  it('draws the Dobutsu elephant by default', () => {
    const tiles = pickerTiles('random');
    expect(tiles).toHaveLength(2);
    for (const tile of tiles) {
      expect(tile.querySelector('img')?.getAttribute('src')).toMatch(/elephant/);
      expect(tile.querySelector('[data-jungle-glyph]')).toBeNull();
    }
  });

  it('draws the Character elephant in each side ink when that set is picked', () => {
    writeStoredJunglePieceSet('character');
    for (const [value, ink] of [
      ['red', 'red'],
      ['black', 'black'],
    ] as const) {
      const [tile] = pickerTiles(value);
      expect(tile?.querySelector('img')).toBeNull();
      const glyph = tile?.querySelector('[data-jungle-glyph]');
      expect(glyph?.getAttribute('d')).toBe(JUNGLE_GLYPH_PATHS[jungleRoleGlyph('elephant')]?.d);
      expect(glyph?.getAttribute('fill')).toBe(JUNGLE_CHARACTER_INK[ink]);
    }
    expect(pickerTiles('random')).toHaveLength(2);
  });
});
