import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as analytics from './analytics.js';
import {
  STAND_IN_OFFER_AFTER_MS,
  type StandInState,
  standInBotFor,
  standInPlayLabel,
  standInText,
} from './bot-stand-in.js';
import { resetGamesInProgressCache } from './game-in-progress.js';
import { ensureLocaleCatalog } from './i18n/catalog.js';
import {
  buildLobbyPanel,
  joinLobbyFromPlay,
  openLandingSetupDialog,
  setRoomNavigator,
} from './landing-play.js';
import { openLobbySeekCount, withdrawLobbySeeks } from './lobby-seek-registry.js';
import { rememberPveEngine } from './pve-memory.js';

// The bot offered when a live xiangqi or jieqi search finds nobody (decided
// 2026-12-31), driven through the join every surface shares. It never starts
// without a press.

const FIVE = { initialMs: 300_000, incrementMs: 5_000 };
const BUSY = {
  roomId: 'xq_old',
  url: '/room/xq_old',
  gameSpecId: 'xiangqi',
  opponents: [{ name: 'Fairy-Stockfish Level 2', isEngine: true, botId: null }],
  yourTurn: true,
};
type Answer = () => Response | Promise<Response>;
type Call = { url: string; method: string; body?: Record<string, unknown> };

const settle = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

function net(
  answers: {
    withdraw?: Answer;
    poll?: Answer;
    room?: Answer;
    results?: Answer;
    games?: unknown[];
  } = {},
) {
  const calls: Call[] = [];
  let seeks = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url: input,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (input === '/api/lobby') {
        seeks += 1;
        return Response.json({ status: 'waiting', ticketId: `t${seeks}`, pollAfterMs: 1_000 });
      }
      if (input.startsWith('/api/lobby/') && method === 'DELETE')
        return answers.withdraw?.() ?? Response.json({ ok: true, status: 'withdrawn' });
      if (input.startsWith('/api/lobby/'))
        return answers.poll?.() ?? Response.json({ status: 'waiting', pollAfterMs: 1_000 });
      if (input === '/api/rooms') return answers.room?.() ?? Response.json({ url: '/room/bot-1' });
      if (input.startsWith('/api/me/bot-results'))
        return answers.results?.() ?? Response.json({ results: [] });
      if (input.startsWith('/api/games/in-progress'))
        return Response.json({ games: answers.games ?? [] });
      return Response.json({});
    }),
  );
  const of = (method: string, url: string) =>
    calls.filter((call) => call.method === method && call.url.startsWith(url));
  return {
    answers,
    seeks: () => of('POST', '/api/lobby'),
    rooms: () => of('POST', '/api/rooms'),
    withdraws: () => of('DELETE', '/api/lobby/').map((call) => call.url),
  };
}

let navigate: ReturnType<typeof vi.fn<(url: string) => void>>;

