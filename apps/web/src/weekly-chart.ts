// Weekly multi-series line chart for the admin /metrics page. One y-axis, up
// to four series in a fixed colour order (identity never repaints when a
// series is absent), a crosshair tooltip listing every series for the hovered
// week, a legend when there is more than one series, and a collapsed table of
// the same numbers so nothing depends on colour alone.
//
// The cumulative chart in stats-charts.ts answers "how much so far"; this one
// answers "how much this week", which is the growth question.

import './weekly-chart.css';
import { currentLocale, LOCALE_META, type Locale } from './i18n/locale.js';
import { formatStatNumber } from './stats-charts.js';

export type WeeklySeries = {
  key: string;
  label: string;
  values: number[];
};

export type WeeklyChartOptions = {
  // ISO dates (YYYY-MM-DD) of each week's Monday, oldest first. Every series
  // has one value per entry.
  weeks: string[];
  series: WeeklySeries[];
  ariaLabel: string;
  // The last week is still in progress; its final segment is drawn dashed and
  // the tooltip says so.
  partialLast?: boolean;
  locale?: Locale;
  // The collapsed table of the same numbers under the chart. On by default;
  // admins copy from it. The public /stats page leaves it off.
  table?: boolean;
  // Keep the legend row even for one series, as an invisible placeholder, so
  // a chart that switches between one and several series in place keeps its
  // plot at the same height (the public /stats views).
  reserveLegend?: boolean;
  // Below 720px of width, draw at the chart's own pixel size, with fewer week
  // labels, so the text stays readable on a phone instead of scaling down
  // with the SVG (the public /stats chart). Admin charts keep the scaled
  // drawing.
  fitNarrow?: boolean;
};

const SVG_NS = 'http://www.w3.org/2000/svg';

// Drawing area in viewBox units: the SVG's size, and the plot rectangle inside
// it that the axes frame.
type Geometry = {
  w: number;
  h: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
};

// The fixed desktop drawing: a 720x260 viewBox scaled to whatever width the
// chart gets. At 720px and wider its 11-unit labels render at 11px or more.
const WIDE: Geometry = { w: 720, h: 260, xMin: 52, xMax: 708, yMin: 14, yMax: 222 };
// Narrower than this, a fitted chart draws at its own pixel size instead.
const FIT_BELOW = 720;
// Room an x label needs, in px, so fitted ticks never crowd.
const FIT_LABEL_SPACING = 56;
// Top gridline of a fitted chart, in px from the SVG's top edge.
export const FIT_TOP = 7;
// Fixed slots: the nth series always wears the nth colour class.
const MAX_SERIES = 4;

// The pixel-for-pixel drawing for a chart narrower than FIT_BELOW: one viewBox
// unit is one CSS pixel, so text keeps its CSS size on a phone instead of
// shrinking with the width (11 units in a 720 viewBox drawn 300px wide read as
// 4.6px). Exported for tests.
export function fittedGeometry(width: number): Geometry {
  const w = Math.max(200, Math.round(width));
  const h = Math.min(WIDE.h, Math.max(180, Math.round(w * 0.6)));
  // yMin is the top gridline: room for half its 12px label and a hover dot
  // (r 4 plus its 2px ring), nothing more, so the plot starts under the legend.
  return { w, h, xMin: 46, xMax: w - 14, yMin: FIT_TOP, yMax: h - 30 };
}

function svgNode<K extends keyof SVGElementTagNameMap>(name: K): SVGElementTagNameMap[K] {
  return document.createElementNS(SVG_NS, name);
}

