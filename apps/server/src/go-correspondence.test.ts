// Correspondence Go between two admins (#1231). Go joins correspondence as a
// restricted spec while it is hidden: the seek, challenge and accept routes
// admit only accounts goAdmits passes, a rated seek passes the same rated checks
// as any rated spec, and an open Go seek is invisible to a guest and a non-admin. The game
// itself runs the kernel's two-pass scoring under days-per-move clocks: the
// pass that ends play stamps the dead-stone proposal, either seat may resume,
// and two accepts finish the game on points.
//
// Planted failure: with MISTBOARD_GO_ENABLED on (the dev pair, where everyone
// may open a Go room) the same seek is visible to a non-admin and the same
// create passes the gate, so a test that refused for an unrelated reason fails.
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  correspondenceTimeControl,
  DAY_MS,
  GO_SPEC_ID,
  type GoColor,
  type GoRoomMove,
  isCorrespondenceAllowlistedSpec,
  isCorrespondenceRatedSpec,
} from '@mistboard/game';
import { mayPlayCorrespondence, mayPlayCorrespondenceByUserId } from './correspondence-access.js';
import { goRooms } from './go-registration.js';
import { type GoRuntimeRoom, goTenant } from './go-tenant.js';
import type { UserAccount } from './persistence.js';
import { close, getPool, init } from './persistence-db.js';
import {
  acceptSeekResult,
  createSeekResult,
  ratedSeekError,
  seeksVisibleTo,
} from './routes/correspondence-seeks.js';
import { tenantDurableDeadlineFor } from './variant-tenant/lifecycle.js';
import { correspondenceTenantForSpecId } from './variant-tenant/registry.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
  tenantSnapshotPayload,
} from './variant-tenant/runtime.js';
import './variant-tenant/register-tenants.js';

const FLAG = 'MISTBOARD_GO_ENABLED';
const admin = { id: 'go-admin', accountRole: 'admin' } as UserAccount;
const player = { id: 'go-player', accountRole: 'player' } as UserAccount;
const ctx = { refusesCreate: () => false, drainDeadlineMs: () => null };
const at = (x: number, y: number) => y * 9 + x;
const terms = {
  timeControl: correspondenceTimeControl(3),
  first: { userId: 'admin-first' },
  second: { userId: 'admin-second' },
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
  t.after(() => goRooms.clear());
}

function registration() {
  const found = correspondenceTenantForSpecId(GO_SPEC_ID);
  assert.ok(found, 'Go has a correspondence factory and deadline sweeper');
  return found;
}

test('Go is a restricted correspondence spec that may be rated', () => {
  assert.equal(CORRESPONDENCE_RESTRICTED_SPEC_IDS.includes(GO_SPEC_ID), true);
  assert.equal(CORRESPONDENCE_ELIGIBLE_SPEC_IDS.includes(GO_SPEC_ID), false);
  assert.equal(isCorrespondenceAllowlistedSpec(GO_SPEC_ID), false, 'role gated, not granted');
  assert.equal(isCorrespondenceRatedSpec(GO_SPEC_ID), true);
  assert.equal(ratedSeekError(GO_SPEC_ID, correspondenceTimeControl(3), true), null);
  assert.equal(
    ratedSeekError(GO_SPEC_ID, correspondenceTimeControl(3), false),
    'rated_disabled',
    'the rated correspondence switch still gates it',
  );
  assert.equal(typeof registration().createCorrespondenceGameForSeek, 'function');
  assert.equal(typeof registration().sweepDueDeadline, 'function');
});

