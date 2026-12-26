import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test, { afterEach, beforeEach } from 'node:test';
import {
  createFFQBanqiDeal,
  FFQ_BANQI_FACE_UP_SQUARES,
  FFQ_BANQI_SPEC_ID,
  type FFQBanqiMove,
  gameSpecForId,
} from '@mistboard/game';
import { collectCurrentGames, countCurrentGames } from './current-games.js';
import { ffqBanqiEnabled } from './feature-flags.js';
import { ffqBanqiRooms } from './ffq-banqi-registration.js';
import { type FFQBanqiEvent, ffqBanqiTenant } from './ffq-banqi-tenant.js';
import { ffqBanqiLiveWatchPayloadFor } from './routes/ffq-banqi-games.js';
import { createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';
import './variant-tenant/register-tenants.js';
import { handleApiRequest } from './http-api.js';
import { collectLiveRoomStats } from './live-room-stats.js';
import { onlineFollowingRows } from './online-following.js';
import { close, getPool, init } from './persistence-db.js';
import { listRecentPublicGames } from './persistence-games.js';
import { filterReplayableGames, markUnavailableGames } from './replayable-games.js';
import { clearWatchInitialReplayCache, tryHandle } from './routes/games.js';
import type { HttpApiContext } from './routes/lib.js';
import { canServeLiveBoard } from './server-policy.js';
import { registeredVariantTenants, type TenantManagedRoom } from './variant-tenant/registry.js';
import { listedOnSurface, listWatchChannels, watchChannelForId } from './watch-channels.js';
import {
  collectLiveTvCandidates,
  liveWatchPayloadForFeatured,
  resetLiveTvFeaturedForTest,
} from './watch-live.js';
import { clearWatchRailCache } from './watch-rail-cache.js';

const FLAG = 'MISTBOARD_FFQ_BANQI_ENABLED';
const spec = gameSpecForId(FFQ_BANQI_SPEC_ID);
const originalSurface = spec.publicSurface;
// These prelaunch fixtures intentionally exercise the hidden state.
beforeEach(() => {
  spec.publicSurface = 'hidden';
});
afterEach(() => {
  spec.publicSurface = originalSurface;
});
const ROOM = 'ffq_discovery';
const SECRET = 'FFQ-CANONICAL-SETUP-MUST-NOT-REACH-DISCOVERY';
const now = 1_800_000_000_000;
const ctx = { rooms: new Map() } as unknown as HttpApiContext;

test('FFQ discovery drops prefixed and legacy rows before replay or page lookup', async (t) => {
  const previous = process.env[FLAG];
  process.env[FLAG] = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
  });
  assert.equal(ffqBanqiEnabled(), true);
  const rows = [
    { roomId: ROOM, variant: FFQ_BANQI_SPEC_ID, setup: SECRET },
    { roomId: 'legacy-ffq', variant: FFQ_BANQI_SPEC_ID, setup: SECRET },
    { roomId: 'ffq_metadata-mismatch', variant: 'banqi', setup: SECRET },
    { roomId: 'bq_public', variant: 'banqi' },
  ];
  const lookedUp: string[] = [];
  const loaded: string[][] = [];
  const deps = {
    registrationForRoomId: (roomId: string) => {
      lookedUp.push(roomId);
      return { replays: () => true };
    },
    loadRoomsEvents: async (ids: readonly string[]) => {
      loaded.push([...ids]);
      return new Map(ids.map((id) => [id, []]));
    },
    gamePageUrl: (roomId: string) => {
      assert.equal(roomId, 'bq_public', 'excluded rows must not reach page lookup');
      return `/banqi/game/${roomId}`;
    },
  };
  const discovery = await filterReplayableGames(rows, deps);
  assert.deepEqual(discovery, [rows[3]]);
  assert.deepEqual(loaded, [['bq_public']]);
  assert.deepEqual(lookedUp, ['bq_public']);
  const history = await markUnavailableGames(rows, deps);
  assert.deepEqual(history, [rows[3]], 'profiles and favorites must drop FFQ, not mark it');
  assert.doesNotMatch(JSON.stringify({ discovery, history }), /ffq|FFQ|setup/);
  assert.deepEqual(await filterReplayableGames([{ roomId: ROOM }], deps), []);
});

