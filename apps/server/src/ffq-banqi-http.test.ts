import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import {
  correspondenceTimeControl,
  createFFQBanqiDeal,
  gameSpecForId,
  parseHiddenPiecePgn,
  replayHiddenPieceRecord,
} from '@mistboard/game';
import { ffqBanqiHttpTarget, guardFFQBanqiHttpRead } from './ffq-banqi-http.js';
import type { FFQBanqiEvent } from './ffq-banqi-tenant.js';
import { handleApiRequest, routes } from './http-api.js';
import { close, getPool, init } from './persistence-db.js';
import { clearPresence } from './presence.js';
import type { HttpApiContext } from './routes/lib.js';
import { createHttpRequestHandler } from './server-http.js';
import { isSharedRoomSurfaceRequest } from './variant-room-surfaces.js';

const FLAG = 'MISTBOARD_FFQ_BANQI_ENABLED';
const SECRET = 'CANONICAL-FFQ-SETUP-MUST-STAY-SERVER-SECRET';
const PREFIXES = [
  '',
  'ffq-banqi/',
  'banqi/',
  'three-kingdoms-banqi/',
  'xiangqi/',
  'jieqi/',
  'dark-xiangqi/',
  'fortress-xiangqi/',
  'duck-xiangqi/',
  'atomic-xiangqi/',
  'crazyhouse-xiangqi/',
  'jungle/',
  'jungle-flip/',
  'xiangqi-mahjong/',
  'historical-xiangqi/',
];

function reads(id: string): Array<[string, string]> {
  const paths: Array<[string, string]> = [];
  for (const prefix of PREFIXES) {
    for (const suffix of [
      '',
      '/events',
      '/review',
      '/artifacts',
      '/export.json',
      '/export.pgn',
      '/export.json/extra',
      '/analysis',
      '/analysis/jobs/job',
      '/analysis/jobs/job/extra',
      '/analysis/extra',
      '/decisions',
      '/decisions/jobs/job',
      '/decisions/jobs/job/extra',
      '/decisions/extra',
      '/watch',
      '/crosstable',
      '/favorite',
    ]) {
      paths.push(['GET', `/api/${prefix}games/${id}${suffix}`]);
    }
    paths.push(['POST', `/api/${prefix}games/${id}/analysis`]);
    paths.push(['POST', `/api/${prefix}games/${id}/decisions`]);
    paths.push(['POST', `/api/${prefix}games/${id}/analysis/jobs/job`]);
    paths.push(['HEAD', `/api/${prefix}games/${id}/analysis`]);
    paths.push(['HEAD', `/api/${prefix}games/${id}/export.json`]);
    paths.push(['POST', `/api/${prefix}games/${id}/export.pgn`]);
    paths.push(['POST', `/api/${prefix}games/${id}/decisions`]);
    paths.push(['POST', `/api/${prefix}games/${id}/decisions/jobs/job`]);
    paths.push(['POST', `/api/${prefix}games/${id}/favorite`]);
    paths.push(['PUT', `/api/${prefix}games/${id}/favorite`]);
    paths.push(['DELETE', `/api/${prefix}games/${id}/favorite`]);
    paths.push(['GET', `/${prefix}game/${id}`]);
    paths.push(['GET', `/${prefix}room/${id}`]);
  }
  for (const path of [
    `/api/admin/games/${id}/artifacts?type=live-engine-decision`,
    `/api/admin/lifecycle?roomId=${id}`,
    `/api/chat/game/${id}`,
    `/api/chat/player/${id}`,
    `/og/game/${id}.png`,
    `/embed/game/${id}`,
    `/embed/tv?room=${id}`,
    `/api/watch/live?room=${id}`,
    `/watch?room=${id}`,
    `/api/oembed?url=${encodeURIComponent(`https://mistboard.com/game/${id}`)}`,
    `/api/oembed?url=${encodeURIComponent(`https://mistboard.com/banqi/game/${id}`)}`,
    `/api/oembed?url=${encodeURIComponent(`https://mistboard.com/embed/game/${id}`)}`,
    `/api/oembed?url=${encodeURIComponent(`https://mistboard.com/room/${id}`)}`,
    `/room/${id}/`,
    `/room/${id}/?from=invite&seat=red`,
    `/room/${id}/unsupported`,
  ])
    paths.push(['GET', path]);
  paths.push(['POST', `/api/rooms/${id}/abandon`]);
  paths.push(['POST', `/api/chat/game/${id}`]);
  paths.push(['POST', `/api/chat/player/${id}`]);
  paths.push(['POST', `/api/chat/player/${id}/report`]);
  paths.push(['POST', `/api/chat/player/${id}/hide`]);
  paths.push(['GET', `/api/chat/player/${id}/hide`]);
  paths.push(['HEAD', `/api/games/${id}/events`]);
  return paths;
}

