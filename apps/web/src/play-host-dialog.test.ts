import { CANONICAL_VARIANT_ORDER } from '@mistboard/game/game-specs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as analytics from './analytics.js';
import type { HostInfo } from './correspondence-host.js';
import { setInlineSignInFormLoaderForTest } from './inline-sign-in.js';
import {
  openLobbySeekCount,
  registerLobbySeek,
  withdrawLobbySeeks,
} from './lobby-seek-registry.js';
import type { FirstMove } from './play/first-move-board.js';
import {
  hostCardSpecIds,
  openPlayHostDialog,
  type PlayHostDialogHandle,
  type PlayHostDialogOptions,
  resumePlayHostGame,
} from './play-host-dialog.js';
import { clearPendingHostGame, playFirstMove, readPendingHostGame } from './play-host-pending.js';
import { setResolvedSignedIn } from './signed-in-state.js';
import type { AuthUser } from './site-shell.js';

// The board and the socket have their own tests (play/first-move-board.test.ts,
// play-host-pending.test.ts). Here a move is one press.
const MOVE: FirstMove = { type: 'move', from: 'h3', to: 'e3' };
vi.mock('./play/first-move-board.js', async (original) => ({
  ...(await original<typeof import('./play/first-move-board.js')>()),
  mountFirstMoveBoard: vi.fn(
    async (options: {
      host: HTMLElement;
      played?: FirstMove | null;
      onMove: (move: FirstMove) => void;
    }) => {
      const move = document.createElement('button');
      move.className = 'stub-move';
      move.textContent = options.played ? 'played' : 'move';
      move.addEventListener('click', () =>
        options.onMove({ type: 'move', from: 'h3', to: 'e3' } as FirstMove),
      );
      options.host.append(move);
      return { dispose: () => move.remove() };
    },
  ),
}));
vi.mock('./play-host-pending.js', async (original) => ({
  ...(await original<typeof import('./play-host-pending.js')>()),
  playFirstMove: vi.fn(async () => 'played'),
}));

const HOST_PATH = '/api/correspondence/host';
function info(over: Partial<HostInfo> = {}): HostInfo {
  return {
    host: { handle: 'host-account', displayName: 'Brian Liou' },
    daysPerMove: 3,
    gameSpecIds: ['xiangqi', 'jieqi', 'banqi', 'gomoku'],
    limits: { perVariant: 1, perPlayer: 2, total: 30 },
    signedIn: false,
    isHost: false,
    activeSpecsWithYou: [],
    canPlay: true,
    reason: null,
    ...over,
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const settle = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

/** The server: GET answers `state.info`, POST answers `state.start`. */
function server(first: HostInfo | null = info()) {
  const state = {
    info: first,
    start: (): Response =>
      Response.json({ roomId: 'xq_1', url: '/room/xq_1', rated: false }, { status: 201 }),
  };
  const posts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      if (input === HOST_PATH && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return state.start();
      }
      if (input === HOST_PATH && state.info) return Response.json({ enabled: true, ...state.info });
      return Response.json({ error: 'host_disabled' }, { status: 404 });
    }),
  );
  return { state, posts };
}

const navigate = vi.fn();
const reload = vi.fn();
let opened: PlayHostDialogHandle | null = null;
async function open(over: Partial<PlayHostDialogOptions> = {}): Promise<void> {
  opened = openPlayHostDialog({ from: 'home-button', locale: 'en', navigate, reload, ...over });
  await settle();
}
const dialog = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>('.play-host-dialog');
  if (!el) throw new Error('no window');
  return el;
};
const step = (): string | undefined => dialog().dataset.step;
const press = async (selector: string): Promise<void> => {
  const el = document.querySelector<HTMLButtonElement>(selector);
  if (!el) throw new Error(`no ${selector}`);
  el.click();
  await settle();
};
const primary = '.play-host-action.is-primary';
const side = (value: string) => press(`.play-host-sides [data-value="${value}"]`);
const status = (): string => dialog().querySelector('.play-host-status')?.textContent ?? '';
const signInForm = (): Element | null => document.querySelector('.inline-sign-in-overlay');
/** Makes the first move and lets the email step come up over it. */
const makeMove = async (): Promise<void> => {
  await press('.stub-move');
  await settle(500);
};

