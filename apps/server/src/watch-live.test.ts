import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test, { beforeEach } from 'node:test';
import { GAME_SPECS } from '@mistboard/game';
import { tryHandle } from './routes/games.js';
import type { HttpApiContext } from './routes/lib.js';
import {
  canServeLiveBoard,
  HIDDEN_IDENTITY_LIVE_OBSERVE,
  liveObservePolicy,
} from './server-policy.js';
import {
  registerVariantTenant,
  type TenantManagedRoom,
  type VariantTenantRegistration,
} from './variant-tenant/registry.js';
import {
  collectLiveTvCandidates,
  electLiveTvFeatured,
  LIVE_TV_ABSENT_GRACE_MS,
  LIVE_TV_FRESH_WINDOW_MS,
  LIVE_TV_MIN_DWELL_MS,
  LIVE_TV_STALL_MS,
  LIVE_TV_TOP_CHANNEL_ID,
  liveTvStallMs,
  registerLiveWatchPayloadBuilder,
  resetLiveTvFeaturedForTest,
} from './watch-live.js';

// ---------------------------------------------------------------------------
// Fail-closed policy conformance: every spec maps through liveObservePolicy.
// Open-visibility specs always serve live; dark NEVER does; hidden-identity
// follows its explicit classification (symmetric masks and asymmetric ones with
// a built public view serve; anything unclassified fails closed). A new visibility
// class fails the liveObservePolicy switch at compile time; a new spec is
// covered here automatically via GAME_SPECS.
// ---------------------------------------------------------------------------

test('liveObservePolicy is exhaustive over every game spec and only open serves live', () => {
  assert.ok(GAME_SPECS.length > 0);
  for (const spec of GAME_SPECS) {
    const policy = liveObservePolicy(spec.visibility, spec.id);
    if (spec.visibility === 'dark') {
      assert.equal(policy, 'sealed', `${spec.id} (fog) must stay sealed`);
      assert.equal(
        canServeLiveBoard(spec.id),
        false,
        `${spec.id} (fog) must NOT serve a live board`,
      );
      continue;
    }
    if (spec.visibility === 'open') {
      assert.equal(policy, 'open', `${spec.id} should be live-servable`);
      assert.equal(canServeLiveBoard(spec.id), true);
      continue;
    }
    // hidden-identity: whatever the classification says, and canServeLiveBoard agrees.
    assert.equal(
      canServeLiveBoard(spec.id),
      policy === 'open',
      `${spec.id} live-servability must follow its hidden-identity classification`,
    );
  }
});

// Every hidden-identity spec must be classified explicitly. A NEW one lands here
// unclassified and fails, which is the point: it stays 'masked' (fail-closed) at
// runtime until someone decides whether its mask is symmetric.
test('every hidden-identity spec is explicitly classified symmetric or asymmetric', () => {
  const hiddenIdentity = GAME_SPECS.filter((spec) => spec.visibility === 'hidden-identity').map(
    (spec) => spec.id,
  );
  assert.ok(hiddenIdentity.length > 0);
  for (const id of hiddenIdentity) {
    assert.ok(
      HIDDEN_IDENTITY_LIVE_OBSERVE[id] !== undefined,
      `${id} is hidden-identity but unclassified in HIDDEN_IDENTITY_LIVE_OBSERVE`,
    );
  }
  for (const id of Object.keys(HIDDEN_IDENTITY_LIVE_OBSERVE)) {
    assert.ok(
      hiddenIdentity.includes(id as (typeof hiddenIdentity)[number]),
      `${id} is no longer hidden-identity`,
    );
  }
});

// The split itself. Symmetric masks (both seats see the identical board) go live
// through either seat's view; the asymmetric one (jieqi: a player knows what it
// captured) goes live through a purpose-built PUBLIC view (getJieqiPublicView),
// classified 'open' only once that view existed on both the socket and TV.
test('every launched hidden-identity variant serves live', () => {
  for (const id of ['banqi', 'jungle-flip']) {
    assert.equal(canServeLiveBoard(id), true, `${id} is symmetric and should serve live`);
  }
  assert.equal(canServeLiveBoard('jieqi'), true, 'jieqi serves live through its public view');
});

// An unclassified hidden-identity spec falls through to 'masked', never 'open'.
test('an unclassified hidden-identity spec falls back to masked', () => {
  assert.equal(liveObservePolicy('hidden-identity', 'not-a-real-spec'), 'masked');
  assert.equal(liveObservePolicy('hidden-identity'), 'masked');
});

test('canServeLiveBoard refuses unknown spec ids (fail-closed)', () => {
  assert.equal(canServeLiveBoard('no-such-spec'), false);
  assert.equal(canServeLiveBoard(''), false);
});

// ---------------------------------------------------------------------------
// Candidate scan + elector + route, against fake tenant registrations. The
// registry has no unregister, so this file registers its tenants once and
// resets their mutable room maps between tests (routes-meta.test.ts pattern).
// The real registrations are NOT loaded here (no register-tenants import), so
// the registry contains exactly these three tenants.
// ---------------------------------------------------------------------------

const FAKE_ENGINE_PREFIX = 'fake-engine-';

const openRooms = new Map<string, TenantManagedRoom>();
const fogRooms = new Map<string, TenantManagedRoom>();
const hiddenRooms = new Map<string, TenantManagedRoom>();

