import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createUser,
  findUserByEmail,
  updateUserAccountPreference,
  updateUserLocale,
} from './persistence.js';
import { getPool } from './persistence-db.js';
import { createStudy, setChapterGamebook, updateStudyMeta } from './persistence-studies.js';
import { assert, definePersistenceTests, test } from './persistence-test-support.js';
import {
  listWeeklyEmailRecipients,
  releaseWeeklyEmail,
  reserveWeeklyEmail,
} from './persistence-weekly-email.js';
import { createWeeklyEmailRoute } from './routes/weekly-email.js';
import type { TransactionalEmail } from './send-email.js';
import { sweepWeeklyEmail, WEEKLY_EMAIL_RETRY_MS, weeklyProblemPath } from './weekly-email.js';
import { WEEKLY_EMAIL_ISSUES } from './weekly-email-issues.js';
import { signWeeklyEmailToken, weeklyEmailUnsubscribe } from './weekly-email-links.js';

const HOUR = 60 * 60 * 1000;
const now = new Date('2026-11-06T18:00:00Z');
const later = (hours: number) => new Date(now.getTime() + hours * HOUR);
const SECRET = 'test-only-weekly-persistence-key';

async function makeUser(id: string, options: { verified?: boolean; weekly?: boolean } = {}) {
  const user = await createUser({
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: options.verified === false ? null : now,
    handle: id,
    displayName: id,
    now,
  });
  if (options.weekly) await updateUserAccountPreference(id, 'weeklyEmail', true, now);
  return user;
}

async function recipients(
  issueId = 'one',
  at = now,
  limit = 40,
  onlyHandle: string | null = null,
): Promise<string[]> {
  return (await listWeeklyEmailRecipients({ issueId, now: at, limit, onlyHandle })).map(
    (r) => r.userId,
  );
}

function sweepDeps(sent: TransactionalEmail[]) {
  return {
    enabled: true,
    fromAddress: 'play@example.com',
    postalAddress: '1 Sample Street',
    issues: [
      {
        ...WEEKLY_EMAIL_ISSUES[0]!,
        id: 'one',
        approved: true,
        trials: [],
        sendAt: now.toISOString(),
      },
    ],
    problemPath: async () => '/study/abcd1234/efgh5678',
    unsubscribe: (userId: string) =>
      weeklyEmailUnsubscribe(userId, { MISTBOARD_ENGINE_SECRET: SECRET }),
    send: async (message: TransactionalEmail) => {
      sent.push(message);
      return { ok: true as const };
    },
    wait: async () => {},
  };
}

