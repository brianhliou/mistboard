// Correspondence Chinese checkers (#1232). Launched, the game is an eligible
// correspondence spec like any public variant: an open seek is listed to
// everyone, the flag alone admits posting, a challenge or an accept (there is
// no grant and no role gate), a rated request passes the same rated switches as
// every other variant and rates in the game's own correspondence pool, and the
// flag stays a kill switch: off, every door refuses, rated or not, as for
// launched Three Kingdoms banqi. The game itself runs under days-per-move clocks: Red
// owes the first move, each move hands the deadline to the other seat, a
// finished game replays and exports for its review page, and an unanswered
// game aborts on the first deadline. The generic per-variant sweep (a lapsed
// clock forfeits) is correspondence-variants.test.ts, which now iterates this
// spec too.
//
// Planted failures: the flag-off and flag-on halves run the same calls, so a
// refusal for an unrelated reason fails the flag-on half; and the deadline is
// checked after every move, so a move that left the clock with the mover fails.
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersSide,
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  chineseCheckersKernelState,
  correspondenceTimeControl,
  DAY_MS,
  getChineseCheckersLegalMoves,
  isCorrespondenceAllowlistedSpec,
  isCorrespondenceRatedSpec,
} from '@mistboard/game';
import { chineseCheckersRooms } from './chinese-checkers-registration.js';
import {
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
} from './chinese-checkers-tenant.js';
import { mayPlayCorrespondence } from './correspondence-access.js';
import type { UserAccount } from './persistence.js';
import { createSeekResult, ratedSeekError, seeksVisibleTo } from './routes/correspondence-seeks.js';
import { tenantDurableDeadlineFor } from './variant-tenant/lifecycle.js';
import {
  correspondenceTenantForSpecId,
  variantTenantForSpecId,
} from './variant-tenant/registry.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
  tenantSnapshotPayload,
} from './variant-tenant/runtime.js';
import './variant-tenant/register-tenants.js';

const FLAG = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
const player = { id: 'cc-player', accountRole: 'player' } as UserAccount;
const ctx = { refusesCreate: () => false, drainDeadlineMs: () => null };
const terms = {
  timeControl: correspondenceTimeControl(3),
  first: { userId: 'cc-first' },
  second: { userId: 'cc-second' },
};

function env(t: TestContext, name: string, value: string) {
  const prior = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (prior === undefined) delete process.env[name];
    else process.env[name] = prior;
  });
}

function flag(t: TestContext, value: boolean) {
  env(t, FLAG, String(value));
  env(t, 'MISTBOARD_CORRESPONDENCE_ENABLED', 'true');
  t.after(() => chineseCheckersRooms.clear());
}

function registration() {
  const found = correspondenceTenantForSpecId(CHINESE_CHECKERS_SPEC_ID);
  assert.ok(found, 'Chinese checkers has a correspondence factory and deadline sweeper');
  return found;
}

test('Chinese checkers is an eligible correspondence spec with a rated correspondence pool', () => {
  assert.equal(CORRESPONDENCE_RESTRICTED_SPEC_IDS.includes(CHINESE_CHECKERS_SPEC_ID), false);
  assert.equal(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(CHINESE_CHECKERS_SPEC_ID), true);
  assert.equal(isCorrespondenceAllowlistedSpec(CHINESE_CHECKERS_SPEC_ID), false, 'no grant');
  assert.equal(isCorrespondenceRatedSpec(CHINESE_CHECKERS_SPEC_ID), true);
  assert.equal(ratedSeekError(CHINESE_CHECKERS_SPEC_ID, correspondenceTimeControl(3), true), null);
  assert.equal(
    ratedSeekError(CHINESE_CHECKERS_SPEC_ID, correspondenceTimeControl(3), false),
    'rated_disabled',
  );
  assert.equal(typeof registration().createCorrespondenceGameForSeek, 'function');
  assert.equal(typeof registration().sweepDueDeadline, 'function');
});

