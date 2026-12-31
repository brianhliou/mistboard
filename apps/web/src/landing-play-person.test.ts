import { readFileSync } from 'node:fs';
import { FFQ_BANQI_SPEC_ID, RATED_TIME_CONTROLS } from '@mistboard/game';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as analytics from './analytics.js';
import { findArticle } from './articles-data.js';
import type { CorrespondenceGame } from './correspondence-model.js';
import { setInlineSignInFormLoaderForTest } from './inline-sign-in.js';
import type { YourMoveFeed } from './landing-correspondence-moves.js';
import { CUSTOM_INCREMENT_STEPS_MS, CUSTOM_INITIAL_STEPS_MS } from './landing-pace-sliders.js';
import {
  closeActiveLandingDialog,
  lobbyTakesCustomPace,
  setRoomNavigator,
} from './landing-play.js';
import {
  buildPlayPanel,
  panelPersonPaces,
  setPlayPanelArticleLookup,
} from './landing-play-panel.js';
import { PERSON_STRIP_GAMES } from './landing-play-person.js';
import { resetLiveStatsCacheForTests } from './live-stats-client.js';
import { openLobbySeekCount, withdrawLobbySeeks } from './lobby-seek-registry.js';
import { forgetHostOffer } from './play-host-offer.js';
import { setRatedModeEnabled } from './rated-flag.js';
import { setResolvedSignedIn } from './signed-in-state.js';
import type { AuthUser } from './site-shell.js';
import { ENGINE_OFFER_AFTER_MS } from './web-utils.js';

// The homepage panel's Play a person tab (decided 2026-12-27).

const STORE = 'mistboard.playPanel.v1';
const HOST = {
  enabled: true,
  host: { handle: 'host-account', displayName: 'Brian Liou' },
  gameSpecIds: ['xiangqi', 'jieqi', 'banqi'],
  daysPerMove: 3,
  limits: { perVariant: 1, perPlayer: 2, total: 30 },
  signedIn: false,
  isHost: false,
  canPlay: true,
};
const LAUNCHED = ['GO', 'GOMOKU', 'CHINESE_CHECKERS', 'THREE_KINGDOMS_BANQI', 'FFQ_BANQI'];

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const settle = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => void values.delete(key),
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

type Call = { url: string; method: string; keepalive: boolean; body: unknown };
type Net = {
  requests?: Array<Record<string, unknown>>;
  seeks?: Array<Record<string, unknown>> | 'disabled';
  host?: Record<string, unknown> | null;
  post?: () => Response | Promise<Response>;
  poll?: () => Response;
  postSeek?: () => Response;
};

/** Answers every read the panel makes and records what it sent. */
function net(over: Net = {}) {
  const calls: Call[] = [];
  const state = { ...over };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url: input,
        method,
        keepalive: !!init?.keepalive,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (input === '/api/lobby' && method === 'POST') {
        return (
          state.post?.() ??
          Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 60_000 }, { status: 202 })
        );
      }
      if (input === '/api/lobby/t1' && method === 'GET' && state.poll) return state.poll();
      if (input === '/api/lobby') return Response.json({ requests: state.requests ?? [] });
      if (input === '/api/rooms')
        return Response.json({ url: '/room/new-1', roomId: 'new-1' }, { status: 201 });
      if (input === '/api/correspondence/seeks') {
        if (method === 'POST')
          return state.postSeek?.() ?? Response.json({ seek: { id: 's1' } }, { status: 201 });
        return state.seeks === 'disabled'
          ? Response.json({ error: 'correspondence_disabled' }, { status: 404 })
          : Response.json({ seeks: state.seeks ?? [] });
      }
      if (input === '/api/correspondence/host') {
        return state.host ? Response.json(state.host) : Response.json({ enabled: false });
      }
      return Response.json({});
    }),
  );
  return {
    state,
    calls,
    index: (url: string, method: string) =>
      calls.findIndex((c) => c.url === url && c.method === method),
    posts: (url: string) => calls.filter((c) => c.url === url && c.method === 'POST'),
    deletes: () =>
      calls
        .filter((c) => c.method === 'DELETE')
        .map(({ url, method, keepalive }) => ({ url, method, keepalive })),
  };
}

const openPerson = (board: HTMLElement): void =>
  board.querySelectorAll<HTMLButtonElement>('.pp-tab')[1]!.click();
async function mount(options: Parameters<typeof buildPlayPanel>[1] = {}): Promise<HTMLElement> {
  const board = buildPlayPanel('en', options);
  document.body.append(board);
  await settle();
  openPerson(board);
  return board;
}
const get = <T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T => {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`no ${selector}`);
  return el;
};
const games = (board: HTMLElement): string[] =>
  [...board.querySelectorAll<HTMLElement>('.ppn-game[data-game-spec]')].map(
    (el) => el.dataset.gameSpec!,
  );
