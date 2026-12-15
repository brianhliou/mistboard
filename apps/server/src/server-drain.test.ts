import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { createClock, type GameEvent, replayGameEvents } from '@mistboard/game';
import type { WebSocket } from 'ws';
import type { RoomManagerContext } from './room-manager.js';
import { createDrainController, RESUME_NOTICE_SLACK_MS } from './server-drain.js';
import { pauseActiveRoomsOnShutdown } from './server-lifecycle.js';
import type { Room } from './server-types.js';
import { clientFixture, gameProjectionFixture, roomFixture } from './test-builders.js';
import { registerVariantTenant } from './variant-tenant/registry.js';

type ResponseCapture = {
  body: string;
  headers: Record<string, string>;
  status: number | null;
};

type RequestOptions = {
  body?: object;
  headers?: IncomingMessage['headers'];
  method?: string;
  remoteAddress?: string;
};

let drainTestTenantActiveGames = 0;

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    headers: {},
    status: null as number | null,
    writeHead(status: number, headers?: Record<string, string>) {
      capture.status = status;
      capture.headers = headers ?? {};
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as ServerResponse & ResponseCapture;
}

function request({
  body = {},
  headers = {},
  method = 'POST',
  remoteAddress = '127.0.0.1',
}: RequestOptions = {}): IncomingMessage {
  const chunks = [Buffer.from(JSON.stringify(body))];
  return {
    headers,
    method,
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() {
      yield* chunks;
    },
  } as unknown as IncomingMessage;
}

function responseJson(response: ResponseCapture): Record<string, unknown> {
  return JSON.parse(response.body) as Record<string, unknown>;
}

// A room only gates a deploy while something is still happening in it (see
// deploy-gate.ts), so a fixture standing in for a live game needs a fresh event
// timestamp. roomFixture's default log is stamped at epoch 1, which now reads
// (correctly) as a room nobody has touched in decades.
function playingRoom(id: string, options: { paused?: boolean; lastEventAt?: number } = {}) {
  return roomFixture({
    id,
    events: [
      {
        type: 'room-created',
        at: options.lastEventAt ?? Date.now(),
        roomId: id,
        variant: 'dark-chess',
      },
    ],
    projection: gameProjectionFixture({
      paused: options.paused ?? false,
      roomId: id,
      state: { status: { type: 'playing', turn: 'white' } },
    }),
  });
}

test('drain controller counts only unpaused playing rooms', () => {
  const playing = playingRoom('playing');
  const paused = playingRoom('paused', { paused: true });
  const finished = roomFixture({
    id: 'finished',
    projection: gameProjectionFixture({
      roomId: 'finished',
      state: { status: { type: 'finished', winner: 'white', reason: 'checkmate' } },
    }),
  });
  const rooms = new Map([
    [playing.id, playing],
    [paused.id, paused],
    [finished.id, finished],
  ]);

  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms,
  });

  assert.equal(drain.activeGameCount(), 1);
});

// The gate protects players mid-game, and a room nobody has touched in hours
// has no such player. It used to count anyway, which is how four abandoned tabs
// held activeGames at 4 indefinitely and blocked every release: safe-deploy
// gives up rather than proceeding when its window expires with games "active".
test('an abandoned room stops gating deploys but stays visible in the census', () => {
  const live = playingRoom('live');
  const abandoned = playingRoom('abandoned', { lastEventAt: Date.now() - 6 * 60 * 60_000 });
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map([
      [live.id, live],
      [abandoned.id, abandoned],
    ]),
  });

  assert.equal(drain.activeGameCount(), 1);
  const census = drain.deployGateCensus();
  assert.equal(census.gating, 1);
  assert.equal(census.idle, 1);
});

