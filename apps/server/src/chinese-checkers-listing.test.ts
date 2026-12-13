// Chinese checkers (#1232) launched as a casual surface: a live or finished
// game is listed like any other public variant's, on its TV channel, /games
// current games, live stats, replayable recent and profile rows, and the SQL
// clause behind recent games, profiles, search and the database. The flag is on
// for the whole file, as on a dev pair; listing follows the spec's public
// surface, not the flag.
//
// Planted failure: each test that pins a listed game also flips the spec back
// to hidden and expects the hidden-playtest filters to drop the same rows, so
// a filter that lists everything, or one that ignores the spec, fails here.

import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  CHINESE_CHECKERS_ENGINE_IDS,
  CHINESE_CHECKERS_SPEC_ID,
  chineseCheckersKernelState,
  FFQ_BANQI_SPEC_ID,
  gameSpecForId,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { chineseCheckersRooms } from './chinese-checkers-registration.js';
import { type ChineseCheckersEvent, chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { collectCurrentGames } from './current-games.js';
import { firstPartyBotForEngine } from './first-party-bots.js';
import { DATA_UNAVAILABLE_VARIANTS, DATA_VARIANTS, isDataVariantKey } from './game-data-files.js';
import { collectLiveRoomStats } from './live-room-stats.js';
import { notHiddenPlaytestGame } from './persistence-counted-games.js';
import { profileActivitySpecIds, profileListedHiddenSpecs } from './persistence-profiles.js';
import { isPublicRatingPool, parseRatingVariant, privateRatingPoolsFor } from './rating-buckets.js';
import { filterReplayableGames, markUnavailableGames } from './replayable-games.js';
import { botPlayOptions } from './routes/bots.js';
import type { HttpApiContext } from './routes/lib.js';
import { profileActivityVariantParam, profileHiddenAccess } from './routes/users.js';
import './variant-tenant/register-tenants.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
} from './variant-tenant/runtime.js';
import {
  gameSpecIsPublic,
  isUnlistedPlaytestGame,
  listedOnSurface,
  listWatchChannels,
} from './watch-channels.js';

process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = 'true';

const ROOM_ID = 'ccp_listing-1';

/**
 * A live 5+5 room with a move each side: by default a signed-in player against
 * the bot; with `people`, an invite room between two signed-in players.
 */
function liveRoom(lastAt: number, roomId = ROOM_ID, people = false) {
  const blue = people ? 'c-blue' : 'chinese-checkers-level-3';
  const events: ChineseCheckersEvent[] = [
    {
      type: 'room-created',
      at: lastAt - 60_000,
      roomId,
      gameSpecId: CHINESE_CHECKERS_SPEC_ID,
      creatorPreference: 'red',
      rated: false,
      ...(people ? {} : { pveBotId: 'chinese-checkers-level-3' }),
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    },
    { type: 'seat-assigned', at: lastAt - 59_000, roomId, clientId: 'c-red', seat: 'red' },
    { type: 'seat-assigned', at: lastAt - 58_000, roomId, clientId: blue, seat: 'blue' },
  ];
  const created = createTenantRuntimeRoomFromEvents(chineseCheckersTenant, events);
  assert.ok(created.ok);
  const room = created.room;
  room.seatTokens = {
    red: { userDisplayName: 'Ada', userHandle: 'ada', userId: 'user-ada' },
    ...(people ? { blue: { userDisplayName: 'Bea', userHandle: 'bea', userId: 'user-bea' } } : {}),
  } as unknown as typeof room.seatTokens;
  let at = lastAt - 3_000;
  for (const color of ['red', 'blue'] as const) {
    const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
    assert.ok(move);
    appendTenantRuntimeEvent(chineseCheckersTenant, room, {
      type: 'move-played',
      at,
      roomId,
      color,
      move,
    });
    at += 1_500;
  }
  assert.equal(room.projection.state.status.type, 'playing');
  return room;
}

const ctx = { rooms: new Map() } as unknown as HttpApiContext;
let now = 0;

