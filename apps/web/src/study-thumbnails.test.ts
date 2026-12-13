import {
  chineseCheckersViewBox,
  goBoardGeometry,
  renderChineseCheckersBoardSvg,
  renderGoBoardSvg,
} from '@mistboard/board-render';
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  createChineseCheckersGame,
  type GoColor,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { buildStudyThumbnail, type StudyPreviewGrid } from './study-thumbnails.js';

describe('Gomoku study thumbnails', () => {
  const grid = (cells: string): StudyPreviewGrid => ({
    shape: 'gomoku',
    files: 15,
    ranks: 15,
    cells,
  });
  const thumbnail = (value: StudyPreviewGrid) =>
    buildStudyThumbnail('gomoku-study', 'test-thumb', 'lazy', {
      variant: 'gomoku',
      fen: null,
      grid: value,
    });

  it('draws 15x15 intersections, with white and black stones at the stored corners', () => {
    const el = thumbnail(grid(`b${'.'.repeat(13)}r${'.'.repeat(195)}r${'.'.repeat(13)}b`));
    expect(el?.dataset.boardShape).toBe('gomoku');
    expect(el?.style.aspectRatio).toBe('152 / 152');
    expect(el?.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 152 152');
    const path = el?.querySelector('.study-thumbnail__grid')?.getAttribute('d') ?? '';
    expect(path.match(/M/g)).toHaveLength(30);
    expect(path).toContain('M6 6H146');
    expect(path).toContain('M146 6V146');
    const centers = (ink: string) =>
      [...el!.querySelectorAll(`.study-thumbnail__${ink}`)].map((stone) => [
        stone.getAttribute('cx'),
        stone.getAttribute('cy'),
      ]);
    expect(centers('black')).toEqual([
      ['6', '6'],
      ['146', '146'],
    ]);
    expect(centers('white')).toEqual([
      ['146', '6'],
      ['6', '146'],
    ]);
    expect(el?.querySelector('.study-thumbnail__red')).toBeNull();
    expect(el?.querySelector('.study-thumbnail__dark-square')).toBeNull();
  });

  it('draws an empty grid without inventing stones', () => {
    const el = thumbnail(grid('.'.repeat(225)));
    expect(el?.dataset.boardShape).toBe('gomoku');
    expect(el?.querySelectorAll('circle')).toHaveLength(0);
  });

  it('refuses invalid dimensions, incomplete grids and unknown shapes', () => {
    for (const value of [
      { ...grid('.'.repeat(225)), files: 14 },
      grid('.'.repeat(224)),
      { ...grid('.'.repeat(225)), shape: 'future-gomoku' as StudyPreviewGrid['shape'] },
    ]) {
      expect(thumbnail(value)?.classList.contains('study-thumbnail--board') ?? false).toBe(false);
    }
  });
});

/** Markup as the DOM serialises it, to compare with a card's innerHTML. */
function parsed(svg: string): string {
  const holder = document.createElement('span');
  holder.innerHTML = svg;
  return holder.innerHTML;
}

describe('Go study thumbnails', () => {
  const thumbnail = (cells: string, files = 9) =>
    buildStudyThumbnail('go-study', 'test-thumb', 'lazy', {
      variant: 'go',
      fen: null,
      grid: { shape: 'go', files, ranks: files, cells },
    });
  // Black on the top-left point (A9), White on the centre (E5).
  const cells = `b${'.'.repeat(39)}r${'.'.repeat(40)}`;

  it('is the live Go board, drawn static, black top left and white in the centre', () => {
    const el = thumbnail(cells);
    expect(el?.dataset.boardShape).toBe('go');
    const board = new Array<GoColor | null>(81).fill(null);
    board[72] = 'black';
    board[40] = 'white';
    // The renderer's own markup, so a hand-drawn copy cannot come back.
    expect(el?.innerHTML).toBe(
      parsed(renderGoBoardSvg({ size: 9, board }, { coordinates: false, includeStyle: false })),
    );
    const svg = el?.querySelector('svg');
    expect(svg?.classList.contains('go-board')).toBe(true);
    const edge = goBoardGeometry(9, false).edge;
    expect(svg?.getAttribute('viewBox')).toBe(`0 0 ${edge} ${edge}`);
    expect(el?.style.aspectRatio).toBe(`${edge} / ${edge}`);
    expect(el?.querySelector('.go-coordinate, .go-last, .go-hit')).toBeNull();
    // Its stylesheet is in the page once, however many cards draw.
    thumbnail(cells);
    expect(document.querySelectorAll('style[data-go-board-css]')).toHaveLength(1);
  });

  it('falls back to the marker for a 13x13 or 19x19 root', () => {
    const el = thumbnail('.'.repeat(169), 13);
    expect(el?.classList.contains('study-thumbnail--board') ?? false).toBe(false);
  });
});

describe('Chinese checkers study thumbnails', () => {
  const thumbnail = (cells: string) =>
    buildStudyThumbnail('cc-study', 'test-thumb', 'lazy', {
      variant: 'chinese-checkers',
      fen: null,
      grid: { shape: 'chinese-checkers', files: 7, ranks: 13, cells },
    });
  const start = `${'b'.repeat(10)}${'.'.repeat(29)}${'r'.repeat(10)}`;

  it('is the live board at the start: the renderer draws the kernel start position', () => {
    const el = thumbnail(start);
    expect(el?.dataset.boardShape).toBe('chinese-checkers');
    const state = createChineseCheckersGame();
    // The renderer's own markup for the same position, so the grid maps onto
    // the right hole ids and a hand-drawn copy cannot come back.
    expect(el?.innerHTML).toBe(
      parsed(
        renderChineseCheckersBoardSvg({
          board: state.board,
          piecesPerSide: CHINESE_CHECKERS_DEFAULT_RULES.piecesPerSide,
        }),
      ),
    );
    const svg = el?.querySelector('svg');
    expect(svg?.classList.contains('cc-board')).toBe(true);
    const { minX, minY, width, height } = chineseCheckersViewBox();
    expect(svg?.getAttribute('viewBox')).toBe(`${minX} ${minY} ${width} ${height}`);
    expect(el?.style.aspectRatio).toBe(`${width} / ${height}`);
    expect(el?.querySelectorAll('.cc-piece--red')).toHaveLength(10);
    expect(el?.querySelectorAll('.cc-piece--blue')).toHaveLength(10);
    expect(el?.querySelector('.cc-last, .cc-selected, .cc-hint, [role="button"]')).toBeNull();
  });

  it('puts the top cell on the top hole and red below blue', () => {
    const el = thumbnail(`b${'.'.repeat(47)}r`);
    const [blue] = [...el!.querySelectorAll('.cc-piece--blue')];
    const [red] = [...el!.querySelectorAll('.cc-piece--red')];
    expect(Number(blue!.getAttribute('cx'))).toBe(0);
    expect(Number(red!.getAttribute('cx'))).toBe(0);
    expect(Number(blue!.getAttribute('cy'))).toBeLessThan(Number(red!.getAttribute('cy')));
  });

  it('refuses a grid that is not 49 holes', () => {
    for (const cells of [start.slice(1), `${start}.`]) {
      expect(thumbnail(cells)?.classList.contains('study-thumbnail--board') ?? false).toBe(false);
    }
  });
});
