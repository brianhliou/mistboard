/**
 * Correspondence on every variant against real Postgres (2026-10-02): for each
 * newly eligible variant, accepting a seek writes the room_deadlines row for the
 * first mover, two moves through the persistent writer move it back to the
 * first mover, and once the (compressed) allowance lapses a cold-cache sweep
 * (nothing in memory, so the room hydrates from its event log) forfeits that
 * player on time and clears the row. The dark-chess original is
 * persistence-correspondence-e2e.test.ts; this is the same loop, per tenant.
 */

import {
  CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  DAY_MS,
  gameSpecForId,
  isRetiredGameSpec,
  type RoomTimeControl,
} from '@mistboard/game';
import { repairCorrespondenceDeadlines } from './correspondence-deadline-repair.js';
import {
  CORRESPONDENCE_TEST_TENANTS,
  enableCorrespondenceVariantFlags,
  legalMoveFor,
} from './correspondence-test-support.js';
import { type CurrentGamePlayer, collectCurrentGames } from './current-games.js';
import { createUser, getGameSummary, loadRoom } from './persistence.js';
import {
  assert,
  definePersistenceTests,
  pg,
  TEST_DATABASE_URL,
  test,
} from './persistence-test-support.js';
import type { HttpApiContext } from './routes/lib.js';
// Side-effect import: every tenant registers, as the server boots.
import './variant-tenant/register-tenants.js';
import { startTenantDeadlineSweeper } from './variant-tenant/deadline-sweeper.js';
import { appendTenantEvent } from './variant-tenant/events.js';
import { correspondenceTenantForSpecId } from './variant-tenant/registry.js';
import { finalizeTenantRematchIfReady } from './variant-tenant/rematch.js';
import { registeredTenantRematchContext } from './variant-tenant/rematch-context.js';
import type { TenantGameStateLike, TenantRuntimeRoom } from './variant-tenant/tenant.js';

// Long enough that seating and two moves always fit inside one allowance;
// short enough that the suite waits once, about a second and a half.
const ALLOWANCE_MS = 900;
const SETTLE_MS = 1_400;

const COMPRESSED_TC: RoomTimeControl = {
  initialMs: ALLOWANCE_MS,
  incrementMs: 0,
  daysPerMove: ALLOWANCE_MS / DAY_MS,
};

type AnyRoom = TenantRuntimeRoom<string, string, unknown, TenantGameStateLike<string>, string>;

