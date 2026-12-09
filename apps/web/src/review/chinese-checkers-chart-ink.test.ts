import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAdvantageChart } from './advantage-chart.js';
import type { PlyEval } from './game-analysis.js';

// The Chinese checkers review maps its second slot to a Blue ink (#1232), so the
// advantage chart names that area `advantage-chart__area--blue`. An SVG area with
// no fill rule paints black: Blue's lead drew as a black area in both themes until
// the review's stylesheets gave that class a fill. This pins every area class the
// chart emits for this review to a fill rule in a stylesheet the review loads.

const evals: PlyEval[] = [
  { ply: 0, cp: 0, mate: null, best: null },
  { ply: 1, cp: 120, mate: null, best: null },
  { ply: 2, cp: -180, mate: null, best: null },
];

const reviewCss = ['src/review/advantage-chart.css', 'src/live-chinese-checkers.css']
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n')
  .replace(/\s+/g, ' ');

function hasFillRule(className: string): boolean {
  const rule = new RegExp(`\\.${className} \\{[^}]*\\bfill:`);
  return rule.test(reviewCss);
}

describe('Chinese checkers advantage chart inks', () => {
  it('fills both areas, Blue included, from a stylesheet rule', () => {
    const chart = createAdvantageChart(evals, {
      onJump: () => {},
      seatColors: { red: 'red', black: 'blue' },
    });
    const areaClasses = [...chart.el.querySelectorAll('.advantage-chart__area')].map(
      (area) =>
        [...area.classList].find((name) => /^advantage-chart__area--/.test(name)) ?? '(none)',
    );
    expect(areaClasses).toEqual(['advantage-chart__area--red', 'advantage-chart__area--blue']);
    for (const className of areaClasses) expect(hasFillRule(className), className).toBe(true);
  });

  it('the check fails a class with no fill rule', () => {
    expect(hasFillRule('advantage-chart__area--green')).toBe(false);
  });
});
