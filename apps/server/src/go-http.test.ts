import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { GO_RULES_PAGE_META, guardGoHttpRead } from './go-http.js';
import { goTenant } from './go-tenant.js';
import { handleApiRequest } from './http-api.js';
import { close, getPool, init } from './persistence-db.js';
import type { HttpApiContext } from './routes/lib.js';
import { createHttpRequestHandler } from './server-http.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from './variant-tenant/runtime.js';

// A finished Go game between an admin and the bot (#1231). The handles stand in
// for everything a stranger must not learn: who played, and that it happened.
const SECRET = 'GO-ADMIN-HANDLE-MUST-STAY-PRIVATE';
const REAL = 'go_11111111-1111-4111-8111-111111111111';
const MADE_UP = 'go_00000000-0000-4000-8000-000000000000';
const FLAG = 'MISTBOARD_GO_ENABLED';

/** The stored log of REAL: Black plays tengen, White answers, White resigns. */
function finishedLog(): readonly unknown[] {
  const created = createTenantRuntimeRoom(goTenant, REAL, {
    now: 1_000,
    timeControl: { initialMs: 60_000, incrementMs: 1_000 },
  });
  assert.ok(created.ok);
  const live = created.room;
  let at = 1_100;
  for (const seat of goTenant.colors) {
    appendTenantRuntimeEvent(goTenant, live, {
      type: 'seat-assigned',
      at: at++,
      roomId: REAL,
      seat,
      clientId: `${seat}-player`,
    });
  }
  for (const [color, point] of [
    ['black', 40],
    ['white', 30],
  ] as const) {
    const appended = appendTenantRuntimeEvent(goTenant, live, {
      type: 'move-played',
      at: at++,
      roomId: REAL,
      color,
      move: { type: 'place', point },
    });
    assert.notEqual(appended, -1);
  }
  appendTenantRuntimeEvent(goTenant, live, {
    type: 'seat-resigned',
    at: at++,
    roomId: REAL,
    color: 'white',
  });
  assert.equal(live.projection.state.status.type, 'finished');
  return live.events;
}

function reads(id: string): string[] {
  const embed = (link: string) => `/api/oembed?url=${encodeURIComponent(link)}`;
  return [
    // The two that served a stranger the players and result before the guard.
    embed(`https://mistboard.com/room/${id}`),
    `/og/game/${id}.png`,
    // A language, good or bad, is read only after admission: a refused caller
    // gets the same 404 and never the 400 that would say the room exists.
    `/og/game/${id}.png?lang=zh-hant`,
    `/og/game/${id}.png?lang=fr`,
    `/api/games/${id}`,
    `/api/games/${id}/events`,
    `/api/games/${id}/export.json`,
    `/api/games/${id}/export.pgn`,
    `/api/games/${id}/export.sgf`,
    `/api/games/${id}/crosstable`,
    `/api/games/${id}/review`,
    `/api/games/${id}/artifacts?type=live-engine-decision`,
    `/api/go/games/${id}`,
    `/api/go/games/${id}/analysis`,
    `/api/go/games/${id}/decisions`,
    `/api/go/games/${id}/analysis/jobs/job-1`,
    `/api/rooms/${id}`,
    `/api/chat/game/${id}`,
    `/api/watch?room=${id}`,
    embed(`https://mistboard.com/game/${id}`),
    embed(`https://mistboard.com/go/game/${id}`),
    embed(`https://mistboard.com/embed/game/${id}`),
    `/room/${id}`,
    `/game/${id}`,
    `/go/game/${id}`,
    `/embed/game/${id}`,
  ];
}

async function invoke(
  run: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
  url: string,
  signedIn: boolean,
) {
  const headers: Record<string, unknown> = {};
  let status = 0;
  let body = '';
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const request = {
    method: 'GET',
    url,
    headers: signedIn ? { cookie: 'mistboard_session=fixture.token' } : {},
  } as IncomingMessage;
  const response = Object.assign(
    new Writable({
      write(chunk, _encoding, callback) {
        body += chunk.toString();
        callback();
      },
    }),
    {
      setHeader(key: string, value: unknown) {
        headers[key.toLowerCase()] = value;
        return this;
      },
      writeHead(code: number, values: Record<string, unknown> = {}) {
        status = code;
        for (const [key, value] of Object.entries(values ?? {})) headers[key.toLowerCase()] = value;
        return this;
      },
    },
  ) as unknown as ServerResponse;
  response.on('finish', finish);
  await run(request, response);
  await done;
  return { status, body, headers };
}

