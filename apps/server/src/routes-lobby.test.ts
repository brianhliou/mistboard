import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import {
  JIEQI_SPEC_ID,
  JUNGLE_SPEC_ID,
  type RoomTimeControl,
  XIANGQI_MAHJONG_SPEC_ID,
} from '@mistboard/game';
import { setServerCaptureTransport } from './analytics-server.js';
import { jieqiEnabled, jungleEnabled, xiangqiMahjongEnabled } from './feature-flags.js';
import { currentRoomPairing } from './room-pairing.js';
import { type HttpApiContext, isAllowedFullTimeControl } from './routes/lib.js';
import { LOBBY_TICKET_STALE_MS, sameLobbyPlayer, tryHandle } from './routes/lobby.js';
import type { LobbyTicket, Room } from './server-types.js';
import { registerVariantTenant } from './variant-tenant/registry.js';

const jieqiFlag = 'MISTBOARD_JIEQI_ENABLED';
const jungleFlag = 'MISTBOARD_JUNGLE_ENABLED';

type ResponseCapture = { body: string; headers: Record<string, string>; status: number | null };

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    headers: {} as Record<string, string>,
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
  return capture as unknown as ServerResponse & ResponseCapture;
}

function responseJson(response: ResponseCapture): Record<string, unknown> {
  return JSON.parse(response.body) as Record<string, unknown>;
}

function lobbyPost(body: Record<string, unknown>, device?: string): IncomingMessage {
  const json = JSON.stringify(body);
  async function* chunks() {
    yield Buffer.from(json);
  }
  const req = chunks() as unknown as IncomingMessage & Record<string, unknown>;
  req.method = 'POST';
  req.headers = device ? { 'x-mistboard-device-id': device } : {};
  return req;
}

type CreateRoomCall = unknown[];
type TenantLobbyCall = [RoomTimeControl | undefined, boolean];

// Lobby tenant dispatch goes through the global VariantTenant registry, so the
// test registers fakes under the real kinds/spec ids/flags. The lobby
// createRoom recorders live at module scope and are reset per testContext().
const jieqiCalls: TenantLobbyCall[] = [];
const jungleCalls: TenantLobbyCall[] = [];
let jieqiRoomSeq = 0;
let jungleRoomSeq = 0;

function registerFakeLobbyTenant(options: {
  kind: string;
  gameSpecId: string;
  roomIdPrefix: string;
  errorPrefix: string;
  enabled(): boolean;
  supportsRated: boolean;
  allowsTimeControl(timeControl: RoomTimeControl): boolean;
  createRoom(
    timeControl: RoomTimeControl | undefined,
    rated: boolean,
  ): Promise<{ id: string; region: string }>;
}): void {
  registerVariantTenant({
    kind: options.kind,
    gameSpecId: options.gameSpecId,
    roomIdPrefix: options.roomIdPrefix,
    ownsSpecRouting: true,
    errorPrefix: options.errorPrefix,
    enabled: options.enabled,
    rooms: new Map(),
    activeGameCount: () => 0,
    getOrLoadRoom: async () => null,
    attachWebSocket: async () => {
      throw new Error('unexpected ws attach in lobby test');
    },
    clearRuntimeTimers: () => {},
    pauseOnShutdown: async () => 0,
    clearRooms: () => {},
    http: {
      matchesCreateRequest: () => false,
      handleCreate: async () => {
        throw new Error('unexpected http create in lobby test');
      },
    },
    lobby: {
      supportsRated: options.supportsRated,
      allowsTimeControl: options.allowsTimeControl,
      createRoom: options.createRoom,
    },
    sweepDueDeadline: null,
    createCorrespondenceGameForSeek: null,
  });
}

registerFakeLobbyTenant({
  kind: 'jieqi',
  gameSpecId: JIEQI_SPEC_ID,
  roomIdPrefix: 'jq_',
  errorPrefix: 'jieqi',
  enabled: jieqiEnabled,
  supportsRated: true,
  allowsTimeControl: () => true,
  createRoom: async (timeControl, rated) => {
    jieqiCalls.push([timeControl, rated]);
    jieqiRoomSeq += 1;
    return { id: `jq_lobby_${jieqiRoomSeq}`, region: 'global' };
  },
});

registerFakeLobbyTenant({
  kind: 'jungle',
  gameSpecId: JUNGLE_SPEC_ID,
  roomIdPrefix: 'jgl_',
  errorPrefix: 'jungle',
  enabled: jungleEnabled,
  supportsRated: false,
  allowsTimeControl: isAllowedFullTimeControl,
  createRoom: async (timeControl, rated) => {
    jungleCalls.push([timeControl, rated]);
    jungleRoomSeq += 1;
    return { id: `jgl_lobby_${jungleRoomSeq}`, region: 'global' };
  },
});

