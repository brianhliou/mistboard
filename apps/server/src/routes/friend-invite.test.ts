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
  filled: true,
  userId: 'u_alice',
  userHandle: 'alice',
  userDisplayName: 'Alice',
};
const openSeat = { filled: false, userId: null, userHandle: null, userDisplayName: null };

const waiting: FriendInviteRoomSummary = {
  gameSpecId: 'xiangqi',
  pairing: 'friend-link',
  daysPerMove: undefined,
  timeControl: { initialMs: 180_000, incrementMs: 2_000 },
  statusType: 'playing',
  seats: [creatorSeat, openSeat],
};

function deps(room: FriendInviteRoomSummary | null, viewer: string | null = null) {
  return { loadRoom: async () => room, viewerUserId: async () => viewer };
}

test('friend invite: names the creator, the game and the pace', () => {
  assert.deepEqual(friendInvitePreviewFor(waiting, null), {
    gameSpecId: 'xiangqi',
    timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    creatorName: 'Alice',
  });
  assert.equal(
    friendInvitePreviewFor(
      { ...waiting, seats: [{ ...creatorSeat, userDisplayName: null }, openSeat] },
      null,
    )?.creatorName,
    'alice',
  );
});

test('friend invite: a guest creator is invited as nobody named', () => {
  const guest = { filled: true, userId: null, userHandle: null, userDisplayName: 'Guest 12' };
  assert.equal(
    friendInvitePreviewFor({ ...waiting, seats: [openSeat, guest] }, null)?.creatorName,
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
      { ...waiting, seats: [creatorSeat, { ...creatorSeat, userId: 'u_bob' }] },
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

test("friend invite route: the whole payload is the invite's three fields, no board and no identifier", async () => {
  const room = {
    ...waiting,
    // Extra fields a loader might carry must not reach the wire.
    board: 'secret',
    seatToken: 'tok',
  } as FriendInviteRoomSummary;
  const result = await friendInvitePreviewResult('r1', deps(room, 'u_bob'));
  assert.equal(result.status, 200);
  assert.equal(
    JSON.stringify(result.body),
    JSON.stringify({
      invite: {
        gameSpecId: 'xiangqi',
        timeControl: { initialMs: 180_000, incrementMs: 2_000 },
        creatorName: 'Alice',
      },
    }),
  );
  const wire = JSON.stringify(result.body);
  for (const leak of ['u_alice', 'alice"', 'secret', 'tok', 'seat']) {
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
  assert.equal(friendInvitePreviewFor({ ...waiting, seats: open }, null)?.creatorName, null);
  const full = tenantSeatSummaries({ red: 'client-1', black: 'client-2' }, tokens);
  assert.deepEqual(
    full.map((seat) => seat.filled),
    [true, true],
  );
  assert.equal(friendInvitePreviewFor({ ...waiting, seats: full }, null), null);
});
