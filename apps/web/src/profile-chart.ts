// The profile's rating chart: one rating at a time, picked from every puzzle
// and game rating the player holds. It is always drawn. With no history the
// same frame stands empty, so every profile has the same shape.

import { t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale } from './i18n/locale.js';
import { el, gameVariantLabel } from './profile-dom.js';
import type { ProfileGamesVariant } from './profile-games-tools.js';
import {
  DEFAULT_LEADERBOARD_TIME_CLASS,
  type ProfileBucketRating,
  type ProfilePuzzleRating,
  type ProfileRatingHistoryPoint,
  type ProfileRatingTimeClass,
  type ProfileRatingVariant,
  preferredBucketForVariant,
  profileVariantLabel,
  timeClassLabel,
} from './profile-model.js';
import { isProfileActivityVariantId } from './variants.js';

type Point = { time: number; rating: number; startsSegment: boolean };
type Series = {
  id: string;
  label: string;
  load: () => Promise<Point[]>;
};
type ChartRange = '1M' | '3M' | 'ALL';

const DAY_MS = 86_400_000;
const RANGE_DAYS: Record<'1M' | '3M', number> = { '1M': 31, '3M': 92 };
// A shorter history fits whole, so there is nothing to range over.
const RANGE_MIN_SPAN_DAYS = 60;
const EMPTY_RANGE = { lo: 1300, hi: 1700, step: 100 };
const FALLBACK_SIZE = { width: 600, height: 310 };
const SVG_NS = 'http://www.w3.org/2000/svg';

export type ProfileChartHandle = {
  el: HTMLElement;
  // Both answer whether the player has that rating; the chart stays put if not.
  showVariant(variant: ProfileGamesVariant): boolean;
  showPuzzles(variant: string): boolean;
};

export function buildProfileChart(opts: {
  ratings: readonly ProfileBucketRating[];
  puzzleRatings: readonly ProfilePuzzleRating[];
  locale?: Locale;
  initialVariant?: ProfileGamesVariant | null;
  loadGameHistory: (
    variant: ProfileRatingVariant,
    timeClass: ProfileRatingTimeClass,
  ) => Promise<ProfileRatingHistoryPoint[]>;
  loadPuzzleHistory: (variant: string) => Promise<ProfileRatingHistoryPoint[]>;
}): ProfileChartHandle {
  const locale = opts.locale ?? currentLocale();
  const rated = opts.ratings
    .filter((bucket) => bucket.eloRating != null && bucket.ratedGamesPlayed > 0)
    .sort((a, b) => b.ratedGamesPlayed - a.ratedGamesPlayed);
  const puzzles: Series[] = opts.puzzleRatings.map((entry) => ({
    id: puzzleSeriesId(entry.variant),
    label: t('profile.chartPuzzles', { variant: gameVariantLabel(entry.variant, locale) }, locale),
    load: memoLoad(() => opts.loadPuzzleHistory(entry.variant)),
  }));
  const games: Series[] = rated.map((bucket) => ({
    id: gameSeriesId(bucket.variant, bucket.timeClass),
    label:
      bucket.timeClass === DEFAULT_LEADERBOARD_TIME_CLASS
        ? profileVariantLabel(bucket.variant, locale)
        : t(
            'profile.chartGame',
            {
              variant: profileVariantLabel(bucket.variant, locale),
              pace: timeClassLabel(bucket.timeClass, locale),
            },
            locale,
          ),
    load: memoLoad(() => opts.loadGameHistory(bucket.variant, bucket.timeClass)),
  }));
  const series = [...puzzles, ...games];

  const root = el('div', 'pf-lead');
  const bar = el('div', 'pf-chart-bar');
  const ranges = el('div', 'pf-ranges pf-metal');
  ranges.hidden = true;
  const figure = el('div', 'pf-chart');
  bar.append(ranges);
  root.append(bar, figure);

  let shown: Series | null = null;
  let points: Point[] = [];
  let range: ChartRange = 'ALL';
  // Null while a history is on its way: the frame stands, without the sentence
  // that would claim there is none.
  let state: 'loading' | 'ready' = 'loading';

  const picker = buildPicker(series, locale, (id) => show(byId(id)));
  if (picker) bar.append(picker);

  const draw = () =>
    drawChart(figure, {
      points: pointsInRange(points, range),
      empty: state === 'ready' && points.length === 0 ? t('profile.chartEmpty', {}, locale) : null,
      label: t(
        'profile.chartLabel',
        { name: shown?.label ?? t('profile.ratings', {}, locale) },
        locale,
      ),
      locale,
    });

  const renderRanges = () => {
    const offered = offeredRanges(points);
    ranges.hidden = offered.length < 2;
    ranges.replaceChildren(
      ...offered.map((id) => {
        const button = el('button', 'pf-range', t(`profile.chartRange${id}`, {}, locale));
        button.type = 'button';
        button.setAttribute('aria-pressed', String(id === range));
        button.addEventListener('click', () => {
          range = id;
          renderRanges();
          draw();
        });
        return button;
      }),
    );
  };

  const byId = (id: string) => series.find((entry) => entry.id === id) ?? null;

  const show = (next: Series | null, loaded?: Point[]) => {
    shown = next;
    if (picker instanceof HTMLSelectElement && next) picker.value = next.id;
    if (picker) picker.style.visibility = 'visible';
    const settle = (history: Point[]) => {
      // A slower answer for a rating the viewer has already left is dropped.
      if (shown !== next) return;
      points = history;
      range = 'ALL';
      state = 'ready';
      renderRanges();
      draw();
    };
    if (!next) settle([]);
    else if (loaded) settle(loaded);
    else void next.load().then(settle);
  };

  draw();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(draw).observe(figure);

  const asked = opts.initialVariant ? seriesForVariant(opts.initialVariant) : null;
  if (asked) show(asked);
  else void openLongest();

  function seriesForVariant(variant: ProfileGamesVariant): Series | null {
    if (isProfileActivityVariantId(variant)) return null;
    const bucket = preferredBucketForVariant([...opts.ratings], variant);
    return bucket ? byId(gameSeriesId(variant, bucket.timeClass)) : null;
  }

  // Open on the rating with the most history. Only the longest game pool can
  // win among the games, so this reads two histories, never one per rating.
  async function openLongest(): Promise<void> {
    const candidates = [...puzzles, ...games.slice(0, 1)];
    if (candidates.length <= 1) {
      show(candidates[0] ?? null);
      return;
    }
    const histories = await Promise.all(candidates.map((entry) => entry.load()));
    // The viewer may have picked one while these were loading.
    if (shown) return;
    let best = candidates.length - 1;
    histories.forEach((history, index) => {
      if (history.length > histories[best]!.length) best = index;
    });
    show(candidates[best]!, histories[best]!);
  }

  return {
    el: root,
    showVariant: (variant) => {
      const next = seriesForVariant(variant);
      if (next) show(next);
      return next != null;
    },
    showPuzzles: (variant) => {
      const next = byId(puzzleSeriesId(variant));
      if (next) show(next);
      return next != null;
    },
  };
}

