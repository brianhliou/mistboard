import { describe, expect, it } from 'vitest';
import { articles } from './articles-data.js';

// At most one new article goes live per calendar day (set 2026-10-10), and from
// 2026-10-17 only on a Tuesday or a Friday (Brian, 2026-10-11: two reviews a
// week, not seven; the four already dated 10-12 to 10-16 keep their days). When an article is ready, date it into the next free slot;
// a future date goes live on its own at 09:00 Pacific (articles/publish-time.ts),
// so spreading them out costs no extra ship. News entries are not limited.
// From 2026-11-11 Wednesday is a third slot (decided 2026-11-11: the site was
// already averaging about 2.5 a week through exceptions, and ready articles were
// queuing nine days out); still at most one a day.
// Dates before each rule are history and are left alone.
const ONE_A_DAY_FROM = '2026-10-10';
const TUESDAY_FRIDAY_FROM = '2026-10-17';
const WEDNESDAY_FROM = '2026-11-11';
// Off-day dates Brian approved one at a time, with the day and his reason. Each
// still counts against the one-a-day test.
const OFF_DAY_EXCEPTIONS: Readonly<Record<string, string>> = {
  // Brian, 2026-10-17: pull the challenge up next to the bot it is about, which
  // shipped that evening; Monday had no article, and the next free slot was 11-03.
  'general-blunder-challenge': '2026-10-19',
  // Brian, 2026-11-04: "pull up ab-jchess even earlier, maybe break schedule. The
  // xiangqi player deep dive as well." AB-JChess goes out with the 11-04 09:00 ship,
  // Tang Dan the day after, and the board how-to keeps Friday 11-06 to itself.
  'ab-jchess-vs-jqe': '2026-11-04',
  'tang-dan': '2026-11-05',
  // Decided 2026-11-06: the 10,000 games post goes out the day after the count
  // crosses, whatever the weekday.
  'ten-thousand-games': '2026-11-08',
};

// How-tos for a launched feature and engineering posts that share a day with a
// deep dive; they show up in a different homepage row (Brian, 2026-10-26: "if
// they are a regular/engineering post and a xiangqi deep dive on the same day,
// that is more ok"). Each names the day it shares.
const SHARED_DAY_EXCEPTIONS: Readonly<Record<string, string>> = {};

// A translation published at its own slug (the Vietnamese pages, `sourceLang`
// set) is not a new article: it is off the blog index and is scheduled on its
// own (decided 2026-12-02), so it takes no slot and shares days freely.
function publishedDays(from: string): [slug: string, day: string][] {
  return articles
    .filter((a) => a.kind === 'article' && a.status === 'published' && !a.sourceLang)
    .map((a): [string, string] => [a.slug, a.publishedAt ?? ''])
    .filter(([, day]) => day >= from);
}

function weekday(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

function isSlotDay(day: string): boolean {
  const d = weekday(day);
  return d === 2 || d === 5 || (d === 3 && day >= WEDNESDAY_FROM);
}

describe('article schedule', () => {
  it('puts at most one published article on each day', () => {
    const byDay = new Map<string, string[]>();
    for (const [slug, day] of publishedDays(ONE_A_DAY_FROM)) {
      if (SHARED_DAY_EXCEPTIONS[slug] === day) continue;
      byDay.set(day, [...(byDay.get(day) ?? []), slug]);
    }
    const crowded = [...byDay].filter(([, slugs]) => slugs.length > 1);
    expect(crowded, 'move all but one to the next free Tuesday, Wednesday or Friday').toEqual([]);
  });

  it('publishes only on a Tuesday, Wednesday or Friday', () => {
    const offDay = publishedDays(TUESDAY_FRIDAY_FROM).filter(
      ([slug, day]) => !isSlotDay(day) && OFF_DAY_EXCEPTIONS[slug] !== day,
    );
    expect(offDay, 'date it the next free Tuesday, Wednesday or Friday').toEqual([]);
  });

  it('opens Wednesday from 2026-11-11 only', () => {
    expect(isSlotDay('2026-11-18')).toBe(true);
    expect(isSlotDay('2026-11-04')).toBe(false);
    expect(isSlotDay('2026-11-19')).toBe(false);
    expect(isSlotDay('2026-11-17')).toBe(true);
  });

  it('reads weekdays from the calendar date, not the local clock', () => {
    expect(weekday('2026-10-13')).toBe(2);
    expect(weekday('2026-10-16')).toBe(5);
    expect(weekday('2026-10-11')).toBe(0);
  });
});
