// The homepage TV beside the hero on the desktop band. The hero (the lobby
// panel) is as tall as the band, and the band is as tall as its tallest column,
// so a TV board taller than the xiangqi board grew the band and opened blank
// space inside the hero above "All games" (Chinese checkers, 2026-12-15; Jungle
// had its own clamp since 2026-10-31). One rule now sizes every board:
// width-flush with the rail when that fits under the xiangqi board's height,
// height-flush otherwise.
//
// happy-dom does no layout, so the sizing rule is read out of landing.css and
// evaluated for each board shape the TV can show.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  boardAspectFromViewBox,
  SHOWCASE_BOARD_ASPECT_VAR,
  syncShowcaseBoardAspect,
  trackShowcaseBoardAspect,
} from './landing-tv-board-aspect.js';

const css = readFileSync('src/landing.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

type Rule = { selector: string; body: string; media: string[] };

function parseRules(source: string): Rule[] {
  const found: Rule[] = [];
  const stack: Array<{ prelude: string; start: number }> = [];
  let preludeStart = 0;
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (char === '{') {
      stack.push({ prelude: source.slice(preludeStart, at).trim(), start: at + 1 });
      preludeStart = at + 1;
    } else if (char === '}') {
      const open = stack.pop();
      if (open && !open.prelude.startsWith('@')) {
        found.push({
          selector: open.prelude.replace(/\s+/g, ' '),
          body: source.slice(open.start, at).replace(/\s+/g, ' '),
          media: stack.map((outer) => outer.prelude.replace(/\s+/g, ' ')),
        });
      }
      preludeStart = at + 1;
    } else if (char === ';') {
      preludeStart = at + 1;
    }
  }
  return found;
}

const rules = parseRules(css);
const DESKTOP = '@media (min-width: 1241px)';

// Board width over height, from each renderer's viewBox (the shapes in
// landing-replay-reserve.test.ts, upright).
const BOARD_ASPECT: Record<string, number> = {
  chess: 1,
  xiangqi: 552 / 612,
  banqi: 568 / 312,
  'three-kingdoms-banqi': 586 / 330,
  jungle: 336 / 432,
  'chinese-checkers': 312 / 381.6,
  go: 1,
};
const XIANGQI_HEIGHT_PER_WIDTH = 612 / 552;