test('FFQ stays off current games, TV and presence Watch links with an enabled tenant', async (t) => {
  const previous = process.env[FLAG];
  process.env[FLAG] = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
  });
  assert.equal(
    registeredVariantTenants().some((entry) => entry.gameSpecId === FFQ_BANQI_SPEC_ID),
    true,
    'exercise the production FFQ registration',
  );
  const rooms = ffqBanqiRooms as unknown as Map<string, TenantManagedRoom>;
  const room = {
    id: ROOM,
    clients: new Set([
      { id: 'red-client', userId: 'admin-red', seat: 'red' },
      { id: 'black-client', userId: 'admin-black', seat: 'black' },
    ]),
    projection: {
      state: { status: { type: 'playing' }, moveNumber: 10 },
      seats: { red: 'red-client', black: 'black-client' },
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    },
    events: [{ type: 'move-played', at: now - 1_000 }],
    seatTokens: { red: { userHandle: 'red-admin' }, black: { userHandle: 'black-admin' } },
    pendingWrites: Promise.resolve(),
  } as unknown as TenantManagedRoom;
  rooms.set(ROOM, room);
  const registration = registeredVariantTenants().find(
    (entry) => entry.gameSpecId === FFQ_BANQI_SPEC_ID,
  )!;
  assert.equal(registration.lobby, null);
  assert.equal(registration.watch?.channelId, FFQ_BANQI_SPEC_ID);
  assert.ok(registration.export, 'finished public records have a tenant export hook');
  assert.equal(registration.card, null);
  t.after(() => rooms.clear());
  assert.equal(canServeLiveBoard(FFQ_BANQI_SPEC_ID), true, 'the public mask remains valid');
  assert.equal(listedOnSurface(FFQ_BANQI_SPEC_ID), false);
  assert.equal(watchChannelForId(FFQ_BANQI_SPEC_ID), null);
  const channels = listWatchChannels();
  const games = collectCurrentGames(ctx, now);
  const candidates = collectLiveTvCandidates(ctx, now);
  assert.deepEqual(games, []);
  assert.deepEqual(candidates, []);
  const stats = collectLiveRoomStats(ctx, now);
  assert.equal(
    countCurrentGames(ctx, now),
    0,
    'playtest rooms do not inflate public activity totals',
  );
  assert.equal(stats.playingBySpec[FFQ_BANQI_SPEC_ID], undefined);
  assert.equal(stats.playingRoomByUserId.size, 0);
  assert.equal(stats.onlineIdentities.has('u:admin-red'), true, 'online presence is retained');
  const following = onlineFollowingRows(
    [
      {
        userId: 'admin-red',
        handle: 'red-admin',
        displayName: 'Red admin',
        title: null,
        lastSeenMs: now,
      },
    ],
    stats,
    new Map(),
  );
  assert.equal(following[0]?.roomUrl, null);
  assert.doesNotMatch(JSON.stringify({ channels, games, candidates, following }), /ffq|FFQ|setup/);
  assert.equal(
    await liveWatchPayloadForFeatured({
      channelId: FFQ_BANQI_SPEC_ID,
      gameSpecId: FFQ_BANQI_SPEC_ID,
      roomId: ROOM,
    } as Parameters<typeof liveWatchPayloadForFeatured>[0]),
    null,
  );

  const spec = gameSpecForId(FFQ_BANQI_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'casual';
  try {
    assert.equal(listedOnSurface(FFQ_BANQI_SPEC_ID), true);
    assert.equal(watchChannelForId(FFQ_BANQI_SPEC_ID)?.label, 'Fanfanqi');
    for (const channel of ['top', 'engines'])
      assert.ok(watchChannelForId(channel)?.legacyVariants.includes(FFQ_BANQI_SPEC_ID));
    assert.equal(collectCurrentGames(ctx, now)[0]?.roomId, ROOM);
    const launched = collectLiveRoomStats(ctx, now);
    assert.equal(launched.playingBySpec[FFQ_BANQI_SPEC_ID], 2);
    assert.equal(launched.playingRoomByUserId.get('admin-red'), ROOM);
    process.env[FLAG] = 'false';
    assert.equal(watchChannelForId(FFQ_BANQI_SPEC_ID), null);
    assert.deepEqual(collectCurrentGames(ctx, now), []);
  } finally {
    spec.publicSurface = surface;
  }
});

