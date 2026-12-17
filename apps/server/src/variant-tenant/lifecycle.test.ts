import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';
import {
  type Color,
  correspondenceTimeControl,
  DAY_MS,
  type RoomTimeControl,
  type XmjTile,
  xmjOrderedTiles,
} from '@mistboard/game';
import { type DarkChessTenantEvent, darkChessTenant } from '../dark-chess-tenant.js';
import {
  ABORT_WINDOW_MS,
  FRIEND_FIRST_MOVE_SILENT_WINDOW_MS,
  JOIN_WINDOW_MS,
  LOBBY_NO_SHOW_ABORT_MS,
  PVE_ABORT_WINDOW_MS,
  PVP_DISCONNECT_FORFEIT_ENABLED,
} from '../lifecycle-windows.js';
import { hashSeatToken } from '../server-seat-session.js';
import { type XmjEvent, xiangqiMahjongTenant as xmjTenant } from '../xiangqi-mahjong-tenant.js';
import { appendTenantEvent } from './events.js';
import {
  clearTenantRuntimeTimers,
  scheduleTenantLifecycleTimers,
  type TenantLifecycleClient,
  tenantAbortAnchorAt,
  tenantFirstMoveWindowMs,
  tenantForfeitingSeat,
} from './lifecycle.js';
import {
  appendTenantRuntimeEvent,
  createTenantClock,
  createTenantRuntimeRoomFromEvents,
  expireTenantClock,
  tenantPauseEventFor,
  tenantResumeEventFor,
} from './runtime.js';
import { createTenantWsRuntime } from './ws.js';

// Lifecycle behavior under the days-per-move clock policy, pinned through the
// dark-chess tenant (the correspondence launch tenant). The live policy's
// behavior is pinned by the per-variant lifecycle suites (DMX et al.).

const CORRESPONDENCE_TC = correspondenceTimeControl(3);
const LIVE_TC: RoomTimeControl = { initialMs: 180_000, incrementMs: 2_000 };

function roomEvents(roomId: string, timeControl: RoomTimeControl): DarkChessTenantEvent[] {
  return [
    { type: 'room-created', at: 1_000, roomId, gameSpecId: 'dark-chess', timeControl },
    {
      type: 'clock-started',
      at: 1_000,
      roomId,
      clock: {
        activeColor: null,
        incrementMs: timeControl.incrementMs,
        initialMs: timeControl.initialMs,
        remainingMs: { black: timeControl.initialMs, white: timeControl.initialMs },
        runningSince: null,
      },
    },
    { type: 'seat-assigned', at: 2_000, roomId, clientId: 'white-client', seat: 'white' },
    { type: 'seat-assigned', at: 5_000, roomId, clientId: 'black-client', seat: 'black' },
  ];
}

function firstMoves(roomId: string): DarkChessTenantEvent[] {
  return [
    { type: 'move-played', at: 10_000, roomId, color: 'white', move: { from: 'e2', to: 'e4' } },
    { type: 'move-played', at: 20_000, roomId, color: 'black', move: { from: 'e7', to: 'e5' } },
  ];
}

// Lifecycle rooms carry player-seated clients (the ws host's shape); re-type
// the hydrated room's empty client set accordingly.
function hydrate(events: DarkChessTenantEvent[]) {
  const hydrated = createTenantRuntimeRoomFromEvents(darkChessTenant, events);
  assert.ok(hydrated.ok, 'fixture event log must hydrate');
  return { ...hydrated.room, clients: new Set<TenantLifecycleClient<Color>>() };
}

function lifecycleContext() {
  return {
    appendEvent: async () => {
      throw new Error('no lifecycle event expected in this test');
    },
    broadcastEventAppended: () => {},
    now: () => 1_000_000,
  };
}

test('days-per-move pregame abort window is the allowance anchored to the seat fill', () => {
  const room = hydrate(roomEvents('dchx_corr_abort', CORRESPONDENCE_TC));
  const ctx = lifecycleContext();

  scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);

  assert.equal(room.abortPhase, 'white-1');
  // Anchored to the seat fill that seated the room (5_000), not ctx.now() — a restart
  // re-derives the same deadline instead of extending the window.
  assert.equal(room.abortDeadline, 5_000 + 3 * DAY_MS);
  assert.equal(room.abortTimer, null);
  assert.equal(room.clockTimer, null);
  clearTenantRuntimeTimers(room);
});