function fakeRegistration(args: {
  kind: string;
  gameSpecId: string;
  channelId: string;
  roomIdPrefix: string;
  rooms: Map<string, TenantManagedRoom>;
}): VariantTenantRegistration {
  return {
    kind: args.kind,
    gameSpecId: args.gameSpecId,
    roomIdPrefix: args.roomIdPrefix,
    watch: {
      channelId: args.channelId,
      family: 'xiangqi',
      label: args.kind,
      legacyVariants: [args.channelId],
    },
    isEngineClientId: (clientId: string | undefined) =>
      clientId === 'pikafish-jieqi-strongest' ||
      (clientId?.startsWith(FAKE_ENGINE_PREFIX) ?? false),
    enabled: () => true,
    rooms: args.rooms,
    activeGameCount: () => 0,
  } as unknown as VariantTenantRegistration;
}

registerVariantTenant(
  fakeRegistration({
    channelId: 'xiangqi',
    gameSpecId: 'xiangqi',
    kind: 'fake-open',
    roomIdPrefix: 'fko_',
    rooms: openRooms,
  }),
);
registerVariantTenant(
  fakeRegistration({
    channelId: 'dark-xiangqi',
    gameSpecId: 'dark-xiangqi',
    kind: 'fake-fog',
    roomIdPrefix: 'fkf_',
    rooms: fogRooms,
  }),
);
registerVariantTenant(
  fakeRegistration({
    channelId: 'jieqi',
    gameSpecId: 'jieqi',
    kind: 'fake-hidden',
    roomIdPrefix: 'fkh_',
    rooms: hiddenRooms,
  }),
);

// Every fake channel gets a payload builder — including the fog one, proving
// the VISIBILITY policy (not the capability gate) is what excludes it from live
// TV; the hidden-identity one proves the same policy ADMITS a classified spec.
function fakePayloadFor(roomId: string): Record<string, unknown> {
  return { game: { roomId, result: 'in-progress' } };
}
for (const channelId of ['xiangqi', 'dark-xiangqi', 'jieqi']) {
  registerLiveWatchPayloadBuilder(channelId, async (roomId) => fakePayloadFor(roomId));
}

const NOW = 1_800_000_000_000;

function tenantRoom(args: {
  id: string;
  status?: 'playing' | 'finished' | 'waiting';
  seats?: Record<string, string>;
  lastEventAt?: number;
  moveNumber?: number;
  setup?: unknown;
  clock?: unknown;
  timeControl?: NonNullable<TenantManagedRoom['projection']>['timeControl'];
  // Connected sockets; defaults to one per seat (everyone present).
  clients?: { seat: string; id: string }[];
}): TenantManagedRoom {
  const lastEventAt = args.lastEventAt ?? NOW - 1_000;
  const seats = args.seats ?? { black: 'client-b', red: 'client-a' };
  const clients = args.clients ?? Object.entries(seats).map(([seat, id]) => ({ id, seat }));
  return {
    id: args.id,
    clients: clients.map((client) => ({ ...client, socket: { close() {}, send() {} } })),
    events: [
      {
        type: 'room-created',
        at: lastEventAt - 60_000,
        ...(args.setup !== undefined ? { setup: args.setup } : {}),
      } as { type: string; at?: number },
      { type: 'move-played', at: lastEventAt },
    ],
    projection: {
      state: { status: { type: args.status ?? 'playing' }, moveNumber: args.moveNumber ?? 4 },
      seats,
      rated: false,
      ...(args.clock !== undefined ? { clock: args.clock } : {}),
      ...(args.timeControl !== undefined ? { timeControl: args.timeControl } : {}),
    },
    seatTokens: {
      red: {
        userDisplayName: 'Ada',
        userHandle: 'ada',
        userId: 'user-a',
      },
    },
    pendingWrites: Promise.resolve(),
  };
}

function context(): HttpApiContext {
  return { rooms: new Map() } as unknown as HttpApiContext;
}

type ResponseCapture = { body: string; status: number | null };

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    status: null as number | null,
    setHeader() {
      return capture;
    },
    writeHead(status: number) {
      capture.status = status;
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}

async function getLive(
  query = '',
): Promise<{ status: number | null; payload: Record<string, unknown> }> {
  const response = captureResponse();
  const url = `/api/watch/live${query}`;
  const handled = await tryHandle(
    context(),
    { method: 'GET', url, headers: {} } as unknown as IncomingMessage,
    response,
    '/api/watch/live',
    new URL(url, 'http://localhost'),
  );
  assert.equal(handled, true);
  return { payload: JSON.parse(response.body) as Record<string, unknown>, status: response.status };
}

beforeEach(() => {
  openRooms.clear();
  fogRooms.clear();
  hiddenRooms.clear();
  resetLiveTvFeaturedForTest();
});

test('a playing open-visibility tenant room becomes a live candidate', () => {
  openRooms.set('fko_1', tenantRoom({ id: 'fko_1' }));
  const candidates = collectLiveTvCandidates(context(), NOW);
  assert.equal(candidates.length, 1);
  const candidate = candidates[0]!;
  assert.equal(candidate.roomId, 'fko_1');
  assert.equal(candidate.channelId, 'xiangqi');
  assert.equal(candidate.composition, 'pvp');
  // Plies played (one move-played event), not the state's moveNumber (4).
  assert.equal(candidate.ply, 1);
  const named = candidate.players.find((player) => player.name === 'Ada');
  assert.ok(named, 'seat-token display name should surface');
});

test('fog rooms NEVER become candidates, playing or not', () => {
  fogRooms.set('fkf_1', tenantRoom({ id: 'fkf_1' }));
  assert.deepEqual(collectLiveTvCandidates(context(), NOW), []);
});

// Hidden-identity is not fog: a classified spec (jieqi, via its public view) is
// a live candidate on the same terms as an open one.
test('a classified hidden-identity room becomes a live candidate', () => {
  hiddenRooms.set('fkh_1', tenantRoom({ id: 'fkh_1' }));
  const candidates = collectLiveTvCandidates(context(), NOW);
  assert.deepEqual(
    candidates.map((candidate) => [candidate.roomId, candidate.channelId]),
    [['fkh_1', 'jieqi']],
  );
});

