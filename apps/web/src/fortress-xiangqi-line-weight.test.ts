// The fortress board draws its grid lines through the shared xiangqi surface,
// which stamps `class="xq-live-line"` on them, but its palace diagonals come
// through unclassed and land on the board's own `.fxq-grid line` fallback. The
// two therefore have to agree on stroke-width or the four diagonals inside each
// palace render visibly heavier than every other line on the board.
//
// This shipped once: the shared-surface refactor moved the grid onto
// `.xq-live-line` (1.2) and left `.fxq-grid line` at its old 2, so the palace
// diagonals were 67% thicker in production. The values live in two different
// files, so nothing but this test ties them together.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));

function strokeWidthOf(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(source);
  if (!rule) throw new Error(`no rule for ${selector}`);
  const width = /stroke-width:\s*([^;]+);/.exec(rule[1]);
  if (!width) throw new Error(`no stroke-width in ${selector}`);
  return width[1].trim().replace(/px$/, '');
}

describe('fortress board line weights', () => {
  it('gives the palace diagonals the same stroke-width as the shared grid lines', () => {
    const renderer = readFileSync(resolve(HERE, 'fortress-xiangqi-render.ts'), 'utf8');
    const liveCss = readFileSync(resolve(HERE, 'live-xiangqi.css'), 'utf8');

    // The fallback the unclassed palace diagonals resolve through.
    const palaceFallback = strokeWidthOf(renderer, '.fxq-grid line');
    // The class the shared surface stamps on every grid line.
    const sharedGrid = strokeWidthOf(liveCss, '.xq-live-line');

    expect(palaceFallback).toBe(sharedGrid);
  });
});

// Every xiangqi-family board draws its lines at the study and article diagram's
// weight relative to the board: 1 unit on the diagram's 284-wide board. The
// board widths are margin * 2 + (files - 1) * cell in each renderer.
describe('xiangqi-family line weights', () => {
  const DIAGRAM_RATIO = 1 / 284;

  function lineWeightVar(source: string, selector: string): number {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rule = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(source);
    if (!rule) throw new Error(`no rule for ${selector}`);
    const weight = /--xq-line-weight:\s*([\d.]+);/.exec(rule[1]);
    if (!weight) throw new Error(`no --xq-line-weight in ${selector}`);
    return Number(weight[1]);
  }

  function defaultWeight(source: string, selector: string): number {
    const width = strokeWidthOf(source, selector);
    const fallback = /^var\(--xq-line-weight,\s*([\d.]+)\)$/.exec(width);
    if (!fallback) throw new Error(`${selector} does not read --xq-line-weight: ${width}`);
    return Number(fallback[1]);
  }

  it('sizes each board to 1/284 of its width, to a tenth of a unit', () => {
    const surfaceCss = readFileSync(resolve(HERE, 'xiangqi-board-surface.css'), 'utf8');
    const jieqi = readFileSync(resolve(HERE, 'live-jieqi-render.ts'), 'utf8');
    const fortress = readFileSync(resolve(HERE, 'fortress-xiangqi-render.ts'), 'utf8');
    const boards = [
      // xiangqi, fog and duck: margin 36, cell 60, nine files.
      { weight: defaultWeight(surfaceCss, '.xq-surface .xq-live-line'), width: 552 },
      // jieqi: margin 42, cell 72, nine files.
      { weight: lineWeightVar(jieqi, '.jieqi-board'), width: 660 },
      // fortress: margin 42, cell 72, seven files.
      { weight: lineWeightVar(fortress, '.fxq-board'), width: 516 },
    ];
    for (const { weight, width } of boards) {
      expect(Math.abs(weight - width * DIAGRAM_RATIO)).toBeLessThanOrEqual(0.05);
    }
  });
});