test('flag off (kill switch): none can be posted and no game can be made', async (t) => {
  flag(t, false);
  const seeks = [{ gameSpecId: 'xiangqi' }, { gameSpecId: CHINESE_CHECKERS_SPEC_ID }];
  // Launched: the list filter is the eligible set, which no flag narrows.
  assert.deepEqual(await seeksVisibleTo(seeks, null), seeks);
  assert.deepEqual(await seeksVisibleTo(seeks, player), seeks);
  assert.equal(await mayPlayCorrespondence(player, CHINESE_CHECKERS_SPEC_ID), false);
  assert.deepEqual(
    await createSeekResult(
      ctx,
      player,
      { gameSpecId: CHINESE_CHECKERS_SPEC_ID, daysPerMove: 3 },
      'board',
    ),
    { status: 404, body: { error: 'variant_disabled' } },
  );
  // Rated is no way round the kill switch, with every rated switch on.
  env(t, 'MISTBOARD_RATED_ENABLED', 'true');
  env(t, 'MISTBOARD_CORRESPONDENCE_RATED_ENABLED', 'true');
  assert.deepEqual(
    await createSeekResult(
      ctx,
      player,
      { gameSpecId: CHINESE_CHECKERS_SPEC_ID, daysPerMove: 3, rated: true },
      'board',
    ),
    { status: 404, body: { error: 'variant_disabled' } },
  );
  const created = await registration().createCorrespondenceGameForSeek!(terms);
  assert.equal(created.ok, false, 'the factory refuses behind the flag too');
  assert.equal(chineseCheckersRooms.size, 0);
});

test('flag on: everyone sees a seek, a signed-in player posts one, rated follows its switch', async (t) => {
  flag(t, true);
  const seeks = [{ gameSpecId: 'xiangqi' }, { gameSpecId: CHINESE_CHECKERS_SPEC_ID }];
  assert.deepEqual(await seeksVisibleTo(seeks, null), seeks);
  assert.deepEqual(await seeksVisibleTo(seeks, player), seeks);
  // A guest has no account, and correspondence needs one to play.
  assert.equal(await mayPlayCorrespondence(null, CHINESE_CHECKERS_SPEC_ID), false);
  assert.equal(await mayPlayCorrespondence(player, CHINESE_CHECKERS_SPEC_ID), true);
  // Past the gate, term parsing answers: the same call refused above now reaches it.
  assert.deepEqual(
    await createSeekResult(
      ctx,
      player,
      { gameSpecId: CHINESE_CHECKERS_SPEC_ID, daysPerMove: 0 },
      'board',
    ),
    { status: 400, body: { error: 'invalid_days_per_move' } },
  );
  // Rated correspondence held: refused before any write, as for every variant.
  env(t, 'MISTBOARD_CORRESPONDENCE_RATED_ENABLED', 'false');
  assert.deepEqual(
    await createSeekResult(
      ctx,
      player,
      { gameSpecId: CHINESE_CHECKERS_SPEC_ID, daysPerMove: 3, rated: true },
      'board',
    ),
    { status: 403, body: { error: 'rated_disabled' } },
  );
  // Switched on, the spec passes the rated gate (the write itself is
  // persistence's; bucketForGame puts the result in the correspondence pool).
  assert.equal(
    ratedSeekError(CHINESE_CHECKERS_SPEC_ID, correspondenceTimeControl(3), true, player),
    null,
  );
});

function playFirstLegal(room: ChineseCheckersRuntimeRoom, seat: ChineseCheckersSide, at: number) {
  const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
  assert.ok(move, `${seat} has a legal move`);
  const canonical = chineseCheckersTenant.rules.canonicalMove
    ? chineseCheckersTenant.rules.canonicalMove(room.projection.state, move, seat)
    : move;
  assert.ok(canonical);
  const seq = appendTenantRuntimeEvent(chineseCheckersTenant, room, {
    type: 'move-played',
    at,
    roomId: room.id,
    color: seat,
    move: canonical,
  });
  assert.notEqual(seq, -1, `${seat}'s move is legal`);
}

