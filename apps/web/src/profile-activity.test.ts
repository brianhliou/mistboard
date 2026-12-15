import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureLocaleCatalog, loadAppI18nDomains } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import {
  buildProfileActivity,
  fetchProfileActivity,
  type ProfileActivityDay,
  type ProfileActivityGames,
  type ProfileActivityPage,
} from './profile-activity.js';
import type { ProfileFollowEntry } from './profile-follows.js';
import type { UserProfile } from './profile-model.js';

const player: UserProfile = {
  user: {
    handle: 'alice',
    displayName: 'Alice',
    profileVisibility: 'public',
    accountRole: 'player',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  ratings: [],
  games: [],
  gamesTotal: 0,
};

const day = (date: string, overrides: Partial<ProfileActivityDay> = {}): ProfileActivityDay => ({
  day: date,
  games: [],
  puzzles: [],
  studies: [],
  forumTopics: [],
  ...overrides,
});

const games = (overrides: Partial<ProfileActivityGames> = {}): ProfileActivityGames => ({
  variant: 'xiangqi',
  games: 1,
  wins: 1,
  draws: 0,
  losses: 0,
  rating: null,
  versus: [],
  moreVersus: 0,
  bots: [],
  ...overrides,
});

const puzzles = (
  solved: number,
  failed: number,
  rating: { value: number; change: number } | null = null,
) => ({ variant: 'xiangqi', solved, failed, rating });

type Hooks = NonNullable<Parameters<typeof buildProfileActivity>[2]>;

async function show(
  pages: readonly ProfileActivityPage[] | Hooks['load'],
  hooks: Omit<Hooks, 'load'> = {},
  locale: Locale = 'en',
) {
  let next = 0;
  const load = vi.fn(
    typeof pages === 'function' ? pages : async () => (pages as ProfileActivityPage[])[next++]!,
  );
  const panel = buildProfileActivity(player, locale, { ...hooks, load });
  document.body.append(panel);
  await settled(panel);
  return { panel, load };
}

const settled = (panel: HTMLElement) =>
  vi.waitFor(() =>
    expect(panel.querySelector('.pf-activity')?.getAttribute('aria-busy')).not.toBe('true'),
  );

const entries = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('.pf-entry')];
const title = (entry: Element | undefined) =>
  entry?.querySelector('.pf-entry-title')?.textContent?.trim();
const tally = (entry: Element | undefined) =>
  [...(entry?.querySelectorAll('.pf-tally > span') ?? [])].map((part) =>
    part.textContent?.replace(/(\d)\s*/, '$1 '),
  );
const dates = (root: ParentNode) =>
  [...root.querySelectorAll('.pf-day time')].map((time) => time.getAttribute('datetime'));
const earlier = (panel: HTMLElement) =>
  panel.querySelector<HTMLButtonElement>('button.pf-activity-more');

