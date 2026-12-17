import { readFileSync } from 'node:fs';
import { XIANGQI_PUZZLES } from '@mistboard/game';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeDailyPuzzle } from './home-puzzle-widget.js';
import { localizedHref } from './i18n/locale.js';
import { loadLandingContent } from './landing.js';
import type { ForumTopicSummary } from './landing-forum-preview.js';
import {
  buildLandingPhoneForum,
  buildLandingPhonePlayAgain,
  buildLandingPhonePuzzle,
  cachedPhoneForumTopics,
  PHONE_FORUM_FRESH_MS,
  rememberPhoneForumTopics,
} from './landing-phone-boxes.js';
import { fallbackPlayableEngines } from './landing-play.js';

const trackMock = vi.hoisted(() => vi.fn());
vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  track: trackMock,
}));

// Phone home boxes (#1437): Play again, the day's puzzle, the forum's latest.
beforeAll(() => loadLandingContent());

/** Click a link without navigating jsdom away. */
function press(link: Element | null | undefined): void {
  link?.addEventListener('click', (event) => event.preventDefault());
  (link as HTMLElement | null | undefined)?.click();
}

/** The declarations of one landing.css rule, by its exact selector. */
function landingCssRule(selector: string): string {
  const css = readFileSync('src/landing.css', 'utf8');
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
}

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
  trackMock.mockClear();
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
    // The variant's marker leads the button, as on the desktop panel's row.
    const icon = row?.firstElementChild;
    expect(icon?.classList).toContain('landing-phone-play-again-marker');
    expect(icon?.querySelector('.variant-marker')).not.toBeNull();
    expect(row?.querySelector('.landing-phone-play-again-text')?.children).toHaveLength(2);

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

  it('gives way to Next level after a ladder win, and returns after a loss', () => {
    remember({
      gameSpecId: 'jieqi',
      botId: 'pikafish-jieqi-level-5',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
    const finished = (won: boolean): void =>
      window.localStorage.setItem(
        'mistboard:last-finished-game',
        JSON.stringify({
          last: {
            roomId: won ? 'room-won' : 'room-lost',
            gameSpecId: 'jieqi',
            mode: 'pve',
            won,
            engineId: 'pikafish-jieqi-level-5',
          },
          seen: [],
        }),
      );
    finished(true);
    expect(
      buildLandingPhonePlayAgain('en', fallbackPlayableEngines(), { rostersKnown: true }),
    ).toBeNull();
    finished(false);
    expect(
      buildLandingPhonePlayAgain('en', fallbackPlayableEngines(), { rostersKnown: true }),
    ).not.toBeNull();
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
    expect(box.querySelector('.landing-phone-puzzle-board svg')).not.toBeNull();
    expect(box.querySelector('.landing-phone-puzzle-title')?.textContent).toBe("Today's puzzle");
    const turn = daily().puzzle.sideToMove === 'black' ? 'Black' : 'Red';
    expect(box.querySelector('.landing-phone-puzzle-turn')?.textContent).toBe(`${turn} to move`);
    const solve = box.querySelector<HTMLAnchorElement>('a.landing-phone-puzzle-solve');
    expect(solve?.textContent).toBe('Solve');
    expect(solve?.getAttribute('href')).toBe(`/puzzles/${encodeURIComponent(puzzle.id)}`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fills the right column with the task, Solve and More puzzles, and no source year', () => {
    const mate = daily();
    mate.puzzle.goal = { type: 'checkmate', winner: 'black' };
    mate.puzzle.solutionPlyCount = 7;
    // Fields the API sends that stay off the box: the page hides the rating
    // until solved, and the source game's year is not the box's to show.
    Object.assign(mate.puzzle, {
      rating: 2052,
      sourceGame: { playedOn: '1996-10-28' },
      credit: { year: 1987 },
    });
    const box = buildLandingPhonePuzzle(mate, 'en');
    expect(box.querySelector('.landing-phone-puzzle-goal')?.textContent).toBe('Mate in 4');
    expect(
      [...box.querySelector('.landing-phone-puzzle-text')!.children].map((el) => el.className),
    ).toEqual([
      'landing-phone-puzzle-title',
      'landing-phone-puzzle-goal',
      'landing-phone-puzzle-turn',
      'landing-phone-puzzle-solve',
      'landing-phone-puzzle-more',
    ]);
    expect(box.textContent).not.toContain('2052');
    expect(box.textContent).not.toContain('1996');
    expect(box.textContent).not.toContain('1987');
    // Two separate links, never one inside the other.
    const links = [...box.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      `/puzzles/${encodeURIComponent(puzzle.id)}`,
      '/puzzles',
    ]);
    expect(links[1]?.textContent).toBe('More puzzles');
    expect(links.some((a) => a.querySelector('a'))).toBe(false);
    expect(box.textContent).not.toContain('—');

    const zh = buildLandingPhonePuzzle(mate, 'zh-Hans');
    expect(zh.textContent).not.toContain('1996');
    expect(zh.querySelector('.landing-phone-puzzle-more')?.getAttribute('href')).toBe(
      localizedHref('/puzzles', 'zh-Hans'),
    );
  });

  it('styles Solve filled and More puzzles outlined, one size, each at least 44px tall', () => {
    // The selector's last line: Biome wraps the long selector.
    const pair = landingCssRule(':is(.landing-phone-puzzle-solve, .landing-phone-puzzle-more)');
    expect(pair).toContain('min-height: 44px');
    expect(pair).toContain('align-self: stretch');
    expect(pair).toContain('border: 1px solid var(--site-accent)');
    expect(landingCssRule('.landing-demo .landing-phone-puzzle-solve')).toContain(
      'background: var(--site-accent-fill, var(--site-accent))',
    );
    const more = landingCssRule(
      '.landing-demo .landing-phone-puzzle-text .landing-phone-puzzle-more',
    );
    expect(more).toContain('background: transparent');
    // Above Solve's box-wide overlay, so the tap reaches More puzzles.
    expect(more).toContain('z-index: 1');
    // The solved line's More puzzles keeps a 44px tap height too.
    expect(
      landingCssRule('.landing-demo .landing-phone-puzzle-solved .landing-phone-puzzle-more'),
    ).toContain('min-height: 44px');
  });

  it('leaves the goal line out for a best-move puzzle', () => {
    const plain = daily();
    plain.puzzle.goal = { type: 'winning-advantage', winner: 'red' };
    const box = buildLandingPhonePuzzle(plain, 'en');
    expect(box.querySelector('.landing-phone-puzzle-goal')).toBeNull();
    expect(box.querySelector('.landing-phone-puzzle-more')).not.toBeNull();
  });

  it('reports a tap on the box and on More puzzles as separate events', () => {
    const box = buildLandingPhonePuzzle(daily(), 'en');
    press(box.querySelector('a.landing-phone-puzzle-solve'));
    expect(trackMock).toHaveBeenLastCalledWith('landing_row_item_clicked', {
      row: 'phone-puzzle',
      position: 1,
      href: `/puzzles/${encodeURIComponent(puzzle.id)}`,
    });
    press(box.querySelector('a.landing-phone-puzzle-more'));
    expect(trackMock).toHaveBeenLastCalledWith('landing_row_more_clicked', {
      row: 'phone-puzzle',
      href: '/puzzles',
    });
    expect(trackMock).toHaveBeenCalledTimes(2);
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
    press(more);
    expect(trackMock).toHaveBeenCalledWith('landing_row_more_clicked', {
      row: 'phone-puzzle',
      href: '/puzzles',
    });
  });
});

