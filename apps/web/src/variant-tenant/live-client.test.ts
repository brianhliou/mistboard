// Unit tests for the generic live-client core: frame application, replay
// capture policies, the two-column move list (masked and unmasked), the
// disabled branch, the replay-history rebuild hook (per-ply views from the
// event log on mount/reconnect, #80), the custom move-list renderer hook
// (clickable ply jump, #84), and the fog hidden-info regression for the
// replay path. Drives a client through the socketFactory test seam with a
// minimal two-color test variant; no real WebSocket.

import { BANQI_SPEC_ID } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPostHogInstance } from '../analytics.js';
import { afterBoardSettles, resetBoardSettleForTests, trackPieceAnimation } from '../board-anim.js';
import { resetTrackedGameStartsForTests } from '../game-start-source.js';
import { resetGameStartSoundForTests } from '../live-game-start-sound.js';
import { playSoundWhenUnlocked } from '../live-sound.js';
import type { LiveRefs } from '../live-state.js';
import {
  brandSeatDisplayNames,
  createTenantLiveClient,
  OWN_MOVE_TIMEOUT_MS,
  type TenantLiveClient,
  type TenantLiveClientConfig,
  type TenantLiveClientContext,
  type TenantLiveEvent,
  type TenantLiveFrame,
  type TenantMoveListRenderContext,
  type TenantMovePlayed,
  type TenantPendingAnimation,
} from './live-client.js';
import { adoptLiveHistory } from './live-history.js';
import { createTenantReplayController } from './replay-controller.js';
import type { TenantWebView, WebVariantTenant } from './room-chrome.js';
import { createTenantSocketClient, type TenantSocketClientOptions } from './socket-client.js';

// The real controller needs an AudioContext; the wiring test only needs to see
// which sound the client asked for.
vi.mock('../live-sound.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../live-sound.js')>()),
  playSoundWhenUnlocked: vi.fn(),
}));

type TColor = 'red' | 'blue';
type TMove = { from: string; to: string };
type TView = TenantWebView<TColor> & {
  perspective: TColor;
  squares: Record<string, TColor>;
};

const tenant: WebVariantTenant<TColor> = {
  displayName: 'variant.xiangqi.name',
  colors: ['red', 'blue'],
  isColor: (value): value is TColor => value === 'red' || value === 'blue',
  oppositeColor: (color) => (color === 'red' ? 'blue' : 'red'),
  enabled: () => enabledFlag,
  reviewUrl: (roomId) => `/testline/game/${roomId}`,
  reasonPhrase: () => 'result.gameRules',
  spectatorBody: 'live.spectatorFullBoard',
  selectInstruction: 'live.selectPieceThenDestination',
};

let enabledFlag = true;
let harnessConnection: 'connected' | 'disconnected' | 'reconnecting' = 'connected';

function isTestMoveEvent(event: TenantLiveEvent): event is TenantMovePlayed<TColor, TMove> {
  return event.type === 'move-played';
}

function view(overrides: Partial<TView> = {}): TView {
  return {
    id: 'room1',
    status: { type: 'playing', turn: 'red' },
    moveNumber: 1,
    perspective: 'red',
    squares: {},
    ...overrides,
  };
}

type Harness = {
  client: TenantLiveClient<TColor, TView>;
  feedHello(frame: Partial<TenantLiveFrame<TColor, TView>>): void;
  feedSnapshot(frame: Partial<TenantLiveFrame<TColor, TView>>): void;
  feedEvent(frame: Partial<TenantLiveFrame<TColor, TView>>): void;
  feedMessage(message: { type: string; [key: string]: unknown }): void;
  sent: unknown[];
  boardRenders: Array<TView | null>;
  refs(): LiveRefs;
  /** How many times the client asked its socket to redial (reconnectNow). */
  reconnects(): number;
};

function createHarness(
  configOverrides: Partial<TenantLiveClientConfig<TColor, TView, TMove>> = {},
  { masked = false }: { masked?: boolean } = {},
): Harness {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', '/room/tst_room1');

  let socketOptions: TenantSocketClientOptions | null = null;
  const sent: unknown[] = [];
  const boardRenders: Array<TView | null> = [];
  let liveRefs: LiveRefs | null = null;
  let reconnects = 0;

  const client = createTenantLiveClient<TColor, TView, TMove>({
    tenant,
    gameSpecId: 'testline',
    defaultRoomId: 'tst_dev',
    boardClass: 'testline-live-board',
    ownMove: { mode: 'server-decided', reason: 'test variant' },
    playAgainRequestBody: () => ({ mode: 'pvp', gameSpecId: 'testline' }),
    renderBoard: (refs, v) => {
      liveRefs = refs;
      boardRenders.push(v);
      refs.board.className = 'board testline-live-board';
    },
    setup: () => {},
    moveList: {
      rowClass: 'move-row test-move-row',
      cellPrefix: 'test-move-row',
      masked,
      notate: (move) => `${move.from}-${move.to}`,
      isMoveEvent: isTestMoveEvent,
    },
    replayCapture: {
      positionKey: (v) => JSON.stringify(v.squares),
      plyForView: (_v, ctx) => ctx.events.filter(isTestMoveEvent).length,
    },
    socketFactory: (options) => {
      socketOptions = options;
      return {
        connect: () => {},
        close: () => {},
        reconnectNow: () => {
          reconnects += 1;
          harnessConnection = 'reconnecting';
        },
        reclaim: () => {},
        send: (payload: unknown) => {
          sent.push(payload);
          return true;
        },
        startPing: () => {},
        connection: () => harnessConnection,
        noticeTier: () => 'none',
        closeReason: () => '',
        clientId: () => 'test-client',
        latencyMs: () => null,
        reconnectAttempt: () => 0,
      };
    },
    ...configOverrides,
  });

  client.bootstrap();
  if (!socketOptions) throw new Error('socketFactory was not called');
  const options: TenantSocketClientOptions = socketOptions;

  function base(frame: Partial<TenantLiveFrame<TColor, TView>>): TenantLiveFrame<TColor, TView> {
    return {
      type: 'snapshot',
      seat: 'red',
      seats: {},
      state: view(),
      ...frame,
    } as TenantLiveFrame<TColor, TView>;
  }

  return {
    client,
    sent,
    boardRenders,
    refs: () => {
      if (!liveRefs) throw new Error('renderBoard never ran');
      return liveRefs;
    },
    reconnects: () => reconnects,
    feedHello: (frame) => {
      options.applyHello(base({ type: 'hello', ...frame }));
      options.render();
    },
    feedSnapshot: (frame) => {
      options.applySnapshot(base(frame));
      options.render();
    },
    feedEvent: (frame) => {
      options.applyEvent(base({ type: 'event-appended', ...frame }));
      options.render();
    },
    feedMessage: (message) => {
      options.onServerMessage?.(message);
      options.render();
    },
  };
}

function moveEvent(color: TColor, from: string, to: string, ply: number): TenantLiveEvent {
  return { type: 'move-played', color, move: { from, to }, at: 0, ply };
}

beforeEach(() => {
  enabledFlag = true;
  harnessConnection = 'connected';
  window.sessionStorage.clear();
  resetGameStartSoundForTests();
  vi.mocked(playSoundWhenUnlocked).mockClear();
  // The friend-link Join gate (#1436) asks the server before dialing; these
  // rooms are no open invitation, so answer that here instead of the network.
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith('/invite')
      ? Promise.resolve(new Response('{"invite":null}', { status: 200 }))
      : realFetch(input, init),
  );
});

