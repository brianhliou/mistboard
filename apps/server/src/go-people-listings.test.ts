// Go 9x9 between two people (#1231) launched as a casual surface, so its games
// list like any public variant's. These tests hold both halves over the same
// rooms: with the spec put back to hidden, the games stay off TV, current
// games, live activity totals and Watch links, the watch and recent-games
// routes, and profile and replay lists as other people see them; with it
// public, the same live room and the same finished row list. So neither a
// filter that drops everything nor one that ignores the spec passes. The rooms
// are real ones rebuilt from their event logs, every list output is serialized
// whole, and the flag is on throughout: listing follows the spec, not the flag.
// The routes also see the public eve game the dev fixture seeder records
// (seed-variant-fixtures.ts).
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import {
  correspondenceTimeControl,
  GO_SPEC_ID,
  type GoRoomMove,
  gameSpecForId,
} from '@mistboard/game';
import { collectCurrentGames, countCurrentGames } from './current-games.js';
import { goRooms } from './go-registration.js';
import { type GoEvent, goTenant } from './go-tenant.js';
import { collectLiveRoomStats } from './live-room-stats.js';
import { onlineFollowingRows } from './online-following.js';
import { close, getPool, init } from './persistence-db.js';
import { filterReplayableGames, markUnavailableGames } from './replayable-games.js';
import { seeksVisibleTo } from './routes/correspondence-seeks.js';
import { clearWatchInitialReplayCache, tryHandle } from './routes/games.js';
import type { HttpApiContext } from './routes/lib.js';
import './variant-tenant/register-tenants.js';
import { registeredVariantTenants, type TenantManagedRoom } from './variant-tenant/registry.js';
import { createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';
import { listedOnSurface, listWatchChannels } from './watch-channels.js';
import { collectLiveTvCandidates, liveWatchPayloadForFeatured } from './watch-live.js';
import { clearWatchRailCache } from './watch-rail-cache.js';

const FLAG = 'MISTBOARD_GO_ENABLED';
const now = 1_800_000_000_000;
const ctx = { rooms: new Map() } as unknown as HttpApiContext;
const LIVE = 'go_people_live';
const DONE = 'go_people_done';
const CORR = 'go_people_corr';
const at = (x: number, y: number) => y * 9 + x;
const GO_PATTERN = /go_people|"go"/;

function goRoom(
  roomId: string,
  finished: boolean,
  timeControl: Record<string, number> = { initialMs: 300_000, incrementMs: 5_000 },
) {
  const moves: GoRoomMove[] = [
    { type: 'place', point: at(2, 2) },
    { type: 'place', point: at(6, 6) },
    { type: 'place', point: at(2, 6) },
    { type: 'place', point: at(6, 2) },
  ];
  const events: GoEvent[] = [
    {
      type: 'room-created',
      at: now - 60_000,
      roomId,
      gameSpecId: GO_SPEC_ID,
      timeControl,
    } as GoEvent,
    { type: 'seat-assigned', at: now - 59_000, roomId, clientId: 'b', seat: 'black' },
    { type: 'seat-assigned', at: now - 58_000, roomId, clientId: 'w', seat: 'white' },
    ...moves.map(
      (move, index): GoEvent => ({
        type: 'move-played',
        at: now - 9_000 + index * 1_000,
        roomId,
        color: index % 2 === 0 ? 'black' : 'white',
        move,
      }),
    ),
  ];
  if (finished) events.push({ type: 'seat-resigned', at: now - 1_000, roomId, color: 'white' });
  const created = createTenantRuntimeRoomFromEvents(goTenant, events);
  assert.ok(created.ok, JSON.stringify(created));
  const room = created.room;
  // Seated sockets as the live-room collectors read them.
  Object.assign(room, {
    clients: new Set([
      { id: 'b', userId: 'admin-black', seat: 'black' },
      { id: 'w', userId: 'admin-white', seat: 'white' },
    ]),
    seatTokens: { black: { userHandle: 'black-admin' }, white: { userHandle: 'white-admin' } },
  });
  return room;
}

function withFlagOn(t: import('node:test').TestContext) {
  const previous = process.env[FLAG];
  process.env[FLAG] = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
  });
}