test('FFQ never seeds initial watch replay or leaks through serialized public lists', async (t) => {
  const previous = process.env[FLAG];
  process.env[FLAG] = 'true';
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  clearWatchRailCache();
  clearWatchInitialReplayCache();
  t.after(async () => {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
    clearWatchRailCache();
    clearWatchInitialReplayCache();
    await close();
  });
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  // Deliberately return a bad row despite SQL filters, to check the response
  // boundary independently of persistence. The metadata itself is sensitive.
  t.mock.method(getPool(), 'query', async (sql: string) => {
    if (sql.includes('FROM game_participants')) return { rows: [] };
    if (sql.includes('FROM games')) {
      if (sql.includes("games.status = 'running'")) return { rows: [{ count: 0 }] };
      return {
        rows: [
          {
            room_id: ROOM,
            variant: FFQ_BANQI_SPEC_ID,
            mode: 'pvp',
            result: 'draw',
            termination: 'draw',
            ply_count: 30,
            started_at: new Date(now - 60_000),
            ended_at: new Date(now),
            white_name: SECRET,
            black_name: SECRET,
            visibility: 'public',
            time_control: { setup: SECRET },
          },
        ],
      };
    }
    assert.fail(`excluded room reached event loading: ${sql}`);
  });
  for (const url of [
    '/api/watch',
    '/api/watch?curated=0',
    '/api/games/recent',
    '/api/games/showcase',
    '/api/eve-games/recent',
  ]) {
    let status = 0;
    let body = '';
    const response = {
      writeHead: (code: number) => {
        status = code;
      },
      end: (value: string) => {
        body = value;
      },
    } as unknown as ServerResponse;
    const parsedUrl = new URL(url, 'http://localhost');
    const handled = await tryHandle(
      ctx,
      { method: 'GET', url } as IncomingMessage,
      response,
      parsedUrl.pathname,
      parsedUrl,
    );
    assert.equal(handled, true, url);
    assert.equal(status, 200, url);
    assert.doesNotMatch(body, /ffq|FFQ|setup|initialReplay/, url);
    const payload = JSON.parse(body);
    assert.deepEqual(payload.unlocked ?? payload.games, [], url);
    if (payload.channels) {
      for (const channel of payload.channels) {
        assert.equal(channel.unlockedCount, 0);
        assert.equal(channel.topPlayer, null);
      }
    }
  }
});

function roomFor(
  setup: ReturnType<typeof createFFQBanqiDeal>,
  correspondence = false,
  finished = false,
  rated = false,
) {
  const moves: FFQBanqiMove[] = Array.from({ length: 32 }, (_, index) => index)
    .filter((index) => !(FFQ_BANQI_FACE_UP_SQUARES as readonly number[]).includes(index))
    .slice(0, 8)
    .map((index) => ({ from: index, to: index }));

  const events: FFQBanqiEvent[] = [
    {
      type: 'room-created',
      at: now - 60_000,
      roomId: ROOM,
      gameSpecId: FFQ_BANQI_SPEC_ID,
      setup: { deal: setup },
      ...(rated ? { rated: true } : {}),
      timeControl: {
        initialMs: correspondence ? 259_200_000 : 300_000,
        incrementMs: correspondence ? 0 : 5_000,
        ...(correspondence ? { daysPerMove: 3 } : {}),
      },
    },
    { type: 'seat-assigned', at: now - 59_000, roomId: ROOM, clientId: 'r', seat: 'red' },
    { type: 'seat-assigned', at: now - 58_000, roomId: ROOM, clientId: 'b', seat: 'black' },
    ...moves.map(
      (move, index): FFQBanqiEvent => ({
        type: 'move-played',
        at: now - 9_000 + index * 1_000,
        roomId: ROOM,
        color: index % 2 === 0 ? 'red' : 'black',
        move,
      }),
    ),
  ];
  if (finished) events.push({ type: 'seat-resigned', roomId: ROOM, color: 'black', at: now });
  const created = createTenantRuntimeRoomFromEvents(ffqBanqiTenant, events);
  assert.ok(created.ok);
  return created.room;
}