test('drain controller counts live variant-tenant games alongside chess rooms', () => {
  drainTestTenantActiveGames = 2;
  registerVariantTenant({
    kind: 'drain-test-tenant',
    gameSpecId: 'drain-test-tenant',
    roomIdPrefix: 'draintest_',
    ownsSpecRouting: true,
    errorPrefix: 'drain_test_tenant',
    enabled: () => true,
    rooms: new Map(),
    activeGameCount: () => drainTestTenantActiveGames,
    getOrLoadRoom: async () => null,
    attachWebSocket: async () => {
      throw new Error('unexpected ws attach in drain test');
    },
    clearRuntimeTimers: () => {},
    pauseOnShutdown: async () => 0,
    clearRooms: () => {},
    http: {
      matchesCreateRequest: () => false,
      handleCreate: async () => {
        throw new Error('unexpected http create in drain test');
      },
    },
    lobby: null,
    sweepDueDeadline: null,
    createCorrespondenceGameForSeek: null,
  });

  const chessRoom = playingRoom('chess-playing');
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map([[chessRoom.id, chessRoom]]),
  });

  // 1 chess + 2 playing tenant rooms; the finished tenant room is excluded.
  // Without the tenant sum, a deploy gated on activeGames==0 can land over a
  // live DMX game.
  assert.equal(drain.activeGameCount(), 3);
  drainTestTenantActiveGames = 0;
});

test('drain controller activates idempotently and broadcasts restart schedule', async () => {
  const sent: string[] = [];
  const socket = {
    send(message: string) {
      sent.push(message);
    },
  } as unknown as WebSocket;
  const room = roomFixture({ clients: [clientFixture({ socket })] });
  const rooms = new Map([[room.id, room]]);
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms,
  });

  const first = captureResponse();
  await drain.handleRequest(request({ body: { windowMs: 1500 } }), first, '/admin/drain');

  assert.equal(first.status, 200);
  const firstBody = responseJson(first);
  assert.equal(firstBody.draining, true);
  assert.equal(firstBody.idempotent, false);
  assert.equal(typeof firstBody.restartAt, 'number');
  assert.equal(drain.isDraining(), true);
  assert.equal(drain.drainDeadlineMs(), firstBody.restartAt);
  assert.equal(drain.restartPhase(), 'pending');
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0]!) as Record<string, unknown>, {
    type: 'server_restart_scheduled',
    phase: 'pending',
    restartAt: firstBody.restartAt,
  });

  const second = captureResponse();
  await drain.handleRequest(request({ body: { windowMs: 2000 } }), second, '/admin/drain');

  assert.equal(second.status, 200);
  const secondBody = responseJson(second);
  assert.equal(secondBody.idempotent, true);
  assert.equal(secondBody.restartAt, firstBody.restartAt);
  assert.equal(sent.length, 1, 'idempotent drain activation should not rebroadcast');
});

test('restart commit requires zero active games and broadcasts immediately before deploy', async () => {
  const sent: string[] = [];
  const socket = {
    send(message: string) {
      sent.push(message);
    },
  } as unknown as WebSocket;
  const room = playingRoom('restart-commit');
  room.clients.add(clientFixture({ socket }));
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map([[room.id, room]]),
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500 } }),
    captureResponse(),
    '/admin/drain',
  );
  const blocked = captureResponse();
  await drain.handleRequest(request({ body: { phase: 'restarting' } }), blocked, '/admin/drain');
  assert.equal(blocked.status, 409);
  assert.deepEqual(responseJson(blocked), { error: 'active_games_remaining', activeGames: 1 });
  assert.equal(drain.restartPhase(), 'pending');

  room.projection.state.status = {
    type: 'finished',
    winner: 'white',
    reason: 'checkmate',
  };
  const committed = captureResponse();
  await drain.handleRequest(request({ body: { phase: 'restarting' } }), committed, '/admin/drain');
  assert.equal(committed.status, 200);
  assert.equal(responseJson(committed).phase, 'restarting');
  assert.equal(drain.restartPhase(), 'restarting');
  assert.deepEqual(JSON.parse(sent[1]!) as Record<string, unknown>, {
    type: 'server_restart_scheduled',
    phase: 'restarting',
  });
});

test('drain controller cancels active drains and broadcasts cancellation', async () => {
  const sent: string[] = [];
  const socket = {
    send(message: string) {
      sent.push(message);
    },
  } as unknown as WebSocket;
  const room = roomFixture({ clients: [clientFixture({ socket })] });
  const rooms = new Map([[room.id, room]]);
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms,
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500 } }),
    captureResponse(),
    '/admin/drain',
  );

  const cancel = captureResponse();
  await drain.handleRequest(request(), cancel, '/admin/drain/cancel');

  assert.equal(cancel.status, 200);
  assert.equal(responseJson(cancel).draining, false);
  assert.equal(drain.isDraining(), false);
  assert.equal(drain.drainDeadlineMs(), null);
  assert.equal(drain.restartPhase(), null);
  assert.deepEqual(JSON.parse(sent[1]!) as Record<string, unknown>, {
    type: 'server_restart_cancelled',
  });
});

