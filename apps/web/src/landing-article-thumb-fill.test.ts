import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { articles } from './articles-data.js';

// Where the homepage strip caps the thumbnail's height, its frame runs wider
// than 8:5, and a thumbnail drawn at 8:5 letterboxes with bars at the sides
// unless landing.css lets it fill the width and crop top and bottom. The Meng
// Fanrui and play-xiangqi-online picture cards shipped outside that rule and
// showed the bars (2026-12-17). The first block checks every landscape drawn
// thumbnail against the rule's own selector list. The cap no longer bites on
// desktop since wide rows show four cards (second block), so the fill rule is
// the fallback if it ever does again.

const css = readFileSync('src/landing.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function num(pattern: RegExp, source = css): number[] {
  const match = pattern.exec(source);
  if (!match) throw new Error(`landing.css lost ${pattern}`);
  return match.slice(1).map(Number);
}

function desktopBlock(): string {
  const start = css.indexOf('@media (min-width: 1241px)');
  if (start < 0) throw new Error('landing.css lost the desktop block');
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error('unbalanced desktop block');
}

// Desktop band 2 geometry, read from landing.css: the card height comes from
// the puzzle board beside the rows, and the thumbnail is capped where the strip
// under it would drop below two title lines plus 32px.
function bandGeometry() {
  const desktop = desktopBlock();
  const [rail] = num(/--landing-rail-width:\s*(\d+)px/);
  const [boardNum, boardDen] = num(
    /--landing-puzzle-board-height:\s*calc\(var\(--landing-rail-width\)\s*\*\s*(\d+)\s*\/\s*(\d+)\)/,
    desktop,
  );
  const [colGapMin, colGapMax] = num(
    /--landing-col-gap:\s*clamp\((\d+)px,\s*[\d.]+vw,\s*(\d+)px\)/,
  );
  const [pageMax] = num(/--landing-col-gap:[^;]+;[\s\S]*?max-width:\s*(\d+)px/);
  const [labelExtra] = num(
    /--landing-label-gutter:\s*calc\(var\(--landing-row-gap\)\s*\+\s*(\d+)px\)/,
  );
  const [titleSize] = num(/--landing-article-title-size:\s*(\d+)px/);
  const [leading] = num(/--landing-article-title-leading:\s*([\d.]+)/);
  const [reserve] = num(/var\(--landing-article-title-leading\)\s*-\s*(\d+)px/, desktop);
  const [, carouselGapMax] = num(
    /--landing-carousel-gap:\s*clamp\((\d+)px,\s*[\d.]+vw,\s*(\d+)px\)/,
  );
  const board = (rail * boardNum) / boardDen;
  const cap = (colGap: number) =>
    (board - (colGap + labelExtra)) / 2 - 2 * titleSize * leading - reserve;
  return {
    capLow: cap(colGapMax),
    capHigh: cap(colGapMin),
    gap: carouselGapMax,
    widestRow: pageMax - 2 * rail - 2 * colGapMax,
  };
}

function fourCardThreshold(): number {
  const [threshold] = num(/@container landing-article-band \(min-width:\s*(\d+)px\)/);
  return threshold;
}

// Thumbnail height a row of `cards` cards would want at 8:5.
function wantedThumb(row: number, cards: number, gap: number): number {
  return (((row - (cards - 1) * gap) / cards) * 5) / 8;
}

// True when three cards on a row just under `threshold` would be cut by more
// than a pixel: the switch to four comes too late.
function threeCardsCrop(threshold: number): boolean {
  const g = bandGeometry();
  return wantedThumb(threshold, 3, g.gap) > g.capHigh + 1;
}

function fillSelector(): string {
  const match = /\.articles-index-card-thumb\s*>\s*:is\(([\s\S]*?)\)\s*\{\s*flex:\s*none;/.exec(
    css,
  );
  if (!match?.[1]) throw new Error('landing.css lost the thumbnail fill rule');
  return match[1].replace(/\s+/g, ' ').trim();
}

function rootSvg(markup: string): SVGSVGElement | null {
  const doc = new DOMParser().parseFromString(markup, 'text/html');
  return doc.body.querySelector('svg');
}

describe('homepage article thumbnails fill a frame wider than 8:5', () => {
  it('lets every landscape drawn card fill the width', () => {
    const selector = fillSelector();
    const letterboxed: string[] = [];
    let landscape = 0;
    for (const article of articles) {
      if (article.status !== 'published' || article.sourceLang) continue;
      const thumb = article.thumbnail;
      if (thumb?.kind !== 'svg') continue;
      const svg = rootSvg(typeof thumb.svg === 'function' ? thumb.svg('en') : thumb.svg);
      const [, , width, height] = (svg?.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
      if (!svg || !width || !height || width / height < 1.5) continue;
      landscape += 1;
      if (!svg.matches(selector)) letterboxed.push(article.slug);
    }
    expect(landscape).toBeGreaterThan(5);
    // Board diagrams cropped to a landscape window keep the bars for now: a
    // fill would cut the pieces on their top and bottom rows (2026-12-17). A
    // new entry here is a card to put on the list or a crop to rethink.
    expect(letterboxed.sort()).toEqual(
      [
        'anti-xiangqi',
        'atomic-xiangqi',
        'atomic-xiangqi-build',
        'banqi',
        'banqi-chariot-endgame',
        'banqi-perpetual-chase',
        'banqi-statistics',
        'benedict-xiangqi',
        'duck-xiangqi',
        'duck-xiangqi-strategy',
        'horde-xiangqi',
        'jieqi-puzzle-search',
        'mistybanqi',
        'riverbank-cannon',
        'xiangqi-endgames',
      ].sort(),
    );
  });

  // Planted failure: a picture card outside the list must be caught.
  it('does not match an 8:5 article diagram that is not on the list', () => {
    const svg = rootSvg('<svg class="xq-article-svg" viewBox="0 0 320 200"></svg>');
    expect(svg?.matches(fillSelector())).toBe(false);
  });
});

// Three cards per row outgrew the capped height from about 1300px wide and
// cropped every picture (2026-12-17), so a wide row shows four.
describe('desktop article rows keep every thumbnail at 8:5', () => {
  it('switches to four cards before three would be cropped', () => {
    expect(threeCardsCrop(fourCardThreshold())).toBe(false);
  });

  it('keeps four cards under the cap up to the widest row', () => {
    const g = bandGeometry();
    expect(g.widestRow).toBeGreaterThan(fourCardThreshold());
    expect(wantedThumb(g.widestRow, 4, g.gap)).toBeLessThanOrEqual(g.capLow);
  });

  it('lays the four-card row out as four cards', () => {
    expect(css).toMatch(
      /@container landing-article-band[^{]*\{[^{]*\.landing-article-card\s*\{[^}]*flex-basis:\s*calc\(\(100% - 3 \* var\(--landing-carousel-gap\)\) \/ 4\)/,
    );
    expect(desktopBlock()).toMatch(/container:\s*landing-article-band\s*\/\s*inline-size/);
  });

  // Planted failure: a switch that comes 60px too late must be caught.
  it('flags a four-card switch set too wide', () => {
    expect(threeCardsCrop(fourCardThreshold() + 60)).toBe(true);
  });
});
