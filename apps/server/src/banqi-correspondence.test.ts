import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  type BanqiDeal,
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  correspondenceTimeControl,
  gameSpecForId,
  isCorrespondenceRatedSpec,
} from '@mistboard/game';
import { mayPlayCorrespondence, mayPlayCorrespondenceByUserId } from './correspondence-access.js';
import { CORRESPONDENCE_TEST_TENANTS, legalMoveFor } from './correspondence-test-support.js';
import type { UserAccount } from './persistence.js';
import { close, getPool, init } from './persistence-db.js';
import {
  correspondenceGamesForUser,
  correspondenceSeatBoard,
} from './routes/correspondence-games.js';
import {
  acceptSeekResult,
  createSeekResult,
  ratedSeekError,
  seeksVisibleTo,
} from './routes/correspondence-seeks.js';
import { tenantDurableDeadlineFor } from './variant-tenant/lifecycle.js';
import {
  correspondenceTenantForSpecId,
  type TenantManagedRoom,
} from './variant-tenant/registry.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoomFromEvents,
  tenantEventsForClient,
  tenantLiveHistoryExtras,
  tenantSnapshotPayload,
} from './variant-tenant/runtime.js';
import type { TenantGameStateLike, TenantRuntimeRoom } from './variant-tenant/tenant.js';
import './variant-tenant/register-tenants.js';

type Room = TenantRuntimeRoom<string, string, unknown, TenantGameStateLike<string>, string>;
const specs = ['ffq-banqi', 'three-kingdoms-banqi'] as const;
// FFQ correspondence uses its runtime room gate and stays casual-only; Three Kingdoms
// Banqi rates correspondence in its own pool since 2026-12-01.
const restricted = ['ffq-banqi'] as const;
const ratesCorrespondence = (spec: (typeof specs)[number]) => spec === 'three-kingdoms-banqi';
const admin = { id: 'admin', accountRole: 'admin' } as UserAccount;
const player = { id: 'player', accountRole: 'player' } as UserAccount;
const ctx = { refusesCreate: () => false, drainDeadlineMs: () => null };

function flags(t: TestContext, enabled: boolean) {
  for (const name of ['MISTBOARD_FFQ_BANQI_ENABLED', 'MISTBOARD_THREE_KINGDOMS_BANQI_ENABLED']) {
    const prior = process.env[name];
    process.env[name] = String(enabled);
    t.after(() => {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    });
  }
}

test('restricted correspondence membership is derived, casual and fail-closed', () => {
  // Go 9x9 (#1231) and Chinese checkers (#1232) are the other restricted specs,
  // covered in go-correspondence.test.ts and chinese-checkers-correspondence.test.ts.
  assert.deepEqual(CORRESPONDENCE_RESTRICTED_SPEC_IDS, [...restricted, 'go', 'chinese-checkers']);
  for (const spec of specs) {
    assert.equal(isCorrespondenceRatedSpec(spec), ratesCorrespondence(spec), spec);
    assert.equal(
      ratedSeekError(spec, correspondenceTimeControl(3), true),
      ratesCorrespondence(spec) ? null : 'rated_unsupported_spec',
      spec,
    );
    const registration = correspondenceTenantForSpecId(spec)!;
    assert.equal(typeof registration.createCorrespondenceGameForSeek, 'function');
    assert.equal(typeof registration.sweepDueDeadline, 'function');
  }
  assert.equal(correspondenceTenantForSpecId('unknown-banqi'), null);
});

test('picker/seek access follows the FFQ room door', async (t) => {
  flags(t, false);
  const seeks = restricted.map((gameSpecId) => ({ gameSpecId }));
  assert.deepEqual(await seeksVisibleTo(seeks, null), []);
  assert.deepEqual(await seeksVisibleTo(seeks, player), []);
  assert.deepEqual(await seeksVisibleTo(seeks, admin), []);
  assert.equal(await mayPlayCorrespondence(admin, 'unknown-banqi'), false);
  for (const spec of restricted) {
    assert.equal(await mayPlayCorrespondence(null, spec), false);
    const refused = await createSeekResult(
      ctx,
      player,
      { gameSpecId: spec, daysPerMove: 3 },
      'board',
    );
    assert.equal(refused.status, 403);
  }
  process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'true';
  assert.deepEqual(await seeksVisibleTo(seeks, admin), seeks);
  assert.deepEqual(await seeksVisibleTo(seeks, player), seeks);
  assert.equal(await mayPlayCorrespondence(admin, 'ffq-banqi'), true);
  assert.equal(await mayPlayCorrespondence(player, 'ffq-banqi'), true);
  for (const spec of restricted) {
    assert.deepEqual(
      await createSeekResult(ctx, admin, { gameSpecId: spec, daysPerMove: 0 }, 'board'),
      {
        status: 400,
        body: { error: 'invalid_days_per_move' },
      },
    );
  }
  assert.equal(
    (await createSeekResult(ctx, admin, { gameSpecId: 'unknown-banqi' }, 'board')).status,
    501,
  );
});

