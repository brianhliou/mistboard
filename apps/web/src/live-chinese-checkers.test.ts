import { readFileSync } from 'node:fs';
import { chineseCheckersFlipFor } from '@mistboard/board-render';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  chineseCheckersMovePath,
  createChineseCheckersRoomState,
  getChineseCheckersLegalMoves,
  getChineseCheckersPlayerView,
  randomChineseCheckersMove,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chineseCheckersMoveKeyframes,
  chineseCheckersMoveTiming,
} from './chinese-checkers-anim.js';
import { writeDisplayPreference } from './display-preferences.js';
import {
  CHINESE_CHECKERS_DEADLINE_WARNING_MOVES,
  chineseCheckersDeadlineNotice,
  chineseCheckersFinishedLine,
} from './live-chinese-checkers.js';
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

// Every move sound the room starts, by its click times (the clicks still play).
const sounds = vi.hoisted(() => ({ moves: [] as number[][] }));
vi.mock('./live-chinese-checkers-sound.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./live-chinese-checkers-sound.js')>();
  return {
    ...actual,
    playChineseCheckersMoveSounds: (
      ...args: Parameters<typeof actual.playChineseCheckersMoveSounds>
    ) => {
      sounds.moves.push([...args[0]]);
      actual.playChineseCheckersMoveSounds(...args);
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
  let state = createChineseCheckersRoomState(ROOM, CHINESE_CHECKERS_DEFAULT_RULES);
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

  // A piece of yours with nowhere to go is not selected, and nothing is said:
  // the tap only drops any selection. Nor is anything said for an empty hole
  // the selected piece cannot reach; the selection just drops. A rival's piece
  // still says so.
  it('says nothing for a blocked own piece or an unreachable hole, and selects neither', async () => {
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
    expect(document.querySelector('[data-cc-notice]')).toBeNull();
    expect(document.querySelector('.cc-selected')).toBeNull();

    const { from, unreachable } = redChoice(state);
    expect(unreachable).toBeGreaterThanOrEqual(0);
    tapHole(from);
    expect(document.querySelector('.cc-selected')).not.toBeNull();
    tapHole(unreachable);
    expect(document.querySelector('[data-cc-notice]')).toBeNull();
    expect(document.querySelector('.cc-selected')).toBeNull();

    // Planted check that notices still show: a rival's piece says so.
    tapHole(kernel.board.indexOf('blue'));
    expect(document.querySelector('[data-cc-notice]')?.textContent).toBe(
      'That piece is not yours.',
    );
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

function tapHole(hole: number): void {
  document
    .querySelector(`[data-hole="${hole}"]`)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function hoverHole(hole: number, pointerType = 'mouse', buttons = 0): void {
  document
    .querySelector(`.cc-hit[data-hole="${hole}"]`)
    ?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType, buttons }));
}

const shownGhost = () => document.querySelector('.cc-ghost[visibility="visible"]');

/** Red's first marble with somewhere to go, its destinations, and an empty
 *  hole it cannot reach. */
function redChoice(state: ChineseCheckersRoomState) {
  const kernel = chineseCheckersKernelState(state);
  const legal = getChineseCheckersLegalMoves(kernel);
  const from = legal[0]!.from;
  const destinations = legal.filter((move) => move.from === from).map((move) => move.to);
  const unreachable = kernel.board.findIndex(
    (side, hole) => side === null && !destinations.includes(hole),
  );
  return { from, destinations, unreachable };
}

// The hover ghost (#1232, playtest round 4), Gomoku's hover stone for a
// marble: with a marble selected on your turn, a hovering mouse or pen over a
// lit hole shows that marble there, faint; nothing over any other hole, for a
// touch or a pressed button, after leaving the board, on deselect, after the
// move, or off-turn. The destination dots follow the account setting "show
// legal move destinations"; the ghost works with them on and off.
describe('Chinese checkers hover ghost and destination dots', () => {
  it('shows the selected marble only over a legal destination, and drops it in every other case', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const { from, destinations, unreachable } = redChoice(state);
    expect(unreachable).toBeGreaterThanOrEqual(0);
    hoverHole(destinations[0]!);
    expect(document.querySelectorAll('.cc-ghost')).toHaveLength(0);

    tapHole(from);
    expect(document.querySelector('.cc-selected')).not.toBeNull();
    // One hidden ghost per destination, never a marble the board counts.
    const ghosts = [...document.querySelectorAll('.cc-ghost')];
    expect(ghosts.map((ghost) => Number(ghost.getAttribute('data-ghost-hole'))).sort()).toEqual(
      [...destinations].sort(),
    );
    expect(ghosts.every((ghost) => ghost.getAttribute('visibility') === 'hidden')).toBe(true);
    expect(ghosts.every((ghost) => !ghost.classList.contains('cc-piece'))).toBe(true);
    expect(ghosts.every((ghost) => ghost.classList.contains('cc-ghost--red'))).toBe(true);
    expect(ghosts[0]!.closest('[pointer-events="none"]')).not.toBeNull();
    expect(ghosts[0]!.closest('[aria-hidden="true"]')).not.toBeNull();
    const marble = document.querySelector(`.cc-piece[data-piece-hole="${from}"]`)!;
    expect(ghosts[0]!.getAttribute('style')).toBe(marble.getAttribute('style'));
    expect(ghosts[0]!.getAttribute('r')).toBe(marble.getAttribute('r'));

    for (const to of destinations) {
      hoverHole(to);
      expect(shownGhost()?.getAttribute('data-ghost-hole')).toBe(String(to));
      expect(document.querySelectorAll('.cc-ghost[visibility="visible"]')).toHaveLength(1);
    }
    // An illegal hole: the empty one out of reach, the marble's own, a rival's.
    const blue = chineseCheckersKernelState(state).board.indexOf('blue');
    for (const hole of [unreachable, from, blue]) {
      hoverHole(hole);
      expect(shownGhost(), `hole ${hole}`).toBeNull();
    }
    // No hover for a touch, an unknown pointer, or a held button.
    for (const [pointer, buttons] of [
      ['touch', 0],
      ['', 0],
      ['mouse', 1],
    ] as const) {
      hoverHole(destinations[0]!, pointer, buttons);
      expect(shownGhost(), `${pointer}/${buttons}`).toBeNull();
    }
    hoverHole(destinations[0]!, 'pen');
    expect(shownGhost()).not.toBeNull();
    // Leaving the board hides it.
    document.querySelector('.cc-live-board')!.dispatchEvent(new PointerEvent('pointerleave'));
    expect(shownGhost()).toBeNull();

    // Deselect: tapping the marble again takes every ghost away.
    tapHole(from);
    expect(document.querySelector('.cc-selected')).toBeNull();
    expect(document.querySelectorAll('.cc-ghost')).toHaveLength(0);

    // The move: tapping a destination sends it and leaves no ghost behind.
    tapHole(from);
    hoverHole(destinations[0]!);
    tapHole(destinations[0]!);
    expect(socket.sent).toContainEqual({ type: 'move', from, to: destinations[0] });
    expect(document.querySelectorAll('.cc-ghost')).toHaveLength(0);
  });

  it('shows no ghost off-turn, to a spectator, or once the turn passes', async () => {
    // Blue to move: Red's marbles do not select, so nothing ghosts.
    {
      const { state, log } = play(1);
      await mount(state, log);
      const kernel = chineseCheckersKernelState(state);
      tapHole(kernel.board.indexOf('red'));
      expect(document.querySelector('.cc-selected')).toBeNull();
      hoverHole(kernel.board.indexOf(null));
      expect(document.querySelectorAll('.cc-ghost')).toHaveLength(0);
      window.dispatchEvent(new Event('pagehide'));
    }
    {
      const { state, log } = play(2);
      await mount(state, log, true, 'spectator');
      const { from, destinations } = redChoice(state);
      tapHole(from);
      hoverHole(destinations[0]!);
      expect(document.querySelectorAll('.cc-ghost')).toHaveLength(0);
      window.dispatchEvent(new Event('pagehide'));
    }
    // Selected on your turn, then the turn passes (the move comes back from
    // another tab of the same seat): the redraw drops the ghosts with the
    // selection, and hovering shows nothing.
    const { state, log } = play(2);
    const options = await mount(state, log);
    const { from, destinations } = redChoice(state);
    tapHole(from);
    expect(document.querySelectorAll('.cc-ghost').length).toBeGreaterThan(0);
    const played = moveFrame(state, { from, to: destinations[0]! }, 3);
    options.applyEvent(played.frame);
    options.render();
    expect(document.querySelectorAll('.cc-ghost')).toHaveLength(0);
    hoverHole(destinations[0]!);
    expect(shownGhost()).toBeNull();
  });

  // Planted 2026-12-02: with decorateBoard's `.cc-hints` removal deleted, the
  // "off" half fails on the dot count.
  it('draws the destination dots only while the setting is on, the ghost in both states', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const { from, destinations } = redChoice(state);
    tapHole(from);
    // The setting's default is on: one dot per destination.
    expect(document.querySelectorAll('.cc-hint')).toHaveLength(destinations.length);
    hoverHole(destinations[0]!);
    expect(shownGhost()?.getAttribute('data-ghost-hole')).toBe(String(destinations[0]));

    // Turned off in another surface: the board redraws at once without dots,
    // keeps the selection, the focusable destinations and their labels.
    writeDisplayPreference('pieceDestinations', false);
    expect(document.querySelectorAll('.cc-hint')).toHaveLength(0);
    expect(document.querySelector('.cc-selected')).not.toBeNull();
    for (const to of destinations) {
      const hit = document.querySelector(`.cc-hit[data-hole="${to}"]`);
      expect(hit?.getAttribute('tabindex'), `hole ${to}`).not.toBeNull();
      expect(hit?.getAttribute('aria-label') ?? '').toMatch(/legal destination/i);
    }
    hoverHole(destinations[0]!);
    expect(shownGhost()?.getAttribute('data-ghost-hole')).toBe(String(destinations[0]));
    // A fresh selection under the setting draws no dots either.
    tapHole(from);
    tapHole(from);
    expect(document.querySelectorAll('.cc-hint')).toHaveLength(0);
    expect(document.querySelectorAll('.cc-ghost')).toHaveLength(destinations.length);

    // Back on: the dots return.
    writeDisplayPreference('pieceDestinations', true);
    expect(document.querySelectorAll('.cc-hint')).toHaveLength(destinations.length);
  });
});