test('drain controller rejects invalid methods and windows', async () => {
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map(),
  });

  const getResponse = captureResponse();
  await drain.handleRequest(request({ method: 'GET' }), getResponse, '/admin/drain');
  assert.equal(getResponse.status, 405);
  assert.equal(responseJson(getResponse).error, 'method_not_allowed');

  const invalidWindow = captureResponse();
  await drain.handleRequest(request({ body: { windowMs: -1 } }), invalidWindow, '/admin/drain');
  assert.equal(invalidWindow.status, 400);
  assert.equal(responseJson(invalidWindow).error, 'invalid_window');
});

// Registers a tenant with a live client, so it stays LAST in this file: any
// drain activated after this registration also reaches that client.
test('drain broadcasts reach variant-tenant room clients', async () => {
  const tenantSent: string[] = [];
  const tenantRoom = {
    id: 'drainbcast_room',
    clients: [
      {
        socket: {
          close: () => {},
          send: (message: string) => tenantSent.push(message),
        },
      },
    ],
    pendingWrites: Promise.resolve(),
  };
  registerVariantTenant({
    kind: 'drain-broadcast-tenant',
    gameSpecId: 'drain-broadcast-tenant',
    roomIdPrefix: 'drainbcast_',
    ownsSpecRouting: true,
    errorPrefix: 'drain_broadcast_tenant',
    enabled: () => true,
    rooms: new Map([[tenantRoom.id, tenantRoom]]),
    activeGameCount: () => 0,
    getOrLoadRoom: async () => null,
    attachWebSocket: async () => {
      throw new Error('unexpected ws attach in drain test');
    },
    clearRuntimeTimers: () => {},
    pauseOnShutdown: async () => 0,
    clearRooms: () => {},
    http: {
      matchesCreateRequest: () => false,
      handleCreate: async () => {
        throw new Error('unexpected http create in drain test');
      },
    },
    lobby: null,
    sweepDueDeadline: null,
    createCorrespondenceGameForSeek: null,
  });

  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map(),
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500 } }),
    captureResponse(),
    '/admin/drain',
  );
  assert.equal(tenantSent.length, 1);
  assert.equal((JSON.parse(tenantSent[0]!) as { type: string }).type, 'server_restart_scheduled');

  await drain.handleRequest(request(), captureResponse(), '/admin/drain/cancel');
  assert.equal(tenantSent.length, 2);
  assert.equal((JSON.parse(tenantSent[1]!) as { type: string }).type, 'server_restart_cancelled');
});

// Two sessions releasing at once. The first drains, fails before pushing, and
// runs its cleanup; without an owner on the drain that cleanup cancelled the
// SECOND session's drain, and the second session then deployed into live games.
test('a drain cancel from another release is refused, and leaves the drain running', async () => {
  const rooms = new Map<string, Room>();
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms,
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500, owner: 'release-b' } }),
    captureResponse(),
    '/admin/drain',
  );

  const refused = captureResponse();
  await drain.handleRequest(
    request({ body: { owner: 'release-a' } }),
    refused,
    '/admin/drain/cancel',
  );

  assert.equal(refused.status, 409);
  assert.equal(responseJson(refused).error, 'drain_owned_by_another');
  assert.equal(responseJson(refused).owner, 'release-b');
  assert.equal(drain.isDraining(), true, 'release-b is still waiting for its games to finish');
});

test('a release can cancel the drain it started', async () => {
  const rooms = new Map<string, Room>();
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms,
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500, owner: 'release-b' } }),
    captureResponse(),
    '/admin/drain',
  );

  const cancel = captureResponse();
  await drain.handleRequest(
    request({ body: { owner: 'release-b' } }),
    cancel,
    '/admin/drain/cancel',
  );

  assert.equal(cancel.status, 200);
  assert.equal(drain.isDraining(), false);
});

// The escape hatch has to stay open: a human cancelling by hand is the remedy
// when the automation is the thing that went wrong, so an unowned cancel takes
// any drain.
test('a cancel that names no owner still cancels an owned drain', async () => {
  const rooms = new Map<string, Room>();
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms,
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500, owner: 'release-b' } }),
    captureResponse(),
    '/admin/drain',
  );

  const cancel = captureResponse();
  await drain.handleRequest(request(), cancel, '/admin/drain/cancel');

  assert.equal(cancel.status, 200);
  assert.equal(drain.isDraining(), false);
});