describe('tenant live-client core', () => {
  it('keeps a reopened transport reconnecting until a fresh room frame arrives', () => {
    class Socket extends EventTarget {
      static instances: Socket[] = [];
      constructor() {
        super();
        Socket.instances.push(this);
      }
      close() {}
    }
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', Socket);
    const client = createTenantSocketClient({
      room: 'restart-test',
      socketUrl: 'ws://localhost/restart-test',
      applyHello: () => {},
      applySnapshot: () => {},
      applyEvent: () => {},
      render: () => {},
    });
    const hello = () =>
      new MessageEvent('message', {
        data: JSON.stringify({ type: 'hello', clientId: 'restart-client' }),
      });
    try {
      client.connect();
      const first = Socket.instances[0]!;
      first.dispatchEvent(new Event('open'));
      first.dispatchEvent(hello());
      expect(client.connection()).toBe('connected');
      first.dispatchEvent(new CloseEvent('close', { code: 1012 }));
      vi.advanceTimersByTime(750);
      const reopened = Socket.instances[1]!;
      reopened.dispatchEvent(new Event('open'));
      expect(client.connection()).toBe('reconnecting');
      vi.advanceTimersByTime(5_000);
      expect(client.connection()).toBe('reconnecting');
      reopened.dispatchEvent(hello());
      expect(client.connection()).toBe('connected');
      expect(client.noticeTier()).toBe('none');
    } finally {
      client.close();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('applies pause frames to the overlay and blocks board actions until resume', () => {
    let ctx: TenantLiveClientContext<TColor, TView> | null = null;
    const h = createHarness({
      setup: (value) => {
        ctx = value;
      },
    });
    h.feedHello({ paused: true });
    expect(h.refs().boardPaused.hidden).toBe(false);
    expect(h.refs().boardPaused.textContent).toContain('Game paused');
    expect(ctx!.canActNow()).toBe(false);
    expect(h.client.send({ type: 'move', from: 'a1', to: 'a2' })).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.refs().board.inert).toBe(true);
    h.feedSnapshot({});
    expect(h.refs().boardPaused.hidden).toBe(true);
    expect(ctx!.canActNow()).toBe(true);
    expect(h.refs().board.inert).toBe(false);
    expect(h.client.send({ type: 'move', from: 'a1', to: 'a2' })).toBe(true);
    h.feedEvent({ paused: true, event: { type: 'clock-paused' } });
    expect(h.refs().boardPaused.hidden).toBe(false);
    expect(ctx!.canActNow()).toBe(false);
  });

  it('applies hello frames into shared state', () => {
    const h = createHarness();
    h.feedHello({
      seat: 'blue',
      state: view({ status: { type: 'playing', turn: 'red' } }),
      timeControl: { initialMs: 60_000, incrementMs: 1_000 },
      connectedSeats: { red: true, blue: false },
      events: [moveEvent('red', 'a1', 'a2', 1)],
    });
    expect(h.client.state.seat).toBe('blue');
    expect(h.client.state.timeControl).toEqual({ initialMs: 60_000, incrementMs: 1_000 });
    expect(h.client.state.connectedSeats).toEqual({ red: true, blue: false });
    expect(h.client.state.events).toHaveLength(1);
  });

  it('event frames append to the existing event log', () => {
    const h = createHarness();
    h.feedHello({ events: [moveEvent('red', 'a1', 'a2', 1)] });
    h.feedEvent({ event: moveEvent('blue', 'b1', 'b2', 2) });
    expect(h.client.state.events).toHaveLength(2);
  });

  it('keeps sticky fields when later frames omit them', () => {
    const h = createHarness();
    h.feedHello({ timeControl: { initialMs: 60_000, incrementMs: 0 } });
    h.feedSnapshot({});
    expect(h.client.state.timeControl).toEqual({ initialMs: 60_000, incrementMs: 0 });
  });

  it('captures the forfeit countdown from the frame, for every tenant (#436)', () => {
    // It used to be each tenant's own module variable, read through an optional
    // chrome getter, so the five rooms that never wired one showed no countdown
    // at all before their 30 s ran out. It is a room fact; the core keeps it.
    const h = createHarness();
    h.feedHello({ forfeitDeadline: 1_234 });
    expect(h.client.state.forfeitDeadline).toBe(1_234);
    // A frame without one means "no countdown now", not "keep the old one":
    // the seat came back.
    h.feedSnapshot({});
    expect(h.client.state.forfeitDeadline).toBeNull();
  });

  it('learns a lobby room from the frame and keeps knowing it', () => {
    // The server sends lobbyMatch only on lobby rooms; the chrome reads it to
    // drop the invite prompt for a room that has no friend to invite.
    const h = createHarness();
    h.feedHello({});
    expect(h.client.state.lobbyMatch).toBe(false);
    h.feedSnapshot({ lobbyMatch: true });
    expect(h.client.state.lobbyMatch).toBe(true);
    h.feedSnapshot({});
    expect(h.client.state.lobbyMatch).toBe(true);
  });

  // Driven through the real frame, not a chrome ctx: the earlier fix keyed on
  // roomMode 'correspondence', which a test ctx could inject but no tenant ever
  // reports (they narrow roomMode to pve/pvp), so prod still showed the invite.
  // Prod, 2026-10-06: a jieqi correspondence game, both accounts seated, Red
  // had moved, Black offline -> "Invite opponent" and "aborting in 86390s".
  describe('invite window, from the wire', () => {
    const DAY_MS = 86_400_000;
    function correspondenceFrame(
      overrides: Partial<TenantLiveFrame<TColor, TView>> = {},
    ): Partial<TenantLiveFrame<TColor, TView>> {
      return {
        seat: 'red',
        seats: { red: 'c-red', blue: 'c-blue' },
        connectedSeats: { red: true, blue: false },
        timeControl: { initialMs: DAY_MS, incrementMs: 0, daysPerMove: 1 },
        // What jieqi-tenant.ts sends for every human room, correspondence too.
        roomMode: 'pvp',
        state: view({ status: { type: 'playing', turn: 'blue' }, moveNumber: 1 }),
        abortDeadline: Date.now() + 86_390_000,
        events: [moveEvent('red', 'c4', 'c5', 1)],
        ...overrides,
      };
    }

    function panelText(h: Harness): { status: string; actions: string; controls: string } {
      const refs = h.refs();
      return {
        status: refs.actionSection.hidden ? '' : (refs.actionStatus.textContent ?? ''),
        actions: refs.roomActions.textContent ?? '',
        controls: refs.gameControls.textContent ?? '',
      };
    }

    it('shows no invite in a correspondence game whose seats are both taken', () => {
      const h = createHarness();
      h.feedHello(correspondenceFrame());
      const text = panelText(h);
      expect(text.status).not.toMatch(/Invite opponent|Send this link/);
      expect(text.status).not.toContain('Copy the invite link');
      expect(text.actions).not.toMatch(/Copy (invite|link)/);
    });

    it('counts the correspondence first-move window as a duration, not seconds', () => {
      const h = createHarness();
      h.feedHello(correspondenceFrame());
      const { controls } = panelText(h);
      // One unit: the space is non-breaking so the column never splits it.
      expect(controls).toContain('Waiting for first move, aborting in 23h\u00a059m');
      expect(controls).not.toMatch(/\d{3,}s/);
    });

    it('keeps the invite for a friend room until the friend takes the seat', () => {
      const h = createHarness();
      h.feedHello({
        seat: 'red',
        seats: { red: 'c-red' },
        connectedSeats: { red: true, blue: false },
        timeControl: { initialMs: 300_000, incrementMs: 5_000 },
        state: view({ moveNumber: 1 }),
      });
      // The notice offers Show invite; the instruction and the link are on the
      // invite card over the board, not in the column (#1462).
      expect(panelText(h).status).toContain('Show invite');
      expect(panelText(h).status).not.toContain('Send this link');
      const stage = h.refs().board.closest<HTMLElement>('.board-stage');
      const card = stage?.querySelector('[data-friend-invite-card]');
      expect(card?.textContent).toContain('Copy link');
      expect(card?.textContent).toContain('Send this link to your friend.');
      expect(stage?.querySelector('[data-friend-invite-reopen]')).toBeNull();
      expect(panelText(h).actions).not.toMatch(/Copy (invite|link)/);

      // The friend sits down, then their tab drops: the seat is held.
      h.feedSnapshot({
        seat: 'red',
        seats: { red: 'c-red', blue: 'c-blue' },
        connectedSeats: { red: true, blue: false },
        state: view({ moveNumber: 1 }),
      });
      expect(panelText(h).status).not.toMatch(/Invite opponent|Send this link|Show invite/);
      expect(panelText(h).actions).not.toMatch(/Copy (invite|link)/);
      expect(stage?.querySelector('[data-friend-invite-card]')).toBeNull();
    });

    it('shows no invite in a rated lobby pairing', () => {
      const h = createHarness();
      h.feedHello({
        seat: 'red',
        seats: { red: 'c-red' },
        connectedSeats: { red: true, blue: false },
        lobbyMatch: true,
        rated: true,
        timeControl: { initialMs: 300_000, incrementMs: 5_000 },
        state: view({ moveNumber: 1 }),
      });
      expect(panelText(h).status).not.toMatch(/Invite opponent|Send this link/);
      expect(panelText(h).actions).not.toMatch(/Copy (invite|link)/);
    });
  });

  it('drives the shared lifecycle frame from viewer-safe room state', () => {
    const h = createHarness();
    h.feedHello({
      seat: 'red',
      connectedSeats: { red: true, blue: false },
      state: view(),
    });
    const stage = h.refs().board.closest<HTMLElement>('.board-stage');
    expect(stage?.dataset.liveLifecycleEffect).toBeUndefined();

    h.feedSnapshot({
      seat: 'red',
      connectedSeats: { red: true, blue: true },
      state: view(),
    });
    expect(stage?.dataset.liveLifecycleEffect).toBe('start');

    h.feedEvent({
      seat: 'red',
      connectedSeats: { red: true, blue: true },
      event: { type: 'game-ended', at: 0 },
      state: view({
        moveNumber: 8,
        status: { type: 'finished', winner: 'red', reason: 'the-rules' },
      }),
    });
    expect(stage?.dataset.liveLifecycleEffect).toBe('finish-win');
  });

  describe('game-start sound (shared helper, every tenant)', () => {
    function gameStartPlays(): number {
      return vi.mocked(playSoundWhenUnlocked).mock.calls.filter(([kind]) => kind === 'game-start')
        .length;
    }

    it('sounds a PvE game on its first frame at the start, once', () => {
      const h = createHarness({ chrome: { roomMode: () => 'pve' } });
      h.feedHello({ seat: 'red', connectedSeats: { red: true, blue: true }, state: view() });
      h.feedSnapshot({ seat: 'red', connectedSeats: { red: true, blue: true }, state: view() });
      expect(gameStartPlays()).toBe(1);
    });

    it('sounds a PvP game when the opponent arrives, not while waiting', () => {
      const h = createHarness();
      h.feedHello({ seat: 'red', connectedSeats: { red: true, blue: false }, state: view() });
      expect(gameStartPlays()).toBe(0);
      h.feedSnapshot({ seat: 'red', connectedSeats: { red: true, blue: true }, state: view() });
      expect(gameStartPlays()).toBe(1);
    });

    it('does not sound again when the room reloads at the start', () => {
      createHarness({ chrome: { roomMode: () => 'pve' } }).feedHello({
        seat: 'red',
        connectedSeats: { red: true, blue: true },
        state: view(),
      });
      resetGameStartSoundForTests(); // a page reload keeps only sessionStorage
      createHarness({ chrome: { roomMode: () => 'pve' } }).feedHello({
        seat: 'red',
        connectedSeats: { red: true, blue: true },
        state: view(),
      });
      expect(gameStartPlays()).toBe(1);
    });

    it('stays silent mid-game, for a spectator, on a finished game, and in correspondence', () => {
      createHarness({ chrome: { roomMode: () => 'pve' } }).feedHello({
        seat: 'red',
        connectedSeats: { red: true, blue: true },
        state: view({ id: 'mid', moveNumber: 6 }),
      });
      createHarness({ chrome: { roomMode: () => 'pve' } }).feedHello({
        seat: 'spectator',
        connectedSeats: { red: true, blue: true },
        state: view({ id: 'watch' }),
      });
      createHarness({ chrome: { roomMode: () => 'pve' } }).feedHello({
        seat: 'red',
        connectedSeats: { red: true, blue: true },
        state: view({ id: 'done', status: { type: 'finished', winner: 'red', reason: 'x' } }),
      });
      createHarness({ chrome: { roomMode: () => 'correspondence' } }).feedHello({
        seat: 'red',
        connectedSeats: { red: true, blue: true },
        state: view({ id: 'corr' }),
      });
      expect(gameStartPlays()).toBe(0);
    });
  });

  it('renders the unmasked two-column move list with a fallback for missing plies', () => {
    const h = createHarness();
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' } }),
    });
    const rows = [...h.refs().moveList.querySelectorAll('li')];
    expect(rows).toHaveLength(1);
    // Number cell stays a span. A cold hello holds one snapshot (ply 2), so
    // only that ply is a jump button; ply 1 is played text with nowhere to go,
    // and a button there was a dead click.
    expect(rows[0].querySelector('span')?.textContent).toBe('1.');
    const cells = [...rows[0].querySelectorAll('.test-move-row__move')];
    expect(cells.map((cell) => [cell.tagName, cell.textContent])).toEqual([
      ['SPAN', 'a1-a2'],
      ['BUTTON', 'b1-b2'],
    ]);
  });

  it('marks "½?" after each move a draw was offered on, and clears with the field (#530)', () => {
    const h = createHarness();
    const events = [
      moveEvent('red', 'a1', 'a2', 1),
      moveEvent('blue', 'b1', 'b2', 2),
      moveEvent('red', 'a2', 'a3', 3),
    ];
    h.feedHello({ events, drawOfferPlies: [2] });
    const marks = () =>
      [...h.refs().moveList.querySelectorAll('.test-move-row__move')].map(
        (cell) => cell.querySelector('.move-draw-offer')?.textContent ?? null,
      );
    // Ply 4 is the empty cell of the last row.
    expect(marks()).toEqual([null, '½?', null, null]);
    expect(h.refs().moveList.querySelector('.move-draw-offer')?.getAttribute('title')).toBe(
      'Draw offered',
    );
    // Every frame carries the whole room state: no field, no mark.
    h.feedSnapshot({ events });
    expect(marks()).toEqual([null, null, null, null]);
  });

  it('labels a move from the view this client holds after it (notateWithView)', () => {
    // The label names what stands on the destination after the move, or "none"
    // when the client holds no view for that ply.
    const moveList = {
      rowClass: 'move-row test-move-row',
      cellPrefix: 'test-move-row',
      masked: false,
      notate: (move: TMove) => `${move.from}-${move.to}`,
      notateWithView: (move: TMove, after: TView | null) =>
        `${move.to}:${after ? (after.squares[move.to] ?? '-') : 'none'}`,
      isMoveEvent: isTestMoveEvent,
    };
    const labels = (h: Harness) =>
      [...h.refs().moveList.querySelectorAll('.test-move-row__move')].map((c) => c.textContent);

    // Played in front of this client: every ply has its own snapshot.
    const live = createHarness({ moveList });
    live.feedHello({ state: view({ squares: {} }) });
    live.feedSnapshot({
      events: [moveEvent('red', 'a1', 'a2', 1)],
      state: view({ squares: { a2: 'red' } }),
    });
    live.feedSnapshot({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' } }),
    });
    expect(labels(live)).toEqual(['a2:red', 'b2:blue']);

    // A cold hello holds only the latest view: the earlier ply says so rather
    // than reading a later board, and the latest ply reads the live view.
    const cold = createHarness({ moveList });
    cold.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' } }),
    });
    expect(labels(cold)).toEqual(['a2:none', 'b2:blue']);
  });

  it('scrubs to the clicked ply from the move list', () => {
    const h = createHarness();
    // Fed ply by ply so the capture policy banks a snapshot per position: a
    // fresh hello into a played game holds ONE view, and a jump inside a
    // single-snapshot history correctly stays live (there is nowhere to go).
    h.feedHello({ events: [], state: view({}) });
    h.feedEvent({
      event: moveEvent('red', 'a1', 'a2', 1),
      state: view({ squares: { a2: 'red' } }),
    });
    h.feedEvent({
      event: moveEvent('blue', 'b1', 'b2', 2),
      state: view({ squares: { a2: 'red', b2: 'blue' } }),
    });
    expect(h.client.replay.isLive()).toBe(true);
    const first = h.refs().moveList.querySelector<HTMLButtonElement>('button.move-jump');
    first?.click();
    // Off live, anchored at the clicked ply, and the list marks it active.
    expect(h.client.replay.isLive()).toBe(false);
    expect(h.client.replay.activePly()).toBe(1);
    expect(h.refs().moveList.querySelector('.active')?.textContent).toBe('a1-a2');
  });

  // 2026-11-24: a finished jieqi room marked every scrubbed ply but not the
  // last one, because on live activePly() is null and the cell compared it.
  it('marks the latest ply when the board is on it, live or stepped back to', () => {
    const h = createHarness();
    h.feedHello({ events: [], state: view({}) });
    h.feedEvent({
      event: moveEvent('red', 'a1', 'a2', 1),
      state: view({ squares: { a2: 'red' } }),
    });
    h.feedEvent({
      event: moveEvent('blue', 'b1', 'b2', 2),
      state: view({ squares: { a2: 'red', b2: 'blue' } }),
    });
    const active = () =>
      [...h.refs().moveList.querySelectorAll('.active')].map((cell) => cell.textContent);
    expect(h.client.replay.isLive()).toBe(true);
    expect(active()).toEqual(['b1-b2']);
    h.refs().moveList.querySelector<HTMLButtonElement>('button.move-jump')?.click();
    expect(active()).toEqual(['a1-a2']);
    const cells = h.refs().moveList.querySelectorAll<HTMLButtonElement>('button.move-jump');
    cells[cells.length - 1]?.click();
    expect(h.client.replay.isLive()).toBe(true);
    expect(active()).toEqual(['b1-b2']);
  });

  it('marks nothing before the first move', () => {
    const h = createHarness();
    h.feedHello({ events: [], state: view({}) });
    expect(h.refs().moveList.querySelector('.active')).toBeNull();
  });

  it('leaves an unplayed cell inert rather than offering a jump to it', () => {
    const h = createHarness();
    // One ply played: blue's half of the row is an empty, unclickable cell.
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1)],
      state: view({ squares: { a2: 'red' } }),
    });
    const row = h.refs().moveList.querySelector('li');
    expect(row?.querySelectorAll('button.move-jump')).toHaveLength(1);
    expect(row?.lastElementChild?.tagName).toBe('SPAN');
    expect(row?.lastElementChild?.textContent).toBe('');
  });

  it('masks redacted plies in fog mode instead of leaving them blank', () => {
    const h = createHarness(
      {
        replayCapture: {
          positionKey: (v) => JSON.stringify(v.squares),
          // Fog policy: derive the ply from moveNumber + turn (red moves first),
          // since redacted opponent moves never arrive as events.
          plyForView: (v) =>
            Math.max(0, v.moveNumber - 1) * 2 +
            (v.status.type === 'playing' && v.status.turn === 'red' ? 0 : 1),
        },
      },
      { masked: true },
    );
    // Two plies played (moveNumber 2, red to move), but only the viewer's own
    // move arrived on the wire — ply 2 is the opponent's redacted move.
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1)],
      state: view({ moveNumber: 2, squares: { a2: 'red', z9: 'blue' } }),
    });
    const masked = h.refs().moveList.querySelector('.test-move-row__move.masked');
    expect(masked).not.toBeNull();
  });

  it('captures one replay snapshot per distinct position', () => {
    const h = createHarness();
    h.feedHello({ state: view({ squares: {} }) });
    expect(h.client.replay.historyLength()).toBe(1);
    const moved = view({ squares: { a2: 'red' } });
    h.feedSnapshot({ events: [moveEvent('red', 'a1', 'a2', 1)], state: moved });
    expect(h.client.replay.historyLength()).toBe(2);
    expect(h.client.replay.latestPly()).toBe(1);
    // Same position re-sent: no duplicate snapshot.
    h.feedSnapshot({ events: [moveEvent('red', 'a1', 'a2', 1)], state: { ...moved } });
    expect(h.client.replay.historyLength()).toBe(2);
  });

  it('clears the board and skips the move list when the tenant flag is off', () => {
    let disabledCalls = 0;
    const h = createHarness({ onDisabled: () => (disabledCalls += 1) });
    h.feedHello({});
    enabledFlag = false;
    h.client.renderAll();
    expect(disabledCalls).toBeGreaterThan(0);
    const board = document.querySelector('.testline-live-board--disabled');
    expect(board).not.toBeNull();
  });

  it('routes send through the socket', () => {
    const h = createHarness();
    h.feedHello({});
    expect(h.client.send({ type: 'move', from: 'a1', to: 'a2' })).toBe(true);
    expect(h.sent).toContainEqual({ type: 'move', from: 'a1', to: 'a2' });
  });
});

