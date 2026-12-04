// Open-seek cards draw the variant's starting position (start-position-board.ts).
// Every board there must come from the variant's own kernel, and no fog variant
// may draw one: the seek card keeps its plain tile for those.
import { renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  createChineseCheckersRoomState,
  createGomokuRoomState,
  createInitialCrazyhouseXiangqiState,
  getGomokuPlayerView,
  maybeGameSpecForId,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { gomokuBoardSvg } from './gomoku-board.js';
import { renderStartPositionSvg } from './start-position-board.js';

// Every piece glyph a xiangqi-family board draws carries this class.
const pieceCount = (svg: string): number => (svg.match(/class="xq-piece[ "]/g) ?? []).length;

describe('renderStartPositionSvg', () => {
  it('draws a board for every open or face-down variant a seek can be posted in', async () => {
    for (const id of [...CORRESPONDENCE_ELIGIBLE_SPEC_IDS, ...CORRESPONDENCE_RESTRICTED_SPEC_IDS]) {
      const spec = maybeGameSpecForId(id);
      const svg = await renderStartPositionSvg(id);
      // Fog, and the mahjong tables (a dealt hand is concealed, and there is
      // no board): the seek card keeps its plain tile.
      if (spec?.visibility === 'dark' || spec?.visibility === 'concealed-hands') {
        expect(svg, id).toBeNull();
        continue;
      }
      expect(svg, id).toMatch(/^\s*<svg/);
    }
  });

  it('starts Crazyhouse Xiangqi from its kernel, advisors and elephants in hand', async () => {
    const xiangqi = await renderStartPositionSvg('xiangqi');
    const crazyhouse = await renderStartPositionSvg('crazyhouse-xiangqi');
    const onBoard = Object.keys(createInitialCrazyhouseXiangqiState('t').board).length;
    expect(pieceCount(xiangqi!)).toBe(32);
    expect(pieceCount(crazyhouse!)).toBe(onBoard);
    expect(onBoard).toBe(24);
  });

  it('returns null for an unknown id instead of guessing a board', async () => {
    expect(await renderStartPositionSvg('not-a-variant')).toBeNull();
  });

  it('draws a static Gomoku board from the empty kernel without dealing an opening', async () => {
    const expected = gomokuBoardSvg(
      getGomokuPlayerView(createGomokuRoomState('start-gomoku'), 'black'),
      false,
    );
    for (const side of [undefined, 'first', 'second'] as const) {
      const svg = await renderStartPositionSvg('gomoku', side);
      expect(svg).toBe(expected);
      expect(svg).not.toContain('data-piece-square');
      expect(svg).not.toContain('tabindex="0"');
    }
  });

  // Chinese checkers (#1232): the kernel's full start, turned for Blue.
  it('draws Chinese checkers from its kernel, turned for the second seat', async () => {
    const state = createChineseCheckersRoomState(
      'start-chinese-checkers',
      CHINESE_CHECKERS_DEFAULT_RULES,
    );
    const drawn = (flip: boolean) =>
      renderChineseCheckersBoardSvg({
        board: state.board,
        piecesPerSide: state.rules.piecesPerSide,
        flip,
      });
    expect(await renderStartPositionSvg('chinese-checkers')).toBe(drawn(false));
    expect(await renderStartPositionSvg('chinese-checkers', 'first')).toBe(drawn(false));
    expect(await renderStartPositionSvg('chinese-checkers', 'second')).toBe(drawn(true));
    expect(drawn(true)).not.toBe(drawn(false));
  });
});
