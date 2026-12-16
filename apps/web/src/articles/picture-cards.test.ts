import { describe, expect, it } from 'vitest';
import { xqVisionDemoState } from './diagrams.js';
import { PICTURE_CARD_PROTOTYPES } from './picture-card-prototypes.js';
import {
  bigNumberCardSvg,
  PICTURE_PALETTES,
  portraitMosaicCardSvg,
  screenshotCollageCardSvg,
  tiltedBoardCardSvg,
} from './picture-cards.js';

function parse(svg: string): SVGSVGElement {
  const template = document.createElement('template');
  template.innerHTML = svg;
  return template.content.firstElementChild as SVGSVGElement;
}

function render(thumbnail: (typeof PICTURE_CARD_PROTOTYPES)[number]['thumbnail'], locale: 'en' | 'zh-Hans'): string {
  if (thumbnail.kind !== 'svg') throw new Error('prototypes are svg cards');
  return typeof thumbnail.svg === 'function' ? thumbnail.svg(locale) : thumbnail.svg;
}

const HANZI = /\p{Script=Han}/u;

describe('picture card prototypes', () => {
  it('cover eight articles across the article types', () => {
    expect(PICTURE_CARD_PROTOTYPES).toHaveLength(8);
    expect(new Set(PICTURE_CARD_PROTOTYPES.map((p) => p.slug)).size).toBe(8);
    expect(new Set(PICTURE_CARD_PROTOTYPES.map((p) => p.type)).size).toBeGreaterThanOrEqual(5);
  });

  for (const prototype of PICTURE_CARD_PROTOTYPES) {
    it(`${prototype.slug} renders a 320x200 card with an accessible name`, () => {
      const svg = parse(render(prototype.thumbnail, 'en'));
      expect(svg.getAttribute('viewBox')).toBe('0 0 320 200');
      expect(svg.getAttribute('role')).toBe('img');
      expect(svg.getAttribute('aria-label')?.length).toBeGreaterThan(10);
    });

    it(`${prototype.slug} carries no hanzi on the English card except the river`, () => {
      const svg = parse(render(prototype.thumbnail, 'en'));
      for (const text of svg.querySelectorAll('text')) {
        if (text.closest('.xq-diagram-river-label, .xq-diagram-river-brand')) continue;
        expect(text.textContent ?? '').not.toMatch(HANZI);
      }
      expect(svg.getAttribute('aria-label') ?? '').not.toMatch(HANZI);
    });
  }

  it('marks every card figure as not for translation', () => {
    for (const prototype of PICTURE_CARD_PROTOTYPES) {
      const svg = parse(render(prototype.thumbnail, 'en'));
      for (const text of svg.querySelectorAll('text:not(.xq-diagram-ink):not(.xq-diagram-title)')) {
        if (text.closest('[data-photo-board]')) continue;
        expect(text.getAttribute('translate'), `${prototype.slug}: ${text.textContent}`).toBe('no');
      }
    }
  });

  it('keeps the card palettes distinct', () => {
    const backgrounds = Object.values(PICTURE_PALETTES).map((p) => p.bg);
    expect(new Set(backgrounds).size).toBe(backgrounds.length);
  });
});

describe('picture card templates', () => {
  it('refuses to upscale a photo in the portrait mosaic', () => {
    expect(() =>
      portraitMosaicCardSvg({
        id: 'tiny',
        palette: PICTURE_PALETTES.navyGold,
        lead: { src: '/tiny.jpg', width: 40, height: 50 },
        others: [],
        columns: 2,
        ariaLabel: 'tiny portraits',
      }),
    ).toThrow(/smaller than/);
  });

  it('refuses to draw a screenshot larger than its source', () => {
    const shot = { src: '/shot.png', width: 100, height: 60, x: 10, y: 10, rotate: 0 };
    expect(() =>
      screenshotCollageCardSvg({
        id: 'big',
        palette: PICTURE_PALETTES.violet,
        shots: [{ ...shot, w: 200, h: 120 }],
        ariaLabel: 'shot',
      }),
    ).toThrow(/larger than/);
    expect(() =>
      screenshotCollageCardSvg({
        id: 'zoom',
        palette: PICTURE_PALETTES.violet,
        shots: [{ ...shot, w: 80, h: 50, zoom: { scale: 1.5, origin: [0, 0] } }],
        ariaLabel: 'shot',
      }),
    ).toThrow(/larger than/);
  });

  it('drops pieces outside the tilted board crop', () => {
    const svg = parse(
      tiltedBoardCardSvg({
        id: 'crop',
        palette: PICTURE_PALETTES.cobalt,
        state: xqVisionDemoState('crop', {
          a1: { color: 'red', role: 'chariot' },
          e10: { color: 'black', role: 'general' },
        }),
        crop: { files: [0, 8], ranks: [1, 5] },
        ariaLabel: 'crop',
      }),
    );
    expect(svg.querySelectorAll('.xq-diagram-piece-slot')).toHaveLength(1);
  });

  it('draws the big number and every bar segment', () => {
    const svg = parse(
      bigNumberCardSvg({
        id: 'num',
        palette: PICTURE_PALETTES.jade,
        number: '+46',
        unit: 'Elo',
        bars: {
          kind: 'stack',
          parts: [
            { value: 306, label: '306', color: '#f7d774', ink: '#1e4d44' },
            { value: 67, label: '', color: '#8fb8ad', ink: '#1e4d44' },
            { value: 227, label: '227', color: '#123', ink: '#fff' },
          ],
        },
        ariaLabel: 'match result',
      }),
    );
    const texts = [...svg.querySelectorAll('text')].map((t) => t.textContent);
    expect(texts).toEqual(expect.arrayContaining(['+46', 'Elo', '306', '227']));
  });
});
