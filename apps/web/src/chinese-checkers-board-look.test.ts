import { renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import { createChineseCheckersGame } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { chineseCheckersBoardLookFromSearch } from './chinese-checkers-board-look.js';

// The trial looks (#1232) are picked with ?ccboard=a|b|c|d; anything else must
// keep the original board, byte for byte.
describe('the ccboard flag', () => {
  it('picks a look only for a, b, c or d', () => {
    expect(chineseCheckersBoardLookFromSearch('?ccboard=a')).toBe('a');
    expect(chineseCheckersBoardLookFromSearch('?gameSpecId=chinese-checkers&ccboard=D')).toBe('d');
    for (const search of ['', '?ccboard=', '?ccboard=e', '?ccboard=lattice', '?other=a']) {
      expect(chineseCheckersBoardLookFromSearch(search)).toBeNull();
    }
  });

  it('an absent or unknown value draws the original board', () => {
    const board = createChineseCheckersGame().board;
    const base = { board, piecesPerSide: 15 as const, interactive: true };
    const original = renderChineseCheckersBoardSvg(base);
    for (const search of ['', '?ccboard=z']) {
      const look = chineseCheckersBoardLookFromSearch(search);
      expect(renderChineseCheckersBoardSvg({ ...base, look })).toBe(original);
    }
    expect(original).not.toContain('cc-lattice');
    expect(renderChineseCheckersBoardSvg({ ...base, look: 'a' })).toContain('cc-lattice');
  });
});
