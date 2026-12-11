import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAppI18nDomains } from './i18n/catalog.js';
import { buildProfileChart } from './profile-chart.js';
import type {
  ProfileBucketRating,
  ProfilePuzzleRating,
  ProfileRatingHistoryPoint,
} from './profile-model.js';

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1, 12);

function history(days: readonly number[], startsSegment: readonly number[] = []) {
  return days.map(
    (day, index): ProfileRatingHistoryPoint => ({
      endedAt: new Date(START + day * DAY).toISOString(),
      ratingBefore: 1500 + index * 10,
      ratingAfter: 1510 + index * 10,
      startsSegment: startsSegment.includes(index),
    }),
  );
}

function bucket(
  variant: ProfileBucketRating['variant'],
  games: number,
  overrides: Partial<ProfileBucketRating> = {},
): ProfileBucketRating {
  return {
    variant,
    timeClass: 'blitz',
    eloRating: 1600,
    ratedGamesPlayed: games,
    totalGamesPlayed: games,
    provisional: false,
    ...overrides,
  };
}

const xiangqiPuzzles: ProfilePuzzleRating = {
  variant: 'xiangqi',
  rating: 1520,
  provisional: false,
  solved: 12,
  attempts: 15,
};

type Options = Parameters<typeof buildProfileChart>[0];

function chart(overrides: Partial<Options> = {}) {
  const loadGameHistory = vi.fn(overrides.loadGameHistory ?? (async () => []));
  const loadPuzzleHistory = vi.fn(overrides.loadPuzzleHistory ?? (async () => []));
  const handle = buildProfileChart({
    ratings: [],
    puzzleRatings: [],
    locale: 'en',
    ...overrides,
    loadGameHistory,
    loadPuzzleHistory,
  });
  return { ...handle, loadGameHistory, loadPuzzleHistory };
}

const lines = (root: Element) =>
  [...root.querySelectorAll('.pf-chart-line')].map((line) =>
    line
      .getAttribute('points')!
      .trim()
      .split(/\s+/)
      .map((pair) => Number(pair.split(',')[0])),
  );
const dots = (root: Element) =>
  [...root.querySelectorAll('.pf-chart-dot')].filter(
    (dot) => dot.getAttribute('visibility') !== 'hidden',
  );
const emptyText = (root: Element) => root.querySelector('.pf-chart-empty')?.textContent;
const picker = (root: Element) => root.querySelector<HTMLSelectElement>('select.pf-chart-name')!;
const rangeLabels = (root: Element) =>
  root.querySelector<HTMLElement>('.pf-ranges')!.hidden
    ? []
    : [...root.querySelectorAll('.pf-range')].map((button) => button.textContent);

