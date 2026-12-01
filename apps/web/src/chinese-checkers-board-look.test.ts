import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CHINESE_CHECKERS_VIEWBOX, renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import { createChineseCheckersGame } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  chineseCheckersBoardLookFromSearch,
  chineseCheckersMarbleStyleFromSearch,
} from './chinese-checkers-board-look.js';

// Look b is the board (#1232); ?ccboard=classic|a|c|d compares another, and
// anything else must keep the default, byte for byte.
describe('the ccboard and ccmarbles flags', () => {
  it('picks a look only for a known name', () => {
    expect(chineseCheckersBoardLookFromSearch('?ccboard=a')).toBe('a');
    expect(chineseCheckersBoardLookFromSearch('?gameSpecId=chinese-checkers&ccboard=D')).toBe('d');
    expect(chineseCheckersBoardLookFromSearch('?ccboard=classic')).toBe('classic');
    for (const search of ['', '?ccboard=', '?ccboard=e', '?ccboard=lattice', '?other=a']) {
      expect(chineseCheckersBoardLookFromSearch(search)).toBeNull();
    }
    expect(chineseCheckersMarbleStyleFromSearch('?ccmarbles=Shaded')).toBe('shaded');
    expect(chineseCheckersMarbleStyleFromSearch('?ccmarbles=flat')).toBe('flat');
    expect(chineseCheckersMarbleStyleFromSearch('?ccmarbles=glass')).toBeNull();
  });

  it('an absent or unknown value draws look b with flat marbles; classic keeps the old plate', () => {
    const board = createChineseCheckersGame().board;
    const base = { board, piecesPerSide: 15 as const, interactive: true };
    const standard = renderChineseCheckersBoardSvg(base);
    for (const search of ['', '?ccboard=z&ccmarbles=z']) {
      const look = chineseCheckersBoardLookFromSearch(search);
      const marbles = chineseCheckersMarbleStyleFromSearch(search);
      expect(renderChineseCheckersBoardSvg({ ...base, look, marbles })).toBe(standard);
    }
    expect(renderChineseCheckersBoardSvg({ ...base, look: 'b', marbles: 'flat' })).toBe(standard);
    expect(standard).toContain('cc-plate--b');
    expect(standard).not.toContain('cc-marble-');
    const classic = renderChineseCheckersBoardSvg({ ...base, look: 'classic' });
    expect(classic).not.toContain('cc-lattice');
    expect(classic).toContain('cc-wells');
    expect(renderChineseCheckersBoardSvg({ ...base, marbles: 'shaded' })).toContain(
      'fill:url(#cc-marble-red)',
    );
  });

  it("the room's CSS reserves the board's own aspect", () => {
    const css = readFileSync(resolve(__dirname, 'live-chinese-checkers.css'), 'utf8');
    const { width, height } = CHINESE_CHECKERS_VIEWBOX;
    expect(css).toContain(`--uni-board-aspect: calc(${width} / ${height});`);
    expect(css).toContain(`aspect-ratio: ${width} / ${height};`);
  });
});
