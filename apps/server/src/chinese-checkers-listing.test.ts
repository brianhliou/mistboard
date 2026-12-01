// Chinese checkers (#1232) is an unlaunched bot-only playtest: reachable by deep
// link behind its flag, listed nowhere. A live or finished game must stay off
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
  CHINESE_CHECKERS_SPEC_ID,
  chineseCheckersKernelState,
  gameSpecForId,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { chineseCheckersRooms } from './chinese-checkers-registration.js';
import { type ChineseCheckersEvent, chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { collectCurrentGames } from './current-games.js';
import { DATA_UNAVAILABLE_VARIANTS, DATA_VARIANTS, isDataVariantKey } from './game-data-files.js';
import { collectLiveRoomStats } from './live-room-stats.js';
import { notFFQBanqiGame } from './persistence-counted-games.js';
import { filterReplayableGames, markUnavailableGames } from './replayable-games.js';
import type { HttpApiContext } from './routes/lib.js';
import './variant-tenant/register-tenants.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
} from './variant-tenant/runtime.js';
import {
  gameSpecIsPublic,
  isUnlistedFFQBanqiGame,
  listedOnSurface,
  listWatchChannels,
} from './watch-channels.js';
import { collectLiveTvCandidates } from './watch-live.js';

process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = 'true';

const ROOM_ID = 'ccp_listing-1';

/** A live 5+5 room, a signed-in player against the bot, a move each side. */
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
  assert.equal(isUnlistedFFQBanqiGame(live), true);
  assert.equal(isUnlistedFFQBanqiGame(finished), true);
  assert.equal(isUnlistedFFQBanqiGame({ roomId: 'ccp_by_prefix_only' }), true);
  assert.equal(isUnlistedFFQBanqiGame(xiangqi), false, 'planted: a public variant stays listed');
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
  const clause = notFFQBanqiGame('g');
  assert.match(clause, /NOT IN \([^)]*'chinese-checkers'/, clause);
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