function loggedKinds(calls: readonly { arguments: unknown[] }[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const call of calls) {
    const line = call.arguments[0];
    if (typeof line !== 'string' || !line.startsWith('{')) continue;
    out.push(JSON.parse(line) as Record<string, unknown>);
  }
  return out;
}

// A drain whose deadline passes without a restart used to end silently: the
// server stopped refusing games, but no client was told, so every open tab kept
// "Update pending" until a reload. The lapse now broadcasts the cancel and
// closes the drain's summary.
test('a lapsed drain tells clients and closes its summary as lapsed', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const sent: string[] = [];
  const socket = {
    send(message: string) {
      sent.push(message);
    },
  } as unknown as WebSocket;
  const room = roomFixture({ clients: [clientFixture({ socket })] });
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map([[room.id, room]]),
  });

  await drain.handleRequest(request({ body: { windowMs: 20 } }), captureResponse(), '/admin/drain');
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal(drain.isDraining(), false);
  assert.deepEqual(JSON.parse(sent.at(-1)!) as Record<string, unknown>, {
    type: 'server_restart_cancelled',
  });
  const summary = loggedKinds(log.mock.calls).find((entry) => entry.kind === 'drain_summary');
  assert.equal(summary?.outcome, 'lapsed');
  assert.equal(summary?.committed, false);
});

test('a cancelled drain summary counts the creates it refused, by route', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map(),
  });

  drain.noteRefusedCreate('/api/rooms', '198.51.100.7'); // before any drain: not counted
  await drain.handleRequest(
    request({ body: { windowMs: 1500 } }),
    captureResponse(),
    '/admin/drain',
  );
  drain.noteRefusedCreate('/api/rooms', '198.51.100.7');
  drain.noteRefusedCreate('/api/rooms', '198.51.100.7');
  drain.noteRefusedCreate('/api/xiangqi/rooms/xq_0a1b2c3d-4e5f/join', '203.0.113.9');
  await drain.handleRequest(request(), captureResponse(), '/admin/drain/cancel');

  const summary = loggedKinds(log.mock.calls).find((entry) => entry.kind === 'drain_summary');
  assert.equal(summary?.outcome, 'cancelled');
  assert.equal(summary?.refusedCreates, 3);
  assert.equal(summary?.refusedClients, 2);
  assert.deepEqual(summary?.refusedByRoute, {
    '/api/rooms': 2,
    '/api/xiangqi/rooms/:id/join': 1,
  });
});

// A client that retries through the 503 (#478) sends a request every few
// seconds; the summary counts it once as a client, and keeps every request.
test('a drain summary counts distinct refused clients beside refused requests', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map(),
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500 } }),
    captureResponse(),
    '/admin/drain',
  );
  for (let i = 0; i < 12; i += 1) drain.noteRefusedCreate('/api/rooms', '198.51.100.7');
  for (let i = 0; i < 4; i += 1) drain.noteRefusedCreate('/api/rooms', '203.0.113.9');
  await drain.handleRequest(request(), captureResponse(), '/admin/drain/cancel');

  const summary = loggedKinds(log.mock.calls).find((entry) => entry.kind === 'drain_summary');
  assert.equal(summary?.refusedCreates, 16);
  assert.equal(summary?.refusedClients, 2);
  // Only the count is written, never the client addresses.
  assert.doesNotMatch(JSON.stringify(summary), /198\.51\.100\.7|203\.0\.113\.9/);
});

// The release prints "new games held N min, M refused" from the commit reply,
// so the reply carries the hold the drain has cost so far.
test('the restart commit reports the hold it ends: wait and refused creates', async (t) => {
  t.mock.method(console, 'log', () => {});
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map(),
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500 } }),
    captureResponse(),
    '/admin/drain',
  );
  drain.noteRefusedCreate('/api/rooms', '198.51.100.7');
  drain.noteRefusedCreate('/api/lobby/seeks', '198.51.100.7');
  const committed = captureResponse();
  await drain.handleRequest(request({ body: { phase: 'restarting' } }), committed, '/admin/drain');

  const body = responseJson(committed);
  assert.equal(body.phase, 'restarting');
  assert.equal(body.refusedCreates, 2);
  assert.equal(body.refusedClients, 1);
  assert.equal(typeof body.commitWaitMs, 'number');
  assert.ok((body.commitWaitMs as number) >= 0);
});