test('finished, stale, and half-seated rooms are excluded', () => {
  openRooms.set('fko_done', tenantRoom({ id: 'fko_done', status: 'finished' }));
  openRooms.set(
    'fko_stale',
    tenantRoom({ id: 'fko_stale', lastEventAt: NOW - LIVE_TV_FRESH_WINDOW_MS - 1 }),
  );
  openRooms.set('fko_half', tenantRoom({ id: 'fko_half', seats: { red: 'client-a' } }));
  assert.deepEqual(collectLiveTvCandidates(context(), NOW), []);
});

// A guest who walks away leaves a running clock: the game ends at the flag,
// so it stays on the hero board past the quiet window until then (2026-10-03:
// a 10+5 jungle game left the feed 8 s before the flag and the homepage board
// swapped to a 2-hour-old game). Correspondence and flagged clocks still age out.
test('a quiet room with a live clock that has not flagged stays a candidate', () => {
  const lastEventAt = NOW - LIVE_TV_FRESH_WINDOW_MS - 1;
  const clock = (remainingMs: number) => ({
    activeColor: 'red',
    incrementMs: 5_000,
    initialMs: 600_000,
    remainingMs: { black: 600_000, red: remainingMs },
    runningSince: lastEventAt,
  });
  openRooms.set(
    'fko_ticking',
    tenantRoom({
      id: 'fko_ticking',
      lastEventAt,
      clock: clock(LIVE_TV_FRESH_WINDOW_MS + 10_000),
      timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    }),
  );
  openRooms.set(
    'fko_flagged',
    tenantRoom({ id: 'fko_flagged', lastEventAt, clock: clock(LIVE_TV_FRESH_WINDOW_MS - 10_000) }),
  );
  openRooms.set(
    'fko_corr',
    tenantRoom({
      id: 'fko_corr',
      lastEventAt,
      clock: clock(86_400_000),
      timeControl: { daysPerMove: 1, initialMs: 86_400_000, incrementMs: 0 },
    }),
  );
  openRooms.set(
    'fko_paused',
    tenantRoom({
      id: 'fko_paused',
      lastEventAt,
      clock: { ...clock(600_000), activeColor: null, runningSince: null },
    }),
  );
  assert.deepEqual(
    collectLiveTvCandidates(context(), NOW).map((candidate) => candidate.roomId),
    ['fko_ticking'],
  );
});

test('a correspondence room is never a candidate, even right after a move', () => {
  openRooms.set(
    'fko_corr_fresh',
    tenantRoom({
      id: 'fko_corr_fresh',
      lastEventAt: NOW - 5_000,
      timeControl: { daysPerMove: 1, initialMs: 86_400_000, incrementMs: 0 },
    }),
  );
  openRooms.set('fko_live', tenantRoom({ id: 'fko_live', lastEventAt: NOW - 5_000 }));
  assert.deepEqual(
    collectLiveTvCandidates(context(), NOW).map((candidate) => candidate.roomId),
    ['fko_live'],
  );
});

// The hero board is not a lobby: a room nobody has answered yet can be
// abandoned a move later, which leaves the homepage frozen on an untouched
// board. moveNumber 2 is the first position both players have moved in.
test('a room where only the first player has moved is not a candidate', () => {
  openRooms.set('fko_opening', tenantRoom({ id: 'fko_opening', moveNumber: 1 }));
  assert.deepEqual(collectLiveTvCandidates(context(), NOW), []);

  openRooms.set('fko_answered', tenantRoom({ id: 'fko_answered', moveNumber: 2 }));
  const candidates = collectLiveTvCandidates(context(), NOW);
  assert.deepEqual(
    candidates.map((candidate) => candidate.roomId),
    ['fko_answered'],
  );
});

test('an engine seat labels the game pve and surfaces the engine client id', () => {
  openRooms.set(
    'fko_pve',
    tenantRoom({ id: 'fko_pve', seats: { black: `${FAKE_ENGINE_PREFIX}l4`, red: 'client-a' } }),
  );
  const candidates = collectLiveTvCandidates(context(), NOW);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.composition, 'pve');
  const engineSeat = candidates[0]!.players.find((player) => player.isEngine);
  assert.equal(engineSeat?.name, `${FAKE_ENGINE_PREFIX}l4`);
});

test('homepage TV names the Jieqi top Pikafish rung Level 8, retaining its profile link', () => {
  for (const pveBotId of [undefined, 'pikafish', 'pika-jieqi-strongest']) {
    const room = tenantRoom({
      id: 'fkh_level8',
      seats: { black: 'pikafish-jieqi-strongest', red: 'client-a' },
    });
    room.pveBotId = pveBotId;
    hiddenRooms.set(room.id, room);
    const [candidate] = collectLiveTvCandidates(context(), NOW);
    const engineSeat = candidate?.players.find((player) => player.isEngine);
    assert.equal(engineSeat?.name, 'Pikafish Level 8');
    assert.equal(engineSeat?.botId, 'pikafish');
  }
});

