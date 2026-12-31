// Go 9x9 (#1231) admin playtest gate. With the flag off, which is prod, only an
// admin account may create a room or open one over the WebSocket; a guest and
// a signed-in non-admin are refused like a disabled variant, and no listing
// carries a Go game. With the flag on (a dev pair), everyone is let in. The
// cases run the real Go registration, so a gate on a stand-in is caught.
//
// The planted failures are the refusals: a non-admin account and a guest must
// be refused at every door with no room left behind, and every list helper
// must drop a Go row that the same helper keeps for a public variant. A gate
// that admitted any signed-in account, checked the flag only, or listed admin
// games publicly fails these.
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { GO_SPEC_ID, gameSpecForId, isPublicGameSpec } from '@mistboard/game';
import { gateGameSpecRequest } from './game-spec-request-gate.js';
import { goAdmits, isGoGame } from './go-access.js';
import { goRooms } from './go-registration.js';
import { goTenant } from './go-tenant.js';
import type { UserAccount } from './persistence.js';
import { notHiddenPlaytestGame } from './persistence-counted-games.js';
import { close, getPool, init } from './persistence-db.js';
import { filterReplayableGames, markUnavailableGames } from './replayable-games.js';
import {
  CORRESPONDENCE_ELIGIBLE_SPECS,
  CORRESPONDENCE_RESTRICTED_SPECS,
} from './routes/correspondence-rooms.js';
import type { HttpApiContext } from './routes/lib.js';
import { liveInviteTermsError } from './routes/live-invites.js';
import { tryHandle as lobbyRoute } from './routes/lobby.js';
import { tryHandle as roomsRoute } from './routes/rooms.js';
import { resolveWebSocketLiveRuntime } from './server-ws-connection.js';
import './variant-tenant/register-tenants.js';
import {
  registeredVariantTenants,
  type TenantCreateHttpContext,
  type TenantManagedRoom,
  type VariantTenantRegistration,
} from './variant-tenant/registry.js';
import { clearTenantRuntimeTimers } from './variant-tenant/ws.js';
import { isUnlistedPlaytestGame } from './watch-channels.js';

const FLAG = 'MISTBOARD_GO_ENABLED';
const BLITZ = { initialMs: 300_000, incrementMs: 5_000 };

function account(accountRole: UserAccount['accountRole']): UserAccount {
  return {
    id: `${accountRole}-1`,
    handle: accountRole,
    displayName: accountRole,
    accountRole,
    playDisabledAt: null,
  } as UserAccount;
}
const ADMIN = account('admin');
const PLAYER = account('player');

async function withFlag<T>(value: 'true' | undefined, run: () => Promise<T>): Promise<T> {
  const before = process.env[FLAG];
  if (value === undefined) delete process.env[FLAG];
  else process.env[FLAG] = value;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env[FLAG];
    else process.env[FLAG] = before;
  }
}

function registration(): VariantTenantRegistration {
  const found = registeredVariantTenants().find((reg) => reg.gameSpecId === GO_SPEC_ID);
  assert.ok(found, 'go is registered');
  return found;
}

