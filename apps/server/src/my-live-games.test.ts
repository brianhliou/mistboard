import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test, { beforeEach } from 'node:test';
import { FFQ_BANQI_SPEC_ID } from '@mistboard/game';
import {
  collectGamesInProgress,
  findLiveBotGame,
  type GameInProgress,
  MAX_GUEST_ROOMS,
  parseGuestSeats,
  RESUME_WINDOW_MS,
} from './my-live-games.js';
import { tryHandle } from './routes/games-in-progress.js';
import type { HttpApiContext } from './routes/lib.js';
import type { Room } from './server-types.js';
import {
  registerVariantTenant,
  type TenantManagedRoom,
  type VariantTenantRegistration,
} from './variant-tenant/registry.js';

// Fake tenants (current-games.test.ts pattern: the registry has no unregister,
// so register once and clear the room maps per test).
const ENGINE_PREFIX = 'fake-engine-';
const tenantRooms: Record<string, Map<string, TenantManagedRoom>> = {
  'dark-xiangqi': new Map(),
  jieqi: new Map(),
  banqi: new Map(),
  xiangqi: new Map(),
  [FFQ_BANQI_SPEC_ID]: new Map(),
};
const prefixes: Record<string, string> = {
  'dark-xiangqi': 'gpf_',
  jieqi: 'gpj_',
  banqi: 'gpb_',
  xiangqi: 'gpx_',
  [FFQ_BANQI_SPEC_ID]: 'ffq_',
};

for (const [gameSpecId, rooms] of Object.entries(tenantRooms)) {
  registerVariantTenant({
    kind: `fake-${gameSpecId}`,
    gameSpecId,
    roomIdPrefix: prefixes[gameSpecId],
    isEngineClientId: (clientId: string | undefined) =>
      clientId?.startsWith(ENGINE_PREFIX) ?? false,
    engineDisplayName: (clientId: string) => `Engine ${clientId.slice(ENGINE_PREFIX.length)}`,
    enabled: () => true,
    rooms,
    activeGameCount: () => 0,
  } as unknown as VariantTenantRegistration);
}

const NOW = 1_800_000_000_000;
const LIVE_TC = { initialMs: 300_000, incrementMs: 3_000 };
const CORR_TC = { initialMs: 86_400_000, incrementMs: 0, daysPerMove: 1 };
// Planted in every fixture's hidden state: no response may carry it.
const SECRET = 'SECRET-PIECE-DATA';

type SeatToken = {
  userId?: string | null;
  deviceId?: string | null;
  userHandle?: string | null;
  userDisplayName?: string | null;
  revokedAt?: Date | null;
};

function tenantRoom(args: {
  gameSpecId: string;
  id: string;
  status?: 'playing' | 'finished' | 'waiting';
  turn?: string;
  seats?: Record<string, string>;
  seatTokens?: Record<string, SeatToken>;
  lastEventAt?: number;
  timeControl?: { initialMs: number; incrementMs: number; daysPerMove?: number };
  paused?: boolean;
}): TenantManagedRoom {
  const lastEventAt = args.lastEventAt ?? NOW - 1_000;
  const room = {
    id: args.id,
    clients: [],
    events: [
      { type: 'room-created', at: lastEventAt - 60_000, deal: SECRET },
      { type: 'move-played', at: lastEventAt, move: SECRET },
    ],
    projection: {
      state: {
        status: { type: args.status ?? 'playing', turn: args.turn ?? 'red' },
        moveNumber: 6,
        board: [[{ piece: SECRET, hidden: SECRET }]],
        fen: SECRET,
        hiddenPool: [SECRET],
      },
      seats: args.seats ?? { black: 'client-b', red: 'client-a' },
      rated: false,
      timeControl: args.timeControl ?? LIVE_TC,
      ...(args.paused ? { paused: true } : {}),
    },
    seatTokens: args.seatTokens ?? {
      red: { userDisplayName: 'Ada', userHandle: 'ada', userId: 'user-a' },
      black: { userDisplayName: 'Bo', userHandle: 'bo', userId: 'user-b' },
    },
    pendingWrites: Promise.resolve(),
  };
  tenantRooms[args.gameSpecId]?.set(args.id, room as unknown as TenantManagedRoom);
  return room as unknown as TenantManagedRoom;
}

