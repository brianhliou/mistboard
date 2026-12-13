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

describe('Go study thumbnails', () => {
  const thumbnail = (cells: string, files = 9) =>
    buildStudyThumbnail('go-study', 'test-thumb', 'lazy', {
      variant: 'go',
      fen: null,
      grid: { shape: 'go', files, ranks: files, cells },
    });

  it('draws 9x9 intersections, black stones black and white stones white', () => {
    const el = thumbnail(`b${'.'.repeat(39)}r${'.'.repeat(40)}`);
    expect(el?.dataset.boardShape).toBe('go');
    expect(el?.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 92 92');
    const path = el?.querySelector('.study-thumbnail__grid')?.getAttribute('d') ?? '';
    expect(path.match(/M/g)).toHaveLength(18);
    const at = (ink: string) =>
      [...el!.querySelectorAll(`.study-thumbnail__${ink}`)].map((stone) => [
        stone.getAttribute('cx'),
        stone.getAttribute('cy'),
      ]);
    expect(at('black')).toEqual([['6', '6']]);
    expect(at('white')).toEqual([['46', '46']]);
    expect(el?.querySelector('.study-thumbnail__red')).toBeNull();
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

  it('has the live board proportions, not equilateral rows', () => {
    const el = thumbnail(start);
    const [, , w, h] = (el?.querySelector('svg')?.getAttribute('viewBox') ?? '')
      .split(' ')
      .map(Number);
    // Holes span 6 spacings wide and 12 rows of CHINESE_CHECKERS_ROW_FRACTION tall
    // (about 1.29 to 1); equilateral rows would make the card about 1.6 to 1.
    expect(h / w).toBeGreaterThan(1.1);
    expect(h / w).toBeLessThan(1.35);
  });

  it('draws the diamond: ten blue at the top, ten red at the bottom, 29 empty holes', () => {
    const el = thumbnail(start);
    expect(el?.dataset.boardShape).toBe('chinese-checkers');
    const blue = [...el!.querySelectorAll('.study-thumbnail__blue')];
    const red = [...el!.querySelectorAll('.study-thumbnail__red')];
    expect(blue).toHaveLength(10);
    expect(red).toHaveLength(10);
    const holes = el?.querySelector('.study-thumbnail__hole')?.getAttribute('d') ?? '';
    expect(holes.match(/M/g)).toHaveLength(29);
    // The single top hole is centred; blue sits above red.
    const svgWidth = Number(el?.querySelector('svg')?.getAttribute('viewBox')?.split(' ')[2]);
    expect(Number(blue[0]!.getAttribute('cx'))).toBe(svgWidth / 2);
    expect(Number(blue[0]!.getAttribute('cy'))).toBeLessThan(Number(red[0]!.getAttribute('cy')));
  });

  it('refuses a grid that is not 49 holes', () => {
    for (const cells of [start.slice(1), `${start}.`]) {
      expect(thumbnail(cells)?.classList.contains('study-thumbnail--board') ?? false).toBe(false);
    }
  });
});

// Each card keeps its live board's width:height, measured from the live
// renderers' viewBoxes (2026-12-13): a card in another shape misleads at a
// glance. Chinese checkers is checked in its own block above.
describe('study cards keep the live board proportions', () => {
  const live: Array<[StudyPreviewGrid['shape'], number, number, number]> = [
    ['xiangqi', 9, 10, 552 / 612], // xiangqi-board.ts
    ['fortress', 7, 8, 516 / 588], // fortress-xiangqi-render.ts
    ['chess', 8, 8, 1], // dark-chess-render.ts
    ['jungle', 7, 9, 336 / 432], // jungle-render.ts
    ['banqi', 8, 4, 568 / 312], // live-banqi-render.ts
    ['jungle-flip', 4, 4, 1], // jungle-flip-render.ts
    ['three-kingdoms-banqi', 9, 5, 586 / 330], // three-kingdoms-banqi-diagrams.ts
    ['gomoku', 15, 15, 1], // gomoku-board.ts
    ['go', 9, 9, 1], // board-render go-board.ts
  ];
  it.each(live)('%s is within 2%% of the live board', (shape, files, ranks, ratio) => {
    const el = buildStudyThumbnail('ratio-study', 'test-thumb', 'lazy', {
      variant: shape,
      fen: null,
      grid: { shape, files, ranks, cells: '.'.repeat(files * ranks) },
    });
    const [, , w, h] = (el?.querySelector('svg')?.getAttribute('viewBox') ?? '')
      .split(' ')
      .map(Number);
    expect(Math.abs(w / h / ratio - 1)).toBeLessThan(0.02);
  });
});
