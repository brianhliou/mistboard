// Chinese checkers on TV (#1232): the registration names its channel, the live
// payload is a spectator's whole board, and nothing is listed until the spec is
// public with the flag on. Flag off: no channel, no candidate, no payload. Flag
// on with the spec hidden (today): the same, for a logged-out visitor and for
// the API reference. The public case flips the spec in memory only, to prove
// the fixture would be listed after a launch, as the Gomoku test does.
//
// Planted failure: the public, enabled case must list the same room, so a gate
// that drops every Chinese checkers row (or a fixture that is never eligible)
// fails here rather than passing the hidden checks vacuously.

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_SPEC_ID,
  chineseCheckersKernelState,
  gameSpecForId,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { chineseCheckersRooms } from './chinese-checkers-registration.js';
import { type ChineseCheckersEvent, chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { collectCurrentGames } from './current-games.js';
import { buildOpenApiDocument } from './openapi.js';
import { chineseCheckersLiveWatchPayload } from './routes/chinese-checkers-games.js';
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

/** The featured path's view of this room, as the live election hands it over. */
const featured = {
  channelId: CHINESE_CHECKERS_SPEC_ID,
  gameSpecId: CHINESE_CHECKERS_SPEC_ID,
  roomId: 'ccp_watch-1',
} as unknown as LiveTvCandidate;

const ROOM_ID = 'ccp_watch-1';
const ctx = { rooms: new Map() } as unknown as HttpApiContext;
const spec = gameSpecForId(CHINESE_CHECKERS_SPEC_ID);
const originalSurface = spec.publicSurface;
const originalFlag = process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;

/** A live 5+5 room, a signed-in Red against the level 3 bot, a move each side. */
function liveRoom(lastAt: number) {
  const events: ChineseCheckersEvent[] = [
    {
      type: 'room-created',
      at: lastAt - 60_000,
      roomId: ROOM_ID,
      gameSpecId: CHINESE_CHECKERS_SPEC_ID,
      creatorPreference: 'red',
      rated: false,
      pveBotId: 'chinese-checkers-level-3',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    },
    { type: 'seat-assigned', at: lastAt - 59_000, roomId: ROOM_ID, clientId: 'c-red', seat: 'red' },
    {
      type: 'seat-assigned',
      at: lastAt - 58_000,
      roomId: ROOM_ID,
      clientId: 'chinese-checkers-level-3',
      seat: 'blue',
    },
  ];
  const created = createTenantRuntimeRoomFromEvents(chineseCheckersTenant, events);
  assert.ok(created.ok);
  const room = created.room;
  room.seatTokens = {
    red: { userDisplayName: 'Ada', userHandle: 'ada', userId: 'user-ada' },
  } as unknown as typeof room.seatTokens;
  let at = lastAt - 3_000;
  for (const color of ['red', 'blue'] as const) {
    const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
    assert.ok(move);
    appendTenantRuntimeEvent(chineseCheckersTenant, room, {
      type: 'move-played',
      at,
      roomId: ROOM_ID,
      color,
      move,
    });
    at += 1_500;
  }
  assert.equal(room.projection.state.status.type, 'playing');
  return room;
}

function setFlag(enabled: boolean) {
  process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = enabled ? 'true' : 'false';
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
    channel: watchChannelForId(CHINESE_CHECKERS_SPEC_ID),
    railed: listWatchChannels().some(
      (channel) =>
        channel.id === CHINESE_CHECKERS_SPEC_ID ||
        channel.gameSpecIds.includes(CHINESE_CHECKERS_SPEC_ID as never),
    ),
    live: collectLiveTvCandidates(ctx, now).some((game) => game.roomId === ROOM_ID),
    current: collectCurrentGames(ctx, now).some((game) => game.roomId === ROOM_ID),
    documented: documentedChannels().map((list) => list.includes(CHINESE_CHECKERS_SPEC_ID)),
  };
}

afterEach(() => {
  spec.publicSurface = originalSurface;
  chineseCheckersRooms.clear();
  if (originalFlag === undefined) delete process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
  else process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = originalFlag;
});

test('chinese checkers watch: the registration names its channel and family', () => {
  assert.deepEqual(variantTenantForSpecId(CHINESE_CHECKERS_SPEC_ID)?.watch, {
    channelId: 'chinese-checkers',
    family: 'chinese-checkers',
    label: spec.publicName,
    legacyVariants: ['chinese-checkers'],
  });
});

