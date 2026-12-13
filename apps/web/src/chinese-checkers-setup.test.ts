import { CHINESE_CHECKERS_SPEC_ID } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enabledLandingVariantGameSpecs,
  landingPlayDeepLinkAccepts,
  maybeOpenPlayDeepLink,
  roomCreationRequestBody,
  setRoomNavigator,
} from './landing-play.js';
import { playAgainEngineId } from './live-chinese-checkers.js';
import { updateColorOptionButton } from './setup-panel-parts.js';
import { webVariantTenantForSpecId } from './variant-tenant/registry.js';

// Chinese checkers (#1232) is unlaunched: every door (the play menus, the
// ?play=computer, ?play=lobby and ?play=friend deep links) is open only while
// the build flag is on. A game between people is casual: an invite room, a
// Find opponent seek, or a correspondence game.

beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 })),
  );
});
afterEach(() => {
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setRoomNavigator(null);
});

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const dialogs = () => document.querySelectorAll('.landing-setup-dialog');
const offersChineseCheckers = (): boolean =>
  /Chinese Checkers/.test(document.querySelector('.landing-setup-dialog')?.textContent ?? '');
function openLink(play: 'computer' | 'lobby' | 'friend'): void {
  window.history.replaceState(null, '', `/?play=${play}&gameSpecId=${CHINESE_CHECKERS_SPEC_ID}`);
  maybeOpenPlayDeepLink([]);
}

describe('Chinese checkers setup, flag on: Computer, Online and Friend', () => {
  beforeEach(() => vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true'));

  it('accepts Computer, Online and Friend links', () => {
    expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, 'pve')).toBe(true);
    expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, 'lobby')).toBe(true);
    expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, 'pvp')).toBe(true);
  });

  it('is listed in every picker while the flag is on', () => {
    for (const mode of ['pve', 'lobby', 'pvp'] as const) {
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).toContain(
        CHINESE_CHECKERS_SPEC_ID,
      );
    }
  });

  it('opens Computer setup on it from its deep link', () => {
    openLink('computer');
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(true);
  });

  it('switching from Computer to Online keeps it', () => {
    const mode = 'lobby';
    openLink('computer');
    expect(offersChineseCheckers()).toBe(true);
    document
      .querySelector<HTMLButtonElement>(`.landing-setup-dialog [data-play-mode="${mode}"]`)!
      .click();
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(true);
  });

  it('a lobby link opens Online setup on it and posts a casual seek', async () => {
    const fetchSpy = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ status: 'waiting', ticket: 't', requests: [] }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    openLink('lobby');
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(true);
    document
      .querySelector<HTMLButtonElement>('.landing-setup-start')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    const post = fetchSpy.mock.calls.find(
      ([input, init]) => String(input) === '/api/lobby' && init?.method === 'POST',
    );
    expect(post).toBeDefined();
    const body = JSON.parse(String(post?.[1]?.body));
    expect(body.gameSpecId).toBe(CHINESE_CHECKERS_SPEC_ID);
    expect(body.rated).not.toBe(true);
  });

  it('the post-game Challenge a friend link opens Friend setup on it', () => {
    window.history.replaceState(null, '', '/?play=friend&variant=chinese-checkers&side=random');
    maybeOpenPlayDeepLink([]);
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(true);
  });

  it('a Friend link opens a casual real-time invite room and goes to its URL', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input) === '/api/rooms'
        ? new Response(JSON.stringify({ url: '/room/ccp_invite' }), { status: 201 })
        : new Response('{}', { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const navigated: string[] = [];
    setRoomNavigator((url) => navigated.push(url));
    openLink('friend');
    expect(dialogs()).toHaveLength(1);
    expect(offersChineseCheckers()).toBe(true);
    // Correspondence is offered (a signed-in player's link seek), and the
    // dialog opens on real time, which is what Create room posts below.
    const paces = document.querySelector<HTMLElement>('.landing-setup-dialog .landing-time-mode');
    expect(paces?.hidden).toBe(false);
    expect(paces?.querySelector('button.selected')?.textContent).toMatch(/^Real time/);
    [...document.querySelectorAll<HTMLButtonElement>('.landing-setup-dialog button')]
      .find((button) => button.textContent === 'Create room')!
      .click();
    await flushPromises();
    const call = fetchSpy.mock.calls.find(([input]) => String(input) === '/api/rooms');
    expect(call).toBeDefined();
    const body = JSON.parse(String(call?.[1]?.body));
    expect(body).toMatchObject({ mode: 'pvp', gameSpecId: CHINESE_CHECKERS_SPEC_ID, rated: false });
    expect(body.timeControl).toBeDefined();
    expect(body).not.toHaveProperty('daysPerMove');
    expect(body).not.toHaveProperty('engineId');
    expect(navigated).toEqual(['/room/ccp_invite']);
  });
});

