import {
  createAccountSession,
  createUser,
  findUserByEmail,
  getUserByAccountSession,
  resolveAccountSession,
  revokeAccountSession,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, sha256, test } from './persistence-test-support.js';

definePersistenceTests('sessions', () => {
  test('account sessions resolve current users and can be revoked', async () => {
    const now = new Date('2026-05-09T12:00:00.000Z');
    await createUser({
      id: 'user_session',
      email: 'session@example.com',
      emailVerifiedAt: now,
      handle: 'session',
      displayName: 'Session',
      now,
    });
    const tokenHash = sha256('session-token');
    await createAccountSession({
      id: 'session-id',
      userId: 'user_session',
      tokenHash,
      expiresAt: new Date(now.getTime() + 86_400_000),
    });

    const user = await getUserByAccountSession('session-id', tokenHash, now);
    assert.equal(user?.id, 'user_session');
    // Regression: the session-load RETURNING list once dropped elo_rating, so
    // session-resolved users came back with eloRating: undefined. It must be a
    // real number and match what a direct load returns.
    const direct = await findUserByEmail('session@example.com');
    assert.equal(typeof user?.eloRating, 'number');
    assert.equal(user?.eloRating, direct?.eloRating);

    await revokeAccountSession('session-id', tokenHash, now);
    assert.equal(await getUserByAccountSession('session-id', tokenHash, now), null);
  });
  const day = 24 * 60 * 60 * 1000;
  const idle = 90 * day;
  const renewalAt = (at: Date) => ({
    expiresAt: new Date(at.getTime() + idle),
    renewBefore: new Date(at.getTime() + idle - day),
  });
  const storedExpiry = async (id: string): Promise<string | undefined> =>
    (
      await getPool().query<{ expires_at: Date }>(
        `SELECT expires_at FROM account_sessions WHERE id = $1`,
        [id],
      )
    ).rows[0]?.expires_at.toISOString();

  async function slidingSession(id: string, signedInAt: Date, expiresAt: Date) {
    await createUser({
      id: `user_${id}`,
      email: `${id}@example.com`,
      emailVerifiedAt: signedInAt,
      handle: id.replaceAll('-', '_').slice(0, 20),
      displayName: id,
      now: signedInAt,
    });
    const tokenHash = sha256(`${id}-token`);
    await createAccountSession({ id, userId: `user_${id}`, tokenHash, expiresAt });
    return tokenHash;
  }

  test('a used session slides its expiry to the idle window, at most once a day', async () => {
    const signedIn = new Date('2026-12-01T12:00:00.000Z');
    // A session from before #1317: thirty days from sign-in.
    const tokenHash = await slidingSession(
      'slide',
      signedIn,
      new Date(signedIn.getTime() + 30 * day),
    );

    const t1 = new Date(signedIn.getTime() + 2 * day);
    const first = await resolveAccountSession('slide', tokenHash, t1, renewalAt(t1));
    assert.equal(first?.renewed, true);
    assert.equal(first?.expiresAt.toISOString(), new Date(t1.getTime() + idle).toISOString());
    assert.equal(await storedExpiry('slide'), new Date(t1.getTime() + idle).toISOString());

    // Within the day: no new expiry is written and nothing is re-issued.
    const t2 = new Date(t1.getTime() + 23 * 60 * 60 * 1000);
    const throttled = await resolveAccountSession('slide', tokenHash, t2, renewalAt(t2));
    assert.equal(throttled?.user.id, 'user_slide');
    assert.equal(throttled?.renewed, false);
    assert.equal(await storedExpiry('slide'), new Date(t1.getTime() + idle).toISOString());

    // Past the day, it slides again.
    const t3 = new Date(t1.getTime() + day + 60_000);
    const again = await resolveAccountSession('slide', tokenHash, t3, renewalAt(t3));
    assert.equal(again?.renewed, true);
    assert.equal(await storedExpiry('slide'), new Date(t3.getTime() + idle).toISOString());

    // A resolve without a renewal (the WebSocket path, which cannot re-issue a
    // cookie) never moves the expiry, so the row cannot outlive the cookie.
    const t4 = new Date(t3.getTime() + 2 * day);
    const plain = await resolveAccountSession('slide', tokenHash, t4);
    assert.equal(plain?.renewed, false);
    assert.equal(await storedExpiry('slide'), new Date(t3.getTime() + idle).toISOString());
  });

  test('an idle session still expires, and a revoked one is never renewed', async () => {
    const signedIn = new Date('2026-12-01T12:00:00.000Z');
    const idleHash = await slidingSession(
      'idle-expiry',
      signedIn,
      new Date(signedIn.getTime() + idle),
    );
    const pastIdle = new Date(signedIn.getTime() + idle + 1);
    assert.equal(
      await resolveAccountSession('idle-expiry', idleHash, pastIdle, renewalAt(pastIdle)),
      null,
    );
    assert.equal(
      await storedExpiry('idle-expiry'),
      new Date(signedIn.getTime() + idle).toISOString(),
    );

    const revokedHash = await slidingSession(
      'revoked-slide',
      signedIn,
      new Date(signedIn.getTime() + 30 * day),
    );
    await revokeAccountSession('revoked-slide', revokedHash, signedIn);
    const later = new Date(signedIn.getTime() + 2 * day);
    assert.equal(
      await resolveAccountSession('revoked-slide', revokedHash, later, renewalAt(later)),
      null,
    );
    assert.equal(
      await storedExpiry('revoked-slide'),
      new Date(signedIn.getTime() + 30 * day).toISOString(),
    );
  });
});
