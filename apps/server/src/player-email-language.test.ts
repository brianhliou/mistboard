import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { accountCodeEmail } from './account-session.js';
import {
  correspondenceDeadlineEmail,
  correspondenceDigestEmail,
  inboxNoticeEmail,
  type PlayerEmail,
  type PlayerEmailLanguage,
  playerEmailLanguage,
  requestedEmailLanguage,
} from './player-email.js';

const now = new Date('2026-12-27T12:00:00Z');
const HOUR_MS = 60 * 60 * 1000;
const unsubscribeUrl = 'https://mistboard.com/api/inbox/email/unsubscribe?t=signed';

const builders: Record<string, (language: PlayerEmailLanguage) => PlayerEmail> = {
  inbox: (language) =>
    inboxNoticeEmail({ senderHandle: 'fox333', senderName: 'Fox', unsubscribeUrl }, language),
  deadline: (language) =>
    correspondenceDeadlineEmail(
      {
        roomId: 'dxq_1',
        gameSpecId: 'dark-xiangqi',
        opponentName: 'mistwalker',
        allowanceMs: 24 * HOUR_MS,
        remainingMs: 8 * HOUR_MS,
      },
      language,
    ),
  digest: (language) =>
    correspondenceDigestEmail(
      [
        {
          roomId: 'jq_1',
          gameSpecId: 'jieqi',
          opponentName: 'flipper',
          dueAt: new Date(now.getTime() + 20 * HOUR_MS),
        },
      ],
      now,
      language,
    ),
  closure: (language) => accountCodeEmail('48203915', 'account-closure', language),
  change: (language) => accountCodeEmail('48203915', 'email-change', language),
};

test('the explicit choice wins, then the last-used language, then both', () => {
  for (const [locale, lastUsedLocale, expected] of [
    ['en', 'zh-Hans', 'en'],
    ['zh-Hant', 'zh-Hans', 'zh-Hant'],
    [null, 'zh-Hans', 'zh-Hans'],
    [null, 'zh-Hant', 'zh-Hant'],
    [null, 'en', 'en'],
    ['fr', 'zh-Hans', 'zh-Hans'],
    [null, null, 'bilingual'],
    ['vi', 'ja', 'bilingual'],
  ] as const) {
    assert.equal(
      playerEmailLanguage({ locale, lastUsedLocale }),
      expected,
      `${locale}, ${lastUsedLocale}`,
    );
  }
});

test('a supported page language wins for a code the page asked for', () => {
  const player = { locale: 'en', lastUsedLocale: null };
  assert.equal(requestedEmailLanguage('zh-Hans', player), 'zh-Hans');
  for (const posted of [undefined, null, 'vi', 42, {}])
    assert.equal(requestedEmailLanguage(posted, player), 'en');
  assert.equal(requestedEmailLanguage('vi', { locale: null, lastUsedLocale: null }), 'bilingual');
});

for (const [name, build] of Object.entries(builders)) {
  test(`the ${name} email in both languages holds each one whole, English first`, () => {
    const both = build('bilingual');
    const en = build('en');
    const zh = build('zh-Hans');
    assert.ok(both.html.includes('<html lang="en">'));
    assert.match(both.html, /lang="zh-Hans"/);
    assert.equal(both.html.match(/<h1/g)?.length, 1);
    assert.equal(both.html.match(/<img/g)?.length ?? 0, en.html.match(/<img/g)?.length ?? 0);
    for (const part of [both.html, both.text]) assert.ok(!part.includes('\u2014'));
    // Line 0 is the site name. Every line of either plain-text email is in the shared one.
    const lines = (text: string) => text.split('\n').filter((line) => line && line !== '--');
    for (const line of [...lines(en.text), ...lines(zh.text)])
      assert.ok(both.text.includes(line), line);
    assert.ok(
      both.text.indexOf(lines(en.text)[1]!) < both.text.indexOf(lines(zh.text)[1]!),
      'English first',
    );
    assert.match(both.subject, /[A-Za-z]{4}.* \/ .*[\u4e00-\u9fff]/);
  });
}

test('a code is shown once, and the unread notice repeats its way out in both languages', () => {
  assert.equal(builders.closure!('bilingual').html.match(/<h2/g)?.length, 1);
  for (const code of ['closure', 'change']) {
    const { text } = builders[code]!('bilingual');
    assert.ok(text.includes('48203915'));
  }
  const inbox = builders.inbox!('bilingual');
  assert.equal(inbox.subject, 'Unread message / 未读私信: Fox (@fox333)');
  assert.ok(inbox.html.split(unsubscribeUrl).length - 1 >= 2);
  assert.ok(inbox.html.split('https://mistboard.com/inbox"').length - 1 >= 2);
});

// The one place a page's own posted language is all there is: the sign-in code,
// which goes to an address that may have no account yet.
const RAW_LOCALE_ALLOWED = new Set(['player-email.ts', 'routes/auth.ts']);

function rawLocaleSenders(files: Array<{ name: string; source: string }>): string[] {
  return files
    .filter(({ name, source }) => !RAW_LOCALE_ALLOWED.has(name) && /\bemailLocale\b/.test(source))
    .map(({ name }) => name);
}

test('no player-email sender turns a stored locale into a language without the resolver', () => {
  // Compiled tests run from dist; the scan always reads the TypeScript source.
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const files = (readdirSync(root, { recursive: true }) as string[])
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => ({ name, source: readFileSync(join(root, name), 'utf8') }));
  assert.ok(files.length > 100, 'the scan found the server source');
  assert.deepEqual(rawLocaleSenders(files), []);
  assert.deepEqual(
    rawLocaleSenders([{ name: 'new-sender.ts', source: 'send(emailLocale(user.locale))' }]),
    ['new-sender.ts'],
    'a planted sender is caught',
  );
});
