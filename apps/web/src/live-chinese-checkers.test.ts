import { readFileSync } from 'node:fs';
import {
  applyChineseCheckersRoomMove,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  getChineseCheckersLegalMoves,
  getChineseCheckersPlayerView,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TenantSocketClientOptions,
  TenantSocketFrame,
} from './variant-tenant/socket-client.js';

const socket = vi.hoisted(() => ({
  options: null as TenantSocketClientOptions | null,
  sent: [] as unknown[],
}));
vi.mock('./variant-tenant/socket-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./variant-tenant/socket-client.js')>();
  return {
    ...actual,
    createTenantSocketClient: (options: TenantSocketClientOptions) => {
      socket.options = options;
      return {
        connect: () => {},
        close: () => {},
        reconnectNow: () => {},
        startPing: () => {},
        send: (payload: unknown) => {
          socket.sent.push(payload);
          return true;
        },
        connection: () => 'connected',
        noticeTier: () => 'none',
        closeReason: () => '',
        clientId: () => 'test-client',
        latencyMs: () => null,
        reconnectAttempt: () => 0,
      };
    },
  };
});

const ROOM = 'ccp_webtest';

/** The selector list of seat-disc-ink.css's red-and-blue family block: the
 *  block whose second seat wears the blue ink. */
function redBlueInkScope(): string {
  const css = readFileSync('src/seat-disc-ink.css', 'utf8');
  const block = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, , body]) =>
    /--seat-second-ink:\s*var\(--ink-blue\)/.test(body ?? ''),
  );
  if (!block?.[1]) throw new Error('no red-and-blue ink block');
  return block[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
}

/** Every seat-disc ink class under `root`, sorted and deduplicated. */
function seatDiscInks(root: ParentNode): string[] {
  return [
    ...new Set(
      [...root.querySelectorAll('.seat-disc')].flatMap((disc) =>
        [...disc.classList].filter((name) => name.startsWith('seat-disc--')),
      ),
    ),
  ].sort();
}

type Logged = { move: ChineseCheckersMove; color: ChineseCheckersSide };

/** `plies` legal moves, each the side to move's first legal move. */
function play(plies: number): { state: ChineseCheckersRoomState; log: Logged[] } {
  let state = createChineseCheckersRoomState(ROOM);
  const log: Logged[] = [];
  for (let i = 0; i < plies; i += 1) {
    const seat = state.turn;
    const move = getChineseCheckersLegalMoves(chineseCheckersKernelState(state))[0];
    if (!move) throw new Error('no legal move');
    const next = applyChineseCheckersRoomMove(state, move);
    if (!next.ok) throw new Error(next.reason);
    state = next.state;
    log.push({ move, color: seat });
  }
  return { state, log };
}

function resigned(plies: number) {
  const { state, log } = play(plies);
  return {
    state: {
      ...state,
      status: { type: 'finished', winner: 'blue', reason: 'resignation' },
    } as ChineseCheckersRoomState,
    log,
  };
}

