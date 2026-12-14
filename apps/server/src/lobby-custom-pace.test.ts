/**
 * Custom paces in the live lobby (#1398). The two sliders that set a bot or
 * friend game's clock now set an online seek's too: the seek is listed with its
 * clock, pairs only with a seek at exactly that clock (presets keep pairing as
 * before), stays inside the room clock range, and a rated one rates in the time
 * class its estimated length falls in (rating-buckets.test.ts covers the class).
 */

import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, type TestContext, test } from 'node:test';
import {
  FFQ_BANQI_SPEC_ID,
  GO_SPEC_ID,
  type RoomTimeControl,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from '@mistboard/game';
import { goRooms } from './go-registration.js';
import { close, getPool, init } from './persistence-db.js';
import { type HttpApiContext, isAllowedFullTimeControl } from './routes/lib.js';
import { lobbyTakesCustomPace, tryHandle } from './routes/lobby.js';
import type { Room } from './server-types.js';
import './variant-tenant/register-tenants.js';
import { registeredVariantTenants, variantTenantForSpecId } from './variant-tenant/registry.js';

const GO_FLAG = 'MISTBOARD_GO_ENABLED';
const XMJ_FLAG = 'MISTBOARD_XIANGQI_MAHJONG_ENABLED';
const RATED_FLAG = 'MISTBOARD_RATED_ENABLED';
const saved = {
  [GO_FLAG]: process.env[GO_FLAG],
  [XMJ_FLAG]: process.env[XMJ_FLAG],
  [RATED_FLAG]: process.env[RATED_FLAG],
};

// 7+3: no preset; estimated 420 + 40 * 3 = 540 s, a rapid game.
const SEVEN_THREE: RoomTimeControl = { initialMs: 420_000, incrementMs: 3_000 };
// 4+2: no preset either; a different custom seek.
const FOUR_TWO: RoomTimeControl = { initialMs: 240_000, incrementMs: 2_000 };

function clearGoRooms() {
  const registration = variantTenantForSpecId(GO_SPEC_ID)!;
  for (const room of goRooms.values()) registration.clearRuntimeTimers(room as never);
  goRooms.clear();
}

afterEach(() => {
  clearGoRooms();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function lobbyContext(chessCalls: unknown[][] = []): HttpApiContext {
  let seq = 0;
  return {
    abandonRoom: async () => ({ ok: false, error: 'not_found' }),
    activeGameCount: () => 0,
    annotationsFile: '',
    createRoom: async (...args: unknown[]) => {
      chessCalls.push(args);
      seq += 1;
      return { id: `room_chess_${seq}`, region: 'global' } as unknown as Room;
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
    rooms: new Map<string, Room>(),
  } as HttpApiContext;
}

// Signed-in seekers: each session cookie resolves to its own player account.
function mockSessions(t: TestContext): void {
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(async () => {
    clearGoRooms();
    await close();
  });
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
    if (sql.includes('UPDATE account_sessions'))
      return {
        rows: [{ id: `account-${String(args[0])}`, handle: 'fixture', account_role: 'player' }],
      };
    if (sql.startsWith('INSERT INTO events')) return { rows: [] };
    if (sql.includes('room_seat_tokens') || sql.includes('room_deadlines')) return { rows: [] };
    assert.fail(`unexpected lobby persistence operation: ${sql}`);
  });
}

async function call(
  ctx: HttpApiContext,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  cookie?: string,
  device?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const text = JSON.stringify(body ?? {});
  async function* chunks() {
    yield Buffer.from(text);
  }
  const request = chunks() as unknown as IncomingMessage & Record<string, unknown>;
  request.method = method;
  request.headers = {
    ...(cookie ? { cookie: `mistboard_session=${cookie}` } : {}),
    ...(device ? { 'x-mistboard-device-id': device } : {}),
  };
  let status = 200;
  let out = '';
  const response = {
    writeHead: (code: number) => {
      status = code;
      return response;
    },
    end: (chunk?: string) => {
      out += chunk ?? '';
      return response;
    },
  } as unknown as ServerResponse;
  assert.equal(await tryHandle(ctx, request, response, '/api/lobby'), true);
  return { status, json: JSON.parse(out) as Record<string, unknown> };
}

test('a custom Fog Chess seek is listed with its clock and a join at that clock pairs with it', async () => {
  const chessCalls: unknown[][] = [];
  const ctx = lobbyContext(chessCalls);
  const seek = await call(ctx, 'POST', { timeControl: SEVEN_THREE }, undefined, 'seeker');
  assert.equal(seek.status, 202, JSON.stringify(seek.json));

  const listed = await call(ctx, 'GET');
  assert.deepEqual(
    (listed.json.requests as Array<Record<string, unknown>>).map((request) => ({
      gameSpecId: request.gameSpecId,
      rated: request.rated,
      timeControl: request.timeControl,
    })),
    [{ gameSpecId: 'dark-chess', rated: false, timeControl: SEVEN_THREE }],
  );

  // A different custom clock never pairs with it.
  const other = await call(ctx, 'POST', { timeControl: FOUR_TWO }, undefined, 'other');
  assert.equal(other.status, 202);
  assert.equal(chessCalls.length, 0);

  // Joining from the list re-posts the listed clock, which pairs.
  const join = await call(ctx, 'POST', { timeControl: SEVEN_THREE }, undefined, 'joiner');
  assert.equal(join.status, 201, JSON.stringify(join.json));
  assert.equal(join.json.status, 'matched');
  assert.equal(chessCalls.length, 1);
  assert.deepEqual(chessCalls[0]?.slice(0, 5), ['pvp', 'dark-chess', 'engine', SEVEN_THREE, false]);
});

test('a custom seek is held to the room clock range: 10 s to 60 min, up to 30 s a move', async () => {
  for (const [timeControl, status] of [
    [{ initialMs: 30_000, incrementMs: 0 }, 202],
    [{ initialMs: 10_000, incrementMs: 0 }, 202],
    [{ initialMs: 60 * 60_000, incrementMs: 30_000 }, 202],
    [{ initialMs: 9_000, incrementMs: 0 }, 400],
    [{ initialMs: 61 * 60_000, incrementMs: 0 }, 400],
    [{ initialMs: 180 * 60_000, incrementMs: 0 }, 400],
    [{ initialMs: 300_000, incrementMs: 31_000 }, 400],
    [{ initialMs: 300_000, incrementMs: 60_000 }, 400],
    [{ initialMs: 300_000, incrementMs: -1_000 }, 400],
  ] as const) {
    const res = await call(lobbyContext(), 'POST', { timeControl });
    assert.equal(res.status, status, `${timeControl.initialMs}+${timeControl.incrementMs}`);
    if (status === 400) assert.equal(res.json.error, 'invalid_time_control');
  }
});

test('only a lobby that offers every preset takes a custom pace: not Xiangqi Mahjong, not FFQ banqi', async () => {
  for (const registration of registeredVariantTenants()) {
    if (!registration.lobby) continue;
    assert.equal(
      lobbyTakesCustomPace(registration),
      registration.lobby.allowsTimeControl === isAllowedFullTimeControl,
      registration.kind,
    );
  }
  assert.equal(lobbyTakesCustomPace(null), true, 'Fog Chess');
  assert.equal(lobbyTakesCustomPace(variantTenantForSpecId(XIANGQI_SPEC_ID)!), true);
  assert.equal(lobbyTakesCustomPace(variantTenantForSpecId(GO_SPEC_ID)!), true);
  assert.equal(lobbyTakesCustomPace(variantTenantForSpecId(XIANGQI_MAHJONG_SPEC_ID)!), false);
  assert.equal(lobbyTakesCustomPace(variantTenantForSpecId(FFQ_BANQI_SPEC_ID)!), false);

  process.env[XMJ_FLAG] = 'true';
  const xmj = await call(lobbyContext(), 'POST', {
    gameSpecId: XIANGQI_MAHJONG_SPEC_ID,
    timeControl: SEVEN_THREE,
  });
  assert.equal(xmj.status, 400);
  assert.equal(xmj.json.error, 'time_control_unsupported');
});

test('two signed-in rated custom Go seeks open a rated room at that clock', async (t) => {
  mockSessions(t);
  process.env[GO_FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const ctx = lobbyContext();
  const first = await call(
    ctx,
    'POST',
    { gameSpecId: GO_SPEC_ID, rated: true, timeControl: SEVEN_THREE },
    'first.session',
  );
  assert.equal(first.status, 202, JSON.stringify(first.json));
  // A casual seek at the same custom clock waits on its own.
  const casual = await call(
    ctx,
    'POST',
    { gameSpecId: GO_SPEC_ID, timeControl: SEVEN_THREE },
    'casual.session',
  );
  assert.equal(casual.json.status, 'waiting', JSON.stringify(casual.json));
  const second = await call(
    ctx,
    'POST',
    { gameSpecId: GO_SPEC_ID, rated: true, timeControl: SEVEN_THREE },
    'second.session',
  );
  assert.equal(second.status, 201, JSON.stringify(second.json));
  const room = goRooms.get(second.json.roomId as string);
  assert.ok(room, 'the rated room is live');
  assert.equal(room.rated, true);
  assert.deepEqual(room.projection.timeControl, SEVEN_THREE);
});

test('a rated custom seek still needs an account and the rated switch', async () => {
  process.env[GO_FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const guest = await call(lobbyContext(), 'POST', {
    gameSpecId: GO_SPEC_ID,
    rated: true,
    timeControl: SEVEN_THREE,
  });
  assert.equal(guest.status, 401);
  assert.equal(guest.json.error, 'rated_requires_account');
  process.env[RATED_FLAG] = 'false';
  const off = await call(lobbyContext(), 'POST', {
    gameSpecId: GO_SPEC_ID,
    rated: true,
    timeControl: SEVEN_THREE,
  });
  assert.equal(off.status, 403);
  assert.equal(off.json.error, 'rated_disabled');
  assert.equal(goRooms.size, 0);
});
