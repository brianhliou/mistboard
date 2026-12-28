import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { WeeklyEmailRecipient } from './persistence-weekly-email.js';
import type { TransactionalEmail } from './send-email.js';
import type { WeeklyEmailDeps } from './weekly-email.js';
import type { WeeklyEmailIssue } from './weekly-email-issues.js';

// This process never has a configured provider. Each send below is injected.
delete process.env.RESEND_API_KEY;
delete process.env.MISTBOARD_AUTH_EMAIL_FROM;
delete process.env.RESEND_FROM_EMAIL;
const {
  dueWeeklyIssue,
  dueWeeklyRuns,
  sweepWeeklyEmail,
  WEEKLY_EMAIL_BACKOFF_MS,
  WEEKLY_EMAIL_BATCH,
  WEEKLY_EMAIL_GAP_MS,
  WEEKLY_EMAIL_RETRY_MS,
  WEEKLY_EMAIL_TRIAL_HANDLE,
  weeklyEmail,
  weeklyEmailEnabled,
} = await import('./weekly-email.js');
const { articleForEmail } = await import('./article-meta.js');
const { WEEKLY_EMAIL_ISSUES } = await import('./weekly-email-issues.js');
const { weeklyEmailUnsubscribe } = await import('./weekly-email-links.js');

const HOUR = 60 * 60 * 1000;
const sendAt = new Date('2026-11-06T16:00:00Z');
const now = new Date(sendAt.getTime() + HOUR);
const ADDRESS = '1 Sample Street, Sampletown';
const PROBLEM = '/study/abcd1234/efgh5678';
const ENV = {
  MISTBOARD_WEEKLY_EMAIL_ENABLED: '1',
  MISTBOARD_AUTH_EMAIL_FROM: 'play@example.com',
  MISTBOARD_ENGINE_SECRET: 'test-only-weekly-signing-key',
  MISTBOARD_POSTAL_ADDRESS: ADDRESS,
};

function issue(overrides: Partial<WeeklyEmailIssue> = {}): WeeklyEmailIssue {
  return {
    ...WEEKLY_EMAIL_ISSUES[0]!,
    id: 'test',
    sendAt: sendAt.toISOString(),
    approved: true,
    trials: [],
    ...overrides,
  };
}

function recipient(userId: string, locale: string | null = 'en'): WeeklyEmailRecipient {
  return { userId, email: `${userId}@example.com`, locale, lastUsedLocale: null };
}

function harness(overrides: Partial<WeeklyEmailDeps> = {}) {
  const sent: TransactionalEmail[] = [];
  const released: unknown[][] = [];
  const events: string[] = [];
  const reserved = new Set<string>();
  const deps: WeeklyEmailDeps = {
    enabled: true,
    fromAddress: 'Mistboard <play@example.com>',
    postalAddress: ADDRESS,
    issues: [issue()],
    problemPath: async () => PROBLEM,
    listRecipients: async () => {
      events.push('list');
      return [recipient('a'), recipient('b')].filter((r) => !reserved.has(r.userId));
    },
    unsubscribe: (userId) => weeklyEmailUnsubscribe(userId, ENV),
    send: async (message) => {
      events.push(`send ${message.to[0]}`);
      sent.push(message);
      return { ok: true };
    },
    reserve: async (_issueId, userId) => {
      events.push(`reserve ${userId}`);
      reserved.add(userId);
      return true;
    },
    release: async (...args) => {
      released.push(args);
    },
    wait: async (ms) => {
      events.push(`wait ${ms}`);
    },
    ...overrides,
  };
  return { deps, sent, released, events };
}

test('every setting is required, and each missing one turns the weekly email off', () => {
  assert.equal(weeklyEmailEnabled(ENV, true), true);
  assert.equal(weeklyEmailEnabled(ENV, false), false);
  for (const key of Object.keys(ENV) as (keyof typeof ENV)[]) {
    assert.equal(weeklyEmailEnabled({ ...ENV, [key]: undefined }, true), false, `${key} missing`);
    assert.equal(weeklyEmailEnabled({ ...ENV, [key]: '  ' }, true), false, `${key} blank`);
  }
  assert.equal(weeklyEmailEnabled({ ...ENV, MISTBOARD_WEEKLY_EMAIL_ENABLED: 'true' }, true), false);
});

