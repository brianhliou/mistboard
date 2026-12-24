import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPostHogInstance } from '../analytics.js';
import { writeSignedInHint } from '../signed-in-state.js';
import { bringGuestPuzzles, guestRatingPrompt, newRatingCard } from './rating-prompt.js';
import { loadGuestPuzzles, recordGuestPuzzle } from './storage.js';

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
    expect(
      [...card.querySelectorAll('.puzzle-rating-prompt-tile')].map((el) => el.textContent),
    ).toEqual(['1440Hardest you solved', '?Your rating']);
  });

  it('counts only the last 24 hours, for the card and for the hardest solve', () => {
    recordGuestPuzzle({ id: 'yesterday', rating: 2500, solved: true }, Date.now() - DAY - 1);
    solve(4);
    expect(draw()).toBeNull();
    solve(1, Date.now(), 4);
    expect(draw()?.querySelector('strong')?.textContent).toBe('1440');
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
  const tiles = (card: HTMLElement) =>
    [...card.querySelectorAll('.puzzle-rating-prompt-tile')].map((el) => el.textContent);

  it('puts the rating where the question mark was and asks for nothing', () => {
    const card = newRatingCard(rating, 2615);
    expect(tiles(card)).toEqual(['2615Hardest you solved', '2235?Your rating']);
    expect(card.querySelector('a, button')).toBeNull();
    expect(events()).toEqual([]);
  });

  it('shows the rating alone when every guest puzzle was missed', () => {
    expect(tiles(newRatingCard({ ...rating, provisional: false }, null))).toEqual([
      '2235Your rating',
    ]);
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
    expect(onImported.mock.calls).toEqual([[1440, false]]);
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
    await vi.waitFor(() => expect(onLate.mock.calls).toEqual([[1440, true]]));
  });
});