test('shutdown closes a committed drain, and a shutdown with no drain says so', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map(),
  });

  await drain.handleRequest(
    request({ body: { windowMs: 1500 } }),
    captureResponse(),
    '/admin/drain',
  );
  await drain.handleRequest(
    request({ body: { phase: 'restarting' } }),
    captureResponse(),
    '/admin/drain',
  );
  await drain.finalizeOnShutdown();

  const logged = loggedKinds(log.mock.calls);
  const summary = logged.find((entry) => entry.kind === 'drain_summary');
  assert.equal(summary?.outcome, 'shutdown');
  assert.equal(summary?.committed, true);
  assert.equal(typeof summary?.commitWaitMs, 'number');
  assert.equal(
    logged.some((entry) => entry.kind === 'shutdown_without_drain'),
    false,
  );

  await drain.finalizeOnShutdown();
  assert.equal(
    loggedKinds(log.mock.calls).some((entry) => entry.kind === 'shutdown_without_drain'),
    true,
  );
});

// #559 step 1. Refusing creates protects games that are still running; once the
// count has reached zero and the restart is committed, the minutes left are the
// build of the pushed commit, and refusing then only turned players away.
test('a pending drain refuses creates; a committed restart lets them through again', async () => {
  const live = playingRoom('step1-live');
  const drain = createDrainController({
    drainWindowDefaultMs: 60_000,
    drainWindowMaxMs: 60_000,
    rooms: new Map([[live.id, live]]),
  });
  assert.equal(drain.refusesCreate(), false, 'no drain: nothing is refused');

  await drain.handleRequest(request(), captureResponse(), '/admin/drain');
  assert.equal(drain.refusesCreate(), true, 'pending with a live game: refused');

  live.projection.state.status = { type: 'finished', winner: 'white', reason: 'checkmate' };
  const committed = captureResponse();
  await drain.handleRequest(request({ body: { phase: 'restarting' } }), committed, '/admin/drain');
  assert.equal(committed.status, 200);
  assert.equal(drain.isDraining(), true, 'the drain window (and its banner) stays open');
  assert.equal(drain.restartPhase(), 'restarting');
  assert.equal(drain.refusesCreate(), false, 'committed: creates are open');
});

// A game made between the commit and the SIGTERM is an ordinary live room. It
// must not send the release back into a wait (a repeat commit stays a 200), and
// the shutdown must pause it like every other room so the new build resumes it.
// Once the shutdown has begun, creates are refused again: a room made after the
// pause walk would carry a running clock through the restart.
test('a game created after the restart commit is paused at shutdown and holds nothing up', async (t) => {
  t.mock.method(console, 'log', () => {});
  const rooms = new Map<string, Room>();
  const drain = createDrainController({
    drainWindowDefaultMs: 60_000,
    drainWindowMaxMs: 60_000,
    rooms,
  });
  await drain.handleRequest(request(), captureResponse(), '/admin/drain');
  const first = captureResponse();
  await drain.handleRequest(request({ body: { phase: 'restarting' } }), first, '/admin/drain');
  assert.equal(first.status, 200);

  // The create the committed drain let through: both seats taken, clock armed.
  assert.equal(drain.refusesCreate(), false);
  const id = 'step1-after-commit';
  const now = Date.now();
  const events: GameEvent[] = [
    { type: 'room-created', at: now - 2_000, roomId: id, variant: 'dark-chess' },
    { type: 'seat-assigned', at: now - 1_900, roomId: id, clientId: 'w', seat: 'white' },
    { type: 'seat-assigned', at: now - 1_800, roomId: id, clientId: 'b', seat: 'black' },
    {
      type: 'clock-started',
      at: now - 1_000,
      roomId: id,
      clock: {
        ...createClock(now - 1_000, 60_000, 0),
        activeColor: 'white',
        runningSince: now - 1_000,
      },
    },
  ];
  const room = roomFixture({ id, events, projection: replayGameEvents(events) });
  rooms.set(id, room);
  assert.equal(drain.activeGameCount(), 1);

  const again = captureResponse();
  await drain.handleRequest(request({ body: { phase: 'restarting' } }), again, '/admin/drain');
  assert.equal(again.status, 200, 'a repeat commit does not 409 on the game it let in');
  assert.equal(responseJson(again).idempotent, true);

  // The shutdown sequence from index.ts: close the drain, then pause every room.
  await drain.finalizeOnShutdown();
  assert.equal(drain.refusesCreate(), true, 'creates close once the shutdown starts');
  const ctx: RoomManagerContext = {
    send() {},
    recordPersistenceError() {},
    pveBuiltinEngineClientId: 'builtin-random-legal',
    pveEngineMoveDelayMs: 0,
    liveEngineTimeoutMs: 3_000,
    liveClockInitialMs: 180_000,
    liveClockIncrementMs: 2_000,
  };
  await pauseActiveRoomsOnShutdown(rooms.values(), ctx);
  assert.equal(room.projection.paused, true);
  assert.equal(room.projection.pauseReason, 'shutdown');
  assert.equal(room.projection.state.clock?.runningSince, null, 'its clock is frozen');
  assert.equal(drain.activeGameCount(), 0, 'and it no longer counts toward any gate');
});