let answersSignedIn: () => void = () => {};
function stubSignInForm(
  _source: unknown,
  onAuth: (user: AuthUser) => void,
  onSession: (user: AuthUser) => void,
): HTMLElement {
  const button = document.createElement('button');
  button.className = 'stub-sign-in';
  button.addEventListener('click', () => {
    const user = { id: 'user-inline', handle: 'inline' } as AuthUser;
    answersSignedIn();
    setResolvedSignedIn(true);
    onSession(user);
    onAuth(user);
  });
  return button;
}

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  setResolvedSignedIn(false);
  setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
  vi.mocked(playFirstMove).mockClear();
  navigate.mockClear();
  reload.mockClear();
});

/** The browser brings the page back as it was left. */
const pageRestored = (): void => {
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
};

afterEach(async () => {
  document.querySelector<HTMLButtonElement>('.inline-sign-in-close')?.click();
  pageRestored();
  opened?.close();
  opened = null;
  clearPendingHostGame();
  await withdrawLobbySeeks();
  document.body.replaceChildren();
  setInlineSignInFormLoaderForTest(null);
  setResolvedSignedIn(undefined);
  answersSignedIn = () => {};
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the Play Brian window: picking', () => {
  it('names the host, the pace from the server and the games he plays', async () => {
    server();
    const tracked = vi.spyOn(analytics, 'track');
    await open();
    expect(dialog().querySelector('h2')?.textContent).toBe('Play Brian Liou');
    expect(dialog().textContent).toContain(
      "I built Mistboard, and I play the people who use it. It's a correspondence game, so I'll answer when I'm next on.",
    );
    // Said above the games, not under the button: the pace, coming back for each
    // move, and the account a guest will need.
    const facts = dialog().querySelector('.play-host-facts')!;
    expect([...facts.querySelectorAll('strong')].map((el) => el.textContent)).toEqual([
      '3 days per move',
      'Come back to move',
      'Free account needed',
    ]);
    expect(facts.nextElementSibling?.querySelector('.play-host-games')).not.toBeNull();
    const cells = [...dialog().querySelectorAll<HTMLElement>('.play-host-game')];
    expect(cells.map((c) => c.dataset.gameSpec)).toEqual(hostCardSpecIds(info()));
    expect(tracked).toHaveBeenCalledWith('play_host_opened', { from: 'home-button' });
  });

  it('lists the games in the order Play a game does', async () => {
    server(info({ gameSpecIds: ['gomoku', 'jungle', 'dark-chess', 'banqi', 'jieqi', 'xiangqi'] }));
    await open();
    const cells = [...dialog().querySelectorAll<HTMLElement>('.play-host-game')];
    const shown = cells.map((c) => c.dataset.gameSpec);
    expect(shown.length).toBeGreaterThan(3);
    expect(shown).toEqual(CANONICAL_VARIANT_ORDER.filter((id) => shown.includes(id)));
  });

  it('takes the focus itself, and Shift+Tab from there stays in the window', async () => {
    server();
    await open();
    expect(document.activeElement).toBe(dialog());
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(dialog().querySelector(primary));
  });

  it('does not ask a signed-in player for an account', async () => {
    server(info({ signedIn: true }));
    await open();
    const facts = dialog().querySelector('.play-host-facts')!;
    expect(facts.querySelectorAll('li')).toHaveLength(2);
    expect(facts.textContent).not.toContain('account');
  });

  it('opens on the game it was asked for, and never maps an unknown one', async () => {
    server();
    await open({ gameSpecId: 'jieqi' });
    const active = () =>
      dialog().querySelector<HTMLElement>('.play-host-game.selected')?.dataset.gameSpec;
    expect(active()).toBe('jieqi');
    opened?.close();
    await open({ gameSpecId: 'not-a-variant' });
    expect(active()).toBe('xiangqi');
  });

  it('keeps the window as it is when the server says the same', async () => {
    server();
    await open({ info: { enabled: true, ...info() } as HostInfo });
    const grid = dialog().querySelector('.play-host-games');
    await settle();
    expect(dialog().querySelector('.play-host-games')).toBe(grid);
  });

  it.each([
    ['host_full', {}, /30 games going/],
    ['player_limit_reached', {}, /2/],
    ['host_spec_active', { activeSpecsWithYou: info().gameSpecIds }, /every variant he plays/],
  ] as const)('opens already refused with the reason: %s', async (reason, over, text) => {
    server(
      info({
        signedIn: true,
        canPlay: false,
        reason,
        ...(over as Partial<HostInfo>),
      }),
    );
    await open();
    expect(status()).toMatch(text);
    expect(dialog().querySelector<HTMLButtonElement>(primary)?.disabled).toBe(true);
    expect(dialog().querySelector('a[href="/correspondence"]')).not.toBeNull();
  });

  it('tells the host it is them', async () => {
    server(info({ signedIn: true, isHost: true, canPlay: false }));
    await open();
    expect(status()).toContain('This is you');
    expect(dialog().querySelector<HTMLButtonElement>(primary)?.disabled).toBe(true);
  });

  it('leaves out a game already going with him', async () => {
    server(info({ signedIn: true, activeSpecsWithYou: ['xiangqi'] }));
    await open({ gameSpecId: 'xiangqi' });
    expect(dialog().querySelector('[data-game-spec="xiangqi"]')).toBeNull();
    expect(dialog().querySelector<HTMLElement>('.play-host-game.selected')?.dataset.gameSpec).toBe(
      'jieqi',
    );
  });

  it('says so when the offer has gone', async () => {
    server(null);
    await open();
    expect(step()).toBe('refused');
    expect(status()).toContain('not taking new games');
    expect(dialog().querySelector('a[href^="/?play=computer"], a[href="/"]')).not.toBeNull();
  });
});

