import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { TransactionalEmail } from './send-email.js';
import {
  sendTitleDecisionEmail,
  sendTitleRequestAdminEmail,
  TITLE_EMAIL_REPLY_TO,
  TITLE_FULL_NAMES,
  type TitleDecisionNotice,
  type TitleRequestCreatedNotice,
} from './title-request-email.js';

const host = 'https://mistboard.com';

// The default-config cases assume the test env has no mail provider key.
const mailConfigured = process.env.RESEND_API_KEY ? 'mail is configured in this env' : false;

const created: TitleRequestCreatedNotice = {
  requestId: 'titlereq_1',
  userId: 'user-1',
  handle: 'alice',
  replyTo: 'alice@example.com',
  title: 'xgm',
  evidence: 'WXF title list: Alice Wong, https://example.org/wxf/123',
};

function capture(result: { ok: boolean } = { ok: true }) {
  const sent: TransactionalEmail[] = [];
  return {
    sent,
    send: async (message: TransactionalEmail) => {
      sent.push(message);
      return result.ok ? { ok: true as const } : { ok: false as const, statusCode: 500 };
    },
  };
}

test('the admin email carries the handle, title, evidence and the review link', async () => {
  const { sent, send } = capture();
  const ok = await sendTitleRequestAdminEmail(created, {
    inbox: { from: 'noreply@auth.mistboard.com', to: 'owner@example.com' },
    host,
    send,
  });
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  const mail = sent[0]!;
  assert.equal(mail.subject, '[TITLE] @alice requests XGM');
  assert.deepEqual(mail.to, ['owner@example.com']);
  assert.equal(mail.from, 'noreply@auth.mistboard.com');
  assert.equal(mail.replyTo, 'alice@example.com');
  assert.match(mail.text, /@alice requests the XGM title \(Xiangqi Grandmaster\)\./);
  assert.ok(mail.text.includes(created.evidence));
  assert.ok(mail.text.includes('Review it: https://mistboard.com/titles'));
});

test('the admin email is a no-op without a configured inbox', async () => {
  const { sent, send } = capture();
  assert.equal(await sendTitleRequestAdminEmail(created, { inbox: null, send }), false);
  assert.equal(sent.length, 0);
});

test('the admin email default is a no-op where mail is not configured', {
  skip: mailConfigured,
}, async () => {
  // No RESEND_API_KEY / MISTBOARD_FEEDBACK_TO in the test env: nothing is sent
  // and nothing throws.
  const { sent, send } = capture();
  assert.equal(await sendTitleRequestAdminEmail(created, { send }), false);
  assert.equal(sent.length, 0);
});

test('a provider failure or a throwing sender resolves false, never rejects', async () => {
  const rejected = capture({ ok: false });
  assert.equal(
    await sendTitleRequestAdminEmail(created, {
      inbox: { from: 'a@b.c', to: 'd@e.f' },
      send: rejected.send,
    }),
    false,
  );
  const throwing = async (): Promise<never> => {
    throw new Error('network');
  };
  assert.equal(
    await sendTitleRequestAdminEmail(created, {
      inbox: { from: 'a@b.c', to: 'd@e.f' },
      send: throwing,
    }),
    false,
  );
  assert.equal(
    await sendTitleDecisionEmail(
      { requestId: 'r', userId: 'u', title: 'gm', decision: 'approved' },
      {
        fromAddress: 'noreply@auth.mistboard.com',
        lookupRecipient: async () => {
          throw new Error('db down');
        },
        send: throwing,
      },
    ),
    false,
  );
});

const verified = {
  email: 'alice@example.com',
  emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
  handle: 'alice',
  locale: 'en',
  lastUsedLocale: null,
};

function decision(d: 'approved' | 'rejected', title: TitleDecisionNotice['title'] = 'xgm') {
  return { requestId: 'titlereq_1', userId: 'user-1', title, decision: d } as const;
}