async function invoke(
  run: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
  method: string,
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
    method,
    url,
    headers: signedIn ? { cookie: 'mistboard_session=fixture.token' } : {},
  } as IncomingMessage;
  // A real writable lets the authorized shell exercise the static handler
  // without opening a listening socket. Refusals and APIs use the same sink.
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
        for (const [key, value] of Object.entries(values)) headers[key.toLowerCase()] = value;
        return this;
      },
    },
  ) as unknown as ServerResponse;
  response.on('finish', finish);
  await run(request, response);
  await done;
  return { status, body, headers };
}

const launches = (['hidden', 'casual'] as const).flatMap((surface) =>
  [undefined, 'false', 'true'].map((flag) => ({ surface, flag })),
);

for (const { surface, flag } of launches) {
  for (const role of [null, 'player', 'admin'] as const) {
    test(`FFQ HTTP dispatch: surface=${surface}, flag=${flag}, account=${role ?? 'guest'}`, {
      timeout: 15_000,
    }, async (t) => {
      const spec = gameSpecForId('ffq-banqi');
      const priorSurface = spec.publicSurface;
      spec.publicSurface = surface;
      const previous = process.env[FLAG];
      const staticDir = await mkdtemp(join(tmpdir(), 'ffq-shell-'));
      await writeFile(
        join(staticDir, 'index.html'),
        '<!doctype html><html><head><title>Private shell fixture</title></head><body><div id="app"></div></body></html>',
      );
      if (flag === undefined) delete process.env[FLAG];
      else process.env[FLAG] = flag;
      t.after(async () => {
        spec.publicSurface = priorSurface;
        if (previous === undefined) delete process.env[FLAG];
        else process.env[FLAG] = previous;
        clearPresence();
        await close();
        await rm(staticDir, { recursive: true, force: true });
      });
      init('postgres://mistboard@127.0.0.1:9/never-connect');
      t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
      const queries: string[] = [];
      t.mock.method(getPool(), 'query', async (sql: string, params: unknown[]) => {
        queries.push(sql);
        if (sql.includes('UPDATE account_sessions')) {
          return { rows: role ? [{ id: 'fixture', handle: 'fixture', account_role: role }] : [] };
        }
        if (admitted && sql.includes('SELECT games.room_id')) {
          assert.ok(
            ['ffq_persisted', 'ffq_inflight', 'ffq_wrong_variant'].includes(String(params[0])),
          );
          if (params[0] === 'ffq_inflight') return { rows: [] };
          return {
            rows: [
              {
                room_id: params[0],
                variant: params[0] === 'ffq_wrong_variant' ? 'banqi' : 'ffq-banqi',
                mode: 'pvp',
                result: 'draw',
                termination: 'draw',
                ply_count: 30,
                started_at: new Date(0),
                ended_at: new Date(1),
                white_name: SECRET,
                black_name: SECRET,
                time_control: { setup: SECRET },
              },
            ],
          };
        }
        if (admitted && sql.includes('FROM game_participants')) return { rows: [] };
        assert.fail(`read reached unexpected database loading: ${sql}`);
      });
      const summary = {
        roomId: '',
        variant: 'ffq-banqi',
        mode: 'pvp',
        result: 'draw',
        termination: 'draw',
        plyCount: 30,
        startedAt: new Date(0),
        endedAt: new Date(1),
        rated: false,
        visibility: 'public',
        setup: { deal: SECRET },
        events: [{ setup: SECRET }],
        state: { board: SECRET },
        participants: [{ setup: SECRET }],
      };
      let summaryReads = 0;
      const context = {
        rooms: new Map([['live_alias', { gameSpecId: 'ffq-banqi', setup: SECRET }]]),
        inMemoryGameSummary: (roomId: string) => {
          summaryReads++;
          return ['ffq_persisted', 'ffq_inflight', 'ffq_wrong_variant'].includes(roomId)
            ? null
            : { ...summary, roomId };
        },
        abandonRoom: () => assert.fail('FFQ room action escaped the guard'),
      } as unknown as HttpApiContext;
      const handler = createHttpRequestHandler({
        ...context,
        publicHost: 'https://mistboard.com',
        staticDir,
        drainController: { isDraining: () => false },
      } as unknown as Parameters<typeof createHttpRequestHandler>[0]);
      const admitted = flag === 'true' && (surface === 'casual' || role === 'admin');
      for (const id of [
        'ffq_reserved',
        '%66fq_encoded',
        'ffq_persisted',
        'ffq_inflight',
        'ffq_wrong_variant',
        'live_alias',
      ]) {
        for (const [method, path] of reads(id)) {
          // Only owned replay/analysis serializers and minimal summaries open.
          const safeSummary =
            !['ffq_inflight', 'ffq_wrong_variant'].includes(id) &&
            method === 'GET' &&
            (path === `/api/games/${id}` || path === `/api/ffq-banqi/games/${id}`);
          const url = new URL(path, 'http://localhost');
          const safeShell =
            method === 'GET' && [`/room/${id}`, `/room/${id}/`].includes(url.pathname);
          const ownedRead =
            method === 'GET' &&
            (path === `/api/ffq-banqi/games/${id}` ||
              (!['ffq_inflight', 'ffq_wrong_variant'].includes(id) &&
                [`/api/games/${id}/export.json`, `/api/games/${id}/export.pgn`].includes(path)) ||
              path === `/ffq-banqi/game/${id}` ||
              path === `/api/ffq-banqi/games/${id}/analysis/jobs/job` ||
              path === `/api/ffq-banqi/games/${id}/decisions/jobs/job`);
          const ownedAnalysis =
            (method === 'GET' || method === 'POST') &&
            (path === `/api/ffq-banqi/games/${id}/analysis` ||
              path === `/api/ffq-banqi/games/${id}/decisions`);
          const sharedRoomSurface = isSharedRoomSurfaceRequest(method, url.pathname);
          if (admitted && (ownedRead || ownedAnalysis || sharedRoomSurface)) {
            const headers = new Map();
            const response = {
              setHeader: (key: string, value: unknown) => headers.set(key.toLowerCase(), value),
            } as unknown as ServerResponse;
            assert.equal(
              await guardFFQBanqiHttpRead(
                context,
                {
                  method,
                  headers: role ? { cookie: 'mistboard_session=fixture.token' } : {},
                } as IncomingMessage,
                response,
                new URL(path, 'http://localhost'),
              ),
              false,
              path,
            );
            assert.equal(headers.get('cache-control'), 'no-store');
            continue;
          }
          let result = await invoke(handler, method, path, role !== null);
          if (safeShell && url.pathname.endsWith('/')) {
            const target = `/room/${id}${url.search}`;
            // The FFQ guard runs before the SEO redirect. Closed doors stay
            // 404; an admitted shell redirects, preserving its query, and the
            // canonical target must independently pass the same gate.
            assert.equal(result.status, admitted ? 301 : 404, `${method} ${path}`);
            assert.equal(result.headers.location, admitted ? target : undefined);
            assert.equal(result.body, admitted ? '' : '{"error":"not_found"}');
            assert.equal(result.headers['cache-control'], 'no-store');
            assert.equal(result.headers['x-robots-tag'], 'noindex');
            result = await invoke(handler, method, target, role !== null);
          }
          assert.equal(
            result.status,
            admitted && (safeSummary || safeShell) ? 200 : 404,
            `${method} ${path}`,
          );
          assert.ok(!result.body.includes(SECRET), `${method} ${path}: leaked setup`);
          assert.equal(result.headers['cache-control'], 'no-store');
          if (admitted && safeSummary) {
            assert.deepEqual(JSON.parse(result.body), {
              game: {
                roomId: decodeURIComponent(id),
                variant: 'ffq-banqi',
                mode: 'pvp',
                result: 'draw',
                termination: 'draw',
                plyCount: 30,
                startedAt: new Date(0).toISOString(),
                endedAt: new Date(1).toISOString(),
                rated: false,
              },
            });
          } else if (admitted && safeShell) {
            assert.ok(result.body.includes('Private shell fixture'));
            assert.ok(result.body.includes('<div id="app"></div>'));
            assert.equal(result.headers['x-robots-tag'], 'noindex, follow');
          } else assert.equal(result.body, '{"error":"not_found"}');
        }
      }
      // Both entrypoints are boundaries: direct dispatcher users cannot bypass
      // the server's page/OG preflight.
      const direct = await invoke(
        (req, res) => handleApiRequest(context, req, res),
        'GET',
        '/api/games/ffq_reserved/events',
        role !== null,
      );
      assert.equal(direct.status, 404);
      assert.equal(direct.body, '{"error":"not_found"}');
      if (!admitted) assert.equal(summaryReads, 0, 'unauthorized request loaded a summary');
      const summaryQueries = queries.filter((sql) => sql.includes('SELECT games.room_id')).length;
      if (admitted && role !== 'admin')
        assert.ok(summaryQueries >= 3, 'public reads check correspondence admission');
      else
        assert.equal(
          summaryQueries,
          admitted ? 9 : 0,
          'only authorized summary and export endpoints load persisted summaries',
        );
      if (admitted) {
        summary.visibility = 'private';
        const privateDownload = await invoke(
          handler,
          'GET',
          '/api/games/ffq_reserved/export.json',
          role !== null,
        );
        assert.equal(
          privateDownload.status,
          404,
          'admin admission must not override export privacy',
        );
        assert.equal(privateDownload.body, '{"error":"not_found"}');
      }
    });
  }
}

