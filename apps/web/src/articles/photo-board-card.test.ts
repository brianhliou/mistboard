import { describe, expect, it } from 'vitest';
import { type PhotoBoardCardSpec, photoBoardCardSvg } from './photo-board-card.js';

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