export function buildWeeklyChart(options: WeeklyChartOptions): HTMLElement {
  const locale = options.locale ?? currentLocale();
  const weeks = options.weeks;
  const series = options.series.slice(0, MAX_SERIES);
  const partialLast = options.partialLast ?? weeks.length > 0;

  const figure = document.createElement('figure');
  figure.className = 'weekly-chart';

  if (series.length > 1) figure.append(buildLegend(series));
  else if (options.reserveLegend && series.length === 1) {
    const placeholder = buildLegend(series);
    placeholder.classList.add('weekly-chart-legend-reserved');
    placeholder.setAttribute('aria-hidden', 'true');
    figure.append(placeholder);
  }

  const plotBox = document.createElement('div');
  plotBox.className = 'weekly-chart-plot';
  const svg = svgNode('svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('class', 'weekly-chart-svg');
  svg.setAttribute('aria-label', options.ariaLabel);
  const tooltip = document.createElement('div');
  tooltip.className = 'weekly-chart-tooltip';
  tooltip.hidden = true;
  plotBox.append(svg, tooltip);
  figure.append(plotBox);

  let g: Geometry = WIDE;
  let xs: number[] = [];
  let guide: SVGLineElement | null = null;
  let dots: SVGCircleElement[] = [];
  const scale = yScale(series);
  const yFor = (value: number): number => g.yMax - (value / scale.max) * (g.yMax - g.yMin);

  function draw(next: Geometry): void {
    g = next;
    svg.replaceChildren();
    svg.setAttribute('viewBox', `0 0 ${g.w} ${g.h}`);
    figure.classList.toggle('weekly-chart-fitted', g !== WIDE);
    svg.style.aspectRatio = g === WIDE ? '' : `${g.w} / ${g.h}`;
    tooltip.hidden = true;

    if (weeks.length === 0) {
      const text = svgNode('text');
      text.setAttribute('x', String(g.w / 2));
      text.setAttribute('y', String(g.h / 2));
      text.setAttribute('class', 'weekly-chart-empty');
      text.textContent = 'No data yet.';
      svg.append(text);
      return;
    }

    xs = weeks.map((_, index) => xFor(index, weeks.length, g));

    // Y grid: recessive lines, labels in muted ink.
    const yGroup = svgNode('g');
    yGroup.setAttribute('class', 'weekly-chart-y-axis');
    for (const tick of scale.ticks) {
      const y = yFor(tick);
      const line = svgNode('line');
      line.setAttribute('x1', String(g.xMin));
      line.setAttribute('x2', String(g.xMax));
      line.setAttribute('y1', y.toFixed(1));
      line.setAttribute('y2', y.toFixed(1));
      const label = svgNode('text');
      label.setAttribute('x', String(g.xMin - 8));
      label.setAttribute('y', (y + 3.5).toFixed(1));
      label.textContent = formatStatNumber(tick, locale);
      yGroup.append(line, label);
    }

    // X ticks: every fourth week plus the last, so 26 weeks stays legible; a
    // fitted chart thins them further so each label has room at phone width.
    const xGroup = svgNode('g');
    xGroup.setAttribute('class', 'weekly-chart-x-axis');
    const tickEvery = xTickEvery(weeks.length, g);
    weeks.forEach((week, index) => {
      const isLast = index === weeks.length - 1;
      const onGrid = (weeks.length - 1 - index) % tickEvery === 0;
      if (!onGrid && !isLast) return;
      const x = xs[index] ?? g.xMin;
      const line = svgNode('line');
      line.setAttribute('x1', x.toFixed(1));
      line.setAttribute('x2', x.toFixed(1));
      line.setAttribute('y1', String(g.yMax));
      line.setAttribute('y2', String(g.yMax + 5));
      const label = svgNode('text');
      label.setAttribute('x', x.toFixed(1));
      label.setAttribute('y', String(g.yMax + 18));
      // The last tick sits 12 units from the viewBox edge; a centred "Sep 21"
      // lost its final digit there, so it hangs to the left instead.
      if (isLast) label.setAttribute('class', 'weekly-chart-x-label-last');
      label.textContent = formatWeekLabel(week, locale);
      xGroup.append(line, label);
    });

    const lines = svgNode('g');
    series.forEach((s, slot) => {
      const coords = s.values.map((value, index) => ({ x: xs[index] ?? g.xMin, y: yFor(value) }));
      const solidEnd = partialLast && coords.length > 1 ? coords.length - 1 : coords.length;
      const solid = svgNode('polyline');
      solid.setAttribute('class', `weekly-chart-line weekly-chart-series-${slot}`);
      solid.setAttribute('points', pointString(coords.slice(0, solidEnd)));
      lines.append(solid);
      if (solidEnd < coords.length) {
        const dashed = svgNode('polyline');
        dashed.setAttribute(
          'class',
          `weekly-chart-line weekly-chart-line-partial weekly-chart-series-${slot}`,
        );
        dashed.setAttribute('points', pointString(coords.slice(solidEnd - 1)));
        lines.append(dashed);
      }
    });

    guide = svgNode('line');
    guide.setAttribute('class', 'weekly-chart-guide');
    guide.setAttribute('y1', String(g.yMin));
    guide.setAttribute('y2', String(g.yMax));
    guide.style.opacity = '0';
    dots = series.map((_, slot) => {
      const dot = svgNode('circle');
      dot.setAttribute('class', `weekly-chart-dot weekly-chart-series-${slot}`);
      dot.setAttribute('r', '4');
      dot.style.opacity = '0';
      return dot;
    });

    svg.append(yGroup, xGroup, lines, guide, ...dots);
  }

  draw(WIDE);
  if (weeks.length === 0) return figure;

  if (options.fitNarrow && typeof ResizeObserver === 'function') {
    // Observed on the plot box, whose width the SVG's height never changes.
    // The first callback lands after layout and before paint, so the fitted
    // drawing is the first one seen.
    new ResizeObserver(() => {
      const width = plotBox.clientWidth;
      if (width <= 0) return;
      const next = width < FIT_BELOW ? fittedGeometry(width) : WIDE;
      if (next.w === g.w && next.h === g.h) return;
      draw(next);
    }).observe(plotBox);
  }

  function hideHover(): void {
    tooltip.hidden = true;
    if (guide) guide.style.opacity = '0';
    for (const dot of dots) dot.style.opacity = '0';
  }

  function onMove(event: PointerEvent): void {
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || !guide) return;
    const viewX = ((event.clientX - rect.left) / rect.width) * g.w;
    const frac = (viewX - g.xMin) / (g.xMax - g.xMin);
    const index = Math.max(0, Math.min(weeks.length - 1, Math.round(frac * (weeks.length - 1))));
    const x = xs[index] ?? g.xMin;
    const week = weeks[index];
    if (week === undefined) return;
    guide.setAttribute('x1', x.toFixed(1));
    guide.setAttribute('x2', x.toFixed(1));
    guide.style.opacity = '1';
    let topY = g.yMax;
    series.forEach((s, slot) => {
      const y = yFor(s.values[index] ?? 0);
      topY = Math.min(topY, y);
      const dot = dots[slot];
      if (!dot) return;
      dot.setAttribute('cx', x.toFixed(1));
      dot.setAttribute('cy', y.toFixed(1));
      dot.style.opacity = '1';
    });

    tooltip.replaceChildren();
    const when = document.createElement('span');
    when.className = 'weekly-chart-tooltip-week';
    when.textContent =
      partialLast && index === weeks.length - 1
        ? `Week of ${formatWeekLabel(week, locale)} (so far)`
        : `Week of ${formatWeekLabel(week, locale)}`;
    tooltip.append(when);
    series.forEach((s, slot) => {
      const row = document.createElement('span');
      row.className = 'weekly-chart-tooltip-row';
      const swatch = document.createElement('i');
      swatch.className = `weekly-chart-swatch weekly-chart-series-${slot}`;
      const label = document.createElement('span');
      label.textContent = s.label;
      const value = document.createElement('strong');
      value.textContent = formatStatNumber(s.values[index] ?? 0, locale);
      row.append(swatch, label, value);
      tooltip.append(row);
    });
    tooltip.hidden = false;
    tooltip.classList.toggle('is-left', index > weeks.length / 2);
    tooltip.style.left = `${(x / g.w) * rect.width}px`;
    tooltip.style.top = `${(topY / g.h) * rect.height}px`;
  }

  svg.addEventListener('pointermove', onMove);
  svg.addEventListener('pointerleave', hideHover);

  if (options.table !== false) figure.append(buildTable(weeks, series, locale));
  return figure;
}

