import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { type HttpApiContext, handleApiRequest } from '../http-api.js';
import { signDmEmailUnsubscribeToken } from '../inbox-email-unsubscribe.js';
import { signWeeklyEmailToken } from '../weekly-email-links.js';
import { createInboxEmailUnsubscribeRoute, DM_STOP_PAGE_COPY } from './inbox-email-unsubscribe.js';
import { createWeeklyEmailRoute, WEEKLY_STOP_PAGE_COPY } from './weekly-email.js';

const SECRET = 'test-only-weekly-route-secret';
const STOP = '/api/weekly-email/unsubscribe';
const RESTART = '/api/weekly-email/restart';
const DM = '/api/inbox/email/unsubscribe';
const stopToken = signWeeklyEmailToken('stop', 'user_123', SECRET);
const restartToken = signWeeklyEmailToken('restart', 'user_123', SECRET);
const dmToken = signDmEmailUnsubscribeToken('user_123', SECRET);

type Hints = { locale: string | null; lastUsedLocale: string | null };

function harness(
  options: {
    secret?: string;
    initialized?: boolean;
    hints?: Hints | null;
    lookup?: () => Promise<Hints | null>;
  } = {},
) {
  const preferences: Record<string, boolean> = {
    weeklyEmail: true,
    inboxEmail: true,
    correspondenceTurnDigest: true,
  };
  const writes: unknown[][] = [];
  const update = async (id: string, key: string, value: boolean) => {
    writes.push([id, key, value]);
    if (id !== 'user_123') return null;
    preferences[key] = value;
    return { id };
  };
  const deps = {
    env: { MISTBOARD_ENGINE_SECRET: 'secret' in options ? options.secret : SECRET },
    isInitialized: () => options.initialized ?? true,
    languageHints: options.lookup ?? (async () => options.hints ?? null),
    updatePreference: update,
  };
  const handlers = [createWeeklyEmailRoute(deps), createInboxEmailUnsubscribeRoute(deps)];
  async function call(
    method: string,
    path: string,
    token: string | null,
    { body = '', language = '' } = {},
  ) {
    const url = new URL(path, 'https://mistboard.example');
    if (token !== null) url.searchParams.set('t', token);
    const request = Object.assign(Readable.from([body]), {
      method,
      url: url.pathname + url.search,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(language ? { 'accept-language': language } : {}),
      },
    }) as unknown as IncomingMessage;
    const captured = { status: 0, headers: {} as Record<string, string>, body: '' };
    const response = {
      writeHead(status: number, headers: Record<string, string>) {
        captured.status = status;
        captured.headers = headers;
        return this;
      },
      end(value = '') {
        captured.body = value;
      },
    } as unknown as ServerResponse;
    let handled = false;
    for (const handler of handlers) {
      handled ||= await handler.tryHandle({}, request, response, url.pathname, url);
    }
    assert.equal(handled, true);
    return captured;
  }
  return { call, writes, preferences };
}

function formTarget(html: string): { path: string; token: string } {
  const action = /<form method="post" action="([^"?]+)\?t=([^"]+)">/.exec(html);
  assert.ok(action, 'page has a form');
  return { path: action[1]!, token: decodeURIComponent(action[2]!) };
}

test('opening the stop link asks and changes nothing', async () => {
  const h = harness();
  const page = await h.call('GET', STOP, stopToken);
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1>Stop the weekly email\?<\/h1>/);
  assert.match(
    page.body,
    /This turns off the weekly email only\. Sign-in codes still come, and emails about your games and messages stay as you set them\./,
  );
  assert.match(page.body, />Keep it<\/a>/);
  assert.equal(page.body.match(/<button/g)?.length, 1);
  assert.deepEqual(formTarget(page.body), { path: STOP, token: stopToken });
  assert.deepEqual(h.writes, []);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-robots-tag'], 'noindex');
  assert.match(page.headers['content-security-policy']!, /default-src 'none'/);
  assert.doesNotMatch(page.body, /<script/);

  assert.equal((await h.call('GET', RESTART, restartToken)).status, 303);
  assert.deepEqual(h.writes, []);
});

test('the page stops it, then turns it back on, touching no other setting', async () => {
  const h = harness();
  const ask = formTarget((await h.call('GET', STOP, stopToken)).body);
  const stopped = await h.call('POST', ask.path, ask.token);
  assert.equal(stopped.status, 200);
  assert.match(stopped.body, /<h1>The weekly email is off<\/h1>/);
  assert.match(stopped.body, />Turn it back on<\/button>/);
  assert.deepEqual(h.preferences, {
    weeklyEmail: false,
    inboxEmail: true,
    correspondenceTurnDigest: true,
  });

  const again = formTarget(stopped.body);
  assert.equal(again.path, RESTART);
  const restarted = await h.call('POST', again.path, again.token);
  assert.equal(restarted.status, 200);
  assert.match(restarted.body, /The weekly email is back on/);
  assert.deepEqual(h.preferences, {
    weeklyEmail: true,
    inboxEmail: true,
    correspondenceTurnDigest: true,
  });
});

