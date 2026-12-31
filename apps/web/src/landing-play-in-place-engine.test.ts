import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPlayDeepLinkInPlace, setRoomNavigator } from './landing-play.js';
import { resetLiveStatsCacheForTests } from './live-stats-client.js';
import { resetRuntimeEngineRosterLoadForTests } from './playable-engines-fetch.js';

// Reported 2026-12-20 (room_create_failed, invalid_engine): a Fog Chess "play
// the bot" link on a rules page or article opens the Play dialog in place, and
// its Start sent the placeholder bot id, which the server refuses every time.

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

function stubServer(playable: () => Promise<Response>): Record<string, unknown>[] {
  const roomBodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/engines/playable') return playable();
      if (url === '/api/rooms') {
        roomBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({ url: '/room/fog_bot' });
      }
      if (url === '/api/live-stats') return Response.json({ playing: 0, online: 0 });
      return Response.json({}, { status: 404 });
    }),
  );
  return roomBodies;
}

function clickStart(): void {
  document
    .querySelector<HTMLButtonElement>('.landing-setup-start')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

describe('Play dialog opened in place from a rules page', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    resetLiveStatsCacheForTests();
    resetRuntimeEngineRosterLoadForTests();
  });

  afterEach(() => {
    document.body.replaceChildren();
    window.localStorage.clear();
    setRoomNavigator(null);
    resetRuntimeEngineRosterLoadForTests();
    vi.unstubAllGlobals();
  });

  it('starts a Fog Chess bot game with the bot the server lists', async () => {
    const roomBodies = stubServer(async () =>
      Response.json({
        engines: [
          { id: 'python-v2-v1.6', name: 'Misty 1.6', familyName: 'Misty', kind: 'container' },
        ],
      }),
    );
    const navigated: string[] = [];
    setRoomNavigator((url) => navigated.push(url));

    expect(openPlayDeepLinkInPlace('?play=computer&gameSpecId=dark-chess')).toBe(true);
    clickStart();

    await vi.waitFor(() => expect(navigated).toEqual(['/room/fog_bot']));
    expect(roomBodies).toHaveLength(1);
    expect(roomBodies[0]).toMatchObject({
      mode: 'pve',
      gameSpecId: 'dark-chess',
      engineId: 'python-v2-v1.6',
    });
  });

  it('waits for a roster still loading at Start instead of sending the placeholder', async () => {
    let answer: (response: Response) => void = () => {};
    const roomBodies = stubServer(() => new Promise<Response>((resolve) => (answer = resolve)));
    const navigated: string[] = [];
    setRoomNavigator((url) => navigated.push(url));

    openPlayDeepLinkInPlace('?play=computer&gameSpecId=dark-chess');
    clickStart();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(roomBodies).toEqual([]);

    answer(
      Response.json({
        engines: [
          { id: 'python-v2-v1.6', name: 'Misty 1.6', familyName: 'Misty', kind: 'container' },
        ],
      }),
    );
    await vi.waitFor(() => expect(navigated).toEqual(['/room/fog_bot']));
    expect(roomBodies[0]?.engineId).toBe('python-v2-v1.6');
  });
});
