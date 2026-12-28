import { TIME_CONTROLS } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureLocaleCatalog } from './i18n/catalog.js';
import {
  botPaceFloor,
  CUSTOM_INCREMENT_STEPS_MS,
  CUSTOM_INITIAL_STEPS_MS,
  normalizeStoredCustomPace,
} from './landing-pace-sliders.js';
import {
  closeActiveLandingDialog,
  openLandingSetupDialog,
  setRoomNavigator,
} from './landing-play.js';
import { setRatedModeEnabled } from './rated-flag.js';
import { setResolvedSignedIn } from './signed-in-state.js';
import { landingPhoneMediaQuery } from './site-shell.js';
import { jungleEngineOptions, setJungleEngineOptions } from './variant-tenant/registry.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
// The bots the server says it can seat in Jungle.
const JUNGLE_ROSTER = jungleEngineOptions(null);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('custom pace steps', () => {
  it.each([
    ['minutes', CUSTOM_INITIAL_STEPS_MS],
    ['seconds', CUSTOM_INCREMENT_STEPS_MS],
  ])('climbs without repeats and widens toward the long end (%s)', (_name, steps) => {
    const gaps = steps.slice(1).map((step, i) => step - steps[i]!);
    expect(Math.min(...gaps)).toBeGreaterThan(0);
    expect(gaps.at(-1)).toBeGreaterThan(gaps[0]!);
  });

  it('stays inside the range the server takes: 10 s to 60 min, 0 to 30 s a move', () => {
    expect(CUSTOM_INITIAL_STEPS_MS[0]).toBeGreaterThanOrEqual(10_000);
    expect(CUSTOM_INITIAL_STEPS_MS.at(-1)).toBe(60 * 60_000);
    expect(CUSTOM_INCREMENT_STEPS_MS[0]).toBe(0);
    expect(CUSTOM_INCREMENT_STEPS_MS.at(-1)).toBe(30_000);
  });

  it('holds every preset, because the sliders open on the picked one', () => {
    for (const preset of TIME_CONTROLS) {
      expect(CUSTOM_INITIAL_STEPS_MS, preset.id).toContain(preset.initialMs);
      expect(CUSTOM_INCREMENT_STEPS_MS, preset.id).toContain(preset.incrementMs);
    }
  });

  it('drops a stored pace the sliders cannot show', () => {
    expect(normalizeStoredCustomPace({ initialMs: 1_200_000, incrementMs: 10_000 })).toEqual({
      initialMs: 1_200_000,
      incrementMs: 10_000,
    });
    for (const bad of [
      null,
      '20+10',
      {},
      { initialMs: 37 * 60_000, incrementMs: 0 },
      { initialMs: 1_200_000, incrementMs: '10000' },
      { initialMs: 1_200_000, incrementMs: 90_000 },
      // Above the 60 min + 30 s cap (cut from 180 min + 60 s on 2026-12-14).
      { initialMs: 180 * 60_000, incrementMs: 0 },
      { initialMs: 1_200_000, incrementMs: 45_000 },
    ])
      expect(normalizeStoredCustomPace(bad)).toBeUndefined();
  });
});