test('elector: pvp outranks pve; hysteresis holds within a tier; pool empty clears', () => {
  const pve = collectLiveTvCandidates(context(), NOW); // build shapes via real scan
  assert.deepEqual(pve, []);

  openRooms.set(
    'fko_a',
    tenantRoom({
      id: 'fko_a',
      lastEventAt: NOW - 5_000,
      seats: { black: `${FAKE_ENGINE_PREFIX}x`, red: 'c1' },
    }),
  );
  let featured = electLiveTvFeatured(
    LIVE_TV_TOP_CHANNEL_ID,
    collectLiveTvCandidates(context(), NOW),
    NOW,
  );
  assert.equal(featured?.roomId, 'fko_a');

  // A fresher same-tier candidate does not displace the current featured game.
  openRooms.set(
    'fko_b',
    tenantRoom({
      id: 'fko_b',
      lastEventAt: NOW - 1_000,
      seats: { black: `${FAKE_ENGINE_PREFIX}x`, red: 'c2' },
    }),
  );
  featured = electLiveTvFeatured(
    LIVE_TV_TOP_CHANNEL_ID,
    collectLiveTvCandidates(context(), NOW),
    NOW,
  );
  assert.equal(featured?.roomId, 'fko_a');

  // A live PvP game takes the hero over any engine game, once the engine game
  // has held the board for the minimum dwell.
  openRooms.set('fko_pvp', tenantRoom({ id: 'fko_pvp', lastEventAt: NOW - 9_000 }));
  featured = electLiveTvFeatured(
    LIVE_TV_TOP_CHANNEL_ID,
    collectLiveTvCandidates(context(), NOW),
    NOW,
  );
  assert.equal(featured?.roomId, 'fko_a');
  const afterDwell = NOW + LIVE_TV_MIN_DWELL_MS;
  featured = electLiveTvFeatured(
    LIVE_TV_TOP_CHANNEL_ID,
    collectLiveTvCandidates(context(), afterDwell),
    afterDwell,
  );
  assert.equal(featured?.roomId, 'fko_pvp');

  openRooms.clear();
  featured = electLiveTvFeatured(
    LIVE_TV_TOP_CHANNEL_ID,
    collectLiveTvCandidates(context(), NOW),
    NOW,
  );
  assert.equal(featured, null);
});

// The 'top' channel is the default landing channel and its only tiebreak used
// to be recency, so a bot game on any variant could hold the hero board while
// standard xiangqi was live. These drive electLiveTvFeatured with literal
// candidates rather than the room scan, because the flagship rule keys on
// gameSpecId and needs two different specs in one pool.
function candidate(args: {
  roomId: string;
  gameSpecId: string;
  composition: 'pvp' | 'pve';
  lastActivityAt: number;
  timeControl?: unknown;
}): Parameters<typeof electLiveTvFeatured>[1][number] {
  return {
    roomId: args.roomId,
    gameSpecId: args.gameSpecId,
    channelId: args.gameSpecId,
    composition: args.composition,
    players: [],
    ply: 4,
    rated: false,
    startedAt: NOW - 60_000,
    lastActivityAt: args.lastActivityAt,
    lastMoveAt: args.lastActivityAt,
    timeControl: args.timeControl ?? null,
    clock: null,
  };
}

test('elector: standard xiangqi takes the hero over a fresher non-xiangqi game at equal composition', () => {
  resetLiveTvFeaturedForTest();
  const featured = electLiveTvFeatured(
    LIVE_TV_TOP_CHANNEL_ID,
    [
      candidate({
        roomId: 'jungle',
        gameSpecId: 'jungle-flip',
        composition: 'pve',
        lastActivityAt: NOW - 1_000,
      }),
      candidate({
        roomId: 'xq',
        gameSpecId: 'xiangqi',
        composition: 'pve',
        lastActivityAt: NOW - 30_000,
      }),
    ],
    NOW,
  );
  assert.equal(featured?.roomId, 'xq');
});

test('elector: the flagship bonus never lifts a xiangqi engine game over a human game', () => {
  resetLiveTvFeaturedForTest();
  const featured = electLiveTvFeatured(
    LIVE_TV_TOP_CHANNEL_ID,
    [
      candidate({
        roomId: 'xq-bot',
        gameSpecId: 'xiangqi',
        composition: 'pve',
        lastActivityAt: NOW - 1_000,
      }),
      candidate({
        roomId: 'jungle-humans',
        gameSpecId: 'jungle-flip',
        composition: 'pvp',
        lastActivityAt: NOW - 30_000,
      }),
    ],
    NOW,
  );
  assert.equal(featured?.roomId, 'jungle-humans');
});

test('elector: on a variant-filtered channel the flagship bonus cancels and recency still wins', () => {
  resetLiveTvFeaturedForTest();
  const featured = electLiveTvFeatured(
    'jungle-flip',
    [
      candidate({
        roomId: 'old',
        gameSpecId: 'jungle-flip',
        composition: 'pve',
        lastActivityAt: NOW - 30_000,
      }),
      candidate({
        roomId: 'fresh',
        gameSpecId: 'jungle-flip',
        composition: 'pve',
        lastActivityAt: NOW - 1_000,
      }),
    ],
    NOW,
  );
  assert.equal(featured?.roomId, 'fresh');
});

// A player who walks away leaves the room live until the flag (~10 minutes at
// 10+5), and the hysteresis above used to hold the board on it the whole time
// (2026-10-08: four abandoned 2-19 ply games froze the homepage). A game with no
// move past the stall bar gives the board to a game that is still moving,
// sticky pick included. The bar is a preference, never a filter (2026-10-28):
// with no moving game the stalled one keeps the board until the server ends it
// (the room finishes, or clockStillRunning reports the flag). Until then it was
// a filter, and a guest's 100 s think in a 10+5 jungle game against Misty
// (jgl_08d3d49f, 356 s left) blanked the live board and sent the homepage to an
// older finished game until the guest moved.
const TEN_FIVE = { initialMs: 600_000, incrementMs: 5_000 };

function runningClock(lastMoveAt: number, remainingMs: number) {
  return {
    activeColor: 'red',
    incrementMs: 5_000,
    initialMs: 600_000,
    remainingMs: { black: 669_539, red: remainingMs },
    runningSince: lastMoveAt,
  };
}

