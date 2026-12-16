import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyStandardXiangqiMove, parseStandardXiangqiFen, type XiangqiSquare } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { boardLastMoveBand, boardLastMovePiece } from '../board-lastmove.js';
import { activeXiangqiPieceSet, xqPieceDrawSize, xqPieceSize } from './diagrams.js';
import {
  PHOTO_BOARD_GRADE_COLORS,
  PHOTO_BOARD_LASTMOVE_PAINT,
  type PhotoBoardCardSpec,
  photoBoardCardSvg,
  SITE_GLYPH,
} from './photo-board-card.js';
import { MENG_FANRUI_2026_TITLE_CARD } from './article-picture-cards.js';
import { tokenPieceSize } from '../board-metrics.js';

const SPEC: PhotoBoardCardSpec = {
  id: 'test',
  photo: { src: '/player-photos/liu-dahua.jpg', width: 287, height: 329 },
  fen: '3akab2/9/PR3P3/8p/9/6Cn1/5r3/2C1B4/4A4/2BAK3c b - - 0 39',
  played: { from: 'f4', to: 'f5' },
  held: { from: 'f4', to: 'g4' },
  palette: 'paper',
  ariaLabel: 'test card',
};

function parse(svg: string): SVGSVGElement {
  const template = document.createElement('template');
  template.innerHTML = svg;
  return template.content.firstElementChild as SVGSVGElement;
}

describe('photoBoardCardSvg', () => {
  it('prints no text over the card: the photo credit lives on the article page', () => {
    for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
      expect(parse(photoBoardCardSvg(SPEC, locale)).querySelectorAll(':scope > text, :scope > g > text')).toHaveLength(0);
    }
  });

  it('gives the board the full card height', () => {
    const board = parse(photoBoardCardSvg(SPEC)).querySelector(':scope > svg')!;
    expect(Number(board.getAttribute('y'))).toBe(0);
    expect(Number(board.getAttribute('height'))).toBe(200);
  });

  it('places the photo at no more than its own size', () => {
    const image = parse(photoBoardCardSvg(SPEC)).querySelector('image')!;
    expect(Number(image.getAttribute('width'))).toBeLessThanOrEqual(287);
    expect(Number(image.getAttribute('height'))).toBeLessThanOrEqual(329);
  });

  it('a crop drops the pieces outside its window', () => {
    const whole = parse(photoBoardCardSvg(SPEC)).querySelectorAll('.xq-photo-board-card svg image').length;
    const cropped = parse(
      photoBoardCardSvg({ ...SPEC, crop: { files: [2, 7], ranks: [1, 7] } }),
    ).querySelectorAll('.xq-photo-board-card svg image').length;
    // 22 pieces on the board; the window c1-h7 holds 10 of them.
    expect(whole).toBeGreaterThan(cropped);
    expect(photoBoardCardSvg({ ...SPEC, crop: { files: [2, 7], ranks: [1, 7] } })).not.toContain('black-general');
  });

  it('refuses a board window that leaves no room for the photo', () => {
    expect(() => photoBoardCardSvg({ ...SPEC, crop: { files: [0, 8], ranks: [1, 4] } })).toThrow(/for the photo/);
  });

  it('refuses a bad FEN', () => {
    expect(() => photoBoardCardSvg({ ...SPEC, fen: '9/9 b' })).toThrow(/photoBoardCardSvg\(test\)/);
  });
});

// Meng Fanrui's 38th in the 2026 semifinal, game 2: the chariot takes the
// advisor with check, e10-e9.
const MENG_BEFORE = '4RC3/3ka1c2/4n1N2/6r1p/4p4/9/4P2cP/4B4/9/3AKAB2 w - - 0 38';
const MENG_AFTER = '5C3/3kR1c2/4n1N2/6r1p/4p4/9/4P2cP/4B4/9/3AKAB2 b - - 0 38';
const MENG_MOVE = { from: 'e10', to: 'e9' } as const satisfies { from: XiangqiSquare; to: XiangqiSquare };

const LAST_MOVE_SPEC: PhotoBoardCardSpec = {
  id: 'last-move-test',
  photo: { src: '/player-photos/liu-dahua.jpg', width: 287, height: 329 },
  fen: MENG_AFTER,
  lastMove: MENG_MOVE,
  grade: '!',
  palette: 'crimson',
  ariaLabel: 'test card',
};