const pick = (board: HTMLElement, spec: string): void => {
  if (!games(board).includes(spec)) get<HTMLButtonElement>(board, '.ppn-all').click();
  get<HTMLButtonElement>(board, `.ppn-game[data-game-spec="${spec}"]`).click();
};
const days = (board: HTMLElement): void =>
  get<HTMLButtonElement>(board, '.ppn-switch-btn[data-family="days"]').click();
const find = async (board: HTMLElement): Promise<void> => {
  get<HTMLButtonElement>(board, '.ppn-find').click();
  await settle();
};
const pace = (board: HTMLElement): string =>
  board.querySelector('.ppn-pace .pp-step-value')?.textContent ?? '';
const nextPace = (board: HTMLElement): void =>
  board.querySelectorAll<HTMLButtonElement>('.ppn-pace .pp-step-btn')[1]!.click();
const toCustom = (board: HTMLElement): void => {
  for (let i = 0; i < 14 && pace(board) !== 'Custom'; i++) nextPace(board);
  expect(pace(board)).toBe('Custom');
};
const slide = (board: HTMLElement, minutes: number, seconds: number): void => {
  const [m, s] = board.querySelectorAll<HTMLInputElement>('.ppn-custom input[type="range"]');
  m!.value = String(CUSTOM_INITIAL_STEPS_MS.indexOf(minutes * 60_000));
  m!.dispatchEvent(new Event('input', { bubbles: true }));
  s!.value = String(CUSTOM_INCREMENT_STEPS_MS.indexOf(seconds * 1_000));
  s!.dispatchEvent(new Event('input', { bubbles: true }));
};
const setMode = (board: HTMLElement, value: 'casual' | 'rated'): void => {
  const select = get<HTMLSelectElement>(board, '.ppn-mode select');
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
};
const rowsOf = (board: HTMLElement): HTMLElement[] => [
  ...board.querySelectorAll<HTMLElement>('.ppn-row'),
];
const request = (gameSpecId: string, minutes = 5, seconds = 5, rated = false) => ({
  gameSpecId,
  rated,
  timeControl: { initialMs: minutes * 60_000, incrementMs: seconds * 1_000 },
  waitingMs: 4_000,
});
const seek = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  gameSpecId: 'xiangqi',
  daysPerMove: 3,
  rated: false,
  creatorName: `Player ${id}`,
  isMine: false,
  ...over,
});
const corrGame = (roomId: string, dueInDays = 2): CorrespondenceGame => ({
  roomId,
  url: `/room/${roomId}`,
  gameSpecId: 'jieqi',
  mySeat: 'red',
  isYourMove: true,
  opponentName: `Player ${roomId}`,
  dueAt: new Date(Date.now() + dueInDays * 86_400_000).toISOString(),
});
function fakeFeed(): { feed: YourMoveFeed; push: (games: CorrespondenceGame[]) => void } {
  const listeners: Array<(games: readonly CorrespondenceGame[]) => void> = [];
  return {
    feed: { subscribe: (_anchor, listener) => void listeners.push(listener) },
    push: (list) => {
      for (const listener of listeners) listener(list);
    },
  };
}

/** The /account form's stand-in: one button that signs in as the real form does. */
function stubSignInForm(
  _source: unknown,
  onAuth: (user: AuthUser) => void,
  onSession: (user: AuthUser) => void,
): HTMLElement {
  const form = document.createElement('div');
  const button = document.createElement('button');
  button.className = 'stub-sign-in';
  button.addEventListener('click', () => {
    const user = { id: 'user-inline', handle: 'inline' } as AuthUser;
    setResolvedSignedIn(true);
    onSession(user);
    onAuth(user);
  });
  form.append(button);
  return form;
}

beforeAll(() => setPlayPanelArticleLookup(findArticle));

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  sessionStorage.clear();
  resetLiveStatsCacheForTests();
  forgetHostOffer();
  setResolvedSignedIn(false);
  for (const name of LAUNCHED) vi.stubEnv(`VITE_${name}_ENABLED`, 'true');
  vi.useFakeTimers();
});

