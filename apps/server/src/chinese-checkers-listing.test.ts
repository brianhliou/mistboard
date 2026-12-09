// Chinese checkers (#1232) is an unlaunched playtest, against the bot or between
// two people by invite link: reachable by deep link behind its flag, listed nowhere. A live or finished game must stay off
// every public list the hidden-playtest filters feed: TV and the live election,
// /games current games, live stats and presence links, replayable recent and
// profile rows, and the SQL clause behind recent games, profiles, search and the
// database. The flag is on for the whole file, as on a dev pair, so the listing
// gate is the spec's public surface, not the flag.
//
// Planted failure: the same helpers keep a xiangqi row, so a filter that drops
// everything passes nothing here, and a Chinese checkers row that any helper
// keeps fails the test.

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
import { collectLiveTvCandidates } from './watch-live.js';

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

test('chinese checkers listing: the spec is hidden, so no surface lists it', () => {
  assert.equal(gameSpecForId(CHINESE_CHECKERS_SPEC_ID).publicSurface, 'hidden');
  assert.equal(gameSpecIsPublic(CHINESE_CHECKERS_SPEC_ID), false);
  // TV channels, the live election, current games and live-stats links all read this.
  assert.equal(listedOnSurface(CHINESE_CHECKERS_SPEC_ID), false);
  assert.equal(listedOnSurface('xiangqi'), true, 'planted: a public variant stays listed');
});

test('chinese checkers listing: a live game is on no TV channel, live candidate, /games or live count', () => {
  assert.equal(
    listWatchChannels().some((channel) =>
      channel.gameSpecIds.includes(CHINESE_CHECKERS_SPEC_ID as never),
    ),
    false,
  );
  assert.equal(
    collectLiveTvCandidates(ctx, now).some((candidate) => candidate.roomId === ROOM_ID),
    false,
  );
  assert.equal(
    collectCurrentGames(ctx, now).some((game) => game.roomId === ROOM_ID),
    false,
  );
  const stats = collectLiveRoomStats(ctx, now);
  assert.equal(stats.playing, 0, 'a hidden playtest never enters the public live count');
  assert.equal(stats.playingBySpec?.[CHINESE_CHECKERS_SPEC_ID] ?? 0, 0);
});

test('chinese checkers listing: every list helper drops a live or finished game', async () => {
  const live = { roomId: ROOM_ID, gameSpecId: CHINESE_CHECKERS_SPEC_ID };
  const finished = { roomId: 'ccp_finished', variant: CHINESE_CHECKERS_SPEC_ID };
  const xiangqi = { roomId: 'xq_listed', variant: 'xiangqi' };

  // In-memory lists (watch, current games, live stats, replayable rows).
  assert.equal(isUnlistedPlaytestGame(live), true);
  assert.equal(isUnlistedPlaytestGame(finished), true);
  assert.equal(isUnlistedPlaytestGame({ roomId: 'ccp_by_prefix_only' }), true);
  assert.equal(isUnlistedPlaytestGame(xiangqi), false, 'planted: a public variant stays listed');
  const deps = {
    registrationForRoomId: () => null,
    loadRoomsEvents: async () => new Map(),
    gamePageUrl: () => '/game/x',
  };
  assert.deepEqual(
    (await filterReplayableGames([finished, xiangqi], deps)).map((row) => row.roomId),
    ['xq_listed'],
  );
  assert.deepEqual(
    (await markUnavailableGames([finished, xiangqi], deps)).map((row) => row.roomId),
    ['xq_listed'],
    'a profile list as others see it carries no Chinese checkers game',
  );

  // SQL lists (recent games, profiles, search, facets, the database) share one clause.
  const clause = notHiddenPlaytestGame('g');
  assert.match(clause, /NOT IN \([^)]*'chinese-checkers'/, clause);
});

// The owner's own profile (#1232): with the flag on, a signed-in player sees
// their own Chinese checkers games in their Games list, and nobody else does.
// Planted: the owner's lift is what lists the row, so the same row for another
// viewer, an FFQ insider reading someone else's profile, a signed-out visitor
// or the flag off stays dropped by the same helpers.
test('chinese checkers listing: only the owner, with the flag on, lists their own games', async () => {
  const finished = { roomId: 'ccp_own', variant: CHINESE_CHECKERS_SPEC_ID };
  const xiangqi = { roomId: 'xq_listed', variant: 'xiangqi' };
  const deps = {
    registrationForRoomId: () => null,
    loadRoomsEvents: async () => new Map(),
    gamePageUrl: () => '/game/x',
  };
  const signedIn = { id: 'user-ada', handle: 'ada', accountRole: 'player' } as never;
  const listedFor = async (viewer: unknown, isOwner: boolean, flagOn = true) => {
    const access = profileHiddenAccess(viewer as never, () => flagOn);
    const lifted = profileListedHiddenSpecs(access.filters, isOwner);
    return {
      sql: notHiddenPlaytestGame('games', lifted),
      rows: (await markUnavailableGames([finished, xiangqi], deps, lifted)).map(
        (row) => row.roomId,
      ),
      noStore: access.personal,
    };
  };

  const owner = await listedFor(signedIn, true);
  assert.deepEqual(owner.rows, ['ccp_own', 'xq_listed'], 'the owner lists their own game');
  assert.doesNotMatch(owner.sql, /'chinese-checkers'/, owner.sql);
  assert.equal(owner.noStore, true, 'a list with a hidden game is never cached');

  for (const [label, viewer, isOwner, flagOn] of [
    ['another viewer', signedIn, false, true],
    ['a signed-out visitor', null, false, true],
    ['the owner with the flag off', signedIn, true, false],
  ] as const) {
    const listed = await listedFor(viewer, isOwner, flagOn);
    assert.deepEqual(listed.rows, ['xq_listed'], label);
    assert.match(listed.sql, /NOT IN \([^)]*'chinese-checkers'/, label);
  }

  // An FFQ insider reading another profile: the FFQ lift never lifts Chinese
  // checkers (before #1232's owner rows, includeFFQ dropped the whole clause).
  const insiderLift = profileListedHiddenSpecs(
    { includeFFQ: true, ownChineseCheckers: true },
    false,
  );
  assert.deepEqual(insiderLift, [FFQ_BANQI_SPEC_ID]);
  assert.deepEqual(
    (await markUnavailableGames([finished, xiangqi], deps, insiderLift)).map((row) => row.roomId),
    ['xq_listed'],
  );
  assert.match(notHiddenPlaytestGame('games', insiderLift), /NOT IN \([^)]*'chinese-checkers'/);
});