function captureResponse(): ServerResponse & { body: string; status: number | null } {
  const capture = {
    body: '',
    status: null as number | null,
    writeHead(status: number) {
      capture.status = status;
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as unknown as ServerResponse & { body: string; status: number | null };
}

const createCtx: TenantCreateHttpContext = {
  databaseRequired: false,
  refusesCreate: () => false,
  drainDeadlineMs: () => null,
  reserveLiveEngineSeat: () => Promise.resolve(null),
  releaseLiveEngineReservation: () => undefined,
};

async function create(
  accountUser: UserAccount | null,
  extra: Record<string, unknown> = {},
): Promise<{ status: number | null; body: string; roomsAdded: number }> {
  const before = goRooms.size;
  const body = {
    gameSpecId: GO_SPEC_ID,
    mode: 'pve',
    engineId: 'go-bot-level-3',
    preferredColor: 'black',
    timeControl: BLITZ,
    ...extra,
  };
  const reg = registration();
  assert.ok(reg.http.matchesCreateRequest(body));
  const response = captureResponse();
  await reg.http.handleCreate(createCtx, {} as IncomingMessage, response, body, accountUser);
  return { status: response.status, body: response.body, roomsAdded: goRooms.size - before };
}

test('the admit rule: admin only with the flag off, everyone with it on', async () => {
  await withFlag(undefined, async () => {
    assert.equal(goAdmits(null), false, 'guest');
    assert.equal(goAdmits(PLAYER), false, 'signed-in non-admin');
    assert.equal(goAdmits(ADMIN), true, 'admin');
  });
  await withFlag('true', async () => {
    assert.equal(goAdmits(null), true, 'guest, flag on');
    assert.equal(goAdmits(PLAYER), true, 'non-admin, flag on');
  });
});

test('kill switch: with the flag off the request gate refuses launched Go like a disabled variant', async () => {
  assert.equal(isPublicGameSpec(GO_SPEC_ID), true, 'go is a public spec');
  await withFlag(undefined, async () => {
    const gate = gateGameSpecRequest({ gameSpecId: GO_SPEC_ID });
    assert.equal(gate.type, 'reject', JSON.stringify(gate));
    const reg = registration();
    assert.equal(reg.admitsConnection, goAdmits);
    assert.equal(reg.enabled(), false);
    // The lobby exists (#1231) but its route admits on enabled() alone, so
    // nobody, admin included, posts a Go seek while the flag is off.
    assert.equal(reg.lobby?.supportsRated, true);
    assert.equal(typeof reg.createCorrespondenceGameForSeek, 'function');
  });
});

test('create: a guest and a non-admin are refused with the disabled 404 and no room', async () => {
  await withFlag(undefined, async () => {
    for (const [who, user] of [
      ['guest', null],
      ['non-admin', PLAYER],
    ] as const) {
      for (const mode of ['pve', 'pvp']) {
        const result = await create(user, { mode });
        assert.equal(result.status, 404, `${who} ${mode}: ${result.body}`);
        assert.deepEqual(JSON.parse(result.body), { error: 'go_disabled' });
        assert.equal(result.roomsAdded, 0, `${who}: no room`);
      }
    }
  });
});

test('create: an admin gets a bot room or a casual room between people; rated goes through the shared gate', async () => {
  await withFlag(undefined, async () => {
    const result = await create(ADMIN);
    assert.equal(result.status, 201, result.body);
    const created = JSON.parse(result.body) as { roomId: string; gameSpecId: string };
    assert.equal(created.gameSpecId, GO_SPEC_ID);
    assert.ok(created.roomId.startsWith(goTenant.roomIdPrefix), created.roomId);
    assert.equal(result.roomsAdded, 1);
    goRooms.delete(created.roomId);

    const pvp = await create(ADMIN, { mode: 'pvp', engineId: undefined });
    assert.equal(pvp.status, 201, pvp.body);
    const people = JSON.parse(pvp.body) as { roomId: string; mode?: string };
    assert.ok(people.roomId.startsWith(goTenant.roomIdPrefix), people.roomId);
    assert.equal(pvp.roomsAdded, 1);
    const room = goRooms.get(people.roomId);
    assert.ok(room, 'the room between people is live');
    assert.equal(room.rated, false, 'casual');
    assert.equal(
      room.events[0]?.type === 'room-created' && room.events[0].internalEngineTest,
      undefined,
    );
    assert.deepEqual(room.projection.seats, {}, 'no seat taken yet, and no bot seat');
    clearTenantRuntimeTimers(room as never);
    goRooms.delete(people.roomId);

    // Go's lobby offers rated (#1231), so a rated room between people goes
    // through the shared rated gate: refused while the rated switch is off,
    // and a bot game is never rated whatever the switch says.
    const before = process.env.MISTBOARD_RATED_ENABLED;
    try {
      delete process.env.MISTBOARD_RATED_ENABLED;
      const off = await create(ADMIN, { mode: 'pvp', engineId: undefined, rated: true });
      assert.equal(off.status, 403, off.body);
      assert.deepEqual(JSON.parse(off.body), { error: 'rated_disabled' });
      assert.equal(off.roomsAdded, 0);

      process.env.MISTBOARD_RATED_ENABLED = 'true';
      const bot = await create(ADMIN, { rated: true });
      assert.equal(bot.status, 501, bot.body);
      assert.deepEqual(JSON.parse(bot.body), { error: 'go_unsupported_surface' });
      assert.equal(bot.roomsAdded, 0, 'no rated bot room');

      const rated = await create(ADMIN, { mode: 'pvp', engineId: undefined, rated: true });
      assert.equal(rated.status, 201, rated.body);
      const ratedId = (JSON.parse(rated.body) as { roomId: string }).roomId;
      const ratedRoom = goRooms.get(ratedId);
      assert.equal(ratedRoom?.rated, true, 'a rated room between people');
      if (ratedRoom) clearTenantRuntimeTimers(ratedRoom as never);
      goRooms.delete(ratedId);
    } finally {
      if (before === undefined) delete process.env.MISTBOARD_RATED_ENABLED;
      else process.env.MISTBOARD_RATED_ENABLED = before;
    }
  });
});

// Through the real POST /api/rooms with a session cookie. The dispatcher hands
// a tenant no account for a casual request, so a gate that trusted the
// argument alone refused every admin in the browser while the direct calls
// above passed (found on the local pair, 2026-11-23).
type SessionRole = 'player' | 'admin' | null;

function mockSessions(t: TestContext): { role: SessionRole } {
  const session = { role: null as SessionRole };
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(async () => {
    for (const room of goRooms.values()) clearTenantRuntimeTimers(room as never);
    goRooms.clear();
    await close();
  });
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
    if (sql.includes('UPDATE account_sessions'))
      return {
        rows: session.role ? [{ id: args[0], handle: 'fixture', account_role: session.role }] : [],
      };
    if (sql.startsWith('INSERT INTO events')) return { rows: [] };
    if (sql.includes('room_seat_tokens') || sql.includes('room_deadlines')) return { rows: [] };
    assert.fail(`unexpected Go persistence operation: ${sql}`);
  });
  return session;
}

