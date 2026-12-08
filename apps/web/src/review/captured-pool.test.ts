import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fillCapturedPoolWith } from './captured-pool.js';

// The ONE captured-material renderer behind banqi, jieqi, flip jungle, dark
// xiangqi and mini xiangqi. Before 2026-09-02 banqi and jieqi each carried a
// private copy that disagreed with this one on grouping (jieqi drew one glyph per
// capture) and on the unknown-identity case (only jieqi had one). Pinned here:
// owner filter, first-capture grouping order, count badge, and the null role.

type Color = 'red' | 'black';
type Role = 'chariot' | 'soldier' | 'cannon';
type Captured = { owner: Color; role: Role | null };

const glyph = (entry: { color: Color; role: Role }): string =>
  `<svg data-piece="${entry.color}-${entry.role}"></svg>`;
const hidden = (color: Color): string => `<svg data-piece="${color}-hidden"></svg>`;

function host(): HTMLDivElement {
  return document.createElement('div');
}

function pieces(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>('.review-capture-piece')];
}

describe('fillCapturedPoolWith', () => {
  it('renders nothing and clears has-captures for an empty pool', () => {
    const el = host();
    el.classList.add('has-captures'); // stale from a prior render
    fillCapturedPoolWith(el, [], 'red', glyph);
    expect(el.classList.contains('has-captures')).toBe(false);
    expect(pieces(el)).toHaveLength(0);
  });

  it('only renders pieces belonging to the named owner, through the caller renderer', () => {
    const el = host();
    const captured: Captured[] = [
      { owner: 'red', role: 'soldier' },
      { owner: 'black', role: 'cannon' },
      { owner: 'red', role: 'chariot' },
    ];
    fillCapturedPoolWith(el, captured, 'red', glyph);
    expect(el.classList.contains('has-captures')).toBe(true);
    expect(pieces(el).map((span) => span.getAttribute('aria-label'))).toEqual([
      'red soldier',
      'red chariot',
    ]);
    expect(el.querySelector('[data-piece="red-chariot"]')).not.toBeNull();
    expect(el.querySelector('[data-piece="black-cannon"]')).toBeNull();
  });

  it('stacks repeats of a role into one glyph with a count badge, in first-capture order', () => {
    const el = host();
    const captured: Captured[] = [
      { owner: 'red', role: 'soldier' },
      { owner: 'red', role: 'cannon' },
      { owner: 'red', role: 'soldier' },
      { owner: 'red', role: 'soldier' },
    ];
    fillCapturedPoolWith(el, captured, 'red', glyph);
    const glyphs = pieces(el);
    expect(glyphs.map((span) => span.getAttribute('aria-label'))).toEqual([
      'red soldier x3',
      'red cannon',
    ]);
    expect(glyphs[0]!.classList.contains('has-count')).toBe(true);
    expect(glyphs[0]!.querySelector('.captures-count-badge')?.textContent).toBe('3');
    expect(glyphs[1]!.querySelector('.captures-count-badge')).toBeNull();
  });

  it('groups unknown-identity captures and draws them through renderHidden', () => {
    const el = host();
    const captured: Captured[] = [
      { owner: 'black', role: null },
      { owner: 'black', role: 'chariot' },
      { owner: 'black', role: null },
    ];
    fillCapturedPoolWith(el, captured, 'black', glyph, hidden);
    const glyphs = pieces(el);
    expect(glyphs.map((span) => span.getAttribute('aria-label'))).toEqual([
      'black hidden piece x2',
      'black chariot',
    ]);
    expect(el.querySelectorAll('[data-piece="black-hidden"]')).toHaveLength(1);
  });

  it('shades a named piece taken face-down, as its own tile beside the plain one', () => {
    const el = host();
    fillCapturedPoolWith(
      el,
      [
        { owner: 'black', role: 'cannon', takenFaceDown: true },
        { owner: 'black', role: 'chariot' },
        { owner: 'black', role: 'cannon' },
        { owner: 'black', role: 'cannon', takenFaceDown: true },
        { owner: 'black', role: null },
      ],
      'black',
      glyph,
      hidden,
    );
    const glyphs = pieces(el);
    expect(glyphs.map((span) => span.getAttribute('aria-label'))).toEqual([
      'black cannon',
      'black cannon, captured face-down x2',
      'black chariot',
      'black hidden piece',
    ]);
    expect(glyphs.map((span) => span.classList.contains('is-taken-face-down'))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  it('skips unknown-identity captures when the caller has no hidden renderer', () => {
    // A variant with no "?" case (banqi, flip jungle) never passes renderHidden;
    // a null it is somehow handed must not throw or draw a wrong glyph.
    const el = host();
    fillCapturedPoolWith(el, [{ owner: 'red', role: null }], 'red', glyph);
    expect(pieces(el)).toHaveLength(0);
    expect(el.classList.contains('has-captures')).toBe(false);
  });
});

function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing CSS rule for ${selector}`).not.toBeNull();
  return match![1]!;
}

describe('captures-count-badge geometry and non-clipping rules', () => {
  const stylesCss = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
  const seatLabelsCss = readFileSync(resolve(__dirname, './seat-labels.css'), 'utf8');
  const reviewShellCss = readFileSync(resolve(__dirname, './review-shell.css'), 'utf8');
  const liveReviewCss = readFileSync(resolve(__dirname, '../live-review.css'), 'utf8');
  const watchRouteCss = readFileSync(resolve(__dirname, '../watch-route.css'), 'utf8');
  const banqiSeatCss = readFileSync(resolve(__dirname, '../banqi-seat-panel.css'), 'utf8');
  const dropReserveCss = readFileSync(resolve(__dirname, '../drop-reserve.css'), 'utf8');

  it('keeps the base count badge readable and tucked at the bottom-right corner', () => {
    const badge = cssRule(stylesCss, '.captures-count-badge');
    expect(badge).toContain('right: -2px;');
    expect(badge).toContain('bottom: -2px;');
    // 15px with a 1px bottom pad is the measured centring for a 10px digit
    // (styles.css); 14px leaves the digit half a pixel low.
    expect(badge).toContain('min-width: 15px;');
    expect(badge).toContain('height: 15px;');
    expect(badge).toContain('padding: 0 3px 1px;');
    expect(badge).toContain('font-size: 10px;');
    expect(badge).toContain('font-variant-numeric: tabular-nums;');
    expect(badge).toContain('line-height: 1;');
  });

  it('prevents bottom and right clipping of the 2px overhang on capture strips and rows', () => {
    const strip = cssRule(stylesCss, '.captures-strip');
    expect(strip).toContain('--capture-row-gap: 3px;');
    expect(strip).toContain('padding: 2px;');

    const row = cssRule(stylesCss, '.captures-row');
    expect(row).toContain('gap: var(--capture-row-gap, 3px);');
    expect(row).toContain('padding-right: 2px;');
    expect(row).toContain('overflow-x: clip;');
    expect(row).toContain('overflow-y: visible;');

    const replay = cssRule(stylesCss, '.replay-captures');
    expect(replay).toContain('padding: 2px;');

    const truthSide = cssRule(stylesCss, '.replay-captures-truth .captures-truth-side');
    expect(truthSide).toContain('overflow-x: clip;');
    expect(truthSide).toContain('overflow-y: visible;');
  });

  it('keeps board seat rails single-row, unclipped, and spaced for adjacent badges', () => {
    const seatMaterial = cssRule(seatLabelsCss, '.review-seat .review-seat__material');
    expect(seatMaterial).toContain('--capture-piece-size: 26px;');
    expect(seatMaterial).toContain('--capture-row-gap: 3px;');
    expect(seatMaterial).toContain('flex-wrap: nowrap;');
    expect(seatMaterial).toContain('height: 28px;');
    expect(seatMaterial).toContain('overflow: visible;');

    const railMaterial = cssRule(reviewShellCss, '.review-material-row');
    expect(railMaterial).toContain('--capture-row-gap: 3px;');

    const phoneLiveRow = cssRule(
      liveReviewCss,
      '.live-review__cluster .captures-strip-top:not(.drop-mini-reserve-strip) > .captures-row,\n  .live-review__cluster .captures-strip-bottom:not(.drop-mini-reserve-strip) > .captures-row',
    );
    expect(phoneLiveRow).toContain('padding-right: 2px;');

    const phoneWatchRow = cssRule(
      watchRouteCss,
      '.watch-game-table .captures-strip > .captures-row',
    );
    expect(phoneWatchRow).toContain('padding-right: 2px;');
  });

  it('steps phone rail badges down to the 13px floor without overriding drop pockets or overflowing phone banqi badges', () => {
    // The desktop rail takes the base badge; only the phone rail (23px discs)
    // steps down, and never below the 13px / 9.5px floor.
    const phoneBlock = liveReviewCss.slice(liveReviewCss.indexOf('@media (max-width: 799px)'));
    const phoneRailBadge = cssRule(
      phoneBlock,
      '.live-review__cluster .rail-material .captures-row .captures-count-badge',
    );
    expect(phoneRailBadge).toContain('min-width: 13px;');
    expect(phoneRailBadge).toContain('height: 13px;');
    expect(phoneRailBadge).toContain('padding: 0 2.5px;');
    expect(phoneRailBadge).toContain('font-size: 9.5px;');
    expect(
      liveReviewCss.indexOf('.rail-material .captures-row .captures-count-badge'),
    ).toBeGreaterThan(liveReviewCss.indexOf('@media (max-width: 799px)'));

    const dropBadge = cssRule(dropReserveCss, '.drop-pocket .captures-count-badge');
    expect(dropBadge).toContain('min-width: clamp(14px, calc(var(--pocket-slot) * 0.4), 19px);');
    expect(dropBadge).toContain('height: clamp(14px, calc(var(--pocket-slot) * 0.4), 19px);');

    const phoneBanqi = banqiSeatCss.slice(banqiSeatCss.indexOf('@media (max-width: 600px)'));
    expect(phoneBanqi).not.toContain('.captures-count-badge');
  });
});

describe('review seat bars', () => {
  const seatLabelsCss = readFileSync(resolve(__dirname, './seat-labels.css'), 'utf8');

  it('draws the bars only on tree-review seats, never on the live jieqi strips that share the class', () => {
    // live-jieqi-capture-strips.ts makes `.review-seat jieqi-capture-strip`
    // elements in the live room, outside any .review-board-wrap--seated.
    const bar = cssRule(seatLabelsCss, '.review-board-wrap--seated > .review-seat');
    expect(bar).toContain('background: var(--site-panel);');
    expect(bar).toContain('height: 26px;');
    expect(bar).not.toMatch(/^\s*border:/m);
    const base = cssRule(seatLabelsCss, '.review-seat');
    expect(base).not.toContain('background');
    expect(cssRule(seatLabelsCss, '.review-board-wrap--captures > .review-seat')).toContain(
      'height: 28px;',
    );
  });

  it('puts the bars flush on the board with its corners, and squares the board between them', () => {
    const top = cssRule(seatLabelsCss, '.review-board-wrap--seated > .review-seat--top');
    expect(top).toContain('bottom: 100%;');
    expect(top).toContain(
      'border-radius: var(--review-board-left-radius, 10px) var(--review-board-left-radius, 10px) 0 0;',
    );
    const bottom = cssRule(seatLabelsCss, '.review-board-wrap--seated > .review-seat--bottom');
    expect(bottom).toContain('top: 100%;');
    expect(bottom).toContain(
      'border-radius: 0 0 var(--review-board-left-radius, 10px) var(--review-board-left-radius, 10px);',
    );
    expect(seatLabelsCss).toMatch(
      /\.review-board-wrap--seated\.review-stage__slot--primary\s*>\s*:first-child\s*>\s*svg\s*\{\s*border-radius: 0;/,
    );
  });

  it('keeps the count badge inside the 28px bar and at the phone floor', () => {
    expect(
      cssRule(seatLabelsCss, '.review-board-wrap--seated > .review-seat .captures-count-badge'),
    ).toContain('bottom: 0;');
    const phone = seatLabelsCss.slice(seatLabelsCss.indexOf('@media (max-width: 600px)'));
    const phoneBadge = cssRule(
      phone,
      '.review-board-wrap--seated > .review-seat .captures-count-badge',
    );
    expect(phoneBadge).toContain('height: 13px;');
    expect(phoneBadge).toContain('font-size: 9.5px;');
  });
});