describe('the Play Brian window: a signed-in player', () => {
  it('starts the game at the side picked and opens it', async () => {
    const { posts } = server(info({ signedIn: true }));
    await open();
    expect(dialog().querySelector(primary)?.textContent).toBe('Start the game');
    await press('[data-game-spec="jieqi"]');
    await side('second');
    await press(primary);
    expect(posts).toEqual([{ gameSpecId: 'jieqi', side: 'second' }]);
    expect(playFirstMove).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
  });

  it('withdraws a live search before the game is asked for, not while the window is read', async () => {
    const order: string[] = [];
    const { state } = server(info({ signedIn: true }));
    const start = state.start;
    state.start = () => {
      order.push('start');
      return start();
    };
    registerLobbySeek(async () => {
      order.push('withdrawn');
    });
    await open();
    expect(openLobbySeekCount()).toBe(1);
    await press(primary);
    expect(order).toEqual(['withdrawn', 'start']);
    expect(openLobbySeekCount()).toBe(0);
  });

  it('a game already going offers another one', async () => {
    const { state } = server(info({ signedIn: true }));
    state.start = () =>
      Response.json({ error: 'host_spec_active', gameSpecId: 'xiangqi' }, { status: 409 });
    await open();
    await press(primary);
    expect(step()).toBe('refused');
    expect(status()).toContain('already have an active Xiangqi game');
    expect(dialog().querySelector(primary)?.textContent).toBe('Pick another game');
    await press(primary);
    expect(step()).toBe('pick');
    expect(dialog().querySelector('[data-game-spec="xiangqi"]')).toBeNull();
  });
});