describe('custom time in the Play a game window', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let phone: boolean;

  beforeEach(() => {
    phone = false;
    const values = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        get length() {
          return values.size;
        },
        clear: () => values.clear(),
        getItem: (key: string) => values.get(key) ?? null,
        key: (index: number) => [...values.keys()][index] ?? null,
        removeItem: (key: string) => void values.delete(key),
        setItem: (key: string, value: string) => void values.set(key, value),
      },
    });
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: phone && query === landingPhoneMediaQuery,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    );
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
    fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/rooms') return json({ url: '/room/custom' }, 201);
      // A Fog bot game resolves its bot from the roster before it posts.
      if (String(input) === '/api/engines/playable') {
        return json({
          engines: [{ id: 'python-v2-v1.6', name: 'Misty 1.6', kind: 'container' }],
          jungleEngines: JUNGLE_ROSTER,
        });
      }
      return json({}, 404);
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    setResolvedSignedIn(true);
    setRatedModeEnabled(true, true);
  });

  afterEach(() => {
    closeActiveLandingDialog();
    document.body.replaceChildren();
    setRoomNavigator(null);
    setResolvedSignedIn(undefined);
    setRatedModeEnabled(false);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const open = (
    mode: 'pve' | 'lobby' | 'pvp' = 'pve',
    over: Partial<Parameters<typeof openLandingSetupDialog>[0]> = {},
  ) =>
    openLandingSetupDialog({
      mode,
      modeSwitcher: true,
      initialGameSpecId: 'xiangqi',
      initialRated: false,
      initialTimeMode: 'realtime',
      ...over,
    });
  const one = <T extends HTMLElement>(selector: string) => {
    const el = document.querySelector<T>(selector);
    expect(el, selector).not.toBeNull();
    return el!;
  };
  const custom = () => one<HTMLButtonElement>('[data-time-custom]');
  const sliders = () => one('.landing-pace-sliders');
  const inputs = () =>
    [...sliders().querySelectorAll('input')] as [HTMLInputElement, HTMLInputElement];
  const presets = () => one('.landing-time-presets:not(.landing-correspondence-presets)');
  const option = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')].find((button) =>
      button.textContent?.startsWith(label),
    )!;
  const slide = (minutes: number, seconds: number) => {
    const [m, s] = inputs();
    m.value = String(CUSTOM_INITIAL_STEPS_MS.indexOf(minutes * 60_000));
    m.dispatchEvent(new Event('input', { bubbles: true }));
    s.value = String(CUSTOM_INCREMENT_STEPS_MS.indexOf(seconds * 1_000));
    s.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const start = async () => {
    one<HTMLButtonElement>('button.landing-setup-start').click();
    // A Fog bot game waits for the bot roster before it posts (fog-pending-engine).
    await vi.waitFor(() =>
      expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/api/rooms')).toBe(true),
    );
    const [, init] = fetchSpy.mock.calls.find(([url]) => String(url) === '/api/rooms')!;
    return JSON.parse(String((init as RequestInit).body));
  };

  it('opens on the picked preset, names the speed as it moves, and goes back', () => {
    open();
    option('5 + 5').click();
    expect(sliders().hidden).toBe(true);
    custom().click();
    expect(presets().hidden).toBe(true);
    expect(sliders().hidden).toBe(false);
    const [minutes, seconds] = inputs();
    expect(document.activeElement).toBe(minutes);
    expect(minutes.getAttribute('aria-valuetext')).toBe('5, Rapid');
    expect(seconds.getAttribute('aria-valuetext')).toBe('5, Rapid');

    slide(0.5, 0);
    expect(minutes.getAttribute('aria-valuetext')).toBe('0:30, Bullet');
    slide(15, 10);
    expect(one('.landing-pace-speed').textContent).toBe('Rapid');
    slide(45, 30);
    expect(one('.landing-pace-speed').textContent).toBe('Classical');
    expect(seconds.getAttribute('aria-valuetext')).toBe('30, Classical');

    one<HTMLButtonElement>('.landing-pace-back').click();
    expect(sliders().hidden).toBe(true);
    expect(presets().hidden).toBe(false);
    expect(document.activeElement).toBe(custom());
    expect(option('5 + 5').getAttribute('aria-checked')).toBe('true');
    // The sliders keep what was set for as long as the window is open.
    custom().click();
    expect(minutes.getAttribute('aria-valuetext')).toBe('45, Classical');
  });

  it('puts the speed in the hint line on a phone, which has no room beside the sliders', () => {
    phone = true;
    open();
    const hint = one('[data-setup-section="time"] .landing-setup-row-hint');
    expect(hint.textContent).toBe('minutes + seconds per move');
    custom().click();
    slide(60, 30);
    expect(hint.textContent).toBe('Classical');
    one<HTMLButtonElement>('.landing-pace-back').click();
    expect(hint.textContent).toBe('minutes + seconds per move');
  });

  // The sheet cancels touch moves so a swipe cannot drag the page behind it, and
  // a cancelled move never reaches a range input: the thumb stays where it was.
  it('lets a sideways touch drag through to a slider, and still holds the page', () => {
    phone = true;
    open();
    custom().click();
    const touch = (target: Element, type: string, clientX: number, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: [{ clientX, clientY }] });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const [minutes] = inputs();
    touch(minutes, 'touchstart', 100, 100);
    expect(touch(minutes, 'touchmove', 110, 103)).toBe(false);
    // Once it is a slide it stays one, wherever the finger drifts.
    expect(touch(minutes, 'touchmove', 101, 140)).toBe(false);
    touch(minutes, 'touchstart', 100, 100);
    expect(touch(minutes, 'touchmove', 102, 120)).toBe(true);
    const back = one('.landing-pace-back');
    touch(back, 'touchstart', 100, 100);
    expect(touch(back, 'touchmove', 130, 100)).toBe(true);
  });

  it.each(['pve', 'pvp'] as const)('starts a casual %s game at the custom pace', async (mode) => {
    open(mode);
    custom().click();
    slide(25, 12);
    expect(await start()).toMatchObject({
      mode,
      rated: false,
      timeControl: { initialMs: 1_500_000, incrementMs: 12_000 },
    });
    // Remembered for the next game of the same kind, and not for another kind.
    open(mode);
    expect(sliders().hidden).toBe(false);
    expect(inputs().map((input) => input.getAttribute('aria-valuetext'))).toEqual([
      '25, Classical',
      '12, Classical',
    ]);
    open('lobby');
    expect(sliders().hidden).toBe(true);
  });

  it('starts at the preset after Back, and remembers no custom pace', async () => {
    open();
    option('3 + 2').click();
    custom().click();
    slide(90, 30);
    one<HTMLButtonElement>('.landing-pace-back').click();
    expect((await start()).timeControl).toEqual({ initialMs: 180_000, incrementMs: 2_000 });
    open();
    expect(sliders().hidden).toBe(true);
  });

  it("remembers sliders left on a preset's numbers as that preset", async () => {
    open();
    custom().click();
    slide(30, 20);
    expect((await start()).timeControl).toEqual({ initialMs: 1_800_000, incrementMs: 20_000 });
    open();
    expect(sliders().hidden).toBe(true);
    expect(option('30 + 20').getAttribute('aria-checked')).toBe('true');
  });

  // #1398: an online seek takes a custom clock, casual or rated; a rated one
  // rates in the class its estimated length falls in.
  it.each([false, true])('seeks online at the custom pace (rated: %s)', async (rated) => {
    const lobby = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/lobby' && init?.method === 'POST'
        ? json({ status: 'waiting', ticketId: 't1', pollAfterMs: 60_000 }, 202)
        : json({}, 404),
    );
    vi.stubGlobal('fetch', lobby);
    open('lobby', { initialRated: rated });
    expect(custom().hidden).toBe(false);
    custom().click();
    slide(8, 3);
    one<HTMLButtonElement>('button.landing-setup-start').click();
    await flush();
    const [, init] = lobby.mock.calls.find(
      ([url, request]) => String(url) === '/api/lobby' && request?.method === 'POST',
    )!;
    expect(JSON.parse(String(init!.body))).toMatchObject({
      gameSpecId: 'xiangqi',
      rated,
      timeControl: { initialMs: 480_000, incrementMs: 3_000 },
    });
  });

  it('keeps an online seek to the presets where that lobby takes only presets', () => {
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'true');
    open('lobby', { initialGameSpecId: 'xiangqi-mahjong' as 'dark-chess' });
    expect(custom().hidden).toBe(true);
  });

  // Custom time (#1375): a Fog friend game has the full range. A Fog bot game
  // takes 5+5 and 10+5 only (#1431, decided 2026-12-14), which the server also
  // enforces: no Custom, and only those two chips.
  it.each(['dark-chess', 'dark-xiangqi'])(
    'is offered for a Fog friend game with the full range (%s)',
    async (gameSpecId) => {
      vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
      open('pvp', { initialGameSpecId: gameSpecId as 'dark-chess' });
      expect(custom().hidden).toBe(false);
      custom().click();
      expect(sliders().hidden).toBe(false);
      expect(inputs().map((input) => input.min)).toEqual(['0', '0']);
      slide(0.5, 0);
      expect(await start()).toMatchObject({
        mode: 'pvp',
        rated: false,
        timeControl: { initialMs: 30_000, incrementMs: 0 },
      });
    },
  );

  it.each(['dark-chess', 'dark-xiangqi'])(
    'is not offered for a Fog bot game, which shows only 5+5 and 10+5 (%s)',
    async (gameSpecId) => {
      vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
      open('pve', { initialGameSpecId: gameSpecId as 'dark-chess' });
      expect(custom().hidden).toBe(true);
      expect(sliders().hidden).toBe(true);
      const chips = [...presets().querySelectorAll<HTMLButtonElement>('.landing-start-option')]
        .filter((chip) => !chip.hidden)
        .map((chip) => chip.textContent?.replace(/\s+/g, ''));
      expect(chips.map((label) => label?.match(/^\d+\+\d+/)?.[0])).toEqual(['5+5', '10+5']);
      expect(await start()).toMatchObject({
        mode: 'pve',
        timeControl: { initialMs: 600_000, incrementMs: 5_000 },
      });
    },
  );

  it('gives way to the presets on Rated and comes back on Casual', async () => {
    open('pvp');
    custom().click();
    slide(25, 12);
    option('Rated').click();
    expect(sliders().hidden).toBe(true);
    expect(presets().hidden).toBe(false);
    expect(custom().hidden).toBe(true);
    option('Casual').click();
    expect(sliders().hidden).toBe(false);
    option('Rated').click();
    const body = await start();
    expect(body.rated).toBe(true);
    expect(
      TIME_CONTROLS.some(
        (preset) =>
          preset.initialMs === body.timeControl.initialMs &&
          preset.incrementMs === body.timeControl.incrementMs,
      ),
    ).toBe(true);
  });

  it('gives way to the presets for a named player and comes back for a link', () => {
    open('pvp');
    custom().click();
    one<HTMLButtonElement>('[data-send-to="player"]').click();
    expect(sliders().hidden).toBe(true);
    expect(custom().hidden).toBe(true);
    one<HTMLButtonElement>('[data-send-to="link"]').click();
    expect(sliders().hidden).toBe(false);
  });

  it('gives way to days per move in correspondence', () => {
    open('pvp');
    custom().click();
    one<HTMLButtonElement>('.landing-time-mode button:nth-child(2)').click();
    expect(sliders().hidden).toBe(true);
    expect(one('.landing-correspondence-presets').hidden).toBe(false);
    one<HTMLButtonElement>('.landing-time-mode button:first-child').click();
    expect(sliders().hidden).toBe(false);
  });

  // #1484: KataGo Jungle's cheapest move takes about 0.75 s, so at 1+0 it loses
  // on time. The server refuses that game (its bot-clock-floor.test.ts), and the
  // window never offers it.
  describe('against a bot that needs time for each move', () => {
    const KATAGO = 'katago-jungle';
    const MISTY = 'misty-jungle-level-2';
    const jungle = (engineId: string, mode: 'pve' | 'pvp' = 'pve') =>
      open(mode, {
        initialGameSpecId: 'jungle' as 'dark-chess',
        initialEngineId: engineId,
      });
    const pickBot = (engineId: string) => {
      const select = one<HTMLSelectElement>('.landing-engine-select');
      select.value = engineId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const shown = () => {
      const [m, s] = inputs();
      const minutes = CUSTOM_INITIAL_STEPS_MS[Number(m.value)]! / 60_000;
      return `${minutes}+${CUSTOM_INCREMENT_STEPS_MS[Number(s.value)]! / 1_000}`;
    };
    const reason = () => one('.landing-pace-floor').textContent;
    beforeEach(() => setJungleEngineOptions(JUNGLE_ROSTER));
    const KATAGO_REASON = 'KataGo needs at least 1 second a move on clocks under 5 minutes.';

    it('never starts KataGo Jungle at 1+0', async () => {
      jungle(KATAGO);
      custom().click();
      slide(1, 0);
      expect(await start()).toMatchObject({
        engineId: KATAGO,
        timeControl: { initialMs: 60_000, incrementMs: 1_000 },
      });
    });

    it('moves the seconds up to the least that is enough, and says why', () => {
      jungle(KATAGO);
      custom().click();
      slide(5, 0);
      expect([shown(), reason()]).toEqual(['5+0', '']);
      slide(1, 0);
      expect([shown(), reason()]).toEqual(['1+1', KATAGO_REASON]);
      // It says so on the slider itself, and aloud when it changes.
      const line = one('.landing-pace-floor');
      expect(line.getAttribute('role')).toBe('status');
      expect(inputs()[1].getAttribute('aria-describedby')).toBe(line.id);
      expect(inputs()[1].getAttribute('aria-valuetext')).toMatch(/^1, /);
      // Above the floor there is nothing to explain.
      slide(1, 5);
      expect([shown(), reason()]).toEqual(['1+5', '']);
      slide(4, 0);
      expect([shown(), reason()]).toEqual(['4+1', KATAGO_REASON]);
    });

    it('follows the bot when it is changed after the clock', async () => {
      jungle(MISTY);
      custom().click();
      slide(1, 0);
      expect([shown(), reason()]).toEqual(['1+0', '']);
      pickBot(KATAGO);
      expect([shown(), reason()]).toEqual(['1+1', KATAGO_REASON]);
      pickBot(MISTY);
      expect(reason()).toBe('');
      slide(1, 0);
      expect(shown()).toBe('1+0');
      expect((await start()).timeControl).toEqual({ initialMs: 60_000, incrementMs: 0 });
    });

    it('raises a remembered 1+0 when the window opens on that bot', async () => {
      jungle(MISTY);
      custom().click();
      slide(1, 0);
      await start();
      fetchSpy.mockClear();
      jungle(KATAGO);
      expect(sliders().hidden).toBe(false);
      expect([shown(), reason()]).toEqual(['1+1', KATAGO_REASON]);
      expect((await start()).timeControl).toEqual({ initialMs: 60_000, incrementMs: 1_000 });
    });

    it('leaves a game between people alone', () => {
      jungle(KATAGO, 'pvp');
      custom().click();
      slide(1, 0);
      expect([shown(), reason()]).toEqual(['1+0', '']);
    });

    it('drops a preset the bot cannot play, and offers it to the levels that can', () => {
      vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
      open('pve', {
        initialGameSpecId: 'chinese-checkers' as 'dark-chess',
        initialEngineId: 'chinese-checkers-level-6',
      });
      option('1 + 1').click();
      expect(option('1 + 1').getAttribute('aria-checked')).toBe('true');
      pickBot('chinese-checkers-level-7');
      expect(option('1 + 1').hidden).toBe(true);
      expect(option('1 + 1').getAttribute('aria-checked')).toBe('false');
      expect(option('3 + 2').hidden).toBe(false);
      pickBot('chinese-checkers-level-6');
      expect(option('1 + 1').hidden).toBe(false);
    });

    it('names the bot, the seconds and the clock in each language', async () => {
      await Promise.all([ensureLocaleCatalog('zh-Hans'), ensureLocaleCatalog('zh-Hant')]);
      const katago = { gameSpecId: 'jungle', engineId: KATAGO, name: 'KataGo' };
      const said = (locale: 'en' | 'zh-Hans' | 'zh-Hant') =>
        botPaceFloor(katago, 60_000, locale)?.reason;
      expect(said('en')).toBe(KATAGO_REASON);
      expect(said('zh-Hans')).toBe('基本用时少于5分钟时，KataGo每步至少需要加1秒。');
      expect(said('zh-Hant')).toBe('基本用時少於5分鐘時，KataGo每步至少需要加1秒。');
      // Two seconds, not "2 second", for a bot that needs them.
      const slow = {
        gameSpecId: 'chinese-checkers',
        engineId: 'chinese-checkers-level-7',
        name: 'Level 7',
      };
      expect(botPaceFloor(slow, 60_000, 'en')?.reason).toBe(
        'Level 7 needs at least 2 seconds a move on clocks under 4 minutes.',
      );
    });
  });
});