test('a disabled or unaddressed sender never lists, reserves or sends', async () => {
  for (const off of [{ enabled: false }, { fromAddress: '' }, { postalAddress: '' }]) {
    const h = harness(off);
    await sweepWeeklyEmail(now, h.deps);
    assert.deepEqual(h.events, [], JSON.stringify(off));
  }
  // With nothing injected the process settings decide, and here there are none.
  const { enabled: _enabled, ...rest } = harness().deps;
  await sweepWeeklyEmail(now, { ...rest, listRecipients: async () => assert.fail('listed') });
});

test('an issue is due only when approved, and only for 48 hours from its time', () => {
  const at = (ms: number) => new Date(sendAt.getTime() + ms);
  assert.equal(dueWeeklyIssue(at(-1), [issue()]), null);
  assert.equal(dueWeeklyIssue(at(0), [issue()])?.id, 'test');
  assert.equal(dueWeeklyIssue(at(48 * HOUR - 1), [issue()])?.id, 'test');
  assert.equal(dueWeeklyIssue(at(48 * HOUR), [issue()]), null);
  assert.equal(dueWeeklyIssue(at(0), [issue({ approved: false })]), null);
  assert.equal(dueWeeklyIssue(at(0), [issue({ sendAt: 'soon' })]), null);
  const newer = issue({ id: 'newer', sendAt: at(24 * HOUR).toISOString() });
  assert.equal(dueWeeklyIssue(at(25 * HOUR), [newer, issue()])?.id, 'newer');
});

test('an unapproved or expired issue sends nothing', async () => {
  for (const issues of [
    [issue({ approved: false })],
    [issue({ sendAt: new Date(now.getTime() - 49 * HOUR).toISOString() })],
    [issue({ sendAt: new Date(now.getTime() + 1).toISOString() })],
    [],
  ]) {
    const h = harness({ issues });
    await sweepWeeklyEmail(now, h.deps);
    assert.deepEqual(h.events, []);
  }
});

