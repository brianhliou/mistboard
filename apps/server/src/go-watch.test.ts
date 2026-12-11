// Go 9x9 on TV (#1231): the registration names its channel, a live game's
// payload is the whole public board with no seat secrets and no ending, and the
// kill switch takes the channel, the candidate and the payload away. The gate
// on the spec's own surface is go-people-listings.test.ts's.
//
// Planted failure: the same room must be listed with the switch on, so a gate
// that drops every Go row (or a fixture that is never eligible) fails here
// rather than passing the absent checks vacuously.

import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import {
  GO_SPEC_ID,
  type GoColor,
  type GoRoomMove,
  gameSpecForId,
  goBotEngineId,
} from '@mistboard/game';
import { collectCurrentGames } from './current-games.js';
import { goRooms } from './go-registration.js';
import { type GoEvent, goTenant } from './go-tenant.js';
import { buildOpenApiDocument } from './openapi.js';
import { goLiveWatchPayload } from './routes/go-games.js';
import type { HttpApiContext } from './routes/lib.js';
import './variant-tenant/register-tenants.js';
import { variantTenantForSpecId } from './variant-tenant/registry.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
} from './variant-tenant/runtime.js';
import { listWatchChannels, watchChannelForId } from './watch-channels.js';
import {
  collectLiveTvCandidates,
  type LiveTvCandidate,
  liveWatchPayloadForFeatured,
} from './watch-live.js';

const ROOM_ID = 'go_watch-1';
const BOT = goBotEngineId(3);
const ctx = { rooms: new Map() } as unknown as HttpApiContext;
const originalFlag = process.env.MISTBOARD_GO_ENABLED;
const at = (x: number, y: number) => y * 9 + x;

/** The featured path's view of this room, as the live election hands it over. */
const featured = {
  channelId: GO_SPEC_ID,
  gameSpecId: GO_SPEC_ID,
  roomId: ROOM_ID,
} as unknown as LiveTvCandidate;

function setFlag(enabled: boolean) {
  process.env.MISTBOARD_GO_ENABLED = enabled ? 'true' : 'false';
}

type Played = [GoColor, GoRoomMove];
const OPENING: Played[] = [
  ['black', { type: 'place', point: at(2, 2) }],
  ['white', { type: 'place', point: at(6, 6) }],
];
const BOTH_PASS: Played[] = [
  ['black', { type: 'pass' }],
  // The pass that ends play carries the server's count proposal.
  ['white', { type: 'pass', dead: [] }],
];

/** A live 5+5 room, a signed-in Black against the level 3 bot. */
function liveRoom(lastAt: number, moves: Played[] = OPENING) {
  const events: GoEvent[] = [
    {
      type: 'room-created',
      at: lastAt - 60_000,
      roomId: ROOM_ID,
      gameSpecId: GO_SPEC_ID,
      rated: false,
      pveBotId: BOT,
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    } as GoEvent,
    {
      type: 'seat-assigned',
      at: lastAt - 59_000,
      roomId: ROOM_ID,
      clientId: 'c-black',
      seat: 'black',
    },
    { type: 'seat-assigned', at: lastAt - 58_000, roomId: ROOM_ID, clientId: BOT, seat: 'white' },
  ];
  const created = createTenantRuntimeRoomFromEvents(goTenant, events);
  assert.ok(created.ok, JSON.stringify(created));
  const room = created.room;
  room.seatTokens = {
    black: { userDisplayName: 'Ada', userHandle: 'ada', userId: 'user-ada' },
  } as unknown as typeof room.seatTokens;
  moves.forEach(([color, move], index) => {
    appendTenantRuntimeEvent(goTenant, room, {
      type: 'move-played',
      at: lastAt - (moves.length - 1 - index) * 1_000,
      roomId: ROOM_ID,
      color,
      move,
    });
  });
  assert.equal(room.projection.state.status.type, 'playing');
  return room;
}

function documentedChannels(): string[][] {
  const doc = buildOpenApiDocument('https://mistboard.com') as {
    paths: Record<
      string,
      { get: { parameters: Array<{ name: string; schema: { enum?: string[] } }> } }
    >;
  };
  return ['/api/watch', '/api/watch/live'].map(
    (path) => doc.paths[path]!.get.parameters.find((p) => p.name === 'channel')!.schema.enum!,
  );
}

/** Every listing a logged-out visitor reads: the channel rail, the live
 *  election, /games and the API reference. */
function listings(now: number) {
  return {
    channel: watchChannelForId(GO_SPEC_ID)?.family ?? null,
    railed: listWatchChannels().some((channel) => channel.id === GO_SPEC_ID),
    live: collectLiveTvCandidates(ctx, now).some((game) => game.roomId === ROOM_ID),
    current: collectCurrentGames(ctx, now).some((game) => game.roomId === ROOM_ID),
    documented: documentedChannels().map((list) => list.includes(GO_SPEC_ID)),
  };
}

