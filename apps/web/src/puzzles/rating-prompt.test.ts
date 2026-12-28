import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPostHogInstance } from '../analytics.js';
import { writeSignedInHint } from '../signed-in-state.js';
import {
  bringGuestPuzzles,
  guestRatingPrompt,
  newRatingCard,
  weeklyEmailCard,
} from './rating-prompt.js';
import { type GuestPuzzle, loadGuestPuzzles, recordGuestPuzzle } from './storage.js';

// This test environment has no localStorage of its own.
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const capture = vi.fn();
let appearance = 0;
const draw = () => guestRatingPrompt(`appearance-${++appearance}`);
const events = () =>
  capture.mock.calls
    .filter(
      ([name]) => String(name).startsWith('signin_prompt') || name === 'guest_puzzles_imported',
    )
    .map(([name, props]) => [name, props]);

function solve(count: number, at = Date.now(), from = 0): void {
  for (let index = from; index < from + count; index += 1) {
    recordGuestPuzzle({ id: `p${index}`, rating: 1400 + index * 10, solved: true }, at);
  }
}

// What the chart says, left to right: "1440 solved", bold ones starred, and
// each tick's height.
const ticks = (card: HTMLElement) =>
  [...card.querySelectorAll<HTMLElement>('.puzzle-rating-chart-puzzle')].map((column) => {
    const mark = column.querySelector('.puzzle-rating-chart-mark')!;
    const hardest = column.classList.contains('puzzle-rating-chart-puzzle--hardest') ? '*' : '';
    return `${column.textContent}${hardest} ${mark.getAttribute('aria-label')}`;
  });
const heights = (card: HTMLElement) =>
  [...card.querySelectorAll<HTMLElement>('.puzzle-rating-chart-puzzle')].map((column) =>
    Number(column.style.getPropertyValue('--at')),
  );
const yours = (card: HTMLElement) => card.querySelector('.puzzle-rating-chart-yours')?.textContent;
const caption = (card: HTMLElement) =>
  card.querySelector('.puzzle-rating-chart > .puzzle-rating-chart-caption')?.textContent;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/puzzles/xq-1');
  capture.mockReset();
  setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
});