test('unrelated game, room and OG reads perform no FFQ identity query', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(() => close());
  t.mock.method(getPool(), 'connect', () => assert.fail('unexpected database connection'));
  t.mock.method(getPool(), 'query', () => assert.fail('FFQ preflight queried persistence'));
  const context = {
    rooms: new Map([['live_nonffq', { gameSpecId: 'banqi' }]]),
    inMemoryGameSummary: () => assert.fail('FFQ preflight loaded an unrelated summary'),
  } as unknown as HttpApiContext;
  const response = new Proxy({} as ServerResponse, {
    get: (_target, key) => assert.fail(`FFQ preflight touched response: ${String(key)}`),
  });
  for (const id of ['nonffq', 'live_nonffq']) {
    for (const [method, path] of reads(id)) {
      if (path.includes('/ffq-banqi/')) continue;
      const handled = await guardFFQBanqiHttpRead(
        context,
        { method, headers: {} } as IncomingMessage,
        response,
        new URL(path, 'http://localhost'),
      );
      assert.equal(handled, false, `${method} ${path}`);
    }
  }
  const sentinel = {
    tryHandle: async (_ctx: unknown, _req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200);
      res.end('existing route');
      return true;
    },
  };
  routes.unshift(sentinel);
  t.after(() => {
    assert.equal(routes.shift(), sentinel);
  });
  for (const path of [
    '/api/games/nonffq/events',
    '/api/banqi/games/recent',
    '/api/games/current',
    '/api/games/recent',
    '/api/games/showcase',
    '/api/games/favorites',
    '/api/admin/games/query',
    '/api/correspondence/games/finished',
    '/api/health',
  ]) {
    const result = await invoke(
      (req, res) => handleApiRequest(context, req, res),
      'GET',
      path,
      false,
    );
    assert.equal(result.status, 200, path);
    assert.equal(result.body, 'existing route');
  }
  assert.equal(ffqBanqiHttpTarget(new URL('http://localhost/api/games/current')), null);
  assert.equal(
    ffqBanqiHttpTarget(new URL('http://localhost/api/banqi/games/current'))?.roomId,
    'current',
  );
});