async function postRooms(
  role: SessionRole,
): Promise<{ status: number; body: { roomId?: string; error?: string } }> {
  const request = Readable.from([
    JSON.stringify({
      gameSpecId: GO_SPEC_ID,
      mode: 'pve',
      engineId: 'go-bot-level-3',
      preferredColor: 'black',
      timeControl: BLITZ,
    }),
  ]) as unknown as IncomingMessage;
  request.method = 'POST';
  request.headers = role ? { cookie: 'mistboard_session=fixture-user.fixture' } : {};
  let status = 0;
  let payload = '';
  const response = {
    writeHead: (code: number) => {
      status = code;
    },
    end: (chunk: string) => {
      payload += chunk;
    },
  } as unknown as ServerResponse;
  const ctx = {
    databaseRequired: false,
    refusesCreate: () => false,
    drainDeadlineMs: () => null,
    rooms: new Map(),
  } as unknown as HttpApiContext;
  assert.equal(await roomsRoute(ctx, request, response, '/api/rooms'), true);
  return { status, body: JSON.parse(payload) };
}

test('POST /api/rooms: the session decides; an admin cookie gets a room, others the 404', async (t) => {
  const session = mockSessions(t);
  await withFlag(undefined, async () => {
    for (const role of [null, 'player'] as const) {
      session.role = role;
      const refused = await postRooms(role);
      assert.equal(refused.status, 404, `${role ?? 'guest'}: ${JSON.stringify(refused.body)}`);
      assert.deepEqual(refused.body, { error: 'go_disabled' });
    }
    session.role = 'admin';
    const admitted = await postRooms('admin');
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
    assert.ok(admitted.body.roomId?.startsWith(goTenant.roomIdPrefix));
  });
});