afterEach(() => {
  setPostHogInstance({ capture: vi.fn(), identify: vi.fn(), reset: vi.fn() });
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('the rating card', () => {
  it('comes with the fifth solve, not the fourth, and misses do not count', () => {
    solve(4);
    recordGuestPuzzle({ id: 'missed', rating: 2400, solved: false });
    expect(draw()).toBeNull();
    solve(1, Date.now(), 4);
    const card = draw()!;
    expect(yours(card)).toBe('?Your rating');
  });

  it('draws the last five puzzles in order, higher for harder, misses included', () => {
    solve(5);
    recordGuestPuzzle({ id: 'missed', rating: 1900, solved: false });
    recordGuestPuzzle({ id: 'last', rating: 1500, solved: true });
    const card = draw()!;
    expect(ticks(card)).toEqual([
      '1420 solved',
      '1430 solved',
      '1440 solved',
      '1900 failed',
      '1500* solved',
    ]);
    expect(caption(card)).toBe('Your last 5 puzzles');
    const [first, , , missed, last] = heights(card);
    expect(first).toBe(0);
    expect(missed).toBe(1);
    expect(last).toBeCloseTo(80 / 480, 2);
  });

  it('does not stretch near-equal puzzles over the whole height', () => {
    for (let index = 0; index < 5; index += 1) {
      recordGuestPuzzle({ id: `same-${index}`, rating: 1500, solved: true });
    }
    expect(heights(draw()!)).toEqual([0.5, 0.5, 0.5, 0.5, 0.5]);
  });

  it('counts only the last 24 hours, for the card and for its ticks', () => {
    recordGuestPuzzle({ id: 'yesterday', rating: 2500, solved: true }, Date.now() - DAY - 1);
    solve(4);
    expect(draw()).toBeNull();
    solve(1, Date.now(), 4);
    expect(ticks(draw()!)).toHaveLength(5);
    expect(draw()?.textContent).not.toContain('2500');
  });

  it('is never shown to a signed-in player', () => {
    solve(6);
    writeSignedInHint(true);
    expect(draw()).toBeNull();
  });

  it('goes to Register and to sign in, both returning to this puzzle', () => {
    solve(5);
    const card = draw()!;
    const register = card.querySelector<HTMLAnchorElement>('.puzzle-rating-prompt-register')!;
    const signIn = card.querySelector<HTMLAnchorElement>('.puzzle-rating-prompt-signin')!;
    expect(register.textContent).toBe('Get your puzzle rating');
    expect(register.getAttribute('href')).toBe(
      '/account?tab=register&referrer=%2Fpuzzles%2Fxq-1&source=puzzle-rating',
    );
    expect(signIn.getAttribute('href')).toBe(
      '/account?tab=login&referrer=%2Fpuzzles%2Fxq-1&source=puzzle-rating',
    );
    for (const link of [register, signIn]) {
      link.addEventListener('click', (event) => event.preventDefault());
      link.click();
    }
    expect(events()).toEqual([
      ['signin_prompt_shown', expect.objectContaining({ prompt: 'puzzle-rating' })],
      [
        'signin_prompt_clicked',
        expect.objectContaining({ prompt: 'puzzle-rating', action: 'register' }),
      ],
      [
        'signin_prompt_clicked',
        expect.objectContaining({ prompt: 'puzzle-rating', action: 'signin' }),
      ],
    ]);
  });

  it('counts one appearance however often the page redraws it', () => {
    solve(5);
    guestRatingPrompt('same-puzzle');
    guestRatingPrompt('same-puzzle');
    guestRatingPrompt('next-puzzle');
    expect(events()).toHaveLength(2);
  });

  it('stays away for 30 days after Not now', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    solve(5);
    const card = draw()!;
    document.body.append(card);
    card.querySelector<HTMLButtonElement>('.puzzle-rating-prompt-dismiss')!.click();
    expect(card.isConnected).toBe(false);
    expect(events().at(-1)).toEqual([
      'signin_prompt_dismissed',
      expect.objectContaining({ prompt: 'puzzle-rating' }),
    ]);
    expect(draw()).toBeNull();

    vi.setSystemTime(1_800_000_000_000 + 30 * DAY - HOUR);
    solve(5, Date.now(), 10);
    expect(draw()).toBeNull();
    vi.setSystemTime(1_800_000_000_000 + 30 * DAY);
    expect(draw()).not.toBeNull();
  });
});

describe('the card once the account has a rating', () => {
  const rating = { rating: 2235, provisional: true } as Parameters<typeof newRatingCard>[0];
  const puzzle = (value: number, solved = true): GuestPuzzle => ({
    id: `p-${value}`,
    rating: value,
    at: 0,
    solved,
  });
  const ratingHeight = (card: HTMLElement) =>
    Number(card.querySelector<HTMLElement>('.puzzle-rating-chart')!.style.getPropertyValue('--at'));

  it('puts the rating where the question mark was, at its own height, and asks for nothing', () => {
    const card = newRatingCard(
      rating,
      [1835, 2035, 2615, 2135, 1935, 2435].map((r) => puzzle(r)),
    );
    expect(ticks(card)).toEqual([
      '2035 solved',
      '2615* solved',
      '2135 solved',
      '1935 solved',
      '2435 solved',
    ]);
    expect(yours(card)).toBe('2235?Your rating');
    expect(ratingHeight(card)).toBeCloseTo(300 / 680, 2);
    expect(card.querySelector('a, button')).toBeNull();
    expect(events()).toEqual([]);
  });

  it('stays on the scale above or below every puzzle, and counts fewer than five', () => {
    const above = newRatingCard({ ...rating, provisional: false }, [puzzle(1800), puzzle(1900)]);
    expect(yours(above)).toBe('2235Your rating');
    expect(ratingHeight(above)).toBe(1);
    expect(caption(above)).toBe('Your last 2 puzzles');
    const below = newRatingCard({ ...rating, rating: 1400 }, [puzzle(1900, false)]);
    expect(ratingHeight(below)).toBe(0);
    expect(ticks(below)).toEqual(['1900 failed']);
    expect(caption(below)).toBe('Your last puzzle');
  });
});

describe('bringing guest puzzles into an account', () => {
  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  it('asks only when signed in and this browser has recent guest puzzles', async () => {
    const fetchMock = vi.fn(async () => answer({ solved: 5, missed: 0 }));
    vi.stubGlobal('fetch', fetchMock);
    solve(5);
    await bringGuestPuzzles(vi.fn());
    window.localStorage.clear();
    writeSignedInHint(true);
    solve(5, Date.now() - DAY - 1);
    await bringGuestPuzzles(vi.fn());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the browser id and no results, then forgets the list', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      answer({ solved: 5, missed: 1 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    solve(5);
    writeSignedInHint(true);
    const onImported = vi.fn();
    await bringGuestPuzzles(onImported);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/puzzles/guest-import');
    expect(Object.keys(JSON.parse(String(init?.body)))).toEqual(['deviceId']);
    expect(loadGuestPuzzles()).toEqual([]);
    expect(onImported).toHaveBeenCalledTimes(1);
    const [puzzles, late] = onImported.mock.calls[0]!;
    expect(puzzles.map((entry: GuestPuzzle) => entry.rating)).toEqual([
      1400, 1410, 1420, 1430, 1440,
    ]);
    expect(late).toBe(false);
    expect(events()).toEqual([
      ['guest_puzzles_imported', expect.objectContaining({ solved: 5, missed: 1 })],
    ]);
  });

  it('counts no import when the account took none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer({ solved: 0, missed: 0 })),
    );
    solve(5);
    writeSignedInHint(true);
    const onImported = vi.fn();
    await bringGuestPuzzles(onImported);
    expect(onImported).not.toHaveBeenCalled();
    expect(events()).toEqual([]);
    expect(loadGuestPuzzles()).toEqual([]);
  });

  it.each([
    ['a server error', async () => answer({ error: 'x' }, 500)],
    [
      'no network',
      async () => {
        throw new TypeError('offline');
      },
    ],
  ])('keeps the list after %s, so the next visit asks again', async (_label, respond) => {
    vi.stubGlobal('fetch', vi.fn(respond));
    solve(5);
    writeSignedInHint(true);
    await bringGuestPuzzles(vi.fn());
    expect(loadGuestPuzzles()).toHaveLength(5);
    expect(events()).toEqual([]);
  });

  it('stops holding the page after four seconds and reports a late answer', async () => {
    vi.useFakeTimers();
    let respond: (response: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))),
    );
    solve(5);
    writeSignedInHint(true);
    const onLate = vi.fn();
    const waited = bringGuestPuzzles(onLate);
    await vi.advanceTimersByTimeAsync(4000);
    await waited;
    expect(onLate).not.toHaveBeenCalled();
    respond(answer({ solved: 5, missed: 0 }));
    await vi.waitFor(() => expect(onLate).toHaveBeenCalledTimes(1));
    expect(onLate.mock.calls[0]?.[0]).toHaveLength(5);
    expect(onLate.mock.calls[0]?.[1]).toBe(true);
  });
});