definePersistenceTests('persistence weekly email', () => {
  test('persistence weekly email is opt-in: nothing stored, or anything but true, is off', async () => {
    const user = await makeUser('weekly-default');
    assert.equal(user.accountPreferences.weeklyEmail, false);
    for (const preferences of [
      {},
      { inboxEmail: true },
      { weeklyEmail: null },
      { weeklyEmail: 'true' },
      { weeklyEmail: 1 },
      { weeklyEmail: false },
    ]) {
      await getPool().query('UPDATE users SET account_preferences = $2::jsonb WHERE id = $1', [
        user.id,
        JSON.stringify(preferences),
      ]);
      const label = JSON.stringify(preferences);
      const stored = await findUserByEmail(user.email);
      assert.equal(stored?.accountPreferences.weeklyEmail, false, label);
      assert.deepEqual(await recipients(), [], label);
      assert.equal(await reserveWeeklyEmail('one', user.id, now, null), false, label);
    }
    await updateUserAccountPreference(user.id, 'weeklyEmail', true, now);
    assert.deepEqual(await recipients(), [user.id]);
  });

  test('persistence weekly email skips unverified, blocked and closed accounts', async () => {
    await makeUser('weekly-ok', { weekly: true });
    await makeUser('weekly-unticked');
    await makeUser('weekly-unverified', { weekly: true, verified: false });
    await makeUser('weekly-disabled', { weekly: true });
    await makeUser('weekly-closed', { weekly: true });
    await getPool().query(`UPDATE users SET play_disabled_at = $1 WHERE id = 'weekly-disabled'`, [
      now,
    ]);
    await getPool().query(`UPDATE users SET closed_at = $1 WHERE id = 'weekly-closed'`, [now]);
    assert.deepEqual(await recipients(), ['weekly-ok']);
    for (const id of ['unticked', 'unverified', 'disabled', 'closed']) {
      assert.equal(await reserveWeeklyEmail('one', `weekly-${id}`, now, null), false, id);
    }
  });

  test('persistence weekly email is reserved once per player per issue, even in a race', async () => {
    await makeUser('weekly-once', { weekly: true });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => reserveWeeklyEmail('one', 'weekly-once', now, null)),
    );
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await reserveWeeklyEmail('one', 'weekly-once', later(47), null), false);
    assert.deepEqual(await recipients('one', later(47)), []);
    assert.deepEqual(await recipients('two'), ['weekly-once']);
    assert.equal(await reserveWeeklyEmail('two', 'weekly-once', now, null), true);
  });

  test('persistence weekly email sends a trial to one admin with the box ticked, nobody else', async () => {
    const trial = (at = now) => recipients('one-trial-1', at, 40, 'weekly-owner');
    await makeUser('weekly-other', { weekly: true });
    await makeUser('weekly-owner', { weekly: true });
    // The handle alone is not enough: an ordinary account holding it gets nothing.
    assert.deepEqual(await trial(), []);
    assert.equal(
      await reserveWeeklyEmail('one-trial-1', 'weekly-owner', now, 'weekly-owner'),
      false,
    );
    await getPool().query(`UPDATE users SET account_role = 'admin' WHERE id LIKE 'weekly-o%'`);
    assert.deepEqual(await trial(), ['weekly-owner']);
    assert.equal(
      await reserveWeeklyEmail('one-trial-1', 'weekly-other', now, 'weekly-owner'),
      false,
    );
    assert.equal(
      await reserveWeeklyEmail('one-trial-1', 'weekly-owner', now, 'weekly-owner'),
      true,
    );
    assert.deepEqual(await trial(), []);
    // The real issue is still owed to both.
    assert.deepEqual(await recipients('one'), ['weekly-other', 'weekly-owner']);
    await updateUserAccountPreference('weekly-owner', 'weeklyEmail', false, now);
    assert.deepEqual(await recipients('one-trial-2', now, 40, 'weekly-owner'), []);
  });

  test('persistence weekly email links a problem only once a reader can open it unsolved', async () => {
    await makeUser('weekly-a');
    const name = 'Eyes on the Flooding Current';
    assert.equal(await weeklyProblemPath(name), null);
    const study = (await createStudy({
      slug: 'weekly-problems',
      ownerId: 'weekly-a',
      name: 'Weekly problems',
      description: '',
      visibility: 'private',
      chapter: { name, variant: 'xiangqi', orientation: 'red', root: { version: 1 } },
    }))!;
    const chapter = study.chapters[0]!.id;
    await setChapterGamebook(chapter, 'weekly-a', true);
    assert.equal(await weeklyProblemPath(name), null, 'private');
    await updateStudyMeta(study.id, 'weekly-a', { visibility: 'public' });
    assert.equal(await weeklyProblemPath(name), `/study/${study.id}/${chapter}`);
    assert.equal(await weeklyProblemPath('Another problem'), null);
    await setChapterGamebook(chapter, 'weekly-a', false);
    assert.equal(await weeklyProblemPath(name), null, 'solution showing');
  });

  test('persistence weekly email tries a refused address again only after its wait', async () => {
    await makeUser('weekly-refused', { weekly: true });
    assert.equal(await reserveWeeklyEmail('one', 'weekly-refused', now, null), true);
    await releaseWeeklyEmail('one', 'weekly-refused', later(6));
    assert.deepEqual(await recipients('one', later(5)), []);
    assert.equal(await reserveWeeklyEmail('one', 'weekly-refused', later(5), null), false);
    assert.deepEqual(await recipients('one', later(6)), ['weekly-refused']);
    assert.equal(await reserveWeeklyEmail('one', 'weekly-refused', later(6), null), true);
    assert.equal(await reserveWeeklyEmail('one', 'weekly-refused', later(12), null), false);
  });

  test('persistence weekly email goes out once, in batches, in each language', async () => {
    await makeUser('weekly-a', { weekly: true });
    await makeUser('weekly-b', { weekly: true });
    await updateUserLocale('weekly-a', 'en', now);
    await updateUserLocale('weekly-b', 'zh-Hant', now);
    assert.deepEqual(await recipients('one', now, 1), ['weekly-a']);
    const sent: TransactionalEmail[] = [];
    await sweepWeeklyEmail(now, sweepDeps(sent));
    assert.deepEqual(
      sent.map((message) => [message.to[0], message.subject]),
      [
        ['weekly-a@example.com', WEEKLY_EMAIL_ISSUES[0]!.text.en.subject],
        ['weekly-b@example.com', WEEKLY_EMAIL_ISSUES[0]!.text['zh-Hant'].subject],
      ],
    );
    await sweepWeeklyEmail(later(1), sweepDeps(sent));
    assert.equal(sent.length, 2);
  });

  test('persistence weekly email: stopping after the list is made means no email', async () => {
    await makeUser('weekly-a', { weekly: true });
    await makeUser('weekly-b', { weekly: true });
    const sent: TransactionalEmail[] = [];
    const deps = sweepDeps(sent);
    await sweepWeeklyEmail(now, {
      ...deps,
      send: async (message) => {
        // While the first email is on its way, the second player stops.
        await updateUserAccountPreference('weekly-b', 'weeklyEmail', false, now);
        return deps.send(message);
      },
    });
    assert.deepEqual(
      sent.map((message) => message.to[0]),
      ['weekly-a@example.com'],
    );
  });

  test('persistence weekly email: a refusal is retried, a lost reply is not', async () => {
    await makeUser('weekly-a', { weekly: true });
    const sent: TransactionalEmail[] = [];
    const deps = sweepDeps(sent);
    await sweepWeeklyEmail(now, { ...deps, send: async () => ({ ok: false, statusCode: 422 }) });
    const retryAt = new Date(now.getTime() + WEEKLY_EMAIL_RETRY_MS);
    await sweepWeeklyEmail(retryAt, {
      ...deps,
      send: async () => ({ ok: false, statusCode: 500 }),
    });
    await sweepWeeklyEmail(later(40), deps);
    assert.deepEqual(sent, []);
  });

  test('persistence weekly email stop and restart change that one setting', async () => {
    const user = await makeUser('weekly-stop', { weekly: true });
    const before = (await findUserByEmail(user.email))!.accountPreferences;
    const route = createWeeklyEmailRoute({ env: { MISTBOARD_ENGINE_SECRET: SECRET } });
    async function call(method: string, action: 'stop' | 'restart') {
      const path = action === 'stop' ? 'unsubscribe' : 'restart';
      const url = new URL(`https://mistboard.example/api/weekly-email/${path}`);
      url.searchParams.set('t', signWeeklyEmailToken(action, user.id, SECRET));
      let status = 0;
      const response = {
        writeHead(code: number) {
          status = code;
          return this;
        },
        end() {},
      } as unknown as ServerResponse;
      await route.tryHandle(
        {},
        { method, headers: {} } as IncomingMessage,
        response,
        url.pathname,
        url,
      );
      assert.equal(status, 200);
      return (await findUserByEmail(user.email))!;
    }
    assert.deepEqual((await call('GET', 'stop')).accountPreferences, before);
    const stopped = await call('POST', 'stop');
    assert.deepEqual(stopped.accountPreferences, {
      ...before,
      weeklyEmail: false,
      // Someone who stopped it is not offered it again.
      weeklyEmailOfferDismissed: true,
    });
    // Sign-in codes go to the address itself, which is as it was.
    assert.equal(stopped.email, user.email);
    assert.deepEqual(stopped.emailVerifiedAt, user.emailVerifiedAt);
    assert.deepEqual(await recipients(), []);
    assert.deepEqual((await call('POST', 'restart')).accountPreferences, before);
    assert.deepEqual(await recipients(), [user.id]);
  });
});