test('each send waits its turn, is reserved first, and carries the one-click headers', async () => {
  const h = harness();
  await sweepWeeklyEmail(now, h.deps);
  const wait = `wait ${WEEKLY_EMAIL_GAP_MS}`;
  assert.deepEqual(h.events, [
    'list',
    wait,
    'reserve a',
    'send a@example.com',
    wait,
    'reserve b',
    'send b@example.com',
  ]);
  const { url } = weeklyEmailUnsubscribe('a', ENV);
  assert.deepEqual(h.sent[0]?.headers, {
    'List-Unsubscribe': `<${url}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
  assert.match(h.sent[0]!.text, /1 Sample Street, Sampletown/);
  // Well under the provider's two a second, and a pass that fits the minute tick.
  assert.ok(WEEKLY_EMAIL_GAP_MS >= 1000);
  assert.ok(WEEKLY_EMAIL_GAP_MS * WEEKLY_EMAIL_BATCH < 60_000);

  h.events.length = 0;
  await sweepWeeklyEmail(now, h.deps);
  assert.deepEqual(h.events, ['list'], 'a second pass has nobody left');
});

test('a player who stopped after the list was made gets nothing', async () => {
  const h = harness({ reserve: async (_issue, userId) => userId !== 'a' });
  await sweepWeeklyEmail(now, h.deps);
  assert.deepEqual(
    h.sent.map((message) => message.to[0]),
    ['b@example.com'],
  );
});

test('only a definite refusal frees the reservation; a lost reply never does', async () => {
  for (const [statusCode, delay] of [
    [422, WEEKLY_EMAIL_RETRY_MS],
    [408, null],
    [500, null],
    [undefined, null],
  ] as const) {
    const h = harness({ send: async () => ({ ok: false, statusCode }) });
    await sweepWeeklyEmail(now, h.deps);
    assert.deepEqual(
      h.released,
      delay === null ? [] : ['a', 'b'].map((id) => ['test', id, new Date(now.getTime() + delay)]),
      `status ${statusCode}`,
    );
  }
});

test('a rate limit or a closed account stops the pass and backs off briefly', async () => {
  for (const statusCode of [401, 403, 429]) {
    let sends = 0;
    const h = harness({
      send: async () => {
        sends++;
        return { ok: false, statusCode };
      },
    });
    await sweepWeeklyEmail(now, h.deps);
    assert.equal(sends, 1);
    assert.deepEqual(h.released, [
      ['test', 'a', new Date(now.getTime() + WEEKLY_EMAIL_BACKOFF_MS)],
    ]);
  }
});

test('one failing player does not stop the rest, and passes never overlap', async () => {
  const h = harness({
    reserve: async (_issue, userId) => {
      if (userId === 'a') throw new Error('write failed');
      return true;
    },
  });
  await sweepWeeklyEmail(now, h.deps);
  assert.equal(h.sent.length, 1);

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slow = harness({ wait: () => held });
  const first = sweepWeeklyEmail(now, slow.deps);
  await sweepWeeklyEmail(now, slow.deps);
  assert.deepEqual(slow.events, ['list']);
  release();
  await first;
  assert.equal(slow.sent.length, 2);
});

// ── The issues themselves ────────────────────────────────────────────────────

const LANGS = ['en', 'zh-Hans', 'zh-Hant'] as const;

test('every issue is complete in all three languages, with its pictures in the site', () => {
  const ids = new Set<string>();
  for (const entry of WEEKLY_EMAIL_ISSUES) {
    assert.match(entry.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(entry.id), `duplicate issue ${entry.id}`);
    ids.add(entry.id);
    assert.ok(Number.isFinite(Date.parse(entry.sendAt)), entry.sendAt);
    for (const path of Object.values(entry.links)) assert.match(path, /^\/[^/]/);
    for (const lang of LANGS) {
      const text = entry.text[lang];
      const strings = [
        text.subject,
        text.problem.board.alt,
        ...[text.problem, text.play].flatMap((item) => {
          assert.ok(item.paragraphs.length > 0);
          return [item.headline, item.button, ...item.paragraphs];
        }),
      ];
      for (const value of strings) {
        assert.ok(value.trim(), `${entry.id} ${lang}`);
        assert.doesNotMatch(value, /—/, 'no em dashes');
        assert.equal(/\p{Script=Han}/u.test(value), lang !== 'en', `${lang}: ${value}`);
      }
      const file = new URL(`../../web/public${text.problem.board.path}`, import.meta.url);
      assert.ok(existsSync(fileURLToPath(file)), text.problem.board.path);
    }
  }
});

test('the first issue waits for approval', () => {
  assert.equal(WEEKLY_EMAIL_ISSUES[0]?.approved, false);
});

test('every issue names an article that is live, in all three languages, before its first send', () => {
  for (const entry of WEEKLY_EMAIL_ISSUES) {
    const first = Math.min(...[entry.sendAt, ...entry.trials].map((time) => Date.parse(time)));
    assert.ok(Number.isFinite(first), entry.id);
    for (const lang of ['en', 'zh-hans', 'zh-hant'] as const) {
      const article = articleForEmail(entry.article, lang);
      assert.ok(article, `${entry.article} ${lang}`);
      assert.ok(article.liveAt < first, `${entry.article} is not live yet`);
      assert.equal(/\p{Script=Han}/u.test(article.title + article.summary), lang !== 'en');
      assert.doesNotMatch(article.title + article.summary, /—/);
    }
  }
  // The check bites: unknown, and translated into nothing.
  assert.equal(articleForEmail('no-such-article', 'en'), null);
});

test('nothing goes out while the problem cannot be opened', async () => {
  const h = harness({ problemPath: async () => null });
  await sweepWeeklyEmail(now, h.deps);
  assert.deepEqual([h.sent.length, h.events], [0, []]);
});

test('a trial goes to one account under its own name, approved or not', async () => {
  const trialled = issue({ approved: false, trials: [sendAt.toISOString()] });
  assert.equal(dueWeeklyIssue(now, [trialled]), null);
  const asked: unknown[] = [];
  const h = harness({
    issues: [trialled],
    listRecipients: async (query) => {
      asked.push(['list', query.issueId, query.onlyHandle]);
      return [recipient('brian')];
    },
    reserve: async (id, _userId, _at, onlyHandle) => {
      asked.push(['reserve', id, onlyHandle]);
      return true;
    },
  });
  await sweepWeeklyEmail(now, h.deps);
  assert.deepEqual(asked, [
    ['list', 'test-trial-1', WEEKLY_EMAIL_TRIAL_HANDLE],
    ['reserve', 'test-trial-1', WEEKLY_EMAIL_TRIAL_HANDLE],
  ]);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0]!.subject, /^\[Test 1\] A mate in 3/);
  assert.equal(dueWeeklyRuns(new Date(sendAt.getTime() + 48 * HOUR), [trialled]).length, 0);
});

test('no run reaches everyone without approval, whatever the trials say', () => {
  for (let hour = 0; hour < 24 * 60; hour += 6) {
    const at = new Date(Date.parse('2026-12-20T00:00:00Z') + hour * HOUR);
    for (const run of dueWeeklyRuns(at)) {
      assert.ok(run.issue.approved || run.onlyHandle === WEEKLY_EMAIL_TRIAL_HANDLE);
    }
  }
  const real = dueWeeklyRuns(now, [issue({ trials: [sendAt.toISOString()] })]);
  assert.deepEqual(
    real.map((run) => [run.deliveryId, run.onlyHandle, run.subjectPrefix]),
    [
      ['test', null, ''],
      ['test-trial-1', WEEKLY_EMAIL_TRIAL_HANDLE, '[Test 1] '],
    ],
  );
});

test('the article section leads with its own linked picture, title and summary', () => {
  const input = {
    unsubscribeUrl: 'https://mistboard.com/stop',
    postalAddress: ADDRESS,
    problemPath: PROBLEM,
  };
  for (const lang of LANGS) {
    const { html, text } = weeklyEmail(issue(), input, lang);
    const article = articleForEmail(
      'taiwan-xiangqi-championship-2026',
      lang === 'en' ? 'en' : lang === 'zh-Hans' ? 'zh-hans' : 'zh-hant',
    )!;
    const picture = html.search(
      /<a href="[^"]*\/blog\/taiwan-xiangqi-championship-2026[^"]*"><img src="https:\/\/mistboard\.com\/thumb\/article\/taiwan-xiangqi-championship-2026\.png" width="480"/,
    );
    assert.ok(picture > 0);
    assert.ok(picture < html.indexOf(`>${article.title}</h2>`));
    assert.ok(text.includes(article.title) && text.includes(article.summary));
  }
});

test('the email carries its links, stop link, promise and address in each language', () => {
  const input = {
    unsubscribeUrl: weeklyEmailUnsubscribe('user_1', ENV).url,
    postalAddress: '<b>1 Sample</b> Street',
    problemPath: PROBLEM,
  };
  const copy = {
    en: ['Stop the weekly email', 'Sign-in codes and emails about your own games still come.', ''],
    'zh-Hans': ['停止每周邮件', '登录验证码', '/zh-hans'],
    'zh-Hant': ['停止每週郵件', '登入驗證碼', '/zh-hant'],
  } as const;
  for (const lang of LANGS) {
    const email = weeklyEmail(issue({ id: '001' }), input, lang);
    const [stop, promise, prefix] = copy[lang];
    assert.equal(email.subject, WEEKLY_EMAIL_ISSUES[0]!.text[lang].subject);
    for (const part of [email.text, email.html]) {
      assert.ok(part.includes(stop));
      assert.ok(part.includes(promise));
      assert.ok(part.includes(input.unsubscribeUrl));
      assert.doesNotMatch(part, /—/);
    }
    const tags = 'utm_source=mistboard&utm_medium=email&utm_campaign=weekly-001';
    assert.ok(
      email.text.includes(
        `https://mistboard.com${prefix}/blog/taiwan-xiangqi-championship-2026?${tags}`,
      ),
    );
    assert.ok(
      email.text.includes(`https://mistboard.com${prefix}/correspondence?play=host&${tags}`),
    );
    assert.match(
      email.html,
      /<img src="https:\/\/mistboard\.com\/weekly-email\/[^"]+" width="340" alt="[^"]+"/,
    );
    assert.ok(email.html.includes('Mistboard, &lt;b&gt;1 Sample&lt;/b&gt; Street'));
    assert.ok(!email.html.includes('<b>1 Sample'));
  }
  // Language unknown: both, one address.
  const both = weeklyEmail(issue(), input, 'bilingual');
  assert.ok(both.html.includes('Stop the weekly email') && both.html.includes('停止每周邮件'));
  assert.equal(both.text.split('1 Sample').length, 2);
});