test('Go seeks: a guest and a non-admin see none and cannot post; an admin can', async (t) => {
  flag(t, false);
  const seeks = [{ gameSpecId: 'xiangqi' }, { gameSpecId: GO_SPEC_ID }];
  assert.deepEqual(await seeksVisibleTo(seeks, null), [{ gameSpecId: 'xiangqi' }]);
  assert.deepEqual(await seeksVisibleTo(seeks, player), [{ gameSpecId: 'xiangqi' }]);
  assert.deepEqual(await seeksVisibleTo(seeks, admin), seeks);
  assert.equal(await mayPlayCorrespondence(null, GO_SPEC_ID), false);
  assert.equal(await mayPlayCorrespondence(player, GO_SPEC_ID), false);
  assert.equal(await mayPlayCorrespondence(admin, GO_SPEC_ID), true);
  // The signed-out challenge landing page reads through the same filter
  // (anonymousChallengePreviewFor: seeksVisibleTo with no user).
  assert.deepEqual(
    await createSeekResult(ctx, player, { gameSpecId: GO_SPEC_ID, daysPerMove: 3 }, 'board'),
    { status: 403, body: { error: 'variant_not_granted' } },
  );
  // An admin passes the gate and reaches term parsing. With both rated
  // switches on, a rated seek passes every rated check and reaches the drain
  // check, the last step before any write.
  env(t, 'MISTBOARD_RATED_ENABLED', 'true');
  env(t, 'MISTBOARD_CORRESPONDENCE_RATED_ENABLED', 'true');
  assert.deepEqual(
    await createSeekResult(ctx, admin, { gameSpecId: GO_SPEC_ID, daysPerMove: 0 }, 'board'),
    { status: 400, body: { error: 'invalid_days_per_move' } },
  );
  const draining = { refusesCreate: () => true, drainDeadlineMs: () => 1 };
  assert.deepEqual(
    await createSeekResult(
      draining,
      admin,
      { gameSpecId: GO_SPEC_ID, daysPerMove: 3, rated: true },
      'board',
    ),
    { status: 503, body: { error: 'server_draining', restartAt: 1 } },
  );

  // Planted: the dev flag opens the same seek and the same post to a non-admin.
  process.env[FLAG] = 'true';
  assert.deepEqual(await seeksVisibleTo(seeks, player), seeks);
  assert.deepEqual(
    await createSeekResult(ctx, player, { gameSpecId: GO_SPEC_ID, daysPerMove: 0 }, 'board'),
    { status: 400, body: { error: 'invalid_days_per_move' } },
  );
});

test('Go accept and challenge: both seats must be admins, checked before the seek is consumed', async (t) => {
  flag(t, false);
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(close);
  let creatorRole = 'player';
  let consumed = 0;
  let creates = 0;
  t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
    if (sql.includes('account_role AS')) {
      assert.ok(sql.includes('closed_at IS NULL'));
      if (args[0] === 'missing') return { rows: [] };
      return { rows: [{ accountRole: args[0] === 'creator' ? creatorRole : 'player' }] };
    }
    if (sql.includes('SELECT 1 AS one FROM users')) return { rows: [{ one: 1 }] };
    if (sql.includes('FROM user_relations')) return { rows: [] };
    if (sql.includes('AS opponent_name')) return { rows: [] };
    if (sql.startsWith('DELETE FROM correspondence_seeks')) {
      consumed += 1;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM correspondence_seeks WHERE id'))
      return {
        rows: [
          {
            id: 'seek_go',
            creator_user_id: 'creator',
            game_spec_id: GO_SPEC_ID,
            days_per_move: 3,
            preferred_color: 'first',
            target_user_id: null,
            visibility: 'public',
            expires_at: new Date(Date.now() + DAY_MS),
            rated: false,
          },
        ],
      };
    if (sql.includes('FROM correspondence_seeks')) return { rows: [] };
    if (sql.includes('correspondence_seek_outcomes')) return { rows: [], rowCount: 1 };
    // Start-email lookups return no recipients, keeping the route test local.
    if (sql.includes('FROM users')) return { rows: [] };
    assert.fail(`unexpected Go correspondence SQL: ${sql}`);
  });
  const registered = registration();
  const originalCreate = registered.createCorrespondenceGameForSeek;
  registered.createCorrespondenceGameForSeek = async (args) => {
    creates += 1;
    assert.equal(args.rated, false);
    assert.deepEqual(args.first, { userId: 'creator' });
    assert.deepEqual(args.second, { userId: admin.id });
    return {
      ok: true,
      room: { id: 'go_corr', gameSpecId: GO_SPEC_ID, rated: false },
      seats: { first: 'black', second: 'white' },
    };
  };
  t.after(() => {
    registered.createCorrespondenceGameForSeek = originalCreate;
  });

  assert.equal(await mayPlayCorrespondenceByUserId('target', GO_SPEC_ID), false);
  assert.equal(await mayPlayCorrespondenceByUserId('missing', GO_SPEC_ID), false);
  assert.deepEqual(
    await createSeekResult(
      ctx,
      admin,
      { gameSpecId: GO_SPEC_ID, daysPerMove: 3, targetUserId: 'target' },
      'board',
    ),
    { status: 403, body: { error: 'target_variant_not_granted' } },
  );
  assert.deepEqual(await acceptSeekResult(ctx, player, 'seek_go'), {
    status: 403,
    body: { error: 'variant_not_granted' },
  });
  assert.deepEqual(await acceptSeekResult(ctx, admin, 'seek_go'), {
    status: 409,
    body: { error: 'opponent_variant_not_granted' },
  });
  assert.equal(consumed + creates, 0, 'a refused accept leaves the seek standing');

  creatorRole = 'admin';
  assert.equal(await mayPlayCorrespondenceByUserId('creator', GO_SPEC_ID), true);
  const accepted = await acceptSeekResult(ctx, admin, 'seek_go');
  assert.equal(accepted.status, 201, JSON.stringify(accepted));
  assert.equal(accepted.body.rated, false);
  assert.equal(consumed, 1);
  assert.equal(creates, 1);
});