test("a mail provider's one-click POST only ever stops, however often or whatever it says", async () => {
  const h = harness();
  for (const body of ['List-Unsubscribe=One-Click', '', 'weeklyEmail=true&action=restart']) {
    assert.equal((await h.call('POST', STOP, stopToken, { body })).status, 200);
    assert.equal(h.preferences.weeklyEmail, false);
  }
  assert.ok(h.writes.every((write) => write[1] === 'weeklyEmail' && write[2] === false));
});

test('stop, restart and message-email tokens never stand in for each other', async () => {
  const h = harness();
  for (const [path, tokens] of [
    [STOP, [restartToken, dmToken]],
    [RESTART, [stopToken, dmToken]],
    [DM, [stopToken, restartToken]],
  ] as const) {
    for (const token of [...tokens, `${stopToken}x`, 'garbage', '', null]) {
      assert.equal((await h.call('POST', path, token)).status, 400, `${path} ${token}`);
    }
  }
  const signedElsewhere = signWeeklyEmailToken('stop', 'user_123', 'another-secret');
  assert.equal((await h.call('POST', STOP, signedElsewhere)).status, 400);
  assert.deepEqual(h.writes, []);
  const unknown = signWeeklyEmailToken('stop', 'user_unknown', SECRET);
  assert.equal((await h.call('POST', STOP, unknown)).status, 400);
});

test('no secret, no database and other methods fail closed', async () => {
  const unsigned = harness({ secret: undefined });
  assert.equal((await unsigned.call('POST', STOP, stopToken)).status, 503);
  const offline = harness({ initialized: false });
  assert.equal((await offline.call('GET', STOP, stopToken)).status, 200);
  assert.equal((await offline.call('POST', STOP, stopToken)).status, 503);
  assert.equal((await offline.call('POST', RESTART, restartToken)).status, 503);
  assert.equal((await offline.call('PUT', STOP, stopToken)).status, 405);
  assert.deepEqual([...unsigned.writes, ...offline.writes], []);
});

test('both stop pages speak the language the account uses', async () => {
  for (const lang of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const h = harness({ hints: { locale: lang, lastUsedLocale: 'en' } });
    // The stored language wins over the browser's.
    const language = lang === 'en' ? 'zh-CN' : 'en-US';
    const ask = await h.call('GET', STOP, stopToken, { language });
    assert.ok(ask.body.includes(`<html lang="${lang}">`));
    assert.ok(ask.body.includes(`<h1>${WEEKLY_STOP_PAGE_COPY[lang].ask.title}</h1>`));
    const dm = await h.call('GET', DM, dmToken, { language });
    assert.ok(dm.body.includes(`>${DM_STOP_PAGE_COPY[lang].stop}</button>`));
    const dmStopped = await h.call('POST', DM, dmToken, { language });
    assert.ok(dmStopped.body.includes(DM_STOP_PAGE_COPY[lang].stopped));
    const stopped = await h.call('POST', STOP, stopToken, { language });
    assert.ok(stopped.body.includes(WEEKLY_STOP_PAGE_COPY[lang].stopped.body));
  }
});

test('with no stored language the browser decides, and a failed read still stops', async () => {
  const h = harness();
  const lang = async (language: string) =>
    /<html lang="([^"]+)">/.exec((await h.call('GET', STOP, 'bad', { language })).body)?.[1];
  assert.equal(await lang(''), 'en');
  assert.equal(await lang('de-DE,zh;q=0.5'), 'en');
  assert.equal(await lang('zh-CN,zh;q=0.9'), 'zh-Hans');
  assert.equal(await lang('zh-TW'), 'zh-Hant');
  assert.equal(await lang('"><script>alert(1)</script>'), 'en');

  const failing = harness({
    lookup: async () => {
      throw new Error('read failed');
    },
  });
  assert.equal((await failing.call('POST', STOP, stopToken)).status, 200);
  assert.equal(failing.preferences.weeklyEmail, false);
});

test('page copy is complete in three languages, with no em dashes', () => {
  const leaves = (value: unknown): string[] =>
    typeof value === 'string' ? [value] : Object.values(value as object).flatMap(leaves);
  for (const table of [WEEKLY_STOP_PAGE_COPY, DM_STOP_PAGE_COPY]) {
    for (const [lang, copy] of Object.entries(table)) {
      assert.equal(leaves(copy).length, leaves(table.en).length);
      for (const value of leaves(copy)) {
        assert.ok(value.trim());
        assert.doesNotMatch(value, /—/);
        assert.equal(/\p{Script=Han}/u.test(value), lang !== 'en', value);
      }
    }
  }
});

test('the API dispatcher reaches the weekly email pages', async () => {
  let status = 0;
  let body = '';
  const response = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    setHeader() {},
    end(value = '') {
      body = String(value);
    },
  } as unknown as ServerResponse;
  await handleApiRequest(
    {} as HttpApiContext,
    Object.assign(Readable.from(['']), {
      method: 'GET',
      url: `${STOP}?t=bad`,
      headers: {},
    }) as unknown as IncomingMessage,
    response,
  );
  assert.ok(status === 400 || status === 503, String(status));
  assert.match(body, /<h1>/);
});