afterEach(async () => {
  closeActiveLandingDialog('dismissed');
  document.querySelector<HTMLButtonElement>('.play-host-close')?.click();
  await withdrawLobbySeeks();
  document.body.replaceChildren();
  // The panel's polls clear themselves on the next tick once it is unmounted.
  await vi.advanceTimersByTimeAsync(3_000);
  setInlineSignInFormLoaderForTest(null);
  setRoomNavigator(null);
  setRatedModeEnabled(false);
  setResolvedSignedIn(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('Play a person: the game shown large', () => {
  it('has two tabs, and Correspondence is a view of the second', async () => {
    net();
    const board = await mount();
    expect(board.querySelectorAll('.pp-tab')).toHaveLength(2);
    const tabs = [...board.querySelectorAll('.pp-tab')].map((el) => el.firstChild?.textContent);
    expect(tabs).toEqual(['Play the computer', 'Play a person']);
    expect(
      [...board.querySelectorAll('.ppn-switch-btn')].map((el) => el.firstChild?.textContent),
    ).toEqual(['Live', 'Correspondence']);
  });

  it('opens on xiangqi for a newcomer and on the last game played after that', async () => {
    net();
    expect(get(await mount(), '.ppn-title').textContent).toBe('Xiangqi');
    document.body.replaceChildren();
    localStorage.setItem('mistboard:last-played-variant', 'banqi');
    const back = await mount();
    expect(get(back, '.ppn-title').textContent).toBe('Banqi');
    expect(games(back)[0]).toBe('banqi');
    expect(get(back, '.ppn-game.is-active').dataset.gameSpec).toBe('banqi');
  });

  it('changes the board, the name and what the buttons start when another game is picked', async () => {
    const server = net();
    const board = await mount();
    await vi.waitFor(() => expect(board.querySelector('.ppn-board svg')).not.toBeNull());
    const before = get(board, '.ppn-board').innerHTML;
    pick(board, 'jieqi');
    expect(get(board, '.ppn-title').textContent).toBe('Jieqi');
    await vi.waitFor(() => expect(get(board, '.ppn-board').innerHTML).not.toBe(before));
    expect(server.calls.some((c) => c.method === 'POST')).toBe(false);
    await find(board);
    expect(server.posts('/api/lobby')[0]?.body).toMatchObject({ gameSpecId: 'jieqi' });
  });

  it('counts the offered games on All, opens the rest in place and folds them again', async () => {
    net();
    const board = await mount();
    const all = () => get<HTMLButtonElement>(board, '.ppn-all');
    expect(games(board)).toHaveLength(PERSON_STRIP_GAMES);
    all().click();
    const total = games(board).length;
    expect(total).toBeGreaterThan(PERSON_STRIP_GAMES + 1);
    expect(all().textContent).toContain('Fewer');
    expect(document.querySelector('.landing-setup-dialog')).toBeNull();
    // A game from the full list stays in the row once it folds.
    const last = games(board).at(-1)!;
    pick(board, last);
    all().click();
    expect(all().textContent).toContain(`All ${total}`);
    expect(games(board)).toHaveLength(PERSON_STRIP_GAMES);
    expect(games(board)).toContain(last);
  });

  it('counts one game fewer when the build offers one fewer', async () => {
    net();
    const count = async (): Promise<number> => {
      const board = await mount();
      const n = Number(get(board, '.ppn-all').textContent?.match(/\d+/)?.[0]);
      board.remove();
      return n;
    };
    const withGomoku = await count();
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    expect(await count()).toBe(withGomoku - 1);
  });

  it('invites a friend to a room at the game and clock shown', async () => {
    const server = net();
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = await mount();
    pick(board, 'jieqi');
    get<HTMLButtonElement>(board, '.ppn-btn.is-outlined').click();
    await settle();
    expect(server.posts('/api/rooms')[0]?.body).toMatchObject({
      gameSpecId: 'jieqi',
      rated: false,
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
    expect(navigate).toHaveBeenCalledWith('/room/new-1');
  });

  it('comes back to the picks on this device and shrugs off broken storage', async () => {
    net();
    for (const raw of ['null', '[]', '7', '{"personPace":5,"personFamily":"weekly"}']) {
      localStorage.setItem(STORE, raw);
      const board = await mount();
      expect(pace(board), raw).toBe('5+5');
      board.remove();
    }
    const board = await mount();
    nextPace(board);
    const picked = pace(board);
    days(board);
    get<HTMLButtonElement>(board, '.ppn-day[data-days="7"]').click();
    board.remove();
    const again = await mount();
    expect(get(again, '.ppn-switch-btn.is-active').dataset.family).toBe('days');
    expect(get(again, '.ppn-day.is-active').dataset.days).toBe('7');
    get<HTMLButtonElement>(again, '.ppn-switch-btn[data-family="live"]').click();
    expect(pace(again)).toBe(picked);
  });
});

it('shows every game with no All when only one would fold away', async () => {
  for (const name of LAUNCHED) vi.stubEnv(`VITE_${name}_ENABLED`, 'false');
  net();
  const board = await mount();
  expect(games(board).length).toBeLessThanOrEqual(PERSON_STRIP_GAMES + 1);
  expect(board.querySelector('.ppn-all')).toBeNull();
});

describe('Play a person: rated and clocks', () => {
  it('shows no Casual/Rated until the server turns rated on, and starts casual', async () => {
    net();
    setResolvedSignedIn(true);
    const board = await mount();
    expect(board.querySelector('.ppn-mode')).toBeNull();
    setRatedModeEnabled(true);
    const select = get<HTMLSelectElement>(board, '.ppn-mode select');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Casual', 'Rated']);
    expect(select.value).toBe('casual');
  });

  it('signs a guest who picks Rated in over the panel and comes back on Rated', async () => {
    net();
    setRatedModeEnabled(true);
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    const board = await mount();
    setMode(board, 'rated');
    expect(get(document, '.inline-sign-in-dialog').dataset.source).toBe('rated-toggle');
    // Not signed in: still casual.
    expect(get<HTMLSelectElement>(board, '.ppn-mode select').value).toBe('casual');
    await settle();
    get<HTMLButtonElement>(document, '.stub-sign-in').click();
    const rebuilt = get(document, '.pp-board');
    expect(rebuilt).not.toBe(board);
    expect(get(rebuilt, '.pp-tab.is-active').textContent).toContain('Play a person');
    expect(get<HTMLSelectElement>(rebuilt, '.ppn-mode select').value).toBe('rated');
    expect(window.location.pathname).toBe('/');
  });

  it('seeks a rated Custom game and says which class the clock rates in', async () => {
    const server = net();
    setResolvedSignedIn(true);
    setRatedModeEnabled(true);
    const board = await mount();
    setMode(board, 'rated');
    expect(get(board, '.ppn-custom').hidden).toBe(true);
    toCustom(board);
    expect(get(board, '.ppn-custom').hidden).toBe(false);
    // 30+20 by default, the step Custom sits beside.
    expect(get(board, '.ppn-custom-note').textContent).toBe(
      'Rated as Classical, by the length of the clock.',
    );
    slide(board, 4, 1);
    expect(get(board, '.ppn-custom-note').textContent).toBe(
      'Rated as Blitz, by the length of the clock.',
    );
    await find(board);
    expect(server.posts('/api/lobby')[0]?.body).toMatchObject({
      gameSpecId: 'xiangqi',
      rated: true,
      timeControl: { initialMs: 240_000, incrementMs: 1_000 },
    });
  });

  it('goes back from Custom to the clock it came from', async () => {
    net();
    const board = await mount();
    toCustom(board);
    get<HTMLButtonElement>(board, '.ppn-custom .landing-pace-back').click();
    expect(pace(board)).toBe('30+20');
    expect(get(board, '.ppn-custom').hidden).toBe(true);
  });

  it('narrows rated to the rated clocks; days rate only where correspondence rates', () => {
    const ratedIds = new Set<string>([...RATED_TIME_CONTROLS.map((tc) => tc.id), 'custom']);
    const hasDays = (spec: string, as: 'casual' | 'rated') =>
      panelPersonPaces(spec as never, as).some((p) => p.kind === 'days');
    const rated = panelPersonPaces('xiangqi', 'rated');
    expect(rated.every((p) => p.kind === 'live' && ratedIds.has(p.id))).toBe(true);
    expect(hasDays('xiangqi', 'casual')).toBe(true);
    expect(hasDays('jieqi', 'casual')).toBe(true);
    expect(hasDays('jieqi', 'rated')).toBe(false);
    setRatedModeEnabled(true);
    expect(hasDays('xiangqi', 'rated')).toBe(false);
    setRatedModeEnabled(true, true);
    expect(hasDays('xiangqi', 'rated')).toBe(true);
    expect(
      panelPersonPaces('xiangqi', 'rated').every((p) => p.kind === 'days' || ratedIds.has(p.id)),
    ).toBe(true);
  });

  it('offers Casual/Rated by days only to a player rated correspondence is open to', async () => {
    net();
    setResolvedSignedIn(true);
    setRatedModeEnabled(true);
    const board = await mount();
    days(board);
    expect(board.querySelector('.ppn-mode')).toBeNull();
    setRatedModeEnabled(true, true);
    board.remove();
    expect((await mount()).querySelector('.ppn-mode')).not.toBeNull();
    setResolvedSignedIn(false);
    document.body.replaceChildren();
    expect((await mount()).querySelector('.ppn-mode')).toBeNull();
  });

  it('offers Custom as the last live step where the lobby takes every clock', () => {
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'true');
    const live = (spec: string) =>
      panelPersonPaces(spec as never, 'casual').filter((p) => p.kind === 'live');
    expect(live('xiangqi').at(-1)).toEqual({ kind: 'live', id: 'custom' });
    expect(live('jieqi').at(-1)).toEqual({ kind: 'live', id: 'custom' });
    for (const spec of ['xiangqi', 'go', 'dark-chess', 'dark-xiangqi'] as const)
      expect(lobbyTakesCustomPace(spec), spec).toBe(true);
    // Xiangqi Mahjong plays two clocks and FFQ banqi keeps its own.
    expect(lobbyTakesCustomPace('xiangqi-mahjong')).toBe(false);
    expect(live('xiangqi-mahjong').some((p) => p.kind === 'live' && p.id === 'custom')).toBe(false);
    expect(lobbyTakesCustomPace(FFQ_BANQI_SPEC_ID)).toBe(false);
  });
});

describe('Play a person: open live games', () => {
  it('lists every open game the tab counts, whatever its mode or clock, and joins it as posted', async () => {
    const server = net({
      requests: [request('jieqi', 7, 3), request('xiangqi', 5, 5, true)],
      post: () =>
        Response.json({ status: 'matched', ticketId: 'c1', url: '/room/paired' }, { status: 201 }),
    });
    setResolvedSignedIn(true);
    setRatedModeEnabled(true);
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = await mount();
    expect(get(board, '.pp-tab .pp-badge').textContent).toBe('2');
    const rows = rowsOf(board);
    expect(rows.map((r) => r.querySelector('.ppn-row-meta')?.textContent)).toEqual([
      'Jieqi · 7+3 · Casual',
      'Xiangqi · 5+5 · Rated',
    ]);
    get<HTMLButtonElement>(rows[0]!, '.pp-act-join').click();
    await settle();
    expect(server.posts('/api/lobby')[0]?.body).toMatchObject({
      gameSpecId: 'jieqi',
      rated: false,
      timeControl: { initialMs: 420_000, incrementMs: 3_000 },
    });
    expect(navigate).toHaveBeenCalledWith('/room/paired');
  });

  it('shows four open games at most: past four, three and a link to the rest', async () => {
    const specs = ['xiangqi', 'jieqi', 'banqi', 'xiangqi', 'jieqi', 'banqi'];
    const server = net({ requests: specs.slice(0, 4).map((s) => request(s)) });
    const board = await mount();
    expect(rowsOf(board)).toHaveLength(4);
    expect(board.querySelector('.ppn-more')).toBeNull();
    server.state.requests = specs.map((s) => request(s));
    await settle(3_000);
    expect(rowsOf(board)).toHaveLength(3);
    const more = get<HTMLAnchorElement>(board, '.ppn-more');
    expect(more.textContent).toBe('+3 more');
    expect(more.getAttribute('href')).toBe('/correspondence');
  });

  it('keeps the row under the pointer when a refresh says the same', async () => {
    net({ requests: [request('jieqi')] });
    const board = await mount();
    const join = get(board, '.ppn-row .pp-act-join');
    await settle(3_000);
    expect(get(board, '.ppn-row .pp-act-join')).toBe(join);
  });

  it('does not offer you your own search', async () => {
    const server = net();
    const board = await mount();
    await find(board);
    server.state.requests = [request('xiangqi')];
    await settle(3_000);
    expect(rowsOf(board)).toHaveLength(0);
    expect(get(board, '.pp-tab .pp-badge').hidden).toBe(true);
  });
});

describe('Play a person: Correspondence', () => {
  it('puts your move first, then open games, then yours with no accept; the host seeks stay away', async () => {
    net({
      seeks: [
        seek('mine', { isMine: true, creatorName: 'Me' }),
        seek('user-1'),
        seek('host-standing:xiangqi', { creatorName: 'Brian', isHostStanding: true }),
      ],
    });
    setResolvedSignedIn(true);
    const { feed, push } = fakeFeed();
    const board = await mount({ yourMove: feed });
    push([corrGame('g1')]);
    days(board);
    const rows = rowsOf(board);
    expect(rows.map((r) => r.className)).toEqual([
      'ppn-row is-turn',
      'ppn-row is-open',
      'ppn-row is-yours',
    ]);
    expect(get<HTMLAnchorElement>(rows[0]!, 'a.ppn-row-act').getAttribute('href')).toBe('/room/g1');
    expect(rows[0]!.textContent).toContain('Player g1');
    expect(rows[1]!.textContent).toContain('Player user-1');
    expect(rows[1]!.querySelector('.pp-act-join')).not.toBeNull();
    expect(rows[2]!.textContent).toContain('Yours');
    expect(rows[2]!.querySelector('button, a.pp-act')).toBeNull();
    expect(board.textContent).not.toContain('Brian');
    // What a miss costs, once, beside a game that can be joined.
    expect(get(board, '.ppn-deadline').textContent).toBe(
      'Every move has a deadline. Miss one and you lose the game.',
    );
  });

  it('counts the games waiting on you on the tab and the switch, and shows them in Live too', async () => {
    net({ seeks: [seek('user-1')] });
    setResolvedSignedIn(true);
    const { feed, push } = fakeFeed();
    const board = await mount({ yourMove: feed });
    // Nothing on your move: the tab counts what you could join, and the switch
    // says where it is.
    expect(get(board, '.pp-tab .pp-badge').textContent).toBe('1');
    expect(get(board, '.ppn-switch .pp-badge').textContent).toBe('1');
    expect(get(board, '.ppn-switch .pp-badge').title).toBe('Open games');
    push([corrGame('g1')]);
    expect(get(board, '.ppn-switch .pp-badge').title).toBe('');
    expect(rowsOf(board).map((r) => r.className)).toEqual(['ppn-row is-turn']);
    push([corrGame('g1', 1), corrGame('g2', 2), corrGame('g3', 3)]);
    expect(get(board, '.pp-tab .pp-badge').textContent).toBe('3');
    expect(get(board, '.ppn-switch .pp-badge').textContent).toBe('3');
    // Several take one line over the live game, which opens them.
    expect(rowsOf(board)).toHaveLength(1);
    get<HTMLButtonElement>(board, '.ppn-row.is-turn button').click();
    expect(
      rowsOf(board)
        .slice(0, 3)
        .map((r) => r.className),
    ).toEqual(Array(3).fill('ppn-row is-turn'));
  });

  it('says so when nobody has an open game, and links to your games', async () => {
    net();
    const board = await mount();
    days(board);
    expect(get(board, '.ppn-empty').hidden).toBe(false);
    expect(get(board, '.ppn-empty').textContent).toContain('Xiangqi');
    expect(get<HTMLAnchorElement>(board, '.ppn-your-games').getAttribute('href')).toBe(
      '/correspondence',
    );
    expect(board.querySelector('.ppn-deadline')).toBeNull();
  });

  it('posts an open game at the days picked and goes to the correspondence page', async () => {
    const server = net();
    setResolvedSignedIn(true);
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = await mount();
    days(board);
    expect([...board.querySelectorAll('.ppn-day')].slice(0, 2).map((el) => el.textContent)).toEqual(
      ['1 day', '2 days'],
    );
    get<HTMLButtonElement>(board, '.ppn-day[data-days="7"]').click();
    pick(board, 'jieqi');
    get<HTMLButtonElement>(board, '.ppn-post').click();
    await settle();
    expect(server.posts('/api/correspondence/seeks')[0]?.body).toEqual({
      gameSpecId: 'jieqi',
      daysPerMove: 7,
      preferredColor: 'random',
    });
    expect(navigate).toHaveBeenCalledWith('/correspondence');
  });

  it('says why a post failed and keeps the button for another try', async () => {
    net({ postSeek: () => Response.json({ error: 'seek_limit_reached' }, { status: 409 }) });
    setResolvedSignedIn(true);
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = await mount();
    days(board);
    const post = get<HTMLButtonElement>(board, '.ppn-post');
    post.click();
    await settle();
    expect(navigate).not.toHaveBeenCalled();
    expect(get(board, '.ppn-status').textContent).not.toBe('');
    expect(post.isConnected).toBe(true);
    expect(post.disabled).toBe(false);
  });

  it('signs a guest in where they are and then posts the game they asked for', async () => {
    const server = net();
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    const board = await mount();
    days(board);
    pick(board, 'banqi');
    get<HTMLButtonElement>(board, '.ppn-day[data-days="1"]').click();
    get<HTMLButtonElement>(board, '.ppn-post').click();
    await settle();
    expect(server.posts('/api/correspondence/seeks')).toHaveLength(0);
    get<HTMLButtonElement>(document, '.stub-sign-in').click();
    await settle();
    expect(server.posts('/api/correspondence/seeks').map((c) => c.body)).toEqual([
      { gameSpecId: 'banqi', daysPerMove: 1, preferredColor: 'random' },
    ]);
    expect(navigate).toHaveBeenCalledWith('/correspondence');
  });

  it('goes away when the server has correspondence off', async () => {
    net({ seeks: 'disabled' });
    localStorage.setItem(STORE, JSON.stringify({ tab: 'person', personFamily: 'days' }));
    const board = await mount();
    expect(get(board, '.ppn-switch-btn[data-family="days"]').hidden).toBe(true);
    expect(board.querySelector('.ppn-find')).not.toBeNull();
  });
});

describe('Play a person: the live search', () => {
  const offers = (board: HTMLElement): string[] =>
    [...board.querySelectorAll<HTMLElement>('.ppn-wait')].map((el) => el.dataset.offer!);
  /** A person only: turns the stand-in bot off (the next block covers it). */
  const keepWaiting = async (board: HTMLElement): Promise<void> => {
    get<HTMLButtonElement>(board, 'button.ppn-stand-in').click();
    await settle();
  };
  const take = async (board: HTMLElement, kind: string): Promise<void> => {
    get<HTMLButtonElement>(board, `[data-offer="${kind}"] .ppn-wait-act`).click();
    await settle();
  };

  it('starts in place and after 15 seconds offers three other games while it keeps looking', async () => {
    const tracked = vi.spyOn(analytics, 'track');
    const server = net({ host: HOST });
    const board = await mount();
    await find(board);
    await keepWaiting(board);
    expect(get(board, '.ppn-search-title').textContent).toBe('Looking for an opponent');
    expect(get(board, '.ppn-search-line').textContent).toContain('0:00');
    expect(get(board, '.ppn-cancel').textContent).toBe('Cancel');
    expect(get(board, '.ppn-strip').hidden).toBe(true);
    expect(offers(board)).toEqual([]);

    await settle(ENGINE_OFFER_AFTER_MS);
    expect(offers(board)).toEqual(['host', 'computer', 'invite']);
    expect(get(board, '.ppn-search-line').textContent).toContain('0:15');
    expect(get(board, '.ppn-cancel').isConnected).toBe(true);
    expect(server.deletes()).toEqual([]);
    expect(openLobbySeekCount()).toBe(1);
    expect(tracked).toHaveBeenCalledWith('lobby_wait_offers_shown', {
      gameSpecId: 'xiangqi',
      rated: false,
      host: true,
    });
    await settle(5_000);
    expect(get(board, '.ppn-search-line').textContent).toContain('0:20');
  });

  it('still matches the player after the offers are up', async () => {
    const server = net({
      post: () => Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 1_000 }),
      poll: () => Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 1_000 }),
    });
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = await mount();
    await find(board);
    await keepWaiting(board);
    await settle(ENGINE_OFFER_AFTER_MS);
    expect(offers(board).length).toBeGreaterThan(0);
    server.state.poll = () =>
      Response.json({ status: 'matched', ticketId: 't1', url: '/room/person-1' });
    await settle(1_000);
    expect(navigate).toHaveBeenCalledWith('/room/person-1');
    expect(server.deletes()).toEqual([]);
  });

  it('leaves the host out when the offer is off, the viewer is him, or he does not play the game', async () => {
    for (const host of [null, { ...HOST, isHost: true }, { ...HOST, gameSpecIds: ['jieqi'] }]) {
      forgetHostOffer();
      net({ host });
      const board = await mount();
      await find(board);
      await keepWaiting(board);
      await settle(ENGINE_OFFER_AFTER_MS);
      expect(offers(board)).toEqual(['computer', 'invite']);
      get<HTMLButtonElement>(board, '.ppn-cancel').click();
      await settle();
      board.remove();
    }
  });

  it('Play Brian opens his window with the search still running, and cancelling it is still one press', async () => {
    const tracked = vi.spyOn(analytics, 'track');
    const server = net({ host: HOST });
    const board = await mount();
    await find(board);
    await keepWaiting(board);
    await settle(ENGINE_OFFER_AFTER_MS);
    await take(board, 'host');
    await vi.waitFor(() => expect(document.querySelector('.play-host-dialog')).not.toBeNull());
    expect(server.deletes()).toEqual([]);
    expect(openLobbySeekCount()).toBe(1);
    expect(tracked).toHaveBeenCalledWith(
      'lobby_wait_offer_taken',
      expect.objectContaining({ offer: 'host', gameSpecId: 'xiangqi' }),
    );
    get<HTMLButtonElement>(document, '.play-host-close').click();
    get<HTMLButtonElement>(board, '.ppn-cancel').click();
    await settle();
    expect(server.deletes()).toHaveLength(1);
    expect(board.querySelector('.ppn-find')).not.toBeNull();
  });

  it('Play the computer ends the seek as taken by a bot, before the bot game exists', async () => {
    const server = net();
    const board = await mount();
    await find(board);
    await keepWaiting(board);
    await settle(ENGINE_OFFER_AFTER_MS);
    await take(board, 'computer');
    // Only looking at the setup window does not end the search.
    expect(openLobbySeekCount()).toBe(1);
    get<HTMLButtonElement>(document, '.landing-setup-dialog .landing-setup-start').click();
    await settle();
    expect(server.deletes()).toEqual([
      { url: '/api/lobby/t1?how=bot_accepted', method: 'DELETE', keepalive: true },
    ]);
    expect(server.index('/api/lobby/t1?how=bot_accepted', 'DELETE')).toBeLessThan(
      server.index('/api/rooms', 'POST'),
    );
    expect(board.querySelector('.ppn-search-title')).toBeNull();
  });

  it('Invite a friend withdraws the search before the room exists', async () => {
    const server = net();
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = await mount();
    await find(board);
    await keepWaiting(board);
    await settle(ENGINE_OFFER_AFTER_MS);
    await take(board, 'invite');
    const del = server.index('/api/lobby/t1', 'DELETE');
    expect(del).toBeGreaterThanOrEqual(0);
    expect(del).toBeLessThan(server.index('/api/rooms', 'POST'));
    expect(openLobbySeekCount()).toBe(0);
    expect(navigate).toHaveBeenCalledWith('/room/new-1');
  });

  it('takes the ticket off the server when the search fails, and says why', async () => {
    const server = net({
      post: () => Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 1_000 }),
      poll: () => Response.json({ error: 'server_error' }, { status: 500 }),
    });
    const board = await mount();
    await find(board);
    await settle(60_000);
    expect(openLobbySeekCount()).toBe(0);
    expect(server.deletes().length).toBeGreaterThanOrEqual(1);
    expect(get(board, '.ppn-status').textContent).not.toBe('');
    expect(board.querySelector('.ppn-find')).not.toBeNull();
  });

  it('ends the search when its terms change', async () => {
    const server = net();
    const board = await mount();
    await find(board);
    nextPace(board);
    await settle();
    expect(server.deletes()).toHaveLength(1);
    expect(board.querySelector('.ppn-find')).not.toBeNull();
  });

  it('can be cancelled from Correspondence and from Play the computer', async () => {
    const server = net();
    const board = await mount();
    await find(board);
    days(board);
    const bar = get(board, '.ppn-searchbar');
    expect(bar.hidden).toBe(false);
    expect(bar.textContent).toContain('Looking for an opponent');
    expect(openLobbySeekCount()).toBe(1);

    board.querySelectorAll<HTMLButtonElement>('.pp-tab')[0]!.click();
    const row = get(board, '.pp-feature-search');
    expect(row.textContent).toContain('Xiangqi · 5+5');
    get<HTMLButtonElement>(row, 'button').click();
    await settle();
    expect(server.deletes()).toHaveLength(1);
    expect(openLobbySeekCount()).toBe(0);
    expect(board.querySelector('.pp-feature-search')).toBeNull();
    expect(bar.hidden).toBe(true);
  });
});