/** Mounts the room as red; `people` makes it an invite room against a person. */
async function mount(state: ChineseCheckersRoomState, log: readonly Logged[], people = false) {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', `/room/${ROOM}`);
  socket.sent = [];
  socket.options = null;
  vi.resetModules();
  const { bootstrapChineseCheckersLiveRoom } = await import('./live-chinese-checkers.js');
  bootstrapChineseCheckersLiveRoom();
  const options = socket.options as TenantSocketClientOptions | null;
  if (!options) throw new Error('no socket');
  options.applyHello({
    type: 'hello',
    seat: 'red',
    seats: { red: 'red-player', blue: 'blue-player' },
    state: getChineseCheckersPlayerView(state, 'red'),
    events: [
      { type: 'room-created', roomId: ROOM, gameSpecId: 'chinese-checkers', at: 0 },
      ...log.map((entry, index) => ({
        type: 'move-played',
        color: entry.color,
        move: entry.move,
        at: index + 1,
        ply: index + 1,
      })),
    ],
    timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    ...(people
      ? { roomMode: 'pvp', rematch: { offers: {}, finalizedRoomId: null } }
      : { roomMode: 'pve', pveEngineId: 'chinese-checkers-level-1' }),
  } as unknown as TenantSocketFrame);
  options.render();
  return options;
}

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 404 })),
  );
  vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Chinese checkers live room', () => {
  // A finished bot room offers the rematch, a new bot game, the finished
  // game's review page and the shared invite row, and nothing that leads back
  // to this room.
  it('ends a bot game with Rematch, New game and a link to its review page', async () => {
    const { state, log } = resigned(3);
    await mount(state, log);
    const actions = document.querySelector<HTMLElement>('.postgame-actions');
    expect(actions).not.toBeNull();
    const labels = [...(actions?.children ?? [])].map((child) => child.textContent?.trim());
    // Challenge a friend is the shared post-game invite row, open now that
    // the game has invite rooms (#1232).
    expect(labels).toEqual(['Rematch', 'Review game', 'New game', 'Challenge a friend']);
    const hrefs = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toContain('/?play=computer&variant=chinese-checkers');
    // The move menu's "Review from this move" opens the same page at its ply.
    expect(hrefs.filter((href) => href?.includes(ROOM)).sort()).toEqual([
      `/chinese-checkers/game/${ROOM}`,
      `/chinese-checkers/game/${ROOM}?ply=3`,
    ]);
    expect(hrefs.filter((href) => href?.includes('play=friend'))).toEqual([
      '/?play=friend&variant=chinese-checkers&side=random',
    ]);
  });

  // An invite room between people (#1232) ends with the mutual rematch offer,
  // the same block Gomoku's friend rooms have: Rematch sends an offer over the
  // room's socket, and no bot room is created.
  it('ends a game between people with a Rematch offer sent over the socket', async () => {
    const { state, log } = resigned(3);
    await mount(state, log, true);
    const actions = document.querySelector<HTMLElement>('.postgame-actions');
    expect(actions).not.toBeNull();
    const rematch = [...(actions?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Rematch',
    );
    expect(rematch).toBeDefined();
    const fetchSpy = vi.mocked(fetch);
    fetchSpy.mockClear();
    rematch!.click();
    expect(socket.sent).toContainEqual({ type: 'rematch:offer' });
    expect(fetchSpy.mock.calls.some(([input]) => String(input) === '/api/rooms')).toBe(false);
  });

  // A bot game aborted before the first move still offers a way to play: the
  // same New game link the finished panel has, and nothing else.
  it('offers New game after a bot game aborted before the first move', async () => {
    const { state, log } = play(0);
    await mount(
      {
        ...state,
        status: { type: 'aborted', reason: 'pregame-timeout' },
      } as ChineseCheckersRoomState,
      log,
    );
    const actions = document.querySelector<HTMLElement>('.postgame-actions');
    expect(actions).not.toBeNull();
    const links = [...(actions?.children ?? [])].map((child) => [
      child.textContent?.trim(),
      child.getAttribute('href'),
    ]);
    expect(links).toEqual([['New game', '/?play=computer&variant=chinese-checkers']]);
  });

  // A piece of yours with nowhere to go says so at the hole, like every other
  // refused tap, and is not left selected.
  it('says a blocked own piece has no moves and does not select it', async () => {
    const { state, log } = play(0);
    await mount(state, log);
    const kernel = chineseCheckersKernelState(state);
    const legal = getChineseCheckersLegalMoves(kernel);
    const blocked = kernel.board.findIndex(
      (side, hole) => side === 'red' && !legal.some((move) => move.from === hole),
    );
    expect(blocked).toBeGreaterThanOrEqual(0);
    document
      .querySelector(`[data-hole="${blocked}"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector('[data-cc-notice]')?.textContent).toBe(
      'That piece has no moves right now.',
    );
    expect(document.querySelector('.cc-selected')).toBeNull();
    expect(socket.sent.filter((sent) => (sent as { type?: string }).type === 'move')).toEqual([]);
  });

  // The second seat is Blue on every seat disc of the live room (the clock
  // rows and the game card), and every disc sits under the red-and-blue ink
  // block of seat-disc-ink.css, so the page's second-seat tokens are blue too.
  // Planted failure: a seatInk hook mapping 'blue' to 'black' fails the ink set.
  it('paints the second seat Blue on every seat disc', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    expect(seatDiscInks(document.body)).toEqual(['seat-disc--blue', 'seat-disc--red']);
    expect(document.body.textContent).not.toMatch(/Black/);
    const scope = redBlueInkScope();
    for (const disc of document.querySelectorAll('.seat-disc')) {
      expect(disc.closest(scope)).not.toBeNull();
    }
  });

  // Nothing is ever face down or captured in Chinese checkers, so no state of
  // its room may say so, in text or in an attribute.
  it('says nothing about face-down or captured pieces in play or after the game', async () => {
    for (const { state, log } of [play(0), play(4), resigned(4)]) {
      await mount(state, log);
      // Class names (captures-strip, hidden-pool) are layout hooks, not words a
      // reader meets; text and every labelling attribute are.
      const said = [
        document.body.textContent ?? '',
        ...[...document.querySelectorAll('[aria-label], [title], [alt]')].flatMap((el) =>
          ['aria-label', 'title', 'alt'].map((name) => el.getAttribute(name) ?? ''),
        ),
      ].join('\n');
      expect(said).not.toMatch(/face[- ]down|captur|hidden pool/i);
      window.dispatchEvent(new Event('pagehide'));
    }
  });
});
