// Chinese checkers between two people through the lobby (#1232): a Find
// opponent seek and a named live challenge, both casual and real-time, behind
// MISTBOARD_CHINESE_CHECKERS_ENABLED. Before the lobby block the named
// challenge was refused as unsupported_game_spec (live-invites.ts accepts only
// a tenant with a lobby) and a seek answered chinese_checkers_not_integrated.
//
// Planted failures: a rated seek or rated challenge must be refused, so a
// lobby that advertised rated fails; the matched room must be casual even when
// the factory is handed rated=true, so a createRoom that forwards the flag
// fails; and the flag-off seek and challenge must both be refused, so a lobby
// reachable with the game switched off fails.

import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, test } from 'node:test';
import { chineseCheckersRooms } from './chinese-checkers-registration.js';
import type { LiveInviteTerms } from './live-invites.js';
import type { UserAccount } from './persistence.js';
import type { HttpApiContext } from './routes/lib.js';
import { liveInviteTermsError } from './routes/live-invites.js';
import { tryHandle } from './routes/lobby.js';
import type { Room } from './server-types.js';
import './variant-tenant/register-tenants.js';
import { variantTenantForSpecId } from './variant-tenant/registry.js';
import { tenantRoomIsLobbyMatch, tenantRoomPairing } from './variant-tenant/runtime.js';

const FLAG = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
const RATED_FLAG = 'MISTBOARD_RATED_ENABLED';
const saved = { [FLAG]: process.env[FLAG], [RATED_FLAG]: process.env[RATED_FLAG] };
const TC = { initialMs: 180_000, incrementMs: 2_000 };

afterEach(() => {
  const registration = variantTenantForSpecId('chinese-checkers')!;
  for (const room of chineseCheckersRooms.values()) registration.clearRuntimeTimers(room as never);
  chineseCheckersRooms.clear();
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

async function postSeek(
  ctx: HttpApiContext,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const json = JSON.stringify({ gameSpecId: 'chinese-checkers', timeControl: TC, ...body });
  async function* chunks() {
    yield Buffer.from(json);
  }
  const request = chunks() as unknown as IncomingMessage & Record<string, unknown>;
  request.method = 'POST';
  request.headers = {};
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

test('the registration offers a casual lobby and no rated seek', () => {
  const lobby = variantTenantForSpecId('chinese-checkers')?.lobby;
  assert.ok(lobby, 'Chinese checkers has a lobby');
  assert.equal(lobby.supportsRated, false);
  assert.equal(lobby.allowsTimeControl(TC), true, '3+2 is a lobby pace');
});

test('two seeks match into one casual Chinese checkers room marked as a lobby match', async () => {
  process.env[FLAG] = 'true';
  const ctx = lobbyContext();
  const seek = await postSeek(ctx, {});
  assert.equal(seek.json.status, 'waiting', JSON.stringify(seek.json));
  const match = await postSeek(ctx, {});
  assert.equal(match.json.status, 'matched', JSON.stringify(match.json));
  const roomId = match.json.roomId as string;
  assert.match(roomId, /^ccp_/);
  const room = chineseCheckersRooms.get(roomId)!;
  assert.ok(room, 'the matched room is live');
  assert.equal(room.rated, false, 'a lobby game is casual');
  assert.equal(tenantRoomIsLobbyMatch(room), true);
  assert.equal(tenantRoomPairing(room), 'lobby');
  assert.deepEqual(room.projection.timeControl, TC);
});

test('the lobby factory opens a casual room even when handed rated', async () => {
  process.env[FLAG] = 'true';
  const lobby = variantTenantForSpecId('chinese-checkers')!.lobby!;
  const created = await lobby.createRoom(TC, true);
  assert.equal(chineseCheckersRooms.get(created.id)?.rated, false);
});

test('a rated seek is refused, and with the flag off every seek is', async () => {
  process.env[FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const rated = await postSeek(lobbyContext(), { rated: true });
  assert.equal(rated.status, 501);
  assert.equal(rated.json.error, 'rated_unsupported_surface');

  process.env[FLAG] = 'false';
  const off = await postSeek(lobbyContext(), {});
  assert.equal(off.status, 404);
  assert.equal(off.json.error, 'chinese_checkers_disabled');
  assert.equal(chineseCheckersRooms.size, 0, 'no room was opened');
});

test('a named casual challenge is accepted; rated, or with the flag off, it is refused', async () => {
  process.env[FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const terms: LiveInviteTerms = {
    gameSpecId: 'chinese-checkers',
    timeControl: TC,
    preferredColor: 'random',
    rated: false,
  };
  assert.equal(await liveInviteTermsError(SENDER, TARGET, terms), null);
  assert.equal(
    await liveInviteTermsError(SENDER, TARGET, { ...terms, rated: true }),
    'rated_unsupported_surface',
  );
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