test('elector: a stalled featured game gives the board to a fresh one in the same tier', () => {
  resetLiveTvFeaturedForTest();
  const abandoned = candidate({
    roomId: 'abandoned',
    gameSpecId: 'xiangqi',
    composition: 'pve',
    lastActivityAt: NOW - 5_000,
    timeControl: TEN_FIVE,
  });
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [abandoned], NOW)?.roomId, 'abandoned');

  const later = NOW + LIVE_TV_STALL_MS;
  const fresh = candidate({
    roomId: 'fresh',
    gameSpecId: 'xiangqi',
    composition: 'pve',
    lastActivityAt: later - 1_000,
    timeControl: TEN_FIVE,
  });
  const featured = electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [abandoned, fresh], later);
  assert.equal(featured?.roomId, 'fresh');
});

test('a long think on a running clock keeps the hero board (jgl_08d3d49f, 2026-10-28)', () => {
  const lastMoveAt = NOW - 100_000;
  openRooms.set(
    'fko_think',
    tenantRoom({
      id: 'fko_think',
      lastEventAt: lastMoveAt,
      seats: { black: 'fake-engine-misty', red: 'client-a' },
      clock: runningClock(lastMoveAt, 356_306),
      timeControl: TEN_FIVE,
    }),
  );
  const candidates = collectLiveTvCandidates(context(), NOW);
  assert.deepEqual(
    candidates.map((entry) => [entry.roomId, entry.composition]),
    [['fko_think', 'pve']],
  );
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, candidates, NOW)?.roomId, 'fko_think');
  assert.equal(electLiveTvFeatured('xiangqi', candidates, NOW)?.roomId, 'fko_think');
});

test('a featured game in a long think gives the board to a live game that is moving', () => {
  const lastMoveAt = NOW - 100_000;
  openRooms.set(
    'fko_think',
    tenantRoom({
      id: 'fko_think',
      lastEventAt: lastMoveAt,
      seats: { black: 'fake-engine-misty', red: 'client-a' },
      clock: runningClock(lastMoveAt, 356_306),
      timeControl: TEN_FIVE,
    }),
  );
  const alone = collectLiveTvCandidates(context(), NOW);
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, alone, NOW)?.roomId, 'fko_think');

  // Same tier (both PvE xiangqi), so only the stall preference can move the
  // board off the sticky pick.
  openRooms.set(
    'fko_moving',
    tenantRoom({
      id: 'fko_moving',
      lastEventAt: NOW - 2_000,
      seats: { black: 'fake-engine-misty', red: 'client-c' },
      clock: runningClock(NOW - 2_000, 500_000),
      timeControl: TEN_FIVE,
    }),
  );
  const both = collectLiveTvCandidates(context(), NOW);
  assert.equal(both.length, 2);
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, both, NOW)?.roomId, 'fko_moving');
  // And it does not flap back while the new pick keeps moving.
  assert.equal(
    electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, both, NOW + 30_000)?.roomId,
    'fko_moving',
  );
});

test('elector: with every live game stalled, the featured one keeps the board', () => {
  resetLiveTvFeaturedForTest();
  const first = candidate({
    roomId: 'first',
    gameSpecId: 'jungle-flip',
    composition: 'pvp',
    lastActivityAt: NOW - 1_000,
    timeControl: TEN_FIVE,
  });
  assert.equal(electLiveTvFeatured('jungle-flip', [first], NOW)?.roomId, 'first');

  // Both games are past the bar; the other moved more recently, which would win
  // a cold election, but the board stays where it is.
  const later = NOW + LIVE_TV_STALL_MS + 30_000;
  const second = candidate({
    roomId: 'second',
    gameSpecId: 'jungle-flip',
    composition: 'pvp',
    lastActivityAt: later - LIVE_TV_STALL_MS - 1,
    timeControl: TEN_FIVE,
  });
  assert.equal(electLiveTvFeatured('jungle-flip', [first, second], later)?.roomId, 'first');
  assert.equal(
    electLiveTvFeatured('jungle-flip', [first, second], later + 60_000)?.roomId,
    'first',
  );

  // From cold, one of the two is still featured: never null with a live game.
  resetLiveTvFeaturedForTest();
  assert.equal(electLiveTvFeatured('jungle-flip', [first, second], later)?.roomId, 'second');
  assert.equal(
    electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [first, second], later)?.roomId,
    'second',
  );
});

test('elector: a game still moving inside the stall bar stays sticky', () => {
  resetLiveTvFeaturedForTest();
  const current = candidate({
    roomId: 'current',
    gameSpecId: 'xiangqi',
    composition: 'pve',
    lastActivityAt: NOW - 1_000,
    timeControl: TEN_FIVE,
  });
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [current], NOW)?.roomId, 'current');
  const later = NOW + LIVE_TV_STALL_MS - 2_000;
  const fresher = candidate({
    roomId: 'fresher',
    gameSpecId: 'xiangqi',
    composition: 'pve',
    lastActivityAt: later - 500,
    timeControl: TEN_FIVE,
  });
  const featured = electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [current, fresher], later);
  assert.equal(featured?.roomId, 'current');
});

test('stall bar: a slow pace scales it so a thinking player keeps the board', () => {
  assert.equal(liveTvStallMs(null), LIVE_TV_STALL_MS);
  assert.equal(liveTvStallMs(TEN_FIVE), LIVE_TV_STALL_MS);
  const thirty = { initialMs: 1_800_000, incrementMs: 0 };
  assert.equal(liveTvStallMs(thirty), 135_000);
  resetLiveTvFeaturedForTest();
  const thinking = candidate({
    roomId: 'thinking',
    gameSpecId: 'xiangqi',
    composition: 'pvp',
    lastActivityAt: NOW - 100_000,
    timeControl: thirty,
  });
  const moving = candidate({
    roomId: 'moving',
    gameSpecId: 'xiangqi',
    composition: 'pvp',
    lastActivityAt: NOW - 1_000,
    timeControl: thirty,
  });
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [thinking], NOW)?.roomId, 'thinking');
  // 100 s is inside the 30+0 bar, so the thinking game is not stalled and
  // keeps its seat against a game that moved a second ago.
  assert.equal(
    electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [thinking, moving], NOW)?.roomId,
    'thinking',
  );
});