function play(room: GoRuntimeRoom, seat: GoColor, move: GoRoomMove, time: number) {
  const canonical = goTenant.rules.canonicalMove!(room.projection.state, move, seat);
  assert.ok(canonical, `${seat} may play ${JSON.stringify(move)}`);
  const seq = appendTenantRuntimeEvent(goTenant, room, {
    type: 'move-played',
    at: time,
    roomId: room.id,
    color: seat,
    move: canonical,
  });
  assert.notEqual(seq, -1, JSON.stringify(move));
  return canonical;
}

function assertReplays(room: GoRuntimeRoom) {
  const restored = createTenantRuntimeRoomFromEvents(
    goTenant,
    JSON.parse(JSON.stringify(room.events)),
  );
  assert.ok(restored.ok);
  assert.deepEqual(restored.room.projection.state, room.projection.state);
  assert.deepEqual(
    tenantDurableDeadlineFor(goTenant, restored.room),
    tenantDurableDeadlineFor(goTenant, room),
  );
}

test('two admins play Go by correspondence through two passes, a resume and an accepted score', async (t) => {
  flag(t, false);
  const registered = registration();
  const created = await registered.createCorrespondenceGameForSeek!(terms);
  assert.ok(created.ok, JSON.stringify(created));
  assert.deepEqual(created.seats, { first: 'black', second: 'white' });
  assert.equal(created.room.rated, false);
  const room = goRooms.get(created.room.id)!;
  assert.ok(room);
  assert.equal(room.seatTokens.black?.userId, terms.first.userId);
  assert.equal(room.seatTokens.white?.userId, terms.second.userId);
  assert.equal(room.projection.timeControl?.daysPerMove, 3);
  assert.equal(tenantDurableDeadlineFor(goTenant, room)?.seat, 'black');
  assert.equal(registered.activeGameCount(), 0, 'correspondence never holds the deploy drain');

  const start = Date.now();
  const stones: [GoColor, number][] = [
    ['black', at(2, 2)],
    ['white', at(6, 6)],
    ['black', at(2, 6)],
    ['white', at(6, 2)],
  ];
  stones.forEach(([seat, point], index) => {
    const time = start + (index + 1) * 1_000;
    play(room, seat, { type: 'place', point }, time);
    assert.deepEqual(tenantDurableDeadlineFor(goTenant, room), {
      seat: seat === 'black' ? 'white' : 'black',
      dueAt: time + 3 * DAY_MS,
    });
  });

  // Two passes end play; the second carries the proposal and opens scoring.
  play(room, 'black', { type: 'pass' }, start + 10_000);
  assert.equal(tenantDurableDeadlineFor(goTenant, room)?.seat, 'white');
  const ending = play(room, 'white', { type: 'pass' }, start + 11_000);
  assert.ok(ending.type === 'pass' && Array.isArray(ending.dead), 'the proposal rides the pass');
  let state = room.projection.state;
  assert.equal(state.status.type, 'playing');
  assert.equal(state.go.phase, 'scoring');
  assert.deepEqual(state.scoring?.accepted, { black: false, white: false });
  // Scoring has a deadline too: the seat that owes an answer gets the same days.
  assert.deepEqual(tenantDurableDeadlineFor(goTenant, room), {
    seat: 'black',
    dueAt: start + 11_000 + 3 * DAY_MS,
  });
  goRooms.set(room.id, room);
  const before = room.events.length;
  await registered.sweepDueDeadline!(room.id);
  assert.equal(room.events.length, before);
  assertReplays(room);

  // Black accepts, then White resumes: the accept is cleared and play goes on
  // under a fresh days-per-move deadline for the side to move.
  play(room, 'black', { type: 'accept' }, start + 12_000);
  assert.deepEqual(room.projection.state.scoring?.accepted, { black: true, white: false });
  play(room, 'white', { type: 'resume' }, start + 13_000);
  state = room.projection.state;
  assert.equal(state.go.phase, 'play');
  assert.equal(state.scoring, null);
  const resumedTurn = state.go.turn;
  assert.deepEqual(tenantDurableDeadlineFor(goTenant, room), {
    seat: resumedTurn,
    dueAt: start + 13_000 + 3 * DAY_MS,
  });
  assertReplays(room);

  // Two more passes and both accepts finish the game on points.
  const other: GoColor = resumedTurn === 'black' ? 'white' : 'black';
  play(room, resumedTurn, { type: 'pass' }, start + 14_000);
  play(room, other, { type: 'pass' }, start + 15_000);
  assert.equal(room.projection.state.go.phase, 'scoring');
  play(room, 'white', { type: 'accept' }, start + 16_000);
  assert.equal(room.projection.state.status.type, 'playing');
  play(room, 'black', { type: 'accept' }, start + 17_000);
  state = room.projection.state;
  assert.equal(state.status.type, 'finished');
  assert.ok(state.status.type === 'finished' && state.status.reason === 'score');
  assert.ok(state.go.result, 'the finalized count');
  assert.equal(tenantDurableDeadlineFor(goTenant, room), null);
  assertReplays(room);

  const snapshot = tenantSnapshotPayload(goTenant, room, {
    id: room.seatTokens.white!.clientId,
    seat: 'white',
    solo: false,
  });
  assert.equal(snapshot.timeControl?.daysPerMove, 3);
  assert.equal(snapshot.state.status.type, 'finished');
});

