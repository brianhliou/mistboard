import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { hasTranslation } from '../article-i18n.js';
import { loadArticleI18n, translateArticleText } from '../article-i18n-runtime.js';
import { xqVisionDemoState } from './diagrams.js';
import { articles } from '../articles-data.js';
import { ARTICLE_PICTURE_CARDS } from './article-picture-cards.js';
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
  thumbnail: (typeof ARTICLE_PICTURE_CARDS)[number]['thumbnail'],
  locale: 'en' | 'zh-Hans' | 'zh-Hant',
): string {
  if (thumbnail.kind !== 'svg') throw new Error('picture cards are svg cards');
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
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // Walk the JPEG segments to the first start-of-frame marker.
    for (let at = 2; at + 9 < bytes.length; at += 2 + view.getUint16(at + 2)) {
      const marker = bytes[at + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      }
    }
  }
  throw new Error('not a PNG, JPEG or WebP');
}

/** PNG or JPEG: the only rasters the server's feed and share-image renderer
 *  (apps/server/src/article-thumb.ts) reads; any other image is dropped from
 *  the feed PNG and fails the share image. */
function isServerRaster(bytes: Uint8Array): boolean {
  return (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') || (bytes[0] === 0xff && bytes[1] === 0xd8);
}

/** The widest index card (the featured slot), in CSS px. */
const WIDEST_CARD_PX = 400;
/** The narrowest index card (three to a row on desktop), in CSS px. */
const NARROWEST_CARD_PX = 211;

describe('article picture cards', () => {
  beforeAll(async () => {
    await loadArticleI18n('zh-Hans');
    await loadArticleI18n('zh-Hant');
  });

  it('cover fifteen articles across the article types', () => {
    expect(ARTICLE_PICTURE_CARDS).toHaveLength(15);
    expect(new Set(ARTICLE_PICTURE_CARDS.map((p) => p.slug)).size).toBe(15);
    expect(new Set(ARTICLE_PICTURE_CARDS.map((p) => p.type)).size).toBeGreaterThanOrEqual(5);
  });

  it('is each article own thumbnail', () => {
    for (const card of ARTICLE_PICTURE_CARDS) {
      const article = articles.find((a) => a.slug === card.slug);
      expect(article?.thumbnail, card.slug).toBe(card.thumbnail);
    }
  });

  for (const card of ARTICLE_PICTURE_CARDS) {
    it(`${card.slug} renders a 320x200 card with an accessible name`, () => {
      const svg = parse(render(card.thumbnail, 'en'));
      expect(svg.getAttribute('viewBox')).toBe('0 0 320 200');
      expect(svg.getAttribute('role')).toBe('img');
      expect(svg.getAttribute('aria-label')?.length).toBeGreaterThan(10);
    });

    it(`${card.slug} carries no hanzi on the English card except the river`, () => {
      const svg = parse(render(card.thumbnail, 'en'));
      for (const text of svg.querySelectorAll('text')) {
        if (text.closest('.xq-diagram-river-label, .xq-diagram-river-brand')) continue;
        expect(text.textContent ?? '').not.toMatch(HANZI);
      }
      expect(svg.getAttribute('aria-label') ?? '').not.toMatch(HANZI);
    });
  }

  it('marks every card figure as not for translation', () => {
    for (const card of ARTICLE_PICTURE_CARDS) {
      const svg = parse(render(card.thumbnail, 'en'));
      // Card words (.xq-picture-card-word) are translated in the builder.
      for (const text of svg.querySelectorAll(
        'text:not(.xq-diagram-ink):not(.xq-diagram-title):not(.xq-picture-card-word)',
      )) {
        if (text.closest('[data-photo-board]')) continue;
        expect(text.getAttribute('translate'), `${card.slug}: ${text.textContent}`).toBe('no');
      }
    }
  });

  it('labels every data card with its subject, legible on the narrowest card', () => {
    const labelled = ['ab-jchess-vs-jqe', 'flip-jungle-skill-ceiling', 'misty-memory'];
    for (const slug of labelled) {
      const card = ARTICLE_PICTURE_CARDS.find((p) => p.slug === slug)!;
      for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
        const label = parse(render(card.thumbnail, locale)).querySelector('.xq-picture-card-label');
        expect(label, `${slug} ${locale}`).not.toBeNull();
        // 12 px or more when the 320-unit card is drawn 211 px wide.
        expect(Number(label!.getAttribute('font-size')) * (NARROWEST_CARD_PX / 320)).toBeGreaterThanOrEqual(12);
      }
    }
    expect(BIG_NUMBER_LABEL_SIZE * (NARROWEST_CARD_PX / 320)).toBeGreaterThanOrEqual(12);
  });

  it('translates every card word into both zh scripts', () => {
    for (const card of ARTICLE_PICTURE_CARDS) {
      const english = [...parse(render(card.thumbnail, 'en')).querySelectorAll('.xq-picture-card-word')].map(
        (t) => t.textContent ?? '',
      );
      for (const lang of ['zh-Hans', 'zh-Hant'] as const) {
        const zh = [...parse(render(card.thumbnail, lang)).querySelectorAll('.xq-picture-card-word')].map(
          (t) => t.textContent ?? '',
        );
        expect(zh).toEqual(english.map((text) => translateArticleText(lang, text)));
        for (const text of english) expect(hasTranslation(lang, text), `${lang}: ${text}`).toBe(true);
      }
    }
  });

  it('draws no animated image', () => {
    for (const card of ARTICLE_PICTURE_CARDS) {
      for (const image of cardImages(parse(render(card.thumbnail, 'en')))) {
        const href = image.getAttribute('href')!;
        expect(isAnimatedImage(readPublic(href)), `${card.slug}: ${href}`).toBe(false);
      }
    }
  });

  it('draws only PNG or JPEG, so the feed and share images keep every picture', () => {
    for (const card of ARTICLE_PICTURE_CARDS) {
      for (const image of cardImages(parse(render(card.thumbnail, 'en')))) {
        const href = image.getAttribute('href')!;
        expect(isServerRaster(readPublic(href)), `${card.slug}: ${href}`).toBe(true);
      }
    }
    // Planted failure: the unstyled card's stills were WebPs until 2026-12-16.
    expect(isServerRaster(readPublic('/article-thumbs/unstyled-first-paint-players.webp'))).toBe(false);
  });

  it('catches the animated recordings the unstyled card used to draw', () => {
    // Planted failure: the article's own recordings are animated WebPs.
    expect(isAnimatedImage(readPublic('/article-thumbs/unstyled-first-paint-players.webp'))).toBe(true);
    expect(isAnimatedImage(readPublic('/article-thumbs/unstyled-first-paint-rules.webp'))).toBe(true);
  });

  it('draws every screenshot at or below its own pixels on the widest card', () => {
    const px = WIDEST_CARD_PX / 320;
    for (const card of ARTICLE_PICTURE_CARDS.filter((p) => p.template.startsWith('screenshot'))) {
      for (const image of cardImages(parse(render(card.thumbnail, 'en')))) {
        const href = image.getAttribute('href')!;
        const source = imageSize(readPublic(href));
        const w = Number(image.getAttribute('width'));
        const h = Number(image.getAttribute('height'));
        // A sliced image is scaled to cover its box; a zoomed one is drawn at its own width.
        const scale = (image.getAttribute('preserveAspectRatio') ?? '').endsWith('slice')
          ? Math.max(w / source.width, h / source.height)
          : w / source.width;
        expect(scale * px, `${card.slug}: ${href}`).toBeLessThanOrEqual(1);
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