function testContext(overrides: Partial<HttpApiContext> = {}): {
  ctx: HttpApiContext;
  chessCalls: CreateRoomCall[];
  jungleCalls: TenantLobbyCall[];
  jieqiCalls: TenantLobbyCall[];
} {
  jieqiCalls.length = 0;
  jungleCalls.length = 0;
  jieqiRoomSeq = 0;
  jungleRoomSeq = 0;
  const chessCalls: CreateRoomCall[] = [];
  let chessRoomSeq = 0;
  const ctx: HttpApiContext = {
    abandonRoom: async () => ({ ok: false, error: 'not_found' }),
    activeGameCount: () => 0,
    annotationsFile: '',
    createRoom: async (...args) => {
      chessCalls.push(args);
      chessRoomSeq += 1;
      return { id: `room_chess_${chessRoomSeq}`, region: 'global' } as unknown as Room;
    },
    databaseRequired: false,
    drainDeadlineMs: () => null,
    inMemoryGameSummary: () => null,
    refusesCreate: () => false,
    liveClockIncrementMs: 2000,
    liveClockInitialMs: 180000,
    lobbyQueue: [],
    lobbyTickets: new Map(),
    pveBuiltinEngineClientId: 'engine',
    releaseLiveEngineReservation: () => {},
    reserveLiveEngineSeat: async () => null,
    rooms: new Map(),
    ...overrides,
  };
  return { ctx, chessCalls, jungleCalls, jieqiCalls };
}

const tc = { initialMs: 180000, incrementMs: 2000 };

async function post(
  ctx: HttpApiContext,
  body: Record<string, unknown>,
  device?: string,
): Promise<ResponseCapture> {
  const response = captureResponse();
  const handled = await tryHandle(ctx, lobbyPost(body, device), response, '/api/lobby');
  assert.equal(handled, true);
  return response;
}

// ── Chess baseline (must stay identical across the variant-aware refactor) ──

test('lobby: a single chess request waits (202)', async () => {
  const { ctx, chessCalls } = testContext();
  const res = await post(ctx, { timeControl: tc });
  assert.equal(res.status, 202);
  const json = responseJson(res);
  assert.equal(json.status, 'waiting');
  assert.equal(json.gameSpecId, 'dark-chess');
  assert.equal(chessCalls.length, 0);
});

test('lobby: two matching chess requests create one dark-chess room with the exact args', async () => {
  const { ctx, chessCalls } = testContext();
  const first = await post(ctx, { timeControl: tc });
  assert.equal(first.status, 202);
  const second = await post(ctx, { timeControl: tc });
  assert.equal(second.status, 201);
  assert.equal(responseJson(second).status, 'matched');
  assert.equal(responseJson(second).roomId, 'room_chess_1');

  assert.equal(chessCalls.length, 1);
  assert.deepEqual(chessCalls[0], [
    'pvp',
    'dark-chess',
    'engine',
    tc,
    false,
    { randomSeating: true, lobbyMatch: true },
  ]);
});

test('lobby: the matched chess room is created inside the lobby pairing scope (#1229)', async () => {
  const pairings: unknown[] = [];
  const { ctx } = testContext({
    createRoom: async () => {
      pairings.push(currentRoomPairing());
      return { id: 'room_chess_paired', region: 'global' } as unknown as Room;
    },
  });
  assert.equal((await post(ctx, { timeControl: tc })).status, 202);
  assert.equal((await post(ctx, { timeControl: tc })).status, 201);
  assert.deepEqual(pairings, ['lobby']);
  // The scope ends with the create: nothing after it inherits the tag.
  assert.equal(currentRoomPairing(), undefined);
});

test('lobby: chess requests with different time controls do not match', async () => {
  const { ctx, chessCalls } = testContext();
  await post(ctx, { timeControl: tc }); // 3+2
  // 1+1 is a different allowed bucket: seeks pair only at the exact same clock.
  const other = await post(ctx, { timeControl: { initialMs: 60000, incrementMs: 1000 } });
  assert.equal(other.status, 202);
  assert.equal(chessCalls.length, 0);
  assert.equal(ctx.lobbyQueue.length, 2);
});

test('lobby: chess request with a pace outside the room clock range is rejected', async () => {
  const { ctx } = testContext();
  // A custom pace is a seek of its own (#1398), but only inside the range a room
  // accepts: 10 s to 180 min to start, up to 60 s a move.
  const res = await post(ctx, { timeControl: { initialMs: 5_000, incrementMs: 0 } });
  assert.equal(res.status, 400);
  assert.equal(ctx.lobbyQueue.length, 0);
});

test('lobby: Fog Chess accepts the restored 5+5 time control', async () => {
  const { ctx } = testContext();
  const res = await post(ctx, {
    timeControl: { initialMs: 300_000, incrementMs: 5_000 },
  });
  assert.equal(res.status, 202);
  assert.equal(ctx.lobbyQueue.length, 1);
});

test('lobby: rated chess request from a guest is rejected', async () => {
  await withRatedFlag(true, async () => {
    const { ctx } = testContext();
    const res = await post(ctx, { rated: true, timeControl: tc });
    assert.equal(res.status, 401);
    assert.deepEqual(responseJson(res), { error: 'rated_requires_account' });
    assert.equal(ctx.lobbyQueue.length, 0);
  });
});

// ── Jieqi ──────────────────────────────────────────────────────

test('lobby: a single Jieqi request waits (202)', async () => {
  await withFlag(true, async () => {
    const { ctx, jieqiCalls } = testContext();
    const res = await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc });
    assert.equal(res.status, 202);
    assert.equal(responseJson(res).gameSpecId, JIEQI_SPEC_ID);
    assert.equal(jieqiCalls.length, 0);
  });
});

test('lobby: two Jieqi requests match into a Jieqi room', async () => {
  await withFlag(true, async () => {
    const { ctx, jieqiCalls, chessCalls } = testContext();
    const first = await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc });
    assert.equal(first.status, 202);
    const second = await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc });
    assert.equal(second.status, 201);
    assert.equal(responseJson(second).status, 'matched');
    assert.equal(responseJson(second).roomId, 'jq_lobby_1');
    assert.equal(jieqiCalls.length, 1);
    assert.deepEqual(jieqiCalls[0], [tc, false]);
    assert.equal(chessCalls.length, 0, 'chess factory must not be touched');
  });
});