const hit = (hole: number) => document.querySelector<Element>(`.cc-hit[data-hole="${hole}"]`);
const marble = (hole: number) => document.querySelector(`.cc-piece[data-piece-hole="${hole}"]`);
const moveSent = () => socket.sent.filter((frame) => (frame as { type?: string }).type === 'move');

/** A left-button press on `from` that travels `distance` px and ends over the
 *  hole `to` (null: off the board), or is taken by the browser (`'cancel'`).
 *  The trailing click a browser fires after a press and release is sent too,
 *  onto the hole under the pointer. `during` runs mid-gesture. */
function dragHole(
  from: number,
  to: number | null | 'cancel',
  { distance = 40, during }: { distance?: number; during?: () => void } = {},
): PointerEvent {
  const original = document.elementFromPoint;
  document.elementFromPoint = () => (typeof to === 'number' ? hit(to) : null);
  try {
    const down = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerType: 'mouse',
      clientX: 100,
      clientY: 100,
    });
    hit(from)?.dispatchEvent(down);
    const at = { clientX: 100 + distance, clientY: 100 };
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, ...at }));
    during?.();
    if (to === 'cancel') {
      document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
      return down;
    }
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, ...at }));
    const under = typeof to === 'number' ? hit(to) : null;
    under?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return down;
  } finally {
    document.elementFromPoint = original;
  }
}

