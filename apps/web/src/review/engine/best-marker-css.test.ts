import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bestMoveMarkerWithParser } from './engine-arrows.js';

// The xiangqi board draws a circle marker with `fill="none"` and no stroke of its
// own (xiangqi-board.ts), so a best-move ring (a drop, the Duck Xiangqi duck's
// point) is visible only if a stylesheet colours its class. Duck review shipped
// a ring that was in the DOM and invisible until this rule existed.
describe('best-move ring styling on the xiangqi board', () => {
  it('a best-move ring carries the class the stylesheet colours', () => {
    const [marker] = bestMoveMarkerWithParser<'c3'>('c3', () => ({ to: 'c3' }));
    expect(marker?.className).toBe('engine-marker--best');
  });

  it('live-xiangqi.css gives that class a stroke', () => {
    const css = readFileSync('src/live-xiangqi.css', 'utf8');
    const rule = css.match(/\.xq-marker\.engine-marker--best\s*\{([^}]*)\}/);
    expect(rule, 'no .xq-marker.engine-marker--best rule').not.toBeNull();
    expect(rule?.[1]).toMatch(/stroke:\s*#[0-9a-f]{6}/i);
  });
});