describe('board flip (toolbar button + f)', () => {
  function flipHarness(flippable: boolean) {
    let ctx: TenantLiveClientContext<TColor, TView> | null = null;
    const h = createHarness({ flippable, setup: (c) => (ctx = c) });
    h.feedSnapshot({});
    if (!ctx) throw new Error('setup did not run');
    const flip = document.querySelector<HTMLButtonElement>('[data-replay-flip]');
    return { ctx: ctx as TenantLiveClientContext<TColor, TView>, flip };
  }

  it('turns the board over and back for a flippable room', () => {
    const { ctx, flip } = flipHarness(true);
    expect(ctx.orientation()).toBe('red');
    expect(flip?.hidden).toBe(false);
    flip?.click();
    expect(ctx.orientation()).toBe('blue');
    flip?.click();
    expect(ctx.orientation()).toBe('red');
  });

  it('offers no flip in a room that has not opted in', () => {
    const { ctx, flip } = flipHarness(false);
    expect(flip?.hidden).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    expect(ctx.orientation()).toBe('red');
  });
});

describe('animateBoard hook (one-shot pending-animation channel)', () => {
  type Pending = TenantPendingAnimation<TColor, TView, TMove> | null;

  function animatedHarness(opts: { masked?: boolean } = {}): Harness & { pendings: Pending[] } {
    const pendings: Pending[] = [];
    const h = createHarness(
      {
        animateBoard: (_refs, _view, takePendingAnimation) => {
          pendings.push(takePendingAnimation());
        },
      },
      opts,
    );
    return Object.assign(h, { pendings });
  }

  it('delivers a live pending exactly once for a move event that passes the move gate', () => {
    const h = animatedHarness();
    h.feedHello({});
    expect(h.pendings.at(-1)).toBeNull();
    h.feedEvent({
      event: moveEvent('blue', 'b1', 'b2', 1),
      state: view({ squares: { b2: 'blue' } }),
    });
    expect(h.pendings.at(-1)).toEqual({
      kind: 'live',
      move: { from: 'b1', to: 'b2' },
      color: 'blue',
    });
    // One-shot: the channel is drained by the render that followed the event.
    h.client.renderAll();
    expect(h.pendings.at(-1)).toBeNull();
  });

  it('fog safety: a redacted opponent event changes the board but NEVER arms an animation', () => {
    // On fog tenants the server strips opponent move payloads; what arrives is
    // a non-move event plus a new view. The hook must see NO pending for it —
    // the client never derives a glide by diffing the two boards, so a fogged
    // origin square can never be implied client-side. Only events that pass
    // the tenant's isMoveEvent gate (here: the viewer's own move) animate.
    const h = animatedHarness({ masked: true });
    h.feedHello({ seat: 'red' });
    // Own move arrives as a real move event: pending delivered.
    h.feedEvent({
      seat: 'red',
      event: moveEvent('red', 'a1', 'a2', 1),
      state: view({ squares: { a2: 'red' } }),
    });
    expect(h.pendings.at(-1)).toEqual({
      kind: 'live',
      move: { from: 'a1', to: 'a2' },
      color: 'red',
    });
    // Redacted opponent ply: the view changes (a blue piece appears) but the
    // event carries no move shape, so the channel stays empty.
    h.feedEvent({
      seat: 'red',
      event: { type: 'ply-advanced', color: 'blue', at: 0 },
      state: view({ moveNumber: 2, squares: { a2: 'red', z9: 'blue' } }),
    });
    expect(h.pendings.at(-1)).toBeNull();
  });

  it('maps adjacent replay steps to scrub pendings carrying the previously displayed view', () => {
    const h = animatedHarness();
    h.feedHello({ state: view({ squares: {} }) });
    const moved = view({ squares: { a2: 'red' } });
    h.feedSnapshot({ events: [moveEvent('red', 'a1', 'a2', 1)], state: moved });
    expect(h.client.replay.historyLength()).toBe(2);

    h.client.replay.handleControl('prev');
    h.client.renderAll();
    const back = h.pendings.at(-1);
    expect(back).toMatchObject({ kind: 'scrub', direction: 'back' });
    // prevView is the view we stepped away from — its lastMove is what a
    // tenant reverse-animates.
    expect((back as Extract<Pending, { kind: 'scrub' }>).prevView?.squares).toEqual({ a2: 'red' });

    h.client.replay.handleControl('next');
    h.client.renderAll();
    expect(h.pendings.at(-1)).toMatchObject({ kind: 'scrub', direction: 'forward' });
    // Drained again on the following render.
    h.client.renderAll();
    expect(h.pendings.at(-1)).toBeNull();
  });

  // The server sends the game-ending move as a finished snapshot, never as an
  // event, so the last move used to land with no glide on every variant
  // (Brian, 2026-10-30).
  it('glides the move a finished snapshot adds to a live game', () => {
    const h = animatedHarness();
    h.feedHello({ events: [moveEvent('red', 'a1', 'a2', 1)], state: view({ moveNumber: 2 }) });
    h.feedSnapshot({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ status: { type: 'finished', winner: 'blue', reason: 'checkmate' } }),
    });
    expect(h.pendings.at(-1)).toEqual({
      kind: 'live',
      move: { from: 'b1', to: 'b2' },
      color: 'blue',
    });
  });

  // The bot replies on a 0ms timer, so its move redrew the board inside the
  // player's own flip and the flip never showed (Brian, 2026-10-30).
  it('holds a socket render while the last animation runs, then plays the reply', () => {
    vi.useFakeTimers();
    try {
      const pendings: Pending[] = [];
      const h = createHarness({
        animateBoard: (_refs, _view, takePendingAnimation) => {
          const pending = takePendingAnimation();
          pendings.push(pending);
          return pending ? 280 : undefined;
        },
      });
      h.feedHello({});
      h.feedEvent({ event: moveEvent('red', 'a1', 'a1', 1), state: view({ moveNumber: 2 }) });
      const afterOwn = pendings.length;
      expect(pendings.at(-1)).toMatchObject({ kind: 'live', color: 'red' });
      vi.advanceTimersByTime(30);
      h.feedEvent({ event: moveEvent('blue', 'b1', 'b2', 2), state: view({ moveNumber: 3 }) });
      expect(pendings).toHaveLength(afterOwn);
      vi.advanceTimersByTime(250);
      expect(pendings).toHaveLength(afterOwn + 1);
      expect(pendings.at(-1)).toEqual({
        kind: 'live',
        move: { from: 'b1', to: 'b2' },
        color: 'blue',
      });
      // A click or scrub renders at once and is never held.
      h.client.renderAll();
      expect(pendings).toHaveLength(afterOwn + 2);
    } finally {
      vi.useRealTimers();
    }
  });

  // #825: the game-over sound played as the final glide began. The core holds
  // the board from the frame until its render, so a sound asked for in the
  // snapshot hook waits for the glide that render starts.
  describe('game-over sound waits for the final move to land', () => {
    function fakeGlide(): EventTarget & { finish(): void } {
      const target = new EventTarget();
      return Object.assign(target, { finish: () => target.dispatchEvent(new Event('finish')) });
    }
    const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

    function finishingHarness(glides: Array<ReturnType<typeof fakeGlide>>, sounded: string[]) {
      let h: Harness | null = null;
      h = createHarness({
        animateBoard: (_refs, _view, takePendingAnimation) => {
          const pending = takePendingAnimation();
          if (!pending) return undefined;
          const glide = fakeGlide();
          glides.push(glide);
          trackPieceAnimation(glide);
          return 250;
        },
        onSnapshotApplied: () => {
          if (h?.client.state.view?.status.type === 'finished') {
            afterBoardSettles(() => sounded.push('result'));
          }
        },
      });
      return h;
    }

    afterEach(() => resetBoardSettleForTests());

    it('sounds the result when the finishing glide ends, not before', async () => {
      const glides: Array<ReturnType<typeof fakeGlide>> = [];
      const sounded: string[] = [];
      const h = finishingHarness(glides, sounded);
      h.feedHello({ events: [moveEvent('red', 'a1', 'a2', 1)], state: view({ moveNumber: 2 }) });
      h.feedSnapshot({
        events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
        state: view({ status: { type: 'finished', winner: 'blue', reason: 'checkmate' } }),
      });
      await flush();
      expect(glides).toHaveLength(1);
      expect(sounded).toEqual([]);
      glides[0]?.finish();
      await flush();
      expect(sounded).toEqual(['result']);
    });

    it('sounds a resignation at once: there is nothing to land', async () => {
      const glides: Array<ReturnType<typeof fakeGlide>> = [];
      const sounded: string[] = [];
      const h = finishingHarness(glides, sounded);
      h.feedHello({ events: [moveEvent('red', 'a1', 'a2', 1)], state: view({ moveNumber: 2 }) });
      h.feedSnapshot({
        events: [moveEvent('red', 'a1', 'a2', 1)],
        state: view({ status: { type: 'finished', winner: 'blue', reason: 'resignation' } }),
      });
      await flush();
      expect(glides).toHaveLength(0);
      expect(sounded).toEqual(['result']);
    });

    it('a finishing reply held behind the previous glide sounds after its own glide', async () => {
      vi.useFakeTimers();
      try {
        const glides: Array<ReturnType<typeof fakeGlide>> = [];
        const sounded: string[] = [];
        const h = finishingHarness(glides, sounded);
        h.feedHello({});
        h.feedEvent({ event: moveEvent('red', 'a1', 'a2', 1), state: view({ moveNumber: 2 }) });
        expect(glides).toHaveLength(1);
        // The bot's mating reply lands 30ms into the player's own glide.
        vi.advanceTimersByTime(30);
        h.feedSnapshot({
          events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
          state: view({ status: { type: 'finished', winner: 'blue', reason: 'checkmate' } }),
        });
        glides[0]?.finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(sounded).toEqual([]);
        // The held render draws the reply and starts its glide.
        await vi.advanceTimersByTimeAsync(250);
        expect(glides).toHaveLength(2);
        expect(sounded).toEqual([]);
        glides[1]?.finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(sounded).toEqual(['result']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('does not glide a finished game met on arrival or a snapshot that adds no move', () => {
    const h = animatedHarness();
    const finished = view({ status: { type: 'finished', winner: 'blue', reason: 'resignation' } });
    h.feedHello({ events: [moveEvent('red', 'a1', 'a2', 1)], state: view({ moveNumber: 2 }) });
    // A resignation finishes the game without a move.
    h.feedSnapshot({ events: [moveEvent('red', 'a1', 'a2', 1)], state: finished });
    expect(h.pendings.at(-1)).toBeNull();

    // A reconnect to a game that is already over replays nothing.
    const late = animatedHarness();
    late.feedHello({ events: [moveEvent('red', 'a1', 'a2', 1)], state: finished });
    late.feedSnapshot({ events: [moveEvent('red', 'a1', 'a2', 1)], state: finished });
    expect(late.pendings.at(-1)).toBeNull();
  });
});

describe('replayHistory hook (per-ply rebuild from the event log, #80)', () => {
  // Toy kernel: replay move events onto an empty square map (ply = move count,
  // ply 0 = initial position) — the shape real tenants implement with their
  // variant kernel from @mistboard/game.
  function rebuildFromLog(events: readonly TenantLiveEvent[]): Array<{ ply: number; view: TView }> {
    const squares: Record<string, TColor> = {};
    const snapshots = [{ ply: 0, view: view({ squares: { ...squares } }) }];
    for (const event of events) {
      if (!isTestMoveEvent(event)) continue;
      squares[event.move.to] = event.color;
      snapshots.push({ ply: snapshots.length, view: view({ squares: { ...squares } }) });
    }
    return snapshots;
  }

  function rebuildHarness(): Harness {
    return createHarness({
      replayHistory: { rebuild: ({ events }) => rebuildFromLog(events) },
    });
  }

  it('rebuilds the full per-ply history from a hello frame (fresh mount of a played game)', () => {
    const h = rebuildHarness();
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' }, moveNumber: 2 }),
    });
    expect(h.client.replay.historyLength()).toBe(3);
    expect(h.client.replay.latestPly()).toBe(2);
    // Stepping works immediately: the board shows the rebuilt earlier plies.
    h.client.replay.handleControl('prev');
    h.client.renderAll();
    expect(h.boardRenders.at(-1)?.squares).toEqual({ a2: 'red' });
    h.client.replay.handleControl('first');
    h.client.renderAll();
    expect(h.boardRenders.at(-1)?.squares).toEqual({});
  });

  it('#80: a reconnect snapshot restores stepping for a client that only held the final view', () => {
    const h = rebuildHarness();
    h.feedHello({ state: view() });
    expect(h.client.replay.historyLength()).toBe(1);
    // Reconnect/resync delivers the final state + the full event log in one
    // snapshot — previously the client kept a single ply and ‹/› were dead.
    h.feedSnapshot({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' }, moveNumber: 2 }),
    });
    expect(h.client.replay.historyLength()).toBe(3);
    expect(h.client.replay.controlDisabled('prev')).toBe(false);
    h.client.replay.handleControl('prev');
    h.client.renderAll();
    expect(h.boardRenders.at(-1)?.squares).toEqual({ a2: 'red' });
  });

  it('does not re-capture the rebuilt live view on subsequent renders', () => {
    const h = rebuildHarness();
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1)],
      state: view({ squares: { a2: 'red' } }),
    });
    expect(h.client.replay.historyLength()).toBe(2);
    h.client.renderAll();
    h.client.renderAll();
    expect(h.client.replay.historyLength()).toBe(2);
  });

  it('a null rebuild keeps the incrementally captured history (kernel-reject fallback)', () => {
    const h = createHarness({ replayHistory: { rebuild: () => null } });
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' }, moveNumber: 2 }),
    });
    // Capture-only: the single received view.
    expect(h.client.replay.historyLength()).toBe(1);
  });
});