test('days-per-move second-mover abort window anchors to the first move', () => {
  const events = roomEvents('dchx_corr_abort2', CORRESPONDENCE_TC);
  events.push({
    type: 'move-played',
    at: 10_000,
    roomId: 'dchx_corr_abort2',
    color: 'white',
    move: { from: 'e2', to: 'e4' },
  });
  const room = hydrate(events);
  const ctx = lifecycleContext();

  scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);

  assert.equal(room.abortPhase, 'black-1');
  assert.equal(room.abortDeadline, 10_000 + 3 * DAY_MS);
  assert.equal(room.abortTimer, null);
  assert.equal(tenantAbortAnchorAt(darkChessTenant, room, 'black-1'), 10_000);
  clearTenantRuntimeTimers(room);
});

test('a reconnect before the first move does not extend the correspondence abort window', () => {
  const roomId = 'dchx_corr_reconnect';
  const room = hydrate([
    ...roomEvents(roomId, CORRESPONDENCE_TC),
    { type: 'seat-assigned', at: 40_000, roomId, clientId: 'white-client', seat: 'white' },
  ]);
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, lifecycleContext());
    assert.equal(room.abortPhase, 'white-1');
    assert.equal(room.abortDeadline, 5_000 + 3 * DAY_MS);
    assert.equal(tenantAbortAnchorAt(darkChessTenant, room, 'white-1'), 5_000);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a reconnect before the first move does not extend the live abort window', () => {
  const roomId = 'dchx_live_reconnect';
  const room = hydrate(roomEvents(roomId, LIVE_TC));
  let now = 1_000_000;
  const ctx = { ...lifecycleContext(), now: () => now };
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);
    assert.equal(room.abortPhase, 'white-1');
    assert.equal(room.abortDeadline, 1_000_000 + ABORT_WINDOW_MS);
    // White reconnects 20 s in: ws.ts appends seat-assigned, then reschedules.
    now = 1_020_000;
    assert.notEqual(
      appendTenantRuntimeEvent(darkChessTenant, room, {
        type: 'seat-assigned',
        at: now,
        roomId,
        clientId: 'white-client',
        seat: 'white',
      }),
      -1,
    );
    scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);
    assert.equal(room.abortPhase, 'white-1');
    assert.equal(room.abortDeadline, 1_000_000 + ABORT_WINDOW_MS);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('days-per-move arms no clock timer and never forfeits a disconnected seat', () => {
  const roomId = 'dchx_corr_midgame';
  const room = hydrate([...roomEvents(roomId, CORRESPONDENCE_TC), ...firstMoves(roomId)]);
  // Mid-game with only white connected — a live room would arm the
  // disconnect-forfeit window against black here.
  room.clients = new Set([{ seat: 'white', displaced: false }]);
  const ctx = lifecycleContext();

  scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);

  assert.equal(room.projection.clock?.activeColor, 'white');
  assert.equal(room.clockTimer, null);
  assert.equal(room.forfeitSeat, null);
  assert.equal(room.forfeitDeadline, null);
  assert.equal(room.forfeitTimer, null);
  clearTenantRuntimeTimers(room);
});

test('the live policy on the same log arms the clock timer', () => {
  const roomId = 'dchx_live_midgame';
  const room = hydrate([...roomEvents(roomId, LIVE_TC), ...firstMoves(roomId)]);
  room.clients = new Set([{ seat: 'white', displaced: false }]);
  const ctx = lifecycleContext();

  scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);

  assert.notEqual(room.clockTimer, null);
  clearTenantRuntimeTimers(room);
});

test('a PvP tenant room arms no forfeit while the PvP policy is off (#436)', () => {
  const roomId = 'dchx_pvp_leaver';
  const room = hydrate([...roomEvents(roomId, LIVE_TC), ...firstMoves(roomId)]);
  // Mid-game, black's socket gone, white still there: the shape the 30 s window
  // was written for. Off by policy until a waiting player says the wait is the
  // problem; the clock timer below is what ends this game instead.
  room.clients = new Set([{ seat: 'white', displaced: false }]);
  const ctx = lifecycleContext();

  scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);

  assert.equal(PVP_DISCONNECT_FORFEIT_ENABLED, false, 'policy under test');
  assert.equal(tenantForfeitingSeat(darkChessTenant, room), null);
  assert.equal(room.forfeitSeat, null);
  assert.equal(room.forfeitDeadline, null);
  assert.equal(room.forfeitTimer, null);
  assert.notEqual(room.clockTimer, null, 'the clock is the reaper now');
  clearTenantRuntimeTimers(room);
});

