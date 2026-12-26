import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test, { beforeEach } from 'node:test';
import { clearPresence, PRESENCE_TTL_MS, touchPresence } from './presence.js';
import type { HttpApiContext } from './routes/lib.js';
import { tryHandle } from './routes/meta.js';
import type { Client, Room } from './server-types.js';
import {
  registerVariantTenant,
  type TenantManagedRoom,
  type VariantTenantRegistration,
} from './variant-tenant/registry.js';

// One shared fake tenant: the registry has no unregister, so tests reuse a
// single registration and reset its mutable contents between tests.
const fakeTenantRooms = new Map<string, TenantManagedRoom>();
let fakeTenantActiveGames = 0;
registerVariantTenant({
  kind: 'test-tenant',
  gameSpecId: 'xiangqi',
  roomIdPrefix: 'ttest_',
  enabled: () => true,
  rooms: fakeTenantRooms,
  activeGameCount: () => fakeTenantActiveGames,
} as unknown as VariantTenantRegistration);

function tenantRoom(
  id: string,
  clients: Array<{ id?: string; userId?: string | null; seat?: string }>,
  status: 'playing' | 'waiting' = 'waiting',
): TenantManagedRoom {
  return {
    id,
    clients: clients.map((c) => ({ socket: { close() {}, send() {} }, ...c })),
    projection: {
      state: { status: { type: status } },
      seats: { red: 'seat-red', black: 'seat-black' },
    },
    pendingWrites: Promise.resolve(),
  };
}

beforeEach(() => {
  clearPresence();
  fakeTenantRooms.clear();
  fakeTenantActiveGames = 0;
});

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

function getRequest(): IncomingMessage {
  return { method: 'GET', headers: {} } as unknown as IncomingMessage;
}

// Only the bits the live-stats handler reads: a connection identity (id +
// optional userId), a seat, and the room's playing status. Both seats are filled
// unless a test says otherwise: a room with an empty one is not a game in play.
const BOTH_SEATS = { white: 'seat-white', black: 'seat-black' };
function client(id: string, userId: string | null = null, seat = 'spectator'): Client {
  return { id, userId, seat } as unknown as Client;
}

function room(status: 'playing' | 'waiting', clients: Client[], mode: Room['mode'] = 'pvp'): Room {
  return {
    clients: new Set(clients),
    events: [],
    gameSpecId: 'dark-chess',
    mode,
    projection: {
      seats:
        mode === 'eve' ? { white: 'python-misty-a', black: 'python-misty-b' } : { ...BOTH_SEATS },
      variant: 'dark-chess',
      state: { status: { type: status } },
    },
    seatTokens: {},
  } as unknown as Room;
}

function liveStatsContext(rooms: Map<string, Room>): HttpApiContext {
  return { rooms } as unknown as HttpApiContext;
}

type LiveStats = {
  playing: number;
  online: number;
  playersOnline: number;
  playingBySpec: Record<string, number>;
};