describe('custom move-list renderer hook (clickable ply jump, #84)', () => {
  type ListCtx = TenantMoveListRenderContext<TColor, TMove>;

  function customHarness(): Harness & { listContexts: ListCtx[] } {
    const listContexts: ListCtx[] = [];
    const h = createHarness({
      replayHistory: {
        rebuild: ({ events }) => {
          const squares: Record<string, TColor> = {};
          const snapshots = [{ ply: 0, view: view({ squares: { ...squares } }) }];
          for (const event of events) {
            if (!isTestMoveEvent(event)) continue;
            squares[event.move.to] = event.color;
            snapshots.push({ ply: snapshots.length, view: view({ squares: { ...squares } }) });
          }
          return snapshots;
        },
      },
      moveList: {
        rowClass: 'move-row test-move-row',
        cellPrefix: 'test-move-row',
        masked: false,
        notate: (move) => `${move.from}-${move.to}`,
        isMoveEvent: isTestMoveEvent,
        render: (ctx) => {
          listContexts.push(ctx);
          ctx.refs.moveList.replaceChildren();
          ctx.moves.forEach((move, index) => {
            const item = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'jump';
            button.textContent = `${move.move.from}-${move.move.to}`;
            button.addEventListener('click', () => ctx.jumpToPly(index + 1));
            item.append(button);
            ctx.refs.moveList.append(item);
          });
        },
      },
    });
    return Object.assign(h, { listContexts });
  }

  function jumpButtons(h: Harness): HTMLButtonElement[] {
    return [...h.refs().moveList.querySelectorAll<HTMLButtonElement>('button.jump')];
  }

  it('delegates the list to the tenant renderer instead of the standard two-column rows', () => {
    const h = customHarness();
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' }, moveNumber: 2 }),
    });
    expect(jumpButtons(h)).toHaveLength(2);
    expect(h.refs().moveList.querySelector('.test-move-row__move')).toBeNull();
  });

  it('jumpToPly scrubs the board to the clicked ply and re-renders', () => {
    const h = customHarness();
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' }, moveNumber: 2 }),
    });
    jumpButtons(h)[0].click();
    expect(h.client.replay.isLive()).toBe(false);
    expect(h.client.replay.activePly()).toBe(1);
    expect(h.boardRenders.at(-1)?.squares).toEqual({ a2: 'red' });
    // The re-render handed the renderer the scrubbed context.
    expect(h.listContexts.at(-1)?.activePly).toBe(1);
  });

  it('jumping to the latest ply returns to live', () => {
    const h = customHarness();
    h.feedHello({
      events: [moveEvent('red', 'a1', 'a2', 1), moveEvent('blue', 'b1', 'b2', 2)],
      state: view({ squares: { a2: 'red', b2: 'blue' }, moveNumber: 2 }),
    });
    jumpButtons(h)[0].click();
    expect(h.client.replay.isLive()).toBe(false);
    jumpButtons(h)[1].click();
    expect(h.client.replay.isLive()).toBe(true);
  });
});