test('approval mails the player that the title is verified, with a profile link', async () => {
  const { sent, send } = capture();
  const ok = await sendTitleDecisionEmail(decision('approved'), {
    fromAddress: 'noreply@auth.mistboard.com',
    lookupRecipient: async () => verified,
    host,
    send,
  });
  assert.equal(ok, true);
  const mail = sent[0]!;
  assert.equal(mail.subject, 'Your Xiangqi Grandmaster title is verified');
  assert.deepEqual(mail.to, ['alice@example.com']);
  assert.equal(mail.replyTo, TITLE_EMAIL_REPLY_TO);
  assert.match(mail.text, /badge now shows next to your name/);
  assert.ok(mail.text.includes('See your profile: https://mistboard.com/@/alice'));
  assert.ok(mail.html?.includes('href="https://mistboard.com/@/alice"'));
  assert.doesNotMatch(mail.text, /—/);
});

test('rejection mails the player how to reply or submit again', async () => {
  const { sent, send } = capture();
  await sendTitleDecisionEmail(decision('rejected', 'fm'), {
    fromAddress: 'noreply@auth.mistboard.com',
    lookupRecipient: async () => verified,
    host,
    send,
  });
  const mail = sent[0]!;
  assert.equal(mail.subject, 'Your FIDE Master title request');
  assert.match(mail.text, /could not verify your FIDE Master \(FM\) title from what was sent/);
  assert.match(mail.text, /reply to this email/);
  assert.ok(mail.text.includes('Submit again: https://mistboard.com/verify-title'));
  assert.doesNotMatch(mail.text, /badge/);
  assert.doesNotMatch(mail.text, /—/);
});

test('no decision mail for an unverified email, a missing account, or no sender', {
  skip: mailConfigured,
}, async () => {
  const { sent, send } = capture();
  await sendTitleDecisionEmail(decision('approved'), {
    fromAddress: 'noreply@auth.mistboard.com',
    lookupRecipient: async () => ({ ...verified, emailVerifiedAt: null }),
    send,
  });
  await sendTitleDecisionEmail(decision('approved'), {
    fromAddress: 'noreply@auth.mistboard.com',
    lookupRecipient: async () => null,
    send,
  });
  await sendTitleDecisionEmail(decision('approved'), {
    fromAddress: null,
    lookupRecipient: async () => verified,
    send,
  });
  // Default sender where mail is not configured (no RESEND_API_KEY in tests).
  await sendTitleDecisionEmail(decision('rejected'), {
    lookupRecipient: async () => verified,
    send,
  });
  assert.equal(sent.length, 0);
});

test('title names match the ones the site shows, in every email language', () => {
  for (const [locale, file] of [
    ['en', 'community.ts'],
    ['zh-Hans', 'community.zh-hans.ts'],
    ['zh-Hant', 'community.zh-hant.ts'],
  ] as const) {
    const catalog = readFileSync(
      new URL(`../../web/src/i18n/catalogs/${file}`, import.meta.url),
      'utf8',
    );
    for (const [title, names] of Object.entries(TITLE_FULL_NAMES)) {
      assert.ok(catalog.includes(`'title.${title}': '${names[locale]}'`), `${locale} ${title}`);
    }
  }
});

test('the decision follows the player language, or comes in both when it is unknown', async () => {
  const mail = async (
    outcome: 'approved' | 'rejected',
    locale: string | null,
    lastUsedLocale: string | null,
  ) => {
    const { sent, send } = capture();
    await sendTitleDecisionEmail(decision(outcome), {
      fromAddress: 'noreply@auth.mistboard.com',
      lookupRecipient: async () => ({ ...verified, locale, lastUsedLocale }),
      host,
      send,
    });
    return sent[0]!;
  };
  assert.equal((await mail('approved', null, 'zh-Hans')).subject, '你的象棋特级大师头衔已通过认证');
  assert.equal((await mail('rejected', 'zh-Hant', 'en')).subject, '你的象棋特級大師頭銜申請');
  const both = await mail('approved', null, null);
  assert.equal(
    both.subject,
    'Your Xiangqi Grandmaster title is verified / 你的象棋特级大师头衔已通过认证',
  );
  assert.ok(both.text.indexOf('See your profile') < both.text.indexOf('查看资料'));
  assert.equal(both.replyTo, TITLE_EMAIL_REPLY_TO);
  assert.doesNotMatch(both.text, /\u2014/);
});