test('a PvE tenant room never arms the disconnect forfeit (#436)', () => {
  // Same log, same absent seat as the live-policy test above, but white's seat
  // holds the engine client. Nobody is waiting, so nothing is forfeited; the
  // human's clock still runs and flags if they never come back.
  const roomId = 'dchx_pve_midgame';
  const room = hydrate([...roomEvents(roomId, LIVE_TC), ...firstMoves(roomId)]);
  room.clients = new Set([]); // the human (black) is gone; white is the engine
  const ctx = lifecycleContext();
  const pveTenant = {
    ...darkChessTenant,
    engine: { isEngineClientId: (clientId: string | undefined) => clientId === 'white-client' },
  };

  scheduleTenantLifecycleTimers(pveTenant, room, ctx);

  assert.notEqual(room.clockTimer, null, 'the clock still runs, so a leaver flags');
  assert.equal(room.forfeitSeat, null);
  assert.equal(room.forfeitDeadline, null);
  assert.equal(room.forfeitTimer, null);
  clearTenantRuntimeTimers(room);
});

test('replay applies the days-per-move reset through the tenant projection', () => {
  const roomId = 'dchx_corr_reset';
  const sixHoursLater = 20_000 + DAY_MS / 4;
  const room = hydrate([
    ...roomEvents(roomId, CORRESPONDENCE_TC),
    ...firstMoves(roomId),
    {
      type: 'move-played',
      at: sixHoursLater,
      roomId,
      color: 'white',
      move: { from: 'd2', to: 'd4' },
    },
  ]);

  // White spent six hours on the move; the allowance resets to the full
  // three days instead of banking the remainder.
  assert.equal(room.projection.clock?.remainingMs.white, 3 * DAY_MS);
  assert.equal(room.projection.clock?.activeColor, 'black');
  assert.equal(room.projection.clock?.runningSince, sixHoursLater);
});

// ── Lobby no-show (prod, 2026-10-02) ──────────────────────────────────────
//
// A lobby match creates a room exactly like an invite link, so a seeker whose
// tab had died left the joiner alone in it. The 'unjoined' phase never aborts
// while someone sits in the room (right for an invite: waiting for a friend is
// normal), so the joiner waited forever under a "copy the invite link" prompt.
// A lobby room has nobody to invite: both players were already waiting, so an
// opponent who has not connected within LOBBY_NO_SHOW_ABORT_MS is not coming.

function lobbyRoomEvents(roomId: string, options: { lobby: boolean }): DarkChessTenantEvent[] {
  const [created, ...rest] = roomEvents(roomId, LIVE_TC);
  return [
    { ...created!, ...(options.lobby ? { lobbyMatch: true } : {}) } as DarkChessTenantEvent,
    ...rest.slice(0, 2), // clock-started + white seated; black never arrives
  ];
}

test('a lobby room whose opponent never connects aborts 30 s after creation', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = hydrate(lobbyRoomEvents('dchx_lobby_no_show', { lobby: true }));
  room.clients.add({ displaced: false, seat: 'white' });
  const appended: { type: string; reason?: string }[] = [];
  const created = 1_000;
  const scheduledAt = created + 5_000; // the seeker connects 5 s after the match
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, {
      appendEvent: async (_room, event) => {
        appended.push(event);
        return 0;
      },
      broadcastEventAppended: () => {},
      now: () => scheduledAt,
    });
    assert.equal(LOBBY_NO_SHOW_ABORT_MS, 30_000);
    assert.equal(room.abortDeadline, created + LOBBY_NO_SHOW_ABORT_MS, 'anchored to creation');
    assert.equal(room.abortPhase, 'unjoined');
    t.mock.timers.tick(created + LOBBY_NO_SHOW_ABORT_MS - scheduledAt - 1);
    assert.equal(appended.length, 0, 'not before the window closes');
    t.mock.timers.tick(100);
    assert.equal(appended.length, 1);
    assert.equal(appended[0]?.type, 'game-aborted');
    assert.equal(appended[0]?.reason, 'pregame-timeout');
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('an invite room in the same state keeps waiting with no abort armed', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = hydrate(lobbyRoomEvents('dchx_invite_waiting', { lobby: false }));
  room.clients.add({ displaced: false, seat: 'white' });
  const appended: { type: string; reason?: string }[] = [];
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, {
      appendEvent: async (_room, event) => {
        appended.push(event);
        return 0;
      },
      broadcastEventAppended: () => {},
      now: () => 6_000,
    });
    assert.equal(room.abortDeadline, null, 'a friend link waits for the friend');
    assert.equal(room.abortTimer, null);
    t.mock.timers.tick(JOIN_WINDOW_MS * 2);
    assert.equal(appended.length, 0);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a lobby room nobody connected to also closes at the no-show window', () => {
  const room = hydrate(lobbyRoomEvents('dchx_lobby_empty', { lobby: true }));
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, lifecycleContext());
    assert.equal(room.abortPhase, 'unjoined');
    assert.equal(room.abortDeadline, 1_000 + LOBBY_NO_SHOW_ABORT_MS);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a lobby room with both seats filled uses the ordinary first-move window', () => {
  const [created, ...rest] = roomEvents('dchx_lobby_full', LIVE_TC);
  const room = hydrate([{ ...created!, lobbyMatch: true } as DarkChessTenantEvent, ...rest]);
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, lifecycleContext());
    assert.equal(room.abortPhase, 'white-1');
    assert.equal(room.abortDeadline, 1_000_000 + ABORT_WINDOW_MS);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