describe('Chinese checkers setup, flag off: absent', () => {
  beforeEach(() => vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false'));

  it('no link and no picker names it', () => {
    for (const mode of ['pve', 'lobby', 'pvp'] as const) {
      expect(landingPlayDeepLinkAccepts(CHINESE_CHECKERS_SPEC_ID, mode)).toBe(false);
      expect(enabledLandingVariantGameSpecs(mode, 'en').map((e) => e.gameSpecId)).not.toContain(
        CHINESE_CHECKERS_SPEC_ID,
      );
    }
  });

  it.each(['computer', 'lobby', 'friend'] as const)('a %s link does not open on it', (play) => {
    openLink(play);
    expect(offersChineseCheckers()).toBe(false);
  });
});

// The setup's side picker speaks first slot / second slot (red / black); the
// room seats red and blue, and the server refuses any other name.
describe('Chinese checkers side pick', () => {
  it.each([
    ['red', 'red'],
    ['black', 'blue'],
    ['random', 'random'],
  ] as const)('a %s pick asks the server for %s', (picked, sent) => {
    const body = roomCreationRequestBody(
      'pve',
      {
        gameSpecId: CHINESE_CHECKERS_SPEC_ID,
        rated: false,
        timeControl: { initialMs: 180_000, incrementMs: 2_000 },
        preferredColor: picked,
      },
      'chinese-checkers-level-3',
    );
    expect(body.preferredColor).toBe(sent);
    expect(body.engineId).toBe('chinese-checkers-level-3');
  });
});

// Level 8 is reserved for a future bot (decided 2026-12-03): the setup offers
// levels 1 to 7, and New game after a room recorded against level 8 asks for
// the top offered level, which the server accepts.
describe('Chinese checkers bot roster', () => {
  it('offers exactly levels 1 to 7', () => {
    const options = webVariantTenantForSpecId(CHINESE_CHECKERS_SPEC_ID)?.landing?.engineOptions;
    expect(options?.map((option) => [option.id, option.name])).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((level) => [
        `chinese-checkers-level-${level}`,
        `Misty Level ${level}`,
      ]),
    );
  });

  it('opens New game at the same level, or level 7 after a level 8 room', () => {
    expect(playAgainEngineId('chinese-checkers-level-3')).toBe('chinese-checkers-level-3');
    expect(playAgainEngineId('chinese-checkers-level-8')).toBe('chinese-checkers-level-7');
  });
});

// The picker shows the board's own marbles. The stone swatch drew Red as a
// black stone and Blue as a white one.
describe('Chinese checkers side swatches', () => {
  const swatches = (value: 'red' | 'black' | 'random') => {
    const button = document.createElement('button');
    button.innerHTML =
      '<span class="landing-color-glyph"></span><span class="landing-color-label"></span>';
    updateColorOptionButton(button, value, 'x', CHINESE_CHECKERS_SPEC_ID);
    return [...button.querySelectorAll('.landing-color-piece')].map((piece) => piece.className);
  };

  it.each([
    ['red', ['landing-color-piece stone marble red']],
    ['black', ['landing-color-piece stone marble blue']],
    ['random', ['landing-color-piece stone marble red', 'landing-color-piece stone marble blue']],
  ] as const)('the %s option draws %j', (value, classes) => {
    expect(swatches(value)).toEqual(classes);
  });
});