function search(
  over: Partial<Parameters<typeof joinLobbyFromPlay>[1]> = {},
  onCancel?: () => void,
): { cancel: () => Promise<void>; status: HTMLElement } {
  const button = document.createElement('button');
  const status = document.createElement('p');
  document.body.append(button, status);
  const cancel = joinLobbyFromPlay(
    button,
    {
      gameSpecId: 'xiangqi',
      rated: false,
      timeControl: FIVE,
      preferredColor: 'random',
      ...over,
    },
    status,
    'en',
    undefined,
    { standIn: { onCancel } },
  );
  return { cancel, status };
}
const box = (): HTMLElement | null => document.querySelector('.landing-stand-in');
const words = (): string => box()?.querySelector('p')?.textContent ?? '';
const control = (label: string): HTMLElement | undefined =>
  [...(box()?.querySelectorAll<HTMLElement>('button, a') ?? [])].find(
    (el) => el.textContent === label,
  );

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => void values.delete(key),
    setItem: (key: string, value: string) => void values.set(key, value),
  });
  vi.useFakeTimers();
  navigate = vi.fn();
  setRoomNavigator(navigate);
  resetGamesInProgressCache();
});
afterEach(async () => {
  await withdrawLobbySeeks();
  setRoomNavigator(null);
  resetGamesInProgressCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** One of this browser's own rooms, so the in-progress read asks the server. */
function holdSeat(): void {
  localStorage.setItem(
    'mistboard.seatToken.xq_old',
    JSON.stringify({ seat: 'red', token: 'x', at: 1 }),
  );
}

describe('which bot is offered', () => {
  it('only xiangqi and jieqi have one, and it is always named', () => {
    expect(standInBotFor('banqi', FIVE)).toBeNull();
    expect(standInBotFor('dark-chess', FIVE)).toBeNull();
    // Without an engine id the jieqi server default is the strongest bot.
    expect(standInBotFor('jieqi', FIVE)).toMatchObject({
      engineId: 'pikafish-jieqi-level-2',
      name: 'Pikafish Level 2',
      samePace: true,
    });
  });

  it('is the level this device last played', () => {
    rememberPveEngine('xiangqi', 'fairy-stockfish-xiangqi-level-4');
    rememberPveEngine('jieqi', 'pikafish-jieqi-level-3');
    expect(standInBotFor('xiangqi', FIVE)?.engineId).toBe('fairy-stockfish-xiangqi-level-4');
    expect(standInBotFor('jieqi', FIVE)?.engineId).toBe('pikafish-jieqi-level-3');
  });
});

it('the Chinese wait says the level the way the room does', async () => {
  await ensureLocaleCatalog('zh-Hans');
  const bot = standInBotFor('xiangqi', FIVE);
  if (!bot) throw new Error('xiangqi has no stand-in');
  const states: StandInState[] = [{ kind: 'starting' }, { kind: 'offer' }];
  for (const state of states) {
    const text = standInText(state, bot, 'zh-Hans');
    expect(text).toContain('第 2 级');
    expect(text).not.toContain('Level');
  }
});

const OFFER =
  'Nobody has joined yet. We are still looking. Would you like to play the bot Fairy-Stockfish Level 2 instead?';
const WAITING = 'Waiting for a matching opponent. Keep this tab open.';
const FAILED = 'The bot could not start. We are still looking for a person.';
/** Waits for the offer and accepts it. */
const accept = async (label = 'Play the bot'): Promise<void> => {
  await settle(STAND_IN_OFFER_AFTER_MS);
  control(label)!.click();
  await settle();
};

describe('the wait', () => {
  it('says nothing about a bot for 20 seconds, then offers one', async () => {
    const tracked = vi.spyOn(analytics, 'track');
    net();
    search({}, () => {});
    await settle(STAND_IN_OFFER_AFTER_MS - 1);
    expect(words()).toBe(WAITING);
    expect(control('Stop searching')).toBeDefined();
    expect(control('Play the bot')).toBeUndefined();
    await settle(1);
    expect(words()).toBe(OFFER);
    expect(control('Play the bot')).toBeDefined();
    expect(control('Stop searching')).toBeDefined();
    expect(tracked).toHaveBeenCalledWith(
      'lobby_engine_offer_shown',
      expect.objectContaining({ waitMs: 20_000 }),
    );
  });

  it.each([false, true])('never starts a bot game without a press (rated: %s)', async (rated) => {
    const server = net();
    search({ rated });
    await settle(30 * 60_000);
    expect(server.rooms()).toEqual([]);
    expect(server.withdraws()).toEqual([]);
    expect(navigate).not.toHaveBeenCalled();
    expect(openLobbySeekCount()).toBe(1);
  });

  it('keeps looking while the offer is up: a person who joins gets the game', async () => {
    const server = net();
    search();
    await settle(5 * 60_000);
    expect(words()).toBe(OFFER);
    server.answers.poll = () => Response.json({ status: 'matched', url: '/room/person-1' });
    await settle(1_000);
    expect(navigate.mock.calls).toEqual([['/room/person-1']]);
    expect(server.rooms()).toEqual([]);
  });

  const LOSES_CLOSELY_TO_SIX = {
    results: [
      { engineId: 'fairy-stockfish-xiangqi-level-5', wins: 7, draws: 0, losses: 3 },
      { engineId: 'fairy-stockfish-xiangqi-level-6', wins: 4, draws: 0, losses: 6 },
    ],
  };

  it('offers the level the results point to, and plays that one', async () => {
    const server = net({ results: () => Response.json(LOSES_CLOSELY_TO_SIX) });
    search();
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(words()).toBe(OFFER.replace('Level 2', 'Level 6'));
    control('Play the bot')!.click();
    await settle();
    expect(server.rooms()[0]?.body).toMatchObject({
      engineId: 'fairy-stockfish-xiangqi-level-6',
    });
  });

  it('results that arrive after the offer do not change the bot on the button', async () => {
    let answer = (_: Response) => {};
    net({ results: () => new Promise<Response>((resolve) => (answer = resolve)) });
    search();
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(words()).toBe(OFFER);
    answer(Response.json(LOSES_CLOSELY_TO_SIX));
    await settle(1_000);
    expect(words()).toBe(OFFER);
  });

  it('a press withdraws the seek first, then opens a casual bot room at the same clock', async () => {
    const server = net();
    search({ gameSpecId: 'jieqi' });
    await accept();
    expect(server.withdraws()).toEqual(['/api/lobby/t1?how=bot_accepted']);
    expect(server.rooms().map((call) => call.body)).toEqual([
      expect.objectContaining({
        mode: 'pve',
        gameSpecId: 'jieqi',
        engineId: 'pikafish-jieqi-level-2',
        timeControl: FIVE,
      }),
    ]);
    expect(server.rooms()[0]?.body).not.toHaveProperty('rated', true);
    expect(navigate.mock.calls).toEqual([['/room/bot-1']]);
  });

  it('Cancel takes the search and the box away', async () => {
    const server = net();
    const { cancel, status } = search({}, () => void cancel());
    await settle(3_000);
    control('Stop searching')!.click();
    await settle(60_000);
    expect(box()).toBeNull();
    expect(status.hidden).toBe(false);
    expect(server.withdraws()).toEqual(['/api/lobby/t1']);
    expect(server.rooms()).toEqual([]);
  });

  it('a rated search is offered a casual game, and the button says so', async () => {
    const server = net();
    search({ rated: true });
    await accept('Play the bot (casual)');
    expect(server.withdraws()).toEqual(['/api/lobby/t1?how=bot_accepted']);
    expect(server.rooms()[0]?.body).toMatchObject({ mode: 'pve' });
  });

  it('a clock the bot cannot play is named on the button', () => {
    // Every xiangqi and jieqi level plays every clock today, so the bot is made here.
    const bot = { ...standInBotFor('xiangqi', FIVE)!, samePace: false };
    expect(standInPlayLabel(bot, false, 'en')).toBe('Play the bot (5+5)');
    expect(standInPlayLabel(bot, true, 'en')).toBe('Play the bot (casual, 5+5)');
  });

  it('starts one bot game, however long its room takes', async () => {
    let made!: (response: Response) => void;
    const server = net({ room: () => new Promise<Response>((resolve) => (made = resolve)) });
    search();
    await accept();
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(server.withdraws()).toHaveLength(1);
    expect(server.rooms()).toHaveLength(1);
    expect(words()).toBe('Starting a game with the bot Fairy-Stockfish Level 2.');
    made(Response.json({ url: '/room/bot-1' }));
    await settle();
    expect(navigate.mock.calls).toEqual([['/room/bot-1']]);
  });

  it('Cancel after the press never opens the bot game', async () => {
    let made!: (response: Response) => void;
    net({ room: () => new Promise<Response>((resolve) => (made = resolve)) });
    const { cancel } = search({}, () => void cancel());
    await accept();
    control('Stop searching')!.click();
    made(Response.json({ url: '/room/bot-1' }));
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(navigate).not.toHaveBeenCalled();
    expect(box()).toBeNull();
  });

  it('another game started while the bot room is being made wins', async () => {
    let made!: (response: Response) => void;
    net({ room: () => new Promise<Response>((resolve) => (made = resolve)) });
    search();
    await accept();
    // What every other way to start a game on this page does first.
    await withdrawLobbySeeks();
    made(Response.json({ url: '/room/bot-1' }));
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('a person at the same moment as the press', () => {
  const person = () => Response.json({ ok: true, status: 'matched', url: '/room/person-1' });

  it('wins when the withdraw says they matched', async () => {
    const server = net({ withdraw: person });
    search();
    await accept();
    expect(navigate.mock.calls).toEqual([['/room/person-1']]);
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(server.rooms()).toEqual([]);
  });

  it('wins while their room is still being made', async () => {
    const server = net({ withdraw: () => Response.json({ ok: false, status: 'matching' }) });
    search();
    await accept();
    expect(navigate).not.toHaveBeenCalled();
    server.answers.poll = person;
    await settle(1_000);
    expect(navigate.mock.calls).toEqual([['/room/person-1']]);
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(server.rooms()).toEqual([]);
  });
});

describe('when something fails', () => {
  it('no answer to the withdraw means no bot, and the search goes on', async () => {
    const server = net({ withdraw: () => Promise.reject(new TypeError('offline')) });
    search();
    await accept();
    expect(server.rooms()).toEqual([]);
    expect(words()).toBe(FAILED);
    expect(openLobbySeekCount()).toBe(1);
    server.answers.poll = () => Response.json({ status: 'matched', url: '/room/person-1' });
    await settle(1_000);
    expect(navigate.mock.calls).toEqual([['/room/person-1']]);
  });

  it('a bot game that does not start puts the search back up', async () => {
    const server = net({ room: () => Response.json({ error: 'engine_busy' }, { status: 503 }) });
    search();
    await accept();
    expect(server.seeks()).toHaveLength(2);
    expect(words()).toBe(FAILED);
    expect(openLobbySeekCount()).toBe(1);
    await settle(60_000);
    expect(server.rooms()).toHaveLength(1);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('an unfinished bot game', () => {
  const back = () => control('Go back to that game');

  it('is offered in place of a new one', async () => {
    holdSeat();
    const server = net({ games: [BUSY] });
    search();
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(words()).toContain('You have an unfinished bot game');
    expect(back()?.getAttribute('href')).toBe('/room/xq_old');
    expect(control('Play the bot')).toBeUndefined();
    expect(server.withdraws()).toEqual([]);
  });

  it('a game against a person does not stop the offer', async () => {
    holdSeat();
    net({ games: [{ ...BUSY, opponents: [{ name: 'Guest', isEngine: false, botId: null }] }] });
    search();
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(words()).toBe(OFFER);
  });

  it('found only by the server, the search goes back up with the way back', async () => {
    const server = net({
      room: () => Response.json({ error: 'bot_game_in_progress', game: BUSY }, { status: 409 }),
    });
    search();
    await accept();
    expect(document.querySelector('dialog, [role="dialog"]')).toBeNull();
    expect(back()?.getAttribute('href')).toBe('/room/xq_old');
    expect(server.seeks()).toHaveLength(2);
    expect(openLobbySeekCount()).toBe(1);
  });
});

describe('the quick-pair chip', () => {
  const mountChip = (gameSpecId = 'jieqi'): { panel: HTMLElement; chip: HTMLButtonElement } => {
    const panel = buildLobbyPanel('en', { hydrate: false });
    document.body.append(panel);
    const chip = panel.querySelector<HTMLButtonElement>(
      `.landing-quickpair-row[data-game-spec="${gameSpecId}"] .landing-quickpair-chip[data-time-control="5m5"]`,
    )!;
    return { panel, chip };
  };
  const gridCancel = (panel: HTMLElement) =>
    panel.querySelector<HTMLButtonElement>('.landing-quickpair-cancel')!;

  it('waits as before, then offers the bot with one Cancel', async () => {
    const server = net();
    const { panel, chip } = mountChip();
    chip.click();
    await settle(STAND_IN_OFFER_AFTER_MS - 1);
    expect(box()).toBeNull();
    expect(gridCancel(panel).hidden).toBe(false);
    await settle(1);
    expect(words()).toContain('Would you like to play the bot Pikafish Level 2 instead?');
    expect(control('Stop searching')).toBeUndefined();
    expect(gridCancel(panel).hidden).toBe(false);
    expect(server.rooms()).toEqual([]);
    control('Play the bot')!.click();
    await settle();
    expect(server.rooms().map((call) => call.body)).toEqual([
      expect.objectContaining({ mode: 'pve', gameSpecId: 'jieqi', timeControl: FIVE }),
    ]);
    expect(navigate.mock.calls).toEqual([['/room/bot-1']]);
  });

  it('Cancel puts the grid back, and another search starts its own wait', async () => {
    net();
    const { panel, chip } = mountChip();
    chip.click();
    await settle(12_000);
    gridCancel(panel).click();
    await settle();
    expect(chip.classList.contains('is-waiting')).toBe(false);
    chip.click();
    await settle(12_000);
    expect(box()).toBeNull();
    await settle(8_000);
    expect(document.querySelectorAll('.landing-stand-in')).toHaveLength(1);
  });
});

describe('the Play dialog', () => {
  const start = () => document.querySelector<HTMLButtonElement>('button.landing-setup-start')!;
  const open = async (): Promise<string> => {
    openLandingSetupDialog({ mode: 'lobby', initialGameSpecId: 'xiangqi', locale: 'en' });
    await settle();
    const label = start().textContent ?? '';
    start().click();
    await settle();
    return label;
  };
  const closeDialog = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

  it('waits in the window, offers the bot, and a press starts it', async () => {
    const server = net();
    await open();
    expect(words()).toBe(WAITING);
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(words()).toBe(OFFER);
    expect(server.rooms()).toEqual([]);
    control('Play the bot')!.click();
    await settle();
    expect(server.rooms()).toHaveLength(1);
    expect(navigate.mock.calls).toEqual([['/room/bot-1']]);
    expect(document.querySelector('.landing-setup-overlay')).toBeNull();
  });

  it('Cancel gives the start button back', async () => {
    const server = net();
    const label = await open();
    control('Stop searching')!.click();
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(box()).toBeNull();
    expect(start().disabled).toBe(false);
    expect(start().textContent).toBe(label);
    expect(server.rooms()).toEqual([]);
    closeDialog();
  });

  it('closing the window ends the search', async () => {
    const server = net();
    await open();
    await settle(5_000);
    closeDialog();
    await settle(STAND_IN_OFFER_AFTER_MS);
    expect(server.withdraws()).toEqual(['/api/lobby/t1']);
    expect(server.rooms()).toEqual([]);
  });
});