describe('hidden-info regression: fog replay path never synthesizes views', () => {
  // Fog tenants must NOT configure replayHistory: their event logs are
  // redacted (opponent moves are omitted or stripped by the server), so a
  // client-side rebuild is impossible without widening the payload with
  // hidden information. The invariant under test: every view the replay path
  // ever shows is one the server actually sent this client, and a reconnect
  // leaves a single-ply history (stepping disabled) rather than fabricating
  // earlier positions.
  function fogHarness(): Harness {
    return createHarness(
      {
        replayCapture: {
          positionKey: (v) => JSON.stringify(v.squares),
          // Fog ply policy: derive from moveNumber + turn (red moves first);
          // redacted opponent moves never arrive as events.
          plyForView: (v) =>
            Math.max(0, v.moveNumber - 1) * 2 +
            (v.status.type === 'playing' && v.status.turn === 'red' ? 0 : 1),
        },
      },
      { masked: true },
    );
  }

  it('a fresh mount into a played fog game holds ONLY the received view; stepping stays disabled', () => {
    const h = fogHarness();
    // Reload/reconnect of a game after two plies: the hello carries the final
    // fog view + the REDACTED log (own move only; the opponent ply is absent).
    h.feedHello({
      seat: 'red',
      events: [moveEvent('red', 'a1', 'a2', 1)],
      state: view({ moveNumber: 2, squares: { a2: 'red', z9: 'blue' } }),
    });
    expect(h.client.replay.historyLength()).toBe(1);
    expect(h.client.replay.controlDisabled('prev')).toBe(true);
    expect(h.client.replay.controlDisabled('first')).toBe(true);
  });

  it('every view the board ever renders is a server-sent view object (identity)', () => {
    const h = fogHarness();
    const v0 = view({ squares: {} });
    const v1 = view({ status: { type: 'playing', turn: 'blue' }, squares: { a2: 'red' } });
    const v2 = view({ moveNumber: 2, squares: { a2: 'red', z9: 'blue' } });
    h.feedHello({ seat: 'red', state: v0 });
    h.feedEvent({ seat: 'red', event: moveEvent('red', 'a1', 'a2', 1), state: v1 });
    // Redacted opponent ply arrives with a new view but no move payload.
    h.feedEvent({ seat: 'red', event: { type: 'ply-advanced', color: 'blue', at: 0 }, state: v2 });
    expect(h.client.replay.historyLength()).toBe(3);
    h.client.replay.handleControl('prev');
    h.client.renderAll();
    h.client.replay.handleControl('first');
    h.client.renderAll();
    h.client.replay.handleControl('latest');
    h.client.renderAll();
    const served = new Set<TView | null>([v0, v1, v2, null]);
    for (const rendered of h.boardRenders) {
      expect(served.has(rendered)).toBe(true);
    }
  });
});

