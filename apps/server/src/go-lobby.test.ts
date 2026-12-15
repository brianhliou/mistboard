// Go 9x9 between two people through the lobby (#1231): a Find opponent seek
// and a named live challenge, real-time, casual by default and rated on the
// player's choice, behind MISTBOARD_GO_ENABLED. The same shape as Chinese
// checkers (chinese-checkers-lobby.test.ts). Before the lobby block a seek
// answered go_not_integrated and the named challenge unsupported_game_spec.
//
// Planted failures: a rated seek from a guest, or with rated play switched
// off, must be refused, so a lobby that rated without an account fails; two
// signed-in rated seeks must pair into a rated room and two casual ones into a
// casual room, so a factory that drops or forces the flag fails; and with the
// flag off every seek is refused, an admin's included, so a lobby reachable
// while Go is unreleased fails.

import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, type TestContext, test } from 'node:test';
import { GO_SPEC_ID } from '@mistboard/game';
import { goRooms } from './go-registration.js';
import type { LiveInviteTerms } from './live-invites.js';
import type { UserAccount } from './persistence.js';
import { close, getPool, init } from './persistence-db.js';
import type { HttpApiContext } from './routes/lib.js';
import { liveInviteTermsError } from './routes/live-invites.js';
import { tryHandle } from './routes/lobby.js';
import type { Room } from './server-types.js';
import './variant-tenant/register-tenants.js';
import { variantTenantForSpecId } from './variant-tenant/registry.js';
import { tenantRoomIsLobbyMatch, tenantRoomPairing } from './variant-tenant/runtime.js';

const FLAG = 'MISTBOARD_GO_ENABLED';
const RATED_FLAG = 'MISTBOARD_RATED_ENABLED';
const saved = { [FLAG]: process.env[FLAG], [RATED_FLAG]: process.env[RATED_FLAG] };
const TC = { initialMs: 180_000, incrementMs: 2_000 };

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