beforeAll(async () => {
  await loadAppI18nDomains();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('profile rating chart', () => {
  it('stands empty, with its frame and scale, for a player with no rating', async () => {
    const { el } = chart();
    await vi.waitFor(() => expect(emptyText(el)).toBe('No rating history yet'));
    expect(el.querySelectorAll('.pf-chart-grid')).toHaveLength(5);
    expect(lines(el)).toEqual([]);
    expect(dots(el)).toEqual([]);
    expect(el.querySelector('.pf-chart-name')).toBeNull();
    expect(rangeLabels(el)).toEqual([]);
  });

  it('draws one or two points as history', async () => {
    const one = chart({
      ratings: [bucket('xiangqi', 1)],
      loadGameHistory: async () => history([0]),
    });
    await vi.waitFor(() => expect(dots(one.el)).toHaveLength(1));
    expect(emptyText(one.el)).toBeUndefined();
    expect(one.el.querySelector('.pf-chart-name')?.textContent).toBe('Xiangqi');

    const two = chart({
      ratings: [bucket('xiangqi', 2)],
      loadGameHistory: async () => history([0, 1]),
    });
    await vi.waitFor(() => expect(lines(two.el)).toHaveLength(1));
    expect(lines(two.el)[0]).toHaveLength(2);
  });

  it('places each point by its date, and breaks the line at a server-marked gap', async () => {
    const { el } = chart({
      puzzleRatings: [xiangqiPuzzles],
      loadPuzzleHistory: async () => history([0, 10, 40], [0]),
    });
    await vi.waitFor(() => expect(lines(el)).toHaveLength(1));
    const [first, second, third] = lines(el)[0]!;
    expect((third! - second!) / (second! - first!)).toBeCloseTo(3, 1);

    const gap = chart({
      puzzleRatings: [xiangqiPuzzles],
      loadPuzzleHistory: async () => history([0, 1, 20, 21, 40], [0, 2, 4]),
    });
    await vi.waitFor(() => expect(lines(gap.el)).toHaveLength(2));
    // The last segment is a single point, which a line cannot show.
    expect(dots(gap.el)).toHaveLength(1);
  });

  it('opens on the rating with the most history, over puzzles and games', async () => {
    const puzzlesWin = chart({
      ratings: [bucket('xiangqi', 2), bucket('jieqi', 1)],
      puzzleRatings: [xiangqiPuzzles],
      loadGameHistory: async () => history([0, 1]),
      loadPuzzleHistory: async () => history([0, 1, 2]),
    });
    await vi.waitFor(() => expect(picker(puzzlesWin.el).value).toBe('puzzles:xiangqi'));
    // Only the most-played pool is read to decide; the rest wait to be picked.
    expect(puzzlesWin.loadGameHistory.mock.calls).toEqual([['xiangqi', 'blitz']]);
    expect([...picker(puzzlesWin.el).options].map((option) => option.textContent)).toEqual([
      'Xiangqi puzzles',
      'Xiangqi',
      'Jieqi',
    ]);

    const gamesWin = chart({
      ratings: [bucket('xiangqi', 4, { timeClass: 'rapid' })],
      puzzleRatings: [xiangqiPuzzles],
      loadGameHistory: async () => history([0, 1, 2, 3]),
      loadPuzzleHistory: async () => history([0]),
    });
    await vi.waitFor(() => expect(picker(gamesWin.el).value).toBe('game:xiangqi:rapid'));
    expect(lines(gamesWin.el)[0]).toHaveLength(4);
  });

  it('opens on the game named in the address instead', async () => {
    const { el, loadPuzzleHistory } = chart({
      ratings: [bucket('xiangqi', 9), bucket('jieqi', 2)],
      puzzleRatings: [xiangqiPuzzles],
      initialVariant: 'jieqi',
      loadGameHistory: async (variant) => (variant === 'jieqi' ? history([0, 1]) : history([0])),
    });
    await vi.waitFor(() => expect(lines(el)).toHaveLength(1));
    expect(picker(el).value).toBe('game:jieqi:blitz');
    expect(loadPuzzleHistory).not.toHaveBeenCalled();
  });

  it('offers ranges only over a history long enough to cut', async () => {
    const short = chart({
      ratings: [bucket('xiangqi', 3)],
      loadGameHistory: async () => history([0, 20, 59]),
    });
    await vi.waitFor(() => expect(lines(short.el)).toHaveLength(1));
    expect(rangeLabels(short.el)).toEqual([]);

    const long = chart({
      ratings: [bucket('xiangqi', 6)],
      loadGameHistory: async () => history([0, 100, 200, 280, 300, 310]),
    });
    await vi.waitFor(() => expect(rangeLabels(long.el)).toEqual(['1M', '3M', 'ALL']));
    expect(lines(long.el)[0]).toHaveLength(6);
    const month = [...long.el.querySelectorAll<HTMLButtonElement>('.pf-range')][0]!;
    month.click();
    expect(lines(long.el)[0]).toHaveLength(3);
    expect(
      [...long.el.querySelectorAll('.pf-range')].map((button) =>
        button.getAttribute('aria-pressed'),
      ),
    ).toEqual(['true', 'false', 'false']);
  });

  it('draws the empty chart when a history cannot be read, and asks again when picked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let fail = true;
    const { el, showVariant, loadGameHistory } = chart({
      ratings: [bucket('xiangqi', 3)],
      loadGameHistory: async () => {
        if (fail) throw new Error('offline');
        return history([0, 1, 2]);
      },
    });
    await vi.waitFor(() => expect(emptyText(el)).toBe('No rating history yet'));
    fail = false;
    expect(showVariant('xiangqi')).toBe(true);
    await vi.waitFor(() => expect(lines(el)[0]).toHaveLength(3));
    expect(loadGameHistory).toHaveBeenCalledTimes(2);
  });

  it('drops a slow answer for a rating the viewer has left', async () => {
    let answerXiangqi: (points: ProfileRatingHistoryPoint[]) => void = () => {};
    const { el, showVariant } = chart({
      ratings: [bucket('xiangqi', 3), bucket('jieqi', 2)],
      initialVariant: 'xiangqi',
      loadGameHistory: (variant) =>
        variant === 'xiangqi'
          ? new Promise((resolve) => {
              answerXiangqi = resolve;
            })
          : Promise.resolve(history([0, 1])),
    });
    showVariant('jieqi');
    await vi.waitFor(() => expect(lines(el)[0]).toHaveLength(2));
    answerXiangqi(history([0, 1, 2, 3, 4]));
    await new Promise((resolve) => setTimeout(resolve));
    expect(lines(el)[0]).toHaveLength(2);
    expect(picker(el).value).toBe('game:jieqi:blitz');
  });

  it('stays put for a game that has no rating', () => {
    const { showVariant, showPuzzles } = chart({
      ratings: [bucket('jieqi', 0, { eloRating: null })],
    });
    expect(showVariant('jieqi')).toBe(false);
    expect(showVariant('ffq-banqi')).toBe(false);
    expect(showPuzzles('xiangqi')).toBe(false);
  });
});