test('lobby: guest Jieqi rated request is rejected', async () => {
  await withFlag(true, async () => {
    await withRatedFlag(true, async () => {
      const { ctx, jieqiCalls } = testContext();
      const res = await post(ctx, {
        gameSpecId: JIEQI_SPEC_ID,
        rated: true,
        timeControl: tc,
      });
      assert.equal(res.status, 401);
      assert.deepEqual(responseJson(res), { error: 'rated_requires_account' });
      assert.equal(jieqiCalls.length, 0);
    });
  });
});

test('lobby: Jieqi requests are disabled when the launch flag is off', async () => {
  await withFlag(false, async () => {
    const { ctx } = testContext();
    const res = await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc });
    assert.equal(res.status, 404);
    assert.deepEqual(responseJson(res), { error: 'jieqi_disabled' });
    assert.equal(ctx.lobbyQueue.length, 0);
  });
});

test('lobby: chess and Jieqi seekers never match each other', async () => {
  await withFlag(true, async () => {
    const { ctx, chessCalls, jieqiCalls } = testContext();
    const chess = await post(ctx, { timeControl: tc });
    const jieqi = await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc });
    assert.equal(chess.status, 202);
    assert.equal(jieqi.status, 202);
    assert.equal(chessCalls.length, 0);
    assert.equal(jieqiCalls.length, 0);
    assert.equal(ctx.lobbyQueue.length, 2);
  });
});

// ── Jungle ───────────────────────────────────────────────────────

test('lobby: a single Jungle request waits (202)', async () => {
  await withJungleFlag(true, async () => {
    const { ctx, jungleCalls } = testContext();
    const res = await post(ctx, { gameSpecId: JUNGLE_SPEC_ID, timeControl: tc });
    assert.equal(res.status, 202);
    assert.equal(responseJson(res).gameSpecId, JUNGLE_SPEC_ID);
    assert.equal(jungleCalls.length, 0);
  });
});

test('lobby: two Jungle requests match into a Jungle room', async () => {
  await withJungleFlag(true, async () => {
    const { ctx, chessCalls, jungleCalls, jieqiCalls } = testContext();
    const first = await post(ctx, { gameSpecId: JUNGLE_SPEC_ID, timeControl: tc });
    assert.equal(first.status, 202);
    const second = await post(ctx, { gameSpecId: JUNGLE_SPEC_ID, timeControl: tc });
    assert.equal(second.status, 201);
    assert.equal(responseJson(second).status, 'matched');
    assert.equal(responseJson(second).roomId, 'jgl_lobby_1');
    assert.equal(jungleCalls.length, 1);
    assert.deepEqual(jungleCalls[0], [tc, false]);
    assert.equal(chessCalls.length, 0, 'chess factory must not be touched');
    assert.equal(jieqiCalls.length, 0, 'Jieqi factory must not be touched');
  });
});

test('lobby: Jungle allows 5+5, a custom 1+0 waits on its own, and an out-of-range pace is refused', async () => {
  await withJungleFlag(true, async () => {
    const { ctx, jungleCalls } = testContext();
    const rapid = await post(ctx, {
      gameSpecId: JUNGLE_SPEC_ID,
      timeControl: { initialMs: 300000, incrementMs: 5000 },
    });
    assert.equal(rapid.status, 202);
    const custom = await post(ctx, {
      gameSpecId: JUNGLE_SPEC_ID,
      timeControl: { initialMs: 60000, incrementMs: 0 },
    });
    assert.equal(custom.status, 202);
    const outOfRange = await post(ctx, {
      gameSpecId: JUNGLE_SPEC_ID,
      timeControl: { initialMs: 60000, incrementMs: 61_000 },
    });
    assert.equal(outOfRange.status, 400);
    assert.deepEqual(responseJson(outOfRange), { error: 'invalid_time_control' });
    assert.equal(jungleCalls.length, 0);
    assert.equal(ctx.lobbyQueue.length, 2);
  });
});

test('lobby: the 10+5 rung clears the time-control allowlist', async () => {
  // The deliberate-variant rung. A lobby allowlist must accept everything its
  // variant's picker offers, or a menu-listed chip 400s at join time — adding
  // 10+5 to a tenant's timePresetIds without widening ALLOWED_FULL_TIME_CONTROL
  // _IDS would do exactly that. (10+5 is casual-only; the rated gate is a
  // separate flag, covered by the `rated` assertion in the @mistboard/game
  // time-controls test rather than here, where rated mode is switched off.)
  await withJungleFlag(true, async () => {
    const { ctx } = testContext();
    const casual = await post(ctx, {
      gameSpecId: JUNGLE_SPEC_ID,
      timeControl: { initialMs: 600000, incrementMs: 5000 },
    });
    assert.equal(casual.status, 202);
  });
});

test('lobby: Jungle requests are disabled when the launch flag is off', async () => {
  await withJungleFlag(false, async () => {
    const { ctx } = testContext();
    const res = await post(ctx, { gameSpecId: JUNGLE_SPEC_ID, timeControl: tc });
    assert.equal(res.status, 404);
    assert.deepEqual(responseJson(res), { error: 'jungle_disabled' });
    assert.equal(ctx.lobbyQueue.length, 0);
  });
});

