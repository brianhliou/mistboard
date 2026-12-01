import { readFileSync } from 'node:fs';
import {
  applyChineseCheckersRoomMove,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  chineseCheckersMovePath,
  createChineseCheckersRoomState,
  getChineseCheckersLegalMoves,
  getChineseCheckersPlayerView,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chineseCheckersMoveKeyframes,
  chineseCheckersMoveTiming,
} from './chinese-checkers-anim.js';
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

/** Mounts the room as red, or as a third browser watching (`as: 'spectator'`,
 *  sent the view the server sends a spectator); `people` makes it an invite
 *  room against a person. */
async function mount(
  state: ChineseCheckersRoomState,
  log: readonly Logged[],
  people = false,
  as: 'red' | 'spectator' = 'red',
) {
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
    seat: as,
    seats: { red: 'red-player', blue: 'blue-player' },
    seatDisplayNames: { red: 'Ann', blue: 'Bob' },
    seatProfiles: { red: { handle: 'ann' }, blue: { handle: 'bob' } },
    state: getChineseCheckersPlayerView(state, 'red', as === 'spectator'),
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

  // A third browser on the invite link watches (#1232): the whole board with
  // every marble of both sides, both clocks, both names, and nothing to press.
  // The tap is refused twice over (canActNow, and a board drawn not actionable
  // drops any selection), so the check fails only if both give way.
  it('shows a spectator the full board, both clocks and names, and no seat controls', async () => {
    const { state, log } = play(4);
    await mount(state, log, true, 'spectator');
    const perSide = state.rules.piecesPerSide;
    expect(document.querySelectorAll('.cc-piece--red')).toHaveLength(perSide);
    expect(document.querySelectorAll('.cc-piece--blue')).toHaveLength(perSide);
    // The board on the page is the room's board, hole for hole.
    const drawn = [...document.querySelectorAll('.cc-piece')]
      .map((piece) => Number(piece.getAttribute('data-piece-hole')))
      .sort((a, b) => a - b);
    const occupied = chineseCheckersKernelState(state)
      .board.flatMap((side, hole) => (side ? [hole] : []))
      .sort((a, b) => a - b);
    expect(drawn).toEqual(occupied);
    expect(document.querySelectorAll('.cc-last-path, .cc-last-to').length).toBeGreaterThan(0);

    for (const slot of ['[data-clock-top]', '[data-clock-bottom]']) {
      expect(document.querySelector(slot)?.textContent, slot).toMatch(/\d:\d\d/);
    }
    const said = document.body.textContent ?? '';
    expect(said).toContain('Ann');
    expect(said).toContain('Bob');

    // Nothing to press: no hole is focusable, no resign or draw control, and
    // a tap on a marble of the side to move neither selects it nor sends.
    expect(document.querySelectorAll('.cc-hit[tabindex]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-game-action]')).toHaveLength(0);
    const movable = getChineseCheckersLegalMoves(chineseCheckersKernelState(state))[0]!.from;
    document
      .querySelector(`[data-hole="${movable}"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector('.cc-selected')).toBeNull();
    expect(document.querySelectorAll('.cc-hint')).toHaveLength(0);
    expect(socket.sent.filter((sent) => (sent as { type?: string }).type === 'move')).toEqual([]);
  });

  // After the finish the spectator gets the review link and nothing that
  // plays: no Rematch (that is the two players' offer) and no New game.
  // Planted 2026-12-01: with both seat guards removed (room-chrome's `seated`
  // and tenant-rematch's null seat) the label check fails on 'Rematch'.
  it('ends a watched game with no Rematch and no New game for the spectator', async () => {
    const { state, log } = resigned(4);
    await mount(state, log, true, 'spectator');
    const actions = document.querySelector<HTMLElement>('.postgame-actions');
    const labels = [...(actions?.children ?? [])].map((child) => child.textContent?.trim());
    expect(labels).not.toContain('Rematch');
    expect(labels).not.toContain('New game');
    for (const button of document.querySelectorAll<HTMLButtonElement>('button')) {
      expect(button.textContent?.trim(), 'a rematch button').not.toBe('Rematch');
    }
    const hrefs = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toContain(`/chinese-checkers/game/${ROOM}`);
    expect(hrefs).not.toContain('/?play=computer&variant=chinese-checkers');
    expect(document.querySelectorAll('.cc-piece')).toHaveLength(2 * state.rules.piecesPerSide);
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

type AnimateCall = { hole: string | null; frames: Keyframe[]; duration: number };

/** Every animate() call a run makes on a marble, with its hole and keyframes. */
function recordMarbleAnimations(): { calls: AnimateCall[]; restore: () => void } {
  const calls: AnimateCall[] = [];
  const proto = Element.prototype as unknown as { animate?: unknown };
  const original = proto.animate;
  proto.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    if (this.classList.contains('cc-piece')) {
      calls.push({
        hole: this.getAttribute('data-piece-hole'),
        frames,
        duration: Number(options.duration),
      });
    }
    return { cancel: () => {}, addEventListener: () => {} };
  };
  return {
    calls,
    restore: () => {
      if (original === undefined) delete proto.animate;
      else proto.animate = original;
    },
  };
}

function stubReducedMotion(reduce: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  window.dispatchEvent(new Event('mistboard:display-preferences-change'));
}

/** The side to move's legal move with the longest path (a hop chain if any). */
function longestMove(state: ChineseCheckersRoomState): ChineseCheckersMove {
  const kernel = chineseCheckersKernelState(state);
  const moves = getChineseCheckersLegalMoves(kernel);
  const length = (move: ChineseCheckersMove) => chineseCheckersMovePath(kernel, move)!.length;
  return moves.reduce((best, move) => (length(move) > length(best) ? move : best));
}

function moveFrame(state: ChineseCheckersRoomState, move: ChineseCheckersMove, ply: number) {
  const color = state.turn;
  const next = applyChineseCheckersRoomMove(state, move);
  if (!next.ok) throw new Error(next.reason);
  return {
    next: next.state,
    frame: {
      type: 'event-appended',
      seat: 'red',
      state: getChineseCheckersPlayerView(next.state, 'red'),
      event: { type: 'move-played', color, move, at: ply, ply },
    } as unknown as TenantSocketFrame,
  };
}

/** Where every marble stands on screen, by hole. */
function marblesOnScreen(): Record<string, string | null> {
  return Object.fromEntries(
    [...document.querySelectorAll('.cc-piece')].map((el) => [
      el.getAttribute('data-piece-hole'),
      [...el.classList].find((name) => name.startsWith('cc-piece--')) ?? null,
    ]),
  );
}

function marblesOf(state: ChineseCheckersRoomState): Record<string, string | null> {
  return Object.fromEntries(
    state.board.flatMap((side, hole) => (side ? [[String(hole), `cc-piece--${side}`]] : [])),
  );
}

// Moves play out on the board (#1232, decided 2026-12-01): a live move, the
// player's own and the bot's alike, glides or hops along its kernel path, and
// the reply that lands mid-chain waits for it. Nothing moves on a reconnect,
// on a step through the move list, or under reduced motion, and the board is
// always the final position.
describe('Chinese checkers move animation', () => {
  let recorder: ReturnType<typeof recordMarbleAnimations>;
  beforeEach(() => {
    stubReducedMotion(false);
    recorder = recordMarbleAnimations();
  });
  afterEach(() => {
    recorder.restore();
    vi.useRealTimers();
  });

  it("hops the player's own move along its path and holds the bot's reply until it lands", async () => {
    vi.useFakeTimers();
    const { state, log } = play(2);
    const options = await mount(state, log);
    expect(recorder.calls).toEqual([]);
    const own = longestMove(state);
    const path = chineseCheckersMovePath(chineseCheckersKernelState(state), own)!;
    expect(path.length).toBeGreaterThan(2);
    const first = moveFrame(state, own, 3);
    options.applyEvent(first.frame);
    options.render();
    expect(recorder.calls).toHaveLength(1);
    const [call] = recorder.calls;
    expect(call!.hole).toBe(String(own.to));
    // The arc of every hop, from the origin to rest, in one eased run.
    expect(call!.frames).toEqual(chineseCheckersMoveKeyframes(path, false));
    expect(String(call!.frames[0]!.transform)).not.toMatch(/translate\(0px, 0px\)/);
    expect(String(call!.frames.at(-1)!.transform)).toBe('translate(0px, 0px) scale(1)');
    expect(call!.duration).toBe(chineseCheckersMoveTiming(path, 250).totalMs);
    expect(call!.duration).toBeLessThanOrEqual(800);
    // A soft shadow under the hop, inside the board.
    expect(document.querySelectorAll('.cc-live-board .cc-hop-shadow')).toHaveLength(1);
    expect(marblesOnScreen()).toEqual(marblesOf(first.next));

    // The bot replies at once: its marble waits for the first one to land.
    const reply = moveFrame(
      first.next,
      getChineseCheckersLegalMoves(chineseCheckersKernelState(first.next))[0]!,
      4,
    );
    options.applyEvent(reply.frame);
    options.render();
    expect(recorder.calls).toHaveLength(1);
    expect(marblesOnScreen()).toEqual(marblesOf(first.next));
    vi.advanceTimersByTime(call!.duration);
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[1]!.hole).toBe(String(reply.next.lastMove?.to));
    expect(marblesOnScreen()).toEqual(marblesOf(reply.next));
  });

  it('leaves the final position when a move arrives mid-animation and the board redraws', async () => {
    const { state, log } = play(2);
    const options = await mount(state, log);
    const first = moveFrame(state, longestMove(state), 3);
    options.applyEvent(first.frame);
    options.render();
    const second = moveFrame(first.next, longestMove(first.next), 4);
    options.applyEvent(second.frame);
    options.render();
    // The reply is held while the first marble travels; the board still shows
    // the first move's position whole.
    expect(marblesOnScreen()).toEqual(marblesOf(first.next));
    // A tap redraws at once, mid-chain: the board is the final position (each
    // glide is only an offset over a marble already drawn where it ends).
    const empty = second.next.board.indexOf(null);
    document
      .querySelector(`[data-hole="${empty}"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(marblesOnScreen()).toEqual(marblesOf(second.next));
    // The redraw drops the first hop's shadow with its motion; only the reply,
    // if it now plays, has one, under its own marble.
    const shadows = [...document.querySelectorAll('.cc-hop-shadow')];
    expect(shadows.length).toBeLessThanOrEqual(1);
    for (const shadow of shadows) {
      const marble = document.querySelector(`[data-piece-hole="${second.next.lastMove?.to}"]`);
      expect(shadow.getAttribute('cx')).toBe(marble?.getAttribute('cx'));
      expect(shadow.getAttribute('cy')).toBe(marble?.getAttribute('cy'));
    }
  });

  it('draws a reconnect and a step through the move list without motion', async () => {
    const { state, log } = play(4);
    const options = await mount(state, log);
    expect(recorder.calls).toEqual([]);
    // Reconnect: the same room sent whole again.
    options.applyHello({
      type: 'hello',
      seat: 'red',
      seats: { red: 'red-player', blue: 'blue-player' },
      state: getChineseCheckersPlayerView(state, 'red'),
      events: [
        { type: 'room-created', roomId: ROOM, gameSpecId: 'chinese-checkers', at: 0 },
        ...log.map((entry, index) => ({
          type: 'move-played',
          ...entry,
          at: index + 1,
          ply: index + 1,
        })),
      ],
    } as unknown as TenantSocketFrame);
    options.render();
    expect(recorder.calls).toEqual([]);
    // Step back one move, then forward again, through the move list.
    const cells = () =>
      [...document.querySelectorAll<HTMLElement>('.xiangqi-move-row__move')].filter(
        (cell) => cell.textContent !== '',
      );
    expect(cells()).toHaveLength(4);
    cells()[2]!.click();
    expect(marblesOnScreen()).toEqual(marblesOf(play(3).state));
    cells()[3]!.click();
    expect(marblesOnScreen()).toEqual(marblesOf(state));
    expect(recorder.calls).toEqual([]);
  });

  it('moves nothing under prefers-reduced-motion and still shows the move', async () => {
    stubReducedMotion(true);
    const { state, log } = play(2);
    const options = await mount(state, log);
    const first = moveFrame(state, longestMove(state), 3);
    options.applyEvent(first.frame);
    options.render();
    expect(recorder.calls).toEqual([]);
    expect(marblesOnScreen()).toEqual(marblesOf(first.next));
    expect(document.querySelector('.cc-last-to')).not.toBeNull();
  });
});