// #1301. A restart notice refuses no game: shutdown pauses every live room and
// the new build resumes it, so holding creates only turns players away.
test('a restart notice refuses no create, commits over live games, and closes at shutdown', async (t) => {
  t.mock.method(console, 'log', () => {});
  const sent: string[] = [];
  const socket = {
    send(message: string) {
      sent.push(message);
    },
  } as unknown as WebSocket;
  const live = playingRoom('notice-live');
  live.clients.add(clientFixture({ socket }));
  const drain = createDrainController({
    drainWindowDefaultMs: 60_000,
    drainWindowMaxMs: 600_000,
    rooms: new Map([[live.id, live]]),
  });

  const started = captureResponse();
  await drain.handleRequest(
    request({ body: { mode: 'resume', windowMs: 240_000, owner: 'ours' } }),
    started,
    '/admin/drain',
  );
  assert.equal(started.status, 200);
  const body = responseJson(started);
  assert.equal(body.mode, 'resume');
  assert.equal(drain.restartPhase(), 'pending');
  assert.equal(drain.restartMode(), 'resume');
  assert.equal(drain.drainDeadlineMs(), body.restartAt);
  assert.deepEqual(JSON.parse(sent[0]!) as Record<string, unknown>, {
    type: 'server_restart_scheduled',
    phase: 'pending',
    restartAt: body.restartAt,
    mode: 'resume',
  });

  assert.equal(drain.refusesCreate(), false, 'a casual PvP create goes through');
  assert.equal(drain.refusesCreate({ resumablePve: false }), false);
  assert.equal(drain.refusesCreate({ resumablePve: true }), false, 'a resumable bot game too');
  // A bot on a path the restart is not shown to survive (Fog bots on the
  // engine-worker, specs with no restart test) would be cut mid-game: refused
  // for the notice, as a hold drain refuses it.
  assert.equal(drain.refusesCreate({ nonResumablePve: true }), true, 'a Fog bot game waits');
  assert.equal(drain.activeGameCount(), 1);

  const committed = captureResponse();
  await drain.handleRequest(request({ body: { phase: 'restarting' } }), committed, '/admin/drain');
  assert.equal(committed.status, 200, 'a notice does not wait for games');
  assert.equal(drain.refusesCreate(), false, 'committed: PvP still goes through');
  assert.equal(drain.refusesCreate({ nonResumablePve: true }), true, 'committed: still refused');

  await drain.finalizeOnShutdown();
  assert.equal(drain.refusesCreate(), true, 'creates close once the shutdown starts');
});

test('a restart notice outlives its countdown by the slack, then lapses', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const drain = createDrainController({
    drainWindowDefaultMs: 60_000,
    drainWindowMaxMs: 600_000,
    rooms: new Map(),
  });
  await drain.handleRequest(
    request({ body: { mode: 'resume', windowMs: 60_000 } }),
    captureResponse(),
    '/admin/drain',
  );
  t.mock.timers.tick(60_000 + 1);
  assert.equal(drain.restartMode(), 'resume', 'still up after the estimate runs out');
  t.mock.timers.tick(RESUME_NOTICE_SLACK_MS);
  assert.equal(drain.isDraining(), false);
  assert.equal(drain.restartMode(), null);
});