test('launched FFQ discovery lists correspondence while live TV stays masked and live-only', async (t) => {
  const spec = gameSpecForId(FFQ_BANQI_SPEC_ID);
  const surface = spec.publicSurface;
  const flag = process.env[FLAG];
  spec.publicSurface = 'casual';
  process.env[FLAG] = 'true';
  t.after(() => {
    spec.publicSurface = surface;
    if (flag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = flag;
    ffqBanqiRooms.clear();
  });
  const deal = createFFQBanqiDeal(800);
  const swapped = [...deal];
  const i = 24;
  const j = swapped.findIndex(
    (piece, index) =>
      !FFQ_BANQI_FACE_UP_SQUARES.includes(index as 6) &&
      index > i &&
      JSON.stringify(piece) !== JSON.stringify(deal[i]),
  );
  assert.ok(j > i);
  [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
  const room = roomFor(deal);
  const payload = ffqBanqiLiveWatchPayloadFor(ROOM, room);
  assert.ok(payload);
  const serialized = JSON.stringify(payload);
  assert.equal(serialized, JSON.stringify(ffqBanqiLiveWatchPayloadFor(ROOM, roomFor(swapped))));
  JSON.parse(serialized, (key, value) => {
    assert.ok(!['setup', 'deal', 'seed'].includes(key));
    if (value && typeof value === 'object' && value.faceDown === true)
      assert.deepEqual(value, { faceDown: true });
    return value;
  });
  ffqBanqiRooms.set(ROOM, room);
  assert.equal(collectCurrentGames(ctx, now)[0]?.roomId, ROOM);
  const candidate = collectLiveTvCandidates(ctx, now)[0];
  assert.ok(candidate);
  assert.deepEqual(await liveWatchPayloadForFeatured(candidate), payload);
  const rows = [{ roomId: ROOM, variant: FFQ_BANQI_SPEC_ID }];
  const deps = {
    registrationForRoomId: () => ({ replays: () => true }),
    loadRoomsEvents: async () => new Map([[ROOM, room.events]]),
    gamePageUrl: () => `/ffq-banqi/game/${ROOM}`,
  };
  assert.deepEqual(await filterReplayableGames(rows, deps), rows);
  assert.deepEqual(await markUnavailableGames(rows, deps), rows);
  const correspondence = roomFor(deal, true);
  ffqBanqiRooms.set(ROOM, correspondence);
  assert.equal(ffqBanqiLiveWatchPayloadFor(ROOM, correspondence), null);
  assert.equal(collectCurrentGames(ctx, now)[0]?.roomId, ROOM);
  assert.equal(collectCurrentGames(ctx, now)[0]?.timeClass, 'correspondence');
  assert.deepEqual(collectLiveTvCandidates(ctx, now), []);
  assert.equal(countCurrentGames(ctx, now), 1);
  assert.deepEqual(
    await filterReplayableGames([{ ...rows[0]!, timeControl: { daysPerMove: 3 } }], deps),
    [{ ...rows[0]!, timeControl: { daysPerMove: 3 } }],
  );
  // Rated since 2026-12-12: a rated room's TV payload says so, and the rated
  // flag widens nothing. The whole payload is still identical across two deals
  // that differ only in a covered piece.
  const ratedPayload = ffqBanqiLiveWatchPayloadFor(ROOM, roomFor(deal, false, false, true));
  assert.ok(ratedPayload);
  assert.equal((payload.game as { rated: boolean }).rated, false);
  assert.equal((ratedPayload.game as { rated: boolean }).rated, true);
  assert.equal(
    JSON.stringify(ratedPayload),
    JSON.stringify(ffqBanqiLiveWatchPayloadFor(ROOM, roomFor(swapped, false, false, true))),
  );
  assert.equal(
    JSON.stringify(ratedPayload),
    serialized.replace('"rated":false', '"rated":true'),
    'the rated flag is the only difference from the casual payload',
  );
  process.env[FLAG] = 'false';
  assert.equal(ffqBanqiLiveWatchPayloadFor(ROOM, room), null);
});

// A board following a live game names it (?room=&ply=) on every poll. Refusing
// that name as a private read made the homepage drop a running game every 12 s
// and air an old one, then find the same game again.
test('a TV board keeps following a live FFQ game through the whole API door', async (t) => {
  const spec = gameSpecForId(FFQ_BANQI_SPEC_ID);
  const surface = spec.publicSurface;
  const flag = process.env[FLAG];
  spec.publicSurface = 'casual';
  process.env[FLAG] = 'true';
  t.mock.timers.enable({ apis: ['Date'], now });
  resetLiveTvFeaturedForTest();
  t.after(() => {
    spec.publicSurface = surface;
    if (flag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = flag;
    ffqBanqiRooms.clear();
    resetLiveTvFeaturedForTest();
  });
  const poll = async (query: string) => {
    let status = 0;
    let body = '';
    const response = {
      setHeader: () => {},
      writeHead: (code: number) => {
        status = code;
      },
      end: (value: string) => {
        body = value;
      },
    } as unknown as ServerResponse;
    const url = `/api/watch/live?channel=top${query}`;
    await handleApiRequest(ctx, { method: 'GET', url, headers: {} } as IncomingMessage, response);
    return { body, status };
  };
  const deal = createFFQBanqiDeal(800);
  ffqBanqiRooms.set(ROOM, roomFor(deal));
  const tuned = await poll('');
  assert.equal(tuned.status, 200);
  const ply = JSON.parse(tuned.body).featured.ply as number;

  const following = await poll(`&room=${ROOM}&ply=${ply}`);
  assert.equal(following.status, 200);
  const { featured } = JSON.parse(following.body);
  assert.equal(featured.roomId, ROOM);
  assert.equal('payload' in featured, false, 'an unchanged position carries no board');

  // Naming the room adds nothing to what the plain feed says: the next move
  // arrives in the same masked frame, whatever lies under the covered pieces.
  const behind = await poll(`&room=${ROOM}&ply=${ply - 1}`);
  assert.equal(behind.body, tuned.body);
  const swapped = [...deal];
  const i = 24;
  const j = swapped.findIndex(
    (piece, index) =>
      !(FFQ_BANQI_FACE_UP_SQUARES as readonly number[]).includes(index) &&
      index > i &&
      JSON.stringify(piece) !== JSON.stringify(deal[i]),
  );
  assert.ok(j > i);
  [swapped[i], swapped[j]] = [swapped[j]!, swapped[i]!];
  ffqBanqiRooms.set(ROOM, roomFor(swapped));
  assert.equal((await poll(`&room=${ROOM}&ply=${ply - 1}`)).body, behind.body);

  // Behind a closed door the name finds nothing.
  spec.publicSurface = 'hidden';
  const hidden = await poll(`&room=${ROOM}&ply=${ply}`);
  assert.equal(JSON.parse(hidden.body).featured, null);
});

test('finished public FFQ correspondence lists the whole summary without covered identities', async (t) => {
  spec.publicSurface = 'casual';
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(() => close());
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  const deal = createFFQBanqiDeal(800);
  const swapped = [...deal];
  const i = 24;
  const j = swapped.findIndex(
    (piece, index) =>
      index > i &&
      !(FFQ_BANQI_FACE_UP_SQUARES as readonly number[]).includes(index) &&
      JSON.stringify(piece) !== JSON.stringify(deal[i]),
  );
  assert.ok(j > i);
  [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
  const rooms = [roomFor(deal, true, true), roomFor(swapped, true, true)];
  let current = rooms[0]!;
  const registration = registeredVariantTenants().find(
    (entry) => entry.gameSpecId === FFQ_BANQI_SPEC_ID,
  )!;
  const deps = {
    registrationForRoomId: () => registration,
    loadRoomsEvents: async () => new Map([[ROOM, current.events]]),
    gamePageUrl: () => `/ffq-banqi/game/${ROOM}`,
  };
  t.mock.method(getPool(), 'query', async (sql: string) => {
    if (sql.includes('FROM game_participants')) return { rows: [] };
    assert.ok(sql.includes('FROM games'), sql);
    assert.match(sql, /games.visibility = 'public'/);
    return {
      rows: [
        {
          room_id: ROOM,
          variant: FFQ_BANQI_SPEC_ID,
          mode: 'pvp',
          result: 'red-wins',
          termination: 'resignation',
          ply_count: 8,
          started_at: new Date(now - 60_000),
          ended_at: new Date(now),
          white_name: 'Red',
          black_name: 'Black',
          corpus_id: null,
          rated: false,
          visibility: 'public',
          initial_ms: 259_200_000,
          increment_ms: 0,
          job_id: null,
          game_index: null,
          white_engine_id: null,
          black_engine_id: null,
          time_control: current.projection.timeControl,
        },
      ],
    };
  });
  const outputs: string[] = [];
  const profileOutputs: string[] = [];
  for (const room of rooms) {
    current = room;
    assert.notEqual(room.projection.state.status.type, 'playing');
    assert.equal(room.projection.state.board[i]?.faceDown, true);
    assert.equal(room.projection.state.board[j]?.faceDown, true);
    const rows = await listRecentPublicGames();
    const listed = await filterReplayableGames(rows, deps);
    assert.equal(listed.length, 1, 'finished public correspondence must be listed');
    const profile = await markUnavailableGames(rows, deps);
    assert.equal(profile.length, 1);
    profileOutputs.push(JSON.stringify(profile));
    // Serialize the actual complete list result, with no field picking or redaction.
    const serialized = JSON.stringify(listed);
    assert.doesNotMatch(serialized, /"(?:setup|deal|seed|piece|role|board)"/);
    outputs.push(serialized);
    spec.publicSurface = 'hidden';
    assert.deepEqual(
      await filterReplayableGames(rows, deps),
      [],
      'the same game stays unlisted before launch',
    );
    assert.deepEqual(await markUnavailableGames(rows, deps), []);
    spec.publicSurface = 'casual';
  }
  assert.equal(outputs[0], outputs[1], 'swapping covered pieces cannot change a listed row');
  assert.deepEqual(profileOutputs, outputs, 'profile summaries share the same safe list rows');
});
