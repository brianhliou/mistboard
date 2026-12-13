/**
 * Play the host & standing host seeks, end to end against Postgres:
 * - POST /api/correspondence/host starts a real casual 3-day game with the host.
 * - Caps: 1 active game per (player, gameSpecId) and 2 per player against the
 *   host, up to 30 total.
 * - countHostCorrespondenceGames reports total, withPlayer, and activeSpecsWithPlayer.
 * - GET /api/correspondence/seeks pins standing host seeks before user seeks,
 *   filtering out active specs per player and marking isMine for the host.
 * - POST /api/correspondence/seeks/host-standing:<specId>/accept starts a real game.
 * - GET /api/correspondence/seeks/host-standing:<specId> serves preview (401) and view (200).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { BANQI_SPEC_ID, JIEQI_SPEC_ID, XIANGQI_SPEC_ID } from '@mistboard/game';
import {
  type AccountSession,
  countHostCorrespondenceGames,
  countOpenSeeksForUser,
  createAccountSession,
  createUser,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, sha256, test } from './persistence-test-support.js';
import {
  HOST_PATH,
  HOST_STANDING_SEEK_SPECS,
  hostStandingSeekId,
  tryHandle as tryHandleHostRoute,
} from './routes/correspondence-host.js';
import { tryHandle as tryHandleSeekRoute } from './routes/correspondence-seeks.js';
import type { HttpApiContext } from './routes/lib.js';
// Side-effect import: registers every tenant, so the accept route finds the factories.
import './variant-tenant/register-tenants.js';

process.env.MISTBOARD_CORRESPONDENCE_ENABLED = 'true';
process.env.MISTBOARD_XIANGQI_ENABLED = 'true';
process.env.MISTBOARD_JIEQI_ENABLED = 'true';
process.env.MISTBOARD_BANQI_ENABLED = 'true';
process.env.MISTBOARD_CORRESPONDENCE_HOST_HANDLE = '@ch-host';

definePersistenceTests('correspondence host', () => {
  test('per-variant cap, standing host seeks ordering/filtering, accept and challenge view', async () => {
    const host = await seedUser('ch-host', 'Host');
    const ann = await seedUser('ch-ann', 'Ann');
    const bo = await seedUser('ch-bo', 'Bo');
    const [hostCookie, annCookie, boCookie] = await Promise.all(
      [host, ann, bo].map((id) => makeSessionCookie(id)),
    );

    const guestInfo = await callHostRoute('GET', '');
    assert.equal(guestInfo.status, 200);
    assert.equal(guestInfo.json.signedIn, false);
    assert.deepEqual(guestInfo.json.host, { handle: 'ch-host', displayName: 'Host' });
    assert.ok((guestInfo.json.gameSpecIds as string[]).includes(XIANGQI_SPEC_ID));
    assert.equal((await callHostRoute('POST', '', { gameSpecId: XIANGQI_SPEC_ID })).status, 401);
    assert.equal(
      (await callHostRoute('POST', hostCookie, { gameSpecId: XIANGQI_SPEC_ID })).status,
      400,
    );

    // Ann starts a Xiangqi game against the host.
    const started = await callHostRoute('POST', annCookie, {
      gameSpecId: XIANGQI_SPEC_ID,
      side: 'first',
    });
    assert.equal(started.status, 201, JSON.stringify(started.json));
    assert.equal(started.json.rated, false);
    assert.equal(started.json.daysPerMove, 3);
    const roomId = started.json.roomId as string;

    const { rows: seats } = await getPool().query<{ user_id: string; seat: string }>(
      `SELECT user_id, seat FROM room_seat_tokens WHERE room_id = $1 AND revoked_at IS NULL
       ORDER BY seat`,
      [roomId],
    );
    const seatOf = new Map(seats.map((row) => [row.user_id, row.seat]));
    assert.equal(seats.length, 2);
    assert.ok(seatOf.has(host) && seatOf.has(ann));
    // Ann asked to move first; xiangqi's first mover is red.
    assert.equal(seatOf.get(ann), 'red');
    assert.equal(seatOf.get(host), 'black');

    // The challenge seek was consumed by the accept, not left on the host's list.
    assert.equal(await countOpenSeeksForUser(host), 0);
    assert.deepEqual(await countHostCorrespondenceGames(host, ann), {
      total: 1,
      withPlayer: 1,
      activeSpecsWithPlayer: [XIANGQI_SPEC_ID],
    });
    assert.deepEqual(await countHostCorrespondenceGames(host, bo), {
      total: 1,
      withPlayer: 0,
      activeSpecsWithPlayer: [],
    });
    assert.deepEqual(await countHostCorrespondenceGames(host, null), {
      total: 1,
      withPlayer: 0,
      activeSpecsWithPlayer: [],
    });

    const annInfo = await callHostRoute('GET', annCookie);
    assert.equal(annInfo.json.activeWithYou, 1);
    assert.deepEqual(annInfo.json.activeSpecsWithYou, [XIANGQI_SPEC_ID]);
    assert.equal(annInfo.json.canPlay, true);

    // A second Xiangqi game against the host is refused by the per-variant cap.
    const dupXiangqi = await callHostRoute('POST', annCookie, { gameSpecId: XIANGQI_SPEC_ID });
    assert.equal(dupXiangqi.status, 409);
    assert.equal(dupXiangqi.json.error, 'host_spec_active');
    assert.equal(dupXiangqi.json.gameSpecId, XIANGQI_SPEC_ID);

    // Ann still owes her first move in Xiangqi before starting Jieqi (#1131).
    const owed = await callHostRoute('POST', annCookie, { gameSpecId: JIEQI_SPEC_ID });
    assert.equal(owed.status, 409);
    assert.equal(owed.json.error, 'first_move_owed');
    await passTurnToHost(ann, host);

    // Once she moves, she can start Jieqi beside Xiangqi.
    const second = await callHostRoute('POST', annCookie, { gameSpecId: JIEQI_SPEC_ID });
    assert.equal(second.status, 201, JSON.stringify(second.json));
    await passTurnToHost(ann, host);
    // A third game in a free variant is refused by the per-player cap of two.
    const third = await callHostRoute('POST', annCookie, { gameSpecId: BANQI_SPEC_ID });
    assert.equal(third.status, 409, JSON.stringify(third.json));
    assert.deepEqual(third.json, { error: 'player_limit_reached', limit: 2 });

    assert.deepEqual(await countHostCorrespondenceGames(host, ann), {
      total: 2,
      withPlayer: 2,
      activeSpecsWithPlayer: [JIEQI_SPEC_ID, XIANGQI_SPEC_ID],
    });

    // Bo posts a normal public seek; standing host seeks are pinned FIRST, user seeks AFTER.
    const postedSeek = await callSeekRoute('POST', '/api/correspondence/seeks', boCookie, {
      gameSpecId: XIANGQI_SPEC_ID,
      daysPerMove: 3,
      preferredColor: 'random',
    });
    assert.equal(postedSeek.status, 201, JSON.stringify(postedSeek.json));
    const userSeekId = (postedSeek.json.seek as { id: string }).id;

    // Guest sees the curated standing host seeks first, in the spotlight's
    // order (those this test's launch gates admit), then Bo's seek. Banqi is
    // not in the spotlight, though the host card offers it.
    const guestBoard = await callSeekRoute('GET', '/api/correspondence/seeks', '');
    assert.equal(guestBoard.status, 200);
    const guestSeeks = guestBoard.json.seeks as Array<Record<string, unknown>>;
    const standingCount = guestSeeks.filter((s) => s.isHostStanding === true).length;
    const guestStanding = guestSeeks.slice(0, standingCount);
    assert.ok(guestStanding.every((s) => s.isHostStanding === true && s.isMine === false));
    const standingSpecs = guestStanding.map((s) => s.gameSpecId);
    assert.deepEqual(
      standingSpecs,
      HOST_STANDING_SEEK_SPECS.filter((id) => standingSpecs.includes(id)),
    );
    assert.deepEqual(standingSpecs.slice(0, 2), [XIANGQI_SPEC_ID, JIEQI_SPEC_ID]);
    assert.ok(!standingSpecs.includes(BANQI_SPEC_ID));
    assert.deepEqual(
      guestStanding.map((s) => s.id),
      standingSpecs.map((id) => hostStandingSeekId(id as typeof XIANGQI_SPEC_ID)),
    );
    // The standing seeks name the host's account like any player's
    // (display name, else handle).
    assert.ok(guestStanding.every((s) => s.creatorName === 'Host'));
    assert.equal(guestSeeks[standingCount]?.id, userSeekId);
    assert.equal(guestSeeks[standingCount]?.isHostStanding, undefined);
    assert.equal(guestSeeks.length, standingCount + 1);

    // Ann is at the per-player cap: every standing host seek stays listed for her,
    // greyed with the player limit.
    const annBoard = await callSeekRoute('GET', '/api/correspondence/seeks', annCookie);
    assert.equal(annBoard.status, 200);
    const annStanding = (annBoard.json.seeks as Array<Record<string, unknown>>).filter(
      (s) => s.isHostStanding === true,
    );
    assert.deepEqual(
      annStanding.map((s) => s.gameSpecId),
      standingSpecs,
    );
    assert.ok(annStanding.every((s) => s.unavailableReason === 'player_limit_reached'));
    // Nobody else's board carries a reason.
    assert.ok(guestStanding.every((s) => s.unavailableReason === undefined));
    const annView = await callSeekRoute(
      'GET',
      `/api/correspondence/seeks/${encodeURIComponent(hostStandingSeekId(JIEQI_SPEC_ID))}`,
      annCookie,
    );
    assert.equal(annView.json.canAccept, false);
    assert.equal(annView.json.challengerName, 'Host');

    // Host himself sees his own standing seeks with isMine: true and isHostStanding: true.
    const hostBoard = await callSeekRoute('GET', '/api/correspondence/seeks', hostCookie);
    assert.equal(hostBoard.status, 200);
    const hostStanding = (hostBoard.json.seeks as Array<Record<string, unknown>>).filter(
      (s) => s.isHostStanding === true,
    );
    assert.ok(hostStanding.length >= 2);
    assert.ok(hostStanding.every((s) => s.isMine === true));

    // Signed-out GET /api/correspondence/seeks/host-standing:jieqi returns 401 with preview.
    const anonView = await callSeekRoute(
      'GET',
      `/api/correspondence/seeks/${encodeURIComponent(hostStandingSeekId(JIEQI_SPEC_ID))}`,
      '',
    );
    assert.equal(anonView.status, 401);
    assert.equal(anonView.json.error, 'not_signed_in');
    assert.equal((anonView.json.preview as { gameSpecId?: string })?.gameSpecId, JIEQI_SPEC_ID);

    // Bo accepts the standing Jieqi seek via POST /api/correspondence/seeks/:id/accept.
    const boAccept = await callSeekRoute(
      'POST',
      `/api/correspondence/seeks/${encodeURIComponent(hostStandingSeekId(JIEQI_SPEC_ID))}/accept`,
      boCookie,
    );
    assert.equal(boAccept.status, 201, JSON.stringify(boAccept.json));
    assert.equal(boAccept.json.gameSpecId, JIEQI_SPEC_ID);
    assert.equal(typeof boAccept.json.roomId, 'string');
    assert.equal(typeof boAccept.json.url, 'string');
    assert.deepEqual(await countHostCorrespondenceGames(host, bo), {
      total: 3,
      withPlayer: 1,
      activeSpecsWithPlayer: [JIEQI_SPEC_ID],
    });

    // Bo's challenge view for Jieqi now shows canAccept: false, hostSpecActive: true.
    const boView = await callSeekRoute(
      'GET',
      `/api/correspondence/seeks/${encodeURIComponent(hostStandingSeekId(JIEQI_SPEC_ID))}`,
      boCookie,
    );
    assert.equal(boView.status, 200);
    assert.equal(boView.json.canAccept, false);
    assert.equal(boView.json.hostSpecActive, true);
    assert.equal(boView.json.isHostStanding, true);

    // Bo's board keeps the Jieqi standing seek, greyed with host_spec_active.
    const boBoard = await callSeekRoute('GET', '/api/correspondence/seeks', boCookie);
    const boStanding = (boBoard.json.seeks as Array<Record<string, unknown>>).filter(
      (s) => s.isHostStanding === true,
    );
    assert.deepEqual(
      boStanding.map((s) => s.gameSpecId),
      standingSpecs,
    );
    assert.deepEqual(
      boStanding
        .filter((s) => s.unavailableReason !== undefined)
        .map((s) => [s.gameSpecId, s.unavailableReason]),
      [[JIEQI_SPEC_ID, 'host_spec_active']],
    );

    // Host's challenge view has isMine: true and canAccept: false.
    const hostView = await callSeekRoute(
      'GET',
      `/api/correspondence/seeks/${encodeURIComponent(hostStandingSeekId(JIEQI_SPEC_ID))}`,
      hostCookie,
    );
    assert.equal(hostView.status, 200);
    assert.equal(hostView.json.isMine, true);
    assert.equal(hostView.json.canAccept, false);

    // Bo accepting the same standing Jieqi seek a second time gets 409 host_spec_active.
    await passTurnToHost(bo, host);
    const boDup = await callSeekRoute(
      'POST',
      `/api/correspondence/seeks/${encodeURIComponent(hostStandingSeekId(JIEQI_SPEC_ID))}/accept`,
      boCookie,
    );
    assert.equal(boDup.status, 409);
    assert.equal(boDup.json.error, 'host_spec_active');
    assert.equal(boDup.json.gameSpecId, JIEQI_SPEC_ID);
  });
});

// Stands in for the player's move: the deadline index now waits on the host.
async function passTurnToHost(player: string, host: string): Promise<void> {
  await getPool().query(
    `UPDATE room_deadlines rd SET seat_user_id = $2, seat = host.seat
     FROM room_seat_tokens host
     WHERE rd.seat_user_id = $1 AND host.room_id = rd.room_id AND host.user_id = $2
       AND host.revoked_at IS NULL`,
    [player, host],
  );
}

async function seedUser(handle: string, displayName: string): Promise<string> {
  const id = `user-${handle}`;
  await createUser({
    id,
    email: `${handle}@example.com`,
    emailVerifiedAt: new Date(),
    handle,
    displayName,
    now: new Date(),
  });
  return id;
}

async function makeSessionCookie(userId: string): Promise<string> {
  const sessionId = `sess_${userId}`;
  const token = `tok_${userId}`;
  const session: AccountSession = {
    id: sessionId,
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  };
  await createAccountSession(session);
  return `mistboard_session=${sessionId}.${token}`;
}

const notDraining = {
  refusesCreate: () => false,
  drainDeadlineMs: () => null,
} as unknown as HttpApiContext;

async function callRoute(
  handler: typeof tryHandleHostRoute,
  method: string,
  pathname: string,
  cookie: string,
  body?: Record<string, unknown>,
): Promise<{ status: number | null; json: Record<string, unknown> }> {
  const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    method,
    headers: cookie ? { cookie } : {},
    // A started game's analytics event reads the visitor's address.
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as IncomingMessage;
  const capture = {
    body: '',
    status: null as number | null,
    writeHead(status: number) {
      capture.status = status;
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  const handled = await handler(
    notDraining,
    request,
    capture as unknown as ServerResponse,
    pathname,
  );
  assert.equal(handled, true);
  return { status: capture.status, json: JSON.parse(capture.body || '{}') };
}

function callHostRoute(
  method: string,
  cookie: string,
  body?: Record<string, unknown>,
): Promise<{ status: number | null; json: Record<string, unknown> }> {
  return callRoute(tryHandleHostRoute, method, HOST_PATH, cookie, body);
}

function callSeekRoute(
  method: string,
  pathname: string,
  cookie: string,
  body?: Record<string, unknown>,
): Promise<{ status: number | null; json: Record<string, unknown> }> {
  return callRoute(tryHandleSeekRoute, method, pathname, cookie, body);
}