test('three-kingdoms-banqi: launched correspondence follows the kill switch', async (t) => {
  const spec = 'three-kingdoms-banqi';
  flags(t, false);
  assert.equal(CORRESPONDENCE_RESTRICTED_SPEC_IDS.includes(spec), false);
  assert.equal(await mayPlayCorrespondence(null, spec), false);
  assert.equal(await mayPlayCorrespondence(player, spec), false, 'switch off: players refused');
  assert.equal(await mayPlayCorrespondence(admin, spec), true, 'switch off: admins can test');
  assert.deepEqual(
    await createSeekResult(ctx, player, { gameSpecId: spec, daysPerMove: 3 }, 'board'),
    { status: 404, body: { error: 'variant_disabled' } },
  );
  process.env.MISTBOARD_THREE_KINGDOMS_BANQI_ENABLED = 'true';
  assert.equal(await mayPlayCorrespondence(null, spec), false);
  assert.equal(await mayPlayCorrespondence(player, spec), true);
  assert.deepEqual(
    await createSeekResult(ctx, player, { gameSpecId: spec, daysPerMove: 0 }, 'board'),
    { status: 400, body: { error: 'invalid_days_per_move' } },
  );
});

for (const spec of restricted) {
  test(`${spec}: directed target and both accepting accounts are rechecked before consuming the seek`, async (t) => {
    const gameSpec = gameSpecForId(spec);
    const surface = gameSpec.publicSurface;
    gameSpec.publicSurface = 'hidden';
    t.after(() => {
      gameSpec.publicSurface = surface;
    });
    flags(t, false);
    process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'true';
    init('postgres://mistboard@127.0.0.1:9/never-connect');
    t.after(close);
    let creatorRole = 'player';
    let consumed = false;
    t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
      if (sql.includes('account_role AS')) {
        assert.ok(sql.includes('closed_at IS NULL'));
        return {
          rows: [{ accountRole: args[0] === 'creator' ? creatorRole : 'player' }],
          rowCount: 1,
        };
      }
      if (sql.includes('SELECT 1 AS one FROM users')) return { rows: [{ one: 1 }], rowCount: 1 };
      if (sql.includes('FROM user_relations')) return { rows: [], rowCount: 0 };
      // #1131: neither account owes a first move in another correspondence game.
      if (sql.includes('AS opponent_name')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM correspondence_seeks'))
        return {
          rows: [
            {
              id: 'seek_gate',
              creator_user_id: 'creator',
              game_spec_id: spec,
              days_per_move: 3,
              preferred_color: 'first',
              target_user_id: null,
              visibility: 'public',
              expires_at: new Date(Date.now() + 86_400_000),
              rated: false,
            },
          ],
          rowCount: 1,
        };
      if (sql.startsWith('DELETE')) consumed = true;
      assert.fail(`unexpected SQL: ${sql}`);
    });
    assert.equal(await mayPlayCorrespondenceByUserId('target', spec), false);
    assert.deepEqual(
      await createSeekResult(
        ctx,
        admin,
        { gameSpecId: spec, daysPerMove: 3, targetUserId: 'target' },
        'board',
      ),
      {
        status: 403,
        body: { error: 'target_variant_not_granted' },
      },
    );
    assert.deepEqual(await acceptSeekResult(ctx, player, 'seek_gate'), {
      status: 403,
      body: { error: 'variant_not_granted' },
    });
    assert.deepEqual(await acceptSeekResult(ctx, admin, 'seek_gate'), {
      status: 409,
      body: { error: 'opponent_variant_not_granted' },
    });
    assert.equal(consumed, false);
    creatorRole = 'admin';
    assert.equal(await mayPlayCorrespondenceByUserId('creator', spec), true);
  });
}

