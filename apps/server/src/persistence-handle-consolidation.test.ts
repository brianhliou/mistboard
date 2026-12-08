// Migration 225 (2026-12-08): the site owner's two accounts become one,
// @brianhliou. These run the migration file itself against the test database,
// with the two accounts under their production ids.
import { readFileSync } from 'node:fs';
import {
  createUser,
  findUserByHandle,
  findUserByHandleOrReservation,
  getUserProfileByHandle,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';

const MIGRATION = readFileSync(
  new URL('../migrations/225_consolidate_brian_accounts.sql', import.meta.url),
  'utf8',
);
const ACTIVE_ID = 'user_106669be-0010-41a1-8621-6729e58dbcf0';
const DORMANT_ID = 'user_b79a0321-1318-478a-9443-0ce79196da64';
const NOW = new Date('2026-12-08T12:00:00.000Z');

async function seedBothAccounts(): Promise<void> {
  await createUser({
    id: DORMANT_ID,
    email: 'dormant@example.test',
    emailVerifiedAt: NOW,
    handle: 'brianhliou',
    displayName: 'brianhliou',
    now: NOW,
  });
  await createUser({
    id: ACTIVE_ID,
    email: 'active@example.test',
    emailVerifiedAt: NOW,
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
    `SELECT handle, display_name, play_disabled_at, stats_excluded_at, account_role
       FROM users WHERE id = $1`,
    [id],
  );
  return rows[0];
}

definePersistenceTests('handle consolidation', () => {
  test('migration 225 renames both accounts, moves the studies, and can run twice', async () => {
    await seedBothAccounts();
    await getPool().query(MIGRATION);

    const active = await userRow(ACTIVE_ID);
    assert.equal(active.handle, 'brianhliou');
    assert.equal(active.display_name, 'Brian H. Liou');
    assert.equal(active.account_role, 'admin');
    assert.equal(active.play_disabled_at, null);
    assert.ok(active.stats_excluded_at, 'the active account stays stats-excluded');

    const dormant = await userRow(DORMANT_ID);
    assert.equal(dormant.handle, 'brianhliou-old');
    assert.equal(dormant.display_name, 'brianhliou-old');
    assert.ok(dormant.play_disabled_at, 'the old account is play-locked');
    assert.equal(dormant.stats_excluded_at, null);

    const { rows: studies } = await getPool().query(
      `SELECT id FROM studies WHERE owner_id = $1 ORDER BY id`,
      [ACTIVE_ID],
    );
    assert.deepEqual(
      studies.map((row) => row.id),
      ['st-active-1', 'st-dormant-1', 'st-dormant-2'],
    );

    const lockedAt = dormant.play_disabled_at;
    await getPool().query(MIGRATION);
    assert.deepEqual(await userRow(ACTIVE_ID), active);
    assert.deepEqual((await userRow(DORMANT_ID)).play_disabled_at, lockedAt);
    const { rows: reservations } = await getPool().query(
      `SELECT handle, user_id FROM user_handle_reservations WHERE handle = 'brianhliou-dev'`,
    );
    assert.deepEqual(reservations, [{ handle: 'brianhliou-dev', user_id: ACTIVE_ID }]);
  });

  test('after 225 the old handle resolves to the active account and cannot be registered', async () => {
    await seedBothAccounts();
    await getPool().query(MIGRATION);

    assert.equal(await findUserByHandle('brianhliou-dev'), null);
    assert.equal((await findUserByHandleOrReservation('brianhliou-dev'))?.id, ACTIVE_ID);
    assert.equal((await findUserByHandleOrReservation('BrianHLiou-Dev'))?.id, ACTIVE_ID);
    assert.equal((await findUserByHandleOrReservation('brianhliou'))?.id, ACTIVE_ID);
    assert.equal((await findUserByHandleOrReservation('brianhliou-old'))?.id, DORMANT_ID);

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
    assert.equal((await getUserProfileByHandle('brianhliou-old', null))?.user.isFounder, false);
  });

  test('migration 225 is a no-op without the accounts, and stops if the handle is held', async () => {
    await getPool().query(MIGRATION);
    const { rows } = await getPool().query(`SELECT count(*)::int AS n FROM users`);
    assert.equal(rows[0].n, 0);

    // Someone else already holds @brianhliou-old: nothing is renamed.
    await seedBothAccounts();
    await createUser({
      id: 'someone-else',
      email: 'else@example.test',
      emailVerifiedAt: NOW,
      handle: 'brianhliou-old',
      displayName: 'else',
      now: NOW,
    });
    await getPool().query(MIGRATION);
    assert.equal((await userRow(ACTIVE_ID)).handle, 'brianhliou-dev');
    assert.equal((await userRow(DORMANT_ID)).handle, 'brianhliou');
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
});
