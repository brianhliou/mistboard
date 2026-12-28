import assert from 'node:assert/strict';
import test from 'node:test';
import type { InboxEmailDeps } from './inbox-email.js';
import { dmEmailUnsubscribe, verifyDmEmailUnsubscribeToken } from './inbox-email-unsubscribe.js';
import type { InboxEmailCandidate, InboxEmailReservation } from './persistence-inbox-email.js';
import type { TransactionalEmail } from './send-email.js';

// This process never has a configured provider. Each send below is injected.
delete process.env.RESEND_API_KEY;
delete process.env.MISTBOARD_AUTH_EMAIL_FROM;
delete process.env.RESEND_FROM_EMAIL;
const { INBOX_EMAIL_RETRY_MS, inboxEmailEnabled, sweepInboxEmails } = await import(
  './inbox-email.js'
);

const now = new Date('2026-11-06T18:00:00Z');
const forbidden = 'FORBIDDEN-DM-BODY-913: private words must stay in the inbox';
const signingKey = 'test-only-inbox-email-signing-key';
const unsubscribe = (userId: string) =>
  dmEmailUnsubscribe(userId, {
    MISTBOARD_ENGINE_SECRET: signingKey,
    MISTBOARD_HOST: 'https://mistboard.com',
  });

function candidate(userId = 'recipient', locale: string | null = 'en'): InboxEmailCandidate {
  return {
    userId,
    email: `${userId}@example.com`,
    locale,
    lastUsedLocale: null,
    threadId: `thread_${userId}`,
    messageId: `message_${userId}`,
    messageAt: new Date(now.getTime() - 12 * 3_600_000),
    senderHandle: 'fox333',
    senderName: 'Fox Chess',
  };
}

function reservation(userId: string, messageId: string, at: Date): InboxEmailReservation {
  return { userId, messageId, at, previous: { sentAt: null, messageId: null, messageAt: null } };
}

function deps(overrides: Partial<InboxEmailDeps> = {}): InboxEmailDeps {
  return {
    enabled: true,
    fromAddress: 'Mistboard <play@example.com>',
    listCandidates: async (query) => {
      assert.deepEqual(query, { now });
      return [candidate()];
    },
    unsubscribe,
    send: async () => ({ ok: true }),
    reserve: async (userId, messageId, at) => reservation(userId, messageId, at),
    release: async () => true,
    ...overrides,
  };
}