describe('Play a person: layout', () => {
  const css = readFileSync('src/landing-play-person.css', 'utf8');
  it('has no idle motion', () => {
    expect(css).not.toMatch(/animation[^:]*:|@keyframes/);
  });
});

describe('Play a person: the bot that sits down after 15 seconds', () => {
  const line = (board: HTMLElement): string => get(board, '.ppn-search-line').textContent ?? '';
  const offers = (board: HTMLElement): string[] =>
    [...board.querySelectorAll<HTMLElement>('.ppn-wait')].map((el) => el.dataset.offer!);

  it('says so from the first second, counts down, and starts the named bot', async () => {
    const server = net();
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = await mount();
    await find(board);
    expect(line(board)).toBe(
      'If nobody joins in 15 seconds, the bot Fairy-Stockfish Level 2 will play you.',
    );
    const keep = get<HTMLButtonElement>(board, 'button.ppn-stand-in');
    expect(keep.textContent).toBe('Keep waiting for a person');
    expect(get(board, '.ppn-cancel').textContent).toBe('Cancel');
    await settle(5_000);
    expect(line(board)).toContain('in 10 seconds');
    await settle(9_000);
    expect(line(board)).toContain('in 1 second,');
    // The same button all the way down: a press or the focus is never lost.
    expect(get(board, 'button.ppn-stand-in')).toBe(keep);
    expect(server.posts('/api/rooms')).toEqual([]);

    await settle(1_000);
    expect(server.deletes()).toEqual([
      { url: '/api/lobby/t1?how=bot_filled', method: 'DELETE', keepalive: true },
    ]);
    expect(server.posts('/api/rooms').map((c) => c.body)).toEqual([
      expect.objectContaining({
        mode: 'pve',
        gameSpecId: 'xiangqi',
        engineId: 'fairy-stockfish-xiangqi-level-2',
        timeControl: { initialMs: 300_000, incrementMs: 5_000 },
      }),
    ]);
    expect(navigate).toHaveBeenCalledWith('/room/new-1');
  });

  it('Keep waiting for a person turns the bot off and the search goes on', async () => {
    const server = net();
    const board = await mount();
    await find(board);
    await settle(4_000);
    get<HTMLButtonElement>(board, 'button.ppn-stand-in').click();
    await settle();
    expect(line(board)).toContain('0:04');
    expect(board.querySelector('.ppn-stand-in')).toBeNull();
    await settle(60_000);
    expect(server.posts('/api/rooms')).toEqual([]);
    expect(server.deletes()).toEqual([]);
    expect(openLobbySeekCount()).toBe(1);
    expect(offers(board)).toEqual(['computer', 'invite']);
  });

  it('Cancel during the countdown starts nothing', async () => {
    const server = net();
    const board = await mount();
    await find(board);
    await settle(14_000);
    get<HTMLButtonElement>(board, '.ppn-cancel').click();
    await settle(30_000);
    expect(server.posts('/api/rooms')).toEqual([]);
    expect(server.deletes()).toHaveLength(1);
    expect(board.querySelector('.ppn-find')).not.toBeNull();
  });

  it('the search row in the other tab says it too', async () => {
    net();
    const board = await mount();
    await find(board);
    board.querySelectorAll<HTMLButtonElement>('.pp-tab')[0]!.click();
    expect(get(board, '.pp-feature-search').textContent).toContain('the bot Fairy-Stockfish');
  });

  it('a rated search never becomes a bot game by itself: it offers a casual one', async () => {
    const server = net();
    setRatedModeEnabled(true);
    setResolvedSignedIn(true);
    const board = await mount();
    setMode(board, 'rated');
    await find(board);
    expect(line(board)).not.toContain('bot');
    await settle(60_000);
    expect(server.posts('/api/rooms')).toEqual([]);
    expect(server.deletes()).toEqual([]);
    expect(offers(board)).toEqual(['stand-in', 'invite']);
    const row = get(board, '[data-offer="stand-in"]');
    expect(row.textContent).toContain('Play a bot now (casual)');
    expect(row.textContent).toContain('Fairy-Stockfish Level 2');
    get<HTMLButtonElement>(row, '.ppn-wait-act').click();
    await settle();
    expect(server.deletes().map((c) => c.url)).toEqual(['/api/lobby/t1?how=bot_accepted']);
    expect(server.posts('/api/rooms').map((c) => c.body)).toEqual([
      expect.objectContaining({ mode: 'pve', engineId: 'fairy-stockfish-xiangqi-level-2' }),
    ]);
  });

  it('leaves the other games as they were', async () => {
    const server = net();
    const board = await mount();
    pick(board, 'banqi');
    await find(board);
    expect(line(board)).toContain('0:00');
    expect(board.querySelector('.ppn-stand-in')).toBeNull();
    await settle(60_000);
    expect(server.posts('/api/rooms')).toEqual([]);
    expect(offers(board)).toEqual(['computer', 'invite']);
  });
});
