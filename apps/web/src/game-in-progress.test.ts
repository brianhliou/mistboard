// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendPlayMenuGamesInProgress,
  buildBotGameInProgressDialog,
  buildGameInProgressDialog,
  buildGameInProgressPopup,
  type GameInProgress,
  gamesInProgressUrl,
  gamesToOffer,
  loadGamesInProgress,
  readBotGameInProgress,
  renderGameInProgress,
  resetGamesInProgressCache,
  roomIdFromPath,
  sanitizeGamesInProgress,
  showBotGameInProgressIfRefused,
  storedGuestSeats,
  takeGameInProgressAnnouncement,
} from './game-in-progress.js';

function game(overrides: Partial<GameInProgress> = {}): GameInProgress {
  return {
    roomId: 'gpx_alpha',
    url: '/room/gpx_alpha',
    gameSpecId: 'xiangqi',
    opponents: [{ name: 'Alice', isEngine: false, botId: null }],
    yourTurn: false,
    ...overrides,
  };
}

const TOKEN = 'a'.repeat(40);

// A Storage with key()/length, which the seat scan walks; the runtime's own
// storage is not reliably present under vitest.
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, String(value)),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  resetGamesInProgressCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('game in progress card', () => {
  it('stays hidden and empty when there is no game', () => {
    const box = document.createElement('section');
    renderGameInProgress(box, [], '/');
    expect(box.hidden).toBe(true);
    expect(box.childElementCount).toBe(0);
  });

  it('leaves out the room the player is already in', () => {
    const games = [
      game(),
      game({ roomId: 'gpj_beta', url: '/room/gpj_beta', gameSpecId: 'jieqi' }),
    ];
    expect(gamesToOffer(games, '/room/gpx_alpha').map((g) => g.roomId)).toEqual(['gpj_beta']);
    expect(gamesToOffer(games, '/zh-hans/room/gpx_alpha').map((g) => g.roomId)).toEqual([
      'gpj_beta',
    ]);

    const box = document.createElement('section');
    renderGameInProgress(box, [game()], '/room/gpx_alpha');
    expect(box.hidden).toBe(true);
  });

  it('shows the opponent, the variant and Your turn only when it is', () => {
    const box = document.createElement('section');
    renderGameInProgress(
      box,
      [
        game({ yourTurn: true }),
        game({
          roomId: 'gpb_gamma',
          url: '/room/gpb_gamma',
          gameSpecId: 'banqi',
          opponents: [{ name: 'Engine l5', isEngine: true, botId: null }],
        }),
      ],
      '/',
    );
    expect(box.hidden).toBe(false);
    expect(box.querySelector('.landing-gip-head')?.textContent).toContain('Games in progress');
    const rows = [...box.querySelectorAll<HTMLAnchorElement>('a.landing-gip-game')];
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([
      '/room/gpx_alpha',
      '/room/gpb_gamma',
    ]);
    expect(rows[0]?.querySelector('.landing-gip-name')?.textContent).toBe('vs Alice');
    expect(rows[0]?.querySelector('.landing-gip-meta')?.textContent).toMatch(/ · Your turn$/);
    expect(rows[1]?.querySelector('.landing-gip-name')?.textContent).toBe('vs Engine l5');
    expect(rows[1]?.querySelector('.landing-gip-meta')?.textContent).not.toContain('Your turn');
    // Every row carries a visible Resume button, so the way back reads as one.
    expect(rows.map((row) => row.querySelector('.landing-gip-resume')?.textContent)).toEqual([
      'Resume',
      'Resume',
    ]);
    expect(box.textContent).not.toContain('—');
  });

  it('says Game in progress, with no count, for a single game', () => {
    const box = document.createElement('section');
    renderGameInProgress(
      box,
      [game({ opponents: [{ name: null, isEngine: false, botId: null }] })],
      '/',
    );
    expect(box.querySelector('.landing-gip-head')?.textContent).toBe('Game in progress');
    expect(box.querySelector('.landing-gip-name')?.textContent).toBe('vs Opponent');
  });

  it('adds resume links to the Play menu, skipping the current room', () => {
    const panel = document.createElement('div');
    const fixed = document.createElement('a');
    fixed.className = 'site-nav-link';
    panel.append(fixed);
    const games = [game({ yourTurn: true }), game({ roomId: 'gpj_beta', url: '/room/gpj_beta' })];
    appendPlayMenuGamesInProgress(panel, games, { pathname: '/room/gpj_beta' });
    appendPlayMenuGamesInProgress(panel, games, { pathname: '/room/gpj_beta' });
    const links = panel.querySelectorAll<HTMLAnchorElement>('.site-nav-game-in-progress');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('/room/gpx_alpha');
    expect(links[0]?.textContent).toMatch(/^Resume .+ · Your turn$/);
    // One text child: the phone menu lays a link's children out as flex columns.
    expect(links[0]?.children).toHaveLength(1);
  });
});