describe('replay controller: replaceHistory + jumpToPly', () => {
  function seeded() {
    const controller = createTenantReplayController<string>();
    controller.push({ ply: 0, view: 'start' });
    controller.push({ ply: 1, view: 'one' });
    controller.push({ ply: 2, view: 'two' });
    return controller;
  }

  it('replaceHistory keeps a live controller live', () => {
    const controller = seeded();
    controller.replaceHistory([
      { ply: 0, view: 'r0' },
      { ply: 1, view: 'r1' },
      { ply: 2, view: 'r2' },
    ]);
    expect(controller.isLive()).toBe(true);
    expect(controller.currentView('live')).toBe('live');
  });

  it('replaceHistory re-anchors a scrubbed controller to the same ply', () => {
    const controller = seeded();
    controller.handleControl('prev'); // ply 1
    controller.replaceHistory([
      { ply: 0, view: 'r0' },
      { ply: 1, view: 'r1' },
      { ply: 2, view: 'r2' },
      { ply: 3, view: 'r3' },
    ]);
    expect(controller.isLive()).toBe(false);
    expect(controller.currentView('live')).toBe('r1');
  });

  it('jumpToPly scrubs to the ply, records the step, and the latest ply returns live', () => {
    const controller = seeded();
    controller.jumpToPly(1);
    expect(controller.activePly()).toBe(1);
    expect(controller.currentView('live')).toBe('one');
    expect(controller.takeLastStep()).toEqual({ fromPly: 2, toPly: 1 });
    controller.jumpToPly(2);
    expect(controller.isLive()).toBe(true);
    expect(controller.currentView('live')).toBe('live');
  });
});

// The gap these cover: until 2026-08-28 `game_started` fired only from
// live-render.ts and Dark Mini Xiangqi, so every tenant variant (banqi, jieqi,
// xiangqi, fortress, fog xiangqi, jungle) emitted no game events at all. Ninety
// days of production data was 24 starts, all fog chess, which reads as nobody
// playing them and meant nobody measuring them. Nothing failed, because nothing
// asserted it.
describe('tenant game lifecycle analytics', () => {
  const capture = vi.fn();
  const named = (name: string) =>
    (capture.mock.calls as Array<[string, Record<string, unknown>]>).filter(([n]) => n === name);

  beforeEach(() => {
    capture.mockReset();
    // game_started fires once per game id per browser (#437); the harness
    // reuses one id, so each case starts from a browser that has seen none.
    globalThis.localStorage?.clear();
    resetTrackedGameStartsForTests();
    setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
  });

  it('emits game_started for a tenant variant, sliced by spec and room mode', () => {
    const h = createHarness({
      gameSpecId: BANQI_SPEC_ID,
      chrome: { roomMode: () => 'pve' },
    });
    // Tenant rooms are 'playing' from creation, so the hello itself is the
    // transition into play; a later snapshot in the same status is not.
    h.feedHello({
      state: view({ status: { type: 'playing', turn: 'red' } }),
      timeControl: { initialMs: 5 * 60_000, incrementMs: 5_000 },
    });
    expect(named('game_started')).toHaveLength(1);

    h.feedSnapshot({ state: view({ status: { type: 'playing', turn: 'blue' } }) });
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_started')[0][1]).toMatchObject({
      gameId: 'room1',
      variant: BANQI_SPEC_ID,
      game_spec: BANQI_SPEC_ID,
      roomMode: 'pve',
      initialMs: 5 * 60_000,
      incrementMs: 5_000,
      time_class: 'rapid',
      rated: false,
    });
  });

  it('carries the room rated flag on game_started so rated starts can be counted', () => {
    const h = createHarness({ gameSpecId: BANQI_SPEC_ID });
    h.feedHello({
      state: view({ status: { type: 'playing', turn: 'red' } }),
      timeControl: { initialMs: 3 * 60_000, incrementMs: 2_000 },
      rated: true,
    });
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_started')[0][1]).toMatchObject({ rated: true, time_class: 'blitz' });
  });

  // How the two people were paired (#1229): the room's value from the server,
  // or unknown when the frame carries none or one this build does not know.
  it('carries the room pairing on game_started, and unknown when none arrives', () => {
    const paired = createHarness({ gameSpecId: BANQI_SPEC_ID });
    paired.feedHello({
      state: view({ status: { type: 'playing', turn: 'red' } }),
      pairing: 'lobby',
    } as never);
    expect(named('game_started')[0][1]).toMatchObject({ pairing: 'lobby' });

    capture.mockReset();
    globalThis.localStorage?.clear();
    resetTrackedGameStartsForTests();
    const bare = createHarness({ gameSpecId: BANQI_SPEC_ID });
    bare.feedHello({ state: view({ status: { type: 'playing', turn: 'red' } }) });
    expect(named('game_started')[0][1]).toMatchObject({ pairing: 'unknown' });

    capture.mockReset();
    globalThis.localStorage?.clear();
    resetTrackedGameStartsForTests();
    const stale = createHarness({ gameSpecId: BANQI_SPEC_ID });
    stale.feedHello({
      state: view({ status: { type: 'playing', turn: 'red' } }),
      pairing: 'carrier-pigeon',
    } as never);
    expect(named('game_started')[0][1]).toMatchObject({ pairing: 'unknown' });
  });

  it('emits game_finished once, with the winner and reason', () => {
    const h = createHarness({ gameSpecId: BANQI_SPEC_ID });
    h.feedHello({ state: view({ status: { type: 'playing', turn: 'red' } }) });
    h.feedSnapshot({
      state: view({
        status: { type: 'finished', winner: 'blue', reason: 'no-moves' },
        moveNumber: 21,
      }),
    });
    h.feedSnapshot({
      state: view({
        status: { type: 'finished', winner: 'blue', reason: 'no-moves' },
        moveNumber: 21,
      }),
    });
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({
      winner: 'blue',
      reason: 'no-moves',
      moveNumber: 21,
      seat: 'red',
      result: 'loss',
    });
  });

  it('labels spectator finishes without counting watching as a game start', () => {
    // Viewers see the same status transitions as players. Finish metadata
    // identifies them explicitly without adding a start to the player funnel.
    const h = createHarness({ gameSpecId: BANQI_SPEC_ID });
    h.feedHello({ seat: 'spectator', state: view({ status: { type: 'playing', turn: 'red' } }) });
    h.feedSnapshot({
      seat: 'spectator',
      state: view({ status: { type: 'finished', winner: 'blue', reason: 'no-moves' } }),
    });
    expect(named('game_started')).toHaveLength(0);
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({ seat: 'spectator', result: null });
  });

  it('preserves the public abort reason and marks its result as aborted', () => {
    const h = createHarness({ gameSpecId: BANQI_SPEC_ID });
    h.feedHello({ state: view({ status: { type: 'playing', turn: 'red' } }) });
    h.feedSnapshot({ state: view({ status: { type: 'aborted', reason: 'pregame-timeout' } }) });
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({
      seat: 'red',
      result: 'aborted',
      reason: 'pregame-timeout',
      winner: null,
    });
  });

  // game_started fires when the room opens, before anyone moves; this is the
  // count of games the seated player actually played (2026-10-25).
  it('emits game_first_move once, when the seat move comes back from the server', () => {
    const h = createHarness({ gameSpecId: BANQI_SPEC_ID, chrome: { roomMode: () => 'pve' } });
    h.feedHello({ state: view({ moveNumber: 0 }), events: [] });
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_first_move')).toHaveLength(0);

    // The bot (blue) moving is not the player playing.
    h.feedEvent({ state: view({ moveNumber: 1 }), event: moveEvent('blue', 'a1', 'a2', 1) });
    expect(named('game_first_move')).toHaveLength(0);

    h.feedEvent({ state: view({ moveNumber: 2 }), event: moveEvent('red', 'b1', 'b2', 2) });
    h.feedEvent({ state: view({ moveNumber: 3 }), event: moveEvent('blue', 'a2', 'a3', 3) });
    h.feedEvent({ state: view({ moveNumber: 4 }), event: moveEvent('red', 'b2', 'b3', 4) });
    expect(named('game_first_move')).toHaveLength(1);
    expect(named('game_first_move')[0][1]).toMatchObject({
      gameId: 'room1',
      variant: BANQI_SPEC_ID,
      game_spec: BANQI_SPEC_ID,
      roomMode: 'pve',
      moveNumber: 2,
      entry_source: 'none',
    });

    // Reconnect: a fresh hello carrying the whole log is not another first move.
    h.feedHello({
      state: view({ moveNumber: 4 }),
      events: [
        moveEvent('blue', 'a1', 'a2', 1),
        moveEvent('red', 'b1', 'b2', 2),
        moveEvent('blue', 'a2', 'a3', 3),
        moveEvent('red', 'b2', 'b3', 4),
      ],
    });
    expect(named('game_first_move')).toHaveLength(1);
  });

  it('emits no game_first_move for a spectator, or for a finished game opened later', () => {
    const watching = createHarness({ gameSpecId: BANQI_SPEC_ID });
    watching.feedHello({ seat: 'spectator', state: view({ moveNumber: 0 }), events: [] });
    watching.feedEvent({
      seat: 'spectator',
      state: view({ moveNumber: 1 }),
      event: moveEvent('red', 'b1', 'b2', 1),
    });
    expect(named('game_first_move')).toHaveLength(0);

    globalThis.localStorage?.clear();
    resetTrackedGameStartsForTests();
    const finished = createHarness({ gameSpecId: BANQI_SPEC_ID });
    finished.feedHello({
      state: view({
        status: { type: 'finished', winner: 'red', reason: 'no-moves' },
        moveNumber: 2,
      }),
      events: [moveEvent('red', 'b1', 'b2', 1), moveEvent('blue', 'a1', 'a2', 2)],
    });
    expect(named('game_first_move')).toHaveLength(0);
  });

  it('counts only moves the tenant says the player chose', () => {
    // Mahjong's draw is sent for the seat automatically; a table opened and
    // left after one auto-draw has not been played.
    const h = createHarness({
      gameSpecId: BANQI_SPEC_ID,
      moveList: {
        rowClass: 'move-row test-move-row',
        cellPrefix: 'test-move-row',
        masked: false,
        notate: (move) => `${move.from}-${move.to}`,
        isMoveEvent: isTestMoveEvent,
        playedByPlayer: (move) => move.from !== 'auto',
      },
    });
    h.feedHello({ state: view({ moveNumber: 0 }), events: [] });
    h.feedEvent({ state: view({ moveNumber: 1 }), event: moveEvent('red', 'auto', 'a1', 1) });
    expect(named('game_first_move')).toHaveLength(0);
    h.feedEvent({ state: view({ moveNumber: 2 }), event: moveEvent('red', 'b1', 'b2', 2) });
    expect(named('game_first_move')).toHaveLength(1);
  });

  it('survives a gameSpecId the registry does not know', () => {
    // Variant dispatch is fail-closed and throws on an unknown id. Measurement
    // must not: an analytics call that can take down a live room is worse than
    // one that loses a property.
    const h = createHarness({ gameSpecId: 'not-a-real-spec' });
    expect(() =>
      h.feedSnapshot({ state: view({ status: { type: 'playing', turn: 'red' } }) }),
    ).not.toThrow();
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_started')[0][1]).toMatchObject({ variant: 'not-a-real-spec' });
    expect(named('game_started')[0][1]).not.toHaveProperty('game_spec');
  });
});