definePersistenceTests('correspondence variants e2e', () => {
  for (const action of ['backfill', 'abort'] as const) {
    test(`missing-deadline maintenance ${action} uses real SQL and preserves replay`, async () => {
      enableCorrespondenceVariantFlags();
      const registration = correspondenceTenantForSpecId('banqi')!;
      const created = await registration.createCorrespondenceGameForSeek!({
        timeControl: { initialMs: DAY_MS, incrementMs: 0, daysPerMove: 1 },
        first: { userId: await makeUser('repairfirst') },
        second: { userId: await makeUser('repairsecond') },
      });
      assert.ok(created.ok);
      const before = await deadlineRow(created.room.id);
      assert.ok(before);
      const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await client.connect();
      try {
        await client.query('DELETE FROM room_deadlines WHERE room_id = $1', [created.room.id]);
        const reports: Record<string, unknown>[] = [];
        await repairCorrespondenceDeadlines(client, {
          action,
          roomIds: [created.room.id],
          print: (report) => reports.push(report),
          inspectRoom: async (roomId) => {
            const room = await registration.getOrLoadRoom(roomId);
            assert.ok(room?.events);
            return {
              eventCount: room.events.length,
              deadline: registration.correspondenceDeadline!(room),
            };
          },
        });
        assert.equal(reports.length, 1);
        if (action === 'backfill') {
          assert.deepEqual(await deadlineRow(created.room.id), before);
        } else {
          assert.equal(await deadlineRow(created.room.id), null);
          assert.equal((await loadRoom(created.room.id))?.at(-1)?.type, 'game-aborted');
          registration.clearRooms();
          assert.equal(
            (await registration.getOrLoadRoom(created.room.id))?.projection?.state.status.type,
            'aborted',
          );
          // Banqi writes its games row only at game end, so there is none to update;
          // the scan found the room from its event log alone.
          const result = await client.query('SELECT status FROM games WHERE room_id = $1', [
            created.room.id,
          ]);
          assert.deepEqual(result.rows, []);
        }
      } finally {
        registration.clearRooms();
        await client.end();
      }
    });
  }

  test('correspondence rematches persist the first-move row without a reconnect', async () => {
    enableCorrespondenceVariantFlags();
    for (const [specId, { tenant }] of Object.entries(CORRESPONDENCE_TEST_TENANTS)) {
      if (tenant.rematch || isRetiredGameSpec(tenant.gameSpecId)) continue;
      const registration = correspondenceTenantForSpecId(specId)!;
      const created = await registration.createCorrespondenceGameForSeek!({
        timeControl: { initialMs: DAY_MS, incrementMs: 0, daysPerMove: 1 },
        first: { userId: await makeUser(`${specId}-rma`) },
        second: { userId: await makeUser(`${specId}-rmb`) },
      });
      assert.ok(created.ok);
      try {
        const previous = registration.rooms.get(created.room.id) as unknown as AnyRoom;
        previous.projection.state = tenant.rules.finish(
          previous.projection.state,
          tenant.colors[0]!,
          'resignation',
        );
        for (const seat of tenant.colors) {
          const token = previous.seatTokens[seat]!;
          previous.rematch.offers[seat] = {
            tokenHash: token.tokenHash,
            userId: token.userId,
            at: Date.now(),
          };
        }
        const ctx = registeredTenantRematchContext(previous.id, () => {});
        assert.ok(ctx);
        const next = await finalizeTenantRematchIfReady(tenant, ctx, previous);
        assert.ok(next);
        assert.equal(next.clients.size, 0);
        const row = await deadlineRow(next.id);
        assert.ok(row, `${specId}: the rematch has a real room_deadlines row`);
        assert.equal(row.seat_user_id, next.seatTokens[row.seat]?.userId);
        registration.clearRooms();
        const cold = await registration.getOrLoadRoom(next.id);
        assert.ok(cold, `${specId}: rematch replays cold`);
        assert.equal(cold.events?.filter((event) => event.type === 'seat-assigned').length, 2);
      } finally {
        registration.clearRooms();
      }
    }
  });

  test('accepted correspondence seats show both account names before either player connects', async () => {
    enableCorrespondenceVariantFlags();
    for (const specId of [
      ...CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
      ...CORRESPONDENCE_RESTRICTED_SPEC_IDS,
    ]) {
      const registration = correspondenceTenantForSpecId(specId);
      assert.ok(registration?.createCorrespondenceGameForSeek, `${specId} registration`);
      const first = await makeUser(`${specId}-a`);
      const second = await makeUser(`${specId}-b`);
      const created = await registration.createCorrespondenceGameForSeek({
        timeControl: { initialMs: DAY_MS, incrementMs: 0, daysPerMove: 1 },
        first: { userId: first },
        second: { userId: second },
      });
      assert.ok(created.ok, `${specId}: accept`);
      try {
        const room = registration.rooms.get(created.room.id) as unknown as AnyRoom;
        assert.equal(room.clients.size, 0, `${specId}: neither account connected`);
        for (const [color, id] of [
          [created.seats.first, first],
          [created.seats.second, second],
        ] as const) {
          const token = room.seatTokens[color];
          assert.deepEqual(
            { name: token?.userDisplayName, handle: token?.userHandle },
            { name: id.slice(5), handle: id.slice(5) },
            `${specId}/${color}: the reserved account has an identity before connecting`,
          );
        }
        const game = collectCurrentGames({ rooms: new Map() } as HttpApiContext).find(
          (game) => game.roomId === created.room.id,
        );
        // Public Fanfanqi correspondence lists like any variant (decided 2026-11-15).
        // A hidden restricted spec (Chinese checkers, #1232) is listed nowhere,
        // flag on or off, until its spec goes public.
        if (gameSpecForId(specId).publicSurface === 'hidden') {
          assert.equal(game, undefined, `${specId}: hidden spec not listed on /games`);
          continue;
        }
        assert.ok(game, `${specId}: listed on /games`);
        assert.equal(game.players.length, 2);
        for (const [color, id] of [
          [created.seats.first, first],
          [created.seats.second, second],
        ] as const) {
          const player: CurrentGamePlayer | undefined = game.players.find(
            (entry) => entry.color === color,
          );
          assert.deepEqual(
            { name: player?.name, handle: player?.handle },
            { name: id.slice(5), handle: id.slice(5) },
            `${specId}/${color}: the reserved account has a public identity`,
          );
        }
      } finally {
        registration.clearRooms();
      }
    }
  });

  test('every variant: accept indexes the deadline, a lapsed clock forfeits on a cold sweep', async () => {
    enableCorrespondenceVariantFlags();
    const specs = [
      ...CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
      ...CORRESPONDENCE_RESTRICTED_SPEC_IDS,
    ].filter((id) => id !== 'dark-chess');
    const started: Array<{ specId: string; roomId: string; secondSeat: string }> = [];

    for (const specId of specs) {
      const { tenant, firstReplyPlies = 2 } = CORRESPONDENCE_TEST_TENANTS[specId]!;
      const registration = correspondenceTenantForSpecId(specId);
      assert.ok(registration?.createCorrespondenceGameForSeek, `${specId} registration`);
      const first = await makeUser(`${specId}-a`);
      const second = await makeUser(`${specId}-b`);
      const created = await registration.createCorrespondenceGameForSeek({
        timeControl: COMPRESSED_TC,
        first: { userId: first },
        second: { userId: second },
      });
      assert.ok(created.ok, `${specId}: accept`);
      const roomId = created.room.id;

      // Seated at accept: the first mover owes a move, and the row names them.
      const seated = await deadlineRow(roomId);
      assert.ok(seated, `${specId}: a room_deadlines row once both seats are filled`);
      assert.equal(seated.seat, created.seats.first);
      assert.equal(seated.seat_user_id, first);
      assert.equal(seated.game_spec_id, specId);

      const room = registration.rooms.get(roomId) as unknown as AnyRoom;
      for (let ply = 0; ply < firstReplyPlies; ply += 1) {
        const turn =
          tenant.clockOwner?.(room.projection.state) ??
          (room.projection.state as { status: { turn: string } }).status.turn;
        const seq = await appendTenantEvent(
          tenant,
          room as never,
          {
            type: 'move-played',
            at: Date.now(),
            roomId,
            color: turn,
            move: legalMoveFor(specId, room.projection.state as never),
          } as never,
        );
        assert.notEqual(seq, -1, `${specId}: ply ${ply + 1} accepted`);
      }
      const armed = await deadlineRow(roomId);
      assert.ok(armed, `${specId}: a row while the clock runs`);
      assert.equal(armed.seat, created.seats.first, `${specId}: back to the first mover`);
      assert.equal(armed.seat_user_id, first);
      started.push({ specId, roomId, secondSeat: created.seats.second });
    }

    // Restart path: nothing in memory when the deadlines lapse.
    for (const { specId } of started) correspondenceTenantForSpecId(specId)?.clearRooms();
    await sleep(SETTLE_MS);
    await sweepOnce();

    for (const { specId, roomId, secondSeat } of started) {
      const registration = correspondenceTenantForSpecId(specId)!;
      const hydrated = (await registration.getOrLoadRoom(roomId)) as unknown as AnyRoom | null;
      assert.ok(hydrated, `${specId}: hydrates`);
      const status = hydrated.projection.state.status as {
        type: string;
        winner?: string;
        reason?: string;
      };
      assert.equal(status.type, 'finished', `${specId}: finished`);
      assert.equal(status.reason, 'timeout', `${specId}: on time`);
      assert.equal(status.winner, secondSeat, `${specId}: the waiting player wins`);
      const events = await loadRoom(roomId);
      assert.equal(events?.at(-1)?.type, 'clock-expired', `${specId}: durable timeout`);
      assert.equal(await deadlineRow(roomId), null, `${specId}: row cleared`);
      const summary = await getGameSummary(roomId);
      assert.ok(summary, `${specId}: a completed games row`);
      assert.equal(summary.termination, 'timeout', `${specId}: games row termination`);
      registration.clearRooms();
    }
  });
});

async function sweepOnce(): Promise<void> {
  // Real listDue + real registry routing; only the interval is parked.
  const sweeper = startTenantDeadlineSweeper({ intervalMs: 3_600_000 });
  try {
    await sweeper.tick();
  } finally {
    sweeper.stop();
  }
}

async function makeUser(slug: string): Promise<string> {
  const handle = slug.replace(/[^a-z0-9]/g, '').slice(0, 20);
  const id = `user-${handle}`;
  await createUser({
    id,
    email: `${handle}@example.com`,
    emailVerifiedAt: new Date(),
    handle,
    displayName: handle,
    now: new Date(),
  });
  return id;
}

async function deadlineRow(roomId: string): Promise<{
  seat: string;
  seat_user_id: string | null;
  game_spec_id: string;
  due_at: Date;
} | null> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT seat, seat_user_id, game_spec_id, due_at FROM room_deadlines WHERE room_id = $1`,
      [roomId],
    );
    return rows[0] ?? null;
  } finally {
    await client.end();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
