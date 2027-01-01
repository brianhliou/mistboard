import { readFileSync } from 'node:fs';
import { GAME_SPECS } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeaturedGame, GameParticipant } from './game-display.js';
import type { Locale } from './i18n/locale.js';
import {
  buildProfileGamePanelRow,
  buildProfileGamesPanel,
  profileGameEnding,
  profileGamePace,
} from './profile-games-panel.js';
import {
  NO_PROFILE_GAMES_FILTER,
  type ProfileGameCounts,
  type ProfileGamesVariant,
  profileGamesFilterFromSearch,
} from './profile-games-tools.js';
import { pinXiangqiNotation, xiangqiNotationChangedEvent } from './xiangqi-notation.js';

const LOCALES: Locale[] = ['en', 'zh-Hans', 'zh-Hant'];

const seat = (overrides: Partial<GameParticipant>): GameParticipant => ({
  color: 'red',
  displayName: 'me',
  subjectType: 'user',
  subjectId: 'u1',
  visibility: 'public',
  handle: 'me',
  ...overrides,
});

const game = (overrides: Partial<FeaturedGame> = {}): FeaturedGame => ({
  roomId: 'xq_1',
  variant: 'xiangqi',
  mode: 'pvp',
  rated: false,
  result: 'red-wins',
  termination: 'checkmate',
  plyCount: 41,
  whiteName: null,
  blackName: null,
  corpusId: null,
  endedAt: '2026-07-01T12:00:00.000Z',
  initialMs: 180_000,
  incrementMs: 2_000,
  participants: [
    seat({}),
    seat({ color: 'black', displayName: 'Bob', subjectId: 'u2', handle: 'bob' }),
  ],
  playerColor: 'red',
  ...overrides,
});