beforeAll(async () => {
  await loadAppI18nDomains();
  await Promise.all([ensureLocaleCatalog('zh-Hans'), ensureLocaleCatalog('zh-Hant')]);
});

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('profile activity', () => {
  it('asks the public read for the viewer’s own calendar days', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify({ days: [], nextBefore: null })));
    await fetchProfileActivity('alice', null);
    await fetchProfileActivity('alice', '2026-09-30');
    const [first, second] = fetchSpy.mock.calls.map(
      ([input]) => new URL(String(input), 'http://localhost'),
    );
    expect(first?.pathname).toBe('/api/users/alice/activity');
    expect(first?.searchParams.get('tz')).toBeTruthy();
    expect(first?.searchParams.has('before')).toBe(false);
    expect(second?.searchParams.get('before')).toBe('2026-09-30');
  });

  it('counts a day of games with its results and rating change', async () => {
    const { panel } = await show([
      {
        days: [
          day('2026-10-02', {
            games: [
              games({
                games: 4,
                wins: 2,
                draws: 1,
                losses: 1,
                rating: { timeClass: 'blitz', value: 1612, change: 14 },
              }),
            ],
          }),
        ],
        nextBefore: null,
      },
    ]);
    const [entry] = entries(panel);
    expect(entry?.dataset.kind).toBe('games');
    expect(title(entry)).toContain('Played 4 Xiangqi games');
    expect(tally(entry)).toEqual(['2 wins', '1 draw', '1 loss']);
    const rating = entry?.querySelector('.pf-entry-rating')?.textContent;
    expect(rating).toContain('1612');
    expect(rating).toContain('14');
  });

  it("translates a bot's level and keeps its name", async () => {
    const { panel } = await show(
      [
        {
          days: [
            day('2026-10-02', {
              games: [games({ games: 3, bots: [{ name: 'Rapfi Level 1', games: 3 }] })],
            }),
          ],
          nextBefore: null,
        },
      ],
      {},
      'zh-Hant',
    );
    expect(panel.querySelector('.pf-entry-lines')?.textContent).toBe('Rapfi 第 1 級 ×3');
  });

  it('names a ladder of bot levels once', async () => {
    const line = async (bots: [string, number][], locale: Locale = 'en') => {
      const { panel } = await show(
        [
          {
            days: [
              day('2026-10-02', {
                games: [
                  games({ games: 9, bots: bots.map(([name, count]) => ({ name, games: count })) }),
                ],
              }),
            ],
            nextBefore: null,
          },
        ],
        {},
        locale,
      );
      return panel.querySelector('.pf-entry-lines')?.textContent;
    };
    const levels = (...list: number[]) =>
      list.map((level): [string, number] => [`Misty Level ${level}`, 1]);
    expect(await line(levels(3, 1, 2, 8, 7, 6, 5, 4))).toBe('Misty Level 1–8');
    expect(await line(levels(1, 2, 3, 5, 7, 8))).toBe('Misty Level 1–3, 5, 7, 8');
    expect(
      await line([
        ['Misty Level 2', 3],
        ['Pikafish', 1],
      ]),
    ).toBe('Misty Level 2 ×3, Pikafish');
    expect(await line([...levels(1, 2, 3), ['Rapfi Level 1', 2]])).toBe(
      'Misty Level 1–3, Rapfi Level 1 ×2',
    );
    expect(await line(levels(1, 2, 3), 'zh-Hant')).toBe('Misty 第 1–3 級');
  });

  it('names opponents as links, and a guest without one', async () => {
    const { panel } = await show([
      {
        days: [
          day('2026-10-02', {
            games: [
              games({
                games: 9,
                versus: [
                  {
                    result: 'win',
                    termination: 'resignation',
                    name: 'Bob',
                    handle: 'bob',
                    title: null,
                    rating: 1580,
                  },
                  {
                    result: 'loss',
                    termination: 'checkmate',
                    name: null,
                    handle: null,
                    title: null,
                    rating: null,
                  },
                ],
                moreVersus: 3,
                bots: [{ name: 'Pikafish', games: 4 }],
              }),
            ],
          }),
        ],
        nextBefore: null,
      },
    ]);
    const lines = panel.querySelector('.pf-entry-lines')!;
    expect(lines.querySelector('a')?.getAttribute('href')).toBe('/@/bob');
    expect(lines.querySelector('a')?.textContent).toContain('Bob');
    expect(lines.textContent).toContain('Guest');
    expect(lines.textContent).toContain('and 3 more against players');
    expect(lines.textContent).toContain('Pikafish');
    expect(lines.textContent).not.toMatch(/null|undefined|\{/);
  });

  it('folds a day with many kinds of game after the third', async () => {
    const kinds = ['xiangqi', 'jieqi', 'banqi', 'jungle-flip', 'fog', 'jungle'];
    const { panel } = await show([
      {
        days: [
          day('2026-10-02', {
            games: kinds.map((variant, index) => games({ variant, games: 10 - index })),
          }),
        ],
        nextBefore: null,
      },
    ]);
    expect(entries(panel)).toHaveLength(4);
    expect(title(entries(panel)[3])).toBe('Played 18 games of 3 other kinds');
  });

  it('shows puzzles solved and missed, with a rating only on a rated day', async () => {
    const { panel } = await show([
      {
        days: [
          day('2026-10-02', { puzzles: [puzzles(3, 1, { value: 1540, change: -6 })] }),
          day('2026-10-01', { puzzles: [puzzles(1, 0)] }),
        ],
        nextBefore: null,
      },
    ]);
    const [rated, unrated] = entries(panel);
    expect(title(rated)).toContain('Solved 3 Xiangqi puzzles');
    expect(tally(rated)).toEqual(['3 solved', '1 missed']);
    expect(rated?.querySelector('.pf-entry-rating')?.textContent).toContain('1540');
    expect(title(unrated)).toContain('Solved 1 Xiangqi puzzle');
    expect(unrated?.querySelector('.pf-entry-rating')).toBeNull();
  });

  it('links the studies and forum topics of a day', async () => {
    const { panel } = await show([
      {
        days: [
          day('2026-10-02', {
            studies: [{ id: 'abc', name: 'Cannon openings' }],
            forumTopics: [{ id: 't1', slug: 'hello', title: 'Hello there', posts: 2 }],
          }),
        ],
        nextBefore: null,
      },
    ]);
    const [study, forum] = entries(panel);
    expect(title(study)).toBe('Created 1 study');
    expect(study?.querySelector('a')?.getAttribute('href')).toContain('abc');
    expect(title(forum)).toBe('Wrote 2 forum posts');
    expect(forum?.querySelector('a')?.textContent).toContain('Hello there');
  });

  it('leaves out puzzle pools the site no longer shows', async () => {
    const { panel } = await show(
      [
        {
          days: [day('2026-10-02', { puzzles: [{ ...puzzles(3, 0), variant: 'jungle' }] })],
          nextBefore: null,
        },
      ],
      { hiddenPuzzleVariants: new Set(['jungle']) },
    );
    expect(entries(panel)).toEqual([]);
  });

  it('adds earlier days under the ones shown', async () => {
    const { panel, load } = await show([
      { days: [day('2026-10-02', { puzzles: [puzzles(1, 0)] })], nextBefore: '2026-10-02' },
      { days: [day('2026-09-12', { puzzles: [puzzles(2, 0)] })], nextBefore: null },
    ]);
    expect(dates(panel)).toEqual(['2026-10-02']);
    expect(earlier(panel)?.textContent).toBe('Earlier activity');
    earlier(panel)!.click();
    await vi.waitFor(() => expect(dates(panel)).toEqual(['2026-10-02', '2026-09-12']));
    expect(load.mock.calls.map((call) => call.at(-1))).toEqual([null, '2026-10-02']);
    expect(earlier(panel)).toBeNull();
  });

  it('keeps the days shown when a page fails, and retries that page', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let call = 0;
    const { panel, load } = await show(async () => {
      call += 1;
      if (call === 1) {
        return {
          days: [day('2026-10-02', { puzzles: [puzzles(1, 0)] })],
          nextBefore: '2026-10-02',
        };
      }
      if (call === 2) throw new Error('offline');
      return { days: [day('2026-09-12', { puzzles: [puzzles(2, 0)] })], nextBefore: null };
    });
    earlier(panel)!.click();
    await vi.waitFor(() =>
      expect(panel.querySelector('.pf-activity-note')?.textContent).toBe(
        'Could not load activity.',
      ),
    );
    expect(dates(panel)).toEqual(['2026-10-02']);
    expect(earlier(panel)?.textContent).toBe('Try again');
    earlier(panel)!.click();
    await vi.waitFor(() => expect(dates(panel)).toEqual(['2026-10-02', '2026-09-12']));
    expect(load.mock.calls.map((args) => args.at(-1))).toEqual([null, '2026-10-02', '2026-10-02']);
  });

  it.each([
    ['zh-Hans', '负'],
    ['zh-Hant', '負'],
  ] as const)('counts results in %s', async (locale: Locale, loss) => {
    const { panel } = await show(
      [
        {
          days: [day('2026-10-02', { games: [games({ games: 2, wins: 0, losses: 2 })] })],
          nextBefore: null,
        },
      ],
      {},
      locale,
    );
    expect(tally(entries(panel)[0]).join()).toContain(loss);
    expect(panel.textContent).not.toMatch(/[a-z]{4,}/);
  });
});

