/**
 * #527: a dead /challenge/<id> link says what happened to the offer. Accept,
 * cancel, decline and the expiry sweep each leave one correspondence_seek_outcomes
 * row (migration 165). Only the creator and named target may see an outcome
 * without access to its variant, including legacy rows with no recoverable spec.
 */
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import {
  CORRESPONDENCE_RESTRICTED_SPEC_IDS,
  gameSpecForId,
  XIANGQI_SPEC_ID,
} from '@mistboard/game';
import {
  type AccountSession,
  createAccountSession,
  createCorrespondenceSeek,
  createUser,
  deleteExpiredCorrespondenceSeeks,
  getClosedCorrespondenceSeekSpecId,
  getCorrespondenceSeekOutcome,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, sha256, test } from './persistence-test-support.js';
import { tryHandle as tryHandleSeekRoute } from './routes/correspondence-seeks.js';
import type { HttpApiContext } from './routes/lib.js';
// Side-effect import: registers every tenant, so the accept route finds the xiangqi factory.
import './variant-tenant/register-tenants.js';

process.env.MISTBOARD_CORRESPONDENCE_ENABLED = 'true';
process.env.MISTBOARD_XIANGQI_ENABLED = 'true';

definePersistenceTests('correspondence seek outcomes', () => {
  test('migration 193 preserves legacy rows with a nullable spec and can run twice', async () => {
    const migration = readFileSync(
      new URL('../migrations/193_correspondence_seek_outcome_spec.sql', import.meta.url),
      'utf8',
    );
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'CREATE TEMP TABLE correspondence_seek_outcomes (seek_id TEXT) ON COMMIT DROP',
      );
      await client.query("INSERT INTO correspondence_seek_outcomes VALUES ('legacy')");
      await client.query('SET LOCAL search_path TO pg_temp');
      await client.query(migration);
      await client.query(migration);
      const { rows } = await client.query('SELECT * FROM correspondence_seek_outcomes');
      assert.deepEqual(rows, [{ seek_id: 'legacy', game_spec_id: null }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  // Decided 2026-11-15 (#994): casual Fanfanqi correspondence is open to every
  // account once Fanfanqi is public, so demotion is a loss of access only while
  // it is hidden. The kill switch still is.
  const ffqPublic = gameSpecForId('ffq-banqi').publicSurface !== 'hidden';
  for (const loss of ffqPublic
    ? (['flag disabled'] as const)
    : (['flag disabled', 'admin demoted'] as const)) {
    test(`a restricted seek creator can list, view and cancel after ${loss}`, async (t) => {
      const prior = process.env.MISTBOARD_FFQ_BANQI_ENABLED;
      process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'true';
      t.after(() => {
        if (prior === undefined) delete process.env.MISTBOARD_FFQ_BANQI_ENABLED;
        else process.env.MISTBOARD_FFQ_BANQI_ENABLED = prior;
      });
      const owner = await seedUser('so-owner', 'Owner');
      const other = await seedUser('so-other', 'Other');
      await getPool().query(`UPDATE users SET account_role = 'admin' WHERE id = $1`, [owner]);
      const ownerCookie = await makeSessionCookie(owner);
      const otherCookie = await makeSessionCookie(other);
      const ids = Array.from({ length: 6 }, (_, i) => `so-restricted-${i}`);
      for (const [i, id] of ids.entries()) {
        await createCorrespondenceSeek({
          id,
          creatorUserId: owner,
          gameSpecId: 'ffq-banqi',
          daysPerMove: 3,
          preferredColor: 'random',
          visibility: i % 2 === 0 ? 'public' : 'private',
          targetUserId: i === 5 ? other : null,
          expiresAt: new Date(Date.now() + 86_400_000),
        });
      }
      if (loss === 'flag disabled') process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'false';
      else await getPool().query(`UPDATE users SET account_role = 'player' WHERE id = $1`, [owner]);

      assert.deepEqual(
        await callSeekRoute('POST', '/api/correspondence/seeks', ownerCookie, {
          gameSpecId: XIANGQI_SPEC_ID,
          daysPerMove: 3,
        }),
        { status: 409, json: { error: 'seek_limit_reached', limit: 6 } },
      );
      const mine = await callSeekRoute('GET', '/api/correspondence/seeks/mine', ownerCookie);
      assert.equal(mine.status, 200);
      const views = [];
      for (const id of ids) {
        const view = await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, ownerCookie);
        views.push({ status: view.status, isMine: view.json.isMine });
        assert.deepEqual(
          await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, otherCookie),
          { status: 404, json: { error: 'seek_not_found' } },
        );
      }
      for (const id of ids) {
        assert.equal(
          (await callSeekRoute('DELETE', `/api/correspondence/seeks/${id}`, otherCookie)).status,
          404,
        );
        assert.equal(
          (await callSeekRoute('DELETE', `/api/correspondence/seeks/${id}`, ownerCookie)).status,
          200,
        );
      }
      assert.equal(
        (
          await callSeekRoute('POST', '/api/correspondence/seeks', ownerCookie, {
            gameSpecId: XIANGQI_SPEC_ID,
            daysPerMove: 3,
          })
        ).status,
        201,
      );
      assert.deepEqual(
        { outgoing: (mine.json.seeks as { id: string }[]).map((s) => s.id).sort(), views },
        { outgoing: ids, views: ids.map(() => ({ status: 200, isMine: true })) },
      );
    });
  }

  // TK launched: its public seek metadata follows the other public variants.
  // The kill switch still blocks creation/acceptance, not public outcome reads.
  // Each restricted spec's door. Fanfanqi admits an admin once its flag is on;
  // Chinese checkers (#1232) admits every signed-in account once its flag is on,
  // so opening the owner's door opens the stranger's too. Go (#1231) admits an
  // admin with its flag off and every account with it on (go-access.ts).
  const restrictedDoors: Record<string, { flag: string; flagAdmitsEveryAccount: boolean }> = {
    'ffq-banqi': { flag: 'MISTBOARD_FFQ_BANQI_ENABLED', flagAdmitsEveryAccount: false },
    'chinese-checkers': {
      flag: 'MISTBOARD_CHINESE_CHECKERS_ENABLED',
      flagAdmitsEveryAccount: true,
    },
    go: { flag: 'MISTBOARD_GO_ENABLED', flagAdmitsEveryAccount: true },
  };
  for (const gameSpecId of CORRESPONDENCE_RESTRICTED_SPEC_IDS) {
    test(`${gameSpecId}: inaccessible seeks return identical responses in every state`, async (t) => {
      const door = restrictedDoors[gameSpecId];
      assert.ok(door, `${gameSpecId}: name its flag in restrictedDoors`);
      for (const name of [
        'MISTBOARD_THREE_KINGDOMS_BANQI_ENABLED',
        ...Object.values(restrictedDoors).map((entry) => entry.flag),
      ]) {
        const prior = process.env[name];
        process.env[name] = 'false';
        t.after(() => {
          if (prior === undefined) delete process.env[name];
          else process.env[name] = prior;
        });
      }
      const owner = await seedUser('so-hidden-owner', 'Owner');
      const viewer = await seedUser('so-hidden-viewer', 'Viewer');
      const target = await seedUser('so-hidden-target', 'Target');
      const ownerCookie = await makeSessionCookie(owner);
      const viewerCookie = await makeSessionCookie(viewer);
      const targetCookie = await makeSessionCookie(target);
      const responses = [];
      for (const state of ['open', 'cancelled', 'declined', 'expired'] as const) {
        const id = `so-hidden-${state}`;
        await createCorrespondenceSeek({
          id,
          creatorUserId: owner,
          gameSpecId,
          daysPerMove: 3,
          preferredColor: 'random',
          targetUserId: state === 'declined' ? target : null,
          visibility: state === 'declined' ? 'private' : 'public',
          expiresAt: new Date(Date.now() + 86_400_000),
        });
        if (state === 'cancelled') {
          assert.equal(
            (await callSeekRoute('DELETE', `/api/correspondence/seeks/${id}`, ownerCookie)).status,
            200,
          );
        } else if (state === 'declined') {
          assert.equal(
            (await callSeekRoute('POST', `/api/correspondence/seeks/${id}/decline`, targetCookie))
              .status,
            200,
          );
        } else if (state === 'expired') {
          // Node's clock, not Postgres now(): the sweep compares against new Date(),
          // and the database container's clock can run a few ms ahead.
          await getPool().query(`UPDATE correspondence_seeks SET expires_at = $2 WHERE id = $1`, [
            id,
            new Date(Date.now() - 1_000),
          ]);
          assert.equal(await deleteExpiredCorrespondenceSeeks(), 1);
        }
        responses.push(await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, viewerCookie));
        if (state !== 'open') {
          assert.equal((await getCorrespondenceSeekOutcome(id))?.gameSpecId, gameSpecId);
          const reason = state === 'cancelled' ? 'withdrawn' : state;
          assert.deepEqual(
            await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, ownerCookie),
            { status: 410, json: { error: 'seek_gone', reason } },
          );
          if (state === 'declined') {
            assert.deepEqual(
              await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, targetCookie),
              { status: 410, json: { error: 'seek_gone', reason } },
            );
          }
        }
      }
      await getPool().query(`UPDATE users SET account_role = 'admin' WHERE id = $1`, [owner]);
      process.env[door.flag] = 'true';
      const expiredView = { status: 410, json: { error: 'seek_gone', reason: 'expired' } };
      assert.equal(await getClosedCorrespondenceSeekSpecId('so-hidden-expired'), gameSpecId);
      assert.deepEqual(
        await callSeekRoute('GET', '/api/correspondence/seeks/so-hidden-expired', ownerCookie),
        expiredView,
      );
      // Also cover the pre-outcome expiry-notice fallback.
      await getPool().query(`DELETE FROM correspondence_seek_outcomes WHERE seek_id = $1`, [
        'so-hidden-expired',
      ]);
      responses.push(
        await callSeekRoute('GET', '/api/correspondence/seeks/so-hidden-expired', viewerCookie),
      );
      assert.deepEqual(
        await callSeekRoute('GET', '/api/correspondence/seeks/so-hidden-expired', ownerCookie),
        expiredView,
      );
      // With the kill switch on and the variant public, a stranger reads the
      // expiry notice like any public seek's (as Three Kingdoms does); so does
      // one whose flag alone admits every account.
      const strangerAdmitted =
        gameSpecForId(gameSpecId).publicSurface !== 'hidden' || door.flagAdmitsEveryAccount;
      assert.deepEqual(
        responses,
        Array.from({ length: 5 }, (_, i) =>
          i === 4 && strangerAdmitted
            ? expiredView
            : { status: 404, json: { error: 'seek_not_found' } },
        ),
      );
    });
  }

  test('a taken public seek tells anyone who took it and links the game', async () => {
    const ann = await seedUser('so-ann', 'Ann');
    const bo = await seedUser('so-bo', 'Bo');
    const cy = await seedUser('so-cy', 'Cy');
    const [annCookie, boCookie, cyCookie] = await Promise.all(
      [ann, bo, cy].map((id) => makeSessionCookie(id)),
    );
    const posted = await callSeekRoute('POST', '/api/correspondence/seeks', annCookie, {
      gameSpecId: XIANGQI_SPEC_ID,
      daysPerMove: 3,
      preferredColor: 'first',
    });
    assert.equal(posted.status, 201);
    const seekId = (posted.json.seek as { id: string }).id;

    const accepted = await callSeekRoute(
      'POST',
      `/api/correspondence/seeks/${seekId}/accept`,
      boCookie,
    );
    assert.equal(accepted.status, 201);
    const roomId = accepted.json.roomId as string;

    const outcome = await getCorrespondenceSeekOutcome(seekId);
    assert.equal(outcome?.outcome, 'taken');
    assert.equal(outcome?.gameSpecId, XIANGQI_SPEC_ID);
    assert.equal(outcome?.roomId, roomId);
    assert.equal(outcome?.accepterUserId, bo);

    const stranger = await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cyCookie);
    assert.equal(stranger.status, 410);
    assert.deepEqual(stranger.json, {
      error: 'seek_gone',
      reason: 'taken',
      roomId,
      accepterName: 'Bo',
      youPlay: false,
    });
    const creator = await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, annCookie);
    assert.equal(creator.status, 410);
    assert.equal(creator.json.youPlay, true);

    // Stored outcome metadata takes precedence over the accepted room's spec.
    await getPool().query(
      `UPDATE correspondence_seek_outcomes SET game_spec_id = 'ffq-banqi' WHERE seek_id = $1`,
      [seekId],
    );
    assert.deepEqual(await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cyCookie), {
      status: 404,
      json: { error: 'seek_not_found' },
    });
    // Pre-193 outcomes can still recover the spec from the room prefix.
    await getPool().query(
      `UPDATE correspondence_seek_outcomes SET game_spec_id = NULL WHERE seek_id = $1`,
      [seekId],
    );
    assert.deepEqual(
      await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cyCookie),
      stranger,
    );

    // A legacy room id has no tenant prefix; its stored game still identifies
    // the spec. Removing that metadata must fail closed rather than guess.
    const legacyRoomId = 'so-legacy-room';
    await getPool().query(
      `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at)
       VALUES ($1, $2, 'red-wins', 'resignation', 2, now(), now())`,
      [legacyRoomId, XIANGQI_SPEC_ID],
    );
    await getPool().query(
      `UPDATE correspondence_seek_outcomes SET room_id = $2 WHERE seek_id = $1`,
      [seekId, legacyRoomId],
    );
    assert.equal(await getClosedCorrespondenceSeekSpecId(seekId), XIANGQI_SPEC_ID);
    assert.deepEqual(await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cyCookie), {
      ...stranger,
      json: {
        ...stranger.json,
        roomId: legacyRoomId,
        gameStatus: 'finished',
        gameSpecId: XIANGQI_SPEC_ID,
      },
    });
    // Aborted games report gameStatus='aborted' without a review spec.
    await getPool().query(
      `UPDATE games SET status = 'aborted', result = NULL, termination = 'abandoned' WHERE room_id = $1`,
      [legacyRoomId],
    );
    assert.deepEqual(await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cyCookie), {
      ...stranger,
      json: { ...stranger.json, roomId: legacyRoomId, gameStatus: 'aborted' },
    });
    await getPool().query(`DELETE FROM games WHERE room_id = $1`, [legacyRoomId]);
    assert.deepEqual(await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cyCookie), {
      status: 404,
      json: { error: 'seek_not_found' },
    });
    assert.deepEqual(await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, boCookie), {
      status: 404,
      json: { error: 'seek_not_found' },
    });
    assert.equal(
      (await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, annCookie)).status,
      410,
    );
  });

  test('a withdrawn public xiangqi seek shows its landing to creator and stranger', async () => {
    const dee = await seedUser('so-dee', 'Dee');
    const eli = await seedUser('so-eli', 'Eli');
    const deeCookie = await makeSessionCookie(dee);
    const eliCookie = await makeSessionCookie(eli);
    const posted = await callSeekRoute('POST', '/api/correspondence/seeks', deeCookie, {
      gameSpecId: XIANGQI_SPEC_ID,
      daysPerMove: 7,
    });
    const seekId = (posted.json.seek as { id: string }).id;

    // Someone else's cancel removes nothing and records nothing.
    const notMine = await callSeekRoute('DELETE', `/api/correspondence/seeks/${seekId}`, eliCookie);
    assert.equal(notMine.status, 404);
    assert.equal(await getCorrespondenceSeekOutcome(seekId), null);

    const cancelled = await callSeekRoute(
      'DELETE',
      `/api/correspondence/seeks/${seekId}`,
      deeCookie,
    );
    assert.equal(cancelled.status, 200);
    assert.equal((await getCorrespondenceSeekOutcome(seekId))?.gameSpecId, XIANGQI_SPEC_ID);
    for (const cookie of [deeCookie, eliCookie]) {
      const view = await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cookie);
      assert.deepEqual(view, { status: 410, json: { error: 'seek_gone', reason: 'withdrawn' } });
    }

    const unknown = await callSeekRoute('GET', '/api/correspondence/seeks/seek_nope', eliCookie);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error, 'seek_not_found');
  });

  test('withdrawn private xiangqi challenges show their landing only to creator and target', async () => {
    const owner = await seedUser('so-cancel-owner', 'Owner');
    const target = await seedUser('so-cancel-target', 'Target');
    const stranger = await seedUser('so-cancel-stranger', 'Stranger');
    const [ownerCookie, targetCookie, strangerCookie] = await Promise.all(
      [owner, target, stranger].map(makeSessionCookie),
    );
    for (const targetUserId of [null, target]) {
      const id = `so-cancel-${targetUserId ?? 'link'}`;
      await createCorrespondenceSeek({
        id,
        creatorUserId: owner,
        gameSpecId: XIANGQI_SPEC_ID,
        daysPerMove: 3,
        preferredColor: 'random',
        targetUserId,
        visibility: 'private',
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      assert.equal(
        (await callSeekRoute('DELETE', `/api/correspondence/seeks/${id}`, ownerCookie)).status,
        200,
      );
      for (const cookie of [ownerCookie, ...(targetUserId ? [targetCookie] : [])]) {
        assert.deepEqual(await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, cookie), {
          status: 410,
          json: { error: 'seek_gone', reason: 'withdrawn' },
        });
      }
      assert.deepEqual(
        await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, strangerCookie),
        {
          status: 404,
          json: { error: 'seek_not_found' },
        },
      );
    }
  });

  test('legacy null-spec outcomes show only to creator and named target', async () => {
    const owner = await seedUser('so-legacy-owner', 'Owner');
    const target = await seedUser('so-legacy-target', 'Target');
    const stranger = await seedUser('so-legacy-stranger', 'Stranger');
    const [ownerCookie, targetCookie, strangerCookie] = await Promise.all(
      [owner, target, stranger].map(makeSessionCookie),
    );
    for (const targetUserId of [null, target]) {
      const id = `so-legacy-${targetUserId ?? 'board'}`;
      await getPool().query(
        `INSERT INTO correspondence_seek_outcomes
          (seek_id, outcome, creator_user_id, target_user_id, visibility)
         VALUES ($1, 'cancelled', $2, $3, 'public')`,
        [id, owner, targetUserId],
      );
      assert.equal((await getCorrespondenceSeekOutcome(id))?.gameSpecId, null);
      assert.equal(await getClosedCorrespondenceSeekSpecId(id), null);
      for (const cookie of [ownerCookie, ...(targetUserId ? [targetCookie] : [])]) {
        assert.deepEqual(await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, cookie), {
          status: 410,
          json: { error: 'seek_gone', reason: 'withdrawn' },
        });
      }
      assert.deepEqual(
        await callSeekRoute('GET', `/api/correspondence/seeks/${id}`, strangerCookie),
        {
          status: 404,
          json: { error: 'seek_not_found' },
        },
      );
    }
  });

  test('a declined xiangqi challenge shows its landing to creator and target', async () => {
    const fox = await seedUser('so-fox', 'Fox');
    const gil = await seedUser('so-gil', 'Gil');
    const hal = await seedUser('so-hal', 'Hal');
    const [foxCookie, gilCookie, halCookie] = await Promise.all(
      [fox, gil, hal].map((id) => makeSessionCookie(id)),
    );
    const posted = await callSeekRoute('POST', '/api/correspondence/seeks', foxCookie, {
      gameSpecId: XIANGQI_SPEC_ID,
      daysPerMove: 3,
      targetHandle: 'so-gil',
    });
    assert.equal(posted.status, 201);
    const seekId = (posted.json.seek as { id: string }).id;

    const declined = await callSeekRoute(
      'POST',
      `/api/correspondence/seeks/${seekId}/decline`,
      gilCookie,
    );
    assert.equal(declined.status, 200);
    assert.equal((await getCorrespondenceSeekOutcome(seekId))?.outcome, 'declined');
    assert.equal((await getCorrespondenceSeekOutcome(seekId))?.gameSpecId, XIANGQI_SPEC_ID);

    for (const cookie of [foxCookie, gilCookie]) {
      const view = await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, cookie);
      assert.deepEqual(view, { status: 410, json: { error: 'seek_gone', reason: 'declined' } });
    }
    const stranger = await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, halCookie);
    assert.equal(stranger.status, 404);
    assert.deepEqual(stranger.json, { error: 'seek_not_found' });
  });

  test('a taken link challenge is told to its players, never to another link holder', async () => {
    const ida = await seedUser('so-ida', 'Ida');
    const jay = await seedUser('so-jay', 'Jay');
    const kit = await seedUser('so-kit', 'Kit');
    const [idaCookie, jayCookie, kitCookie] = await Promise.all(
      [ida, jay, kit].map((id) => makeSessionCookie(id)),
    );
    const posted = await callSeekRoute('POST', '/api/correspondence/seeks', idaCookie, {
      gameSpecId: XIANGQI_SPEC_ID,
      daysPerMove: 1,
      visibility: 'private',
    });
    const seekId = (posted.json.seek as { id: string }).id;
    const accepted = await callSeekRoute(
      'POST',
      `/api/correspondence/seeks/${seekId}/accept`,
      jayCookie,
    );
    assert.equal(accepted.status, 201);

    const accepter = await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, jayCookie);
    assert.equal(accepter.status, 410);
    assert.equal(accepter.json.roomId, accepted.json.roomId);
    assert.equal(accepter.json.youPlay, true);
    const other = await callSeekRoute('GET', `/api/correspondence/seeks/${seekId}`, kitCookie);
    assert.equal(other.status, 404);
  });

  test('the sweep records expiry for every lapsed seek; old public notices still read', async () => {
    const lou = await seedUser('so-lou', 'Lou');
    const mo = await seedUser('so-mo', 'Mo');
    const ned = await seedUser('so-ned', 'Ned');
    const [louCookie, moCookie, nedCookie] = await Promise.all(
      [lou, mo, ned].map((id) => makeSessionCookie(id)),
    );
    const past = new Date(Date.now() - 60_000);
    await createCorrespondenceSeek({
      id: 'so-board',
      creatorUserId: lou,
      gameSpecId: XIANGQI_SPEC_ID,
      daysPerMove: 3,
      preferredColor: 'random',
      targetUserId: null,
      visibility: 'public',
      expiresAt: null,
    });
    await getPool().query(
      `UPDATE correspondence_seeks SET created_at = now() - interval '15 days' WHERE id = $1`,
      ['so-board'],
    );
    await createCorrespondenceSeek({
      id: 'so-direct',
      creatorUserId: lou,
      gameSpecId: XIANGQI_SPEC_ID,
      daysPerMove: 3,
      preferredColor: 'random',
      targetUserId: mo,
      visibility: 'private',
      expiresAt: past,
    });
    assert.equal(await deleteExpiredCorrespondenceSeeks(new Date()), 2);
    for (const id of ['so-board', 'so-direct']) {
      assert.equal((await getCorrespondenceSeekOutcome(id))?.gameSpecId, XIANGQI_SPEC_ID);
    }

    const board = await callSeekRoute('GET', '/api/correspondence/seeks/so-board', nedCookie);
    assert.equal(board.status, 410);
    assert.equal(board.json.reason, 'expired');
    const target = await callSeekRoute('GET', '/api/correspondence/seeks/so-direct', moCookie);
    assert.deepEqual(target, { status: 410, json: { error: 'seek_gone', reason: 'expired' } });
    const creator = await callSeekRoute('GET', '/api/correspondence/seeks/so-direct', louCookie);
    assert.deepEqual(creator, { status: 410, json: { error: 'seek_gone', reason: 'expired' } });
    const stranger = await callSeekRoute('GET', '/api/correspondence/seeks/so-direct', nedCookie);
    assert.equal(stranger.status, 404);

    // A public seek swept before migration 165 has only its 161 notice.
    await getPool().query('DELETE FROM correspondence_seek_outcomes WHERE seek_id = $1', [
      'so-board',
    ]);
    const legacy = await callSeekRoute('GET', '/api/correspondence/seeks/so-board', nedCookie);
    assert.equal(legacy.status, 410);
    assert.deepEqual(legacy.json, { error: 'seek_gone', reason: 'expired' });
  });
});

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

async function callSeekRoute(
  method: string,
  path: string,
  cookie: string,
  body?: Record<string, unknown>,
): Promise<{ status: number | null; json: Record<string, unknown> }> {
  const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    method,
    headers: { cookie },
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
  const handled = await tryHandleSeekRoute(
    notDraining,
    request,
    capture as unknown as ServerResponse,
    path,
  );
  assert.equal(handled, true, `${method} ${path} should be claimed`);
  return { status: capture.status, json: JSON.parse(capture.body || '{}') };
}