describe('the Play Brian window: a guest', () => {
  it('makes the first move, signs in after it, and lands in the game with it played', async () => {
    const tracked = vi.spyOn(analytics, 'track');
    const { posts } = server();
    await open();
    expect(dialog().querySelector(primary)?.textContent).toBe('Make your first move');
    await press(primary);
    expect(step()).toBe('move');
    expect(signInForm()).toBeNull();
    await makeMove();
    expect(step()).toBe('email');
    expect(signInForm()).not.toBeNull();
    // Nothing is asked of the server until there is an account.
    expect(posts).toEqual([]);
    await press('.stub-sign-in');
    expect(posts).toEqual([{ gameSpecId: 'xiangqi', side: 'first' }]);
    expect(playFirstMove).toHaveBeenCalledWith('xq_1', MOVE, { gameSpecId: 'xiangqi' });
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
    expect(readPendingHostGame()).toBeNull();
    const events = tracked.mock.calls.filter(([name]) => String(name).startsWith('play_host'));
    expect(events.map(([name]) => name)).toEqual([
      'play_host_opened',
      'play_host_first_move',
      'play_host_started',
      'play_host_move_sent',
    ]);
    // No email, name or account in any of them.
    expect(JSON.stringify(events)).not.toMatch(/@|inline|host-account|Brian/);
  });

  it('is gone when Back restores the page it left from', async () => {
    server();
    await open();
    await press(primary);
    await makeMove();
    await press('.stub-sign-in');
    expect(step()).toBe('busy');
    pageRestored();
    expect(document.querySelector('.play-host-dialog')).toBeNull();
    // Drawn for a guest, so it is loaded again for the account.
    expect(reload).toHaveBeenCalledOnce();
  });

  it('opens the room on the player turn when the move was not taken', async () => {
    server();
    vi.mocked(playFirstMove).mockResolvedValueOnce('not-played');
    await open();
    await press(primary);
    await makeMove();
    await press('.stub-sign-in');
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
  });

  it('goes straight to the email when the host moves first', async () => {
    const { posts } = server();
    await open();
    await side('second');
    expect(dialog().querySelector(primary)?.textContent).toBe('Start the game');
    await press(primary);
    expect(step()).toBe('email');
    expect(signInForm()).not.toBeNull();
    expect(dialog().textContent).toContain('Brian moves first');
    expect(document.querySelector('.stub-move')).toBeNull();
    await press('.stub-sign-in');
    expect(posts).toEqual([{ gameSpecId: 'xiangqi', side: 'second' }]);
    expect(playFirstMove).not.toHaveBeenCalled();
  });

  it('goes straight to the email for a game that deals its opening', async () => {
    server();
    await open({ gameSpecId: 'gomoku' });
    const active = dialog().querySelector<HTMLElement>('.play-host-game.selected')?.dataset
      .gameSpec;
    if (active !== 'gomoku') return expect(hostCardSpecIds(info())).not.toContain('gomoku');
    await press(primary);
    expect(step()).toBe('email');
    expect(dialog().textContent).toContain('You move first, right after you sign in.');
  });

  it('settles Random before anything is asked for', async () => {
    server();
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    await open();
    await side('random');
    await press(primary);
    expect(step()).toBe('email');
    expect(readPendingHostGame()?.side).toBe('second');
  });

  it('keeps the move when the sign-in is closed, and lets it be changed', async () => {
    server();
    await open();
    await press(primary);
    await makeMove();
    await press('.inline-sign-in-close');
    expect(signInForm()).toBeNull();
    expect(step()).toBe('email');
    expect(document.querySelector('.stub-move')?.textContent).toBe('played');
    await press(primary);
    expect(signInForm()).not.toBeNull();
    await press('.inline-sign-in-close');
    await press('.play-host-action.is-quiet:not(.play-host-back)');
    expect(step()).toBe('move');
    expect(readPendingHostGame()).toBeNull();
  });

  it('a stray click beside the window does not throw the move away; Close does', async () => {
    server();
    await open();
    await press(primary);
    await makeMove();
    await press('.inline-sign-in-close');
    await press('.play-host-overlay');
    expect(step()).toBe('email');
    await press('.play-host-close');
    expect(document.querySelector('.play-host-dialog')).toBeNull();
    expect(readPendingHostGame()).toBeNull();
  });

  // The page reloaded: the window, the form and everything in memory are gone.
  async function reloaded(): Promise<void> {
    const kept = sessionStorage.getItem('mistboard.playHost.v1');
    expect(kept).not.toBeNull();
    document.querySelector<HTMLButtonElement>('.inline-sign-in-close')?.click();
    opened?.close();
    document.body.replaceChildren();
    sessionStorage.setItem('mistboard.playHost.v1', kept!);
    opened = resumePlayHostGame({ locale: 'en', navigate, reload });
    await settle();
  }

  it('resumes at the email step after a reload during sign-in', async () => {
    const { posts } = server();
    await open();
    await press(primary);
    await makeMove();
    await reloaded();
    expect(step()).toBe('email');
    expect(document.querySelector('.stub-move')?.textContent).toBe('played');
    await press(primary);
    await press('.stub-sign-in');
    expect(posts).toEqual([{ gameSpecId: 'xiangqi', side: 'first' }]);
    expect(playFirstMove).toHaveBeenCalledWith('xq_1', MOVE, { gameSpecId: 'xiangqi' });
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
  });

  it('starts by itself after a reload that finds the player signed in (the username step)', async () => {
    const { state, posts } = server();
    await open();
    await press(primary);
    await makeMove();
    state.info = info({ signedIn: true });
    await reloaded();
    expect(posts).toEqual([{ gameSpecId: 'xiangqi', side: 'first' }]);
    expect(playFirstMove).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
  });

  it('a reload after the game was made only plays the move, never makes a second game', async () => {
    const { posts } = server(info({ signedIn: true }));
    sessionStorage.setItem(
      'mistboard.playHost.v1',
      JSON.stringify({
        gameSpecId: 'xiangqi',
        side: 'first',
        move: MOVE,
        game: { roomId: 'xq_1', url: '/room/xq_1' },
        at: Date.now(),
      }),
    );
    opened = resumePlayHostGame({ locale: 'en', navigate, reload });
    await settle();
    expect(posts).toEqual([]);
    expect(playFirstMove).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
  });

  it.each([
    ['host_full', { limit: 30 }, /30 games going/],
    ['player_limit_reached', { limit: 2 }, /2/],
    ['cannot_challenge_self', {}, /.+/],
  ])(
    'a refusal after signing in is said in the window with somewhere to go: %s',
    async (error, over, text) => {
      const { state } = server();
      state.start = () => Response.json({ error, ...over }, { status: 409 });
      await open();
      await press(primary);
      await makeMove();
      await press('.stub-sign-in');
      expect(step()).toBe('refused');
      expect(status()).toMatch(text);
      expect(dialog().querySelector('a[href="/correspondence"]')).not.toBeNull();
      expect(dialog().querySelector('a[href^="/?play=computer"]')).not.toBeNull();
      // It will not change on a retry, so the next page does not ask again.
      expect(readPendingHostGame()).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
      // The page under it was drawn for a guest.
      await press('.play-host-close');
      expect(reload).toHaveBeenCalledOnce();
    },
  );

  it('keeps the move through a server that is restarting, for Try again', async () => {
    const { state, posts } = server();
    const start = state.start;
    state.start = () => Response.json({ error: 'server_draining' }, { status: 503 });
    await open();
    await press(primary);
    await makeMove();
    await press('.stub-sign-in');
    expect(step()).toBe('refused');
    expect(status()).not.toBe('');
    state.start = start;
    await press(primary);
    expect(posts).toHaveLength(2);
    expect(playFirstMove).toHaveBeenCalledWith('xq_1', MOVE, { gameSpecId: 'xiangqi' });
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
  });

  it('asks again when the sign-in did not hold, with the move kept', async () => {
    const { state } = server();
    state.start = () => Response.json({ error: 'not_signed_in' }, { status: 401 });
    await open();
    await press(primary);
    await makeMove();
    await press('.stub-sign-in');
    expect(step()).toBe('email');
    expect(dialog().textContent).toContain('You are not signed in yet');
    expect(readPendingHostGame()?.move).toEqual(MOVE);
  });

  it('cannot be closed while the game is being made', async () => {
    const { state } = server();
    let answer!: (response: Response) => void;
    state.start = () => new Promise<Response>((resolve) => (answer = resolve)) as never;
    await open();
    await press(primary);
    await makeMove();
    await press('.stub-sign-in');
    expect(step()).toBe('busy');
    opened?.close();
    expect(document.querySelector('.play-host-dialog')).not.toBeNull();
    answer(Response.json({ roomId: 'xq_1', url: '/room/xq_1' }, { status: 201 }));
    await settle();
    expect(navigate).toHaveBeenCalledWith('/room/xq_1');
  });

  // Hidden pieces: everything the guest holds, sends or is shown on the way in.
  it('jieqi: nothing the guest receives, keeps or sends names a hidden piece', async () => {
    const received: string[] = [];
    const { posts } = server();
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const response = await inner(input, init);
      received.push(await response.clone().text());
      return response;
    });
    await open({ gameSpecId: 'jieqi' });
    await press(primary);
    expect(dialog().textContent).toContain('Jieqi');
    await makeMove();
    const kept = sessionStorage.getItem('mistboard.playHost.v1');
    await press('.stub-sign-in');
    const everything = JSON.stringify({ received, kept, posts });
    expect(received.length).toBeGreaterThanOrEqual(2);
    expect(everything).not.toMatch(
      /advisor|elephant|horse|chariot|cannon|soldier|deal|setup|identity|seed/i,
    );
    expect(JSON.parse(kept!)).toMatchObject({ gameSpecId: 'jieqi', move: MOVE });
    expect(posts).toEqual([{ gameSpecId: 'jieqi', side: 'first' }]);
  });
});