test('create: the dev flag on admits a guest', async () => {
  await withFlag('true', async () => {
    const result = await create(null);
    assert.equal(result.status, 201, result.body);
    goRooms.delete((JSON.parse(result.body) as { roomId: string }).roomId);
  });
});

test('websocket: a live Go room refuses a guest and a non-admin, admits an admin', async () => {
  const reg = registration();
  const room = {
    id: 'go_gatelive',
    clients: new Set(),
    pendingWrites: Promise.resolve(),
  } as unknown as TenantManagedRoom;
  const rooms = goRooms as unknown as Map<string, TenantManagedRoom>;
  rooms.set(room.id, room);
  try {
    await withFlag(undefined, async () => {
      const refused = { kind: 'variant-tenant-unavailable', reason: 'game spec disabled' };
      for (const user of [null, PLAYER]) {
        assert.deepEqual(
          await resolveWebSocketLiveRuntime([reg], room.id, async () => user),
          refused,
          `${user?.accountRole ?? 'guest'} must not reach a live room`,
        );
      }
      assert.deepEqual(await resolveWebSocketLiveRuntime([reg], room.id), refused);
      const admitted = await resolveWebSocketLiveRuntime([reg], room.id, async () => ADMIN);
      assert.equal(admitted.kind, 'variant-tenant');
    });
  } finally {
    rooms.delete(room.id);
  }
});

test('websocket: a persisted Go room id hydrates for an admin only', async () => {
  const reg = registration();
  await withFlag(undefined, async () => {
    for (const user of [null, PLAYER]) {
      assert.deepEqual(
        await resolveWebSocketLiveRuntime([reg], 'go_gatepersisted', async () => user),
        { kind: 'variant-tenant-unavailable', reason: 'game spec disabled' },
      );
    }
    assert.deepEqual(
      await resolveWebSocketLiveRuntime([reg], 'go_gatepersisted', async () => ADMIN),
      { kind: 'variant-tenant-unavailable', reason: 'room unavailable' },
    );
  });
});

// Go has a lobby since #1231, but only behind the dev flag: the lobby route and
// the live friend challenge both admit on enabled(), which is the flag alone.
// With the flag off, which is prod, an admin included, neither door opens and
// no ticket is made. With it on, a casual challenge is accepted and a rated
// one goes through the shared rated checks (go-lobby.test.ts posts and
// accepts the seeks).
async function postLobby(body: Record<string, unknown>): Promise<{ status: number; body: string }> {
  const request = Readable.from([JSON.stringify(body)]) as unknown as IncomingMessage;
  request.method = 'POST';
  request.headers = { cookie: 'mistboard_session=fixture-user.fixture' };
  const response = captureResponse();
  const ctx = { lobbyTickets: new Map() } as unknown as HttpApiContext;
  assert.equal(await lobbyRoute(ctx, request, response, '/api/lobby'), true);
  return { status: response.status ?? 0, body: response.body };
}