/** Puts Go back to a hidden spec for one test, as it was before its launch. */
function hideSpec(t: import('node:test').TestContext) {
  const spec = gameSpecForId(GO_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'hidden';
  t.after(() => {
    spec.publicSurface = surface;
  });
}

function launchedWhile<T>(run: () => T): T {
  const spec = gameSpecForId(GO_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'casual';
  try {
    return run();
  } finally {
    spec.publicSurface = surface;
  }
}

test('live Go games between people list once launched, and stay off TV, current games and live totals while hidden', async (t) => {
  withFlagOn(t);
  hideSpec(t);
  const rooms = goRooms as unknown as Map<string, TenantManagedRoom>;
  const live = goRoom(LIVE, false);
  const done = goRoom(DONE, true);
  assert.equal(live.projection.state.status.type, 'playing');
  assert.equal(done.projection.state.status.type, 'finished');
  rooms.set(LIVE, live as unknown as TenantManagedRoom);
  rooms.set(DONE, done as unknown as TenantManagedRoom);
  t.after(() => {
    rooms.delete(LIVE);
    rooms.delete(DONE);
  });
  const registration = registeredVariantTenants().find((entry) => entry.gameSpecId === GO_SPEC_ID);
  assert.ok(registration, 'the production Go registration');
  assert.equal(listedOnSurface(GO_SPEC_ID), false);

  const games = collectCurrentGames(ctx, now);
  const candidates = collectLiveTvCandidates(ctx, now);
  const stats = collectLiveRoomStats(ctx, now);
  const channels = listWatchChannels();
  const following = onlineFollowingRows(
    [
      {
        userId: 'admin-black',
        handle: 'black-admin',
        displayName: 'Black admin',
        title: null,
        lastSeenMs: now,
      },
    ],
    stats,
    new Map(),
  );
  const serialized = JSON.stringify({
    games,
    candidates,
    channels,
    following,
    playing: countCurrentGames(ctx, now),
    playingBySpec: stats.playingBySpec,
    playingRoomByUserId: [...stats.playingRoomByUserId],
  });
  assert.doesNotMatch(serialized, GO_PATTERN, serialized);
  assert.equal(countCurrentGames(ctx, now), 0);
  assert.equal(following[0]?.roomUrl, null, 'no Watch link to the admin seat');
  assert.equal(
    await liveWatchPayloadForFeatured({
      channelId: GO_SPEC_ID,
      gameSpecId: GO_SPEC_ID,
      roomId: LIVE,
    } as Parameters<typeof liveWatchPayloadForFeatured>[0]),
    null,
  );

  // Launched: the same rooms list.
  launchedWhile(() => {
    assert.equal(listedOnSurface(GO_SPEC_ID), true);
    const listed = collectCurrentGames(ctx, now).map((game) => game.roomId);
    assert.ok(listed.includes(LIVE), JSON.stringify(listed));
    assert.equal(collectLiveRoomStats(ctx, now).playingBySpec[GO_SPEC_ID], 2);
  });
});

test('a finished Go game between people lists once launched, and stays off replay, profile and recent lists while hidden', async (t) => {
  withFlagOn(t);
  hideSpec(t);
  const done = goRoom(DONE, true);
  const registration = registeredVariantTenants().find((entry) => entry.gameSpecId === GO_SPEC_ID)!;
  const rows = [{ roomId: DONE, variant: GO_SPEC_ID, mode: 'pvp' }];
  const deps = {
    registrationForRoomId: () => registration,
    loadRoomsEvents: async () => new Map([[DONE, done.events]]),
    gamePageUrl: () => `/go/game/${DONE}`,
  };
  const discovery = await filterReplayableGames(rows, deps);
  const history = await markUnavailableGames(rows, deps);
  assert.doesNotMatch(JSON.stringify({ discovery, history }), GO_PATTERN);
  assert.deepEqual(discovery, []);
  assert.deepEqual(history, [], 'a profile as others see it drops the game, not marks it');

  // Launched: the same row lists.
  const spec = gameSpecForId(GO_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'casual';
  try {
    assert.equal((await filterReplayableGames(rows, deps)).length, 1);
    assert.equal((await markUnavailableGames(rows, deps)).length, 1);
  } finally {
    spec.publicSurface = surface;
  }

  // The routes, with a database that returns the Go row despite the SQL filter.
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  clearWatchRailCache();
  clearWatchInitialReplayCache();
  t.after(async () => {
    clearWatchRailCache();
    clearWatchInitialReplayCache();
    await close();
  });
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  t.mock.method(getPool(), 'query', async (sql: string) => {
    if (sql.includes('FROM game_participants')) return { rows: [] };
    if (sql.includes('FROM games')) {
      if (sql.includes("games.status = 'running'")) return { rows: [{ count: 0 }] };
      return {
        rows: [
          {
            room_id: DONE,
            variant: GO_SPEC_ID,
            mode: 'pvp',
            result: 'black-wins',
            termination: 'resignation',
            ply_count: 4,
            started_at: new Date(now - 60_000),
            ended_at: new Date(now),
            white_name: 'white-admin',
            black_name: 'black-admin',
            visibility: 'public',
            time_control: { initialMs: 300_000, incrementMs: 5_000 },
          },
          // The finished game the dev fixture seeder records: public, eve, unrated.
          {
            room_id: 'go_sample_0007',
            variant: GO_SPEC_ID,
            mode: 'eve',
            result: 'white-wins',
            termination: 'points',
            ply_count: 140,
            started_at: new Date(now - 60_000),
            ended_at: new Date(now),
            white_name: 'Random self-play (white)',
            black_name: 'Random self-play (black)',
            visibility: 'public',
            time_control: null,
          },
        ],
      };
    }
    assert.fail(`a hidden Go room reached event loading: ${sql}`);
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
    assert.doesNotMatch(body, /go_people|go_sample|black-admin|white-admin|self-play/, url);
    const payload = JSON.parse(body);
    assert.deepEqual(payload.unlocked ?? payload.games, [], url);
  }
});

// Correspondence Go (#1231): a days-per-move room lists once launched and stays
// off the same lists while hidden; an open Go seek shows to everyone.
test('a Go correspondence game follows the spec, and an open Go seek shows to everyone', async (t) => {
  withFlagOn(t);
  hideSpec(t);
  const rooms = goRooms as unknown as Map<string, TenantManagedRoom>;
  const corr = goRoom(CORR, false, correspondenceTimeControl(3));
  assert.equal(corr.projection.timeControl?.daysPerMove, 3);
  rooms.set(CORR, corr as unknown as TenantManagedRoom);
  t.after(() => rooms.delete(CORR));
  const stats = collectLiveRoomStats(ctx, now);
  const serialized = JSON.stringify({
    games: collectCurrentGames(ctx, now),
    candidates: collectLiveTvCandidates(ctx, now),
    channels: listWatchChannels(),
    playing: countCurrentGames(ctx, now),
    playingBySpec: stats.playingBySpec,
    playingRoomByUserId: [...stats.playingRoomByUserId],
  });
  assert.doesNotMatch(serialized, GO_PATTERN, serialized);
  launchedWhile(() => {
    const listed = collectCurrentGames(ctx, now).map((game) => game.roomId);
    assert.ok(listed.includes(CORR), `the room lists once public ${JSON.stringify(listed)}`);
  });

  // Open seeks: the /correspondence board, the lobby rail and the signed-out
  // challenge page all read seeksVisibleTo, which follows the launched list.
  const seeks = [
    { gameSpecId: GO_SPEC_ID },
    { gameSpecId: 'xiangqi' },
    { gameSpecId: 'ffq-banqi' },
  ];
  assert.deepEqual(
    await seeksVisibleTo(seeks, null),
    [{ gameSpecId: GO_SPEC_ID }, { gameSpecId: 'xiangqi' }],
    'guest; planted: the hidden FFQ seek is dropped',
  );
});