function chessRoom(args: { id: string; turn: 'white' | 'black'; gameSpecId?: string }): Room {
  return {
    id: args.id,
    mode: 'pvp',
    gameSpecId: args.gameSpecId ?? 'dark-chess',
    events: [{ type: 'move-played', at: NOW - 1_000, move: SECRET }],
    clients: [],
    timeControl: LIVE_TC,
    projection: {
      state: { status: { type: 'playing', turn: args.turn }, board: SECRET },
      seats: { white: 'client-w', black: 'client-k' },
    },
    seatTokens: {
      white: { userDisplayName: 'Wen', userHandle: 'wen', userId: 'user-a', revokedAt: null },
      black: { userDisplayName: null, userHandle: null, userId: null, revokedAt: null },
    },
  } as unknown as Room;
}

function context(chess: Room[] = []): HttpApiContext {
  return { rooms: new Map(chess.map((room) => [room.id, room])) } as unknown as HttpApiContext;
}

function collect(
  viewer: Partial<Parameters<typeof collectGamesInProgress>[1]>,
  ctx = context(),
): GameInProgress[] {
  return collectGamesInProgress(
    ctx,
    { ffqAdmitted: false, guestSeats: [], userId: null, ...viewer },
    NOW,
  );
}

beforeEach(() => {
  for (const rooms of Object.values(tenantRooms)) rooms.clear();
});

test('hidden-info: the whole payload for fog, jieqi and banqi rooms carries no piece data', async () => {
  tenantRoom({ gameSpecId: 'dark-xiangqi', id: 'gpf_1' });
  tenantRoom({ gameSpecId: 'jieqi', id: 'gpj_1', turn: 'black' });
  tenantRoom({ gameSpecId: 'banqi', id: 'gpb_1' });
  const ctx = context([chessRoom({ id: 'chess1', turn: 'white' })]);

  const response = await get(ctx, '?rooms=gpb_1:black', { id: 'user-a', accountRole: 'player' });
  assert.equal(response.status, 200);
  assert.ok(!response.body.includes(SECRET), response.body);
  for (const forbidden of ['board', 'fen', 'piece', 'events', 'state', 'token', 'userId']) {
    assert.ok(!response.body.includes(`"${forbidden}`), `${forbidden} in ${response.body}`);
  }
  const { games } = JSON.parse(response.body) as { games: GameInProgress[] };
  assert.deepEqual(games.map((game) => game.roomId).sort(), ['chess1', 'gpb_1', 'gpf_1', 'gpj_1']);
  // Exactly these keys, nothing riding along.
  for (const game of games) {
    assert.deepEqual(Object.keys(game).sort(), [
      'gameSpecId',
      'opponents',
      'roomId',
      'url',
      'yourTurn',
    ]);
    for (const opponent of game.opponents) {
      assert.deepEqual(Object.keys(opponent).sort(), ['botId', 'isEngine', 'name']);
    }
  }
});

test('signed in: lists the account rooms with opponent and turn, not another account rooms', () => {
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_mine', turn: 'red' });
  tenantRoom({
    gameSpecId: 'jieqi',
    id: 'gpj_mine',
    turn: 'red',
    seatTokens: {
      black: { userDisplayName: 'Ada', userHandle: 'ada', userId: 'user-a' },
      red: { userDisplayName: 'Cy', userHandle: 'cy', userId: 'user-c' },
    },
  });
  tenantRoom({
    gameSpecId: 'xiangqi',
    id: 'gpx_theirs',
    seatTokens: {
      black: { userDisplayName: 'Di', userHandle: 'di', userId: 'user-d' },
      red: { userDisplayName: 'Cy', userHandle: 'cy', userId: 'user-c' },
    },
  });
  const games = collect({ userId: 'user-a' });
  assert.deepEqual(
    games.map((game) => [game.roomId, game.opponents[0]?.name, game.yourTurn]).sort(),
    [
      ['gpj_mine', 'Cy', false],
      ['gpx_mine', 'Bo', true],
    ],
  );
  assert.equal(games[0]?.url, `/room/${games[0]?.roomId}`);
});

test('a revoked seat token does not count as the account seat', () => {
  tenantRoom({
    gameSpecId: 'xiangqi',
    id: 'gpx_revoked',
    seatTokens: {
      red: {
        userDisplayName: 'Ada',
        userHandle: 'ada',
        userId: 'user-a',
        revokedAt: new Date(NOW),
      },
      black: { userDisplayName: 'Bo', userHandle: 'bo', userId: 'user-b' },
    },
  });
  assert.deepEqual(collect({ userId: 'user-a' }), []);
});