function assertReplays(room: ChineseCheckersRuntimeRoom) {
  const restored = createTenantRuntimeRoomFromEvents(
    chineseCheckersTenant,
    JSON.parse(JSON.stringify(room.events)),
  );
  assert.ok(restored.ok);
  assert.deepEqual(restored.room.projection.state, room.projection.state);
  assert.deepEqual(
    tenantDurableDeadlineFor(chineseCheckersTenant, restored.room),
    tenantDurableDeadlineFor(chineseCheckersTenant, room),
  );
}

test('two players play by correspondence: seats, deadlines, a resignation, replay and export', async (t) => {
  flag(t, true);
  // A rated seek makes a rated room (#1232); the unanswered game below is casual.
  const created = await registration().createCorrespondenceGameForSeek!({ ...terms, rated: true });
  assert.ok(created.ok, JSON.stringify(created));
  assert.deepEqual(created.seats, { first: 'red', second: 'blue' });
  assert.equal(created.room.rated, true);
  const room = chineseCheckersRooms.get(created.room.id)!;
  assert.ok(room);
  assert.equal(room.rated, true);
  assert.equal(room.seatTokens.red?.userId, terms.first.userId);
  assert.equal(room.seatTokens.blue?.userId, terms.second.userId);
  assert.equal(room.projection.timeControl?.daysPerMove, 3);
  assert.equal(tenantDurableDeadlineFor(chineseCheckersTenant, room)?.seat, 'red');
  assert.equal(registration().activeGameCount(), 0, 'correspondence never holds the deploy drain');

  const start = Date.now();
  for (let ply = 0; ply < 4; ply += 1) {
    const seat: ChineseCheckersSide = ply % 2 === 0 ? 'red' : 'blue';
    const time = start + (ply + 1) * 1_000;
    playFirstLegal(room, seat, time);
    assert.deepEqual(tenantDurableDeadlineFor(chineseCheckersTenant, room), {
      seat: seat === 'red' ? 'blue' : 'red',
      dueAt: time + 3 * DAY_MS,
    });
  }
  assertReplays(room);

  const seq = appendTenantRuntimeEvent(chineseCheckersTenant, room, {
    type: 'seat-resigned',
    at: start + 10_000,
    roomId: room.id,
    color: 'blue',
  });
  assert.notEqual(seq, -1);
  const status = room.projection.state.status as { type: string; winner?: string; reason?: string };
  assert.deepEqual(
    { type: status.type, winner: status.winner, reason: status.reason },
    { type: 'finished', winner: 'red', reason: 'resignation' },
  );
  assert.equal(tenantDurableDeadlineFor(chineseCheckersTenant, room), null);
  assertReplays(room);

  // The finished game is what /chinese-checkers/game/<roomId> loads: the
  // registration replays and exports it, and the seat snapshot carries the pace.
  const registered = variantTenantForSpecId(CHINESE_CHECKERS_SPEC_ID)!;
  assert.equal(registered.replays?.(room.events, room.id), true);
  assert.ok(registered.export?.finishedGame(room.events, room.id), 'the finished game exports');
  const snapshot = tenantSnapshotPayload(chineseCheckersTenant, room, {
    id: room.seatTokens.red!.clientId,
    seat: 'red',
    solo: false,
  });
  assert.equal(snapshot.timeControl?.daysPerMove, 3);
  assert.equal(snapshot.state.status.type, 'finished');
});

test('an unanswered Chinese checkers correspondence game aborts on the first deadline', async (t) => {
  flag(t, true);
  const created = await registration().createCorrespondenceGameForSeek!(terms);
  assert.ok(created.ok);
  assert.equal(created.room.rated, false, 'a seek that did not ask for rated is casual');
  const events = chineseCheckersRooms.get(created.room.id)!.events.map((event, index) => ({
    ...event,
    at: 1_000 + index * 1_000,
  }));
  const restored = createTenantRuntimeRoomFromEvents(chineseCheckersTenant, events);
  assert.ok(restored.ok);
  const room = restored.room;
  assert.equal(tenantDurableDeadlineFor(chineseCheckersTenant, room)?.seat, 'red');
  chineseCheckersRooms.set(room.id, room);
  await registration().sweepDueDeadline!(room.id);
  assert.deepEqual(room.projection.state.status, { type: 'aborted', reason: 'pregame-timeout' });
});
