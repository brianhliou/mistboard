import { describe, expect, it } from 'vitest';
import { formatEval, formatMistyEval } from './eval-format.js';

describe('formatEval', () => {
  it('signs a score that survives rounding', () => {
    expect(formatEval(34, null)).toBe('+0.3');
    expect(formatEval(-34, null)).toBe('-0.3');
    expect(formatEval(5, null)).toBe('+0.1');
    expect(formatEval(-6, null)).toBe('-0.1');
  });

  it('shows a score that rounds to zero as plain zero, whichever side it leans', () => {
    // Planted failure: -3 centipawns used to print "-0.0" beside a "0.0" line.
    for (const cp of [-4, -3, -1, 0, 1, 4]) expect(formatEval(cp, null)).toBe('0.0');
    expect(formatEval(-0, null)).toBe('0.0');
  });

  it('keeps mates and missing scores', () => {
    expect(formatEval(null, 3)).toBe('#3');
    expect(formatEval(null, -2)).toBe('-#2');
    expect(formatEval(null, null)).toBe('–');
    expect(formatEval(-30000, null)).toBe('-#');
  });
});

describe('formatMistyEval', () => {
  it('shows a value that rounds to zero as plain zero', () => {
    for (const cp of [-4, 0, 4]) expect(formatMistyEval(cp, null)).toBe('0.00');
    expect(formatMistyEval(-120, null)).toBe('-0.12');
    expect(formatMistyEval(120, null)).toBe('+0.12');
  });
});