describe('game in progress data', () => {
  it('reads seat tokens newest first and ignores junk', () => {
    window.localStorage.setItem(
      'mistboard.seatToken.old_room',
      JSON.stringify({ seat: 'black', token: TOKEN, at: 1 }),
    );
    window.localStorage.setItem(
      'mistboard.seatToken.new_room',
      JSON.stringify({ seat: 'red', token: TOKEN, at: 5 }),
    );
    window.localStorage.setItem(
      'mistboard.seatToken.legacy_room',
      JSON.stringify({ seat: 'white', token: TOKEN }),
    );
    window.localStorage.setItem(
      'mistboard.seatToken.bad_seat',
      JSON.stringify({ seat: 'x', token: TOKEN }),
    );
    window.localStorage.setItem('mistboard.seatToken.bad_json', '{');
    window.localStorage.setItem('mistboard.other', JSON.stringify({ seat: 'red', token: TOKEN }));
    expect(storedGuestSeats().map(({ roomId, seat }) => `${roomId}:${seat}`)).toEqual([
      'new_room:red',
      'old_room:black',
      'legacy_room:white',
    ]);
  });

  it('never puts a seat token in the request', () => {
    const url = gamesInProgressUrl([{ roomId: 'r1', seat: 'red', at: 0 }], false);
    expect(url).toBe(`/api/games/in-progress?rooms=${encodeURIComponent('r1:red')}`);
    expect(gamesInProgressUrl([], true)).toBe('/api/games/in-progress');
    expect(gamesInProgressUrl([], false)).toBeNull();
  });

  it('makes no request with no seat and no sign-in, and one shared request otherwise', async () => {
    const fetchMock = vi.fn(
      async (_url: string) => new Response(JSON.stringify({ games: [game()] })),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(loadGamesInProgress()).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    resetGamesInProgressCache();
    window.localStorage.setItem(
      'mistboard.seatToken.gpx_alpha',
      JSON.stringify({ seat: 'red', token: TOKEN, at: 1 }),
    );
    const [first, second] = await Promise.all([loadGamesInProgress(), loadGamesInProgress()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain(TOKEN);
    expect(first).toEqual([game()]);
    expect(second).toBe(first);
  });

  it('drops entries with an unknown variant or an off-site link', () => {
    expect(
      sanitizeGamesInProgress({
        games: [
          game(),
          game({ gameSpecId: 'no-such-variant' }),
          game({ url: 'https://example.com/room/x' }),
          { roomId: 'x' },
        ],
      }),
    ).toEqual([game()]);
    expect(sanitizeGamesInProgress(null)).toEqual([]);
  });

  it('reads the room id from a room path', () => {
    expect(roomIdFromPath('/room/gpx_alpha')).toBe('gpx_alpha');
    expect(roomIdFromPath('/zh-hant/room/gpx_alpha')).toBe('gpx_alpha');
    expect(roomIdFromPath('/')).toBeNull();
  });
});

describe('game in progress popup', () => {
  it('is never built on a game room page', () => {
    expect(buildGameInProgressPopup([game()], { pathname: '/room/gpj_other' })).toBeNull();
  });

  it('puts a game waiting on the player first, each row with a Resume button', () => {
    const popup = buildGameInProgressPopup(
      [game({ roomId: 'gpj_beta', url: '/room/gpj_beta' }), game({ yourTurn: true })],
      { pathname: '/puzzles' },
    );
    const rows = [...(popup?.querySelectorAll<HTMLAnchorElement>('a.landing-gip-game') ?? [])];
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([
      '/room/gpx_alpha',
      '/room/gpj_beta',
    ]);
    expect(rows.every((row) => row.querySelector('.landing-gip-resume'))).toBe(true);
  });

  it('closes for the games it showed and comes back for a new one', () => {
    const storage = window.localStorage;
    const popup = buildGameInProgressPopup([game()], { pathname: '/', storage });
    document.body.append(popup as HTMLElement);
    popup?.querySelector<HTMLButtonElement>('.game-in-progress-popup-close')?.click();
    expect(document.getElementById('game-in-progress-popup')).toBeNull();
    expect(buildGameInProgressPopup([game()], { pathname: '/', storage })).toBeNull();
    const next = game({ roomId: 'gpj_new', url: '/room/gpj_new' });
    const again = buildGameInProgressPopup([game(), next], { pathname: '/', storage });
    expect(
      [...(again?.querySelectorAll('a.landing-gip-game') ?? [])].map((row) =>
        row.getAttribute('href'),
      ),
    ).toEqual(['/room/gpj_new']);
  });
});

describe('game in progress centered ask', () => {
  it('asks once per game, then a new game asks again', () => {
    const storage = window.localStorage;
    storage.clear();
    expect(takeGameInProgressAnnouncement([game()], '/', storage)).toBe(true);
    expect(takeGameInProgressAnnouncement([game()], '/puzzles', storage)).toBe(false);
    const next = game({ roomId: 'gpj_new', url: '/room/gpj_new' });
    expect(takeGameInProgressAnnouncement([game(), next], '/', storage)).toBe(true);
  });

  it('never asks inside a game room', () => {
    window.localStorage.clear();
    expect(takeGameInProgressAnnouncement([game()], '/room/gpj_other', window.localStorage)).toBe(
      false,
    );
    expect(buildGameInProgressDialog([game()], { pathname: '/room/gpj_other' })).toBeNull();
  });

  it('is a modal with Resume rows, and Not now or Escape hands over to the corner', () => {
    window.localStorage.clear();
    let closed = 0;
    const open = () => {
      const overlay = buildGameInProgressDialog([game({ yourTurn: true })], {
        pathname: '/',
        storage: window.localStorage,
        onClose: () => {
          closed += 1;
        },
      }) as HTMLElement;
      document.body.append(overlay);
      return overlay;
    };
    const overlay = open();
    const dialog = overlay.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.querySelector('a.landing-gip-game .landing-gip-resume')).not.toBeNull();
    overlay.querySelector<HTMLButtonElement>('.gip-dialog-not-now')?.click();
    expect(overlay.isConnected).toBe(false);
    const second = open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(second.isConnected).toBe(false);
    expect(closed).toBe(2);
  });
});

// One bot game at a time (#1459): a refused create shows the game in progress.
describe('bot game in progress refusal', () => {
  const botGame = game({
    roomId: 'bot-live',
    url: '/room/bot-live',
    opponents: [{ name: 'Misty', isEngine: true, botId: 'misty' }],
  });
  const refusal = (body: unknown, status = 409) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('reads the game from a 409 bot_game_in_progress and leaves the body readable', async () => {
    const response = refusal({ error: 'bot_game_in_progress', roomId: 'bot-live', game: botGame });
    expect(await readBotGameInProgress(response)).toEqual(botGame);
    expect(((await response.json()) as { error: string }).error).toBe('bot_game_in_progress');
  });

  it('ignores every other answer and a malformed game', async () => {
    expect(await readBotGameInProgress(refusal({ error: 'engine_busy' }))).toBeNull();
    expect(
      await readBotGameInProgress(refusal({ error: 'bot_game_in_progress', game: botGame }, 400)),
    ).toBeNull();
    expect(
      await readBotGameInProgress(
        refusal({ error: 'bot_game_in_progress', game: { ...botGame, url: 'https://evil.test' } }),
      ),
    ).toBeNull();
    expect(await showBotGameInProgressIfRefused(refusal({ error: 'engine_busy' }))).toBe(false);
    expect(document.querySelector('.gip-dialog-overlay')).toBeNull();
  });

  it('shows the one-game line and a Resume link, even on that game page', async () => {
    window.history.replaceState(null, '', '/room/bot-live');
    const shown = await showBotGameInProgressIfRefused(
      refusal({ error: 'bot_game_in_progress', game: botGame }),
    );
    expect(shown).toBe(true);
    const overlay = document.querySelector('.gip-dialog-overlay');
    expect(overlay?.classList.contains('gip-dialog-overlay--refusal')).toBe(true);
    expect(overlay?.querySelector('.gip-dialog-lead')?.textContent).toBe(
      'You can play one bot game at a time. Finish this one first, or resign it.',
    );
    expect(
      overlay?.querySelector<HTMLAnchorElement>('.landing-gip-game')?.getAttribute('href'),
    ).toBe('/room/bot-live');
    window.history.replaceState(null, '', '/');
  });

  it('closes on Not now', () => {
    let closed = 0;
    const overlay = buildBotGameInProgressDialog(botGame, { onClose: () => closed++ });
    document.body.append(overlay);
    overlay.querySelector<HTMLButtonElement>('.gip-dialog-not-now')?.click();
    expect(overlay.isConnected).toBe(false);
    expect(closed).toBe(1);
  });
});