/** The board at rest: no ghost in hand, no marble hidden or faded, no drag
 *  target, nothing selected. */
function expectAtRest(label: string): void {
  expect(document.querySelectorAll('.board-drag-ghost'), label).toHaveLength(0);
  expect(document.querySelectorAll('.cc-piece[visibility="hidden"]'), label).toHaveLength(0);
  expect(document.querySelectorAll('.cc-drag-source'), label).toHaveLength(0);
  expect(document.querySelectorAll('.cc-drag-target'), label).toHaveLength(0);
  expect(document.querySelector('.cc-selected'), label).toBeNull();
}

/** Moves the pointer of a drag in hand over `hole` (null: off the board). */
function dragOver(hole: number | null): void {
  const original = document.elementFromPoint;
  document.elementFromPoint = () => (hole === null ? null : hit(hole));
  try {
    document.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, clientX: 160, clientY: 100 }),
    );
  } finally {
    document.elementFromPoint = original;
  }
}

const litTargets = () =>
  [...document.querySelectorAll('.cc-drag-target[visibility="visible"]')].map((target) =>
    Number(target.getAttribute('data-target-hole')),
  );

// Drag and drop (#1232): a marble is dragged with the shared board drag every
// other board uses (installBoardDrag: its 4px threshold, ghost, touch-action
// and pointercancel). A drop is a tap on the hole it ends on, so it plays only a
// legal move and picks a hop chain by its end hole; any other drop puts the
// marble back and drops the selection, like the other boards. Click-click and
// the keyboard are unchanged.
describe('Chinese checkers drag and drop', () => {
  afterEach(() => {
    for (const ghost of document.querySelectorAll('.board-drag-ghost')) ghost.remove();
  });

  it('lifts the marble, shows its destinations, and plays the move it is dropped on', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const { from, destinations } = redChoice(state);
    const to = destinations[0]!;
    // Every interactive hole is a drag key; the shared drag finds holes by it.
    expect(hit(from)?.getAttribute('data-square')).toBe(String(from));

    const down = dragHole(from, to, {
      during: () => {
        const ghost = document.querySelector('.board-drag-ghost');
        expect(ghost?.querySelector('svg circle')).not.toBeNull();
        // The marble stays on its hole, faded, with no selection disc under it.
        expect(marble(from)?.getAttribute('visibility')).toBeNull();
        expect(marble(from)?.classList.contains('cc-drag-source')).toBe(true);
        expect(document.querySelector('.cc-selected')).toBeNull();
        expect(document.querySelectorAll('.cc-hints .cc-hint')).toHaveLength(destinations.length);
        expect(moveSent()).toEqual([]);
      },
    });
    // No native text selection starts from the press.
    expect(down.defaultPrevented).toBe(true);
    // One move, and the trailing click on the destination did not tap again.
    expect(moveSent()).toEqual([{ type: 'move', from, to }]);
    expectAtRest('after the drop');
  });

  // Planted 2026-12-08: with decorateDrag's call removed from decorateBoard,
  // the faded marble, the dropped disc and every lit target fail here.
  it('fades the lifted marble on its hole and lights only the legal hole under it', async () => {
    const { state, log } = play(2);
    const options = await mount(state, log);
    const { from, destinations, unreachable } = redChoice(state);
    const to = destinations[0]!;
    const blue = chineseCheckersKernelState(state).board.indexOf('blue');
    dragHole(from, to, {
      during: () => {
        // The ghost in hand is the marble at full strength, not the faded one.
        expect(document.querySelector('.board-drag-ghost .cc-drag-source')).toBeNull();
        // One hidden target per destination, the hover green of the grid
        // boards (Jungle's targetHover), never a hit or a marble.
        const targets = [...document.querySelectorAll('.cc-drag-target')];
        expect(targets.map((t) => Number(t.getAttribute('data-target-hole'))).sort()).toEqual(
          [...destinations].sort(),
        );
        expect(targets[0]!.getAttribute('fill')).toBe('rgba(31,111,91,0.30)');
        expect(targets[0]!.closest('[pointer-events="none"]')).not.toBeNull();
        expect(targets[0]!.getAttribute('cx')).toBe(hit(to)!.getAttribute('cx'));
        // The size of the marble, not of the wider selection disc.
        expect(targets[0]!.getAttribute('r')).toBe(marble(from)!.getAttribute('r'));
        expect(litTargets()).toEqual([]);

        // Over a legal hole: that hole alone is lit, and its dot gives way.
        dragOver(to);
        expect(litTargets()).toEqual([to]);
        expect(document.querySelectorAll('.cc-hint[visibility="hidden"]')).toHaveLength(1);
        // Lit through a redraw mid-drag (a clock or a frame).
        options.render();
        expect(litTargets()).toEqual([to]);
        expect(marble(from)?.classList.contains('cc-drag-source')).toBe(true);
        // Illegal holes and off the board: nothing lit, every dot back.
        for (const [label, hole] of [
          ['unreachable', unreachable],
          ['own hole', from],
          ["rival's marble", blue],
          ['off the board', null],
        ] as const) {
          dragOver(hole);
          expect(litTargets(), label).toEqual([]);
          expect(document.querySelectorAll('.cc-hint[visibility="hidden"]'), label).toHaveLength(0);
        }
        if (destinations[1] !== undefined) {
          dragOver(destinations[1]);
          expect(litTargets()).toEqual([destinations[1]]);
        }
        dragOver(to);
      },
    });
    expect(moveSent()).toEqual([{ type: 'move', from, to }]);
    expectAtRest('after the drop');
    // A move after the drop lights nothing.
    dragOver(to);
    expect(document.querySelectorAll('.cc-drag-target')).toHaveLength(0);
  });

  it('keeps the selection disc and an unfaded marble for click-select', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const { from } = redChoice(state);
    tapHole(from);
    expect(document.querySelector('.cc-selected')).not.toBeNull();
    expect(marble(from)?.classList.contains('cc-drag-source')).toBe(false);
    expect(document.querySelectorAll('.cc-drag-target')).toHaveLength(0);
  });

  it('chooses a hop chain by the hole it ends on, as a click does', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const chain = longestMove(state);
    expect(
      chineseCheckersMovePath(chineseCheckersKernelState(state), chain)!.length,
    ).toBeGreaterThan(2);
    dragHole(chain.from, chain.to);
    expect(moveSent()).toEqual([{ type: 'move', from: chain.from, to: chain.to }]);
  });

  it('puts the marble back and sends nothing for an illegal drop, its own hole, off the board, or a cancel', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const { from, unreachable } = redChoice(state);
    const blue = chineseCheckersKernelState(state).board.indexOf('blue');
    const ownOther = chineseCheckersKernelState(state).board.findIndex(
      (side, hole) => side === 'red' && hole !== from,
    );
    for (const [label, to] of [
      ['unreachable hole', unreachable],
      ["rival's marble", blue],
      ['another own marble', ownOther],
      ['its own hole', from],
      ['off the board', null],
      ['pointercancel', 'cancel'],
    ] as const) {
      dragHole(from, to, {
        during: () => expect(document.querySelector('.board-drag-ghost'), label).not.toBeNull(),
      });
      expect(moveSent(), label).toEqual([]);
      expectAtRest(label);
    }
  });

  it('leaves a press that stays inside the threshold to click-click', async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const { from, destinations } = redChoice(state);
    // A 3px wobble is still a click: the marble is selected, no ghost.
    dragHole(from, from, { distance: 3 });
    expect(document.querySelectorAll('.board-drag-ghost')).toHaveLength(0);
    expect(document.querySelector('.cc-selected')).not.toBeNull();
    tapHole(destinations[0]!);
    expect(moveSent()).toEqual([{ type: 'move', from, to: destinations[0] }]);
  });

  it('lands a dropped marble where it was dropped, with no slide back from its origin', async () => {
    stubReducedMotion(false);
    const recorder = recordMarbleAnimations();
    try {
      const { state, log } = play(2);
      const options = await mount(state, log);
      const chain = longestMove(state);
      dragHole(chain.from, chain.to);
      const echoed = moveFrame(state, chain, 3);
      options.applyEvent(echoed.frame);
      options.render();
      expect(recorder.calls).toEqual([]);
      expect(marblesOnScreen()).toEqual(marblesOf(echoed.next));
      // The bot's reply still plays out.
      const reply = moveFrame(
        echoed.next,
        getChineseCheckersLegalMoves(chineseCheckersKernelState(echoed.next))[0]!,
        4,
      );
      options.applyEvent(reply.frame);
      options.render();
      expect(recorder.calls.map((call) => call.hole)).toEqual([String(reply.next.lastMove?.to)]);
    } finally {
      recorder.restore();
    }
  });

  // The blue box (#1232 playtest): a hole is a focusable button, and Chrome
  // drew its blue focus outline round a clicked or held marble. Pointer focus
  // draws nothing; keyboard focus keeps a ring.
  it('draws no focus outline for a click and a ring for the keyboard', () => {
    const css = readFileSync('src/live-chinese-checkers.css', 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    expect(css).toMatch(/\.cc-live-board \.cc-hit:focus\s*\{\s*outline:\s*none;\s*\}/);
    expect(css).toMatch(/\.cc-live-board \.cc-hit:focus-visible\s*\{[^}]*stroke:/);
    expect(css).toMatch(/\.cc-live-board\s*\{\s*-webkit-tap-highlight-color:\s*transparent;\s*\}/);
  });

  it("lifts nothing but the player's own marble on their turn", async () => {
    const { state, log } = play(2);
    await mount(state, log);
    const blue = chineseCheckersKernelState(state).board.indexOf('blue');
    const { unreachable } = redChoice(state);
    for (const [label, hole] of [
      ["rival's marble", blue],
      ['empty hole', unreachable],
    ] as const) {
      const down = dragHole(hole, null);
      expect(down.defaultPrevented, label).toBe(false);
      expect(document.querySelectorAll('.board-drag-ghost'), label).toHaveLength(0);
    }

    // Off-turn: red has just moved and blue is to play.
    const after = play(3);
    await mount(after.state, after.log);
    const red = chineseCheckersKernelState(after.state).board.indexOf('red');
    const down = dragHole(red, null);
    expect(down.defaultPrevented).toBe(false);
    expect(document.querySelectorAll('.board-drag-ghost')).toHaveLength(0);
    expect(moveSent()).toEqual([]);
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

/** The move list's filled cells, first move first. */
function cells(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.xiangqi-move-row__move')].filter(
    (cell) => cell.textContent !== '',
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

  it('draws a reconnect without motion', async () => {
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
  });

  // Stepping through the move list plays the step (#1232, playtest round 4),
  // as the review page and the Jungle room do: one move forward hops along its
  // recorded path onto its hole, one move back hops the same path reversed
  // onto its origin, and neither sounds. A jump of more than one move draws at
  // once, and a live move arriving while an earlier move is shown moves
  // nothing on the shown board.
  it('plays one step back and one step forward through the move list, and not a jump', async () => {
    const { state, log } = play(4);
    const options = await mount(state, log);
    const path = state.lastMove!.path;
    const flip = chineseCheckersFlipFor('red');
    expect(path.length).toBeGreaterThanOrEqual(2);
    cells()[2]!.click();
    expect(marblesOnScreen()).toEqual(marblesOf(play(3).state));
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0]!.hole).toBe(String(log[3]!.move.from));
    expect(recorder.calls[0]!.frames).toEqual(
      chineseCheckersMoveKeyframes([...path].reverse(), flip),
    );
    cells()[3]!.click();
    expect(marblesOnScreen()).toEqual(marblesOf(state));
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[1]!.hole).toBe(String(log[3]!.move.to));
    expect(recorder.calls[1]!.frames).toEqual(chineseCheckersMoveKeyframes(path, flip));
    // Three moves back at once: drawn, not played.
    cells()[0]!.click();
    expect(marblesOnScreen()).toEqual(marblesOf(play(1).state));
    expect(recorder.calls).toHaveLength(2);
    // A live move lands while move 1 is shown: the shown board does not move.
    const next = moveFrame(
      state,
      getChineseCheckersLegalMoves(chineseCheckersKernelState(state))[0]!,
      5,
    );
    options.applyEvent(next.frame);
    options.render();
    expect(recorder.calls).toHaveLength(2);
    expect(marblesOnScreen()).toEqual(marblesOf(play(1).state));
    expect(document.querySelectorAll('.cc-hop-shadow')).toHaveLength(0);
  });

  it('steps through the move list without motion under reduced motion or piece speed none', async () => {
    for (const quiet of ['reduced-motion', 'speed-none'] as const) {
      if (quiet === 'reduced-motion') stubReducedMotion(true);
      else {
        stubReducedMotion(false);
        writeDisplayPreference('pieceAnimation', 'none');
      }
      const { state, log } = play(4);
      await mount(state, log);
      cells()[2]!.click();
      cells()[3]!.click();
      expect(marblesOnScreen(), quiet).toEqual(marblesOf(state));
      expect(recorder.calls, quiet).toEqual([]);
      window.dispatchEvent(new Event('pagehide'));
    }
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

// The starting-corner deadline (#1232).
describe('Chinese checkers starting-corner deadline in the room', () => {
  const RED_HOME = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  /** A view at `ply` with Red's tip piece (hole 0) still home, Blue clear. */
  function lateView(
    ply: number,
    rules = CHINESE_CHECKERS_DEFAULT_RULES,
    redPieces = [0, 24, 25, 26, 30, 31, 32, 17, 18, 19],
  ) {
    const base = createChineseCheckersRoomState(ROOM, rules);
    const board = base.board.map(() => null as ChineseCheckersSide | null);
    for (const hole of redPieces) board[hole] = 'red';
    for (const hole of [10, 11, 15, 16, 21, 22, 23, 28, 29, 34]) board[hole] = 'blue';
    const turn: ChineseCheckersSide = ply % 2 === 0 ? 'red' : 'blue';
    const state = {
      ...base,
      board,
      ply,
      turn,
      moveNumber: 1 + Math.floor(ply / 2),
      status: { type: 'playing', turn },
    } as ChineseCheckersRoomState;
    return getChineseCheckersPlayerView(state, 'red');
  }

  it('warns the seated player on their turn from ten moves out while a piece is home', () => {
    expect(CHINESE_CHECKERS_DEADLINE_WARNING_MOVES).toBe(10);
    // Red's move 41 (ply 80) is ten moves out, the deadline move included.
    expect(chineseCheckersDeadlineNotice(lateView(80), 'red')).toEqual({
      hole: 0,
      text: 'Move every piece out of your starting corner by move 50. 10 moves left.',
    });
    expect(chineseCheckersDeadlineNotice(lateView(98), 'red')).toEqual({
      hole: 0,
      text: 'Move every piece out of your starting corner by move 50. 1 move left.',
    });
    // Eleven moves out, Blue's turn, a spectator, an empty corner, no deadline,
    // and a finished game: nothing.
    expect(chineseCheckersDeadlineNotice(lateView(78), 'red')).toBeNull();
    expect(chineseCheckersDeadlineNotice(lateView(81), 'red')).toBeNull();
    expect(chineseCheckersDeadlineNotice(lateView(80), 'blue')).toBeNull();
    expect(chineseCheckersDeadlineNotice(lateView(80), null)).toBeNull();
    expect(
      chineseCheckersDeadlineNotice(
        lateView(80, CHINESE_CHECKERS_DEFAULT_RULES, [12, 24, 25, 26, 30, 31, 32, 17, 18, 19]),
        'red',
      ),
    ).toBeNull();
    expect(
      chineseCheckersDeadlineNotice(
        lateView(80, { ...CHINESE_CHECKERS_DEFAULT_RULES, homeDeadlineMove: null }),
        'red',
      ),
    ).toBeNull();
    const over = {
      ...lateView(80),
      status: { type: 'finished', winner: 'blue', reason: 'resignation' },
    };
    expect(chineseCheckersDeadlineNotice(over as ReturnType<typeof lateView>, 'red')).toBeNull();
    // No em dash in the line.
    expect(chineseCheckersDeadlineNotice(lateView(80), 'red')!.text).not.toContain('\u2014');
    expect(RED_HOME).toContain(chineseCheckersDeadlineNotice(lateView(90), 'red')!.hole);
  });

  it('names the side that missed the deadline and its move in the result line', () => {
    const view = lateView(80);
    expect(chineseCheckersFinishedLine('red', 'home-deadline', view)).toBe(
      'Blue did not leave the starting corner by move 50',
    );
    expect(chineseCheckersFinishedLine('blue', 'home-deadline', view)).toBe(
      'Red did not leave the starting corner by move 50',
    );
    expect(chineseCheckersFinishedLine('red', 'home', view)).toBeNull();
    expect(chineseCheckersFinishedLine(null, 'home-deadline', view)).toBeNull();
  });

  // The move list replays under the rules the game is played under, as
  // served: a game with no deadline keeps a move back into its corner after
  // move 50, which today's default would refuse.
  it('steps through a game under its served rules, not today’s default', async () => {
    const off = { ...CHINESE_CHECKERS_DEFAULT_RULES, homeDeadlineMove: null };
    const start = createChineseCheckersRoomState(ROOM, off).board;
    let found: { states: ChineseCheckersRoomState[]; log: Logged[] } | null = null;
    for (let seed = 1; seed < 40 && !found; seed += 1) {
      let state = createChineseCheckersRoomState(ROOM, off);
      const states = [state];
      const log: Logged[] = [];
      while (state.status.type === 'playing' && state.ply < 400) {
        const color = state.turn;
        const move = randomChineseCheckersMove(
          chineseCheckersKernelState(state),
          seed * 7919 + state.ply,
        );
        if (!move) break;
        const next = applyChineseCheckersRoomMove(state, move);
        if (!next.ok) throw new Error(next.reason);
        state = next.state;
        states.push(state);
        log.push({ move, color });
        if (state.ply > 101 && start[move.to] === color) {
          found = { states, log };
          break;
        }
      }
    }
    if (!found) throw new Error('no late re-entry found');
    const { states, log } = found;
    const last = states.at(-1)!;
    // Planted: under the default deadline the last move is refused.
    expect(
      applyChineseCheckersRoomMove(
        { ...states.at(-2)!, rules: CHINESE_CHECKERS_DEFAULT_RULES },
        log.at(-1)!.move,
      ),
    ).toEqual({ ok: false, reason: 'home-closed' });
    stubReducedMotion(true);
    await mount(last, log);
    const list = cells();
    expect(list).toHaveLength(log.length);
    list[log.length - 2]!.click();
    expect(marblesOnScreen()).toEqual(marblesOf(states.at(-2)!));
    cells()[log.length - 1]!.click();
    expect(marblesOnScreen()).toEqual(marblesOf(last));
  });
});

// The player's own move plays the moment it is released (2026-12-09): on prod
// the board froze for one network round trip (270 ms and more) before the
// marble moved, because the move animated only from the server's echo. A tap
// hops it from its origin at once, a drop lands it where it was dropped; the
// echo then changes nothing on the board, sounds nothing and does not cut the
// hop short, and a refusal, a fallen clock or no answer at all puts the
// server's board back.
describe('Chinese checkers own move at its release', () => {
  let recorder: ReturnType<typeof recordMarbleAnimations>;
  beforeEach(() => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    recorder = recordMarbleAnimations();
    sounds.moves = [];
  });
  afterEach(() => {
    recorder.restore();
    vi.useRealTimers();
  });

  async function tapped() {
    const { state, log } = play(2);
    const options = await mount(state, log);
    const own = longestMove(state);
    const path = chineseCheckersMovePath(chineseCheckersKernelState(state), own)!;
    expect(path.length).toBeGreaterThan(2);
    tapHole(own.from);
    tapHole(own.to);
    return { state, options, own, path, echo: moveFrame(state, own, 3) };
  }

  it('hops a tapped move from its origin before the server answers, and the echo leaves it be', async () => {
    const { options, own, path, echo } = await tapped();
    expect(moveSent()).toEqual([{ type: 'move', from: own.from, to: own.to }]);
    // At once, with no echo: the marble hops its path onto the hole it was sent to.
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0]!.hole).toBe(String(own.to));
    expect(recorder.calls[0]!.frames).toEqual(chineseCheckersMoveKeyframes(path, false));
    expect(marblesOnScreen()).toEqual(marblesOf(echo.next));
    expect(sounds.moves).toHaveLength(1);
    // Nothing on the board takes a tap until the server answers.
    expect(document.querySelectorAll('.cc-hit[aria-disabled="false"]')).toHaveLength(0);
    const travelling = marble(own.to);

    // The echo mid-hop: no second hop, no sound, and no redraw under the marble.
    options.applyEvent(echo.frame);
    options.render();
    expect(recorder.calls).toHaveLength(1);
    expect(marble(own.to)).toBe(travelling);
    vi.advanceTimersByTime(recorder.calls[0]!.duration);
    expect(recorder.calls).toHaveLength(1);
    expect(sounds.moves).toHaveLength(1);
    expect(marblesOnScreen()).toEqual(marblesOf(echo.next));
  });

  it('treats an echo after the hop as already played', async () => {
    const { options, echo } = await tapped();
    vi.advanceTimersByTime(recorder.calls[0]!.duration + 50);
    options.applyEvent(echo.frame);
    options.render();
    expect(recorder.calls).toHaveLength(1);
    expect(sounds.moves).toHaveLength(1);
    expect(marblesOnScreen()).toEqual(marblesOf(echo.next));
  });

  it('lands a dropped marble on its hole before the server answers, with no slide', async () => {
    const { state, log } = play(2);
    const options = await mount(state, log);
    const chain = longestMove(state);
    dragHole(chain.from, chain.to);
    const echo = moveFrame(state, chain, 3);
    // At once: where it was dropped, not back on its origin.
    expect(marblesOnScreen()).toEqual(marblesOf(echo.next));
    expect(recorder.calls).toEqual([]);
    expect(sounds.moves).toEqual([[0]]);
    options.applyEvent(echo.frame);
    options.render();
    expect(recorder.calls).toEqual([]);
    expect(sounds.moves).toEqual([[0]]);
    expect(marblesOnScreen()).toEqual(marblesOf(echo.next));
  });

  it("queues the bot's reply behind the player's hop", async () => {
    const { options, own, echo } = await tapped();
    const duration = recorder.calls[0]!.duration;
    const reply = moveFrame(
      echo.next,
      getChineseCheckersLegalMoves(chineseCheckersKernelState(echo.next))[0]!,
      4,
    );
    // Echo and reply land together, mid-hop.
    options.applyEvent(echo.frame);
    options.render();
    options.applyEvent(reply.frame);
    options.render();
    expect(recorder.calls).toHaveLength(1);
    expect(marblesOnScreen()).toEqual(marblesOf(echo.next));
    vi.advanceTimersByTime(duration);
    expect(recorder.calls.map((call) => call.hole)).toEqual([
      String(own.to),
      String(reply.next.lastMove?.to),
    ]);
    expect(sounds.moves).toHaveLength(2);
    expect(marblesOnScreen()).toEqual(marblesOf(reply.next));
  });

  it("puts the server's board back when the move is refused", async () => {
    const { state, options, own } = await tapped();
    options.onServerMessage?.({
      type: 'move-rejected',
      from: own.from,
      to: own.to,
      reason: 'occupied',
    });
    expect(marblesOnScreen()).toEqual(marblesOf(state));
    expect(document.querySelector('[data-cc-notice]')?.textContent).toBeTruthy();
    // The turn is the player's again: the marble can be picked up.
    tapHole(own.from);
    expect(document.querySelector('.cc-selected')).not.toBeNull();
  });

  it("puts the server's board back when the clock falls first, or nothing answers", async () => {
    const flagged = await tapped();
    flagged.options.applySnapshot({
      type: 'snapshot',
      seat: 'red',
      state: getChineseCheckersPlayerView(
        {
          ...flagged.state,
          status: { type: 'finished', winner: 'blue', reason: 'timeout' },
        } as ChineseCheckersRoomState,
        'red',
      ),
    } as unknown as TenantSocketFrame);
    flagged.options.render();
    // Once the hop in flight lands (a socket render waits for it).
    vi.advanceTimersByTime(recorder.calls[0]!.duration);
    expect(marblesOnScreen()).toEqual(marblesOf(flagged.state));

    const silent = await tapped();
    vi.advanceTimersByTime(4000);
    expect(marblesOnScreen()).toEqual(marblesOf(silent.echo.next));
    vi.advanceTimersByTime(1000);
    expect(marblesOnScreen()).toEqual(marblesOf(silent.state));
    // A late echo then plays the move from its origin, as any arriving move does.
    silent.options.applyEvent(silent.echo.frame);
    silent.options.render();
    expect(recorder.calls.at(-1)?.hole).toBe(String(silent.own.to));
    expect(marblesOnScreen()).toEqual(marblesOf(silent.echo.next));
  });
});