// Every nth week gets a label (counted back from the last). The base rule is
// the desktop one; a fitted chart takes a larger n when its labels need it.
export function xTickEvery(count: number, geometry: Geometry = WIDE): number {
  const base = count > 12 ? 4 : count > 6 ? 2 : 1;
  if (geometry === WIDE || count <= 1) return base;
  const fits = Math.max(2, Math.floor((geometry.xMax - geometry.xMin) / FIT_LABEL_SPACING) + 1);
  return Math.max(base, Math.ceil((count - 1) / (fits - 1)));
}

function buildLegend(series: WeeklySeries[]): HTMLElement {
  const legend = document.createElement('ul');
  legend.className = 'weekly-chart-legend';
  series.forEach((s, slot) => {
    const item = document.createElement('li');
    const swatch = document.createElement('i');
    swatch.className = `weekly-chart-swatch weekly-chart-series-${slot}`;
    const label = document.createElement('span');
    label.textContent = s.label;
    item.append(swatch, label);
    legend.append(item);
  });
  return legend;
}

// The same numbers as a table, collapsed. Admins copy from it; it is also the
// no-colour reading of the chart.
function buildTable(weeks: string[], series: WeeklySeries[], locale: Locale): HTMLElement {
  const details = document.createElement('details');
  details.className = 'weekly-chart-table';
  const summary = document.createElement('summary');
  summary.textContent = 'Table';
  const table = document.createElement('table');
  const head = document.createElement('tr');
  const weekHead = document.createElement('th');
  weekHead.textContent = 'Week';
  head.append(weekHead);
  for (const s of series) {
    const th = document.createElement('th');
    th.textContent = s.label;
    head.append(th);
  }
  table.append(head);
  // Newest first: the current week is what an admin opens the table for.
  for (let index = weeks.length - 1; index >= 0; index -= 1) {
    const row = document.createElement('tr');
    const weekCell = document.createElement('td');
    weekCell.textContent = weeks[index] ?? '';
    row.append(weekCell);
    for (const s of series) {
      const cell = document.createElement('td');
      cell.textContent = formatStatNumber(s.values[index] ?? 0, locale);
      row.append(cell);
    }
    table.append(row);
  }
  details.append(summary, table);
  return details;
}

function xFor(index: number, count: number, g: Geometry): number {
  if (count <= 1) return (g.xMin + g.xMax) / 2;
  return g.xMin + (index / (count - 1)) * (g.xMax - g.xMin);
}

function pointString(coords: Array<{ x: number; y: number }>): string {
  return coords.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

function yScale(series: WeeklySeries[]): { max: number; ticks: number[] } {
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let tick = 0; tick <= top + step / 2; tick += step) ticks.push(tick);
  return { max: top, ticks };
}

function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / magnitude;
  const nice = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10;
  return nice * magnitude;
}

function formatWeekLabel(isoDate: string, locale: Locale): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) return isoDate;
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}
