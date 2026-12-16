// Move times (lichess "Move times"): one bar per ply, coloured by side and
// scaled to the slowest move (on a log scale once a move took over an hour), mirrored about a centre line: the first seat's
// bars (odd plies) grow up from it, the second seat's (even plies) down.
//
// Behind the bars, when the game had a real clock, each side's REMAINING clock is
// drawn the way lichess draws it: a centre line is zero, the first seat's clock
// runs from the top edge toward it and the second seat's from the bottom edge,
// both on one scale (the largest value either clock reached), so a spent clock
// closes on the centre and an increment pushes it back out.
//
// It scrubs under the pointer exactly like the advantage chart beside it (the
// shared chart-scrub module): a cursor on the hovered bar, a readout naming the
// move, its think time and both clocks, and a click that jumps the board there.
import '../seat-disc-ink.css';
import { t } from '../i18n/catalog.js';
import type { Locale } from '../i18n/locale.js';
import type { ShowcaseClockPair } from '../showcase-clock.js';
import { formatClock } from '../web-utils.js';
import { attachChartScrub, createChartTip, showChartTip } from './chart-scrub.js';
import type { GamePhases } from './game-analysis.js';
import {
  type ReviewInk,
  type ReviewSeatColors,
  reviewColorForSeat,
  reviewInkLabel,
} from './review-seat-colors.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_W = 1000;
const VIEW_H = 100;
const MID_Y = VIEW_H / 2;

export interface MoveTimesChart {
  el: HTMLElement;
  /** Rest the cursor on this ply's bar (where the board is). Ply 0, the start
   *  position, has no bar and hides it. */
  setPly(ply: number): void;
}

export type MoveTimesChartOptions = {
  seatColors?: ReviewSeatColors;
  /** Slot playing ply 1; clocks stay keyed to the two analysis slots. */
  firstMover?: 'red' | 'black';
  /** Remaining clocks per ply (series[0] = the start, series[p] = after ply p).
   *  Absent = an untimed game: the bars draw alone. */
  clocks?: readonly ShowcaseClockPair[];
  /** Move text for `ply`, in the move tree's own "5. b1-c3" form. */
  moveLabel?(ply: number): string | null;
  /** Present = a click jumps the board to the ply under the pointer. */
  onJump?(ply: number): void;
  /** The advantage chart's phase boundaries: the same Opening / Middlegame /
   *  Endgame dividers over the bars. No middlegame = no phase chrome. */
  phases?: GamePhases;
};

/** Room a phase label needs past its own width before it is shown. */
const PHASE_LABEL_INSET = 6;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

