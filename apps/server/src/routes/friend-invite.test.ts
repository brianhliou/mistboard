// The live friend-link invite preview (#1436): the room page asks it before
// dialing the socket, and an invite in the answer holds the dial behind a Join
// button. Only a live friend-link room with one seat taken and one open carries
// one; every other answer is a quiet `{ invite: null }`, and the payload carries
// no board and no identifier.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type FriendInviteRoomSummary,
  friendInvitePreviewFor,
  friendInvitePreviewResult,
  tenantSeatSummaries,
} from './friend-invite.js';

const creatorSeat = {
  color: 'red',
  filled: true,
  userId: 'u_alice',
  userHandle: 'alice',
  userDisplayName: 'Alice',
};
const openSeat = {
  color: 'black',
  filled: false,
  userId: null,
  userHandle: null,
  userDisplayName: null,
};

const waiting: FriendInviteRoomSummary = {
  gameSpecId: 'xiangqi',
  pairing: 'friend-link',
  daysPerMove: undefined,
  timeControl: { initialMs: 180_000, incrementMs: 2_000 },
  statusType: 'playing',
  rated: false,
  seats: [creatorSeat, openSeat],
};

function deps(
  room: FriendInviteRoomSummary | null,
  viewer: string | null = null,
  rating: { rating: number; provisional: boolean } | null = null,
) {
  const asked: string[] = [];
  return {
    asked,
    loadRoom: async () => room,
    viewerUserId: async () => viewer,
    creatorRating: async (userId: string) => {
      asked.push(userId);
      return rating;
    },
  };
}

test('friend invite: names the creator, the game, the pace and the side', () => {
  assert.deepEqual(friendInvitePreviewFor(waiting, null), {
    gameSpecId: 'xiangqi',
    timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    rated: false,
    creatorName: 'Alice',
    creatorColor: 'red',
    creatorAccountId: 'u_alice',
  });
  assert.equal(friendInvitePreviewFor({ ...waiting, rated: true }, null)?.rated, true);
  assert.equal(
    friendInvitePreviewFor(
      { ...waiting, seats: [{ ...creatorSeat, userDisplayName: null }, openSeat] },
      null,
    )?.creatorName,
    'alice',
  );
});

test('friend invite: a guest creator is invited as nobody named', () => {
  const guest = {
    color: 'black',
    filled: true,
    userId: null,
    userHandle: null,
    userDisplayName: 'Guest 12',
  };
  const preview = friendInvitePreviewFor({ ...waiting, seats: [openSeat, guest] }, null);
  assert.equal(preview?.creatorName, null);
  assert.equal(preview?.creatorAccountId, null);
  assert.equal(preview?.creatorColor, 'black');
});

test('friend invite route: a guest creator has no rating and none is looked up', async () => {
  const guest = { ...creatorSeat, userId: null, userHandle: null, userDisplayName: 'Guest 12' };
  const d = deps({ ...waiting, seats: [guest, openSeat] }, null, {
    rating: 1900,
    provisional: false,
  });
  const result = await friendInvitePreviewResult('r1', d);
  assert.equal((result.body.invite as { creatorRating: unknown }).creatorRating, null);
  assert.deepEqual(d.asked, []);
});

test('friend invite route: an account creator carries its rating, rounded, and a failed read is no rating', async () => {
  const rated = deps({ ...waiting, rated: true }, null, { rating: 1712.6, provisional: true });
  const invite = (await friendInvitePreviewResult('r1', rated)).body.invite as Record<
    string,
    unknown
  >;
  assert.deepEqual(invite.creatorRating, { rating: 1713, provisional: true });
  assert.equal(invite.rated, true);
  assert.deepEqual(rated.asked, ['u_alice']);
  const failing = {
    ...deps(waiting),
    creatorRating: async () => {
      throw new Error('db down');
    },
  };
  const fallback = (await friendInvitePreviewResult('r1', failing)).body.invite as Record<
    string,
    unknown
  >;
  assert.equal(fallback.creatorRating, null);
  assert.equal(fallback.creatorName, 'Alice');
});

test('friend invite: no side on a table larger than two seats', () => {
  const third = { ...openSeat, color: null };
  assert.equal(
    friendInvitePreviewFor({ ...waiting, seats: [creatorSeat, openSeat, third] }, null)
      ?.creatorColor,
    null,
  );
});