test('chinese checkers watch: listed only when the flag is on and the spec public', () => {
  const now = 1_800_000_000_000;
  chineseCheckersRooms.set(ROOM_ID, liveRoom(now - 1_000));
  assert.equal(spec.publicSurface, 'hidden');
  const absent = {
    channel: null,
    railed: false,
    live: false,
    current: false,
    documented: [false, false],
  };
  for (const surface of ['hidden', 'casual'] as const) {
    spec.publicSurface = surface;
    for (const enabled of [false, true]) {
      setFlag(enabled);
      const seen = listings(now);
      if (surface === 'casual' && enabled) {
        // Planted: the same room is listed after a launch, so the hidden rows
        // above are not passing on an ineligible fixture.
        assert.equal(seen.channel?.family, 'chinese-checkers');
        assert.deepEqual(seen.channel?.legacyVariants, ['chinese-checkers']);
        assert.equal(seen.railed, true);
        assert.equal(seen.live, true, 'a public, enabled live game is a TV candidate');
        assert.equal(seen.current, true, 'a public, enabled live game is on /games');
        assert.deepEqual(seen.documented, [true, true]);
        for (const id of ['top', 'engines'])
          assert.ok(watchChannelForId(id)?.legacyVariants.includes(CHINESE_CHECKERS_SPEC_ID));
      } else {
        assert.deepEqual(seen, absent, `${surface}, flag ${enabled}`);
      }
    }
  }
});

test('chinese checkers watch: the live payload refuses with the flag off', async () => {
  chineseCheckersRooms.set(ROOM_ID, liveRoom(Date.now()));
  setFlag(false);
  assert.equal(await chineseCheckersLiveWatchPayload(ROOM_ID), null);
  spec.publicSurface = 'casual';
  assert.equal(await liveWatchPayloadForFeatured(featured), null);
});

test('chinese checkers watch: the featured path serves nothing while the spec is hidden', async () => {
  chineseCheckersRooms.set(ROOM_ID, liveRoom(Date.now()));
  setFlag(true);
  assert.equal(spec.publicSurface, 'hidden');
  assert.equal(await liveWatchPayloadForFeatured(featured), null);
  // Planted: the same room is served once public, so the null above is the gate.
  spec.publicSurface = 'casual';
  const served = (await liveWatchPayloadForFeatured(featured)) as {
    game?: { roomId?: string };
  } | null;
  assert.equal(served?.game?.roomId, ROOM_ID);
});

test('chinese checkers watch: the live payload is the whole board, as a spectator sees it', async () => {
  chineseCheckersRooms.set(ROOM_ID, liveRoom(Date.now()));
  setFlag(true);
  const payload = await chineseCheckersLiveWatchPayload(ROOM_ID);
  assert.ok(payload);
  assert.equal(payload.game.roomId, ROOM_ID);
  assert.equal(payload.game.variant, CHINESE_CHECKERS_SPEC_ID);
  assert.equal(payload.game.mode, 'pve');
  assert.equal(payload.game.result, 'in-progress');
  assert.equal(payload.game.plyCount, 2);
  assert.equal(payload.game.initialMs, 300_000);
  assert.equal(payload.history.truth.length, 3);
  assert.deepEqual(
    payload.timeline.map((entry) => [entry.type, entry.color, (entry as { ply?: number }).ply]),
    [
      ['move-played', 'red', 1],
      ['move-played', 'blue', 2],
    ],
  );
  // Spectator: the whole public board, both sides' marbles, no move list.
  const board = payload.view.board;
  assert.equal(board.length, CHINESE_CHECKERS_HOLE_COUNT);
  const count = (side: string) => board.filter((hole) => hole === side).length;
  assert.equal(count('red'), payload.view.rules.piecesPerSide);
  assert.equal(count('blue'), payload.view.rules.piecesPerSide);
  assert.deepEqual(payload.view.legalMoves, []);
  // The whole payload, serialized: no seat token, account id or client id.
  const wire = JSON.stringify(payload);
  for (const secret of ['user-ada', 'c-red', 'seatTokens', 'userId', 'clientId'])
    assert.equal(wire.includes(secret), false, `payload carries ${secret}`);
  // The shared featured path dispatches to it once the spec is public.
  spec.publicSurface = 'casual';
  assert.deepEqual(
    JSON.parse(JSON.stringify(await liveWatchPayloadForFeatured(featured))),
    JSON.parse(wire),
  );
});

test('chinese checkers watch: no payload for an unknown or finished room', async () => {
  setFlag(true);
  assert.equal(await chineseCheckersLiveWatchPayload('ccp_missing'), null);
  const room = liveRoom(Date.now());
  appendTenantRuntimeEvent(chineseCheckersTenant, room, {
    type: 'seat-resigned',
    at: Date.now(),
    roomId: ROOM_ID,
    color: 'red',
  });
  assert.notEqual(room.projection.state.status.type, 'playing');
  chineseCheckersRooms.set(ROOM_ID, room);
  assert.equal(await chineseCheckersLiveWatchPayload(ROOM_ID), null);
});