test('lobby: chess, Jieqi, and Jungle seekers never match each other', async () => {
  await withFlag(true, async () => {
    await withJungleFlag(true, async () => {
      const { ctx, chessCalls, jungleCalls, jieqiCalls } = testContext();
      const chess = await post(ctx, { timeControl: tc });
      const jieqi = await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc });
      const jungle = await post(ctx, {
        gameSpecId: JUNGLE_SPEC_ID,
        timeControl: tc,
      });
      assert.equal(chess.status, 202);
      assert.equal(jieqi.status, 202);
      assert.equal(jungle.status, 202);
      assert.equal(chessCalls.length, 0);
      assert.equal(jieqiCalls.length, 0);
      assert.equal(jungleCalls.length, 0);
      assert.equal(ctx.lobbyQueue.length, 3);
    });
  });
});

async function withJungleFlag<T>(enabled: boolean, fn: () => Promise<T>): Promise<T> {
  const previous = process.env[jungleFlag];
  process.env[jungleFlag] = enabled ? 'true' : 'false';
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env[jungleFlag];
    else process.env[jungleFlag] = previous;
  }
}

function withRatedFlag(value: boolean, fn: () => Promise<void>): Promise<void> {
  const before = process.env.MISTBOARD_RATED_ENABLED;
  if (value) process.env.MISTBOARD_RATED_ENABLED = 'true';
  else delete process.env.MISTBOARD_RATED_ENABLED;
  return fn().finally(() => {
    if (before === undefined) delete process.env.MISTBOARD_RATED_ENABLED;
    else process.env.MISTBOARD_RATED_ENABLED = before;
  });
}

function withFlag(value: boolean, fn: () => Promise<void>): Promise<void> {
  const before = process.env[jieqiFlag];
  if (value) process.env[jieqiFlag] = 'true';
  else delete process.env[jieqiFlag];
  return fn().finally(() => {
    if (before === undefined) delete process.env[jieqiFlag];
    else process.env[jieqiFlag] = before;
  });
}

export { post, responseJson, tc, testContext, withFlag };

// ── Ticket liveness ──────────────────────────────────────────────
//
// A seek is only as alive as the tab behind it. The seeker's page polls GET
// /api/lobby/:id every pollAfterMs; a closed tab or a backgrounded phone stops
// polling without ever sending the DELETE. Before liveness, such a ticket stayed
// on the open list (and matchable) for the full 5-minute TTL, and whoever took
// it landed in a room its creator never entered (prod, 2026-10-02, jieqi).

function lobbyGet(): IncomingMessage {
  return { method: 'GET', headers: {} } as unknown as IncomingMessage;
}

async function getPath(ctx: HttpApiContext, pathname: string): Promise<ResponseCapture> {
  const response = captureResponse();
  const handled = await tryHandle(ctx, lobbyGet(), response, pathname);
  assert.equal(handled, true);
  return response;
}

async function openRequests(ctx: HttpApiContext): Promise<unknown[]> {
  const res = await getPath(ctx, '/api/lobby');
  assert.equal(res.status, 200);
  return responseJson(res).requests as unknown[];
}

function clockedContext(): {
  ctx: HttpApiContext;
  chessCalls: CreateRoomCall[];
  advance(ms: number): void;
} {
  let now = 1_000_000;
  const { ctx, chessCalls } = testContext({ now: () => now });
  return {
    ctx,
    chessCalls,
    advance(ms: number) {
      now += ms;
    },
  };
}

test('lobby liveness: the server asks for polls well inside the staleness window', async () => {
  const { ctx } = clockedContext();
  const res = await post(ctx, { timeControl: tc });
  const pollAfterMs = responseJson(res).pollAfterMs as number;
  assert.equal(LOBBY_TICKET_STALE_MS, 10_000);
  assert.ok(pollAfterMs * 3 <= LOBBY_TICKET_STALE_MS, `pollAfterMs ${pollAfterMs} too slow`);
});

test('lobby liveness: a seeker that stops polling leaves the open list after 10 s', async () => {
  const { ctx, advance } = clockedContext();
  await post(ctx, { timeControl: tc });
  assert.equal((await openRequests(ctx)).length, 1);
  advance(LOBBY_TICKET_STALE_MS - 1);
  assert.equal((await openRequests(ctx)).length, 1, 'still inside the window');
  advance(2);
  assert.equal((await openRequests(ctx)).length, 0, 'a dead seeker must not be listed');
});

test('lobby liveness: a new seek never pairs with a ticket that stopped polling', async () => {
  const { ctx, chessCalls, advance } = clockedContext();
  await post(ctx, { timeControl: tc });
  advance(LOBBY_TICKET_STALE_MS + 1);
  // No list read in between: matching itself has to refuse the dead ticket.
  const joiner = await post(ctx, { timeControl: tc });
  assert.equal(joiner.status, 202);
  assert.equal(responseJson(joiner).status, 'waiting');
  assert.equal(chessCalls.length, 0, 'no room may be created against a dead seeker');
  const listed = await openRequests(ctx);
  assert.equal(listed.length, 1, 'only the fresh joiner is listed');
  assert.equal((listed[0] as { waitingMs: number }).waitingMs, 0);
});