test('a game leaves the board when its clock flags, not before', () => {
  const lastMoveAt = NOW - LIVE_TV_FRESH_WINDOW_MS - 1;
  openRooms.set(
    'fko_flagged',
    tenantRoom({
      id: 'fko_flagged',
      lastEventAt: lastMoveAt,
      clock: runningClock(lastMoveAt, LIVE_TV_FRESH_WINDOW_MS - 1),
      timeControl: TEN_FIVE,
    }),
  );
  const candidates = collectLiveTvCandidates(context(), NOW);
  assert.deepEqual(candidates, []);
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, candidates, NOW), null);
});

// Seat joins, reconnects and clock pauses append events without moving the
// board; the stall clock reads the last MOVE, not the last event.
test('a candidate stalls on its last move, not its last event', () => {
  const room = tenantRoom({ id: 'fko_rejoin', lastEventAt: NOW - 120_000 });
  openRooms.set('fko_rejoin', {
    ...room,
    events: [...(room.events ?? []), { type: 'seat-assigned', at: NOW - 1_000 }],
  });
  openRooms.set('fko_moving', tenantRoom({ id: 'fko_moving', lastEventAt: NOW - 30_000 }));
  const candidates = collectLiveTvCandidates(context(), NOW);
  assert.equal(candidates.length, 2);
  const rejoin = candidates.find((entry) => entry.roomId === 'fko_rejoin');
  assert.equal(rejoin?.lastActivityAt, NOW - 1_000);
  assert.equal(rejoin?.lastMoveAt, NOW - 120_000);
  // The rejoined room has the newer event but the older move: it is stalled, so
  // the game that moved 30 s ago takes the board.
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, candidates, NOW)?.roomId, 'fko_moving');
});

// A player who closes the tab leaves the room live (no disconnect forfeit) until
// the flag, and the stall bar alone took 60 s or more to notice. A human seat
// with no connected socket for LIVE_TV_ABSENT_GRACE_MS makes the game inactive,
// and an inactive game yields to an active one.
test('a game whose player left yields to an active game once the grace passes', () => {
  openRooms.set('fko_left', tenantRoom({ id: 'fko_left', lastEventAt: NOW - 2_000 }));
  assert.equal(
    electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, collectLiveTvCandidates(context(), NOW), NOW)
      ?.roomId,
    'fko_left',
  );
  // Red's socket closes; the other game is the same tier and still moving.
  const gone = NOW + 1_000;
  openRooms.set(
    'fko_left',
    tenantRoom({
      id: 'fko_left',
      lastEventAt: gone - 3_000,
      clients: [{ id: 'client-b', seat: 'black' }],
    }),
  );
  openRooms.set('fko_live', tenantRoom({ id: 'fko_live', lastEventAt: gone - 500 }));
  const elect = (at: number) =>
    electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, collectLiveTvCandidates(context(), at), at)?.roomId;
  assert.equal(elect(gone), 'fko_left');
  assert.equal(elect(gone + LIVE_TV_ABSENT_GRACE_MS - 1), 'fko_left');
  assert.equal(elect(gone + LIVE_TV_ABSENT_GRACE_MS), 'fko_live');
  // The board does not go back to the game the player left.
  assert.equal(elect(gone + LIVE_TV_ABSENT_GRACE_MS + 4_000), 'fko_live');
});

function candidateFor(roomId: string, at: number) {
  return collectLiveTvCandidates(context(), at).find((entry) => entry.roomId === roomId);
}

test('a reload inside the grace keeps the board and restarts the absence clock', () => {
  openRooms.set('fko_reload', tenantRoom({ id: 'fko_reload', lastEventAt: NOW - 2_000 }));
  openRooms.set('fko_other', tenantRoom({ id: 'fko_other', lastEventAt: NOW - 3_000 }));
  const elect = (at: number) =>
    electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, collectLiveTvCandidates(context(), at), at)?.roomId;
  assert.equal(elect(NOW), 'fko_reload');
  const away = tenantRoom({
    id: 'fko_reload',
    lastEventAt: NOW - 2_000,
    clients: [{ id: 'client-b', seat: 'black' }],
  });
  openRooms.set('fko_reload', away);
  assert.equal(elect(NOW + 1_000), 'fko_reload');
  // Back after 10 s: present again, so the absence clock clears.
  openRooms.set('fko_reload', tenantRoom({ id: 'fko_reload', lastEventAt: NOW + 10_000 }));
  assert.equal(elect(NOW + 11_000), 'fko_reload');
  // Away again: the grace runs from this sighting, not the first one.
  openRooms.set('fko_reload', { ...away, events: openRooms.get('fko_reload')!.events });
  assert.equal(elect(NOW + 12_000), 'fko_reload');
  assert.equal(elect(NOW + 12_000 + LIVE_TV_ABSENT_GRACE_MS - 1), 'fko_reload');
  assert.equal(
    candidateFor('fko_reload', NOW + 12_000 + LIVE_TV_ABSENT_GRACE_MS - 1)?.absentSince,
    NOW + 12_000,
  );
});