test('a hold drain still reports its mode, and an unknown mode is refused', async () => {
  const drain = createDrainController({
    drainWindowDefaultMs: 1000,
    drainWindowMaxMs: 2000,
    rooms: new Map(),
  });
  const bad = captureResponse();
  await drain.handleRequest(request({ body: { mode: 'later' } }), bad, '/admin/drain');
  assert.equal(bad.status, 400);
  assert.equal(drain.isDraining(), false);

  const hold = captureResponse();
  await drain.handleRequest(request({ body: { windowMs: 1500 } }), hold, '/admin/drain');
  assert.equal(responseJson(hold).mode, 'hold');
  assert.equal(drain.restartMode(), 'hold');
  await drain.handleRequest(request(), captureResponse(), '/admin/drain/cancel');
});

// #1301. With no hold, a create can be mid-flight when SIGTERM lands: the route
// passed refusesCreate, then awaited its insert while the shutdown walked the
// rooms. The room landed after the walk with its clock running, and the new
// build had nothing to resume. The shutdown now waits for POSTs already in
// flight before it returns, so the walk that follows sees the new room.
test('a game created while the shutdown starts is paused with the rest', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const rooms = new Map<string, Room>();
  const drain = createDrainController({
    drainWindowDefaultMs: 60_000,
    drainWindowMaxMs: 120_000,
    rooms,
  });
  const response = new EventEmitter() as unknown as ServerResponse;
  drain.trackRequest(response);

  // The create route: the gate passes, then the insert is awaited.
  assert.equal(drain.refusesCreate(), false);
  let finishInsert: () => void = () => {};
  const inserted = new Promise<void>((resolve) => {
    finishInsert = resolve;
  });
  const id = 'race-created';
  const create = (async () => {
    await inserted;
    const now = Date.now();
    const events: GameEvent[] = [
      { type: 'room-created', at: now - 2_000, roomId: id, variant: 'dark-chess' },
      { type: 'seat-assigned', at: now - 1_900, roomId: id, clientId: 'w', seat: 'white' },
      { type: 'seat-assigned', at: now - 1_800, roomId: id, clientId: 'b', seat: 'black' },
      {
        type: 'clock-started',
        at: now - 1_000,
        roomId: id,
        clock: {
          ...createClock(now - 1_000, 60_000, 0),
          activeColor: 'white',
          runningSince: now - 1_000,
        },
      },
    ];
    rooms.set(id, roomFixture({ id, events, projection: replayGameEvents(events) }));
    response.emit('close');
  })();

  // SIGTERM: the shutdown starts while the insert is still pending.
  const shutdown = (async () => {
    await drain.finalizeOnShutdown();
    assert.equal(drain.refusesCreate(), true);
    const ctx: RoomManagerContext = {
      send() {},
      recordPersistenceError() {},
      pveBuiltinEngineClientId: 'builtin-random-legal',
      pveEngineMoveDelayMs: 0,
      liveEngineTimeoutMs: 3_000,
      liveClockInitialMs: 180_000,
      liveClockIncrementMs: 2_000,
    };
    await pauseActiveRoomsOnShutdown(rooms.values(), ctx);
  })();
  await new Promise((resolve) => setImmediate(resolve));
  finishInsert();
  await Promise.all([create, shutdown]);

  const room = rooms.get(id);
  assert.ok(room, 'the game was created');
  assert.equal(room.projection.paused, true, 'and paused by the shutdown walk');
  assert.equal(room.projection.pauseReason, 'shutdown');
  assert.equal(room.projection.state.clock?.runningSince, null);
});

// A request that never finishes cannot hold the shutdown past its bound: the
// pause walk still has to run inside the process's grace.
test('the shutdown waits for in-flight requests only up to its bound', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const drain = createDrainController({
    drainWindowDefaultMs: 60_000,
    drainWindowMaxMs: 120_000,
    rooms: new Map(),
    inFlightShutdownWaitMs: 20,
  });
  drain.trackRequest(new EventEmitter() as unknown as ServerResponse);
  // The bound's timer is unref'd (in prod the listening server keeps the loop
  // alive); hold a ref'd timer here so the test process cannot exit mid-wait.
  const keepAlive = setTimeout(() => {}, 5_000);
  const started = Date.now();
  try {
    await drain.finalizeOnShutdown();
  } finally {
    clearTimeout(keepAlive);
  }
  assert.ok(Date.now() - started < 2_000);
  assert.equal(drain.refusesCreate(), true);
});
