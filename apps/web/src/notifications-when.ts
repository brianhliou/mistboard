// When a /notifications row happened, two ways: which day group it sits in
// (Today, Yesterday, Earlier this week, Older; weeks start on Monday, as the
// site's weekly numbers do) and a compact relative time for the row's end
// ("5m", "3h", "2d", then a short date). Both read the reader's own clock and
// time zone, and both take `now` so tests pin it.

export type DayBucket = 'today' | 'yesterday' | 'this-week' | 'older';

export const DAY_BUCKETS: readonly DayBucket[] = ['today', 'yesterday', 'this-week', 'older'];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

// Calendar days between the two local dates; rounding absorbs a DST hour.
function calendarDaysBetween(at: Date, now: Date): number {
  return Math.round((startOfLocalDay(now) - startOfLocalDay(at)) / DAY_MS);
}

export function dayBucket(at: Date, now: Date): DayBucket {
  if (Number.isNaN(at.getTime())) return 'older';
  const days = calendarDaysBetween(at, now);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  const daysSinceMonday = (now.getDay() + 6) % 7;
  return days <= daysSinceMonday ? 'this-week' : 'older';
}

// Groups rows in the order given (the server sends newest first), buckets in
// DAY_BUCKETS order, empty buckets dropped. A row with no time joins 'older'.
export function groupByDay<T extends { at: string | null }>(
  rows: readonly T[],
  now: Date,
): Array<{ bucket: DayBucket; rows: T[] }> {
  const groups = new Map<DayBucket, T[]>();
  for (const row of rows) {
    const bucket = row.at ? dayBucket(new Date(row.at), now) : 'older';
    const list = groups.get(bucket) ?? [];
    list.push(row);
    groups.set(bucket, list);
  }
  return DAY_BUCKETS.flatMap((bucket) => {
    const list = groups.get(bucket);
    return list ? [{ bucket, rows: list }] : [];
  });
}

// "5m", "3h", "2d" (zh: "5分钟", "3小时", "2天") up to six days, then a short
// date ("Dec 3", "12月3日"). Under a minute, and any time ahead of the reader's
// clock, reads as `justNow`.
export function compactRelativeTime(
  at: Date,
  now: Date,
  intlLocale: string,
  justNow: string,
): string {
  const elapsed = now.getTime() - at.getTime();
  if (Number.isNaN(elapsed)) return '';
  if (elapsed < MINUTE_MS) return justNow;
  const unit = (name: 'minute' | 'hour' | 'day', value: number) =>
    new Intl.NumberFormat(intlLocale, {
      style: 'unit',
      unit: name,
      unitDisplay: 'narrow',
    }).format(value);
  if (elapsed < HOUR_MS) return unit('minute', Math.floor(elapsed / MINUTE_MS));
  if (elapsed < DAY_MS) return unit('hour', Math.floor(elapsed / HOUR_MS));
  if (elapsed < 7 * DAY_MS) return unit('day', Math.floor(elapsed / DAY_MS));
  const sameYear = at.getFullYear() === now.getFullYear();
  return at.toLocaleDateString(intlLocale, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

// The same moment in words for a screen reader ("5 minutes ago", "yesterday").
export function spokenRelativeTime(at: Date, now: Date, intlLocale: string): string {
  const elapsed = now.getTime() - at.getTime();
  if (Number.isNaN(elapsed)) return '';
  const format = new Intl.RelativeTimeFormat(intlLocale, { numeric: 'auto' });
  if (elapsed < MINUTE_MS) return format.format(0, 'second');
  if (elapsed < HOUR_MS) return format.format(-Math.floor(elapsed / MINUTE_MS), 'minute');
  if (elapsed < DAY_MS) return format.format(-Math.floor(elapsed / HOUR_MS), 'hour');
  return format.format(-Math.floor(elapsed / DAY_MS), 'day');
}