async function fixture(t: TestContext, role: 'admin' | 'player' | null) {
  const previous = process.env[FLAG];
  delete process.env[FLAG];
  const staticDir = await mkdtemp(join(tmpdir(), 'go-shell-'));
  await writeFile(
    join(staticDir, 'index.html'),
    '<!doctype html><html><head><title>Shell fixture</title></head><body><div id="app"></div></body></html>',
  );
  t.after(async () => {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
    await close();
    await rm(staticDir, { recursive: true, force: true });
  });
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  const gameReads: string[] = [];
  t.mock.method(getPool(), 'query', async (sql: string, params: unknown[]) => {
    if (sql.includes('UPDATE account_sessions')) {
      return { rows: role ? [{ id: 'fixture', handle: 'fixture', account_role: role }] : [] };
    }
    gameReads.push(sql);
    if (sql.includes('FROM events WHERE room_id = $1') && params[0] === REAL) {
      return { rows: finishedLog().map((payload) => ({ payload })) };
    }
    if (sql.includes('SELECT games.room_id') && params[0] === REAL) {
      return {
        rows: [
          {
            room_id: REAL,
            variant: 'go',
            mode: 'pve',
            result: 'black-wins',
            termination: 'resignation',
            ply_count: 2,
            started_at: new Date(0),
            ended_at: new Date(1),
            white_name: SECRET,
            black_name: SECRET,
            time_control: null,
            visibility: 'public',
          },
        ],
      };
    }
    return { rows: [] };
  });
  const context = {
    rooms: new Map(),
    inMemoryGameSummary: () => null,
    abandonRoom: () => assert.fail('Go room action escaped the guard'),
  } as unknown as HttpApiContext;
  const handler = createHttpRequestHandler({
    ...context,
    publicHost: 'https://mistboard.com',
    staticDir,
    drainController: { isDraining: () => false },
  } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
  return { context, handler, gameReads };
}

const CLOSED = '{"error":"not_found"}';

for (const role of [null, 'player'] as const) {
  test(`Go HTTP reads: a ${role ?? 'signed-out visitor'} gets the unknown-id answer for a real finished room`, async (t) => {
    const { handler, gameReads } = await fixture(t, role);
    for (const id of [REAL, MADE_UP]) {
      for (const path of reads(id)) {
        const result = await invoke(handler, path, role !== null);
        // The whole payload: a real room answers byte for byte like a made-up id.
        assert.equal(result.status, 404, `${path}: ${result.body.slice(0, 120)}`);
        assert.equal(result.body, CLOSED, path);
        assert.ok(!result.body.includes(SECRET), `${path}: leaked a handle`);
        assert.equal(result.headers['cache-control'], 'no-store', path);
      }
    }
    assert.deepEqual(gameReads, [], 'a refused Go read loaded the game');
    // The API dispatcher is a boundary on its own, for callers that skip the page preflight.
    const direct = await invoke(
      (req, res) => handleApiRequest({ rooms: new Map() } as unknown as HttpApiContext, req, res),
      `/api/games/${REAL}/crosstable`,
      role !== null,
    );
    assert.equal(direct.status, 404);
    assert.equal(direct.body, CLOSED);
  });
}

// The live feed takes ?room= as the game the caller already shows, never one to
// load (ffqBanqiHttpTarget), so it is outside the guard: naming a Go room there
// must say nothing a made-up id would not, and read no game.
test('Go HTTP reads: the live feed answers a real Go room exactly as a made-up one', async (t) => {
  const { handler, gameReads } = await fixture(t, null);
  const answers = [];
  for (const id of [REAL, MADE_UP]) {
    const result = await invoke(handler, `/api/watch/live?room=${id}`, false);
    assert.equal(result.status, 200);
    const { now: _now, ...said } = JSON.parse(result.body);
    answers.push(said);
  }
  assert.deepEqual(answers[0], { channel: 'top', featured: null });
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(gameReads, [], 'the live feed loaded the named Go game');
});

test('Go HTTP reads: an admin passes to the room reads and gets the card privately, never the embed', async (t) => {
  const { context, handler } = await fixture(t, 'admin');
  const embed = await invoke(
    handler,
    `/api/oembed?url=${encodeURIComponent(`https://mistboard.com/room/${REAL}`)}`,
    true,
  );
  assert.equal(embed.status, 404);
  assert.equal(embed.body, CLOSED);
  // The card is drawn for the admin, as the review page is, and no shared
  // cache may keep it for the next visitor.
  const card = await invoke(handler, `/og/game/${REAL}.png`, true);
  assert.equal(card.status, 200, card.body.slice(0, 120));
  assert.equal(card.headers['content-type'], 'image/png');
  assert.equal(card.headers['cache-control'], 'private, no-store');
  // The card in each zh script, the way the web link asks for it, and a 400
  // for a language the card is not drawn in, as the article cards answer.
  for (const lang of ['zh-hans', 'zh-hant']) {
    const localized = await invoke(handler, `/og/game/${REAL}.png?v=1&lang=${lang}`, true);
    assert.equal(localized.status, 200, `${lang}: ${localized.body.slice(0, 120)}`);
    assert.equal(localized.headers['content-type'], 'image/png', lang);
    assert.equal(localized.headers['cache-control'], 'private, no-store', lang);
  }
  for (const lang of ['fr', 'zh', 'en', '']) {
    const refused = await invoke(handler, `/og/game/${REAL}.png?lang=${lang}`, true);
    assert.equal(refused.status, 400, lang);
    assert.equal(refused.body, 'lang must be zh-hans or zh-hant', lang);
  }
  // An admin asking for a made-up id gets the default image, not a card.
  const unknown = await invoke(handler, `/og/game/${MADE_UP}.png`, true);
  assert.equal(unknown.status, 302);
  for (const path of [
    `/api/games/${REAL}/events`,
    `/room/${REAL}`,
    `/api/chat/game/${REAL}`,
    `/go/game/${REAL}`,
    `/api/go/games/${REAL}`,
    `/api/go/games/${REAL}/analysis`,
  ]) {
    const headers = new Map<string, unknown>();
    const response = {
      setHeader: (key: string, value: unknown) => headers.set(key.toLowerCase(), value),
    } as unknown as ServerResponse;
    const handled = await guardGoHttpRead(
      context,
      { method: 'GET', headers: { cookie: 'mistboard_session=fixture.token' } } as IncomingMessage,
      response,
      new URL(path, 'http://localhost'),
    );
    assert.equal(handled, false, path);
    assert.equal(headers.get('cache-control'), 'no-store', path);
  }
});

test('Go HTTP reads: other rooms pass untouched, with no account read', async (t) => {
  const { context } = await fixture(t, 'admin');
  let sessionReads = 0;
  t.mock.method(getPool(), 'query', async () => {
    sessionReads++;
    return { rows: [] };
  });
  for (const path of [
    '/api/games/xq_123/events',
    '/room/jq_123',
    '/og/game/gomoku_123.png',
    `/api/oembed?url=${encodeURIComponent('https://mistboard.com/room/xq_123')}`,
    '/api/games/recent',
  ]) {
    const headers = new Map<string, unknown>();
    const response = {
      setHeader: (key: string, value: unknown) => headers.set(key, value),
    } as unknown as ServerResponse;
    const handled = await guardGoHttpRead(
      context,
      { method: 'GET', headers: { cookie: 'mistboard_session=fixture.token' } } as IncomingMessage,
      response,
      new URL(path, 'http://localhost'),
    );
    assert.equal(handled, false, path);
    assert.equal(headers.size, 0, path);
  }
  assert.equal(sessionReads, 0);
});

const GO_RULES_WORDS = ['How to play Go', 'Go (9x9)', 'mistboard-go-rules'];

for (const role of [null, 'player'] as const) {
  test(`Go rules page: a ${role ?? 'signed-out visitor'} gets the plain not-found shell`, async (t) => {
    const { handler, gameReads } = await fixture(t, role);
    for (const path of ['/rules/go', '/zh-hans/rules/go', '/zh-hant/rules/go']) {
      const result = await invoke(handler, path, role !== null);
      assert.equal(result.status, 404, path);
      assert.match(result.body, /Page not found/, path);
      for (const word of GO_RULES_WORDS) assert.ok(!result.body.includes(word), `${path}: ${word}`);
      assert.equal(result.headers['cache-control'], 'no-store', path);
      assert.equal(result.headers['x-robots-tag'], 'noindex', path);
    }
    assert.deepEqual(gameReads, []);
  });
}

test('Go rules page: an admin gets the marked shell in English and both Chinese scripts, uncached and noindex', async (t) => {
  const { handler } = await fixture(t, 'admin');
  for (const path of ['/rules/go', '/zh-hans/rules/go', '/zh-hant/rules/go']) {
    const page = await invoke(handler, path, true);
    assert.equal(page.status, 200, path);
    assert.ok(
      page.body.includes(GO_RULES_PAGE_META),
      `${path}: the client mounts the page only under the marker`,
    );
    assert.match(page.body, /<meta name="robots" content="noindex, nofollow">/, path);
    assert.equal(page.headers['cache-control'], 'no-store', path);
    assert.equal(page.headers['x-robots-tag'], 'noindex', path);
  }
});