describe('phone forum box', () => {
  const now = Date.parse('2026-12-15T12:00:00.000Z');
  const topic = (id: string, hoursAgo: number, postCount = 3): ForumTopicSummary => {
    const at = new Date(now - hoursAgo * 3_600_000).toISOString();
    return {
      id,
      slug: `topic-${id}`,
      title: `Topic ${id} with a long title that wraps to a second line on a phone`,
      category: {
        slug: 'general',
        name: 'General',
        i18n: { 'zh-Hans': { name: '综合讨论' } },
      },
      latestPost: {
        post: { id: `p-${id}` },
        author: { handle: 'ana', displayName: 'Ana' },
        createdAt: at,
        excerpt: `The latest post in ${id}, cut by the server`,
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

  it('lists the two latest threads, newest first, each with its latest post and meta', () => {
    const box = buildLandingPhoneForum(
      [topic('old', 50), topic('new', 1, 2), topic('mid', 20), topic('older', 90)],
      'en',
      now,
    );
    expect(box).not.toBeNull();
    expect(box?.querySelector('.site-box-title, h2, h3')?.textContent).toBe('Active forum topics');
    const rows = [
      ...(box?.querySelectorAll<HTMLAnchorElement>('.landing-phone-forum-topic') ?? []),
    ];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.querySelector('.landing-phone-forum-title')?.textContent)).toEqual(
      ['new', 'mid'].map(
        (id) => `Topic ${id} with a long title that wraps to a second line on a phone`,
      ),
    );
    // Title, then the latest post naming its writer, then the meta.
    expect([...rows[0]!.children].map((el) => el.className)).toEqual([
      'landing-phone-forum-title hover-title',
      'landing-phone-forum-excerpt',
      'landing-phone-forum-meta',
    ]);
    expect(rows[0]?.querySelector('.landing-phone-forum-excerpt')?.textContent).toBe(
      'Ana: The latest post in new, cut by the server',
    );
    const meta = rows[0]?.querySelector('.landing-phone-forum-meta')?.textContent ?? '';
    expect(meta).toMatch(/^General · 1 reply · \S/);
    expect(meta).not.toContain('—');
    expect(rows[1]?.querySelector('.landing-phone-forum-replies')?.textContent).toBe('2 replies');
    expect(rows[0]?.querySelector('.landing-phone-forum-age')?.textContent).not.toBe('');
    expect(rows[0]?.getAttribute('href')).toContain('/forum/t/new/');
  });

  it('clamps the title and the latest post to two lines each, and the meta to one', () => {
    for (const selector of [
      '.landing-demo .landing-phone-forum-title',
      '.landing-demo .landing-phone-forum-excerpt',
    ]) {
      const rule = landingCssRule(selector);
      expect(rule).toContain('-webkit-line-clamp: 2;');
      expect(rule).not.toContain('nowrap');
    }
    expect(landingCssRule('.landing-demo .landing-phone-forum-meta')).toContain(
      'white-space: nowrap;',
    );
  });

  it('reports a tap on each thread by its position, and on the box header', () => {
    const box = buildLandingPhoneForum([topic('a', 1), topic('b', 2, 1)], 'en', now);
    const rows = [
      ...(box?.querySelectorAll<HTMLAnchorElement>('a.landing-phone-forum-topic') ?? []),
    ];
    press(rows[1]);
    expect(trackMock).toHaveBeenLastCalledWith('landing_row_item_clicked', {
      row: 'phone-forum',
      position: 2,
      href: rows[1]?.getAttribute('href'),
    });
    press(rows[0]);
    expect(trackMock).toHaveBeenLastCalledWith('landing_row_item_clicked', {
      row: 'phone-forum',
      position: 1,
      href: rows[0]?.getAttribute('href'),
    });
    press(box?.querySelector('a.site-box-top'));
    expect(trackMock).toHaveBeenLastCalledWith('landing_row_more_clicked', {
      row: 'phone-forum',
      href: '/forum',
    });
    expect(trackMock).toHaveBeenCalledTimes(3);
  });

  it('uses the translated title and excerpt and the localized category', () => {
    const translated = topic('zh', 2);
    translated.translated = { title: '炮的开局', excerpt: '最新的帖子' };
    const box = buildLandingPhoneForum([translated], 'zh-Hans', now);
    const row = box?.querySelector('.landing-phone-forum-topic');
    expect(row?.querySelector('.landing-phone-forum-title')?.textContent).toBe('炮的开局');
    expect(row?.querySelector('.landing-phone-forum-excerpt')?.textContent).toBe('Ana：最新的帖子');
    expect(row?.querySelector('.landing-phone-forum-category')?.textContent).toBe('综合讨论');
  });

  it('drops the post line when the thread has no excerpt, keeping title and meta', () => {
    const bare = topic('bare', 3, 1);
    bare.latestPost = { ...bare.latestPost!, excerpt: undefined, author: null };
    const row = buildLandingPhoneForum([bare], 'en', now)?.querySelector(
      '.landing-phone-forum-topic',
    );
    expect(row?.querySelector('.landing-phone-forum-excerpt')).toBeNull();
    expect(row?.querySelector('.landing-phone-forum-meta')?.textContent).toMatch(
      /^General · 0 replies · /,
    );
  });

  // A return visit paints the box from the last fetch, so News does not move
  // when the fetch lands (#1437).
  describe('kept rows', () => {
    it('gives back the rows the box showed, for the same locale only', () => {
      expect(cachedPhoneForumTopics('en')).toBeNull();
      rememberPhoneForumTopics([topic('old', 50), topic('new', 1), topic('mid', 20)], 'en', now);
      expect(cachedPhoneForumTopics('en')?.map((row) => row.id)).toEqual(['new', 'mid']);
      expect(cachedPhoneForumTopics('zh-Hans')).toBeNull();
      // The kept rows build the same box as the fetch.
      const box = buildLandingPhoneForum(cachedPhoneForumTopics('en')!, 'en', now);
      expect(box?.querySelectorAll('.landing-phone-forum-topic')).toHaveLength(2);
    });

    it('keeps an empty list when nothing is recent, so no box is painted', () => {
      const staleHours = PHONE_FORUM_FRESH_MS / 3_600_000 + 1;
      rememberPhoneForumTopics([topic('a', staleHours)], 'en', now);
      expect(cachedPhoneForumTopics('en')).toEqual([]);
    });

    it('distrusts a kept value it cannot read', () => {
      for (const raw of [
        '{',
        JSON.stringify({ locale: 'en', topics: 'x' }),
        JSON.stringify({ locale: 'en', topics: [{ id: 'a' }] }),
      ]) {
        window.localStorage.setItem('mistboard:home-phone-forum', raw);
        expect(cachedPhoneForumTopics('en')).toBeNull();
      }
    });
  });
});