test('an engine seat with no socket is never counted as a player who left', () => {
  openRooms.set(
    'fko_bot',
    tenantRoom({
      id: 'fko_bot',
      seats: { black: `${FAKE_ENGINE_PREFIX}x`, red: 'client-a' },
      clients: [{ id: 'client-a', seat: 'red' }],
    }),
  );
  assert.equal(candidateFor('fko_bot', NOW)?.absentSince, null);
  openRooms.set(
    'fko_bot',
    tenantRoom({
      id: 'fko_bot',
      seats: { black: `${FAKE_ENGINE_PREFIX}x`, red: 'client-a' },
      clients: [{ id: 'spectator-1', seat: 'spectator' }],
    }),
  );
  assert.equal(candidateFor('fko_bot', NOW)?.absentSince, NOW);
});

// The old rule pooled every game once all were stalled and let tier pick, so a
// stalled human game and a bot game that stalled and moved in turn traded the
// board on every change (the homepage flipped between them). Two inactive
// games never trade the board, and an active featured game keeps it.
test('elector: no alternation across repeated ticks between a stalled better tier and a moving game', () => {
  const pace = { initialMs: 600_000, incrementMs: 5_000 };
  const stalledHumans = candidate({
    roomId: 'stalled-humans',
    gameSpecId: 'xiangqi',
    composition: 'pvp',
    lastActivityAt: NOW - 5 * LIVE_TV_STALL_MS,
    timeControl: pace,
  });
  const picks: string[] = [];
  let botMoveAt = NOW - 1_000;
  for (let step = 0; step < 12; step += 1) {
    const at = NOW + step * 30_000;
    // The bot game moves on even steps and sits past the stall bar on odd ones.
    if (step % 2 === 0) botMoveAt = at - 1_000;
    const bot = candidate({
      roomId: 'bot',
      gameSpecId: 'jungle-flip',
      composition: 'pve',
      lastActivityAt: step % 2 === 0 ? botMoveAt : at - LIVE_TV_STALL_MS - 1,
      timeControl: pace,
    });
    picks.push(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [stalledHumans, bot], at)!.roomId);
  }
  assert.deepEqual(new Set(picks), new Set(['bot']));
});

test('elector: a better tier waits out the dwell before taking the board', () => {
  const bot = candidate({
    roomId: 'bot',
    gameSpecId: 'xiangqi',
    composition: 'pve',
    lastActivityAt: NOW - 1_000,
  });
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [bot], NOW)?.roomId, 'bot');
  const humansAt = NOW + 5_000;
  const humans = candidate({
    roomId: 'humans',
    gameSpecId: 'xiangqi',
    composition: 'pvp',
    lastActivityAt: humansAt,
  });
  const at = (offset: number) => {
    const now = NOW + offset;
    return electLiveTvFeatured(
      LIVE_TV_TOP_CHANNEL_ID,
      [
        { ...bot, lastActivityAt: now - 1_000, lastMoveAt: now - 1_000 },
        { ...humans, lastActivityAt: now - 500, lastMoveAt: now - 500 },
      ],
      now,
    )?.roomId;
  };
  assert.equal(at(5_000), 'bot');
  assert.equal(at(LIVE_TV_MIN_DWELL_MS - 1), 'bot');
  assert.equal(at(LIVE_TV_MIN_DWELL_MS), 'humans');
  // And the bot game, still moving and a lower tier, never takes it back.
  assert.equal(at(LIVE_TV_MIN_DWELL_MS + 60_000), 'humans');
});

test('elector: an inactive featured game yields to an active one with no dwell', () => {
  const left = candidate({
    roomId: 'left',
    gameSpecId: 'xiangqi',
    composition: 'pvp',
    lastActivityAt: NOW - 1_000,
  });
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [left], NOW)?.roomId, 'left');
  const fresh = candidate({
    roomId: 'fresh',
    gameSpecId: 'jungle-flip',
    composition: 'pve',
    lastActivityAt: NOW + 4_000,
  });
  const leftGone = { ...left, absentSince: NOW + 1_000 };
  const at = NOW + 1_000 + LIVE_TV_ABSENT_GRACE_MS;
  // A lower tier, inside what would be the dwell, still takes the board.
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [leftGone, fresh], at)?.roomId, 'fresh');
  // With no active game the inactive one keeps the board rather than leave it empty.
  resetLiveTvFeaturedForTest();
  assert.equal(electLiveTvFeatured(LIVE_TV_TOP_CHANNEL_ID, [leftGone], at)?.roomId, 'left');
});

test('GET /api/watch/live never sends seat presence to the client', async () => {
  openRooms.set(
    'fko_gone',
    tenantRoom({ id: 'fko_gone', clients: [{ id: 'client-b', seat: 'black' }] }),
  );
  const { payload } = await getLive();
  const featured = payload.featured as Record<string, unknown>;
  assert.equal(featured.roomId, 'fko_gone');
  assert.equal('absentSince' in featured, false);
});

test('GET /api/watch/live: empty pool answers featured null', async () => {
  const { payload, status } = await getLive();
  assert.equal(status, 200);
  assert.equal(payload.channel, LIVE_TV_TOP_CHANNEL_ID);
  assert.equal(payload.featured, null);
});

test('GET /api/watch/live rejects unknown channels', async () => {
  const { status } = await getLive('?channel=no-such-channel');
  assert.equal(status, 404);
});