function puzzleSeriesId(variant: string): string {
  return `puzzles:${variant}`;
}

function gameSeriesId(variant: string, timeClass: string): string {
  return `game:${variant}:${timeClass}`;
}

// One request per rating, kept for the page's life. A failed read draws the
// empty chart and is asked again the next time that rating is picked.
function memoLoad(read: () => Promise<ProfileRatingHistoryPoint[]>): () => Promise<Point[]> {
  let pending: Promise<Point[]> | null = null;
  return () => {
    pending ??= read()
      .then((history) =>
        history
          .map((point) => ({
            time: Date.parse(point.endedAt),
            rating: point.ratingAfter,
            startsSegment: point.startsSegment === true,
          }))
          .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.rating)),
      )
      .catch((err) => {
        console.warn(err);
        pending = null;
        return [];
      });
    return pending;
  };
}

// The only rating needs no picker: its name stands in the same place. Hidden,
// with its room kept, until the chart knows which rating it opens on.
function buildPicker(
  series: readonly Series[],
  locale: Locale,
  onPick: (id: string) => void,
): HTMLElement | null {
  if (series.length === 0) return null;
  if (series.length === 1) return el('span', 'pf-chart-name', series[0]!.label);
  const select = el('select', 'pf-chart-name');
  select.setAttribute('aria-label', t('profile.chartPick', {}, locale));
  for (const entry of series) {
    const option = el('option', '', entry.label);
    option.value = entry.id;
    select.append(option);
  }
  select.style.visibility = 'hidden';
  select.addEventListener('change', () => onPick(select.value));
  return select;
}

function offeredRanges(points: readonly Point[]): ChartRange[] {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || last.time - first.time <= RANGE_MIN_SPAN_DAYS * DAY_MS) return [];
  const short = (['1M', '3M'] as const).filter((id) => {
    const count = pointsInRange(points, id).length;
    return count > 1 && count < points.length;
  });
  return short.length > 0 ? [...short, 'ALL'] : [];
}

// Counted back from the last point, not from today, so a player who has been
// away still has a last month to look at.
function pointsInRange(points: readonly Point[], range: ChartRange): readonly Point[] {
  const last = points.at(-1);
  if (range === 'ALL' || !last) return points;
  const from = last.time - RANGE_DAYS[range] * DAY_MS;
  return points.filter((point) => point.time >= from);
}