beforeEach(() => {
  chineseCheckersRooms.clear();
  now = 1_800_000_000_000;
  const room = liveRoom(now - 1_000);
  chineseCheckersRooms.set(room.id, room);
});

/** Runs `fn` with the spec treated as hidden, as before its launch. */
async function whileHidden<T>(fn: () => T | Promise<T>): Promise<T> {
  const spec = gameSpecForId(CHINESE_CHECKERS_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'hidden';
  try {
    return await fn();
  } finally {
    spec.publicSurface = surface;
  }
}

const deps = {
  registrationForRoomId: () => null,
  loadRoomsEvents: async () => new Map(),
  gamePageUrl: () => '/game/x',
};

test('chinese checkers listing: the spec is public, so every surface lists it', async () => {
  assert.equal(gameSpecForId(CHINESE_CHECKERS_SPEC_ID).publicSurface, 'casual');
  assert.equal(gameSpecIsPublic(CHINESE_CHECKERS_SPEC_ID), true);
  // TV channels, the live election, current games and live-stats links all read this.
  assert.equal(listedOnSurface(CHINESE_CHECKERS_SPEC_ID), true);
  await whileHidden(() => {
    assert.equal(listedOnSurface(CHINESE_CHECKERS_SPEC_ID), false, 'planted: hidden is unlisted');
  });
});

test('chinese checkers listing: a live game has a TV channel and is on /games and the live count', async () => {
  assert.equal(
    listWatchChannels().some((channel) =>
      channel.gameSpecIds.includes(CHINESE_CHECKERS_SPEC_ID as never),
    ),
    true,
  );
  assert.deepEqual(
    collectCurrentGames(ctx, now).map((game) => game.roomId),
    [ROOM_ID],
  );
  assert.equal(collectLiveRoomStats(ctx, now).playing, 1);
  await whileHidden(() => {
    assert.equal(
      listWatchChannels().some((channel) =>
        channel.gameSpecIds.includes(CHINESE_CHECKERS_SPEC_ID as never),
      ),
      false,
      'planted: no channel while hidden',
    );
    assert.deepEqual(collectCurrentGames(ctx, now), [], 'planted: off /games while hidden');
    assert.equal(collectLiveRoomStats(ctx, now).playing, 0, 'planted: uncounted while hidden');
  });
});

test('chinese checkers listing: every list helper keeps a live or finished game', async () => {
  const live = { roomId: ROOM_ID, gameSpecId: CHINESE_CHECKERS_SPEC_ID };
  const finished = { roomId: 'ccp_finished', variant: CHINESE_CHECKERS_SPEC_ID };
  const xiangqi = { roomId: 'xq_listed', variant: 'xiangqi' };

  // In-memory lists (watch, current games, live stats, replayable rows).
  assert.equal(isUnlistedPlaytestGame(live), false);
  assert.equal(isUnlistedPlaytestGame(finished), false);
  assert.equal(isUnlistedPlaytestGame({ roomId: 'ccp_by_prefix_only' }), false);
  assert.deepEqual(
    (await filterReplayableGames([finished, xiangqi], deps)).map((row) => row.roomId),
    ['ccp_finished', 'xq_listed'],
  );
  assert.deepEqual(
    (await markUnavailableGames([finished, xiangqi], deps)).map((row) => row.roomId),
    ['ccp_finished', 'xq_listed'],
    'a profile list as others see it carries the Chinese checkers game',
  );

  // SQL lists (recent games, profiles, search, facets, the database) share one clause.
  assert.doesNotMatch(notHiddenPlaytestGame('g'), /'chinese-checkers'/);

  await whileHidden(async () => {
    assert.equal(isUnlistedPlaytestGame(live), true, 'planted');
    assert.equal(isUnlistedPlaytestGame({ roomId: 'ccp_by_prefix_only' }), true, 'planted');
    assert.equal(isUnlistedPlaytestGame(xiangqi), false, 'planted: xiangqi stays listed');
    assert.deepEqual(
      (await filterReplayableGames([finished, xiangqi], deps)).map((row) => row.roomId),
      ['xq_listed'],
    );
    assert.match(notHiddenPlaytestGame('g'), /NOT IN \([^)]*'chinese-checkers'/);
  });
});

// The owner's lift (#1232) predates the launch: it still names the spec, but
// with the spec public every viewer lists the game, so the lift changes
// nothing. Planted: with the spec hidden, only the owner with the flag on
// lists it, as before launch.
test('chinese checkers listing: every viewer lists a finished game, not only its owner', async () => {
  const finished = { roomId: 'ccp_own', variant: CHINESE_CHECKERS_SPEC_ID };
  const xiangqi = { roomId: 'xq_listed', variant: 'xiangqi' };
  const signedIn = { id: 'user-ada', handle: 'ada', accountRole: 'player' } as never;
  const listedFor = async (viewer: unknown, isOwner: boolean, flagOn = true) => {
    const access = profileHiddenAccess(viewer as never, () => flagOn);
    const lifted = profileListedHiddenSpecs(access.filters, isOwner);
    return {
      sql: notHiddenPlaytestGame('games', lifted),
      rows: (await markUnavailableGames([finished, xiangqi], deps, lifted)).map(
        (row) => row.roomId,
      ),
    };
  };
  const viewers = [
    ['the owner', signedIn, true, true],
    ['another viewer', signedIn, false, true],
    ['a signed-out visitor', null, false, true],
    ['the owner with the flag off', signedIn, true, false],
  ] as const;

  for (const [label, viewer, isOwner, flagOn] of viewers) {
    const listed = await listedFor(viewer, isOwner, flagOn);
    assert.deepEqual(listed.rows, ['ccp_own', 'xq_listed'], label);
    assert.doesNotMatch(listed.sql, /'chinese-checkers'/, label);
  }

  await whileHidden(async () => {
    for (const [label, viewer, isOwner, flagOn] of viewers) {
      const listed = await listedFor(viewer, isOwner, flagOn);
      const ownerLift = label === 'the owner';
      assert.deepEqual(
        listed.rows,
        ownerLift ? ['ccp_own', 'xq_listed'] : ['xq_listed'],
        `planted: ${label}`,
      );
    }
  });

  // An FFQ insider reading another profile: the FFQ lift never lifts Chinese
  // checkers.
  assert.deepEqual(
    profileListedHiddenSpecs({ includeFFQ: true, ownChineseCheckers: true }, false),
    [FFQ_BANQI_SPEC_ID],
  );
});

test('chinese checkers listing: its games go in the monthly data files', async () => {
  // The single-game JSON export (#1232) adds the variant to the export table,
  // which the monthly dumps are cut from; the public spec puts it in them.
  assert.equal(isDataVariantKey(CHINESE_CHECKERS_SPEC_ID), true);
  assert.equal(DATA_VARIANTS.includes(CHINESE_CHECKERS_SPEC_ID as never), true);
  assert.equal(
    DATA_UNAVAILABLE_VARIANTS.some((entry) => entry.variant === CHINESE_CHECKERS_SPEC_ID),
    false,
    'not named as unavailable on /data',
  );
});

// Invite rooms (#1232): a live and a finished game between two people are on
// the same lists. Planted: the same two rooms, with the spec treated as hidden,
// are dropped, so the public spec is what lists them.
test('chinese checkers listing: a live and a finished game between people are listed', async () => {
  chineseCheckersRooms.clear();
  const live = liveRoom(now - 1_000, 'ccp_people-live', true);
  const finished = liveRoom(now - 1_000, 'ccp_people-done', true);
  appendTenantRuntimeEvent(chineseCheckersTenant, finished, {
    type: 'seat-resigned',
    at: now - 500,
    roomId: finished.id,
    color: 'blue',
  });
  assert.equal(finished.projection.state.status.type, 'finished');
  chineseCheckersRooms.set(live.id, live);
  chineseCheckersRooms.set(finished.id, finished);
  const rows = [
    { roomId: live.id, variant: CHINESE_CHECKERS_SPEC_ID },
    { roomId: finished.id, variant: CHINESE_CHECKERS_SPEC_ID },
  ];
  const listed = async () => ({
    current: collectCurrentGames(ctx, now).map((game) => game.roomId),
    playing: collectLiveRoomStats(ctx, now).playing,
    replayable: (await filterReplayableGames(rows, deps)).map((row) => row.roomId),
    profile: (await markUnavailableGames(rows, deps)).map((row) => row.roomId),
  });

  const shown = await listed();
  assert.deepEqual(shown.current, [live.id]);
  assert.ok(shown.playing > 0);
  assert.deepEqual(shown.replayable, [live.id, finished.id]);
  assert.deepEqual(shown.profile, [live.id, finished.id]);

  assert.deepEqual(
    await whileHidden(listed),
    { current: [], playing: 0, replayable: [], profile: [] },
    'planted: a hidden spec lists neither room',
  );
});

// Profile rows (#1232): Chinese checkers is rated in its own pool, so its games
// reach a profile through the rating rail, never as a casual activity row, and
// the pool is public with the spec. Planted: hidden, the pool is private again.
test('chinese checkers listing: no activity row, and a public rating pool', () => {
  assert.equal(gameSpecForId(CHINESE_CHECKERS_SPEC_ID).publicSurface, 'casual');
  assert.equal(profileActivitySpecIds().includes(CHINESE_CHECKERS_SPEC_ID as never), false);
  assert.equal(isPublicRatingPool('chinese_checkers'), true);
  assert.equal(parseRatingVariant(CHINESE_CHECKERS_SPEC_ID), 'chinese_checkers');
  assert.deepEqual(
    privateRatingPoolsFor([], (id) => id !== CHINESE_CHECKERS_SPEC_ID),
    ['chinese_checkers'],
    'planted: a hidden spec makes the pool private',
  );
  // No variant uses the Games tab activity parameter since Fanfanqi was rated
  // (2026-12-12); it never lifts one.
  assert.equal(profileActivityVariantParam(CHINESE_CHECKERS_SPEC_ID), null);
  assert.equal(profileActivityVariantParam(FFQ_BANQI_SPEC_ID), null);
  assert.equal(profileActivityVariantParam('xiangqi'), null);
  assert.equal(profileActivityVariantParam(null), null);
});

// Bot profiles (#1232, migration 217): levels 1-7 are first-party bots, so their
// games attribute to a /bot page, and with the spec public each offers a play
// option. Planted: hidden, no level offers one; level 8 has no profile either way.
test('chinese checkers listing: the bot levels 1-7 each list a play option', async () => {
  const ccBots = CHINESE_CHECKERS_ENGINE_IDS.map((engineId) => firstPartyBotForEngine(engineId));
  assert.deepEqual(
    ccBots.map((bot) => bot?.id ?? null),
    [...[1, 2, 3, 4, 5, 6, 7].map((level) => `chinese-checkers-level-${level}`), null],
    'levels 1-7 each have a bot; level 8 has none',
  );
  const rows = ccBots.flatMap((bot) =>
    bot
      ? [
          {
            id: bot.id,
            activeEngineId: bot.engines[CHINESE_CHECKERS_SPEC_ID]!,
            defaultGameSpecId: CHINESE_CHECKERS_SPEC_ID,
            supportedGameSpecIds: [CHINESE_CHECKERS_SPEC_ID],
          },
        ]
      : [],
  );
  assert.deepEqual(
    rows.flatMap(botPlayOptions).map((option) => [option.engineId, option.playable]),
    [1, 2, 3, 4, 5, 6, 7].map((level) => [`chinese-checkers-level-${level}`, true]),
  );
  assert.deepEqual(
    await whileHidden(() => rows.flatMap(botPlayOptions)),
    [],
    'planted: a hidden spec offers no level',
  );
});
