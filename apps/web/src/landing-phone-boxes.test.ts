import { XIANGQI_PUZZLES } from '@mistboard/game';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeDailyPuzzle } from './home-puzzle-widget.js';
import { loadLandingContent } from './landing.js';
import type { ForumTopicSummary } from './landing-forum-preview.js';
import {
  buildLandingPhoneForum,
  buildLandingPhonePlayAgain,
  buildLandingPhonePuzzle,
  PHONE_FORUM_FRESH_MS,
} from './landing-phone-boxes.js';
import { fallbackPlayableEngines } from './landing-play.js';

// Phone home boxes (#1437): Play again, the day's puzzle, the forum's latest.
beforeAll(() => loadLandingContent());

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  fetchSpy = vi.fn(async () => new Response('', { status: 503 }));
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('phone Play again', () => {
  const remember = (record: unknown): void =>
    window.localStorage.setItem('mistboard:last-bot-game', JSON.stringify(record));

  it('is absent for a browser with no last bot game', () => {
    expect(
      buildLandingPhonePlayAgain('en', fallbackPlayableEngines(), { rostersKnown: true }),
    ).toBe(null);
  });

  it('names the variant, level and pace of the last bot game, and starts it again', async () => {
    remember({
      gameSpecId: 'jieqi',
      botId: 'pikafish-jieqi-level-5',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
    fetchSpy.mockImplementation(async () =>
      Response.json({ url: '/jieqi/room-1' }, { status: 201 }),
    );
    const row = buildLandingPhonePlayAgain('en', fallbackPlayableEngines(), {
      rostersKnown: false,
    });
    expect(row?.tagName).toBe('BUTTON');
    expect(row?.querySelector('.landing-phone-play-again-title')?.textContent).toBe('Play again');
    const detail = row?.querySelector('.landing-phone-play-again-detail')?.textContent ?? '';
    expect(detail).toContain('Jieqi');
    expect(detail).toContain('Pikafish Level 5');
    expect(detail).toContain('5+5');
    expect(detail).not.toContain('—');

    document.body.append(row!);
    row!.click();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    // The same request as the desktop panel's Play again.
    expect(JSON.parse(String(init.body))).toMatchObject({
      mode: 'pve',
      botId: 'pikafish-level-5',
      gameSpecId: 'jieqi',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
  });

  it('is absent for a pace the homepage has no preset for', () => {
    remember({
      gameSpecId: 'xiangqi',
      botId: 'fairy-stockfish-level-4',
      timeControl: { initialMs: 420_000, incrementMs: 0 },
    });
    expect(
      buildLandingPhonePlayAgain('en', fallbackPlayableEngines(), { rostersKnown: true }),
    ).toBeNull();
  });
});

describe('phone puzzle box', () => {
  const puzzle = XIANGQI_PUZZLES[0]!;
  const daily = (): HomeDailyPuzzle => ({
    daily: {
      day: '2026-12-15',
      persisted: true,
      selectedAt: '2026-12-15T00:00:00.000Z',
      slot: 'homepage',
      source: 'auto',
    },
    puzzle: {
      id: puzzle.id,
      variant: puzzle.variant,
      title: puzzle.title,
      sideToMove: puzzle.initial.status.type === 'playing' ? puzzle.initial.status.turn : null,
      goal: puzzle.goal,
      themes: [...puzzle.themes],
      solutionPlyCount: puzzle.solution.length,
      initial: puzzle.initial,
    },
  });

  it('shows the board, the side to move and Solve, linking the puzzle, and books nothing', () => {
    const box = buildLandingPhonePuzzle(daily(), 'en');
    expect(box.tagName).toBe('A');
    expect(box.getAttribute('href')).toBe(`/puzzles/${encodeURIComponent(puzzle.id)}`);
    expect(box.querySelector('.landing-phone-puzzle-board svg')).not.toBeNull();
    expect(box.querySelector('.landing-phone-puzzle-title')?.textContent).toBe("Today's puzzle");
    const turn = daily().puzzle.sideToMove === 'black' ? 'Black' : 'Red';
    expect(box.querySelector('.landing-phone-puzzle-turn')?.textContent).toBe(`${turn} to move`);
    expect(box.querySelector('.landing-phone-puzzle-solve')?.textContent).toBe('Solve');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('turns into one Solved today line once this browser has solved it', () => {
    window.localStorage.setItem('mistboard:puzzles:solved', JSON.stringify([puzzle.id]));
    const box = buildLandingPhonePuzzle(daily(), 'en');
    expect(box.classList).toContain('landing-phone-puzzle-solved');
    expect(box.querySelector('svg')).toBeNull();
    expect(box.querySelector('.landing-phone-puzzle-solved-label')?.textContent).toBe(
      'Solved today',
    );
    const more = box.querySelector('a.landing-phone-puzzle-more');
    expect(more?.getAttribute('href')).toBe('/puzzles');
    expect(more?.textContent).toBe('More puzzles');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('phone forum box', () => {
  const now = Date.parse('2026-12-15T12:00:00.000Z');
  const topic = (id: string, hoursAgo: number, postCount = 3): ForumTopicSummary => {
    const at = new Date(now - hoursAgo * 3_600_000).toISOString();
    return {
      id,
      slug: `topic-${id}`,
      title: `Topic ${id} with a long title that a phone row cuts with an ellipsis`,
      category: { slug: 'general', name: 'General' },
      latestPost: {
        post: { id: `p-${id}` },
        author: { handle: 'someone' } as never,
        createdAt: at,
      },
      postCount,
      pinned: false,
      locked: false,
      lastPostAt: at,
    };
  };

  it('is left out when there are no threads', () => {
    expect(buildLandingPhoneForum([], 'en', now)).toBeNull();
  });

  it('is left out when the newest thread is more than a week old', () => {
    const staleHours = PHONE_FORUM_FRESH_MS / 3_600_000 + 1;
    expect(
      buildLandingPhoneForum([topic('a', staleHours), topic('b', staleHours + 5)], 'en', now),
    ).toBeNull();
  });

  it('lists the three latest threads, newest first, with replies and age', () => {
    const box = buildLandingPhoneForum(
      [topic('old', 50), topic('new', 1, 2), topic('mid', 20), topic('older', 90)],
      'en',
      now,
    );
    expect(box).not.toBeNull();
    expect(box?.querySelector('.site-box-title, h2, h3')?.textContent).toContain('Forum');
    const rows = [
      ...(box?.querySelectorAll<HTMLAnchorElement>('.landing-phone-forum-topic') ?? []),
    ];
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.querySelector('.landing-phone-forum-title')?.textContent)).toEqual(
      ['new', 'mid', 'old'].map(
        (id) => `Topic ${id} with a long title that a phone row cuts with an ellipsis`,
      ),
    );
    expect(rows[0]?.querySelector('.landing-phone-forum-replies')?.textContent).toBe('1 reply');
    expect(rows[1]?.querySelector('.landing-phone-forum-replies')?.textContent).toBe('2 replies');
    expect(rows[0]?.querySelector('.landing-phone-forum-age')?.textContent).not.toBe('');
    expect(rows[0]?.getAttribute('href')).toContain('/forum/t/new/');
  });
});