describe('the weekly email line', () => {
  const at = (day: number) => new Date(2027, 0, day, 12);
  const solves = (count: number) =>
    Array.from({ length: count }, () => weeklyEmailCard(`weekly-${++appearance}`) !== null);

  beforeEach(() => {
    vi.useFakeTimers();
    writeSignedInHint(true);
    window.localStorage.setItem(
      'mb_cached_user',
      JSON.stringify({ id: 'u1', emailVerified: true }),
    );
  });

  it('comes on the third solve of a day, once, and on three days at most', () => {
    vi.setSystemTime(at(1));
    expect(solves(6)).toEqual([false, false, true, false, false, false]);
    vi.setSystemTime(at(2));
    expect(solves(4)).toEqual([false, false, true, false]);
    vi.setSystemTime(at(3));
    expect(solves(2)).toEqual([false, false]);
    vi.setSystemTime(at(4));
    expect(solves(3)).toEqual([false, false, true]);
    vi.setSystemTime(at(5));
    expect(solves(6)).not.toContain(true);
  });

  it('stays with its puzzle when the page rebuilds, and counts that puzzle once', () => {
    vi.setSystemTime(at(1));
    for (let index = 0; index < 5; index += 1) expect(weeklyEmailCard('same')).toBeNull();
    solves(1);
    const third = `weekly-${++appearance}`;
    expect(weeklyEmailCard(third)).not.toBeNull();
    expect(weeklyEmailCard(third)).not.toBeNull();
    expect(capture.mock.calls.filter(([name]) => name === 'weekly_email_offer')).toEqual([
      ['weekly_email_offer', { action: 'shown' }],
    ]);
  });

  it('is never shown where it could not be kept rare', () => {
    vi.setSystemTime(at(1));
    window.localStorage.setItem = () => {
      throw new Error('full');
    };
    expect(solves(5)).not.toContain(true);
  });

  it('is not for a signed-out visitor', () => {
    writeSignedInHint(false);
    expect(solves(5)).not.toContain(true);
  });
});