test('GET /api/watch/live serves the featured open game with its payload, omitted when unchanged', async () => {
  openRooms.set('fko_1', tenantRoom({ id: 'fko_1' }));
  const { payload, status } = await getLive('?channel=xiangqi');
  assert.equal(status, 200);
  const featured = payload.featured as Record<string, unknown>;
  assert.equal(featured.roomId, 'fko_1');
  assert.equal(featured.kind, 'live');
  assert.deepEqual(featured.payload, fakePayloadFor('fko_1'));

  // A follower already at the featured ply gets the moment without the payload.
  const ply = featured.ply as number;
  const unchanged = await getLive(`?channel=xiangqi&room=fko_1&ply=${ply}`);
  const unchangedFeatured = unchanged.payload.featured as Record<string, unknown>;
  assert.equal(unchangedFeatured.roomId, 'fko_1');
  assert.equal('payload' in unchangedFeatured, false);

  // A stale ply (or another room) gets the payload again.
  const stale = await getLive(`?channel=xiangqi&room=fko_1&ply=${ply - 1}`);
  assert.deepEqual(
    (stale.payload.featured as Record<string, unknown>).payload,
    fakePayloadFor('fko_1'),
  );

  // The second mover's ply is a change too: the room's moveNumber has not
  // advanced, but the follower must get the new position (until 2026-09-21
  // the token was the moveNumber and every first-mover move read as
  // "unchanged", so the live boards lagged a ply half the time).
  const room = openRooms.get('fko_1')!;
  openRooms.set('fko_1', {
    ...room,
    events: [...(room.events ?? []), { type: 'move-played', at: NOW - 500 }],
  });
  const next = await getLive(`?channel=xiangqi&room=fko_1&ply=${ply}`);
  const nextFeatured = next.payload.featured as Record<string, unknown>;
  assert.equal(nextFeatured.ply, ply + 1);
  assert.deepEqual(nextFeatured.payload, fakePayloadFor('fko_1'));
});

test('an open tenant WITHOUT a live payload builder never yields candidates (capability gate)', () => {
  // fortress-xiangqi is a real open spec whose channel has no registered
  // builder in this test file — its playing room must not become a candidate,
  // mirroring prod (bespoke watch renderer, no live path yet).
  const rooms = new Map<string, TenantManagedRoom>();
  registerVariantTenant(
    fakeRegistration({
      channelId: 'fortress-xiangqi',
      gameSpecId: 'fortress-xiangqi',
      kind: 'fake-open-unrenderable',
      roomIdPrefix: 'fku_',
      rooms,
    }),
  );
  rooms.set('fku_1', tenantRoom({ id: 'fku_1' }));
  assert.deepEqual(collectLiveTvCandidates(context(), NOW), []);
  rooms.clear();
});

test('GET /api/watch/live withholds the moment when the payload builder comes up empty', async () => {
  const rooms = new Map<string, TenantManagedRoom>();
  registerVariantTenant(
    fakeRegistration({
      channelId: 'banqi',
      gameSpecId: 'banqi',
      kind: 'fake-open-vanishing',
      roomIdPrefix: 'fkv_',
      rooms,
    }),
  );
  registerLiveWatchPayloadBuilder('banqi', async () => null);
  rooms.set('fkv_1', tenantRoom({ id: 'fkv_1' }));
  const { payload } = await getLive('?channel=banqi');
  assert.equal(payload.featured, null);
  rooms.clear();
});

test('GET /api/watch/live never features a playing fog game (route-level fail-closed)', async () => {
  fogRooms.set('fkf_live', tenantRoom({ id: 'fkf_live' }));
  const top = await getLive();
  assert.equal(top.payload.featured, null);
  const channel = await getLive('?channel=dark-xiangqi');
  assert.equal(channel.payload.featured, null);
});

test('internal engine test rooms never enter public live discovery, even with malformed private metadata', () => {
  const room = tenantRoom({ id: 'fko_internal' });
  openRooms.set(room.id, room);
  assert.ok(collectLiveTvCandidates(context(), NOW).some((entry) => entry.roomId === room.id));
  Object.assign(room.events![0]!, { internalEngineTest: {} });
  assert.equal(
    collectLiveTvCandidates(context(), NOW).some((entry) => entry.roomId === room.id),
    false,
  );
});

// Title and flair beside a live handle (#1083). The seat token already carries
// them gated (seat-decorations.ts), so a private or closed account's seat has
// none; an engine seat never carries them, even with a planted decoration.
test('GET /api/watch/live carries a decorated seat title and flair, and nothing on gated or engine seats', async () => {
  const room = tenantRoom({
    id: 'fko_flair',
    seats: { black: `${FAKE_ENGINE_PREFIX}l4`, red: 'client-a' },
  });
  room.seatTokens = {
    red: {
      userDisplayName: 'Ada',
      userHandle: 'ada',
      userId: 'user-a',
      userTitle: 'xgm',
      userFlair: 'variant-xiangqi',
    },
    black: { userTitle: 'xim', userFlair: 'variant-jieqi' },
  };
  openRooms.set(room.id, room);
  const { payload } = await getLive('?channel=xiangqi');
  const featured = payload.featured as { players: Array<Record<string, unknown>> };
  const human = featured.players.find((player) => !player.isEngine);
  assert.equal(human?.title, 'xgm');
  assert.equal(human?.flair, 'variant-xiangqi');
  const engine = featured.players.find((player) => player.isEngine);
  assert.equal(JSON.stringify(engine).match(/"(title|flair)"/), null);
  assert.equal(JSON.stringify(payload).match(/"user(Title|Flair)"/), null);

  // The same seat from a private or closed account: the token has no
  // decorations, and the whole serialized moment carries neither field.
  resetLiveTvFeaturedForTest();
  const gated = tenantRoom({ id: 'fko_gated' });
  gated.seatTokens = {
    red: { userDisplayName: 'Private', userHandle: 'private-ada', userId: 'user-p' },
  };
  openRooms.clear();
  openRooms.set(gated.id, gated);
  const gatedLive = await getLive('?channel=xiangqi');
  assert.equal((gatedLive.payload.featured as { roomId: string }).roomId, 'fko_gated');
  const serialized = JSON.stringify(gatedLive.payload);
  assert.equal(serialized.match(/"(title|flair|userTitle|userFlair)"/), null, serialized);
});
