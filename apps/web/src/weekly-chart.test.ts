import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWeeklyChart, fittedGeometry, xTickEvery } from './weekly-chart.js';

// 26 Monday weeks, oldest first, like the public /stats chart.
const weeks = Array.from({ length: 26 }, (_, i) =>
  new Date(Date.UTC(2026, 5, 1) + i * 7 * 86_400_000).toISOString().slice(0, 10),
);
const series = [{ key: 'games', label: 'Games', values: weeks.map((_, i) => i * 3) }];

// A ResizeObserver that reports the plot box at a chosen width as soon as it
// is observed, which is what the browser does on the first layout.
function stubPlotWidth(width: number): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      observe(): void {
        this.callback();
      }
      disconnect(): void {}
    },
  );
}

function chart(fitNarrow: boolean): HTMLElement {
  return buildWeeklyChart({
    weeks,
    series,
    ariaLabel: 'Games per week',
    partialLast: false,
    locale: 'en',
    table: false,
    fitNarrow,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('weekly chart at phone width', () => {
  it('draws a fitted chart one unit per pixel, so its 12px labels stay 12px', () => {
    stubPlotWidth(298);
    const figure = chart(true);
    const svg = figure.querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 298 180');
    expect(figure.classList.contains('weekly-chart-fitted')).toBe(true);
    // Four labels fit 238px of plot; the desktop rule would draw seven.
    expect(figure.querySelectorAll('.weekly-chart-x-axis text')).toHaveLength(4);
    expect(figure.querySelector('.weekly-chart-x-axis text:last-child')?.textContent).toBe(
      'Nov 23',
    );
  });

  it('keeps the scaled 720 drawing without fitNarrow (admin /metrics)', () => {
    stubPlotWidth(298);
    const figure = chart(false);
    expect(figure.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 720 260');
    expect(figure.classList.contains('weekly-chart-fitted')).toBe(false);
    expect(figure.querySelectorAll('.weekly-chart-x-axis text')).toHaveLength(7);
  });

  it('keeps the desktop drawing at 720px and wider', () => {
    stubPlotWidth(832);
    const figure = chart(true);
    expect(figure.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 720 260');
    expect(figure.classList.contains('weekly-chart-fitted')).toBe(false);
  });

  it('thins ticks only when a fitted plot needs it', () => {
    expect(xTickEvery(26)).toBe(4);
    expect(xTickEvery(26, fittedGeometry(298))).toBe(7);
    expect(xTickEvery(26, fittedGeometry(700))).toBe(4);
    expect(xTickEvery(5, fittedGeometry(298))).toBe(1);
  });

  it('starts a fitted plot just under the legend, with room for its top label', () => {
    // A 12px y label's digits reach about 6px above its gridline; more than
    // that is blank space above the plot on a phone (was 12).
    const g = fittedGeometry(298);
    expect(g.yMin).toBeGreaterThanOrEqual(6);
    expect(g.yMin).toBeLessThanOrEqual(8);
  });
});