describe('tenant live client playing back a recording', () => {
  // A review page is the room played back from a finished match's per-ply
  // views instead of a socket (xiangqi-mahjong-postgame.ts).
  function recorded() {
    const plies = [0, 1, 2].map((ply) =>
      view({ moveNumber: ply + 1, squares: { [`a${ply}`]: 'red' } }),
    );
    const final = view({
      moveNumber: 3,
      squares: { a2: 'red' },
      status: { type: 'finished', winner: 'red', reason: 'no-moves' },
    });
    plies[2] = final;
    const events: TenantLiveEvent[] = [
      { type: 'move-played', color: 'red', move: { from: 'a0', to: 'a1' }, at: 1 },
      { type: 'move-played', color: 'blue', move: { from: 'b0', to: 'b1' }, at: 2 },
    ];
    return { plies, final, events };
  }

  function playback(initialPly?: number) {
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, '', '/testline/game/tst_done');
    const { plies, final, events } = recorded();
    const boardRenders: Array<TView | null> = [];
    const socketFactory = vi.fn();
    const client = createTenantLiveClient<TColor, TView, TMove>({
      tenant,
      gameSpecId: 'testline',
      defaultRoomId: 'tst_dev',
      boardClass: 'testline-live-board',
      ownMove: { mode: 'server-decided', reason: 'test variant' },
      playAgainRequestBody: () => ({}),
      renderBoard: (_refs, v) => boardRenders.push(v),
      setup: () => {},
      moveList: {
        rowClass: 'move-row test-move-row',
        cellPrefix: 'test-move-row',
        masked: false,
        notate: (move) => `${move.from}-${move.to}`,
        isMoveEvent: isTestMoveEvent,
      },
      replayCapture: {
        positionKey: (v) => JSON.stringify(v.squares),
        plyForView: (_v, ctx) => ctx.events.filter(isTestMoveEvent).length,
      },
      replayHistory: {
        rebuild: ({ frame, view: latest, events: log }) =>
          adoptLiveHistory(frame.liveHistory, latest, log.filter(isTestMoveEvent).length, {
            finished: true,
            boardless: true,
          }),
      },
      socketFactory,
    });
    client.bootstrap({
      room: 'tst_done',
      frame: {
        type: 'hello',
        seat: 'spectator',
        seats: {},
        state: final,
        timeControl: { initialMs: 60_000, incrementMs: 0 },
        events,
        liveHistory: plies.map((each, ply) => ({ ply, view: each })),
      },
      ...(initialPly === undefined ? {} : { initialPly }),
      clockAt: (ply) => ({
        remainingMs: { red: 60_000 - ply * 1000, blue: 60_000 - ply * 2000 },
        active: ply % 2 === 0 ? 'red' : 'blue',
      }),
    });
    return { client, boardRenders, socketFactory, plies };
  }

  const clockText = (slot: 'top' | 'bottom') =>
    document.querySelector(`[data-clock-${slot}] .clock-time-row strong`)?.textContent;

  it('opens at the requested ply with the recorded clocks, and no socket', () => {
    const { client, boardRenders, socketFactory, plies } = playback(1);
    expect(socketFactory).not.toHaveBeenCalled();
    expect(client.state.room).toBe('tst_done');
    expect(client.connection()).toBe('connected');
    expect(client.send({ type: 'move' })).toBe(false);
    expect(boardRenders.at(-1)).toBe(plies[1]);
    // Blue above, red below; blue's clock ran after ply 1. Still, not ticking.
    expect(clockText('top')).toBe('00:58');
    expect(clockText('bottom')).toBe('00:59');
    expect(document.querySelector('[data-clock-top] .clock-time-row')?.classList).toContain(
      'active',
    );
    expect(document.querySelector('.presence-dot')).toBeNull();
  });

  it('steps with the keyboard and ends on the final clocks, nobody to move', () => {
    const { boardRenders, plies } = playback(0);
    expect(boardRenders.at(-1)).toBe(plies[0]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(boardRenders.at(-1)).toBe(plies[1]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    expect(boardRenders.at(-1)).toBe(plies[2]);
    expect(clockText('top')).toMatch(/^00:56/);
    expect(document.querySelector('.clock-time-row.active')).toBeNull();
  });

  it('offers no rematch, no review link to itself and no invite', () => {
    playback();
    expect(document.querySelector('.room-actions-row, .postgame-actions')).toBeNull();
    const analysis = document.querySelector<HTMLAnchorElement>('[data-replay-analysis]');
    expect(analysis === null || analysis.hidden).toBe(true);
  });
});

describe('room seat names', () => {
  it('names a Three Kingdoms engine seat after its game, with no bot profile on the wire', () => {
    const names = brandSeatDisplayNames(
      { red: 'MistyThreeKingdomsBanqi level 7', black: 'Misty' },
      'three-kingdoms-banqi',
      { black: { handle: 'misty' } },
    );
    expect(names.red).toBe('Misty Three Kingdoms Banqi Level 7');
    // A member who calls themselves Misty keeps the name.
    expect(names.black).toBe('Misty');
  });
});

// #1397: the player's own move drawn at the click, reconciled with the echo.
describe('own move at the click (ownMove instant)', () => {
  const predict = (v: TView, payload: unknown): TView | null => {
    const { from, to } = payload as TMove;
    if (v.squares[from] !== v.perspective) return null;
    const squares: Record<string, TColor> = { ...v.squares, [to]: v.squares[from] };
    delete squares[from];
    return {
      ...v,
      squares,
      moveNumber: v.moveNumber + 1,
      status: { type: 'playing', turn: 'blue' },
    };
  };
  const start = view({ squares: { a1: 'red', h8: 'blue' } });
  const after = view({
    squares: { a2: 'red', h8: 'blue' },
    moveNumber: 2,
    status: { type: 'playing', turn: 'blue' },
  });

  function instant(overrides: Partial<TenantLiveClientConfig<TColor, TView, TMove>> = {}) {
    let ctx: TenantLiveClientContext<TColor, TView> | null = null;
    const animations: Array<TenantPendingAnimation<TColor, TView, TMove> | null> = [];
    const h = createHarness({
      ownMove: {
        mode: 'instant',
        predict,
        moveOf: (payload) => {
          const { from, to } = payload as TMove;
          return { from, to };
        },
      },
      animateBoard: (_refs, _view, take) => {
        animations.push(take());
      },
      setup: (value) => {
        ctx = value;
      },
      ...overrides,
    });
    h.feedHello({ state: start, events: [] });
    animations.length = 0;
    const play = () => {
      const ok = ctx!.send({ type: 'move', from: 'a1', to: 'a2' });
      ctx!.renderAll();
      return ok;
    };
    return { h, ctx: () => ctx!, animations, play };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('draws the move at the click, animates it once, and takes no input until the answer', () => {
    const { h, ctx, animations, play } = instant();
    expect(play()).toBe(true);
    expect(h.sent).toEqual([{ type: 'move', from: 'a1', to: 'a2' }]);
    expect(h.boardRenders.at(-1)?.squares).toEqual({ a2: 'red', h8: 'blue' });
    expect(ctx().displayedView()?.squares).toEqual({ a2: 'red', h8: 'blue' });
    expect(animations.at(-1)).toEqual({
      kind: 'live',
      move: { from: 'a1', to: 'a2' },
      color: 'red',
    });
    expect(ctx().canActNow()).toBe(false);
    // A second move while the first is out is not sent.
    expect(ctx().send({ type: 'move', from: 'a2', to: 'a3' })).toBe(false);
    expect(h.sent).toHaveLength(1);
  });

  it('confirms on the echo without animating the move again', () => {
    const { h, animations, play } = instant();
    play();
    animations.length = 0;
    h.feedEvent({ state: after, event: moveEvent('red', 'a1', 'a2', 1) });
    expect(h.boardRenders.at(-1)).toBe(after);
    expect(animations).toEqual([null]);
    // The opponent's reply still glides.
    const reply = view({ squares: { a2: 'red', h7: 'blue' }, moveNumber: 3 });
    h.feedEvent({ state: reply, event: moveEvent('blue', 'h8', 'h7', 2) });
    expect(animations.at(-1)).toEqual({
      kind: 'live',
      move: { from: 'h8', to: 'h7' },
      color: 'blue',
    });
  });

  it('does not arm the finishing glide for an own move already shown', () => {
    const { h, animations, play } = instant();
    play();
    animations.length = 0;
    const finished = {
      ...after,
      status: { type: 'finished', winner: 'red', reason: 'checkmate' },
    } as unknown as TView;
    h.feedSnapshot({ state: finished, events: [moveEvent('red', 'a1', 'a2', 1)] });
    expect(h.boardRenders.at(-1)).toBe(finished);
    expect(animations.every((each) => each === null)).toBe(true);
  });

  it('puts the server board back on a move-rejected', () => {
    const { h, ctx, play } = instant();
    play();
    h.feedMessage({ type: 'move-rejected', reason: 'illegal' });
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
    expect(ctx().canActNow()).toBe(true);
  });

  it("puts the server board back on the tenant's own refusal", () => {
    const { h, play } = instant({
      ownMove: {
        mode: 'instant',
        predict,
        isRefusal: (message) => message.type === 'test-forbidden',
      },
    });
    play();
    h.feedMessage({ type: 'something-else' });
    expect(h.boardRenders.at(-1)?.squares).toEqual(after.squares);
    h.feedMessage({ type: 'test-forbidden' });
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
  });

  it('puts the server board back after 5 s with no answer', () => {
    vi.useFakeTimers();
    const { h, play } = instant();
    play();
    vi.advanceTimersByTime(OWN_MOVE_TIMEOUT_MS - 1);
    expect(h.boardRenders.at(-1)?.squares).toEqual(after.squares);
    vi.advanceTimersByTime(1);
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
  });

  // #1469: a socket that reads connected but carries no answer is dead; kept
  // on, every later move timed out the same way.
  it('redials the socket once when the move times out, without resending it', () => {
    vi.useFakeTimers();
    const { h, play } = instant();
    play();
    vi.advanceTimersByTime(OWN_MOVE_TIMEOUT_MS - 1);
    expect(h.reconnects()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(h.reconnects()).toBe(1);
    vi.advanceTimersByTime(OWN_MOVE_TIMEOUT_MS * 3);
    expect(h.reconnects()).toBe(1);
    expect(h.sent).toEqual([{ type: 'move', from: 'a1', to: 'a2' }]);
    // The hello on the new socket resyncs the room; the player moves again.
    harnessConnection = 'connected';
    h.feedHello({ state: start, events: [] });
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
    expect(play()).toBe(true);
    expect(h.sent).toHaveLength(2);
  });

  it('does not redial for a game that has ended or a socket already redialing', () => {
    vi.useFakeTimers();
    const ended = instant();
    ended.play();
    ended.h.client.state.view = {
      ...start,
      status: { type: 'finished', winner: 'blue', reason: 'timeout' },
    } as unknown as TView;
    vi.advanceTimersByTime(OWN_MOVE_TIMEOUT_MS);
    expect(ended.h.reconnects()).toBe(0);

    const redialing = instant();
    redialing.play();
    harnessConnection = 'reconnecting';
    vi.advanceTimersByTime(OWN_MOVE_TIMEOUT_MS);
    expect(redialing.h.reconnects()).toBe(0);
  });

  it('puts the server board back when the socket drops', () => {
    const { h, play } = instant();
    play();
    harnessConnection = 'disconnected';
    h.client.renderAll();
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
    harnessConnection = 'connected';
    h.client.renderAll();
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
  });

  it('puts the server board back when the game stops or the server shows another position', () => {
    const stopped = instant();
    stopped.play();
    const aborted = {
      ...start,
      status: { type: 'aborted', reason: 'abandonment' },
    } as unknown as TView;
    stopped.h.feedSnapshot({ state: aborted });
    expect(stopped.h.boardRenders.at(-1)).toBe(aborted);

    const other = instant();
    other.play();
    const resync = view({ squares: { a1: 'red', h6: 'blue' } });
    other.h.feedSnapshot({ state: resync });
    expect(other.h.boardRenders.at(-1)).toBe(resync);
  });

  it('keeps the move shown across a frame that leaves the position unchanged', () => {
    const { h, play } = instant();
    play();
    h.feedSnapshot({ state: { ...start } });
    expect(h.boardRenders.at(-1)?.squares).toEqual(after.squares);
  });

  it('waits for the server when predict has no answer (a flip, a reveal)', () => {
    const { h, ctx, animations } = instant({
      ownMove: { mode: 'instant', predict: () => null },
    });
    expect(ctx().send({ type: 'move', from: 'a1', to: 'a1' })).toBe(true);
    ctx().renderAll();
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
    expect(animations.at(-1)).toBeNull();
    expect(ctx().canActNow()).toBe(true);
  });

  it('a server-decided game never draws the move before the answer', () => {
    const { h, ctx } = instant({
      ownMove: { mode: 'server-decided', reason: 'the server decides what the move reveals' },
    });
    expect(ctx().send({ type: 'move', from: 'a1', to: 'a2' })).toBe(true);
    ctx().renderAll();
    expect(h.boardRenders.at(-1)?.squares).toEqual(start.squares);
    expect(ctx().canActNow()).toBe(true);
  });

  // Rolled-back moves are reported (#1418) with the variant and a reason
  // code, never the move itself or the board.
  describe('reports', () => {
    const capture = vi.fn();
    const named = (name: string) =>
      (capture.mock.calls as Array<[string, Record<string, unknown>]>)
        .filter(([n]) => n === name)
        .map(([, props]) => props);

    beforeEach(() => {
      capture.mockReset();
      setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
    });

    function noMoveOrBoard(): void {
      const sent = JSON.stringify(capture.mock.calls);
      expect(sent).not.toContain('a1');
      expect(sent).not.toContain('a2');
      expect(sent).not.toContain('squares');
    }

    it('a move the server rejects, with its reason code', () => {
      const { h, play } = instant();
      play();
      h.feedMessage({ type: 'move-rejected', reason: 'game-over' });
      expect(named('move_rejected')).toEqual([
        expect.objectContaining({ gameSpecId: 'testline', reason: 'game-over', rolledBack: true }),
      ]);
      noMoveOrBoard();
    });

    it("the tenant's own refusal, by its message type", () => {
      const { h, play } = instant({
        ownMove: { mode: 'instant', predict, isRefusal: (m) => m.type === 'test-forbidden' },
      });
      play();
      h.feedMessage({ type: 'test-forbidden', from: 'a1' });
      expect(named('move_rejected')).toEqual([
        expect.objectContaining({ gameSpecId: 'testline', reason: 'test-forbidden' }),
      ]);
      noMoveOrBoard();
    });

    it('a free-text rejection reason as unknown', () => {
      const { h, play } = instant();
      play();
      h.feedMessage({ type: 'move-rejected', reason: 'cannot move a1 to a2 now' });
      expect(named('move_rejected')).toEqual([expect.objectContaining({ reason: 'unknown' })]);
      noMoveOrBoard();
    });

    it('a move rolled back after 5 s with no answer', () => {
      vi.useFakeTimers();
      const { play } = instant();
      play();
      vi.advanceTimersByTime(OWN_MOVE_TIMEOUT_MS);
      expect(named('move_timed_out')).toEqual([
        expect.objectContaining({
          gameSpecId: 'testline',
          timeoutMs: OWN_MOVE_TIMEOUT_MS,
          connection: 'connected',
          forcedReconnect: true,
        }),
      ]);
      noMoveOrBoard();
    });

    it('nothing for a move the server accepts', () => {
      vi.useFakeTimers();
      const { h, play } = instant();
      play();
      h.feedEvent({ state: after, event: moveEvent('red', 'a1', 'a2', 1) });
      vi.advanceTimersByTime(OWN_MOVE_TIMEOUT_MS * 2);
      expect(named('move_timed_out')).toEqual([]);
      expect(named('move_rejected')).toEqual([]);
    });
  });
});