for (const spec of specs) {
  test(`${spec}: cold replay, room/history and inbox payloads preserve every covered identity`, async (t) => {
    flags(t, true);
    const registration = correspondenceTenantForSpecId(spec)!;
    t.after(() => registration.clearRooms());
    const { tenant } = CORRESPONDENCE_TEST_TENANTS[spec]!;
    const created = await registration.createCorrespondenceGameForSeek!({
      timeControl: correspondenceTimeControl(3),
      first: { userId: 'first' },
      second: { userId: 'second' },
      rated: true,
    });
    assert.ok(created.ok);
    assert.equal(
      created.room.rated,
      ratesCorrespondence(spec),
      ratesCorrespondence(spec)
        ? 'a rated seek seats a rated room'
        : 'even an internal caller cannot rate the playtest',
    );
    const room = registration.rooms.get(created.room.id) as unknown as Room;
    for (let ply = 0; ply < 2; ply++) {
      assert.notEqual(
        appendTenantRuntimeEvent(tenant, room, {
          type: 'move-played',
          roomId: room.id,
          at: Date.now() + ply * 1_000,
          color: ply === 0 ? 'red' : 'black',
          move: legalMoveFor(spec, room.projection.state),
        }),
        -1,
      );
    }
    const log = JSON.parse(JSON.stringify(room.events)) as Room['events'];
    const hydrated = createTenantRuntimeRoomFromEvents(tenant, log);
    assert.ok(hydrated.ok);
    assert.deepEqual(hydrated.room.projection, room.projection);
    assert.deepEqual(
      tenantDurableDeadlineFor(tenant, hydrated.room),
      tenantDurableDeadlineFor(tenant, room),
    );
    const state = room.projection.state as unknown as {
      board: Record<string, { faceDown: boolean }>;
    };
    const covered = Object.entries(state.board)
      .filter(([, piece]) => piece?.faceDown)
      .map(([square]) => square);
    const setup = log[0]!.type === 'room-created' ? (log[0].setup as { deal: BanqiDeal }) : null;
    assert.ok(setup);
    // TK stores its deal in setup-square order; FFQ stores the numeric index.
    const game = await import('@mistboard/game');
    const index = (square: string) =>
      spec === 'ffq-banqi'
        ? Number(square)
        : game.THREE_KINGDOMS_BANQI_SETUP_SQUARES.indexOf(square as never);
    const i = index(covered[0]!);
    const j = covered
      .map(index)
      .find(
        (k) =>
          setup.deal[k]!.role !== setup.deal[i]!.role ||
          setup.deal[k]!.color !== setup.deal[i]!.color,
      )!;
    assert.ok(j !== undefined);
    [setup.deal[i], setup.deal[j]] = [setup.deal[j]!, setup.deal[i]!];
    assert.notDeepEqual(log[0], room.events[0], 'the secret permutation is real');
    const swapped = createTenantRuntimeRoomFromEvents(tenant, log);
    assert.ok(swapped.ok);
    const serialize = (candidate: Room, seat: string) => {
      const client = { id: 'reader', seat, solo: false };
      const { serverAt: _serverAt, ...snapshot } = tenantSnapshotPayload(tenant, candidate, client);
      const payload = {
        snapshot,
        events: tenantEventsForClient(tenant, candidate, client),
        ...tenantLiveHistoryExtras(tenant, candidate, client),
      };
      const json = JSON.stringify(payload);
      JSON.parse(json, (key, value) => {
        assert.ok(!['setup', 'deal', 'seed'].includes(key));
        if (value?.faceDown === true) assert.deepEqual(value, { faceDown: true });
        return value;
      });
      return json;
    };
    // One timestamp for both rooms: two Date.now() reads can differ by a millisecond.
    const resignedAt = Date.now() + 10_000;
    for (const finished of [false, true]) {
      if (finished) {
        for (const candidate of [room, swapped.room])
          appendTenantRuntimeEvent(tenant, candidate, {
            type: 'seat-resigned',
            roomId: room.id,
            color: 'black',
            at: resignedAt,
          });
      }
      for (const seat of ['red', 'black', 'spectator']) {
        assert.equal(serialize(room, seat), serialize(swapped.room, seat));
      }
      for (const seat of ['red', 'black']) {
        const inbox = async (candidate: Room) => {
          (registration.rooms as Map<string, TenantManagedRoom>).set(
            room.id,
            candidate as unknown as TenantManagedRoom,
          );
          return correspondenceGamesForUser(seat, {
            list: async () => [
              {
                roomId: room.id,
                gameSpecId: spec,
                mySeat: seat,
                isYourMove: true,
                dueAt: new Date(10_000),
                opponentName: 'Opponent',
              } as never,
            ],
            seatBoard: correspondenceSeatBoard,
          });
        };
        assert.equal(JSON.stringify(await inbox(room)), JSON.stringify(await inbox(swapped.room)));
      }
    }
    if (spec === 'three-kingdoms-banqi') {
      // Launched with a public masked card, so the inbox reads that like Banqi.
      assert.equal(registration.seatBoard, undefined);
    } else {
      assert.equal(
        registration.seatBoard!(room as unknown as TenantManagedRoom, 'spectator'),
        null,
      );
    }
  });
}