test('sender passes only localized metadata, inbox and signed unsubscribe links to the provider', async () => {
  const sent: TransactionalEmail[] = [];
  const reserved: unknown[] = [];
  const candidates = [
    candidate('en', 'en'),
    candidate('hans', 'zh-Hans'),
    candidate('hant', 'zh-Hant'),
    { ...candidate('guess', null), lastUsedLocale: 'zh-Hans' },
    candidate('unknown', null),
  ];
  await sweepInboxEmails(
    now,
    deps({
      listCandidates: async () =>
        candidates.map((c) => ({ ...c, bodyText: forbidden, lastText: forbidden })),
      send: async (email) => {
        sent.push(email);
        return { ok: true, providerEmailId: 'accepted' };
      },
      reserve: async (...args) => {
        reserved.push(args);
        return reservation(...args);
      },
    }),
  );
  const pageLang = ['en', 'zh-Hans', 'zh-Hant', 'zh-Hans', 'en'];
  assert.equal(sent.length, 5);
  for (const [index, c] of candidates.entries()) {
    const email = sent[index]!;
    assert.equal(email.from, 'Mistboard <play@example.com>');
    assert.deepEqual(email.to, [c.email]);
    assert.ok(email.html?.includes(`<html lang="${pageLang[index]}">`));
    assert.ok(email.subject.includes('Fox Chess'));
    assert.ok(email.subject.includes('@fox333'));
    const signed = unsubscribe(c.userId);
    assert.deepEqual(email.headers, signed.headers);
    assert.equal(email.headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.equal(
      verifyDmEmailUnsubscribeToken(new URL(signed.url).searchParams.get('t'), signingKey),
      c.userId,
    );
    for (const part of [email.text, email.html!]) {
      assert.ok(part.includes('https://mistboard.com/inbox'));
      assert.ok(part.includes(signed.url));
      assert.ok(!part.includes('\u2014'));
    }
    assert.ok(!JSON.stringify(email).includes(forbidden));
    assert.deepEqual(reserved[index], [c.userId, c.messageId, now]);
  }
  // No language known: one email in both, English first.
  assert.equal(sent[4]!.subject, 'Unread message / 未读私信: Fox Chess (@fox333)');
});

test('unconfigured or disabled email never lists, reserves, or sends', async () => {
  const calls: string[] = [];
  const forbiddenDeps = {
    listCandidates: async () => {
      calls.push('list');
      return [candidate()];
    },
    send: async () => {
      calls.push('send');
      return { ok: true } as const;
    },
    reserve: async () => {
      calls.push('reserve');
      return null;
    },
  };
  await sweepInboxEmails(now, forbiddenDeps);
  await sweepInboxEmails(now, deps({ ...forbiddenDeps, enabled: false }));
  await sweepInboxEmails(now, deps({ ...forbiddenDeps, fromAddress: undefined }));
  assert.deepEqual(calls, []);
});

test('every email is reserved before the provider is called', async () => {
  const calls: string[] = [];
  await sweepInboxEmails(
    now,
    deps({
      reserve: async (userId, messageId, at) => {
        calls.push('reserve');
        return reservation(userId, messageId, at);
      },
      send: async () => {
        calls.push('send');
        return { ok: true };
      },
      release: async () => {
        calls.push('release');
        return true;
      },
    }),
  );
  assert.deepEqual(calls, ['reserve', 'send']);
});

test('nothing is sent when the reservation is refused or its write fails', async () => {
  let sends = 0;
  const send = async () => {
    sends++;
    return { ok: true } as const;
  };
  await sweepInboxEmails(now, deps({ send, reserve: async () => null }));
  await sweepInboxEmails(
    now,
    deps({
      send,
      reserve: async () => {
        throw new Error('database unavailable');
      },
    }),
  );
  assert.equal(sends, 0);
});

test('a refused email waits; one with an unknown outcome is never tried again', async () => {
  const outcomes = {
    refused: async () => ({ ok: false, statusCode: 422 }) as const,
    limited: async () => ({ ok: false, statusCode: 429 }) as const,
    timeout: async () => ({ ok: false, statusCode: 408 }) as const,
    broken: async () => ({ ok: false, statusCode: 502 }) as const,
    silent: async () => ({ ok: false }) as const,
    throws: async () => {
      throw new Error('connection reset');
    },
    accepted: async () => ({ ok: true }) as const,
  };
  const released: Array<[string, number]> = [];
  const attempted: string[] = [];
  await sweepInboxEmails(
    now,
    deps({
      listCandidates: async () => Object.keys(outcomes).map((id) => candidate(id)),
      send: async (email) => {
        const id = email.to[0]!.split('@')[0] as keyof typeof outcomes;
        attempted.push(id);
        return outcomes[id]();
      },
      release: async (held, retryAt) => {
        released.push([held.userId, retryAt.getTime() - now.getTime()]);
        return true;
      },
    }),
  );
  assert.deepEqual(attempted, Object.keys(outcomes), 'one failure does not stop the others');
  assert.deepEqual(released, [
    ['refused', INBOX_EMAIL_RETRY_MS],
    ['limited', INBOX_EMAIL_RETRY_MS],
  ]);
});

test('overlapping sweeps cannot duplicate an email while the provider is slow', async () => {
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => {
    accept = resolve;
  });
  let entered!: () => void;
  const sending = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let sends = 0;
  const options = deps({
    send: async () => {
      sends++;
      entered();
      await accepted;
      return { ok: true };
    },
  });
  const first = sweepInboxEmails(now, options);
  await sending;
  try {
    await sweepInboxEmails(now, options);
    assert.equal(sends, 1);
  } finally {
    accept();
    await first;
  }
});

test('list and signing failures are contained, reserve nothing, and later sweeps still run', async () => {
  await sweepInboxEmails(
    now,
    deps({
      listCandidates: async () => {
        throw new Error('database unavailable');
      },
    }),
  );
  let sent = 0;
  let reserved = 0;
  const options = deps({
    send: async () => {
      sent++;
      return { ok: true };
    },
    reserve: async (userId, messageId, at) => {
      reserved++;
      return reservation(userId, messageId, at);
    },
  });
  await sweepInboxEmails(now, {
    ...options,
    unsubscribe: () => {
      throw new Error('inbox_email_unsubscribe_unconfigured');
    },
  });
  assert.deepEqual([reserved, sent], [0, 0]);
  await sweepInboxEmails(now, options);
  assert.deepEqual([reserved, sent], [1, 1]);
});

test('DM email stays off unless MISTBOARD_DM_EMAIL_ENABLED=1, even with every secret present', () => {
  const ready = { MISTBOARD_ENGINE_SECRET: 's', MISTBOARD_AUTH_EMAIL_FROM: 'a@b.c' };
  assert.equal(inboxEmailEnabled(ready, true), false);
  assert.equal(inboxEmailEnabled({ ...ready, MISTBOARD_DM_EMAIL_ENABLED: 'true' }, true), false);
  assert.equal(inboxEmailEnabled({ ...ready, MISTBOARD_DM_EMAIL_ENABLED: '1' }, true), true);
  assert.equal(inboxEmailEnabled({ ...ready, MISTBOARD_DM_EMAIL_ENABLED: '1' }, false), false);
  assert.equal(
    inboxEmailEnabled(
      { MISTBOARD_DM_EMAIL_ENABLED: '1', MISTBOARD_AUTH_EMAIL_FROM: 'a@b.c' },
      true,
    ),
    false,
  );
});