export function createMoveTimesChart(
  times: readonly number[],
  opts: MoveTimesChartOptions = {},
): MoveTimesChart {
  const plies = times.length;
  const secondStarts = opts.firstMover === 'black';
  const firstInk = reviewColorForSeat(secondStarts ? 'black' : 'red', opts.seatColors);
  const secondInk = reviewColorForSeat(secondStarts ? 'red' : 'black', opts.seatColors);
  const clocks = secondStarts
    ? opts.clocks?.map(({ first, second }) => ({ first: second, second: first }))
    : opts.clocks;
  const inkOf = (ply: number): ReviewInk => (ply % 2 === 1 ? firstInk : secondInk);

  const el = document.createElement('div');
  el.className = 'review-move-times-panel';
  const chart = document.createElement('div');
  chart.className = 'review-move-times';

  const overlay = clocks ? clockOverlay(clocks, plies, firstInk, secondInk) : null;
  if (overlay) chart.append(overlay);
  const phaseLayer = opts.phases ? phaseDividers(opts.phases, plies) : null;

  const max = Math.max(1, ...times);
  const heightOf = (ms: number): number => Math.max(2, Math.round(moveTimeBarShare(ms, max) * 100));
  const bars = times.map((ms, i) => {
    const bar = document.createElement('div');
    const dir = i % 2 === 0 ? 'up' : 'down';
    bar.className = `review-move-times__bar review-move-times__bar--${dir} review-move-times__bar--${inkOf(i + 1)}`;
    // Half the frame each way: the slowest move reaches an edge.
    bar.style.height = `${heightOf(ms) / 2}%`;
    chart.append(bar);
    return bar;
  });

  const cursor = document.createElement('div');
  cursor.className = 'review-move-times__cursor';
  cursor.hidden = true;
  const tip = createChartTip('review-move-times__tip');
  // Dividers over the bars (the bars are positioned, so a later sibling paints
  // above them), the cursor over the dividers.
  if (phaseLayer) chart.append(phaseLayer);
  chart.append(cursor, tip);

  const totals = { first: 0, second: 0 };
  times.forEach((ms, i) => {
    if (i % 2 === 0) totals.first += ms;
    else totals.second += ms;
  });
  // Under the chart: the game's whole duration (lichess "Duration") on the
  // left, each side's share on the right.
  const footer = document.createElement('div');
  footer.className = 'review-move-times__footer';
  const duration = document.createElement('span');
  duration.className = 'review-move-times__duration';
  const durationLabel = document.createElement('span');
  durationLabel.className = 'review-move-times__duration-label';
  durationLabel.textContent = t('underboard.duration');
  const durationValue = document.createElement('span');
  durationValue.className = 'review-move-times__duration-value';
  durationValue.textContent = formatDuration(totals.first + totals.second);
  duration.append(durationLabel, durationValue);
  const caption = document.createElement('p');
  caption.className = 'review-move-times__caption';
  caption.setAttribute('aria-label', t('underboard.moveTimesBySide'));
  caption.append(
    sideTotal(firstInk, totals.first),
    document.createTextNode(' · '),
    sideTotal(secondInk, totals.second),
  );
  footer.append(duration, caption);
  el.append(chart, footer);

  /** Centre of ply `ply`'s bar column, as a fraction of the chart width. */
  const columnCentre = (ply: number): number => (ply - 0.5) / plies;

  let selectedPly = 0;
  let hovered: HTMLElement | null = null;

  function moveCursor(ply: number): void {
    if (ply < 1 || ply > plies) {
      cursor.hidden = true;
      return;
    }
    cursor.hidden = false;
    cursor.style.left = `${(columnCentre(ply) * 100).toFixed(3)}%`;
  }

  function highlight(ply: number | null): void {
    hovered?.classList.remove('review-move-times__bar--hovered');
    hovered = ply === null ? null : (bars[ply - 1] ?? null);
    hovered?.classList.add('review-move-times__bar--hovered');
    chart.classList.toggle('review-move-times--hovering', hovered !== null);
  }

  function showTip(ply: number): void {
    const clock = clocks?.[ply];
    showChartTip(tip, {
      move: opts.moveLabel?.(ply) ?? fallbackMoveLabel(ply),
      value: formatDuration(times[ply - 1] ?? 0),
      detail: clock
        ? `${reviewInkLabel(firstInk)} ${formatClock(clock.first)} · ${reviewInkLabel(secondInk)} ${formatClock(clock.second)}`
        : null,
      at: columnCentre(ply),
      // A tall first-seat bar reaches the top of the frame, where the readout sits.
      low: ply % 2 === 1 && heightOf(times[ply - 1] ?? 0) > 55,
    });
  }

  attachChartScrub({
    // The whole frame, full height: a short bar is as easy to land on as a tall
    // one, because the pointer snaps to the COLUMN under it, not to the bar.
    surface: chart,
    plyAt: (fraction) => Math.min(plies, Math.floor(fraction * plies) + 1),
    onHover: (ply) => {
      moveCursor(ply);
      highlight(ply);
      showTip(ply);
    },
    onLeave: () => {
      moveCursor(selectedPly);
      highlight(null);
      tip.hidden = true;
    },
    ...(opts.onJump ? { onJump: opts.onJump } : {}),
  });
  if (opts.onJump) chart.classList.add('review-move-times--jumps');

  function setPly(ply: number): void {
    selectedPly = ply;
    if (!hovered) moveCursor(ply);
  }

  return { el, setPly };
}

/**
 * Phase dividers and their labels over the bars. A phase that starts at ply m
 * opens after ply m's column (x = m / plies), where the clock layer puts the
 * position after ply m. Labels are set on one line with a backing chip, at the
 * top of their phase, and hidden when their phase is too narrow to hold them.
 */
function phaseDividers(phases: GamePhases, plies: number): HTMLElement | null {
  if (!phases.middle || phases.middle >= plies) return null;
  const marks: { ply: number; label: string }[] = [
    { ply: 0, label: t('summary.opening') },
    { ply: phases.middle, label: t('summary.middlegame') },
  ];
  if (phases.end && phases.end > phases.middle && phases.end < plies) {
    marks.push({ ply: phases.end, label: t('summary.endgame') });
  }
  const layer = document.createElement('div');
  layer.className = 'review-move-times__phases';
  layer.setAttribute('aria-hidden', 'true');
  const fitted: { label: HTMLElement; span: number }[] = [];
  for (const [i, mark] of marks.entries()) {
    const left = `${((mark.ply / plies) * 100).toFixed(3)}%`;
    // Opening's line too, at the left edge, as the advantage chart draws it.
    const line = document.createElement('div');
    line.className = 'review-move-times__phase';
    line.style.left = left;
    layer.append(line);
    const label = document.createElement('span');
    // Read downward like the advantage chart's labels; Chinese on one line,
    // since upright Han in vertical-rl stacks one character per line.
    label.className = CJK.test(mark.label)
      ? 'review-move-times__phase-label review-move-times__phase-label--line'
      : 'review-move-times__phase-label';
    label.style.left = left;
    label.textContent = mark.label;
    layer.append(label);
    fitted.push({ label, span: ((marks[i + 1]?.ply ?? plies) - mark.ply) / plies });
  }
  if (typeof ResizeObserver === 'function') {
    // display: none, not visibility: hidden, so a hidden label past the edge
    // never widens the page.
    new ResizeObserver(() => {
      const width = layer.getBoundingClientRect().width;
      if (width === 0) return;
      for (const { label } of fitted) label.style.display = '';
      const needs = fitted.map(({ label }) => label.getBoundingClientRect().width);
      for (const [i, { label, span }] of fitted.entries()) {
        label.style.display = (needs[i] ?? 0) + PHASE_LABEL_INSET <= span * width ? '' : 'none';
      }
    }).observe(layer);
  }
  return layer;
}