for (const spec of specs) {
  test(`${spec}: registered sweeper cold-loads the event log and handles no-shows and played games`, async (t) => {
    flags(t, true);
    const registration = correspondenceTenantForSpecId(spec)!;
    const { tenant } = CORRESPONDENCE_TEST_TENANTS[spec]!;
    t.after(() => registration.clearRooms());
    const logs = new Map<string, Room['events']>();
    const cases: Array<{ roomId: string; plies: number }> = [];
    for (const plies of [0, 1, 2]) {
      const created = await registration.createCorrespondenceGameForSeek!({
        timeControl: correspondenceTimeControl(1),
        first: { userId: 'first' },
        second: { userId: 'second' },
      });
      assert.ok(created.ok);
      const original = registration.rooms.get(created.room.id) as unknown as Room;
      const restored = createTenantRuntimeRoomFromEvents(
        tenant,
        original.events.map((event, i) => ({ ...event, at: 1_000 + i * 1_000 })),
      );
      assert.ok(restored.ok);
      for (let ply = 0; ply < plies; ply++)
        appendTenantRuntimeEvent(tenant, restored.room, {
          type: 'move-played',
          roomId: original.id,
          at: 10_000 + ply * 1_000,
          color: ply === 0 ? 'red' : 'black',
          move: legalMoveFor(spec, restored.room.projection.state),
        });
      logs.set(original.id, JSON.parse(JSON.stringify(restored.room.events)));
      cases.push({ roomId: original.id, plies });
    }
    registration.clearRooms();
    init('postgres://mistboard@127.0.0.1:9/never-connect');
    t.after(close);
    let reads = 0;
    t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
      if (sql.includes('SELECT payload FROM events')) {
        reads++;
        return { rows: logs.get(String(args[0]))!.map((payload) => ({ payload })) };
      }
      if (sql.includes('FROM room_seat_tokens')) return { rows: [] };
      assert.fail(`unexpected SQL during cold hydration: ${sql}`);
    });
    // Keep this unit test off a real database. The persistent counterpart drives
    // the same binding through the actual durable event writer and deadline index.
    const ws =
      spec === 'ffq-banqi'
        ? (await import('./ffq-banqi-registration.js')).ffqBanqiWs
        : (await import('./three-kingdoms-banqi-registration.js')).threeKingdomsBanqiWs;
    t.mock.method(
      ws.lifecycleCtx,
      'appendEvent',
      async (room: Room, event: Room['events'][number]) =>
        appendTenantRuntimeEvent(tenant, room, event),
    );
    for (const { roomId, plies } of cases) {
      assert.equal(registration.rooms.has(roomId), false);
      await registration.sweepDueDeadline!(roomId);
      const room = registration.rooms.get(roomId) as unknown as Room;
      assert.deepEqual(
        room.projection.state.status,
        plies < 2
          ? { type: 'aborted', reason: 'pregame-timeout' }
          : { type: 'finished', winner: 'black', reason: 'timeout' },
      );
      assert.equal(tenantDurableDeadlineFor(tenant, room), null);
      const count = room.events.length;
      await registration.sweepDueDeadline!(roomId);
      assert.equal(room.events.length, count);
    }
    assert.equal(reads, cases.length);
  });
}