test('finished, waiting, paused, correspondence and stale rooms are excluded', () => {
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_finished', status: 'finished' });
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_waiting', status: 'waiting' });
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_paused', paused: true });
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_corr', timeControl: CORR_TC });
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_stale', lastEventAt: NOW - RESUME_WINDOW_MS - 1 });
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_live' });
  const ids = ['gpx_finished', 'gpx_waiting', 'gpx_paused', 'gpx_corr', 'gpx_stale', 'gpx_live'];
  assert.deepEqual(
    collect({ userId: 'user-a' }).map((game) => game.roomId),
    ['gpx_live'],
  );
  assert.deepEqual(
    collect({ guestSeats: ids.map((roomId) => ({ roomId, seat: 'red' })) }).map(
      (game) => game.roomId,
    ),
    ['gpx_live'],
  );
});

test('guest check returns only rooms still live, for a seat that exists, ignoring unknown rooms', () => {
  tenantRoom({ gameSpecId: 'banqi', id: 'gpb_live', turn: 'black', seatTokens: {} });
  tenantRoom({ gameSpecId: 'banqi', id: 'gpb_done', status: 'finished', seatTokens: {} });
  const games = collect({
    guestSeats: [
      { roomId: 'gpb_live', seat: 'black' },
      { roomId: 'gpb_done', seat: 'red' },
      { roomId: 'gpb_missing', seat: 'red' },
      { roomId: 'gpb_live', seat: 'blue' },
    ],
  });
  assert.deepEqual(games, [
    {
      gameSpecId: 'banqi',
      opponents: [{ botId: null, isEngine: false, name: null }],
      roomId: 'gpb_live',
      url: '/room/gpb_live',
      yourTurn: true,
    },
  ]);
  // A seat the room does not have names nothing.
  assert.deepEqual(collect({ guestSeats: [{ roomId: 'gpb_live', seat: 'blue' }] }), []);
});

test('a bot opponent is named and marked as an engine; an engine seat is never "yours"', () => {
  tenantRoom({
    gameSpecId: 'xiangqi',
    id: 'gpx_bot',
    seats: { black: `${ENGINE_PREFIX}l5`, red: 'client-a' },
    seatTokens: { red: { userDisplayName: 'Ada', userHandle: 'ada', userId: 'user-a' } },
    turn: 'black',
  });
  const [game] = collect({ userId: 'user-a' });
  assert.equal(game?.opponents[0]?.isEngine, true);
  assert.equal(game?.opponents[0]?.name, 'Engine l5');
  assert.equal(game?.yourTurn, false);
  assert.deepEqual(collect({ guestSeats: [{ roomId: 'gpx_bot', seat: 'black' }] }), []);
});

test('unknown variant ids fail closed', () => {
  const ctx = context([
    chessRoom({ id: 'chess-unknown', turn: 'white', gameSpecId: 'not-a-variant' }),
  ]);
  assert.deepEqual(collect({ userId: 'user-a' }, ctx), []);
  assert.deepEqual(collect({ guestSeats: [{ roomId: 'chess-unknown', seat: 'white' }] }, ctx), []);
});

test('FFQ banqi rooms are listed only for a viewer it admits', () => {
  tenantRoom({ gameSpecId: FFQ_BANQI_SPEC_ID, id: 'ffq_1' });
  assert.deepEqual(collect({ userId: 'user-a' }), []);
  assert.deepEqual(collect({ guestSeats: [{ roomId: 'ffq_1', seat: 'red' }] }), []);
  assert.deepEqual(
    collect({ userId: 'user-a', ffqAdmitted: true }).map((game) => game.roomId),
    ['ffq_1'],
  );
});

test('account and guest answers merge one entry per room', () => {
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_both' });
  const games = collect({ userId: 'user-a', guestSeats: [{ roomId: 'gpx_both', seat: 'red' }] });
  assert.equal(games.length, 1);
});

test('parseGuestSeats drops malformed pairs and caps the list', () => {
  assert.deepEqual(parseGuestSeats(null), []);
  assert.deepEqual(parseGuestSeats('a1:red,bad,:red,x:RED,y:red:z,a1:black,../x:red,b2:black'), [
    { roomId: 'a1', seat: 'red' },
    { roomId: 'b2', seat: 'black' },
  ]);
  const many = Array.from({ length: 40 }, (_, index) => `r${index}:red`).join(',');
  assert.equal(parseGuestSeats(many).length, MAX_GUEST_ROOMS);
});