// ── Friend-link rooms: no first-move countdown (#1436) ─────────────────────
//
// Two friends who just sat down are not a no-show. A friend-link room's first
// moves get a long window with no visible deadline; running out still aborts.

function pairedRoomEvents(roomId: string, pairing: 'friend-link' | 'lobby') {
  const [created, ...rest] = roomEvents(roomId, LIVE_TC);
  return [
    {
      ...created!,
      pairing,
      ...(pairing === 'lobby' ? { lobbyMatch: true } : {}),
    } as DarkChessTenantEvent,
    ...rest,
  ];
}

test('a seated friend-link room shows no countdown and is not aborted at 30 s', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = hydrate(pairedRoomEvents('dchx_friend_seated', 'friend-link'));
  const { appended, ctx } = abortRecorder(1_000_000);
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);
    assert.equal(room.abortPhase, 'white-1');
    assert.equal(room.abortDeadline, null, 'no deadline reaches the client');
    assert.equal(room.silentAbortDeadline, 1_000_000 + FRIEND_FIRST_MOVE_SILENT_WINDOW_MS);
    // A reconnect re-runs the scheduler: it must not extend the window.
    scheduleTenantLifecycleTimers(darkChessTenant, room, abortRecorder(1_060_000).ctx);
    assert.equal(room.silentAbortDeadline, 1_000_000 + FRIEND_FIRST_MOVE_SILENT_WINDOW_MS);
    t.mock.timers.tick(ABORT_WINDOW_MS * 4);
    assert.equal(appended.length, 0, 'the 30 s first-move abort does not run');
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a seated friend-link room where nobody moves is aborted silently, never forfeited', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = hydrate(pairedRoomEvents('dchx_friend_never_moves', 'friend-link'));
  const appended: { type: string; reason?: string }[] = [];
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, {
      appendEvent: async (_room, event) => {
        appended.push(event);
        return 0;
      },
      broadcastEventAppended: () => {},
      now: () => 0,
    });
    assert.equal(FRIEND_FIRST_MOVE_SILENT_WINDOW_MS, 5 * 60_000);
    assert.equal(JOIN_WINDOW_MS, 15 * 60_000, 'an unjoined link keeps its own 15 minutes');
    t.mock.timers.tick(FRIEND_FIRST_MOVE_SILENT_WINDOW_MS - 1_000);
    assert.equal(appended.length, 0);
    t.mock.timers.tick(1_100);
    assert.equal(appended.length, 1);
    assert.equal(appended[0]?.type, 'game-aborted');
    assert.equal(appended[0]?.reason, 'pregame-timeout');
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a lobby-paired room with both seats keeps the visible 30 s first-move abort', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = hydrate(pairedRoomEvents('dchx_lobby_paired_seated', 'lobby'));
  const { appended, ctx } = abortRecorder(1_000_000);
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);
    assert.equal(room.abortDeadline, 1_000_000 + ABORT_WINDOW_MS);
    assert.equal(room.silentAbortDeadline ?? null, null);
    t.mock.timers.tick(ABORT_WINDOW_MS + 100);
    assert.equal(appended.length, 1);
    assert.equal(appended[0]?.type, 'game-aborted');
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a friend-link room still waiting for the friend keeps the 15 minute join window', () => {
  const [created, clockStarted, white] = pairedRoomEvents('dchx_friend_unjoined', 'friend-link');
  const room = hydrate([created!, clockStarted!, white!]);
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, lifecycleContext());
    assert.equal(room.abortPhase, 'unjoined');
    assert.equal(room.abortDeadline, 1_000_000 + JOIN_WINDOW_MS);
    assert.equal(room.silentAbortDeadline ?? null, null);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

