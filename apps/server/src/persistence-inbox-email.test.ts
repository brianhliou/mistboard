import { INBOX_EMAIL_RETRY_MS, sweepInboxEmails } from './inbox-email.js';
import { dmEmailUnsubscribe } from './inbox-email-unsubscribe.js';
import {
  blockUser,
  createUser,
  deleteDmThreadForUser,
  dmThreadId,
  findUserByEmail,
  getDmConversation,
  recordAccountPageVisit,
  sendDmMessage,
  updateUserAccountPreference,
  updateUserLocale,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import {
  listInboxEmailCandidates,
  releaseInboxEmail,
  reserveInboxEmail,
} from './persistence-inbox-email.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import type { TransactionalEmail } from './send-email.js';

const HOUR = 60 * 60 * 1000;
const now = new Date('2026-11-06T18:00:00Z');
const stale = new Date(now.getTime() - 12 * HOUR);
const body = 'PRIVATE MESSAGE sentinel: never include this or its preview in email candidates';
const later = (hours: number) => new Date(now.getTime() + hours * HOUR);

async function makeUser(id: string) {
  return createUser({
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: stale,
    handle: id,
    displayName: `Name ${id}`,
    now: stale,
  });
}

async function send(
  senderId = 'a-sender',
  targetHandle = 'm-recipient',
  id = 'message-1',
  at = stale,
) {
  const result = await sendDmMessage({
    messageId: id,
    senderId,
    targetHandle,
    bodyText: body,
    now: at,
  });
  assert.equal(result.ok, true);
}

async function reserved(userId: string, messageId: string, at: Date): Promise<boolean> {
  return (await reserveInboxEmail(userId, messageId, at)) !== null;
}

// The player opens a page: the one thing that lets the next email through.
async function visit(id = 'm-recipient', pageLocale: unknown = undefined) {
  const user = await findUserByEmail(`${id}@example.com`);
  assert.ok(user);
  return recordAccountPageVisit(user, pageLocale);
}

async function fixture() {
  await makeUser('a-sender');
  await makeUser('m-recipient');
  await send();
}

definePersistenceTests('inbox email', () => {
  function sweepDeps(
    sent: TransactionalEmail[],
    result: () => { ok: boolean; statusCode?: number },
  ) {
    return {
      enabled: true,
      fromAddress: 'Mistboard <play@example.com>',
      unsubscribe: (userId: string) =>
        dmEmailUnsubscribe(userId, {
          MISTBOARD_ENGINE_SECRET: 'test-only-inbox-sweeper-key',
        }),
      send: async (email: TransactionalEmail) => {
        sent.push(email);
        return result();
      },
    };
  }

  test('one email, then silence through every new message until the player is back', async () => {
    await fixture();
    await makeUser('z-sender');
    const sent: TransactionalEmail[] = [];
    // The real candidate query and real reservation run through the sender.
    const deps = sweepDeps(sent, () => ({ ok: true }));
    await sweepInboxEmails(new Date(stale.getTime() + 11 * HOUR), deps);
    assert.equal(sent.length, 0);
    await sweepInboxEmails(now, deps);
    assert.equal(sent.length, 1);

    // Ten days of new messages from two people, swept every hour.
    for (let hour = 1; hour <= 240; hour++) {
      if (hour % 12 === 1)
        await send(
          hour % 24 === 1 ? 'a-sender' : 'z-sender',
          'm-recipient',
          `more-${hour}`,
          later(hour),
        );
      await sweepInboxEmails(later(hour), deps);
    }
    assert.equal(sent.length, 1, 'no second email while the player stays away');

    // A background poll keeps last_seen_at fresh and must not count as a visit.
    await getPool().query(`UPDATE users SET last_seen_at = $1 WHERE id = 'm-recipient'`, [
      later(240),
    ]);
    await sweepInboxEmails(later(241), deps);
    assert.equal(sent.length, 1);

    assert.equal(await visit(), true);
    await sweepInboxEmails(later(242), deps);
    assert.equal(sent.length, 2, 'a visit allows exactly one more');
    await sweepInboxEmails(later(243), deps);
    assert.equal(sent.length, 2);
    for (const email of sent) {
      assert.ok(!JSON.stringify(email).includes(body));
      assert.ok(!JSON.stringify(email).includes('PRIVATE MESSAGE sentinel'));
    }
  });

  test('a visit does not lift the daily cap', async () => {
    await fixture();
    const sent: TransactionalEmail[] = [];
    const deps = sweepDeps(sent, () => ({ ok: true }));
    await sweepInboxEmails(now, deps);
    await visit();
    await send('a-sender', 'm-recipient', 'new-message', later(1));
    await sweepInboxEmails(new Date(later(24).getTime() - 1), deps);
    assert.equal(sent.length, 1);
    await sweepInboxEmails(later(24), deps);
    assert.equal(sent.length, 2);
  });

  test('a refused email backs off for hours instead of retrying each minute', async () => {
    await fixture();
    const sent: TransactionalEmail[] = [];
    let result: { ok: boolean; statusCode?: number } = { ok: false, statusCode: 422 };
    const deps = sweepDeps(sent, () => result);
    await sweepInboxEmails(now, deps);
    for (let minute = 1; minute < 60; minute++)
      await sweepInboxEmails(new Date(now.getTime() + minute * 60_000), deps);
    await sweepInboxEmails(new Date(now.getTime() + INBOX_EMAIL_RETRY_MS - 1), deps);
    assert.equal(sent.length, 1);
    result = { ok: true };
    await sweepInboxEmails(new Date(now.getTime() + INBOX_EMAIL_RETRY_MS), deps);
    assert.equal(sent.length, 2, 'the message is still owed its one email');
    await visit();
    await sweepInboxEmails(later(48), deps);
    assert.equal(sent.length, 2, 'and it gets only one');
  });

  test('an email with an unknown outcome is not sent again', async () => {
    await fixture();
    const sent: TransactionalEmail[] = [];
    const deps = sweepDeps(sent, () => {
      throw new Error('connection reset after the request was written');
    });
    for (let minute = 0; minute < 10; minute++)
      await sweepInboxEmails(new Date(now.getTime() + minute * 60_000), deps);
    assert.equal(sent.length, 1);
  });

  test('two instances reserving at once: exactly one wins', async () => {
    await fixture();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => reserveInboxEmail('m-recipient', 'message-1', now)),
    );
    assert.equal(results.filter(Boolean).length, 1);
  });

  test('releasing restores what the reservation replaced, once, and only its own', async () => {
    await fixture();
    const state = async () =>
      (
        await getPool().query(
          `SELECT inbox_email_sent_at AS sent, inbox_email_last_message_id AS id,
                  inbox_email_last_message_at AS at, inbox_email_awaiting_visit AS waiting,
                  inbox_email_retry_at AS retry
           FROM users WHERE id = 'm-recipient'`,
        )
      ).rows[0];
    const first = await reserveInboxEmail('m-recipient', 'message-1', now);
    assert.ok(first);
    assert.deepEqual(await state(), {
      sent: now,
      id: 'message-1',
      at: stale,
      waiting: true,
      retry: null,
    });
    await visit();
    await send('a-sender', 'm-recipient', 'newer', later(1));
    const second = await reserveInboxEmail('m-recipient', 'newer', later(24));
    assert.ok(second);
    assert.equal(await releaseInboxEmail(first, later(30)), false, 'a stale release is a no-op');
    assert.equal(await releaseInboxEmail(second, later(30)), true);
    assert.deepEqual(await state(), {
      sent: now,
      id: 'message-1',
      at: stale,
      waiting: false,
      retry: later(30),
    });
    assert.equal(await releaseInboxEmail(second, later(40)), false);
    assert.equal(await reserveInboxEmail('m-recipient', 'newer', later(29)), null);
    assert.ok(await reserveInboxEmail('m-recipient', 'newer', later(30)));
  });

  test('12-hour boundary is inclusive; candidates serialize metadata only, for either thread side', async () => {
    await fixture();
    await makeUser('z-sender');
    await makeUser('b-recipient');
    await send('z-sender', 'b-recipient', 'message-2');
    await updateUserLocale('m-recipient', 'zh-Hant', now);
    await visit('b-recipient', 'zh-Hans');

    assert.deepEqual(await listInboxEmailCandidates({ now: new Date(now.getTime() - 1) }), []);
    const candidates = await listInboxEmailCandidates({ now });
    assert.deepEqual(candidates, [
      {
        userId: 'b-recipient',
        email: 'b-recipient@example.com',
        locale: null,
        lastUsedLocale: 'zh-Hans',
        threadId: dmThreadId('z-sender', 'b-recipient'),
        messageId: 'message-2',
        messageAt: stale,
        senderHandle: 'z-sender',
        senderName: 'Name z-sender',
      },
      {
        userId: 'm-recipient',
        email: 'm-recipient@example.com',
        locale: 'zh-Hant',
        lastUsedLocale: null,
        threadId: dmThreadId('a-sender', 'm-recipient'),
        messageId: 'message-1',
        messageAt: stale,
        senderHandle: 'a-sender',
        senderName: 'Name a-sender',
      },
    ]);
    const serialized = JSON.stringify(candidates);
    assert.equal(serialized.includes(body), false);
    assert.equal(serialized.includes('PRIVATE MESSAGE'), false);
    assert.equal(serialized.includes('bodyText'), false);
    assert.equal(serialized.includes('lastText'), false);
  });

  const exclusions: [string, () => Promise<unknown>][] = [
    ['read thread', () => getDmConversation('m-recipient', 'a-sender', { limit: 100 })],
    ['recipient was last sender', () => send('m-recipient', 'a-sender', 'reply')],
    [
      'fresh last message after an old unread message',
      () => send('a-sender', 'm-recipient', 'fresh', now),
    ],
    [
      'recipient blocks sender',
      () => blockUser({ actorId: 'm-recipient', targetHandle: 'a-sender', now }),
    ],
    [
      'sender blocks recipient',
      () => blockUser({ actorId: 'a-sender', targetHandle: 'm-recipient', now }),
    ],
    [
      'unverified email',
      () => getPool().query(`UPDATE users SET email_verified_at = NULL WHERE id = 'm-recipient'`),
    ],
    ['absent email', () => getPool().query(`UPDATE users SET email = '' WHERE id = 'm-recipient'`)],
    [
      'whitespace email',
      () => getPool().query(`UPDATE users SET email = '   ' WHERE id = 'm-recipient'`),
    ],
    [
      'play-locked recipient',
      () =>
        getPool().query(`UPDATE users SET play_disabled_at = $1 WHERE id = 'm-recipient'`, [now]),
    ],
    [
      'closed recipient',
      () => getPool().query(`UPDATE users SET closed_at = $1 WHERE id = 'm-recipient'`, [now]),
    ],
    [
      'inboxEmail opt-out',
      () => updateUserAccountPreference('m-recipient', 'inboxEmail', false, now),
    ],
    [
      'recipient hides thread on hi side',
      () => deleteDmThreadForUser('m-recipient', 'a-sender', now),
    ],
  ];
  for (const [name, exclude] of exclusions) {
    test(`eligibility excludes ${name}`, async () => {
      await fixture();
      assert.equal((await listInboxEmailCandidates({ now })).length, 1);
      await exclude();
      // An outgoing reply may make the OTHER account eligible, never its sender.
      assert.equal(
        (await listInboxEmailCandidates({ now })).some((c) => c.userId === 'm-recipient'),
        false,
      );
    });
  }

  test('lo-side hide excludes recipient; sender-side hide does not; only inboxEmail controls eligibility', async () => {
    await makeUser('a-recipient');
    await makeUser('z-sender');
    await send('z-sender', 'a-recipient');
    await updateUserAccountPreference('a-recipient', 'inboxEmail', true, now);
    await updateUserAccountPreference('a-recipient', 'inboxBell', false, now);
    await deleteDmThreadForUser('z-sender', 'a-recipient', now);
    assert.equal((await listInboxEmailCandidates({ now })).length, 1);
    await deleteDmThreadForUser('a-recipient', 'z-sender', now);
    assert.deepEqual(await listInboxEmailCandidates({ now }), []);
  });

  test('a message unread for over seven days sends nothing, so launch does not mail old threads', async () => {
    await fixture();
    assert.equal((await listInboxEmailCandidates({ now })).length, 1);
    // stale is 12h before now; seven days after it the window has closed.
    const weekAfter = new Date(stale.getTime() + 7 * 24 * HOUR);
    assert.equal(
      (await listInboxEmailCandidates({ now: new Date(weekAfter.getTime() - 1) })).length,
      1,
    );
    assert.deepEqual(await listInboxEmailCandidates({ now: weekAfter }), []);
  });

  test('one newest eligible candidate per account, independent of message id ordering and fresh threads', async () => {
    await fixture();
    await makeUser('z-sender');
    await send('z-sender', 'm-recipient', 'aaa-newer', new Date(stale.getTime() + 1));
    assert.equal((await listInboxEmailCandidates({ now }))[0]?.messageId, 'message-1');
    const candidates = await listInboxEmailCandidates({ now: new Date(now.getTime() + 1) });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.messageId, 'aaa-newer');
    assert.equal(await reserved('m-recipient', 'aaa-newer', later(1)), true);
    await visit();
    // Both threads are covered, including the older thread never selected.
    assert.deepEqual(await listInboxEmailCandidates({ now: later(48) }), []);
  });

  test('daily cap is a rolling 24 hours per account, across threads and UTC midnight', async () => {
    await fixture();
    assert.equal(await reserved('m-recipient', 'message-1', now), true);
    await visit();
    await makeUser('z-sender');
    await send('z-sender', 'm-recipient', 'message-next', later(1));
    await makeUser('other-recipient');
    await send('a-sender', 'other-recipient', 'message-other', later(1));
    const beforeBoundary = new Date(later(24).getTime() - 1);
    assert.deepEqual(
      (await listInboxEmailCandidates({ now: beforeBoundary })).map((c) => c.userId),
      ['other-recipient'],
    );
    assert.equal(await reserved('m-recipient', 'message-next', beforeBoundary), false);
    assert.deepEqual(
      (await listInboxEmailCandidates({ now: later(24) })).map((c) => c.userId),
      ['m-recipient', 'other-recipient'],
    );
    assert.equal(await reserved('m-recipient', 'message-next', later(24)), true);
    await visit();
    assert.equal(await reserved('m-recipient', 'message-next', later(48)), false);
    assert.equal(
      (await listInboxEmailCandidates({ now: later(72) })).some((c) => c.userId === 'm-recipient'),
      false,
    );
    const { rows } = await getPool().query(
      `SELECT inbox_email_sent_at, inbox_email_last_message_id, inbox_email_last_message_at FROM users WHERE id = 'm-recipient'`,
    );
    assert.deepEqual(rows, [
      {
        inbox_email_sent_at: later(24),
        inbox_email_last_message_id: 'message-next',
        inbox_email_last_message_at: later(1),
      },
    ]);
  });

  test('equal message timestamps have deterministic identity deduplication across threads', async () => {
    await fixture();
    await makeUser('z-sender');
    await send('z-sender', 'm-recipient', 'zzz-message', stale);
    assert.equal((await listInboxEmailCandidates({ now }))[0]?.messageId, 'zzz-message');
    assert.equal(await reserved('m-recipient', 'zzz-message', now), true);
    await visit();
    assert.deepEqual(await listInboxEmailCandidates({ now: later(24) }), []);
    assert.equal(await reserved('m-recipient', 'message-1', later(24)), false);
    // Even deleting the selected message cannot erase the account-wide watermark.
    await getPool().query(`DELETE FROM dm_messages WHERE id = 'zzz-message'`);
    assert.deepEqual(await listInboxEmailCandidates({ now: later(48) }), []);
  });

  test('reserving is idempotent, rejects foreign/outgoing/missing identities, and cannot regress state', async () => {
    await fixture();
    await makeUser('unrelated');
    assert.equal(await reserved('unrelated', 'message-1', now), false);
    assert.equal(await reserved('a-sender', 'message-1', now), false);
    assert.equal(await reserved('missing', 'message-1', now), false);
    assert.equal(await reserved('m-recipient', 'missing', now), false);
    assert.equal(await reserved('m-recipient', 'message-1', now), true);
    await visit();
    assert.equal(await reserved('m-recipient', 'message-1', now), false);
    await send('a-sender', 'm-recipient', 'newer', later(1));
    assert.equal(await reserved('m-recipient', 'newer', later(24)), true);
    await visit();
    assert.equal(await reserved('m-recipient', 'message-1', later(48)), false);
    assert.equal(await reserved('m-recipient', 'newer', now), false);
    assert.deepEqual(await listInboxEmailCandidates({ now: later(72) }), []);
  });

  test('listing does not reserve a delivery; unsent candidates remain retryable', async () => {
    await fixture();
    const candidates = await listInboxEmailCandidates({ now });
    assert.equal(candidates.length, 1);
    assert.deepEqual(await listInboxEmailCandidates({ now: later(24) }), candidates);
    assert.equal(await reserved('m-recipient', 'message-1', later(24)), true);
    await visit();
    assert.deepEqual(await listInboxEmailCandidates({ now: later(48) }), []);
  });
});