async function liveStats(rooms: Map<string, Room>): Promise<LiveStats> {
  const response = captureResponse();
  const handled = await tryHandle(
    liveStatsContext(rooms),
    getRequest(),
    response,
    '/api/live-stats',
    new URL('http://localhost/api/live-stats'),
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  return JSON.parse(response.body) as LiveStats;
}

test('live-stats counts a signed-in user once across multiple rooms/tabs', async () => {
  // Same user (userId "u1") connected from two different rooms, each with its
  // own per-room client id — the inflation this fix targets.
  const rooms = new Map<string, Room>([
    ['a', room('playing', [client('room-a-client', 'u1')])],
    ['b', room('waiting', [client('room-b-client', 'u1')])],
  ]);
  const stats = await liveStats(rooms);
  assert.equal(stats.online, 1);
  assert.equal(stats.playing, 1);
});

test('live-stats counts distinct signed-in users separately', async () => {
  const rooms = new Map<string, Room>([
    ['a', room('playing', [client('ca', 'u1'), client('cb', 'u2')])],
  ]);
  const stats = await liveStats(rooms);
  assert.equal(stats.online, 2);
  assert.equal(stats.playing, 1);
});

test('live-stats dedupes anonymous connections by per-room client id', async () => {
  // Two tabs of the same room share a localStorage client id; a third anon
  // connection in another room is a distinct identity.
  const rooms = new Map<string, Room>([
    ['a', room('playing', [client('anon-room-a'), client('anon-room-a')])],
    ['b', room('waiting', [client('anon-room-b')])],
  ]);
  const stats = await liveStats(rooms);
  assert.equal(stats.online, 2);
});

test('live-stats counts PvP and PvE games, and leaves engine-only rooms out as /games does', async () => {
  // The number links to /games, which never lists an all-engine room. A
  // spectator watching one is a real human and still counts as online.
  const rooms = new Map<string, Room>([
    ['pvp', room('playing', [client('a', 'u1'), client('b', 'u2')], 'pvp')],
    ['pve', room('playing', [client('c', 'u3')], 'pve')],
    ['eve', room('playing', [client('spectator', 'u4')], 'eve')],
  ]);
  const stats = await liveStats(rooms);
  assert.equal(stats.playing, 2); // pvp + pve
  assert.equal(stats.online, 4); // every connected human, spectator included
});

// A room whose status is 'playing' is not automatically a game in play: it
// stays 'playing' while paused and while abandoned, and the reapers cannot claim
// every abandoned room (variant-tenant/reaper-coverage.test.ts). Counting raw
// status put dead rooms on the landing page — prod served "7 games in play"
// against 0 players online and nothing featurable on TV. The count now shares
// the deploy gate's classifier, so all three surfaces agree.
function agedRoom(
  lastEventAgoMs: number,
  options: { paused?: boolean; daysPerMove?: number } = {},
): Room {
  const timeControl = options.daysPerMove
    ? {
        initialMs: options.daysPerMove * 86_400_000,
        incrementMs: 0,
        daysPerMove: options.daysPerMove,
      }
    : null;
  return {
    clients: new Set<Client>(),
    gameSpecId: 'dark-chess',
    mode: 'pvp',
    events: [{ at: Date.now() - lastEventAgoMs }],
    seatTokens: {},
    timeControl,
    projection: {
      seats: { ...BOTH_SEATS },
      paused: options.paused ?? false,
      state: { status: { type: 'playing' } },
      timeControl,
    },
  } as unknown as Room;
}

// A 10+5 (rapid) room whose last move was `lastMoveAgoMs` ago, with a reconnect
// 30 s ago: recent enough for the deploy gate's 10-minute idle rule to call it
// in play, which is how an abandoned guest tab looked on prod (2026-10-23).
function rapidRoom(lastMoveAgoMs: number): Room {
  const now = Date.now();
  const timeControl = { initialMs: 600_000, incrementMs: 5_000 };
  return {
    clients: new Set<Client>(),
    gameSpecId: 'dark-chess',
    mode: 'pve',
    events: [
      { type: 'move-played', at: now - lastMoveAgoMs },
      { type: 'client-joined', at: now - 30_000 },
    ],
    seatTokens: {},
    timeControl,
    projection: {
      paused: false,
      seats: { ...BOTH_SEATS },
      state: { status: { type: 'playing' } },
      timeControl,
    },
  } as unknown as Room;
}

test('live-stats drops a live game past the /games stale-move window', async () => {
  // The homepage "N games in play" links to /games, which stops listing a rapid
  // game 5 minutes after its last move. The count kept those rooms until the
  // gate's 10-minute idle cutoff: prod read 6 in play against 2 listed.
  const stats = await liveStats(
    new Map<string, Room>([
      ['moving', rapidRoom(60_000)],
      ['abandoned', rapidRoom(6 * 60_000)],
    ]),
  );
  assert.equal(stats.playing, 1);
});

test('live-stats excludes abandoned rooms that no reaper has claimed', async () => {
  const stats = await liveStats(
    new Map<string, Room>([
      ['fresh', agedRoom(5_000)],
      ['abandoned', agedRoom(60 * 60_000)],
    ]),
  );
  assert.equal(stats.playing, 1);
});

test('live-stats excludes paused rooms, which keep status playing', async () => {
  const stats = await liveStats(
    new Map<string, Room>([['paused', agedRoom(5_000, { paused: true })]]),
  );
  assert.equal(stats.playing, 0);
});

test('live-stats counts a quiet correspondence game, which is genuinely in play', async () => {
  // The freshness rule must not reach days-per-move rooms: going hours without
  // an event is how correspondence is played, and filtering on it would
  // undercount every correspondence game on the site.
  const stats = await liveStats(
    new Map<string, Room>([['corr', agedRoom(6 * 60 * 60_000, { daysPerMove: 3 })]]),
  );
  assert.equal(stats.playing, 1);
});

test('live-stats keeps signed-in and anonymous id spaces separate', async () => {
  // A userId and a client id with the same raw string must not collapse.
  const rooms = new Map<string, Room>([
    ['a', room('playing', [client('shared', 'shared'), client('shared')])],
  ]);
  const stats = await liveStats(rooms);
  assert.equal(stats.online, 2);
});

// playingBySpec feeds the homepage's per-variant "N playing": it counts the
// people seated in rooms genuinely in play, one per occupied seat, so a game
// between two guests reads 2, a bot game 1, and an EvE bakeoff room
// (spectated or not) never makes a variant look busy.
test('live-stats playingBySpec counts seated people in in-play rooms, per spec', async () => {
  const rooms = new Map<string, Room>([
    ['pvp', room('playing', [client('a', 'u1', 'white'), client('b', 'u2', 'black')], 'pvp')],
    ['guest-pve', room('playing', [client('g1', null, 'white')], 'pve')],
    ['eve', room('playing', [client('watcher', 'u4')], 'eve')],
    ['lobby', room('waiting', [client('w', 'u5', 'white')], 'pvp')],
  ]);
  fakeTenantRooms.set(
    'ttest_1',
    tenantRoom('ttest_1', [{ id: 'tc1', userId: 'u6', seat: 'red' }], 'playing'),
  );
  fakeTenantRooms.set(
    'ttest_2',
    tenantRoom('ttest_2', [{ id: 'tc2', userId: null, seat: 'spectator' }], 'playing'),
  );
  fakeTenantRooms.set('ttest_3', tenantRoom('ttest_3', [], 'playing'));
  const stats = await liveStats(rooms);
  // pvp 2 + guest-pve 1; the tenant room has one seated player.
  assert.deepEqual(stats.playingBySpec, { 'dark-chess': 3, xiangqi: 1 });
  // The headline count is games, not people: 2 legacy rooms and 3 tenant ones.
  assert.equal(stats.playing, 5);
});

test('live-stats playingBySpec counts two guests in one game as 2 and two tabs on one seat once', async () => {
  fakeTenantRooms.set(
    'ttest_guests',
    tenantRoom(
      'ttest_guests',
      [
        { id: 'g-red', userId: null, seat: 'red' },
        { id: 'g-black', userId: null, seat: 'black' },
        { id: 'g-black', userId: null, seat: 'black' },
        { id: 'watcher', userId: null, seat: 'spectator' },
      ],
      'playing',
    ),
  );
  const stats = await liveStats(new Map<string, Room>());
  assert.deepEqual(stats.playingBySpec, { xiangqi: 2 });
});

test('live-stats playingBySpec leaves out paused rooms and omits zero entries', async () => {
  const paused = agedRoom(5_000, { paused: true });
  (paused.clients as Set<Client>).add(client('p1', 'u1', 'white'));
  const stats = await liveStats(new Map<string, Room>([['paused', paused]]));
  assert.deepEqual(stats.playingBySpec, {});
});

// ── /api/play/variant-order ─────────────────────────────────────────────────

test('live-stats reports null game totals without a database', async () => {
  // The homepage counters read the totals from this endpoint; without
  // persistence they are null (the client then keeps its last values) rather
  // than a misleading zero.
  const body = (await liveStats(new Map())) as LiveStats & {
    totalCompletedGames: number | null;
    last30dCompletedGames: number | null;
  };
  assert.equal(body.totalCompletedGames, null);
  assert.equal(body.last30dCompletedGames, null);
});

test('play/variant-order returns an empty order without a database', async () => {
  const response = captureResponse();
  const handled = await tryHandle(
    liveStatsContext(new Map()),
    getRequest(),
    response,
    '/api/play/variant-order',
    new URL('http://localhost/api/play/variant-order'),
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body) as {
    order: string[];
    windowDays: number;
    computedAt: string;
  };
  assert.deepEqual(body.order, []);
  assert.equal(body.windowDays, 28);
  assert.ok(!Number.isNaN(Date.parse(body.computedAt)));
});

// ── /api/players/online ─────────────────────────────────────────────────────

type OnlinePlayers = {
  players: Array<{
    handle: string;
    displayName: string;
    flair: string | null;
    rating: { variant: string; eloRating: number; provisional: boolean } | null;
    playing: boolean;
    champions: Array<{ variant: string; timeClass: string }>;
  }>;
  count: number;
  anonymousOnline: number;
};

async function onlinePlayers(rooms: Map<string, Room> = new Map()): Promise<OnlinePlayers> {
  const response = captureResponse();
  const handled = await tryHandle(
    liveStatsContext(rooms),
    getRequest(),
    response,
    '/api/players/online',
    new URL('http://localhost/api/players/online'),
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  return JSON.parse(response.body) as OnlinePlayers;
}

function presenceUser(id: string, handle: string) {
  return { id, handle, displayName: handle };
}

test('players/online lists recently seen users sorted by handle', async () => {
  clearPresence();
  touchPresence(presenceUser('u1', 'zoe'));
  touchPresence(presenceUser('u2', 'amir'));
  const result = await onlinePlayers();
  assert.deepEqual(
    result.players.map((p) => p.handle),
    ['amir', 'zoe'],
  );
  assert.equal(result.count, 2);
  // Without persistence there is no rating lookup; the field is still present.
  assert.equal(result.players[0]!.rating, null);
  // Nor a champion lookup: the crown field is present and empty, never missing.
  assert.deepEqual(result.players[0]!.champions, []);
  // Nor a flair lookup (the inbox's avatar, #1429): present and null.
  assert.equal(result.players[0]!.flair, null);
});

test('players/online drops users past the presence TTL', async () => {
  clearPresence();
  touchPresence(presenceUser('u1', 'stale'), Date.now() - PRESENCE_TTL_MS - 1_000);
  touchPresence(presenceUser('u2', 'fresh'));
  const result = await onlinePlayers();
  assert.deepEqual(
    result.players.map((p) => p.handle),
    ['fresh'],
  );
});

test('players/online keeps a silent open-socket player listed past the TTL', async () => {
  // A player mid-game holds a WebSocket but may make no authed HTTP request
  // for longer than the TTL. Their live room connection must refresh presence.
  clearPresence();
  touchPresence(presenceUser('u1', 'marathoner'), Date.now() - PRESENCE_TTL_MS - 1_000);
  const rooms = new Map<string, Room>([['a', room('playing', [client('c1', 'u1')])]]);
  const result = await onlinePlayers(rooms);
  assert.deepEqual(
    result.players.map((p) => p.handle),
    ['marathoner'],
  );
});

test('players/online refreshes connections in variant-tenant rooms too', async () => {
  touchPresence(presenceUser('u1', 'tenant-player'), Date.now() - PRESENCE_TTL_MS - 1_000);
  fakeTenantRooms.set('ttest_1', tenantRoom('ttest_1', [{ id: 'tc1', userId: 'u1' }]));
  const result = await onlinePlayers();
  assert.deepEqual(
    result.players.map((p) => p.handle),
    ['tenant-player'],
  );
});

test('live-stats counts tenant rooms in both online and playing', async () => {
  // Legacy: one playing PvP room with an anonymous client. Tenant: one playing
  // room (activeGameCount) holding a signed-in player and a second anonymous
  // spectator. Before the tenant walk, online was 1 and playing was 1.
  const rooms = new Map<string, Room>([['a', room('playing', [client('anon-legacy')])]]);
  fakeTenantActiveGames = 1;
  fakeTenantRooms.set(
    'ttest_1',
    tenantRoom(
      'ttest_1',
      [
        { id: 'tc1', userId: 'u5', seat: 'red' },
        { id: 'tc2', userId: null, seat: 'spectator' },
      ],
      'playing',
    ),
  );
  const stats = await liveStats(rooms);
  assert.equal(stats.online, 3, 'legacy anon + tenant account + tenant anon');
  assert.equal(stats.playing, 2, 'legacy playing room + tenant active game');
});

test('players/online reports playing seats and the anonymous count', async () => {
  touchPresence(presenceUser('u1', 'alpha'));
  touchPresence(presenceUser('u2', 'beta'));
  // alpha holds a color seat in a playing legacy room; beta only spectates a
  // playing tenant room; one anonymous connection sits in each map.
  const rooms = new Map<string, Room>([
    ['a', room('playing', [client('c1', 'u1', 'white'), client('g1')])],
  ]);
  fakeTenantRooms.set(
    'ttest_1',
    tenantRoom(
      'ttest_1',
      [
        { id: 'tc1', userId: 'u2', seat: 'spectator' },
        { id: 'tc2', userId: null, seat: 'spectator' },
      ],
      'playing',
    ),
  );
  const result = await onlinePlayers(rooms);
  const byHandle = new Map(result.players.map((p) => [p.handle, p]));
  assert.equal(byHandle.get('alpha')?.playing, true, 'seated in a playing room');
  assert.equal(byHandle.get('beta')?.playing, false, 'spectating is not playing');
  assert.equal(result.anonymousOnline, 2, 'one legacy + one tenant anonymous connection');
});

test('live-stats playersOnline matches what /player lists plus its anonymous line', async () => {
  // The homepage line links to /player, so the two must agree: accounts in
  // presence (browsing with no socket, or mid-game past the TTL), plus
  // anonymous room connections. A socket whose account never resolved a
  // session (u3) is not in presence and is counted nowhere.
  clearPresence();
  touchPresence(presenceUser('u1', 'browsing'));
  touchPresence(presenceUser('u2', 'quiet'));
  touchPresence(presenceUser('u4', 'marathoner'), Date.now() - PRESENCE_TTL_MS - 1_000);
  touchPresence(presenceUser('u5', 'gone'), Date.now() - PRESENCE_TTL_MS - 1_000);
  const rooms = new Map<string, Room>([
    ['a', room('playing', [client('c4', 'u4', 'white'), client('g1'), client('g2')])],
    ['b', room('waiting', [client('c3', 'u3')])],
  ]);
  const stats = await liveStats(rooms);
  const listed = await onlinePlayers(rooms);
  assert.equal(listed.count, 3, 'browsing, quiet, marathoner');
  assert.equal(listed.anonymousOnline, 2);
  assert.equal(stats.playersOnline, listed.count + listed.anonymousOnline);
  assert.equal(stats.playersOnline, 5);
});

test('live-stats playersOnline is zero with nobody around', async () => {
  clearPresence();
  const stats = await liveStats(new Map());
  assert.equal(stats.playersOnline, 0);
});

// The status route reads the broadcast viewer census off the context the way
// it reads activeGames: a context built without it (tests, tools) reports
// null rather than a fabricated zero.
test('server-status reports the broadcast viewer census from the context', async () => {
  const ctx = {
    rooms: new Map(),
    drainDeadlineMs: () => null,
    activeGameCount: () => 0,
    broadcastViewers: () => ({ current: 2, peakToday: 5, peakSinceBoot: 9 }),
  } as unknown as HttpApiContext;
  const response = captureResponse();
  const handled = await tryHandle(
    ctx,
    getRequest(),
    response,
    '/api/server-status',
    new URL('http://localhost/api/server-status'),
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body) as { broadcastViewers: unknown; activeGames: number };
  assert.deepEqual(body.broadcastViewers, { current: 2, peakToday: 5, peakSinceBoot: 9 });
  assert.equal(body.activeGames, 0);

  const bare = captureResponse();
  await tryHandle(
    {
      rooms: new Map(),
      drainDeadlineMs: () => null,
      activeGameCount: () => 0,
    } as unknown as HttpApiContext,
    getRequest(),
    bare,
    '/api/server-status',
    new URL('http://localhost/api/server-status'),
  );
  assert.equal((JSON.parse(bare.body) as { broadcastViewers: unknown }).broadcastViewers, null);
});