test('lobby liveness: a seeker polling every second stays listed and matchable', async () => {
  const { ctx, chessCalls, advance } = clockedContext();
  const seek = await post(ctx, { timeControl: tc });
  const ticketId = responseJson(seek).ticketId as string;
  for (let second = 0; second < 30; second += 1) {
    advance(1_000);
    const poll = await getPath(ctx, `/api/lobby/${ticketId}`);
    assert.equal(poll.status, 200);
    assert.equal(responseJson(poll).status, 'waiting');
  }
  assert.equal((await openRequests(ctx)).length, 1);
  const joiner = await post(ctx, { timeControl: tc });
  assert.equal(joiner.status, 201);
  assert.equal(chessCalls.length, 1);
  // The seeker learns of the match on its next poll.
  advance(1_000);
  const matched = await getPath(ctx, `/api/lobby/${ticketId}`);
  assert.equal(responseJson(matched).status, 'matched');
});

test('lobby liveness: a matched ticket is not reaped for going quiet', async () => {
  // Staleness is about seeks; a matched ticket is how a backgrounded seeker
  // finds its room when it comes back, so it keeps the TTL.
  const { ctx, advance } = clockedContext();
  const seek = await post(ctx, { timeControl: tc });
  const ticketId = responseJson(seek).ticketId as string;
  await post(ctx, { timeControl: tc });
  advance(LOBBY_TICKET_STALE_MS * 3);
  const late = await getPath(ctx, `/api/lobby/${ticketId}`);
  assert.equal(late.status, 200);
  assert.equal(responseJson(late).status, 'matched');
});

test('lobby liveness: polling does not extend the 5-minute cap', async () => {
  const { ctx, advance } = clockedContext();
  const seek = await post(ctx, { timeControl: tc });
  const ticketId = responseJson(seek).ticketId as string;
  let status: number | null = 200;
  for (let second = 0; second < 5 * 60 && status === 200; second += 1) {
    advance(1_000);
    status = (await getPath(ctx, `/api/lobby/${ticketId}`)).status;
  }
  assert.equal(status, 404, 'the ticket must expire at the TTL even while polled');
  assert.equal((await openRequests(ctx)).length, 0);
});

// ── Xiangqi Mahjong launch ─────────────────────────────────────────────────
//
// Launched 2026-10-25: the flag still gates room creation, but the lobby no
// longer requires a playtest grant. No persistence here, so every request is
// a guest.

const xmjCalls: TenantLobbyCall[] = [];
registerFakeLobbyTenant({
  kind: 'xiangqi-mahjong',
  gameSpecId: XIANGQI_MAHJONG_SPEC_ID,
  roomIdPrefix: 'xmj_',
  errorPrefix: 'xiangqi_mahjong',
  enabled: xiangqiMahjongEnabled,
  supportsRated: true,
  allowsTimeControl: () => true,
  createRoom: async (timeControl, rated) => {
    xmjCalls.push([timeControl, rated]);
    return { id: `xmj_lobby_${xmjCalls.length}`, region: 'global' };
  },
});

async function withXmjFlag(run: () => Promise<void>): Promise<void> {
  const flag = 'MISTBOARD_XIANGQI_MAHJONG_ENABLED';
  const before = process.env[flag];
  process.env[flag] = 'true';
  try {
    await run();
  } finally {
    if (before === undefined) delete process.env[flag];
    else process.env[flag] = before;
  }
}

const xmjPace = { initialMs: 300_000, incrementMs: 5_000 };

test('lobby: a guest can seek launched xiangqi mahjong without a grant', async () => {
  await withXmjFlag(async () => {
    xmjCalls.length = 0;
    const { ctx } = testContext();
    const res = await post(ctx, { gameSpecId: XIANGQI_MAHJONG_SPEC_ID, timeControl: xmjPace });
    assert.equal(res.status, 202);
    assert.ok(responseJson(res).ticketId);
    assert.equal(ctx.lobbyQueue.length, 1, 'the public seek is queued');
    assert.equal(xmjCalls.length, 0);
  });
});

test('lobby: the open list shows launched xiangqi mahjong to a reader without a grant', async () => {
  await withXmjFlag(async () => {
    const { ctx } = testContext({ now: () => 1_000_000 });
    // An existing player's seek, queued the way POST queues one.
    const ticket: LobbyTicket = {
      id: 'xmj-ticket',
      createdAt: 1_000_000,
      lastPolledAt: 1_000_000,
      gameSpecId: XIANGQI_MAHJONG_SPEC_ID,
      rated: true,
      region: null,
      matchedAt: null,
      roomId: null,
      timeControl: xmjPace,
    };
    ctx.lobbyQueue.push(ticket);
    ctx.lobbyTickets.set(ticket.id, ticket);
    // A public chess seek beside it.
    await post(ctx, { timeControl: tc });
    assert.equal(ctx.lobbyQueue.length, 2);
    const listed = (await openRequests(ctx)) as Array<{ gameSpecId: string }>;
    assert.equal(listed.length, 2, 'both public seeks are listed');
    assert.ok(listed.some((seek) => seek.gameSpecId === XIANGQI_MAHJONG_SPEC_ID));
  });
});