// ── First-move window against a bot (#668) ────────────────────────────────
//
// The 30 s window cancelled 43% of xiangqi bot games. A human owing their first
// move against a bot now gets PVE_ABORT_WINDOW_MS; running out still aborts
// (pregame-timeout), never a loss. PvP and the bot's own move keep 30 s.

function abortRecorder(now: number) {
  const appended: { type: string; reason?: string }[] = [];
  return {
    appended,
    ctx: {
      appendEvent: async (_room: unknown, event: { type: string; reason?: string }) => {
        appended.push(event);
        return 0;
      },
      broadcastEventAppended: () => {},
      now: () => now,
    },
  };
}

const engineSeatedAs = (clientId: string) => ({
  ...darkChessTenant,
  engine: { isEngineClientId: (id: string | undefined) => id === clientId },
});

test('a bot room is still open 30 s after the human owes the first move, and aborts at five minutes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // White is the human and owes move 1; black is the bot.
  const tenant = engineSeatedAs('black-client');
  const room = hydrate(roomEvents('dchx_pve_first_move', LIVE_TC));
  const { appended, ctx } = abortRecorder(1_000_000);
  try {
    scheduleTenantLifecycleTimers(tenant, room, ctx);
    assert.equal(PVE_ABORT_WINDOW_MS, 5 * 60_000);
    assert.equal(room.abortPhase, 'white-1');
    assert.equal(room.abortDeadline, 1_000_000 + PVE_ABORT_WINDOW_MS);
    t.mock.timers.tick(ABORT_WINDOW_MS + 1_000);
    assert.equal(appended.length, 0, 'the 30 s window no longer cancels a bot game');
    t.mock.timers.tick(PVE_ABORT_WINDOW_MS - ABORT_WINDOW_MS - 2_000);
    assert.equal(appended.length, 0, 'not before five minutes');
    t.mock.timers.tick(1_100);
    assert.equal(appended.length, 1);
    assert.equal(appended[0]?.type, 'game-aborted');
    assert.equal(appended[0]?.reason, 'pregame-timeout');
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a PvP room on the same log still aborts at 30 s', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = hydrate(roomEvents('dchx_pvp_first_move', LIVE_TC));
  const { appended, ctx } = abortRecorder(1_000_000);
  try {
    scheduleTenantLifecycleTimers(darkChessTenant, room, ctx);
    assert.equal(room.abortDeadline, 1_000_000 + ABORT_WINDOW_MS);
    t.mock.timers.tick(ABORT_WINDOW_MS + 100);
    assert.equal(appended.length, 1);
    assert.equal(appended[0]?.type, 'game-aborted');
    assert.equal(appended[0]?.reason, 'pregame-timeout');
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test("the bot's own first move keeps the 30 s window", () => {
  // White is the bot and owes move 1.
  const tenant = engineSeatedAs('white-client');
  const room = hydrate(roomEvents('dchx_pve_bot_owes', LIVE_TC));
  try {
    scheduleTenantLifecycleTimers(tenant, room, lifecycleContext());
    assert.equal(room.abortPhase, 'white-1');
    assert.equal(room.abortDeadline, 1_000_000 + ABORT_WINDOW_MS);
    assert.equal(tenantFirstMoveWindowMs(tenant, room), ABORT_WINDOW_MS);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test("the human's second-phase window against a bot is long too while the clock is frozen", () => {
  // Bot white has moved; human black owes move 1. Dark chess arms the clock
  // only after both first moves, so it is still frozen here.
  const roomId = 'dchx_pve_black_owes';
  const tenant = engineSeatedAs('white-client');
  const room = hydrate([...roomEvents(roomId, LIVE_TC), firstMoves(roomId)[0]!]);
  try {
    scheduleTenantLifecycleTimers(tenant, room, lifecycleContext());
    assert.equal(room.abortPhase, 'black-1');
    assert.equal(room.projection.clock?.activeColor, null);
    assert.equal(room.abortDeadline, 1_000_000 + PVE_ABORT_WINDOW_MS);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('Xiangqi Mahjong: long window on the clock-free first action, 30 s once its clock runs', () => {
  // XMJ arms its clock on the first action, so the second seat's pregame
  // window runs beside a live clock; a long window there could outlast it.
  const roomId = 'xmj_pve_first_move';
  const tenant = {
    ...xmjTenant,
    engine: { ...xmjTenant.engine!, isEngineClientId: (id?: string) => id === 'west-client' },
  };
  const base = [
    {
      type: 'room-created',
      at: 1_000,
      roomId,
      gameSpecId: 'xiangqi-mahjong',
      setup: { walls: [xmjOrderedTiles(), xmjOrderedTiles()], firstDealer: 'east', taiTable: 3 },
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    },
    {
      type: 'clock-started',
      at: 1_000,
      roomId,
      clock: createTenantClock(xmjTenant, 180_000, 2_000),
    },
    { type: 'seat-assigned', at: 2_000, roomId, clientId: 'east-client', seat: 'east' },
    { type: 'seat-assigned', at: 3_000, roomId, clientId: 'west-client', seat: 'west' },
  ] as XmjEvent[];
  const first = createTenantRuntimeRoomFromEvents(xmjTenant, base);
  assert.ok(first.ok);
  const firstRoom = { ...first.room, clients: new Set<TenantLifecycleClient<string>>() };
  try {
    assert.equal(firstRoom.projection.state.status.type, 'playing');
    assert.equal((firstRoom.projection.state.status as { turn?: string }).turn, 'east');
    assert.equal(tenantFirstMoveWindowMs(tenant, firstRoom), PVE_ABORT_WINDOW_MS);
    // The human swaps roles with the bot: with the bot owing, 30 s.
    const botEast = {
      ...xmjTenant,
      engine: { ...xmjTenant.engine!, isEngineClientId: (id?: string) => id === 'east-client' },
    };
    assert.equal(tenantFirstMoveWindowMs(botEast, firstRoom), ABORT_WINDOW_MS);
    // Once a running clock covers the phase, the human keeps 30 s.
    const running = {
      ...firstRoom,
      projection: {
        ...firstRoom.projection,
        clock: { ...firstRoom.projection.clock!, activeColor: 'east', runningSince: 4_000 },
      },
    } as typeof firstRoom;
    assert.equal(tenantFirstMoveWindowMs(tenant, running), ABORT_WINDOW_MS);
  } finally {
    clearTenantRuntimeTimers(firstRoom);
  }
});

function declaredWinningDraw() {
  const roomId = 'xmj_clock_expiry';
  const front: XmjTile[] = ['rK', 'rA', 'rE', 'rP', 'bH', 'bK', 'bA', 'bE', 'bR', 'bP', 'rP'];
  const rest = xmjOrderedTiles();
  for (const tile of front) rest.splice(rest.indexOf(tile), 1);
  const wall = [...front, ...rest];
  const hydrated = createTenantRuntimeRoomFromEvents(xmjTenant, [
    {
      type: 'room-created',
      at: 1_000,
      roomId,
      gameSpecId: 'xiangqi-mahjong',
      setup: { walls: [wall, wall], firstDealer: 'east', taiTable: 3 },
      timeControl: { initialMs: 10_000, incrementMs: 1_000 },
    },
    {
      type: 'clock-started',
      at: 1_000,
      roomId,
      clock: createTenantClock(xmjTenant, 10_000, 1_000),
    },
    { type: 'seat-assigned', at: 2_000, roomId, clientId: 'east-client', seat: 'east' },
    { type: 'seat-assigned', at: 3_000, roomId, clientId: 'west-client', seat: 'west' },
    ...[
      { by: 'east', at: 4_000, action: 'declare-ready', tile: 'bH' },
      { by: 'west', at: 6_000, action: 'pass' },
      { by: 'west', at: 7_000, action: 'discard', tile: 'bR' },
      // East's clock starts at the end of the claim pause on bR, 8_500 (#1370).
      { by: 'east', at: 9_000, action: 'pass' },
    ].map((move) => ({ type: 'move-played', at: move.at, roomId, color: move.by, move })),
  ] as XmjEvent[]);
  assert.ok(hydrated.ok);
  assert.equal(
    xmjTenant.rules.pendingAction?.(hydrated.room.projection.state),
    null,
    'winning draw waits for a real clock',
  );
  return hydrated.room;
}

test('a real live clock discards an unanswered declared win once, broadcasts and replays it', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const room = declaredWinningDraw();
  const broadcasts: XmjEvent[] = [];
  const ctx = {
    appendEvent: (r: typeof room, event: XmjEvent) =>
      appendTenantEvent(xmjTenant, r, event, {
        scheduleLifecycleTimers: (r) => scheduleTenantLifecycleTimers(xmjTenant, r, ctx),
      }),
    broadcastEventAppended: (_r: typeof room, event: XmjEvent) => {
      broadcasts.push(event);
    },
  };
  try {
    scheduleTenantLifecycleTimers(xmjTenant, room, ctx);
    assert.ok(room.clockTimer);
    assert.equal(room.actionTimer, null);
    t.mock.timers.tick(9_524);
    assert.equal(room.events.length, 8);
    t.mock.timers.tick(1);
    await room.pendingWrites;
    await Promise.resolve();
    assert.equal(room.projection.state.status.type, 'playing');
    assert.deepEqual(room.events.at(-1), {
      type: 'move-played',
      at: 19_525,
      roomId: room.id,
      color: 'east',
      move: { by: 'east', at: 19_525, action: 'discard', tile: 'rP' },
    });
    assert.equal(room.projection.clock?.activeColor, 'west');
    assert.equal(room.projection.clock?.remainingMs.east, 1_000);
    assert.deepEqual(broadcasts, [room.events.at(-1)]);
    t.mock.timers.tick(500);
    await room.pendingWrites;
    assert.equal(room.events.length, 9, 'no immediate expiry loop');
    const restored = createTenantRuntimeRoomFromEvents(
      xmjTenant,
      JSON.parse(JSON.stringify(room.events)),
    );
    assert.ok(restored.ok);
    assert.deepEqual(restored.room.projection, room.projection);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('a pause queued ahead of expiry wins; restart resumes the remaining time before discarding', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const room = declaredWinningDraw();
  const pause = tenantPauseEventFor(room.projection, 10_000, 'shutdown');
  assert.ok(pause);
  const pausing = appendTenantEvent(xmjTenant, room, pause);
  const expiring = appendTenantEvent(xmjTenant, room, {
    type: 'clock-expired',
    at: 19_525,
    roomId: room.id,
    color: 'east',
    clock: expireTenantClock(room.projection.clock, 19_525, 'east')!,
  });
  await pausing;
  assert.equal(await expiring, -1);
  const hydrated = createTenantRuntimeRoomFromEvents(
    xmjTenant,
    JSON.parse(JSON.stringify(room.events)),
  );
  assert.ok(hydrated.ok);
  const restored = hydrated.room;
  assert.equal(restored.projection.clock?.remainingMs.east, 9_500);
  const resume = tenantResumeEventFor(restored.projection, 50_000, 'players-returned');
  assert.ok(resume);
  await appendTenantEvent(xmjTenant, restored, resume);
  t.mock.timers.setTime(50_000);
  const ctx = {
    appendEvent: (r: typeof restored, event: XmjEvent) => appendTenantEvent(xmjTenant, r, event),
    broadcastEventAppended: () => {},
  };
  try {
    scheduleTenantLifecycleTimers(xmjTenant, restored, ctx);
    t.mock.timers.tick(9_524);
    assert.equal(restored.events.at(-1)?.type, 'clock-resumed');
    t.mock.timers.tick(1);
    await restored.pendingWrites;
    assert.equal(restored.events.at(-1)?.type, 'move-played');
    assert.equal(restored.projection.state.status.type, 'playing');
  } finally {
    clearTenantRuntimeTimers(restored);
  }
});

test('a competing self-draw wins ahead of the live expiry callback', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const room = declaredWinningDraw();
  const ctx = {
    appendEvent: (r: typeof room, event: XmjEvent) => appendTenantEvent(xmjTenant, r, event),
    broadcastEventAppended: () => {},
  };
  try {
    scheduleTenantLifecycleTimers(xmjTenant, room, ctx);
    const win = ctx.appendEvent(room, {
      type: 'move-played',
      at: 19_500,
      roomId: room.id,
      color: 'east',
      move: { by: 'east', at: 19_500, action: 'self-draw' },
    });
    t.mock.timers.tick(9_525);
    await win;
    await room.pendingWrites;
    assert.equal(room.events.length, 9);
    assert.equal(room.projection.state.match.between, true);
    const last = room.events.at(-1);
    assert.ok(last?.type === 'move-played' && last.move.action === 'self-draw');
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('table 2, undeclared draws, and claim phases retain real clock forfeits', async () => {
  for (const phase of ['table-2', 'undeclared', 'claim'] as const) {
    const declared = declaredWinningDraw();
    const events = declared.events.map((event): XmjEvent => {
      if (phase === 'table-2' && event.type === 'room-created') {
        return { ...event, setup: { ...(event.setup as object), taiTable: 2 } };
      }
      if (
        phase !== 'claim' &&
        event.type === 'move-played' &&
        event.move.action === 'declare-ready'
      ) {
        return { ...event, move: { ...event.move, action: 'discard' } };
      }
      return event;
    });
    const hydrated = createTenantRuntimeRoomFromEvents(xmjTenant, events);
    assert.ok(hydrated.ok);
    const room = hydrated.room;
    if (phase === 'claim') {
      await appendTenantEvent(xmjTenant, room, {
        type: 'move-played',
        at: 10_000,
        roomId: room.id,
        color: 'east',
        move: { by: 'east', at: 10_000, action: 'discard', tile: 'rP' },
      });
    }
    const clock = room.projection.clock!;
    const color = clock.activeColor!;
    const at = clock.runningSince! + clock.remainingMs[color];
    const event: XmjEvent = {
      type: 'clock-expired',
      at,
      roomId: room.id,
      color,
      clock: expireTenantClock(clock, at, color)!,
    };
    const first = appendTenantEvent(xmjTenant, room, event);
    const duplicate = appendTenantEvent(xmjTenant, room, event);
    assert.notEqual(await first, -1);
    assert.equal(await duplicate, -1);
    assert.equal(room.events.at(-1)?.type, 'clock-expired');
    assert.equal(room.projection.state.status.type, 'finished', phase);
  }
});

test('a move sent after a declared seat flags broadcasts the discard the writer stored', async (t) => {
  // The move handler ends a flagged turn itself when the move beats the clock
  // timer. The writer may store a discard in place of the clock-expired it was
  // asked for, so the frame must carry the stored event, never the request.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 19_600 });
  const room = declaredWinningDraw();
  const ws = createTenantWsRuntime(xmjTenant);
  const live = room as unknown as Parameters<typeof ws.handleConnection>[3];
  const issuedAt = new Date(0);
  room.seatTokens.east = {
    clientId: 'east-client',
    seat: 'east',
    tokenHash: hashSeatToken('east-token'),
    userId: null,
    userHandle: null,
    userDisplayName: null,
    issuedAt,
    lastSeenAt: issuedAt,
    revokedAt: null,
  };
  const sent: {
    type?: string;
    event?: { type?: string; move?: { action?: string } };
    events?: { type?: string; move?: { action?: string } }[];
  }[] = [];
  let onMessage: ((data: unknown) => Promise<void> | void) | undefined;
  const socket = {
    send: (data: string) => sent.push(JSON.parse(data)),
    close: () => {},
    on(event: string, cb: (data: unknown) => Promise<void> | void) {
      if (event === 'message') onMessage = cb;
      return this;
    },
  };
  try {
    await ws.handleConnection(
      { wsMessageLimit: 100, wsMessageWindowMs: 1_000 },
      socket as never,
      {
        url: '/?client=east-client',
        headers: { host: 'localhost', 'sec-websocket-protocol': 'mistboard-seat.east-token' },
      } as IncomingMessage,
      live,
    );
    const before = room.events.length;
    sent.length = 0;
    await onMessage?.(Buffer.from(JSON.stringify({ type: 'move', action: 'self-draw' })));
    await room.pendingWrites;
    for (let i = 0; i < 20 && !sent.some((f) => f.type === 'snapshot'); i += 1) {
      await Promise.resolve();
    }

    assert.equal(room.events.length, before + 1);
    const stored = room.events.at(-1);
    assert.ok(stored?.type === 'move-played' && stored.move.action === 'discard');
    // XMJ releases the held prefix in a full snapshot. Verify both the cue
    // and the released log carry the stored discard, never clock-expired.
    const frames = sent.filter((frame) => frame.type === 'snapshot');
    assert.equal(frames.length, 1);
    assert.equal(frames[0].event?.type, 'move-played');
    assert.equal(frames[0].event?.move?.action, 'discard');
    assert.equal(frames[0].events?.at(-1)?.move?.action, 'discard');
  } finally {
    clearTenantRuntimeTimers(room);
    for (const client of live.clients) live.clients.delete(client);
  }
});
