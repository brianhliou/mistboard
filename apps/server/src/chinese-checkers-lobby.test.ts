// Chinese checkers between two people through the lobby (#1232): a Find
// opponent seek and a named live challenge, real-time, casual by default and
// rated on the player's choice, behind MISTBOARD_CHINESE_CHECKERS_ENABLED.
// Before the lobby block the named challenge was refused as
// unsupported_game_spec (live-invites.ts accepts only a tenant with a lobby) and
// a seek answered chinese_checkers_not_integrated.
//
// Planted failures: a rated seek from a guest, or with rated play switched
// off, must be refused, so a lobby that rated without an account fails; the
// factory must open a rated room only when handed rated=true, so a createRoom
// that drops or forces the flag fails; and the flag-off seek and challenge must
// both be refused, so a lobby reachable with the game switched off fails.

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

test('the registration offers a lobby that rates on request', () => {
  const lobby = variantTenantForSpecId('chinese-checkers')?.lobby;
  assert.ok(lobby, 'Chinese checkers has a lobby');
  assert.equal(lobby.supportsRated, true);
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

test('the lobby factory opens a rated room only when handed rated', async () => {
  process.env[FLAG] = 'true';
  const lobby = variantTenantForSpecId('chinese-checkers')!.lobby!;
  const rated = await lobby.createRoom(TC, true);
  assert.equal(chineseCheckersRooms.get(rated.id)?.rated, true);
  const casual = await lobby.createRoom(TC, false);
  assert.equal(chineseCheckersRooms.get(casual.id)?.rated, false);
});

test('a guest rated seek, or one with rated play off, is refused; with the flag off every seek is', async () => {
  process.env[FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const guest = await postSeek(lobbyContext(), { rated: true });
  assert.equal(guest.status, 401);
  assert.equal(guest.json.error, 'rated_requires_account');
  process.env[RATED_FLAG] = 'false';
  const ratedOff = await postSeek(lobbyContext(), { rated: true });
  assert.equal(ratedOff.status, 403);
  assert.equal(ratedOff.json.error, 'rated_disabled');
  assert.equal(chineseCheckersRooms.size, 0, 'no rated room was opened');

  process.env[FLAG] = 'false';
  const off = await postSeek(lobbyContext(), {});
  assert.equal(off.status, 404);
  assert.equal(off.json.error, 'chinese_checkers_disabled');
  assert.equal(chineseCheckersRooms.size, 0, 'no room was opened');
});

test('a named challenge is accepted casual or rated; rated play off or the flag off refuses it', async () => {
  process.env[FLAG] = 'true';
  process.env[RATED_FLAG] = 'true';
  const terms: LiveInviteTerms = {
    gameSpecId: 'chinese-checkers',
    timeControl: TC,
    preferredColor: 'random',
    rated: false,
  };
  assert.equal(await liveInviteTermsError(SENDER, TARGET, terms), null);
  assert.equal(await liveInviteTermsError(SENDER, TARGET, { ...terms, rated: true }), null);
  for (const timeControl of [
    { initialMs: 60_000, incrementMs: 1_000 },
    { initialMs: 300_000, incrementMs: 5_000 },
    { initialMs: 600_000, incrementMs: 5_000 },
  ]) {
    assert.equal(
      await liveInviteTermsError(SENDER, TARGET, { ...terms, timeControl, rated: true }),
      null,
      `${timeControl.initialMs}+${timeControl.incrementMs} rates`,
    );
  }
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