test('#1194: bot prompt data excludes rated, other variants and the viewer own seek', async () => {
  await withFlag(true, async () => {
    const { ctx } = clockedContext();
    const own = await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc }, 'viewer-browser');
    await post(
      ctx,
      { gameSpecId: JIEQI_SPEC_ID, timeControl: { initialMs: 300000, incrementMs: 5000 } },
      'other-browser',
    );
    // Seed a rated seek beside the casual ones without requiring an account DB.
    const rated = { ...ctx.lobbyQueue[0]!, id: 'rated-seek', rated: true };
    ctx.lobbyQueue.push(rated);
    ctx.lobbyTickets.set(rated.id, rated);
    await post(ctx, { timeControl: tc }, 'chess-browser');
    const response = captureResponse();
    const request = {
      method: 'GET',
      url: '/api/lobby?prompt=jieqi',
      headers: { 'x-mistboard-device-id': 'viewer-browser' },
    } as unknown as IncomingMessage;
    await tryHandle(ctx, request, response, '/api/lobby');
    const seeks = responseJson(response).requests as Array<Record<string, unknown>>;
    assert.equal(seeks.length, 1);
    assert.equal(seeks[0]!.gameSpecId, 'jieqi');
    assert.equal(seeks[0]!.rated, false);
    assert.equal(typeof seeks[0]!.seekId, 'string');
    assert.equal(
      JSON.stringify(seeks).includes('ticketId'),
      false,
      'withdrawal tokens stay private',
    );
    assert.deepEqual(seeks[0]!.timeControl, { initialMs: 300000, incrementMs: 5000 });
    assert.equal(JSON.stringify(seeks).includes('browser'), false, 'ownership stays private');
    // Even the matching path must refuse the same browser at the same pace.
    const repeat = await post(
      ctx,
      { gameSpecId: JIEQI_SPEC_ID, timeControl: tc },
      'viewer-browser',
    );
    assert.equal(repeat.status, 202);
    const accepted = await post(
      ctx,
      { gameSpecId: JIEQI_SPEC_ID, timeControl: tc },
      'accepting-browser',
    );
    assert.equal(accepted.status, 201);
    const original = await getPath(ctx, `/api/lobby/${responseJson(own).ticketId}`);
    assert.equal(responseJson(original).roomId, responseJson(accepted).roomId);
  });
});

for (const how of ['matched', 'cancelled', 'left', 'expired'] as const) {
  test(`#1194: lobby_seek_ended records ${how} exactly once per seek`, async () => {
    const events: Array<{ event: string; properties: Record<string, unknown> }> = [];
    process.env.MISTBOARD_POSTHOG_KEY = 'test-public-key';
    process.env.MISTBOARD_POSTHOG_HOST = 'https://analytics.invalid';
    const previous = setServerCaptureTransport(async (_url, body) => {
      events.push(JSON.parse(body));
    });
    try {
      const { ctx, advance } = clockedContext();
      const seek = await post(ctx, { timeControl: tc }, 'seeker-browser');
      const ticketId = responseJson(seek).ticketId as string;
      const seekId = ctx.lobbyTickets.get(ticketId)?.seekId;
      assert.ok(seekId);
      advance(2000);
      if (how === 'matched') {
        await post(ctx, { timeControl: tc }, 'joiner-browser');
      } else if (how === 'cancelled') {
        await tryHandle(
          ctx,
          { method: 'DELETE', headers: {} } as IncomingMessage,
          captureResponse(),
          `/api/lobby/${ticketId}`,
        );
      } else if (how === 'left') {
        advance(LOBBY_TICKET_STALE_MS);
      } else {
        for (let second = 2; second < 300; second++) {
          await getPath(ctx, `/api/lobby/${ticketId}`);
          advance(1000);
        }
      }
      await openRequests(ctx);
      await openRequests(ctx);
      await tryHandle(
        ctx,
        { method: 'DELETE', headers: {} } as IncomingMessage,
        captureResponse(),
        `/api/lobby/${ticketId}`,
      );
      advance(300000);
      await openRequests(ctx);
      const ended = events.filter(
        (event) => event.event === 'lobby_seek_ended' && event.properties.seekId === seekId,
      );
      assert.equal(ended.length, 1);
      assert.equal(ended[0]!.properties.joined, false);
      // The ticket id polls and withdraws the seek; it never leaves the server.
      assert.equal(JSON.stringify(events).includes(ticketId), false);
      assert.equal(ended[0]!.properties.reason, how);
      assert.equal(
        ended[0]!.properties.waitMs,
        how === 'expired' ? 300000 : how === 'left' ? 10000 : 2000,
      );
      assert.equal(ended[0]!.properties.gameSpecId, 'dark-chess');
      assert.equal(ended[0]!.properties.initialMs, tc.initialMs);
      if (how === 'matched') {
        assert.equal(events.length, 2, 'one event for each matched ticket');
        const joiner = events.find((event) => event.properties.seekId !== seekId);
        assert.equal(joiner?.properties.joined, true, 'the joining ticket is marked');
        assert.equal(joiner?.properties.waitMs, 0);
      }
    } finally {
      setServerCaptureTransport(previous);
      delete process.env.MISTBOARD_POSTHOG_KEY;
      delete process.env.MISTBOARD_POSTHOG_HOST;
    }
  });
}

test('#1194: pagehide DELETE records left rather than cancelled', async () => {
  const events: Array<{ properties: Record<string, unknown> }> = [];
  process.env.MISTBOARD_POSTHOG_KEY = 'test-public-key';
  process.env.MISTBOARD_POSTHOG_HOST = 'https://analytics.invalid';
  const previous = setServerCaptureTransport(async (_url, body) => {
    events.push(JSON.parse(body));
  });
  try {
    const { ctx } = clockedContext();
    const seek = await post(ctx, { timeControl: tc });
    const ticketId = responseJson(seek).ticketId as string;
    const path = `/api/lobby/${ticketId}`;
    const req = { method: 'DELETE', url: `${path}?how=left`, headers: {} } as IncomingMessage;
    await tryHandle(ctx, req, captureResponse(), path);
    await tryHandle(ctx, req, captureResponse(), path);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.properties.reason, 'left');
    // A seek with no browser id must not fall back to the withdrawal token as
    // the analytics identity.
    assert.equal(JSON.stringify(events).includes(ticketId), false);
  } finally {
    setServerCaptureTransport(previous);
    delete process.env.MISTBOARD_POSTHOG_KEY;
    delete process.env.MISTBOARD_POSTHOG_HOST;
  }
});