function slotCentre(slot: Element): { x: number; y: number } {
  return { x: Number(slot.getAttribute('data-piece-cx')), y: Number(slot.getAttribute('data-piece-cy')) };
}

describe('photoBoardCardSvg, last move and grade', () => {
  it('the Meng card is the position after his move, Black to move', () => {
    const before = parseStandardXiangqiFen(MENG_BEFORE, 'meng-before');
    if (!before.ok) throw new Error(before.error);
    const after = applyStandardXiangqiMove(before.state, MENG_MOVE);
    expect(after).not.toBe(before.state);
    const expected = Object.entries(after.board)
      .filter(([, piece]) => piece)
      .map(([square]) => square)
      .sort();
    const meng = MENG_FANRUI_2026_TITLE_CARD;
    if (meng.thumbnail.kind !== 'svg') throw new Error('svg card');
    const card = parse(typeof meng.thumbnail.svg === 'string' ? meng.thumbnail.svg : meng.thumbnail.svg('en'));
    const drawn = [...card.querySelectorAll('[data-piece-square]')].map((s) => s.getAttribute('data-piece-square')).sort();
    expect(drawn).toEqual(expected);
    expect(card.querySelector('[data-piece-square="e10"]')).toBeNull();
    expect(card.querySelector('[data-piece-square="e9"]')!.innerHTML).toMatch(/chariot/);
    expect(card.querySelector('[data-piece-square="e9"]')!.innerHTML).toMatch(/red/);
    expect(card.querySelector('[data-grade="!"]')).not.toBeNull();
    expect(MENG_AFTER.split(' ')[1]).toBe('b');
  });

  it('marks the move with the site last-move marks, under the pieces', () => {
    const card = parse(photoBoardCardSvg(LAST_MOVE_SPEC));
    const from = card.querySelector('[data-lastmove="from"]')!;
    const to = card.querySelector('[data-lastmove="to"]')!;
    const e9 = slotCentre(card.querySelector('[data-piece-square="e9"]')!);
    expect(Number(to.getAttribute('cx'))).toBeCloseTo(e9.x);
    expect(Number(to.getAttribute('cy'))).toBeCloseTo(e9.y);
    // e10 is one point above e9 from Red's side.
    expect(Number(from.getAttribute('cx'))).toBeCloseTo(e9.x);
    expect(Number(from.getAttribute('cy'))).toBeLessThan(e9.y);
    // The band hugs the drawn piece: its inner edge on the disc's outer edge.
    const band = boardLastMoveBand(boardLastMovePiece(xqPieceDrawSize(), activeXiangqiPieceSet));
    expect(Number(to.getAttribute('r'))).toBe(band.r);
    expect(to.getAttribute('stroke')).toBe(PHOTO_BOARD_LASTMOVE_PAINT.band);
    expect(from.getAttribute('fill')).toBe(PHOTO_BOARD_LASTMOVE_PAINT.originFill);
    // Under the pieces: both marks come before the first piece in the markup.
    const firstPiece = card.querySelector('[data-piece-square]')!;
    for (const mark of [from, to]) {
      expect(mark.compareDocumentPosition(firstPiece) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // No stylesheet class: the card paints the same where the site CSS is absent.
    expect(card.querySelector('[class*="lastmove"]')).toBeNull();
  });

  it('draws the review board glyph badge at the card scale, fixed at the upper right', () => {
    const card = parse(photoBoardCardSvg(LAST_MOVE_SPEC));
    const badge = card.querySelector('[data-grade="!"]')!;
    expect(badge.getAttribute('data-grade-square')).toBe('e9');
    const disc = badge.querySelector('circle')!;
    expect(disc.getAttribute('fill')).toBe('#00ad40');
    expect(badge.querySelector('text')!.textContent).toBe('!');
    expect(badge.querySelector('text')!.getAttribute('fill')).toBe('#fff');
    // The site's numbers times the card's piece radius over the site's.
    const k = xqPieceSize() / 2 / SITE_GLYPH.pieceRadius;
    expect(Number(disc.getAttribute('r'))).toBeCloseTo(SITE_GLYPH.radius * k, 2);
    expect(Number(disc.getAttribute('stroke-width'))).toBeCloseTo(SITE_GLYPH.strokeWidth * k, 2);
    expect(Number(badge.querySelector('text')!.getAttribute('font-size'))).toBeCloseTo(SITE_GLYPH.fontSize * k, 2);
    // Centre at the fixed offset up and to the right of the point, as on the site,
    // even with the cannon on f10 beside it.
    const e9 = slotCentre(card.querySelector('[data-piece-square="e9"]')!);
    expect(Number(disc.getAttribute('cx')) - e9.x).toBeCloseTo(SITE_GLYPH.offset * k, 2);
    expect(e9.y - Number(disc.getAttribute('cy'))).toBeCloseTo(SITE_GLYPH.offset * k, 2);
    // Drawn over the pieces.
    const lastPiece = [...card.querySelectorAll('[data-piece-square]')].at(-1)!;
    expect(lastPiece.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the site glyph numbers', () => {
    const board = readFileSync(resolve(__dirname, '../xiangqi-board.ts'), 'utf-8');
    expect(board).toContain(`const GLYPH_RADIUS = ${SITE_GLYPH.radius};`);
    expect(board).toContain(`const GLYPH_OFFSET = ${SITE_GLYPH.offset};`);
    expect(board).toContain(`const GLYPH_FONT_SIZE = ${SITE_GLYPH.fontSize};`);
    expect(board).toContain('const CELL = 60;');
    expect(tokenPieceSize(60) / 2).toBe(SITE_GLYPH.pieceRadius);
    const glyphCss = readFileSync(resolve(__dirname, '../board-glyph-marker.css'), 'utf-8');
    expect(glyphCss).toMatch(new RegExp(`\\.xq-marker__disc \\{\\s*stroke: #fff;\\s*stroke-width: ${SITE_GLYPH.strokeWidth};`));
  });

  it('draws no arrow or ring in this mode', () => {
    const svg = photoBoardCardSvg(LAST_MOVE_SPEC);
    expect(svg).not.toContain('#d62a2a');
    expect(svg).not.toContain('#23784f');
    expect(parse(svg).querySelector('.xq-photo-board-card svg path[d^="M"][fill="#d62a2a"]')).toBeNull();
    // The arrow mode is still there for any card that asks for it.
    expect(photoBoardCardSvg(SPEC)).toContain('#d62a2a');
  });

  it('refuses a last move on the position before it, and a grade without a move', () => {
    expect(() => photoBoardCardSvg({ ...LAST_MOVE_SPEC, fen: MENG_BEFORE })).toThrow(/position after it/);
    expect(() => photoBoardCardSvg({ ...LAST_MOVE_SPEC, lastMove: undefined })).toThrow(/needs its lastMove/);
  });

  it('paints with the site stylesheets values', () => {
    const glyphCss = readFileSync(resolve(__dirname, '../board-glyph-marker.css'), 'utf-8');
    const classes: Record<string, string> = {
      '!!': 'brilliant',
      '!': 'good',
      '!?': 'speculative',
      '?!': 'inaccuracy',
      '?': 'mistake',
      '??': 'blunder',
    };
    for (const [grade, color] of Object.entries(PHOTO_BOARD_GRADE_COLORS)) {
      const rule = new RegExp(`\\.xq-marker--${classes[grade]} \\.xq-marker__disc \\{\\s*fill: ([^;]+);`);
      expect(glyphCss.match(rule)?.[1], grade).toBe(color);
    }
    const lastMoveCss = readFileSync(resolve(__dirname, '../board-lastmove.css'), 'utf-8');
    const from = lastMoveCss.slice(lastMoveCss.indexOf('.xq-live-lastmove-cell.xq-live-lastmove-from {'));
    expect(from).toContain(`fill: ${PHOTO_BOARD_LASTMOVE_PAINT.originFill};`);
    expect(from).toContain(`stroke: ${PHOTO_BOARD_LASTMOVE_PAINT.originStroke};`);
    expect(from).toContain(`var(--board-lastmove-origin-stroke, ${PHOTO_BOARD_LASTMOVE_PAINT.originStrokeWidth})`);
    expect(lastMoveCss).toMatch(new RegExp(`:root \\{\\s*--board-lastmove-band: ${PHOTO_BOARD_LASTMOVE_PAINT.band};`));
  });
});