test('real-time seeks and challenges: shut with the flag off, admin included; open with it on', async (t) => {
  const session = mockSessions(t);
  session.role = 'admin';
  const seek = { gameSpecId: GO_SPEC_ID, timeControl: BLITZ };
  const terms = (rated: boolean) => ({
    gameSpecId: GO_SPEC_ID,
    timeControl: BLITZ,
    rated,
    preferredColor: 'random' as const,
  });
  const before = process.env.MISTBOARD_RATED_ENABLED;
  delete process.env.MISTBOARD_RATED_ENABLED;
  try {
    await withFlag(undefined, async () => {
      for (const rated of [false, true]) {
        const refused = await postLobby({ ...seek, rated });
        assert.equal(refused.status, 404, refused.body);
        assert.deepEqual(JSON.parse(refused.body), { error: 'go_disabled' });
        assert.equal(
          await liveInviteTermsError(ADMIN, { ...ADMIN, id: 'admin-2' }, terms(rated)),
          'unsupported_game_spec',
          `live friend challenge with the flag off, rated ${rated}`,
        );
      }
    });
    await withFlag('true', async () => {
      // The rated switch is off here, so a rated seek is refused by the shared
      // rated check, not by a Go one.
      const refused = await postLobby({ ...seek, rated: true });
      assert.equal(refused.status, 403, refused.body);
      assert.deepEqual(JSON.parse(refused.body), { error: 'rated_disabled' });
      const sender = ADMIN;
      const target = { ...ADMIN, id: 'admin-2' };
      assert.equal(await liveInviteTermsError(sender, target, terms(false)), null);
      assert.equal(await liveInviteTermsError(sender, target, terms(true)), 'rated_disabled');
      process.env.MISTBOARD_RATED_ENABLED = 'true';
      assert.equal(await liveInviteTermsError(sender, target, terms(true)), null);
    });
  } finally {
    if (before === undefined) delete process.env.MISTBOARD_RATED_ENABLED;
    else process.env.MISTBOARD_RATED_ENABLED = before;
  }
  // A correspondence seek and a correspondence friend challenge share this
  // check: launched Go is on the public eligible list, not the role-gated one.
  assert.equal(CORRESPONDENCE_ELIGIBLE_SPECS.has(GO_SPEC_ID), true);
  assert.equal(CORRESPONDENCE_RESTRICTED_SPECS.has(GO_SPEC_ID), false);
  assert.equal(
    CORRESPONDENCE_RESTRICTED_SPECS.has('ffq-banqi'),
    true,
    'planted: a hidden variant stays role gated',
  );
});

test('listings: launched Go is listed; every list helper drops it when its spec is hidden', async (t) => {
  assert.equal(isUnlistedPlaytestGame({ roomId: 'go_listed', variant: GO_SPEC_ID }), false);
  assert.doesNotMatch(notHiddenPlaytestGame('g'), /'go'/);

  // Planted: the same helpers with the spec put back to hidden.
  const spec = gameSpecForId(GO_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'hidden';
  t.after(() => {
    spec.publicSurface = surface;
  });
  const go = { roomId: 'go_listed', variant: GO_SPEC_ID };
  const xiangqi = { roomId: 'xq_listed', variant: 'xiangqi' };
  assert.equal(isGoGame(go), true);
  assert.equal(isGoGame({ roomId: 'anything', gameSpecId: GO_SPEC_ID }), true);
  assert.equal(isGoGame(xiangqi), false);

  // In-memory lists (watch, current games, live stats, replayable rows).
  assert.equal(isUnlistedPlaytestGame(go), true);
  assert.equal(isUnlistedPlaytestGame({ roomId: 'go_by_prefix_only' }), true);
  assert.equal(isUnlistedPlaytestGame(xiangqi), false, 'planted: a public variant stays listed');
  const deps = {
    registrationForRoomId: () => null,
    loadRoomsEvents: async () => new Map(),
    gamePageUrl: () => '/game/x',
  };
  assert.deepEqual(
    (await filterReplayableGames([go, xiangqi], deps)).map((row) => row.roomId),
    ['xq_listed'],
  );
  assert.deepEqual(
    (await markUnavailableGames([go, xiangqi], deps)).map((row) => row.roomId),
    ['xq_listed'],
    'a profile list as others see it carries no Go game',
  );

  // SQL lists (recent, profile, search, facets) share one clause.
  const clause = notHiddenPlaytestGame('g');
  assert.match(clause, /NOT IN \([^)]*'go'/, clause);
});

// A finished Go game links to its review (crosstable rows), in step with the
// web registry; the page and its API are admin only (go-http.test.ts). Its
// share card is served only behind the same gate, never public while Go is
// hidden (go-game-card.test.ts).
test('a finished Go game reviews at /go/game, with a gated share card', () => {
  assert.equal(registration().finishedGameOpensRoom, undefined);
  assert.equal(registration().reviewRouteBase, '/go/game');
  assert.equal(registration().card?.layout, 'go');
});