test('#1194: ownership follows the account across browsers and the device across sign-in', () => {
  assert.equal(
    sameLobbyPlayer(
      { userId: 'one', deviceId: 'old-browser' },
      { userId: 'one', deviceId: 'new-browser' },
    ),
    true,
  );
  assert.equal(
    sameLobbyPlayer({ deviceId: 'same-browser' }, { userId: 'one', deviceId: 'same-browser' }),
    true,
  );
  assert.equal(sameLobbyPlayer({ userId: 'one' }, { userId: 'two' }), false);
  assert.equal(sameLobbyPlayer(undefined, undefined), false);
});

test('#1194: simultaneous accepts claim a waiting seek only once', async () => {
  let finish!: (room: Room) => void;
  let creations = 0;
  const { ctx } = testContext({
    createRoom: async () => {
      creations++;
      return new Promise<Room>((resolve) => {
        finish = resolve;
      });
    },
  });
  await post(ctx, { timeControl: tc }, 'waiting-browser');
  const firstJoin = post(ctx, { timeControl: tc }, 'first-browser');
  while (creations === 0) await Promise.resolve();
  const secondJoin = await post(ctx, { timeControl: tc }, 'second-browser');
  assert.equal(secondJoin.status, 202);
  assert.equal(creations, 1);
  finish({ id: 'claimed-once', region: 'global' } as Room);
  assert.equal((await firstJoin).status, 201);
});

test('#1194: a failed room creation returns its waiting seek to the lobby', async () => {
  const { ctx } = testContext({
    createRoom: async () => {
      throw new Error('factory unavailable');
    },
  });
  const seek = await post(ctx, { timeControl: tc }, 'waiting-browser');
  await assert.rejects(post(ctx, { timeControl: tc }, 'joining-browser'), /factory unavailable/);
  assert.equal(ctx.lobbyQueue.length, 1);
  assert.equal(ctx.lobbyQueue[0]!.id, responseJson(seek).ticketId);
});

test('#1194: unidentified viewers get no bot prompt rather than their own seek', async () => {
  await withFlag(true, async () => {
    const { ctx } = clockedContext();
    await post(ctx, { gameSpecId: JIEQI_SPEC_ID, timeControl: tc }, 'waiting-browser');
    const response = captureResponse();
    const req = { method: 'GET', url: '/api/lobby?prompt=jieqi', headers: {} } as IncomingMessage;
    await tryHandle(ctx, req, response, '/api/lobby');
    assert.deepEqual(responseJson(response).requests, []);
  });
});

test('#1194: a disconnected seek ends without another lobby request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: Array<{ properties: Record<string, unknown> }> = [];
  process.env.MISTBOARD_POSTHOG_KEY = 'test-public-key';
  process.env.MISTBOARD_POSTHOG_HOST = 'https://analytics.invalid';
  const previous = setServerCaptureTransport(async (_url, body) => {
    events.push(JSON.parse(body));
  });
  try {
    const { ctx, advance } = clockedContext();
    await post(ctx, { timeControl: tc });
    advance(LOBBY_TICKET_STALE_MS);
    t.mock.timers.tick(LOBBY_TICKET_STALE_MS);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.properties.reason, 'left');
    assert.equal(events[0]!.properties.waitMs, LOBBY_TICKET_STALE_MS);
    assert.equal(ctx.lobbyQueue.length, 0);
    t.mock.timers.tick(300000);
    await openRequests(ctx);
    assert.equal(events.length, 1);
  } finally {
    setServerCaptureTransport(previous);
    delete process.env.MISTBOARD_POSTHOG_KEY;
    delete process.env.MISTBOARD_POSTHOG_HOST;
  }
});

test('#1194: the bot prompt answers for xiangqi and jieqi only, each with its own casual seeks', async () => {
  const { ctx } = clockedContext();
  const seed = (id: string, gameSpecId: string, rated: boolean): void => {
    const ticket = {
      id,
      seekId: `public-${id}`,
      owner: { deviceId: `${id}-browser` },
      createdAt: 1_000_000,
      lastPolledAt: 1_000_000,
      gameSpecId,
      rated,
      region: null,
      matchedAt: null,
      roomId: null,
      timeControl: { initialMs: 600000, incrementMs: 5000 },
    } as LobbyTicket;
    ctx.lobbyQueue.push(ticket);
    ctx.lobbyTickets.set(ticket.id, ticket);
  };
  seed('xq-casual', 'xiangqi', false);
  seed('xq-rated', 'xiangqi', true);
  seed('jq-casual', JIEQI_SPEC_ID, false);
  seed('banqi-casual', 'banqi', false);
  const prompt = async (spec: string): Promise<Array<Record<string, unknown>>> => {
    const response = captureResponse();
    const request = {
      method: 'GET',
      url: `/api/lobby?prompt=${spec}`,
      headers: { 'x-mistboard-device-id': 'viewer-browser' },
    } as unknown as IncomingMessage;
    await tryHandle(ctx, request, response, '/api/lobby');
    return responseJson(response).requests as Array<Record<string, unknown>>;
  };
  assert.deepEqual(
    (await prompt('xiangqi')).map((seek) => seek.seekId),
    ['public-xq-casual'],
    'the rated xiangqi seek and the jieqi seek stay out of the xiangqi prompt',
  );
  assert.deepEqual(
    (await prompt('jieqi')).map((seek) => seek.seekId),
    ['public-jq-casual'],
  );
  // The gate is the server list: a variant outside it gets no prompt even with
  // a casual seek open.
  assert.deepEqual(await prompt('banqi'), []);
  assert.deepEqual(await prompt('true'), []);
});