function declaration(body: string, property: string): string | null {
  const match = body.match(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+);`));
  return match ? match[1]!.trim() : null;
}

// The desktop rule that sizes the viewer board.
function desktopSizeRule(): Rule | undefined {
  return rules.find(
    (rule) =>
      rule.selector === '.landing-board-column #landing-replay' &&
      rule.media.length === 1 &&
      rule.media[0] === DESKTOP &&
      declaration(rule.body, '--showcase-widget-size') !== null,
  );
}

// Evaluate a size expression built from 100cqw, min(), calc() and the two
// custom properties, for a rail `rail` px wide and a board of aspect `aspect`
// (null = unset, as for chess and the skeleton).
function evaluate(expression: string, rail: number, aspect: number | null, maxHeight: string) {
  const substituted = expression
    .replace(/var\(--showcase-board-max-height\)/g, `(${maxHeight})`)
    .replace(/var\(--showcase-board-aspect,\s*([\d.]+)\)/g, (_, fallback: string) =>
      String(aspect ?? Number(fallback)),
    )
    .replace(/var\(--showcase-board-aspect\)/g, String(aspect ?? Number.NaN))
    .replace(/100cqw/g, String(rail))
    .replace(/calc\(/g, '(')
    .replace(/min\(/g, 'Math.min(');
  if (!/^[\d\s.+\-*/(),Mathmin]+$/.test(substituted)) {
    throw new Error(`unexpected term in ${substituted}`);
  }
  return Function(`return ${substituted};`)() as number;
}

describe('homepage TV board on the desktop band', () => {
  it('has no per-variant size rule: one rule sizes every board', () => {
    // Jungle's own clamp (:has(.jungle-live-svg)) covered one tall board and
    // left the next one (Chinese checkers) to stretch the hero.
    const perVariant = rules.filter(
      (rule) =>
        rule.selector.includes('.landing-board-column') &&
        /:has\(/.test(rule.selector) &&
        /--showcase-widget-size|align-items/.test(rule.body),
    );
    expect(perVariant.map((rule) => rule.selector)).toEqual([]);
  });

  it('sizes the board by min(rail width, intended height x board aspect)', () => {
    const rule = desktopSizeRule();
    expect(rule).toBeDefined();
    expect(declaration(rule?.body ?? '', '--showcase-board-max-height')).toBe(
      'calc(100cqw * 612 / 552)',
    );
    const size = declaration(rule?.body ?? '', '--showcase-widget-size') ?? '';
    expect(size).toMatch(/var\(--showcase-board-aspect, 1\)/);
  });

  for (const rail of [300, 340, 380]) {
    it(`never stands a board taller than the xiangqi board on a ${rail}px rail`, () => {
      const rule = desktopSizeRule();
      const size = declaration(rule?.body ?? '', '--showcase-widget-size') ?? '';
      const maxHeight = declaration(rule?.body ?? '', '--showcase-board-max-height') ?? '';
      const intended = rail * XIANGQI_HEIGHT_PER_WIDTH;
      for (const [variant, aspect] of Object.entries(BOARD_ASPECT)) {
        const width = evaluate(size, rail, aspect, maxHeight);
        const height = width / aspect;
        // Never wider than the rail, never taller than the band's board.
        expect({ variant, over: width > rail + 0.01 || height > intended + 0.01 }).toEqual({
          variant,
          over: false,
        });
        // Width-flush whenever that fits; height-flush otherwise.
        const fitsByWidth = rail / aspect <= intended + 0.01;
        expect({ variant, flush: fitsByWidth ? width : height }).toEqual({
          variant,
          flush: fitsByWidth ? expect.closeTo(rail, 2) : expect.closeTo(intended, 2),
        });
      }
      // Chess and the skeleton carry no aspect: the square fills the rail.
      expect(evaluate(size, rail, null, maxHeight)).toBeCloseTo(rail, 2);
    });
  }

  it('leaves the stacked layouts below the desktop band alone', () => {
    const users = rules.filter((rule) => rule.body.includes('--showcase-board-aspect'));
    expect(users.length).toBeGreaterThan(0);
    for (const rule of users) expect(rule.media).toEqual([DESKTOP]);
  });
});

describe('board aspect published for the stylesheet', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('reads width over height from a viewBox', () => {
    expect(boardAspectFromViewBox('-156 -190.8 312 381.6')).toBeCloseTo(312 / 381.6, 6);
    expect(boardAspectFromViewBox('0 0 336 432')).toBeCloseTo(336 / 432, 6);
    expect(boardAspectFromViewBox('0,0,552,612')).toBeCloseTo(552 / 612, 6);
    expect(boardAspectFromViewBox(null)).toBeNull();
    expect(boardAspectFromViewBox('0 0 0 10')).toBeNull();
    expect(boardAspectFromViewBox('nonsense')).toBeNull();
  });

  it('follows the board the TV holds, and ignores seat and reserve SVGs', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const stop = trackShowcaseBoardAspect(root);
    expect(root.style.getPropertyValue(SHOWCASE_BOARD_ASPECT_VAR)).toBe('');

    root.innerHTML =
      '<div class="replay-layout-solo"><div class="showcase-seat"><svg viewBox="0 0 10 40"></svg></div>' +
      '<div class="replay-pane"><div class="board replay-board"><svg class="cc-board" viewBox="-156 -190.8 312 381.6"></svg></div></div></div>';
    await Promise.resolve();
    expect(Number(root.style.getPropertyValue(SHOWCASE_BOARD_ASPECT_VAR))).toBeCloseTo(
      312 / 381.6,
      3,
    );

    // A swap back to the skeleton (or to chess) clears it: square.
    root.innerHTML = '<div class="watch-replay-skeleton"></div>';
    await Promise.resolve();
    expect(root.style.getPropertyValue(SHOWCASE_BOARD_ASPECT_VAR)).toBe('');
    stop();
  });

  it('sets nothing for a root with no board', () => {
    const root = document.createElement('div');
    syncShowcaseBoardAspect(root);
    expect(root.getAttribute('style')).toBeNull();
  });
});