// Follow edges are private (#1318): the page passes them in for the owner only.
describe('the owner’s follows', () => {
  const at = (date: string, hour = 12) =>
    new Date(`${date}T${String(hour).padStart(2, '0')}:00:00`);
  const follow = (
    direction: ProfileFollowEntry['direction'],
    name: string,
    date: string,
    hour = 12,
  ): ProfileFollowEntry => ({ direction, name, createdAt: at(date, hour).toISOString() });

  it('joins the days already there and adds days of their own, newest first', async () => {
    const { panel } = await show(
      [{ days: [day('2026-10-03', { puzzles: [puzzles(1, 0)] })], nextBefore: null }],
      {
        follows: Promise.resolve([
          follow('follower', 'Dee', '2026-10-05'),
          follow('following', 'Alice', '2026-10-03'),
          follow('following', 'Bo', '2026-10-01', 9),
          follow('following', 'Cy', '2026-10-01', 10),
          follow('follower', 'Ed', '2026-09-30', 9),
          follow('follower', 'Fay', '2026-09-30', 10),
        ]),
      },
    );
    expect(dates(panel)).toEqual(['2026-10-05', '2026-10-03', '2026-10-01', '2026-09-30']);
    expect(
      entries(panel)
        .filter((entry) => entry.dataset.kind === 'follows')
        .map(title),
    ).toEqual(['Dee followed you', 'Followed Alice', 'Followed 2 players', '2 new followers']);
  });

  it('holds a follow older than the days loaded until those days arrive', async () => {
    const { panel } = await show(
      [
        { days: [day('2026-10-03', { puzzles: [puzzles(1, 0)] })], nextBefore: '2026-10-03' },
        { days: [day('2026-09-01', { puzzles: [puzzles(1, 0)] })], nextBefore: null },
      ],
      { follows: Promise.resolve([follow('follower', 'Gus', '2026-09-20')]) },
    );
    expect(dates(panel)).toEqual(['2026-10-03']);
    earlier(panel)!.click();
    await vi.waitFor(() =>
      expect(dates(panel)).toEqual(['2026-10-03', '2026-09-20', '2026-09-01']),
    );
  });

  it.each([
    ['zh-Hans', ['关注了 Ann', 'Gus 关注了你', '2 位新粉丝']],
    ['zh-Hant', ['關注了 Ann', 'Gus 關注了你', '2 位新粉絲']],
  ] as const)('reads naturally in %s', async (locale: Locale, expected) => {
    const { panel } = await show(
      [{ days: [], nextBefore: null }],
      {
        follows: Promise.resolve([
          follow('following', 'Ann', '2026-10-05'),
          follow('follower', 'Gus', '2026-10-04'),
          follow('follower', 'Hal', '2026-10-03', 9),
          follow('follower', 'Ivy', '2026-10-03', 10),
        ]),
      },
      locale,
    );
    expect(entries(panel).map(title)).toEqual(expected);
  });
});