test('friend invite: only a live friend-link room waiting on its second player', () => {
  for (const pairing of ['lobby', 'rematch', 'live-challenge', 'correspondence-friend-link']) {
    assert.equal(friendInvitePreviewFor({ ...waiting, pairing }, null), null, pairing);
  }
  assert.equal(
    friendInvitePreviewFor({ ...waiting, pairing: undefined }, null),
    null,
    'a bot room',
  );
  assert.equal(
    friendInvitePreviewFor({ ...waiting, daysPerMove: 3 }, null),
    null,
    'correspondence',
  );
  assert.equal(friendInvitePreviewFor({ ...waiting, statusType: 'finished' }, null), null);
  assert.equal(friendInvitePreviewFor({ ...waiting, statusType: 'aborted' }, null), null);
  assert.equal(
    friendInvitePreviewFor({ ...waiting, seats: [openSeat, openSeat] }, null),
    null,
    "nobody seated yet: the creator's own first arrival connects as before",
  );
  assert.equal(
    friendInvitePreviewFor(
      { ...waiting, seats: [creatorSeat, { ...creatorSeat, color: 'black', userId: 'u_bob' }] },
      null,
    ),
    null,
    'both seats taken: a visitor watches as before',
  );
});

test("friend invite: the creator's own account is never invited to its room", () => {
  assert.equal(friendInvitePreviewFor(waiting, 'u_alice'), null);
  assert.notEqual(friendInvitePreviewFor(waiting, 'u_bob'), null);
});

test('friend invite route: a quiet 200 with no invite for a missing room or one that is not an invitation', async () => {
  // Every room page asks; a 404 here logged a console error on each open.
  const none = { status: 200, body: { invite: null } };
  assert.deepEqual(await friendInvitePreviewResult('r1', deps(null)), none);
  assert.deepEqual(
    await friendInvitePreviewResult('r1', deps({ ...waiting, pairing: 'lobby' })),
    none,
  );
  assert.deepEqual(await friendInvitePreviewResult('r1', deps(waiting, 'u_alice')), none);
});

test('friend invite route: the whole payload is exactly its six fields, no board, deal or identifier', async () => {
  // Hidden-info regression: a jieqi room's loader carrying its board, deal and
  // seat tokens must put none of them on the wire.
  const room = {
    ...waiting,
    gameSpecId: 'jieqi',
    rated: true,
    // Extra fields a loader might carry must not reach the wire.
    board: 'secret',
    deal: 'hiddenpieces',
    seatToken: 'tok',
    seats: [{ ...creatorSeat, deviceId: 'dev_1', email: 'a@x' }, openSeat],
  } as FriendInviteRoomSummary;
  const result = await friendInvitePreviewResult(
    'r1',
    deps(room, 'u_bob', { rating: 1650, provisional: false }),
  );
  assert.equal(result.status, 200);
  assert.deepEqual(Object.keys(result.body), ['invite']);
  const invite = result.body.invite as Record<string, unknown>;
  assert.deepEqual(Object.keys(invite).sort(), [
    'creatorColor',
    'creatorName',
    'creatorRating',
    'gameSpecId',
    'rated',
    'timeControl',
  ]);
  assert.equal(
    JSON.stringify(result.body),
    JSON.stringify({
      invite: {
        gameSpecId: 'jieqi',
        timeControl: { initialMs: 180_000, incrementMs: 2_000 },
        rated: true,
        creatorName: 'Alice',
        creatorRating: { rating: 1650, provisional: false },
        creatorColor: 'red',
      },
    }),
  );
  const wire = JSON.stringify(result.body);
  for (const leak of [
    'u_alice',
    'alice"',
    'secret',
    'hiddenpieces',
    'tok',
    'seat',
    'dev_1',
    'a@x',
    'AccountId',
  ]) {
    assert.ok(!wire.includes(leak), `payload must not carry ${leak}`);
  }
});

test('a tenant room lists only taken seats; fewer than two taken means one is open', () => {
  // A live xq_ room's projection.seats has a key only for a seat someone took,
  // so a creator waiting alone read as a full room and the preview 404'd on a
  // dev-pair room.
  const seats = { red: 'client-1' };
  const tokens = { red: { userId: null, userHandle: null, userDisplayName: 'Guest 7' } };
  const open = tenantSeatSummaries(seats, tokens);
  assert.deepEqual(
    open.map((seat) => seat.filled),
    [true, false],
  );
  assert.deepEqual(
    open.map((seat) => seat.color),
    ['red', null],
  );
  assert.equal(friendInvitePreviewFor({ ...waiting, seats: open }, null)?.creatorColor, 'red');
  assert.equal(friendInvitePreviewFor({ ...waiting, seats: open }, null)?.creatorName, null);
  const full = tenantSeatSummaries({ red: 'client-1', black: 'client-2' }, tokens);
  assert.deepEqual(
    full.map((seat) => seat.filled),
    [true, true],
  );
  assert.equal(friendInvitePreviewFor({ ...waiting, seats: full }, null), null);
});