function lobbyContext(): HttpApiContext {
  return {
    abandonRoom: async () => ({ ok: false, error: 'not_found' }),
    activeGameCount: () => 0,
    annotationsFile: '',
    createRoom: async () => {
      throw new Error('the chess factory is not under test here');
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

// Signed-in seekers: each session cookie resolves to its own account, with the
// role the test sets. Any other database read fails the test.
function mockSessions(t: TestContext): { role: 'admin' | 'player' } {
  const session = { role: 'player' as 'admin' | 'player' };
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(async () => {
    clearGoRooms();
    await close();
  });
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
    if (sql.includes('UPDATE account_sessions'))
      return {
        rows: [{ id: `account-${String(args[0])}`, handle: 'fixture', account_role: session.role }],
      };
    if (sql.startsWith('INSERT INTO events')) return { rows: [] };
    if (sql.includes('room_seat_tokens') || sql.includes('room_deadlines')) return { rows: [] };
    assert.fail(`unexpected Go lobby persistence operation: ${sql}`);
  });
  return session;
}

async function postSeek(
  ctx: HttpApiContext,
  body: Record<string, unknown>,
  cookie?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const json = JSON.stringify({ gameSpecId: GO_SPEC_ID, timeControl: TC, ...body });
  async function* chunks() {
    yield Buffer.from(json);
  }
  const request = chunks() as unknown as IncomingMessage & Record<string, unknown>;
  request.method = 'POST';
  request.headers = cookie ? { cookie: `mistboard_session=${cookie}` } : {};
  let status = 200;
  let text = '';
  const response = {
    writeHead: (code: number) => {
      status = code;
      return response;
    },
    end: (chunk?: string) => {
      text += chunk ?? '';
      return response;
    },
  } as unknown as ServerResponse;
  assert.equal(await tryHandle(ctx, request, response, '/api/lobby'), true);
  return { status, json: JSON.parse(text) as Record<string, unknown> };
}

const SENDER = { id: 'user-a', handle: 'a', displayName: 'A' } as UserAccount;
const TARGET = { id: 'user-b', handle: 'b', displayName: 'B' } as UserAccount;

test('the Go registration offers a lobby that rates on request', () => {
  const lobby = variantTenantForSpecId(GO_SPEC_ID)?.lobby;
  assert.ok(lobby, 'Go has a lobby');
  assert.equal(lobby.supportsRated, true);
  assert.equal(lobby.allowsTimeControl(TC), true, '3+2 is a lobby pace');
});

test('two casual Go seeks match into one casual room marked as a lobby match', async () => {
  process.env[FLAG] = 'true';
  const ctx = lobbyContext();
  const seek = await postSeek(ctx, {});
  assert.equal(seek.status, 202, JSON.stringify(seek.json));
  assert.equal(seek.json.status, 'waiting', JSON.stringify(seek.json));
  const match = await postSeek(ctx, {});
  assert.equal(match.status, 201, JSON.stringify(match.json));
  assert.equal(match.json.status, 'matched', JSON.stringify(match.json));
  const roomId = match.json.roomId as string;
  assert.match(roomId, /^go_/);
  const room = goRooms.get(roomId);
  assert.ok(room, 'the matched room is live');
  assert.equal(room.rated, false, 'a lobby game is casual by default');
  assert.equal(tenantRoomIsLobbyMatch(room), true);
  assert.equal(tenantRoomPairing(room), 'lobby');
  assert.deepEqual(room.projection.timeControl, TC);
});

test('two signed-in rated Go seeks match into a rated room; a casual seek does not join them', async (t) => {
  mockSessions(t);
  process.env[FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const ctx = lobbyContext();
  const first = await postSeek(ctx, { rated: true }, 'first.session');
  assert.equal(first.status, 202, JSON.stringify(first.json));
  assert.equal(first.json.status, 'waiting');
  // A casual seek at the same pace waits on its own: rated and casual never pair.
  const casual = await postSeek(ctx, {}, 'casual.session');
  assert.equal(casual.json.status, 'waiting', JSON.stringify(casual.json));
  const second = await postSeek(ctx, { rated: true }, 'second.session');
  assert.equal(second.status, 201, JSON.stringify(second.json));
  assert.equal(second.json.status, 'matched', JSON.stringify(second.json));
  const room = goRooms.get(second.json.roomId as string);
  assert.ok(room, 'the rated room is live');
  assert.equal(room.rated, true, 'a rated seek opens a rated room');
  assert.equal(tenantRoomIsLobbyMatch(room), true);
  assert.equal(goRooms.size, 1, 'only the rated pair opened a room');
});

test('the Go lobby factory opens a rated room only when handed rated', async () => {
  process.env[FLAG] = 'true';
  const lobby = variantTenantForSpecId(GO_SPEC_ID)!.lobby!;
  const rated = await lobby.createRoom(TC, true);
  assert.equal(goRooms.get(rated.id)?.rated, true);
  const casual = await lobby.createRoom(TC, false);
  assert.equal(goRooms.get(casual.id)?.rated, false);
});

test('a guest rated Go seek, or one with rated play off, is refused', async () => {
  process.env[FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const guest = await postSeek(lobbyContext(), { rated: true });
  assert.equal(guest.status, 401);
  assert.equal(guest.json.error, 'rated_requires_account');
  process.env[RATED_FLAG] = 'false';
  const ratedOff = await postSeek(lobbyContext(), { rated: true });
  assert.equal(ratedOff.status, 403);
  assert.equal(ratedOff.json.error, 'rated_disabled');
  assert.equal(goRooms.size, 0, 'no rated room was opened');
});

test('with the flag off every Go seek is refused, an admin included', async (t) => {
  const session = mockSessions(t);
  session.role = 'admin';
  delete process.env[FLAG];
  process.env[RATED_FLAG] = 'true';
  for (const [who, cookie] of [
    ['guest', undefined],
    ['admin', 'admin.session'],
  ] as const) {
    for (const rated of [false, true]) {
      const ctx = lobbyContext();
      const off = await postSeek(ctx, { rated }, cookie);
      assert.equal(off.status, 404, `${who} rated ${rated}`);
      assert.equal(off.json.error, 'go_disabled');
      assert.equal(ctx.lobbyTickets.size, 0, 'no ticket was made');
    }
  }
  assert.equal(goRooms.size, 0, 'no room was opened');
});

test('a named Go challenge is accepted casual or rated; rated play off or the flag off refuses it', async () => {
  process.env[FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const terms: LiveInviteTerms = {
    gameSpecId: GO_SPEC_ID,
    timeControl: TC,
    preferredColor: 'random',
    rated: false,
  };
  assert.equal(await liveInviteTermsError(SENDER, TARGET, terms), null);
  assert.equal(await liveInviteTermsError(SENDER, TARGET, { ...terms, rated: true }), null);
  process.env[RATED_FLAG] = 'false';
  assert.equal(
    await liveInviteTermsError(SENDER, TARGET, { ...terms, rated: true }),
    'rated_disabled',
  );
  process.env[RATED_FLAG] = 'true';
  assert.equal(
    await liveInviteTermsError(SENDER, TARGET, {
      ...terms,
      timeControl: { initialMs: 7_000, incrementMs: 0 },
    }),
    'time_control_unsupported',
  );
  process.env[FLAG] = 'false';
  assert.equal(await liveInviteTermsError(SENDER, TARGET, terms), 'unsupported_game_spec');
});