test('chinese checkers listing: an export of its own puts no game in the monthly data files', () => {
  // The single-game JSON export (#1232) adds the variant to the export table,
  // which the monthly dumps are cut from; the hidden spec keeps it out of them.
  assert.equal(isDataVariantKey(CHINESE_CHECKERS_SPEC_ID), false);
  assert.equal(DATA_VARIANTS.includes(CHINESE_CHECKERS_SPEC_ID), false);
  assert.equal(
    DATA_UNAVAILABLE_VARIANTS.some((entry) => entry.variant === CHINESE_CHECKERS_SPEC_ID),
    false,
    'not named on /data either',
  );
  assert.equal(isDataVariantKey('xiangqi'), true, 'planted: a public variant is offered');
});

// Invite rooms (#1232): a live and a finished game between two people stay off
// the same lists. Planted: the same two rooms, with the spec briefly treated as
// public, are listed, so the hidden-spec filter is what keeps them off. Removing
// Chinese checkers from the public-surface gate or the unlisted-game predicate
// fails the first half.
test('chinese checkers listing: a live and a finished game between people are listed nowhere', async () => {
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
  const deps = {
    registrationForRoomId: () => null,
    loadRoomsEvents: async () => new Map(),
    gamePageUrl: () => '/game/x',
  };
  const listed = async () => ({
    tv: collectLiveTvCandidates(ctx, now).map((candidate) => candidate.roomId),
    current: collectCurrentGames(ctx, now).map((game) => game.roomId),
    playing: collectLiveRoomStats(ctx, now).playing,
    replayable: (await filterReplayableGames(rows, deps)).map((row) => row.roomId),
    profile: (await markUnavailableGames(rows, deps)).map((row) => row.roomId),
  });

  assert.deepEqual(await listed(), {
    tv: [],
    current: [],
    playing: 0,
    replayable: [],
    profile: [],
  });

  const spec = gameSpecForId(CHINESE_CHECKERS_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'casual';
  try {
    const planted = await listed();
    assert.deepEqual(planted.current, [live.id], 'planted: a public spec lists the live game');
    assert.ok(planted.playing > 0, 'planted: a public spec counts the live game');
    assert.deepEqual(planted.replayable, [live.id, finished.id]);
    assert.deepEqual(planted.profile, [live.id, finished.id]);
  } finally {
    spec.publicSurface = surface;
  }
});

// Profile rows (#1232): Chinese checkers is rated in its own pool, so its games
// reach a profile through the rating rail, never as a casual activity row, and
// the pool is private while the spec is hidden. Planted: a spec treated as
// public still yields no activity row for it, and the pool leaves the private
// list once the spec is public.
test('chinese checkers listing: no activity row, and a private rating pool while hidden', () => {
  assert.equal(gameSpecForId(CHINESE_CHECKERS_SPEC_ID).publicSurface, 'hidden');
  assert.deepEqual(profileActivitySpecIds(), [FFQ_BANQI_SPEC_ID]);
  assert.deepEqual(
    profileActivitySpecIds(() => true),
    [FFQ_BANQI_SPEC_ID],
    'public: still none',
  );
  assert.equal(isPublicRatingPool('chinese_checkers'), false, 'hidden: the pool is private');
  assert.equal(parseRatingVariant(CHINESE_CHECKERS_SPEC_ID), null, 'hidden: no public filter');
  assert.deepEqual(
    privateRatingPoolsFor([], () => true),
    [],
    'public: the pool opens',
  );
  // The Games tab activity parameter narrows to FFQ banqi only; it never lifts one.
  assert.equal(profileActivityVariantParam(CHINESE_CHECKERS_SPEC_ID), null);
  assert.equal(profileActivityVariantParam(FFQ_BANQI_SPEC_ID), FFQ_BANQI_SPEC_ID);
  assert.equal(profileActivityVariantParam('xiangqi'), null);
  assert.equal(profileActivityVariantParam(null), null);
});

// Bot profiles (#1232, migration 217): levels 1-7 are first-party bots, so their
// games attribute to a /bot page, but while the spec is hidden no bot response
// offers the variant and /api/bots drops them (no playable option). Planted:
// the same bots offer it once the spec is public, so a roster that never lists
// them fails the second half; level 8 has no profile in either state.
test('chinese checkers listing: the bot levels list no play option while hidden, 1-7 once public', () => {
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
  assert.deepEqual(rows.flatMap(botPlayOptions), [], 'hidden: no play option on any level');

  const spec = gameSpecForId(CHINESE_CHECKERS_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  spec.publicSurface = 'casual';
  try {
    const options = rows.flatMap(botPlayOptions);
    assert.deepEqual(
      options.map((option) => [option.engineId, option.playable]),
      [1, 2, 3, 4, 5, 6, 7].map((level) => [`chinese-checkers-level-${level}`, true]),
      'planted: a public spec offers every level 1-7',
    );
  } finally {
    spec.publicSurface = surface;
  }
});