/** The remaining-clock layer, or null when there is nothing honest to draw. */
function clockOverlay(
  clocks: readonly ShowcaseClockPair[],
  plies: number,
  firstInk: ReviewInk,
  secondInk: ReviewInk,
): SVGSVGElement | null {
  const geometry = clockOverlayGeometry(clocks, plies);
  if (!geometry) return null;
  const svg = svgEl('svg', {
    viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
    preserveAspectRatio: 'none',
    class: 'review-move-times__clocks',
    'aria-hidden': 'true',
  }) as SVGSVGElement;
  const side = (slot: 'first' | 'second', ink: ReviewInk): SVGElement => {
    const group = svgEl('g', {
      class: `review-move-times__clock review-move-times__clock--${slot} review-move-times__clock--${ink}`,
    });
    const points = geometry[slot].join(' ');
    group.append(
      svgEl('polygon', {
        points: `0,${MID_Y} ${points} ${geometry.endX},${MID_Y}`,
        class: 'review-move-times__clock-area',
      }),
      svgEl('polyline', { points, class: 'review-move-times__clock-line' }),
    );
    return group;
  };
  svg.append(
    side('first', firstInk),
    side('second', secondInk),
    svgEl('line', {
      x1: '0',
      y1: `${MID_Y}`,
      x2: `${VIEW_W}`,
      y2: `${MID_Y}`,
      class: 'review-move-times__clock-mid',
    }),
  );
  return svg;
}

/**
 * Points (in a 1000 x 100 view) for each side's remaining clock. series[p] sits at
 * the right edge of ply p's bar column (x = p / plies), so series[0], the start,
 * is the left edge. y = 50 is zero; the first seat's full scale is the top edge
 * (y = 0), the second seat's the bottom edge (y = 100). Both share one scale: the
 * largest value either clock ever showed, the initial time plus any increment it
 * banked above it. Null for an empty series or a game with no time on it.
 */
export function clockOverlayGeometry(
  clocks: readonly ShowcaseClockPair[],
  plies: number,
): { first: string[]; second: string[]; endX: string } | null {
  if (plies < 1 || clocks.length < 2) return null;
  const series = clocks.slice(0, plies + 1);
  const scale = Math.max(...series.flatMap((pair) => [pair.first, pair.second]));
  if (!(scale > 0)) return null;
  const x = (p: number): string => ((p / plies) * VIEW_W).toFixed(1);
  const reach = (ms: number): number => (Math.max(0, ms) / scale) * MID_Y;
  return {
    first: series.map((pair, p) => `${x(p)},${(MID_Y - reach(pair.first)).toFixed(2)}`),
    second: series.map((pair, p) => `${x(p)},${(MID_Y + reach(pair.second)).toFixed(2)}`),
    endX: x(series.length - 1),
  };
}

function sideTotal(ink: ReviewInk, ms: number): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'review-move-times__total';
  const swatch = document.createElement('span');
  swatch.className = `review-move-times__swatch review-move-times__bar--${ink}`;
  swatch.setAttribute('aria-hidden', 'true');
  span.append(swatch, document.createTextNode(`${reviewInkLabel(ink)} ${formatDuration(ms)}`));
  return span;
}

/** "14." for a first-seat ply, "14..." for a second-seat one: the move number
 *  alone, when the host supplies no move text. */
function fallbackMoveLabel(ply: number): string {
  return `${Math.ceil(ply / 2)}${ply % 2 === 1 ? '.' : '...'}`;
}

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/**
 * A think time or a side's total, worded by its size: "12s" under a minute,
 * "6:10" under an hour (a clock game's moves), then "3h 12m" and "4d 7h". A
 * correspondence move takes days, and minutes:seconds made one read "6177:28".
 */
export function formatDuration(ms: number, locale?: Locale): string {
  const totalSeconds = Math.round(Math.max(0, ms) / 1000);
  if (totalSeconds < 60) return t('play.durationSeconds', { value: totalSeconds }, locale);
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  if (days > 0) return t('correspondence.clockDaysHours', { days, hours }, locale);
  return t('correspondence.clockHoursMinutes', { hours, minutes: totalMinutes % 60 }, locale);
}

/** Past an hour a move, a linear scale is one tall bar and a row of slivers
 *  (a correspondence game mixes three-minute replies with three-day ones), so
 *  the bars switch to a log scale, as lichess draws every move-time chart. */
const LOG_SCALE_FROM_MS = 60 * 60 * 1000;

/** A bar's share (0 to 1) of the frame's half-height for `ms` against `max`. */
export function moveTimeBarShare(ms: number, max: number): number {
  if (!(max > 0)) return 0;
  if (max < LOG_SCALE_FROM_MS) return Math.max(0, ms) / max;
  return Math.log1p(Math.max(0, ms) / 1000) / Math.log1p(max / 1000);
}