// TV is a launched surface, so each case runs with the spec public, whatever the
// shipped switch says; the last one puts it back to hidden.
const spec = gameSpecForId(GO_SPEC_ID) as { publicSurface: string };
const shippedSurface = spec.publicSurface;
beforeEach(() => {
  spec.publicSurface = 'casual';
});

afterEach(() => {
  spec.publicSurface = shippedSurface;
  goRooms.clear();
  if (originalFlag === undefined) delete process.env.MISTBOARD_GO_ENABLED;
  else process.env.MISTBOARD_GO_ENABLED = originalFlag;
});

test('go watch: the registration names its channel and family', () => {
  assert.deepEqual(variantTenantForSpecId(GO_SPEC_ID)?.watch, {
    channelId: 'go',
    family: 'go',
    label: gameSpecForId(GO_SPEC_ID).publicName,
    legacyVariants: ['go'],
  });
});

test('go watch: the kill switch takes the channel and the live game away', () => {
  const now = 1_800_000_000_000;
  goRooms.set(ROOM_ID, liveRoom(now - 1_000));
  setFlag(true);
  assert.deepEqual(listings(now), {
    channel: 'go',
    railed: true,
    live: true,
    current: true,
    documented: [true, true],
  });
  for (const id of ['top', 'engines'])
    assert.ok(watchChannelForId(id)?.legacyVariants.includes(GO_SPEC_ID), id);
  setFlag(false);
  assert.deepEqual(listings(now), {
    channel: null,
    railed: false,
    live: false,
    current: false,
    documented: [false, false],
  });
});

test('go watch: the live payload is the whole board and nothing about the seats', async () => {
  goRooms.set(ROOM_ID, liveRoom(Date.now()));
  setFlag(true);
  const payload = await goLiveWatchPayload(ROOM_ID);
  assert.ok(payload);
  assert.equal(payload.game.roomId, ROOM_ID);
  assert.equal(payload.game.variant, GO_SPEC_ID);
  assert.equal(payload.game.mode, 'pve');
  assert.equal(payload.game.result, 'in-progress');
  assert.equal(payload.game.plyCount, 2);
  assert.equal(payload.game.initialMs, 300_000);
  assert.equal(payload.history.truth.length, 3);
  assert.deepEqual(
    payload.go.moves.map((move) => [move.color, move.type]),
    [
      ['black', 'place'],
      ['white', 'place'],
    ],
  );
  // Nothing has ended: no reason, winner or count.
  assert.equal('reason' in payload.go, false);
  assert.deepEqual([payload.go.winner, payload.go.dead, payload.go.score], [null, null, null]);
  const wire = JSON.stringify(payload);
  for (const secret of ['user-ada', 'c-black', 'seatTokens', 'userId', 'clientId'])
    assert.equal(wire.includes(secret), false, `payload carries ${secret}`);
  // The shared featured path dispatches to the same builder.
  assert.deepEqual(
    JSON.parse(JSON.stringify(await liveWatchPayloadForFeatured(featured))),
    JSON.parse(wire),
  );
  setFlag(false);
  assert.equal(await goLiveWatchPayload(ROOM_ID), null);
  assert.equal(await liveWatchPayloadForFeatured(featured), null);
});

test('go watch: a game being counted stays on air, two passes in', async () => {
  goRooms.set(ROOM_ID, liveRoom(Date.now(), [...OPENING, ...BOTH_PASS]));
  setFlag(true);
  const payload = await goLiveWatchPayload(ROOM_ID);
  assert.ok(payload);
  assert.equal(payload.game.result, 'in-progress');
  assert.equal(payload.game.plyCount, 4);
  assert.deepEqual(
    payload.go.moves.slice(2).map((move) => move.type),
    ['pass', 'pass'],
  );
  assert.equal(payload.go.score, null);
});

test('go watch: no payload for an unknown or finished room', async () => {
  setFlag(true);
  assert.equal(await goLiveWatchPayload('go_missing'), null);
  const room = liveRoom(Date.now());
  appendTenantRuntimeEvent(goTenant, room, {
    type: 'seat-resigned',
    at: Date.now(),
    roomId: ROOM_ID,
    color: 'black',
  });
  assert.notEqual(room.projection.state.status.type, 'playing');
  goRooms.set(ROOM_ID, room);
  assert.equal(await goLiveWatchPayload(ROOM_ID), null);
});

test('go watch: a hidden Go is on no listing, even with the flag on', () => {
  const now = 1_800_000_000_000;
  goRooms.set(ROOM_ID, liveRoom(now - 1_000));
  setFlag(true);
  assert.equal(listings(now).current, true, 'planted: the same room lists while public');
  spec.publicSurface = 'hidden';
  const hidden = listings(now);
  assert.equal(hidden.live, false);
  assert.equal(hidden.current, false);
  assert.equal(hidden.railed, false);
});