test('an unanswered scoring settles on the first marking when the days run out', async (t) => {
  flag(t, false);
  const registered = registration();
  const created = await registered.createCorrespondenceGameForSeek!(terms);
  assert.ok(created.ok);
  const room = goRooms.get(created.room.id)!;
  const start = Date.now() - 30 * DAY_MS;
  play(room, 'black', { type: 'place', point: at(2, 2) }, start + 1_000);
  play(room, 'white', { type: 'place', point: at(6, 6) }, start + 2_000);
  play(room, 'black', { type: 'pass' }, start + 3_000);
  play(room, 'white', { type: 'pass' }, start + 4_000);
  const proposal = room.projection.state.scoring!.dead;
  // White marks Black's living stone dead and never answers again.
  play(room, 'white', { type: 'toggle-dead', point: at(2, 2) }, start + 5_000);
  goRooms.set(room.id, room);
  await registered.sweepDueDeadline!(room.id);
  const state = room.projection.state;
  assert.ok(state.status.type === 'finished' && state.status.reason === 'score');
  assert.deepEqual(state.go.result?.dead, proposal);
  assertReplays(room);
});

test('an unanswered Go correspondence game aborts on the first deadline', async (t) => {
  flag(t, false);
  const created = await registration().createCorrespondenceGameForSeek!(terms);
  assert.ok(created.ok);
  const events = goRooms.get(created.room.id)!.events.map((event, index) => ({
    ...event,
    at: 1_000 + index * 1_000,
  }));
  const restored = createTenantRuntimeRoomFromEvents(goTenant, events);
  assert.ok(restored.ok);
  const room = restored.room;
  assert.equal(tenantDurableDeadlineFor(goTenant, room)?.seat, 'black');
  goRooms.set(room.id, room);
  await registration().sweepDueDeadline!(room.id);
  assert.deepEqual(room.projection.state.status, { type: 'aborted', reason: 'pregame-timeout' });
});