// The server's own list, read from its source: a new way to end a game fails
// here until it has a sentence.
function serverTerminations(): string[] {
  const source = readFileSync('../server/src/persistence-game-lifecycle.ts', 'utf8');
  const union = /export type GameTermination =([\s\S]*?);\n/.exec(source)?.[1] ?? '';
  return [...union.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

describe('how a game ended', () => {
  const PLAIN = new Set(['Won', 'Lost', 'Drawn', 'No result']);
  const outcomes = [
    { result: 'red-wins', outcome: 'won' },
    { result: 'black-wins', outcome: 'lost' },
    { result: 'draw', outcome: 'drew' },
    { result: null, outcome: 'none' },
  ] as const;

  // Endings that name a winner. `race` depends on the game and `draw` never has
  // one, so both are tested by name below.
  const DECISIVE = [
    'checkmate',
    'timeout',
    'resignation',
    'stalemate',
    'no-legal-moves',
    'points',
    'repetition',
    'abandoned',
    'abandonment',
    'dead-position',
    'progress-clock',
    'chasing',
    'perpetual-chase',
    'home-deadline',
    'engine-failure',
    'king-captured',
    'general-captured',
  ];
  const NO_WINNER = ['worker-aborted', 'server-restarted', 'truncated', 'draw'];

  it('knows every ending the server can write', () => {
    const terminations = serverTerminations();
    expect(terminations.length).toBeGreaterThan(20);
    expect([...terminations].sort()).toEqual([...DECISIVE, ...NO_WINNER, 'race'].sort());
  });

  it.each(LOCALES)('has a sentence for every ending of every game in %s', (locale) => {
    const variants = GAME_SPECS.map((spec) => spec.id as string).concat('no-such-game');
    for (const termination of [...serverTerminations(), 'den-entered', 'pieces-captured', 'new']) {
      for (const variant of variants) {
        for (const { result, outcome } of outcomes) {
          const ending = profileGameEnding(
            game({ variant, termination, result } as Partial<FeaturedGame>),
            locale,
          );
          expect(ending.outcome).toBe(outcome);
          expect(ending.text.trim(), `${termination}/${variant}/${outcome}`).not.toBe('');
          expect(ending.text).not.toMatch(/profile\.|[{}—]/);
          if (locale !== 'en') expect(ending.text).not.toMatch(/[a-z]{3}/i);
        }
      }
    }
  });

  it('says more than the bare result for every ending that has a winner', () => {
    for (const termination of DECISIVE) {
      const won = profileGameEnding(game({ termination }), 'en').text;
      const lost = profileGameEnding(game({ termination, result: 'black-wins' }), 'en').text;
      expect(PLAIN.has(won), `${termination}: ${won}`).toBe(false);
      expect(PLAIN.has(lost), `${termination}: ${lost}`).toBe(false);
      expect(won).not.toBe(lost);
    }
    for (const variant of ['gomoku', 'jungle', 'jungle-flip', 'chinese-checkers']) {
      const won = profileGameEnding(game({ variant, termination: 'race' }), 'en').text;
      expect(PLAIN.has(won), `${variant}: ${won}`).toBe(false);
    }
  });

  it('uses the approved sentences', () => {
    const say = (overrides: Partial<FeaturedGame>) => profileGameEnding(game(overrides), 'en').text;
    expect(say({})).toBe('Won by checkmate');
    expect(say({ termination: 'timeout', result: 'black-wins' })).toBe('Lost on time');
    expect(say({ termination: 'engine-failure' })).toBe('Won, the bot failed to move');
  });

  it('claims an agreed draw only where two live seats can agree one', () => {
    const draw = (overrides: Partial<FeaturedGame>) =>
      profileGameEnding(game({ termination: 'draw', result: 'draw', ...overrides }), 'en').text;
    expect(draw({})).toBe('Drew by agreement');
    expect(draw({ mode: 'imported' })).toBe('Drawn');
    expect(draw({ variant: 'gomoku' })).toBe('Drawn');
    expect(draw({ variant: 'mahjong' })).not.toContain('agreement');
    expect(draw({ variant: 'xiangqi-mahjong' })).not.toContain('agreement');
  });

  it('names the piece the game is played with', () => {
    const won = (variant: string) =>
      profileGameEnding(game({ variant, termination: 'king-captured' }), 'en').text;
    expect(won('jieqi')).toContain('general');
    expect(won('jieqi')).not.toContain('king');
  });
});

describe('a game row', () => {
  const row = (overrides: Partial<FeaturedGame> = {}, opts = {}) =>
    buildProfileGamePanelRow(game(overrides), { locale: 'en', ...opts });
  const heading = (el: HTMLElement) => el.querySelector('h3')?.textContent;

  it('opens the game from the row and the profile from the opponent', () => {
    const el = row();
    expect(heading(el)).toBe('3+2•Xiangqi•Casual');
    expect(el.querySelector('a.pgame-open')?.getAttribute('href')).toBe('/xiangqi/game/xq_1');
    const names = [...el.querySelectorAll('.pgame-name')];
    expect(names.map((name) => name.textContent)).toEqual(['me', 'Bob']);
    expect(names.map((name) => name.getAttribute('href'))).toEqual([null, '/@/bob']);
    // One link may not hold another.
    expect(el.querySelector('a a')).toBeNull();
    expect(el.querySelector('.pgame-result')?.className).toContain('pgame-won');
    expect(el.querySelector('.pgame-length')?.textContent).toBe('21 moves');
  });

  it('puts the profile player first whichever side they had', () => {
    const el = row({ playerColor: 'black' });
    expect([...el.querySelectorAll('.pgame-name')].map((name) => name.textContent)).toEqual([
      'Bob',
      'me',
    ]);
    expect(el.querySelector('.pgame-result')?.textContent).toBe('Lost by checkmate');
  });

  it('shows ratings and their change only for a rated game', () => {
    const participants = [
      seat({ ratingBefore: 1500, ratingAfter: 1508.4 }),
      seat({
        color: 'black',
        displayName: 'Bob',
        handle: 'bob',
        ratingBefore: 1490,
        ratingAfter: 1482,
      }),
    ];
    const rated = row({ rated: true, participants });
    expect(heading(rated)).toContain('Rated');
    expect([...rated.querySelectorAll('.pgame-rating')].map((el) => el.textContent)).toEqual([
      '1500 +8',
      '1490 −8',
    ]);
    expect(rated.querySelector('.pgame-up')?.textContent).toBe('+8');
    expect(rated.querySelector('.pgame-down')?.textContent).toBe('−8');
    expect(row({ participants }).querySelector('.pgame-rating')).toBeNull();
    // Old games against bots carry the column's default `true`.
    const bot = row({ mode: 'pve', rated: true, participants });
    expect(heading(bot)).toContain('Casual');
    expect(bot.querySelector('.pgame-rating')).toBeNull();
  });

  it('reads correctly against a bot, a guest and an engine', () => {
    const against = (opponent: Partial<GameParticipant>, mode: FeaturedGame['mode'] = 'pve') =>
      row({
        mode,
        participants: [seat({}), seat({ color: 'black', handle: null, ...opponent })],
      }).querySelectorAll('.pgame-name')[1];
    const bot = against({ subjectType: 'bot', subjectId: 'misty-xiangqi', displayName: 'Misty' });
    expect(bot?.textContent).toContain('Misty');
    // The row's title names the game, so the bot's name does not repeat it.
    const rung = against({ subjectType: 'bot', subjectId: 'misty', displayName: 'Misty Level 4' });
    expect(rung?.textContent).toBe('Misty Level 4');
    const guest = against({ subjectType: 'guest', subjectId: null, displayName: undefined }, 'pvp');
    expect(guest?.textContent?.trim()).not.toBe('');
    expect(guest?.tagName).not.toBe('A');
    const engine = against({
      subjectType: 'engine-version',
      subjectId: 'fsf-v1',
      displayName: 'Fairy-Stockfish',
    });
    expect(engine?.textContent).toContain('Fairy-Stockfish');
  });

  it('names the pace of live, correspondence and unclocked games', () => {
    const day = 86_400_000;
    const pace = (initialMs: number | null, incrementMs: number | null) =>
      profileGamePace(game({ initialMs, incrementMs }), 'en');
    expect(pace(180_000, 2_000)).toBe('3+2');
    expect(pace(null, null)).toBe('No clock');
    expect(pace(day, 0)).toBe('1 day a move');
    expect(pace(3 * day, 0)).toBe('3 days a move');
  });

  it('lists all three opponents of a four-seat game and no move count', () => {
    const el = row({
      variant: 'xiangqi-mahjong',
      termination: 'points',
      result: 'east-wins',
      playerColor: 'east',
      initialMs: null,
      incrementMs: null,
      participants: ['east', 'south', 'west', 'north'].map((color) =>
        seat({ color: color as GameParticipant['color'], displayName: color, handle: color }),
      ),
    });
    const [left, right] = el.querySelectorAll('.pgame-side');
    expect([...left.querySelectorAll('.pgame-name')].map((n) => n.textContent)).toEqual(['east']);
    expect([...right.querySelectorAll('.pgame-name')].map((n) => n.textContent)).toEqual([
      'south',
      'west',
      'north',
    ]);
    expect(el.querySelector('.pgame-result')?.textContent).toBe('Won on points');
    expect(el.querySelector('.pgame-length')).toBeNull();
  });

  it('has no link and says why when the game cannot be opened', () => {
    const el = row({ unavailable: 'old-rules' });
    expect(el.querySelector('.pgame-open')).toBeNull();
    expect(el.querySelector('.pgame-why')?.textContent?.length).toBeGreaterThan(10);
  });

  it('shows the opening in the notation the viewer picked, and follows a change', () => {
    const el = row({
      opening: {
        name: 'central-cannon',
        moves: [
          { from: 'h3', to: 'e3' },
          { from: 'h10', to: 'g8' },
        ],
      },
    } as Partial<FeaturedGame>);
    document.body.append(el);
    expect(el.querySelector('.pgame-moves strong')?.textContent).toBe('Central Cannon');
    const moves = el.querySelector('.pgame-opening-moves');
    const before = moves?.textContent;
    expect(before).toMatch(/^1\. \S+ \S+$/);
    expect(el.querySelector('.pgame-moves')?.textContent).toContain('... 21 moves');
    pinXiangqiNotation('chinese');
    window.dispatchEvent(new Event(xiangqiNotationChangedEvent));
    expect(moves?.textContent).toMatch(/^1\. [炮砲]\S+ [马馬]\S+$/);
    pinXiangqiNotation(null);
    window.dispatchEvent(new Event(xiangqiNotationChangedEvent));
    expect(moves?.textContent).toBe(before);
    el.remove();
  });

  it('takes a board width and a latest-game form', () => {
    const el = row({}, { size: 256, latest: true });
    expect(el.style.getPropertyValue('--pgame-board')).toBe('256px');
    expect(el.querySelector('.pgame-when')?.textContent).toMatch(/^Latest game, /);
  });
});

describe('the games tab', () => {
  const counts = (overrides: Partial<ProfileGameCounts> = {}): ProfileGameCounts => ({
    all: 31,
    wins: 20,
    losses: 11,
    draws: 0,
    rated: 4,
    withPlayers: 6,
    withBots: 25,
    ...overrides,
  });
  const isVariant = (value: string): value is ProfileGamesVariant =>
    ['xiangqi', 'jieqi'].includes(value);
  const rows = (n: number, from = 100) =>
    Array.from({ length: n }, (_, i) => game({ roomId: `r${from - i}` }));
  let requests: URL[];
  let respond: (url: URL) => Response | Promise<Response>;
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  beforeEach(() => {
    window.history.replaceState(null, '', '/@/me');
    requests = [];
    respond = () => json({ games: rows(1), total: 1, gameCounts: counts() });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      requests.push(url);
      return respond(url);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  const mount = (
    first = { games: rows(15), total: 31, gameCounts: counts() },
    onVariantChange?: (variant: ProfileGamesVariant | null) => void,
  ) => {
    const panel = buildProfileGamesPanel({
      handle: 'me',
      locale: 'en',
      filter: profileGamesFilterFromSearch(window.location.search, isVariant),
      firstPage: first,
      isVariant,
      variantLabel: (variant) => (variant === 'jieqi' ? 'Jieqi' : 'Xiangqi'),
      variantMarkerHtml: () => '',
      variantSpecId: (variant) => variant,
      onVariantChange,
    });
    document.body.append(panel.el);
    const cell = (show: string) =>
      panel.el.querySelector<HTMLButtonElement>(`.pgames-cell[data-show="${show}"]`);
    const ids = () =>
      [...panel.el.querySelectorAll('.pgame-open')].map((a) =>
        a.getAttribute('href')?.split('/').pop(),
      );
    const idle = () => vi.waitFor(() => expect(panel.el.querySelector('[aria-busy]')).toBeNull());
    return { panel, cell, ids, idle };
  };

  it('shows the counts in order, without the empty ones, and no request', () => {
    const { panel, cell } = mount();
    expect([...panel.el.querySelectorAll('.pgames-cell')].map((c) => c.textContent)).toEqual([
      '31 Games',
      '4 Rated',
      '20 Wins',
      '11 Losses',
      '6 With players',
      '25 With bots',
      'Search',
    ]);
    expect(cell('draw')).toBeNull();
    expect(cell('all')?.getAttribute('aria-pressed')).toBe('true');
    expect(requests).toHaveLength(0);
    expect(panel.el.querySelector('.pgames-search')?.getAttribute('href')).toBe(
      '/games/search?player=me',
    );
  });

  it.each([
    ['rated', 'rated', '1'],
    ['win', 'result', 'win'],
    ['loss', 'result', 'loss'],
    ['players', 'with', 'players'],
    ['bots', 'with', 'bots'],
  ])('filters by %s through the URL and the route', async (show, param, value) => {
    const { cell, ids, idle } = mount();
    cell(show)?.click();
    await idle();
    expect(requests[0].searchParams.get(param)).toBe(value);
    expect(requests[0].searchParams.get('boards')).toBe('1');
    expect(new URLSearchParams(window.location.search).get(param)).toBe(value);
    expect(cell(show)?.getAttribute('aria-pressed')).toBe('true');
    expect(cell('all')?.getAttribute('aria-pressed')).toBe('false');
    expect(ids()).toHaveLength(1);
  });

  it('combines a variant with a count, and clears both', async () => {
    const onVariantChange = vi.fn();
    const { panel, cell, ids, idle } = mount(undefined, onVariantChange);
    panel.setVariant('jieqi');
    await idle();
    cell('win')?.click();
    await idle();
    const last = requests[requests.length - 1];
    expect(last.searchParams.get('variant')).toBe('jieqi');
    expect(last.searchParams.get('result')).toBe('win');
    expect(panel.el.querySelector('.pgames-scope')?.textContent).toContain('Only Jieqi games');
    expect(panel.el.querySelector('.pgames-search')?.getAttribute('href')).toContain(
      'variant=jieqi',
    );
    // The rail started this one, so it isn't told.
    expect(onVariantChange).not.toHaveBeenCalled();
    panel.el.querySelector<HTMLButtonElement>('.pgames-scope button')?.click();
    expect(onVariantChange).toHaveBeenCalledWith(null);
    expect(window.location.search).toBe('');
    expect(ids()).toHaveLength(15);
  });

  it('undoes a filter with Back', async () => {
    const { cell, ids, idle } = mount();
    cell('loss')?.click();
    await idle();
    expect(ids()).toHaveLength(1);
    window.history.back();
    await vi.waitFor(() => expect(ids()).toHaveLength(15));
    expect(window.location.search).toBe('');
    expect(cell('all')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps the picked count on screen when the variant has none', async () => {
    respond = () =>
      json({ games: [], total: 0, gameCounts: counts({ all: 2, wins: 2, rated: 0, losses: 0 }) });
    window.history.replaceState(null, '', '/@/me?variant=jieqi&rated=1');
    const { panel, cell, idle } = mount();
    await idle();
    expect(cell('rated')?.textContent).toBe('0 Rated');
    expect(cell('loss')).toBeNull();
    expect(panel.el.querySelector('.pgames-empty')?.textContent?.trim()).not.toBe('');
  });

  it('loads further pages of the filtered list from the last row', async () => {
    respond = (url) =>
      json(
        url.searchParams.has('before')
          ? { games: rows(3, 85), total: 18 }
          : { games: rows(15), total: 18, gameCounts: counts() },
      );
    const { panel, cell, ids, idle } = mount();
    cell('win')?.click();
    await idle();
    panel.el.querySelector<HTMLButtonElement>('.pgames-more')?.click();
    await vi.waitFor(() => expect(ids()).toHaveLength(18));
    const last = requests[requests.length - 1];
    expect(last.searchParams.get('result')).toBe('win');
    expect(JSON.parse(last.searchParams.get('before') ?? 'null')[1]).toBe('r86');
    expect(panel.el.querySelector('.pgames-more')).toBeNull();
    expect(new Set(ids()).size).toBe(18);
  });

  it('keeps the newest choice when answers arrive out of order', async () => {
    let release: (() => void) | undefined;
    respond = (url) => {
      const result = url.searchParams.get('result');
      const answer = () => json({ games: rows(result === 'win' ? 2 : 1), total: 1 });
      if (result !== 'win') return answer();
      return new Promise((resolve) => {
        release = () => resolve(answer());
      });
    };
    const { cell, ids, idle } = mount();
    cell('win')?.click();
    cell('loss')?.click();
    await idle();
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ids()).toHaveLength(1);
  });

  it('offers another try when the list fails to load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    respond = () => new Response('', { status: 500 });
    const { panel, cell, ids, idle } = mount();
    cell('win')?.click();
    await idle();
    expect(ids()).toHaveLength(0);
    respond = () => json({ games: rows(1), total: 1, gameCounts: counts() });
    panel.el.querySelector<HTMLButtonElement>('.pgames-empty button')?.click();
    await vi.waitFor(() => expect(ids()).toHaveLength(1));
  });

  it('counts one of something in the singular', () => {
    const one = counts({ all: 1, wins: 1, losses: 0, rated: 0, withPlayers: 0, withBots: 1 });
    const { cell } = mount({ games: rows(1), total: 1, gameCounts: one });
    expect(cell('all')?.textContent).toBe('1 Game');
    expect(cell('win')?.textContent).toBe('1 Win');
  });

  it('says so for a player with no games', () => {
    const none = { all: 0, wins: 0, losses: 0, draws: 0, rated: 0, withPlayers: 0, withBots: 0 };
    const { panel } = mount({ games: [], total: 0, gameCounts: none });
    expect([...panel.el.querySelectorAll('.pgames-cell')].map((c) => c.textContent)).toEqual([
      '0 Games',
      'Search',
    ]);
    expect(panel.el.querySelector('.pgames-empty')).not.toBeNull();
    expect(NO_PROFILE_GAMES_FILTER.show).toBeNull();
  });
});
