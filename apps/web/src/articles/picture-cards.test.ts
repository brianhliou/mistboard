import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { hasTranslation } from '../article-i18n.js';
import { loadArticleI18n, translateArticleText } from '../article-i18n-runtime.js';
import { xqVisionDemoState } from './diagrams.js';
import { PICTURE_CARD_PROTOTYPES } from './picture-card-prototypes.js';
import {
  BIG_NUMBER_LABEL_SIZE,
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

function render(
  thumbnail: (typeof PICTURE_CARD_PROTOTYPES)[number]['thumbnail'],
  locale: 'en' | 'zh-Hans' | 'zh-Hant',
): string {
  if (thumbnail.kind !== 'svg') throw new Error('prototypes are svg cards');
  return typeof thumbnail.svg === 'function' ? thumbnail.svg(locale) : thumbnail.svg;
}

const HANZI = /\p{Script=Han}/u;

const PUBLIC_DIR = resolve(__dirname, '../../public');

/** Local raster files a card draws (`/article-thumbs/…`, `/player-photos/…`). */
function cardImages(svg: SVGSVGElement): SVGImageElement[] {
  return [...svg.querySelectorAll('image')].filter((image) => (image.getAttribute('href') ?? '').startsWith('/'));
}

function readPublic(href: string): Uint8Array {
  return readFileSync(resolve(PUBLIC_DIR, `.${href.split('?')[0]}`));
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

/** Chunk names of a RIFF (WebP) or PNG file, walked from the header. */
function chunkNames(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const names: string[] = [];
  if (ascii(bytes, 0, 4) === 'RIFF') {
    for (let at = 12; at + 8 <= bytes.length; ) {
      names.push(ascii(bytes, at, 4));
      const size = view.getUint32(at + 4, true);
      at += 8 + size + (size % 2);
    }
  } else {
    for (let at = 8; at + 8 <= bytes.length; ) {
      const size = view.getUint32(at);
      names.push(ascii(bytes, at + 4, 4));
      at += 12 + size;
    }
  }
  return names;
}

/** True for an animated WebP (VP8X animation flag, ANIM or ANMF chunk), an
 *  APNG (acTL chunk) or a GIF with more than one frame. A card never animates. */
function isAnimatedImage(bytes: Uint8Array): boolean {
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    if (ascii(bytes, 12, 4) === 'VP8X' && (bytes[20]! & 0x02) !== 0) return true;
    return chunkNames(bytes).some((name) => name === 'ANIM' || name === 'ANMF');
  }
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return chunkNames(bytes).includes('acTL');
  if (ascii(bytes, 0, 3) === 'GIF') {
    // Each frame of an animated GIF carries a graphic control extension.
    let controls = 0;
    for (let i = 0; i + 2 < bytes.length; i++) if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) controls++;
    return controls > 1;
  }
  return false;
}

/** Pixel size of a PNG or a still WebP, from its header. */
function imageSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return { width: view.getUint32(16), height: view.getUint32(20) };
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    const chunk = ascii(bytes, 12, 4);
    const u24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
    if (chunk === 'VP8X') return { width: u24(24) + 1, height: u24(27) + 1 };
    if (chunk === 'VP8 ') return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  throw new Error('not a PNG or WebP');
}

/** The widest index card (the featured slot), in CSS px. */
const WIDEST_CARD_PX = 400;
/** The narrowest index card (three to a row on desktop), in CSS px. */
const NARROWEST_CARD_PX = 211;

describe('picture card prototypes', () => {
  beforeAll(async () => {
    await loadArticleI18n('zh-Hans');
    await loadArticleI18n('zh-Hant');
  });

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
      // Card words (.xq-picture-card-word) are translated in the builder.
      for (const text of svg.querySelectorAll(
        'text:not(.xq-diagram-ink):not(.xq-diagram-title):not(.xq-picture-card-word)',
      )) {
        if (text.closest('[data-photo-board]')) continue;
        expect(text.getAttribute('translate'), `${prototype.slug}: ${text.textContent}`).toBe('no');
      }
    }
  });

  it('labels every data card with its subject, legible on the narrowest card', () => {
    const labelled = ['ab-jchess-vs-jqe', 'flip-jungle-skill-ceiling', 'misty-memory'];
    for (const slug of labelled) {
      const prototype = PICTURE_CARD_PROTOTYPES.find((p) => p.slug === slug)!;
      for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
        const label = parse(render(prototype.thumbnail, locale)).querySelector('.xq-picture-card-label');
        expect(label, `${slug} ${locale}`).not.toBeNull();
        // 12 px or more when the 320-unit card is drawn 211 px wide.
        expect(Number(label!.getAttribute('font-size')) * (NARROWEST_CARD_PX / 320)).toBeGreaterThanOrEqual(12);
      }
    }
    expect(BIG_NUMBER_LABEL_SIZE * (NARROWEST_CARD_PX / 320)).toBeGreaterThanOrEqual(12);
  });

  it('translates every card word into both zh scripts', () => {
    for (const prototype of PICTURE_CARD_PROTOTYPES) {
      const english = [...parse(render(prototype.thumbnail, 'en')).querySelectorAll('.xq-picture-card-word')].map(
        (t) => t.textContent ?? '',
      );
      for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
        const zh = [...parse(render(prototype.thumbnail, lang)).querySelectorAll('.xq-picture-card-word')].map(
          (t) => t.textContent ?? '',
        );
        expect(zh).toEqual(english.map((text) => translateArticleText(lang, text)));
        for (const text of english) expect(hasTranslation(lang, text), `${lang}: ${text}`).toBe(true);
      }
    }
  });

  it('draws no animated image', () => {
    for (const prototype of PICTURE_CARD_PROTOTYPES) {
      for (const image of cardImages(parse(render(prototype.thumbnail, 'en')))) {
        const href = image.getAttribute('href')!;
        expect(isAnimatedImage(readPublic(href)), `${prototype.slug}: ${href}`).toBe(false);
      }
    }
  });

  it('catches the animated recordings the unstyled card used to draw', () => {
    // Planted failure: the article's own recordings are animated WebPs.
    expect(isAnimatedImage(readPublic('/article-thumbs/unstyled-first-paint-players.webp'))).toBe(true);
    expect(isAnimatedImage(readPublic('/article-thumbs/unstyled-first-paint-rules.webp'))).toBe(true);
  });

  it('draws every screenshot at or below its own pixels on the widest card', () => {
    const px = WIDEST_CARD_PX / 320;
    for (const prototype of PICTURE_CARD_PROTOTYPES.filter((p) => p.template.startsWith('screenshot'))) {
      for (const image of cardImages(parse(render(prototype.thumbnail, 'en')))) {
        const href = image.getAttribute('href')!;
        const source = imageSize(readPublic(href));
        const w = Number(image.getAttribute('width'));
        const h = Number(image.getAttribute('height'));
        // A sliced image is scaled to cover its box; a zoomed one is drawn at its own width.
        const scale = (image.getAttribute('preserveAspectRatio') ?? '').endsWith('slice')
          ? Math.max(w / source.width, h / source.height)
          : w / source.width;
        expect(scale * px, `${prototype.slug}: ${href}`).toBeLessThanOrEqual(1);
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
    const texts = [...svg.querySelectorAll('text, tspan')].map((t) => t.childNodes[0]?.textContent);
    expect(texts).toEqual(expect.arrayContaining(['+46', 'Elo', '306', '227']));
  });
});
