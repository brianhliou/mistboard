import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { articles } from './articles-data.js';

// A frame even a pixel off 8:5 letterboxes a thumbnail drawn at 8:5 with bars
// at the sides unless landing.css lets it fill the width and crop top and
// bottom. The Meng Fanrui and play-xiangqi-online picture cards shipped outside
// that rule and showed the bars (2026-12-17). The first block checks every
// landscape drawn thumbnail against the rule's own selector list. The second
// keeps the desktop frame at 8:5: rows locked to the puzzle's height cropped
// every picture on wide windows, so the rows grow instead.

const css = stripComments(readFileSync('src/landing.css', 'utf8'));

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

function desktopBlock(source: string): string {
  const start = source.indexOf('@media (min-width: 1241px)');
  if (start < 0) throw new Error('landing.css lost the desktop block');
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unbalanced desktop block');
}

function desktopRules(source: string): { selector: string; body: string }[] {
  return [...desktopBlock(source).matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: (selector ?? '').replace(/\s+/g, ' ').trim(),
    body: body ?? '',
  }));
}

// What would take a desktop thumbnail off 8:5: a height or ratio set on the
// frame, or an article row or its track held at a fixed height.
function frameProblems(source: string): string[] {
  const problems: string[] = [];
  for (const { selector, body } of desktopRules(source)) {
    if (!selector.includes('.landing-articles-row')) continue;
    if (
      /\.landing-article-card-thumb$/.test(selector) &&
      /(^|[;\s])(height|aspect-ratio)\s*:/.test(body)
    ) {
      problems.push(`frame sized: ${selector}`);
    }
    if (
      /(\.landing-articles-row|\.landing-carousel-track)$/.test(selector) &&
      /(^|[;\s])height\s*:/.test(body)
    ) {
      problems.push(`row height locked: ${selector}`);
    }
  }
  return problems;
}

function desktopRule(selectorEnd: string): string {
  const rule = desktopRules(css).find(
    ({ selector }) => selector.includes('.landing-articles-row') && selector.endsWith(selectorEnd),
  );
  if (!rule) throw new Error(`landing.css lost the desktop ${selectorEnd} rule`);
  return rule.body;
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

describe('homepage article thumbnails fill their frame without side bars', () => {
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

describe('desktop article rows keep every thumbnail at 8:5', () => {
  it('leaves the frame to the base rule: full card width at 8:5', () => {
    expect(css).toMatch(
      /\n\.landing-article-card-thumb\s*\{[^}]*width:\s*100%;[^}]*aspect-ratio:\s*8 \/ 5;/,
    );
    expect(frameProblems(css)).toEqual([]);
  });

  it('keeps the puzzle height as a floor the rows grow past', () => {
    expect(desktopRule('.landing-carousel-track')).toMatch(
      /min-height:\s*var\(--landing-article-card-height\)/,
    );
  });

  it('gives every title two lines of room, so both rows grow alike', () => {
    expect(desktopRule('.landing-article-card-title')).toMatch(
      /min-height:\s*calc\(2 \* var\(--landing-article-title-size\) \* var\(--landing-article-title-leading\)\)/,
    );
  });

  // Planted failure: the rows as they shipped before 2026-12-17, locked to the
  // board's height with the frame capped inside them.
  it('flags rows locked to the board with a capped frame', () => {
    const locked = `@media (min-width: 1241px) {
      .landing-demo .landing-articles-row { height: var(--landing-article-card-height); }
      .landing-demo .landing-articles-row .landing-carousel-track { height: 100%; }
      .landing-demo .landing-articles-row .landing-article-card-thumb {
        height: var(--landing-article-thumb-height);
        aspect-ratio: auto;
      }
    }`;
    expect(frameProblems(locked)).toHaveLength(3);
  });
});