test('route: GET only, private no-store, guest answer when the account lookup throws', async () => {
  tenantRoom({ gameSpecId: 'xiangqi', id: 'gpx_route' });
  const ok = await get(context(), '?rooms=gpx_route:red', null);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'private, no-store');
  assert.equal((JSON.parse(ok.body) as { games: unknown[] }).games.length, 1);

  const failing = await get(context(), '?rooms=gpx_route:red', 'throw');
  assert.equal(failing.status, 200);
  assert.equal((JSON.parse(failing.body) as { games: unknown[] }).games.length, 1);

  const post = await get(context(), '', null, 'POST');
  assert.equal(post.status, 405);
});

type Captured = { body: string; status: number | null; headers: Record<string, string> };

async function get(
  ctx: HttpApiContext,
  query: string,
  account: { id: string; accountRole: 'player' | 'admin' } | null | 'throw',
  method = 'GET',
): Promise<Captured> {
  const capture: Captured = { body: '', headers: {}, status: null };
  const response = {
    setHeader(name: string, value: string) {
      capture.headers[name.toLowerCase()] = value;
    },
    writeHead(status: number, headers?: Record<string, string>) {
      capture.status = status;
      for (const [name, value] of Object.entries(headers ?? {})) {
        capture.headers[name.toLowerCase()] = value;
      }
      return response;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return response;
    },
  } as unknown as ServerResponse;
  const url = `/api/games/in-progress${query}`;
  const handled = await tryHandle(
    ctx,
    { method, url, headers: {} } as unknown as IncomingMessage,
    response,
    '/api/games/in-progress',
    new URL(url, 'http://localhost'),
    {
      currentAccountUser: async () => {
        if (account === 'throw') throw new Error('db down');
        return account;
      },
      now: () => NOW,
    },
  );
  assert.equal(handled, true);
  return capture;
}

// One live bot game at a time (#1459): the lookup the room create route asks.
function botRoom(
  id: string,
  token: SeatToken,
  extra: Partial<Parameters<typeof tenantRoom>[0]> = {},
) {
  return tenantRoom({
    gameSpecId: 'banqi',
    id,
    seats: { red: 'client-a', black: `${ENGINE_PREFIX}L3` },
    seatTokens: { red: token },
    ...extra,
  });
}

test('findLiveBotGame: an account or guest browser with a live bot game gets that game', () => {
  botRoom('gpb_bot', { userId: 'user-a', deviceId: 'device-aaaa1' });
  tenantRoom({
    gameSpecId: 'jieqi',
    id: 'gpj_guest',
    seats: { red: 'client-g', black: `${ENGINE_PREFIX}L1` },
    seatTokens: { red: { deviceId: 'device-guest1' } },
  });
  const ctx = context();

  assert.equal(findLiveBotGame(ctx, { userId: 'user-a', deviceId: null }, NOW)?.roomId, 'gpb_bot');
  const guest = findLiveBotGame(ctx, { userId: null, deviceId: 'device-guest1' }, NOW);
  assert.equal(guest?.roomId, 'gpj_guest');
  assert.equal(guest?.url, '/room/gpj_guest');
  // A signed-in requester is matched by account, never by a browser id it shares.
  assert.equal(findLiveBotGame(ctx, { userId: 'user-z', deviceId: 'device-guest1' }, NOW), null);
  assert.equal(findLiveBotGame(ctx, { userId: null, deviceId: 'device-other' }, NOW), null);
  assert.equal(findLiveBotGame(ctx, { userId: null, deviceId: null }, NOW), null);
});

test('findLiveBotGame: PvP, correspondence, finished, paused and stale bot games do not count', () => {
  // PvP against another person (default fixture seats are two humans).
  tenantRoom({ gameSpecId: 'banqi', id: 'gpb_pvp' });
  botRoom('gpb_corr', { userId: 'user-a' }, { timeControl: CORR_TC });
  botRoom('gpb_done', { userId: 'user-a' }, { status: 'finished' });
  botRoom('gpb_paused', { userId: 'user-a' }, { paused: true });
  botRoom('gpb_stale', { userId: 'user-a' }, { lastEventAt: NOW - RESUME_WINDOW_MS - 1 });
  assert.equal(
    findLiveBotGame(
      context([chessRoom({ id: 'chess-pvp', turn: 'white' })]),
      { userId: 'user-a' },
      NOW,
    ),
    null,
  );
});

test('findLiveBotGame: an engine-only room (EvE) has no human seat to match', () => {
  tenantRoom({
    gameSpecId: 'banqi',
    id: 'gpb_eve',
    seats: { red: `${ENGINE_PREFIX}L1`, black: `${ENGINE_PREFIX}L2` },
    seatTokens: {},
  });
  assert.equal(findLiveBotGame(context(), { userId: null, deviceId: 'device-aaaa1' }, NOW), null);
});
