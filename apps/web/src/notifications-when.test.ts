import { describe, expect, it } from 'vitest';
import {
  compactRelativeTime,
  dayBucket,
  groupByDay,
  spokenRelativeTime,
} from './notifications-when.js';

// Local-time constructors keep these independent of the machine's time zone.
// 2026-12-10 is a Thursday.
const THURSDAY_NOON = new Date(2026, 11, 10, 12, 0);

describe('dayBucket', () => {
  it('splits by local calendar day, with weeks starting on Monday', () => {
    expect(dayBucket(new Date(2026, 11, 10, 0, 1), THURSDAY_NOON)).toBe('today');
    expect(dayBucket(new Date(2026, 11, 9, 23, 59), THURSDAY_NOON)).toBe('yesterday');
    expect(dayBucket(new Date(2026, 11, 8, 9, 0), THURSDAY_NOON)).toBe('this-week');
    expect(dayBucket(new Date(2026, 11, 7, 0, 0), THURSDAY_NOON)).toBe('this-week');
    expect(dayBucket(new Date(2026, 11, 6, 23, 59), THURSDAY_NOON)).toBe('older');
  });

  it('on a Monday, two days back is already last week', () => {
    const monday = new Date(2026, 11, 7, 9, 0);
    expect(dayBucket(new Date(2026, 11, 6, 9, 0), monday)).toBe('yesterday');
    expect(dayBucket(new Date(2026, 11, 5, 9, 0), monday)).toBe('older');
  });

  it('treats a time ahead of the clock as today and a bad date as older', () => {
    expect(dayBucket(new Date(2026, 11, 10, 12, 5), THURSDAY_NOON)).toBe('today');
    expect(dayBucket(new Date('not a date'), THURSDAY_NOON)).toBe('older');
  });
});

describe('groupByDay', () => {
  it('keeps the given order inside each group and drops empty groups', () => {
    const rows = [
      { id: 'a', at: new Date(2026, 11, 10, 11).toISOString() },
      { id: 'b', at: new Date(2026, 11, 10, 8).toISOString() },
      { id: 'c', at: new Date(2026, 11, 8, 8).toISOString() },
      { id: 'd', at: new Date(2026, 10, 30, 8).toISOString() },
      { id: 'e', at: null },
    ];
    expect(
      groupByDay(rows, THURSDAY_NOON).map(({ bucket, rows: list }) => ({
        bucket,
        ids: list.map((row) => row.id),
      })),
    ).toEqual([
      { bucket: 'today', ids: ['a', 'b'] },
      { bucket: 'this-week', ids: ['c'] },
      { bucket: 'older', ids: ['d', 'e'] },
    ]);
  });
});

describe('compactRelativeTime', () => {
  const ago = (ms: number) => new Date(THURSDAY_NOON.getTime() - ms);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it('reads minutes, hours and days, then a short date', () => {
    expect(compactRelativeTime(ago(20_000), THURSDAY_NOON, 'en-US', 'now')).toBe('now');
    expect(compactRelativeTime(ago(5 * MIN), THURSDAY_NOON, 'en-US', 'now')).toBe('5m');
    expect(compactRelativeTime(ago(3 * HOUR + 59 * MIN), THURSDAY_NOON, 'en-US', 'now')).toBe('3h');
    expect(compactRelativeTime(ago(2 * DAY), THURSDAY_NOON, 'en-US', 'now')).toBe('2d');
    expect(compactRelativeTime(ago(9 * DAY), THURSDAY_NOON, 'en-US', 'now')).toBe('Dec 1');
    expect(
      compactRelativeTime(new Date(2025, 11, 30, 12), new Date(2026, 0, 9, 12), 'en-US', 'now'),
    ).toBe('Dec 30, 2025');
  });

  it('localizes the units', () => {
    expect(compactRelativeTime(ago(5 * MIN), THURSDAY_NOON, 'zh-CN', '刚刚')).toBe('5分钟');
    expect(compactRelativeTime(ago(2 * DAY), THURSDAY_NOON, 'zh-CN', '刚刚')).toBe('2天');
  });

  it('reads a time ahead of the clock as now, and a bad date as nothing', () => {
    expect(compactRelativeTime(ago(-HOUR), THURSDAY_NOON, 'en-US', 'now')).toBe('now');
    expect(compactRelativeTime(new Date('x'), THURSDAY_NOON, 'en-US', 'now')).toBe('');
  });
});

describe('spokenRelativeTime', () => {
  it('says the same moment in words', () => {
    const at = new Date(THURSDAY_NOON.getTime() - 5 * 60_000);
    expect(spokenRelativeTime(at, THURSDAY_NOON, 'en-US')).toBe('5 minutes ago');
    const yesterday = new Date(THURSDAY_NOON.getTime() - 26 * 3_600_000);
    expect(spokenRelativeTime(yesterday, THURSDAY_NOON, 'en-US')).toBe('yesterday');
  });
});