test('FFQ canonical downloads serve only finalized public games and keep embeds closed', async (t) => {
  const spec = gameSpecForId('ffq-banqi');
  const surface = spec.publicSurface;
  const flag = process.env[FLAG];
  spec.publicSurface = 'casual';
  process.env[FLAG] = 'true';
  t.after(() => {
    spec.publicSurface = surface;
    if (flag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = flag;
  });
  const id = 'ffq_download';
  const events: FFQBanqiEvent[] = [
    {
      type: 'room-created',
      roomId: id,
      at: 1,
      gameSpecId: 'ffq-banqi',
      setup: { deal: createFFQBanqiDeal(1162) },
    },
    { type: 'move-played', roomId: id, at: 2, color: 'red', move: { from: 0, to: 0 } },
    { type: 'seat-resigned', roomId: id, at: 3, color: 'black' },
  ];
  let stored: readonly unknown[] = events;
  let visibility = 'public';
  let daysPerMove: number | undefined;
  const ctx = {
    rooms: { get: () => ({ gameSpecId: 'ffq-banqi', events: stored }) },
    inMemoryGameSummary: () => ({
      roomId: id,
      variant: 'ffq-banqi',
      mode: 'pvp',
      result: 'red-wins',
      termination: 'resignation',
      plyCount: 1,
      startedAt: new Date(1),
      endedAt: new Date(3),
      visibility,
      timeControl: {
        initialMs: 300_000,
        incrementMs: 5_000,
        ...(daysPerMove ? { daysPerMove } : {}),
      },
      participants: [],
    }),
  } as unknown as HttpApiContext;
  const run = (req: IncomingMessage, res: ServerResponse) => handleApiRequest(ctx, req, res);
  for (const correspondenceDays of [undefined, 3] as const)
    for (const format of ['json', 'pgn']) {
      daysPerMove = correspondenceDays;
      const log = events.map((e, i) =>
        i === 0 && correspondenceDays
          ? { ...e, timeControl: correspondenceTimeControl(correspondenceDays) }
          : e,
      );
      stored = log;
      const url = `/api/games/%66fq_download/export.${format}`;
      const result = await invoke(run, 'GET', url, false);
      assert.equal(result.status, 200, result.body);
      assert.equal(result.headers['cache-control'], 'no-store');
      assert.match(
        String(result.headers['content-type']),
        format === 'json' ? /json/ : /chess-pgn/,
      );
      if (format === 'json') assert.ok(replayHiddenPieceRecord(JSON.parse(result.body)).ok);
      else {
        const parsed = parseHiddenPiecePgn(result.body);
        assert.ok(parsed.ok, JSON.stringify(parsed));
        assert.ok(replayHiddenPieceRecord(parsed.record).ok);
      }
      stored = log.slice(0, -1); // A stale completed summary never authorizes a live log.
      assert.equal((await invoke(run, 'GET', url, false)).status, 403);
      stored = log.map((e, i) => (i === 0 ? { ...e, internalEngineTest: {} } : e));
      assert.equal((await invoke(run, 'GET', url, false)).status, 403);
      stored = log;
      visibility = 'private';
      assert.equal((await invoke(run, 'GET', url, false)).status, 404);
      visibility = 'public';
      process.env[FLAG] = 'false';
      assert.equal((await invoke(run, 'GET', url, false)).status, 404);
      process.env[FLAG] = 'true';
    }
  for (const [method, url] of [
    ['GET', `/embed/game/${id}`],
    ['GET', `/embed/tv?room=${id}`],
    ['GET', `/api/ffq-banqi/games/${id}/export.json`],
    ['GET', `/api/banqi/games/${id}/export.json`],
    ['POST', `/api/games/${id}/export.json`],
    ['HEAD', `/api/games/${id}/export.pgn`],
    ['GET', `/api/games/${id}/export.json/extra`],
    ['GET', `/api/games/${id}/events`],
  ]) {
    const response = await invoke(run, method!, url!, false);
    assert.equal(response.status, 404, `${method} ${url}`);
    assert.equal(response.body, '{"error":"not_found"}');
  }
});

test('reserved FFQ reads close without persistence or touching runtime state', async (t) => {
  const spec = gameSpecForId('ffq-banqi');
  const surface = spec.publicSurface;
  spec.publicSurface = 'hidden';
  t.after(() => {
    spec.publicSurface = surface;
  });
  const previous = process.env[FLAG];
  t.after(() => {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
  });
  const context = new Proxy({} as HttpApiContext, {
    get: (_target, key) => assert.fail(`reserved FFQ read touched runtime: ${String(key)}`),
  });
  for (const flag of ['false', 'true']) {
    process.env[FLAG] = flag;
    for (const path of [
      '/api/games/ffq_reserved',
      '/api/games/ffq_reserved/events',
      '/api/ffq-banqi/games/nonprefixed',
      '/api/games/%ZZ/events',
    ]) {
      const result = await invoke(
        (req, res) => handleApiRequest(context, req, res),
        'GET',
        path,
        false,
      );
      assert.equal(result.status, 404, path);
      assert.equal(result.body, '{"error":"not_found"}');
    }
  }
});

// Exercise the public door and the insider door together so widening play access
// cannot silently widen private reads, for ongoing and completed correspondence.
test('non-admin FFQ HTTP reads admit public live and correspondence, never private games', async (t) => {
  const spec = gameSpecForId('ffq-banqi');
  const surface = spec.publicSurface;
  const flag = process.env[FLAG];
  spec.publicSurface = 'casual';
  process.env[FLAG] = 'true';
  init('postgres://mistboard@127.0.0.1:9/never-connect');
  t.after(async () => {
    await close();
    spec.publicSurface = surface;
    if (flag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = flag;
  });
  let role = 'player';
  t.mock.method(getPool(), 'query', async (sql: string) => {
    assert.ok(sql.includes('UPDATE account_sessions'));
    return { rows: [{ id: 'reader', handle: 'reader', account_role: role }] };
  });
  for (const correspondence of [false, true])
    for (const finished of [false, true])
      for (const visibility of ['public', 'private'])
        for (const accountRole of ['player', 'admin']) {
          role = accountRole;
          const context = {
            inMemoryGameSummary: () => ({
              roomId: 'ffq_boundary',
              variant: 'ffq-banqi',
              visibility,
              mode: 'pvp',
              result: finished ? 'red-wins' : 'in-progress',
              timeControl: correspondence ? { daysPerMove: 3 } : null,
              state: { board: SECRET },
              setup: { deal: SECRET },
            }),
          } as unknown as HttpApiContext;
          for (const [method, path] of [
            ['GET', '/api/games/ffq_boundary'],
            ['GET', '/api/ffq-banqi/games/ffq_boundary'],
            ['GET', '/room/ffq_boundary'],
            ['GET', '/ffq-banqi/game/ffq_boundary'],
            ['GET', '/api/chat/player/ffq_boundary'],
            ['POST', '/api/chat/player/ffq_boundary'],
            ['POST', '/api/chat/player/ffq_boundary/report'],
            ['GET', '/api/chat/game/ffq_boundary'],
            ['POST', '/api/chat/game/ffq_boundary'],
            ['GET', '/api/games/ffq_boundary/favorite'],
            ['PUT', '/api/games/ffq_boundary/favorite'],
            ['DELETE', '/api/games/ffq_boundary/favorite'],
            ['GET', '/api/games/ffq_boundary/crosstable'],
            ...['analysis', 'decisions'].flatMap((kind) => [
              ['GET', `/api/ffq-banqi/games/ffq_boundary/${kind}`],
              ['POST', `/api/ffq-banqi/games/ffq_boundary/${kind}`],
              ['GET', `/api/ffq-banqi/games/ffq_boundary/${kind}/jobs/job`],
            ]),
          ] as Array<[string, string]>) {
            const result = await invoke(
              async (req, res) => {
                if (
                  !(await guardFFQBanqiHttpRead(
                    context,
                    req,
                    res,
                    new URL(path, 'http://localhost'),
                  ))
                ) {
                  res.writeHead(204);
                  res.end();
                }
              },
              method,
              path,
              true,
            );
            assert.equal(
              result.status,
              visibility === 'private' && role !== 'admin'
                ? 404
                : path === '/api/games/ffq_boundary'
                  ? 200
                  : 204,
              JSON.stringify({ correspondence, finished, visibility, role, method, path }),
            );
            assert.ok(!result.body.includes(SECRET));
          }
        }
});