// Decided 2026-11-15 (#994): signed-in live FFQ players may play casual correspondence.
for (const action of [
  'post',
  'challenge',
  'accept',
  'rated post',
  'rated challenge',
  'rated accept',
] as const) {
  test(`FFQ public correspondence: non-admin ${action}`, async (t) => {
    flags(t, true);
    const spec = gameSpecForId('ffq-banqi');
    const surface = spec.publicSurface;
    spec.publicSurface = 'casual';
    t.after(() => {
      spec.publicSurface = surface;
    });
    const priorRated = process.env.MISTBOARD_RATED_ENABLED;
    const priorCorrRated = process.env.MISTBOARD_CORRESPONDENCE_RATED_ENABLED;
    process.env.MISTBOARD_RATED_ENABLED = 'true';
    process.env.MISTBOARD_CORRESPONDENCE_RATED_ENABLED = 'true';
    t.after(() => {
      if (priorRated === undefined) delete process.env.MISTBOARD_RATED_ENABLED;
      else process.env.MISTBOARD_RATED_ENABLED = priorRated;
      if (priorCorrRated === undefined) delete process.env.MISTBOARD_CORRESPONDENCE_RATED_ENABLED;
      else process.env.MISTBOARD_CORRESPONDENCE_RATED_ENABLED = priorCorrRated;
    });
    init('postgres://mistboard@127.0.0.1:9/never-connect');
    t.after(close);
    const rated = action.startsWith('rated');
    let inserts = 0;
    let consumes = 0;
    let creates = 0;
    t.mock.method(getPool(), 'query', async (sql: string, args: unknown[]) => {
      if (sql.includes('account_role AS')) {
        assert.ok(sql.includes('closed_at IS NULL'));
        return { rows: args[0] === 'missing' ? [] : [{ accountRole: 'player' }] };
      }
      if (sql.includes('AS opponent_name')) return { rows: [] };
      if (sql.includes('AS marked')) return { rows: [{ marked: false }] };
      if (sql.includes('SELECT 1 AS one FROM users')) return { rows: [{ one: 1 }] };
      if (sql.includes('FROM user_relations')) return { rows: [] };
      if (sql.startsWith('INSERT INTO correspondence_seeks')) {
        inserts++;
        assert.equal(args[2], 'ffq-banqi');
        assert.equal(args[8], false);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM correspondence_seeks')) {
        consumes++;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM correspondence_seeks WHERE id'))
        return {
          rows: [
            {
              id: 'seek_open_ffq',
              creator_user_id: 'creator',
              game_spec_id: 'ffq-banqi',
              days_per_move: 3,
              preferred_color: 'first',
              target_user_id: null,
              visibility: 'public',
              expires_at: new Date(Date.now() + 86_400_000),
              rated,
            },
          ],
        };
      if (sql.includes('FROM correspondence_seeks')) return { rows: [] };
      if (sql.includes('correspondence_seek_outcomes')) return { rows: [], rowCount: 1 };
      // Start-email lookups return no recipients, keeping the route test local.
      if (sql.includes('FROM users')) return { rows: [] };
      assert.fail(`unexpected FFQ correspondence SQL: ${sql}`);
    });
    const registration = correspondenceTenantForSpecId('ffq-banqi')!;
    const createGame: NonNullable<typeof registration.createCorrespondenceGameForSeek> = async (
      args,
    ) => {
      creates++;
      assert.equal(args.rated, false);
      assert.deepEqual(args.first, { userId: 'creator' });
      assert.deepEqual(args.second, { userId: player.id });
      return {
        ok: true,
        room: { id: 'ffq_open', gameSpecId: 'ffq-banqi', rated: false },
        seats: { first: 'red', second: 'black' },
      };
    };
    const originalCreate = registration.createCorrespondenceGameForSeek;
    registration.createCorrespondenceGameForSeek = createGame;
    t.after(() => {
      registration.createCorrespondenceGameForSeek = originalCreate;
    });
    const result = action.endsWith('accept')
      ? await acceptSeekResult(ctx, player, 'seek_open_ffq')
      : await createSeekResult(
          ctx,
          player,
          {
            gameSpecId: 'ffq-banqi',
            daysPerMove: 3,
            rated,
            ...(action.endsWith('challenge') ? { targetUserId: 'target' } : {}),
          },
          'board',
          { skipChallengeEmail: true },
        );
    if (rated) {
      assert.deepEqual(result, { status: 501, body: { error: 'rated_unsupported_spec' } });
      assert.equal(inserts + consumes + creates, 0, 'rated refusal precedes any write or room');
    } else {
      assert.equal(result.status, 201);
      assert.equal(result.body.rated ?? (result.body.seek as { rated: boolean }).rated, false);
      assert.equal(inserts, action === 'accept' ? 0 : 1);
      assert.equal(consumes, action === 'accept' ? 1 : 0);
      assert.equal(creates, action === 'accept' ? 1 : 0);
    }
    assert.equal(await mayPlayCorrespondence(null, 'ffq-banqi'), false);
    assert.equal(await mayPlayCorrespondenceByUserId('missing', 'ffq-banqi'), false);
    assert.equal(await mayPlayCorrespondenceByUserId('target', 'ffq-banqi'), true);
    assert.deepEqual(await seeksVisibleTo([{ gameSpecId: 'ffq-banqi' }], player), [
      { gameSpecId: 'ffq-banqi' },
    ]);
  });
}
