// Migration 225 (2026-12-08): the site owner's active account becomes
// @brianhliou and signs in with his own address; the dormant account becomes
// @brianhliou-test, a stats-excluded test account on the test address. These
// run the migration file itself against the test database, with the two
// accounts under their production ids and addresses.
import { readFileSync } from 'node:fs';
import {
  createUser,
  findUserByEmail,
  findUserByHandle,
  findUserByHandleOrReservation,
  getPublicSiteStats,
  getSiteGameTotals,
  getUserProfileByHandle,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

const MIGRATION = readFileSync(
  new URL('../migrations/225_consolidate_brian_accounts.sql', import.meta.url),
  'utf8',
);
const MIGRATION_239 = readFileSync(
  new URL('../migrations/239_host_account_name_is_handle.sql', import.meta.url),
  'utf8',
);
const ACTIVE_ID = 'user_106669be-0010-41a1-8621-6729e58dbcf0';
const DORMANT_ID = 'user_b79a0321-1318-478a-9443-0ce79196da64';
const OWNER_EMAIL = 'brianhliou@gmail.com';
const TEST_EMAIL = 'test1@mistboard.com';
const NOW = new Date('2026-12-08T12:00:00.000Z');
const ACTIVE_VERIFIED = new Date('2026-05-01T00:00:00.000Z');
const DORMANT_VERIFIED = new Date('2026-04-01T00:00:00.000Z');

async function seedBothAccounts(dormantEmail = OWNER_EMAIL): Promise<void> {
  await createUser({
    id: DORMANT_ID,
    email: dormantEmail,
    emailVerifiedAt: DORMANT_VERIFIED,
    handle: 'brianhliou',
    displayName: 'brianhliou',
    now: NOW,
  });
  await createUser({
    id: ACTIVE_ID,
    email: TEST_EMAIL,
    emailVerifiedAt: ACTIVE_VERIFIED,
    handle: 'brianhliou-dev',
    displayName: 'brianhliou-dev',
    accountRole: 'admin',
    now: NOW,
  });
  await getPool().query(`UPDATE users SET stats_excluded_at = $2 WHERE id = $1`, [ACTIVE_ID, NOW]);
  await getPool().query(
    `INSERT INTO studies (id, owner_id, name, visibility)
     VALUES ('st-dormant-1', $1, 'Helpmates in xiangqi', 'public'),
            ('st-dormant-2', $1, 'Longest forced mates', 'public'),
            ('st-active-1', $2, 'Active study', 'public')`,
    [DORMANT_ID, ACTIVE_ID],
  );
}

async function userRow(id: string) {
  const { rows } = await getPool().query(
    `SELECT handle, display_name, email, email_verified_at, play_disabled_at,
            stats_excluded_at, account_role, handle_changed_at, updated_at
       FROM users WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function bothUsers() {
  return [await userRow(ACTIVE_ID), await userRow(DORMANT_ID)];
}

definePersistenceTests('handle consolidation', () => {
  test('migration 225 swaps the addresses, renames both accounts, moves the studies, and can run twice', async () => {
    await seedBothAccounts();
    await getPool().query(
      `INSERT INTO account_sessions (id, user_id, token_hash, expires_at)
       VALUES ('sess-active', $1, 'hash-active', now() + interval '30 days')`,
      [ACTIVE_ID],
    );
    await getPool().query(
      `INSERT INTO email_login_challenges (id, email, code_hash, expires_at)
       VALUES ('code-owner', $1, 'h1', now() + interval '10 minutes'),
              ('code-test', $2, 'h2', now() + interval '10 minutes'),
              ('code-other', 'else@example.test', 'h3', now() + interval '10 minutes')`,
      [OWNER_EMAIL, TEST_EMAIL],
    );
    await getPool().query(MIGRATION);

    const active = await userRow(ACTIVE_ID);
    assert.equal(active.handle, 'brianhliou');
    assert.equal(active.display_name, 'Brian H. Liou');
    assert.equal(active.email, OWNER_EMAIL);
    assert.deepEqual(
      active.email_verified_at,
      DORMANT_VERIFIED,
      'verification moves with the address',
    );
    assert.equal(active.account_role, 'admin');
    assert.equal(active.play_disabled_at, null);
    assert.ok(active.stats_excluded_at, 'the active account stays stats-excluded');

    const dormant = await userRow(DORMANT_ID);
    assert.equal(dormant.handle, 'brianhliou-test');
    assert.equal(dormant.display_name, 'Brian (test)');
    assert.equal(dormant.email, TEST_EMAIL);
    assert.deepEqual(dormant.email_verified_at, ACTIVE_VERIFIED);
    assert.equal(dormant.play_disabled_at, null, 'the test account can play');
    assert.ok(dormant.stats_excluded_at, 'the test account is stats-excluded');

    // Sign-in resolves by address; the session stays with the user id.
    assert.equal((await findUserByEmail(OWNER_EMAIL))?.id, ACTIVE_ID);
    assert.equal((await findUserByEmail('BrianHLiou@Gmail.com'))?.id, ACTIVE_ID);
    assert.equal((await findUserByEmail(TEST_EMAIL))?.id, DORMANT_ID);
    const { rows: sessions } = await getPool().query(
      `SELECT user_id, revoked_at FROM account_sessions WHERE id = 'sess-active'`,
    );
    assert.deepEqual(sessions, [{ user_id: ACTIVE_ID, revoked_at: null }]);
    // Codes asked for before the swap are void; other addresses' codes are not.
    const { rows: codes } = await getPool().query(
      `SELECT id, consumed_at IS NOT NULL AS voided FROM email_login_challenges ORDER BY id`,
    );
    assert.deepEqual(codes, [
      { id: 'code-other', voided: false },
      { id: 'code-owner', voided: true },
      { id: 'code-test', voided: true },
    ]);

    const { rows: studies } = await getPool().query(
      `SELECT id FROM studies WHERE owner_id = $1 ORDER BY id`,
      [ACTIVE_ID],
    );
    assert.deepEqual(
      studies.map((row) => row.id),
      ['st-active-1', 'st-dormant-1', 'st-dormant-2'],
    );

    // A second run changes nothing, and voids no code asked for since.
    await getPool().query(
      `INSERT INTO email_login_challenges (id, email, code_hash, expires_at)
       VALUES ('code-later', $1, 'h4', now() + interval '10 minutes')`,
      [OWNER_EMAIL],
    );
    await getPool().query(MIGRATION);
    assert.deepEqual(await bothUsers(), [active, dormant]);
    const { rows: later } = await getPool().query(
      `SELECT consumed_at FROM email_login_challenges WHERE id = 'code-later'`,
    );
    assert.equal(later[0].consumed_at, null);
    const { rows: reservations } = await getPool().query(
      `SELECT handle, user_id FROM user_handle_reservations ORDER BY handle`,
    );
    assert.deepEqual(reservations, [{ handle: 'brianhliou-dev', user_id: ACTIVE_ID }]);
  });

  test('migration 225 takes the test account and its bot games out of the counts', async () => {
    await seedBothAccounts();
    const ended = new Date(NOW.getTime() - 60 * 60 * 1000);
    await getPool().query(
      `INSERT INTO games
         (room_id, variant, mode, rated, initial_ms, increment_ms, result, termination,
          ply_count, started_at, ended_at, white_client, black_client, status, visibility)
       VALUES ('dormant-bot-game', 'xiangqi', 'pve', false, 300000, 5000, 'red-wins',
               'resignation', 12, $1, $1, 'red', 'black', 'completed', 'public')`,
      [ended],
    );
    await getPool().query(
      `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name)
       VALUES ('dormant-bot-game', 'red', 'user', $1, 'brianhliou')`,
      [DORMANT_ID],
    );
    assert.equal((await getPublicSiteStats({ now: NOW })).accounts, 1);
    assert.equal((await getSiteGameTotals({ now: NOW })).totalCompletedGames, 1);

    await getPool().query(MIGRATION);
    assert.equal((await getPublicSiteStats({ now: NOW })).accounts, 0);
    assert.equal((await getSiteGameTotals({ now: NOW })).totalCompletedGames, 0);
    const { rows } = await getPool().query(
      `SELECT count(*)::int AS n FROM game_participants WHERE subject_id = $1`,
      [DORMANT_ID],
    );
    assert.equal(rows[0].n, 1, 'the game stays on the test account');
  });

  test('after 225 the old handle resolves to the active account and cannot be registered', async () => {
    await seedBothAccounts();
    await getPool().query(MIGRATION);

    assert.equal(await findUserByHandle('brianhliou-dev'), null);
    assert.equal((await findUserByHandleOrReservation('brianhliou-dev'))?.id, ACTIVE_ID);
    assert.equal((await findUserByHandleOrReservation('BrianHLiou-Dev'))?.id, ACTIVE_ID);
    assert.equal((await findUserByHandleOrReservation('brianhliou'))?.id, ACTIVE_ID);
    assert.equal((await findUserByHandleOrReservation('brianhliou-test'))?.id, DORMANT_ID);

    await assert.rejects(
      createUser({
        id: 'impostor',
        email: 'impostor@example.test',
        emailVerifiedAt: NOW,
        handle: 'brianhliou-dev',
        displayName: 'impostor',
        now: new Date(),
      }),
    );
  });

  test('the founder badge follows the handle to the active account', async () => {
    await seedBothAccounts();
    await getPool().query(MIGRATION);
    const profile = await getUserProfileByHandle('brianhliou', null);
    assert.equal(profile?.user.isFounder, true);
    assert.equal(profile?.user.displayName, 'Brian H. Liou');
    assert.equal((await getUserProfileByHandle('brianhliou-test', null))?.user.isFounder, false);
  });

  test('migration 225 is a no-op without the accounts, and stops if the test handle is held', async () => {
    await getPool().query(MIGRATION);
    const { rows } = await getPool().query(`SELECT count(*)::int AS n FROM users`);
    assert.equal(rows[0].n, 0);

    // Someone else already holds @brianhliou-test: nothing changes, addresses included.
    await seedBothAccounts();
    await createUser({
      id: 'someone-else',
      email: 'else@example.test',
      emailVerifiedAt: NOW,
      handle: 'brianhliou-test',
      displayName: 'else',
      now: NOW,
    });
    const before = await bothUsers();
    await getPool().query(MIGRATION);
    assert.deepEqual(await bothUsers(), before);
    const { rows: studies } = await getPool().query(
      `SELECT count(*)::int AS n FROM studies WHERE owner_id = $1`,
      [DORMANT_ID],
    );
    assert.equal(studies[0].n, 2);
  });

  test('migration 225 stops if a third account holds the owner address', async () => {
    await seedBothAccounts('dormant@example.test');
    await createUser({
      id: 'someone-else',
      email: OWNER_EMAIL,
      emailVerifiedAt: NOW,
      handle: 'someone-else',
      displayName: 'else',
      now: NOW,
    });
    const before = await bothUsers();
    await getPool().query(MIGRATION);
    assert.deepEqual(await bothUsers(), before);
    assert.equal((await findUserByEmail(OWNER_EMAIL))?.id, 'someone-else');
  });

  test('a reservation is followed only while unexpired and only to an open account', async () => {
    const user = await createUser({
      id: 'renamed',
      email: 'renamed@example.test',
      emailVerifiedAt: NOW,
      handle: 'new-name',
      displayName: 'Renamed',
      now: NOW,
    });
    await getPool().query(
      `INSERT INTO user_handle_reservations (handle, user_id, reserved_at, expires_at)
       VALUES ('expired-name', $1, now() - interval '100 days', now() - interval '10 days'),
              ('old-name', $1, now() - interval '1 day', now() + interval '89 days')`,
      [user.id],
    );
    assert.equal((await findUserByHandleOrReservation('old-name'))?.id, user.id);
    assert.equal(await findUserByHandleOrReservation('expired-name'), null);
    assert.equal(await findUserByHandleOrReservation('never-existed'), null);
    await getPool().query(`UPDATE users SET closed_at = now() WHERE id = $1`, [user.id]);
    assert.equal(await findUserByHandleOrReservation('old-name'), null);
  });

  // Migration 239 (2026-12-13): the account names itself by its handle as a
  // player, so seats, seek cards and opponent labels read "brianhliou".
  test('migration 239 names the owner account and its seats by the handle, once', async () => {
    await seedBothAccounts();
    await getPool().query(MIGRATION);
    await createUser({
      id: 'namesake',
      email: 'namesake@example.test',
      emailVerifiedAt: NOW,
      handle: 'namesake',
      displayName: 'namesake',
      now: NOW,
    });
    // Another account with the same display name keeps it.
    await getPool().query(`UPDATE users SET display_name = 'Brian H. Liou' WHERE id = 'namesake'`);
    for (const [room, holder] of [
      ['g239_owner', ACTIVE_ID],
      ['g239_namesake', 'namesake'],
    ]) {
      await getPool().query(
        `INSERT INTO games (room_id, variant, result, termination, ply_count, started_at, ended_at,
           mode, status, visibility, rated, white_name, black_name)
         VALUES ($1, 'xiangqi', 'red-wins', 'resignation', 30, now() - interval '1 hour', now(),
           'pvp', 'completed', 'public', false, 'Brian H. Liou', 'opponent')`,
        [room],
      );
      await getPool().query(
        `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name, visibility)
         VALUES ($1, 'red', 'user', $2, 'Brian H. Liou', 'public')`,
        [room, holder],
      );
    }
    assert.equal((await userRow(ACTIVE_ID)).display_name, 'Brian H. Liou');

    await getPool().query(MIGRATION_239);
    await getPool().query(MIGRATION_239);

    assert.equal((await userRow(ACTIVE_ID)).display_name, 'brianhliou');
    assert.equal(
      (await getUserProfileByHandle('brianhliou', null))?.user.displayName,
      'brianhliou',
    );
    assert.equal((await userRow('namesake')).display_name, 'Brian H. Liou');
    const { rows: seats } = await getPool().query(
      `SELECT p.game_id, p.display_name, g.white_name, g.black_name
         FROM game_participants p JOIN games g ON g.room_id = p.game_id
        ORDER BY p.game_id`,
    );
    assert.deepEqual(seats, [
      {
        game_id: 'g239_namesake',
        display_name: 'Brian H. Liou',
        white_name: 'Brian H. Liou',
        black_name: 'opponent',
      },
      {
        game_id: 'g239_owner',
        display_name: 'brianhliou',
        white_name: 'brianhliou',
        black_name: 'opponent',
      },
    ]);
  });
});
