import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { articles } from './articles-data.js';

// On a wide window the homepage strip caps the thumbnail's height, so its frame
// runs wider than 8:5 (about 2:1 at 1680px). A thumbnail drawn at 8:5 then
// letterboxes with bars at the sides unless landing.css lets it fill the width
// and crop top and bottom. The Meng Fanrui and play-xiangqi-online picture cards
// shipped outside that rule and showed the bars (2026-12-17). This checks every
// landscape drawn thumbnail against the rule's own selector list.

const css = readFileSync('src/landing.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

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