for (const reason of ['bot_accepted', 'bot_filled', 'offer_taken'] as const) {
  test(`#1194: a DELETE naming ${reason} ends the seek with that reason and logs one line`, async () => {
    const events: Array<{ properties: Record<string, unknown> }> = [];
    const lines: string[] = [];
    process.env.MISTBOARD_POSTHOG_KEY = 'test-public-key';
    process.env.MISTBOARD_POSTHOG_HOST = 'https://analytics.invalid';
    const previous = setServerCaptureTransport(async (_url, body) => {
      events.push(JSON.parse(body));
    });
    try {
      const { ctx, advance } = clockedContext();
      ctx.logLobbySeekEnd = (line) => lines.push(line);
      const seek = await post(ctx, { timeControl: tc }, 'seeker-browser');
      advance(4000);
      const path = `/api/lobby/${responseJson(seek).ticketId}`;
      const req = {
        method: 'DELETE',
        url: `${path}?how=${reason}`,
        headers: {},
      } as IncomingMessage;
      await tryHandle(ctx, req, captureResponse(), path);
      await tryHandle(ctx, req, captureResponse(), path);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.properties.reason, reason);
      assert.equal(events[0]!.properties.waitMs, 4000);
      assert.equal(lines.length, 1);
      assert.match(
        lines[0]!,
        new RegExp(
          `^\\[lobby\\] seek ended reason=${reason} gameSpecId=dark-chess rated=false clock=180000\\+2000 waitMs=4000 joined=false seekId=`,
        ),
      );
      assert.equal(lines[0]!.includes('seeker-browser'), false, 'the log line names no browser');
    } finally {
      setServerCaptureTransport(previous);
      delete process.env.MISTBOARD_POSTHOG_KEY;
      delete process.env.MISTBOARD_POSTHOG_HOST;
    }
  });
}

async function withdraw(ctx: HttpApiContext, id: unknown, how: string): Promise<ResponseCapture> {
  const path = `/api/lobby/${id}`;
  const response = captureResponse();
  const req = { method: 'DELETE', url: `${path}?how=${how}`, headers: {} } as IncomingMessage;
  await tryHandle(ctx, req, response, path);
  return response;
}

test('a seek withdrawn for a bot answers with the room when a person has matched it', async () => {
  const { ctx } = testContext();
  const lines: string[] = [];
  ctx.logLobbySeekEnd = (line) => lines.push(line);
  const id = responseJson(await post(ctx, { timeControl: tc }, 'waiting-browser')).ticketId;
  const joined = responseJson(await post(ctx, { timeControl: tc }, 'joining-browser'));
  assert.equal(joined.status, 'matched');
  const answer = await withdraw(ctx, id, 'bot_filled');
  assert.equal(answer.status, 200);
  assert.equal(responseJson(answer).status, 'matched');
  assert.equal(responseJson(answer).url, joined.url);
  assert.ok(!lines.some((line) => line.includes('reason=bot_filled')));
});

test('a seek withdrawn for a bot is left alone while a person is being seated', async () => {
  let finish!: (room: Room) => void;
  let creations = 0;
  const { ctx } = testContext({
    createRoom: async () => {
      creations++;
      return new Promise<Room>((resolve) => {
        finish = resolve;
      });
    },
  });
  const id = responseJson(await post(ctx, { timeControl: tc }, 'waiting-browser')).ticketId;
  const joining = post(ctx, { timeControl: tc }, 'joining-browser');
  while (creations === 0) await Promise.resolve();
  for (const how of ['bot_filled', 'bot_accepted']) {
    assert.deepEqual(responseJson(await withdraw(ctx, id, how)), { ok: false, status: 'matching' });
  }
  finish({ id: 'person-room', region: 'global' } as Room);
  assert.equal((await joining).status, 201);
  // Asked again, the withdraw brings the person's room.
  const answer = responseJson(await withdraw(ctx, id, 'bot_filled'));
  assert.equal(answer.status, 'matched');
  assert.match(String(answer.url), /person-room/);
});

test('a seek nobody took is withdrawn, and no person can join it after', async () => {
  const { ctx } = testContext();
  const id = responseJson(await post(ctx, { timeControl: tc }, 'waiting-browser')).ticketId;
  assert.deepEqual(responseJson(await withdraw(ctx, id, 'bot_filled')), {
    ok: true,
    status: 'withdrawn',
  });
  assert.equal(ctx.lobbyQueue.length, 0);
  assert.equal((await post(ctx, { timeControl: tc }, 'late-browser')).status, 202);
});

test('#1194: an unknown DELETE reason is recorded as cancelled', async () => {
  const lines: string[] = [];
  const { ctx } = clockedContext();
  ctx.logLobbySeekEnd = (line) => lines.push(line);
  const seek = await post(ctx, { timeControl: tc });
  const path = `/api/lobby/${responseJson(seek).ticketId}`;
  const req = { method: 'DELETE', url: `${path}?how=matched`, headers: {} } as IncomingMessage;
  await tryHandle(ctx, req, captureResponse(), path);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /reason=cancelled/);
});
