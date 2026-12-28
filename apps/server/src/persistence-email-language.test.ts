import {
  appendRoomEvent,
  closeUserAccount,
  correspondenceStartRecipient,
  createUser,
  findUserByEmail,
  listCorrespondenceDigestCandidates,
  listDeadlineWarningCandidates,
  recordAccountPageVisit,
  updateUserLocale,
  upsertRoomDeadline,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import { titleRequestRecipient } from './persistence-titles.js';

const HOUR_MS = 60 * 60 * 1000;
const now = new Date('2026-12-20T12:00:00Z');

async function player(id: string) {
  return createUser({
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: now,
    handle: id,
    displayName: id,
    now,
  });
}

async function reload(id: string) {
  const user = await findUserByEmail(`${id}@example.com`);
  assert.ok(user);
  return user;
}

definePersistenceTests('email language', () => {
  test('a page visit stores the language beside the explicit choice, only when it changed', async () => {
    const created = await player('visitor');
    assert.equal(created.lastUsedLocale, null);
    assert.equal(await recordAccountPageVisit(created, 'zh-Hans'), true);
    let user = await reload('visitor');
    assert.equal(user.lastUsedLocale, 'zh-Hans');
    assert.equal(user.locale, null, 'the guess never becomes the explicit choice');

    // Unchanged, unsupported and absent languages write nothing.
    for (const page of ['zh-Hans', 'vi', 'zh-hant', '', undefined, 42])
      assert.equal(await recordAccountPageVisit(user, page), false, String(page));
    assert.equal((await reload('visitor')).lastUsedLocale, 'zh-Hans');

    await updateUserLocale('visitor', 'en', now);
    assert.equal(await recordAccountPageVisit(await reload('visitor'), 'zh-Hant'), true);
    user = await reload('visitor');
    assert.deepEqual([user.locale, user.lastUsedLocale], ['en', 'zh-Hant']);
  });

  test('the column refuses an unsupported language', async () => {
    await player('checked');
    await assert.rejects(
      getPool().query(`UPDATE users SET last_used_locale = 'vi' WHERE id = 'checked'`),
    );
  });

  test('closing the account clears both languages', async () => {
    const user = await player('leaver');
    await updateUserLocale('leaver', 'zh-Hant', now);
    await recordAccountPageVisit(user, 'zh-Hans');
    await closeUserAccount(
      'leaver',
      {
        closedEmailHash: 'hash-leaver',
        closedHandle: 'closed-leaver',
        placeholderEmail: 'closed-leaver@closed.invalid',
      },
      now,
    );
    const { rows } = await getPool().query(
      `SELECT locale, last_used_locale FROM users WHERE id = 'leaver'`,
    );
    assert.deepEqual(rows, [{ locale: null, last_used_locale: null }]);
    assert.equal(await recordAccountPageVisit(user, 'zh-Hant'), false, 'and nothing refills it');
  });

  test('every email query hands the resolver both languages', async () => {
    const user = await player('reader');
    await recordAccountPageVisit(user, 'zh-Hans');
    const hints = { locale: null, lastUsedLocale: 'zh-Hans' };
    const pick = (row: { locale: string | null; lastUsedLocale: string | null } | null) =>
      row && { locale: row.locale, lastUsedLocale: row.lastUsedLocale };

    assert.deepEqual(pick(await correspondenceStartRecipient('reader')), hints);
    assert.deepEqual(pick(await titleRequestRecipient('reader')), hints);

    const roomId = 'dchx_email_language';
    await appendRoomEvent(roomId, 0, {
      type: 'room-created',
      roomId,
      at: now.getTime(),
      variant: 'dark-chess',
      timeControl: { initialMs: 24 * HOUR_MS, incrementMs: 0, daysPerMove: 1 },
    } as Parameters<typeof appendRoomEvent>[2]);
    await upsertRoomDeadline({
      roomId,
      gameSpecId: 'dark-chess',
      seat: 'white',
      seatUserId: 'reader',
      dueAt: new Date(now.getTime() + HOUR_MS),
    });
    const [warning] = await listDeadlineWarningCandidates(now, 2 * HOUR_MS);
    assert.deepEqual(
      [warning?.recipientLocale, warning?.recipientLastUsedLocale],
      [null, 'zh-Hans'],
    );

    await getPool().query(
      `UPDATE users SET last_seen_at = $1, created_at = $1 WHERE id = 'reader'`,
      [new Date(now.getTime() - 48 * HOUR_MS)],
    );
    await getPool().query(`UPDATE room_deadlines SET updated_at = $1 WHERE room_id = $2`, [
      new Date(now.getTime() - 48 * HOUR_MS),
      roomId,
    ]);
    const [digest] = await listCorrespondenceDigestCandidates({
      now,
      sentBefore: new Date(now.getTime() - HOUR_MS),
      idleSince: new Date(now.getTime() - 12 * HOUR_MS),
    });
    assert.deepEqual(pick(digest ?? null), hints);
  });
});