function ratingScale(ratings: readonly number[]): { lo: number; hi: number; step: number } {
  if (ratings.length === 0) return EMPTY_RANGE;
  let min = Math.min(...ratings);
  let max = Math.max(...ratings);
  // One point, or a flat line, still gets a scale to sit in the middle of.
  if (max - min < 40) {
    const middle = (min + max) / 2;
    min = middle - 20;
    max = middle + 20;
  }
  const step = [10, 20, 50, 100, 200, 500].find((size) => (max - min) / size <= 5.2) ?? 500;
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}

function svgEl(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  if (text != null) node.textContent = text;
  return node;
}

function drawChart(
  figure: HTMLElement,
  opts: { points: readonly Point[]; empty: string | null; label: string; locale: Locale },
): void {
  const { points, locale } = opts;
  const width = figure.clientWidth || FALLBACK_SIZE.width;
  const height = figure.clientHeight || FALLBACK_SIZE.height;
  const left = 6;
  const right = 6;
  const bottom = 30;
  const top = 22;
  const plotWidth = width - left - right - 8;
  const { lo, hi, step } = ratingScale(points.map((point) => point.rating));
  const start = points[0]?.time ?? 0;
  const span = (points.at(-1)?.time ?? 0) - start;
  const x = (time: number) =>
    span > 0 ? left + ((time - start) / span) * plotWidth : left + plotWidth / 2;
  const y = (rating: number) => top + ((hi - rating) / (hi - lo)) * (height - top - bottom);

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': opts.empty ?? opts.label,
  });
  for (let rating = lo; rating <= hi; rating += step) {
    const line = Math.round(y(rating)) + 0.5;
    svg.append(
      svgEl('line', { class: 'pf-chart-grid', x1: left, x2: width - right, y1: line, y2: line }),
      svgEl('text', { class: 'pf-chart-value', x: width - right - 6, y: line - 5 }, String(rating)),
    );
  }

  if (points.length > 0) {
    const format = new Intl.DateTimeFormat(
      LOCALE_META[locale].dateLocale,
      // Past a year, "Mar 4" no longer says which March.
      span > 365 * DAY_MS
        ? { month: 'short', year: 'numeric' }
        : { month: 'short', day: 'numeric' },
    );
    const ticks = span > 0 ? (width < 500 ? 3 : 5) : 1;
    let previous = '';
    for (let index = 0; index < ticks; index += 1) {
      const at = (index + 0.5) / ticks;
      const text = format.format(new Date(start + at * span));
      if (text === previous) continue;
      previous = text;
      svg.append(
        svgEl('text', { class: 'pf-chart-date', x: left + at * plotWidth, y: height - 10 }, text),
      );
    }
    for (const segment of segments(points)) {
      const only = segment.length === 1 ? segment[0] : null;
      svg.append(
        only
          ? svgEl('circle', { class: 'pf-chart-dot', cx: x(only.time), cy: y(only.rating), r: 3.5 })
          : svgEl('polyline', {
              class: 'pf-chart-line',
              points: segment
                .map((point) => `${x(point.time).toFixed(1)},${y(point.rating).toFixed(1)}`)
                .join(' '),
            }),
      );
    }
  }
  if (opts.empty) {
    svg.append(
      svgEl(
        'text',
        { class: 'pf-chart-empty', x: width / 2, y: (top + height - bottom) / 2 + 5 },
        opts.empty,
      ),
    );
  }
  figure.replaceChildren(svg);
  figure.onpointermove = null;
  figure.onpointerleave = null;
  if (points.length === 0) return;

  const dot = svgEl('circle', { class: 'pf-chart-dot', r: 5, visibility: 'hidden' });
  svg.append(dot);
  const tip = el('div', 'pf-chart-tip');
  tip.hidden = true;
  figure.append(tip);
  const day = new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    month: 'short',
    day: 'numeric',
    ...(span > 365 * DAY_MS ? { year: 'numeric' } : {}),
  });
  figure.onpointermove = (event) => {
    const at = event.clientX - figure.getBoundingClientRect().left;
    let near = points[0]!;
    for (const point of points) {
      if (Math.abs(x(point.time) - at) < Math.abs(x(near.time) - at)) near = point;
    }
    dot.setAttribute('cx', String(x(near.time)));
    dot.setAttribute('cy', String(y(near.rating)));
    dot.setAttribute('visibility', 'visible');
    tip.textContent = `${near.rating} · ${day.format(new Date(near.time))}`;
    tip.hidden = false;
    tip.style.left = `${Math.max(0, Math.min(width - 110, x(near.time) - 50))}px`;
    tip.style.top = `${Math.max(0, y(near.rating) - 38)}px`;
  };
  figure.onpointerleave = () => {
    dot.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
}

// Missing puzzle ratings stay gaps: a point that starts a segment never joins
// the one before it.
function segments(points: readonly Point[]): Point[][] {
  const out: Point[][] = [];
  for (const point of points) {
    const current = out.at(-1);
    if (!current || point.startsSegment) out.push([point]);
    else current.push(point);
  }
  return out;
}
