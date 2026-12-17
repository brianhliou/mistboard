import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadLandingContent } from './landing.js';
import { buildLandingNextLevel } from './landing-next-level.js';
import { buildLandingPlayPanel, fallbackPlayableEngines } from './landing-play.js';
import type { LastFinishedGame } from './last-finished-game.js';

vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  track: vi.fn(),
}));

// The homepage's Next level button (#1450).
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

const JIEQI_WIN: LastFinishedGame = {
  roomId: 'jq_1',
  gameSpecId: 'jieqi',
  mode: 'pve',
  won: true,
  engineId: 'pikafish-jieqi-level-2',
  timeControl: { initialMs: 300_000, incrementMs: 5_000 },
};

function rememberLast(game: LastFinishedGame): void {
  window.localStorage.setItem(
    'mistboard:last-finished-game',
    JSON.stringify({ last: game, seen: [game.roomId] }),
  );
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

describe('homepage Next level', () => {
  it('names the game and the next bot under the title', () => {
    const button = buildLandingNextLevel('en', JIEQI_WIN);
    expect(button?.tagName).toBe('BUTTON');
    expect(button?.querySelector('.landing-next-level-title')?.textContent).toBe('Next level');
    expect(button?.querySelector('.landing-next-level-sub')?.textContent).toBe(
      'Jieqi · Pikafish Level 3',
    );
    expect(button?.textContent).not.toContain('—');
    expect(button?.querySelector('.landing-play-icon .ui-icon')).not.toBeNull();
    expect(button?.classList).not.toContain('landing-play-action-primary');
  });

  it('is absent after a loss, a person game or the top rung', () => {
    expect(buildLandingNextLevel('en', null)).toBeNull();
    expect(buildLandingNextLevel('en', { ...JIEQI_WIN, won: false })).toBeNull();
    expect(buildLandingNextLevel('en', { ...JIEQI_WIN, mode: 'pvp', engineId: null })).toBeNull();
    expect(buildLandingNextLevel('en', { ...JIEQI_WIN, engineId: 'ab-jchess-jieqi' })).toBeNull();
  });

  it('starts the same game and pace against the next level', async () => {
    fetchSpy.mockImplementation(async () =>
      Response.json({ url: '/jieqi/room-2' }, { status: 201 }),
    );
    const button = buildLandingNextLevel('en', JIEQI_WIN);
    document.body.append(button!);
    button!.click();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/rooms');
    expect(JSON.parse(String(init.body))).toEqual({
      mode: 'pve',
      engineId: 'pikafish-jieqi-level-3',
      gameSpecId: 'jieqi',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
      preferredColor: 'random',
      rated: false,
    });
  });

  it('sits right under Play a game in the play panel, and only after a ladder win', () => {
    rememberLast(JIEQI_WIN);
    const panel = buildLandingPlayPanel(fallbackPlayableEngines(), { locale: 'en' });
    const primary = panel.querySelector('.landing-play-action-primary');
    const next = panel.querySelector('.landing-next-level');
    expect(next).not.toBeNull();
    expect(primary?.nextElementSibling).toBe(next);
    expect(panel.querySelectorAll('.landing-next-level')).toHaveLength(1);

    rememberLast({ ...JIEQI_WIN, roomId: 'jq_2', won: false });
    expect(
      buildLandingPlayPanel(fallbackPlayableEngines(), { locale: 'en' }).querySelector(
        '.landing-next-level',
      ),
    ).toBeNull();
  });

  it('is a 56px secondary, 8px under Play a game', () => {
    const css = readFileSync('src/landing-play.css', 'utf8');
    const selector = '.landing-play-panel > .landing-play-action.landing-next-level {';
    const start = css.indexOf(selector);
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toContain('min-height: 56px;');
    expect(rule).toContain('height: 56px;');
    // The panel's gap is 10px.
    expect(rule).toContain('margin-top: -2px;');
    expect(rule).not.toContain('var(--site-on-accent)');
  });
});
