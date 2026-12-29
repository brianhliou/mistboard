import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  applyXmjMove,
  createClock,
  createXmjRoomState,
  createXmjSetup,
  expireClock,
  type GameEvent,
  replayGameEvents,
  XIANGQI_MAHJONG_SPEC_ID,
  type XmjSeat,
  xmjPendingAction,
} from '@mistboard/game';
import { PLAY_PAGE_SLUGS } from '@mistboard/game/play-pages';
import { crawlerFixtureSources } from './crawler-content-fixtures.js';
import { CRAWLER_CONTENT_MANIFEST } from './crawler-content-manifest.js';
import {
  adminDebugTokenFromProtocolHeader,
  airsOnDelay,
  canExposeFullEventReplay,
  canObserveLiveRoom,
  canServeLiveBoard,
  eventReplayResponse,
  isAdminDebugToken,
  isAllowedWebSocketOrigin,
  isClientRoute,
  isDatabaseRequired,
  isDrainToken,
  isNoindexRoute,
  isPrivateOrReservedIp,
  isReviewShellRoute,
  legacyPageRedirect,
  localePuzzlesRedirect,
  proxyTrustWarningFor,
  type RuntimeEnv,
  recordMessageTimestamp,
  seatTokenFromProtocolHeader,
  withDelayedAir,
  withRequestQuery,
} from './server-policy.js';
import { SITEMAP_STATIC_ROUTES, serveSpaShellWithRoutePreloads } from './server-static-pages.js';
import { xmjBotMove } from './server-xiangqi-mahjong-bots.js';
import {
  sitemapConformanceFailures,
  sitemapContract,
  sitemapPathIsTracked,
} from './sitemap-content.js';
import type { XmjEvent } from './xiangqi-mahjong-tenant.js';

test('live persisted events are not public replay data', () => {
  const events: GameEvent[] = [
    { type: 'room-created', at: 1, roomId: 'live-room', variant: 'dark-chess' },
    {
      type: 'move-played',
      at: 2,
      roomId: 'live-room',
      color: 'white',
      move: { from: 'e2', to: 'e4' },
    },
  ];

  assert.equal(canExposeFullEventReplay(events), false);
  assert.deepEqual(eventReplayResponse(events), {
    status: 403,
    body: { error: 'game_not_public' },
  });
});

test('unknown room-family event logs fail closed for replay APIs', () => {
  const events = [
    { type: 'room-created', at: 1, roomId: 'dxq-policy', gameSpecId: 'dark-xiangqi' },
  ] as unknown as GameEvent[];

  assert.equal(canExposeFullEventReplay(events), false);
  assert.deepEqual(eventReplayResponse(events), {
    status: 403,
    body: { error: 'game_not_public' },
  });
});

test('finished Dark Xiangqi event logs stay out of the generic chess replay API', () => {
  const events = [
    { type: 'room-created', at: 1, roomId: 'dxq-postgame', gameSpecId: 'dark-xiangqi' },
    {
      type: 'seat-resigned',
      at: 2,
      roomId: 'dxq-postgame',
      color: 'red',
    },
  ] as unknown as GameEvent[];

  assert.equal(canExposeFullEventReplay(events), false);
  assert.deepEqual(eventReplayResponse(events), {
    status: 403,
    body: { error: 'game_not_public' },
  });
});

// The generic replay API sends the raw log, and a Xiangqi Mahjong log opens with
// every wall of the match in its room-created setup. Its own postgame route
// (routes/xiangqi-mahjong-games.ts) is the only public read; this one stays shut
// live and finished, so a later chess-shell mapping for the spec cannot open it.
test('Xiangqi Mahjong logs never reach the generic replay API, live or finished', () => {
  const roomId = 'xmj_policy';
  const setup = createXmjSetup(() => 0.5);
  const log: XmjEvent[] = [
    { type: 'room-created', at: 1, roomId, gameSpecId: XIANGQI_MAHJONG_SPEC_ID, setup },
    { type: 'seat-assigned', at: 2, roomId, clientId: 'e', seat: 'east' },
    { type: 'seat-assigned', at: 3, roomId, clientId: 'w', seat: 'west' },
  ];
  const seats: readonly XmjSeat[] = ['east', 'west'];
  let state = createXmjRoomState(setup, roomId);
  let now = 10_000;
  for (let step = 0; step < 4000 && state.status.type === 'playing'; step += 1) {
    now += 10_000;
    const move =
      seats.map((seat) => xmjBotMove(state, seat, now)).find((m) => m !== null) ??
      xmjPendingAction(state)?.move;
    assert.ok(move, `stuck at move ${state.moveNumber}`);
    state = applyXmjMove(state, move);
    log.push({ type: 'move-played', at: move.at, roomId, color: move.by, move });
  }
  assert.equal(state.status.type, 'finished');

  for (const events of [log.slice(0, 3), log.slice(0, 13), log]) {
    const asGameEvents = events as unknown as GameEvent[];
    assert.equal(canExposeFullEventReplay(asGameEvents), false);
    assert.deepEqual(eventReplayResponse(asGameEvents), {
      status: 403,
      body: { error: 'game_not_public' },
    });
  }
});

test('live replay API returns 403 for every mode (PvP, PvE, EvE)', () => {
  // Uniform rule: live games are private to the seated players regardless of
  // mode. The replay endpoint only exposes finished games.
  const pvp: GameEvent[] = [
    { type: 'room-created', at: 1, roomId: 'pvp-live', variant: 'dark-chess' },
    { type: 'seat-assigned', at: 1, roomId: 'pvp-live', clientId: 'human-white', seat: 'white' },
    { type: 'seat-assigned', at: 1, roomId: 'pvp-live', clientId: 'human-black', seat: 'black' },
    {
      type: 'move-played',
      at: 2,
      roomId: 'pvp-live',
      color: 'white',
      move: { from: 'e2', to: 'e4' },
    },
  ];
  const pve: GameEvent[] = [
    { type: 'room-created', at: 1, roomId: 'pve-live', variant: 'dark-chess' },
    { type: 'seat-assigned', at: 1, roomId: 'pve-live', clientId: 'human-white', seat: 'white' },
    { type: 'seat-assigned', at: 1, roomId: 'pve-live', clientId: 'random-engine', seat: 'black' },
    {
      type: 'move-played',
      at: 2,
      roomId: 'pve-live',
      color: 'white',
      move: { from: 'e2', to: 'e4' },
    },
    {
      type: 'move-played',
      at: 3,
      roomId: 'pve-live',
      color: 'black',
      move: { from: 'e7', to: 'e5' },
    },
  ];
  const eve: GameEvent[] = [
    { type: 'room-created', at: 1, roomId: 'eve-live', variant: 'dark-chess' },
    { type: 'seat-assigned', at: 1, roomId: 'eve-live', clientId: 'engine:white', seat: 'white' },
    { type: 'seat-assigned', at: 1, roomId: 'eve-live', clientId: 'engine:black', seat: 'black' },
    {
      type: 'move-played',
      at: 2,
      roomId: 'eve-live',
      color: 'white',
      move: { from: 'e2', to: 'e4' },
    },
  ];

  for (const events of [pvp, pve, eve]) {
    assert.equal(canExposeFullEventReplay(events), false);
    assert.deepEqual(eventReplayResponse(events), {
      status: 403,
      body: { error: 'game_not_public' },
    });
  }
});

test('canObserveLiveRoom keeps a LIVE fog room closed for every mode, and opens it when finished', () => {
  const roomCreated: GameEvent = {
    type: 'room-created',
    at: 1,
    roomId: 'policy-room',
    variant: 'dark-chess',
  };

  // Live PvP: no observation.
  assert.equal(canObserveLiveRoom(replayGameEvents([roomCreated]), 'dark-chess'), false);
  // Live PvE: no observation (changed — was true under the per-mode rule).
  assert.equal(
    canObserveLiveRoom(
      replayGameEvents([
        roomCreated,
        {
          type: 'seat-assigned',
          at: 1,
          roomId: 'policy-room',
          clientId: 'human-white',
          seat: 'white',
        },
        {
          type: 'seat-assigned',
          at: 1,
          roomId: 'policy-room',
          clientId: 'random-engine',
          seat: 'black',
        },
      ]),
      'dark-chess',
    ),
    false,
  );
  // Live EvE: no observation (changed — was true under the per-mode rule).
  assert.equal(
    canObserveLiveRoom(
      replayGameEvents([
        roomCreated,
        {
          type: 'seat-assigned',
          at: 1,
          roomId: 'policy-room',
          clientId: 'engine:white',
          seat: 'white',
        },
        {
          type: 'seat-assigned',
          at: 1,
          roomId: 'policy-room',
          clientId: 'engine:black',
          seat: 'black',
        },
      ]),
      'dark-chess',
    ),
    false,
  );
  // Finished game (any mode): observation allowed via replay.
  const clock = expireClock(createClock(1, 1, 0), 2, 'white');
  assert.ok(clock);
  assert.equal(
    canObserveLiveRoom(
      replayGameEvents([
        roomCreated,
        { type: 'clock-expired', at: 2, roomId: 'policy-room', color: 'white', clock },
      ]),
      'dark-chess',
    ),
    true,
  );
});

test('canObserveLiveRoom admits a live room iff Mistboard TV may broadcast it', () => {
  // The room URL asks the same question Mistboard TV asks before broadcasting
  // (canServeLiveBoard), instead of being blanket-closed to every live game.
  const live = (gameSpecId: string): boolean =>
    canObserveLiveRoom(
      replayGameEvents([
        { type: 'room-created', at: 1, roomId: 'policy-room', variant: 'dark-chess' },
      ]),
      gameSpecId,
    );

  // 'open': nothing hidden, so a live board is servable to anyone.
  assert.equal(live('xiangqi'), true);
  assert.equal(live('jungle'), true);
  assert.equal(live('fortress-xiangqi'), true);
  // Hidden-identity: the tenants serve a socket spectator their public view
  // (the masked board; for jieqi also captures with dark roles withheld), so
  // the room opens on the same predicate TV broadcasts on.
  for (const id of ['jungle-flip', 'banqi', 'jieqi']) {
    assert.equal(live(id), true, `${id} room admits a live spectator`);
    assert.equal(canServeLiveBoard(id), true, `${id} TV may broadcast it`);
  }
  // 'sealed': fog leaks on any pre-completion release.
  assert.equal(live('dark-xiangqi'), false);
  // Fail-closed on an id the spec registry cannot resolve.
  assert.equal(live('not-a-real-variant'), false);
});

test('showcase entries air on a delay only for variants that can never be shown live', () => {
  // Fog variants: sealed while live, so the homepage TV airs them after the fact.
  for (const variant of ['dark-chess', 'fog', 'dark-xiangqi']) {
    assert.equal(airsOnDelay(variant), true, `${variant} airs on a delay`);
  }
  // Live-capable variants had their turn on the live board: frozen only.
  for (const variant of ['xiangqi', 'jieqi', 'banqi', 'jungle', 'jungle-flip']) {
    assert.equal(airsOnDelay(variant), false, `${variant} is never aired after the fact`);
  }
  // Fail closed: an unknown variant is not airable.
  assert.equal(airsOnDelay('not-a-real-variant'), false);
  assert.equal(airsOnDelay(''), false);

  // The route's mapper tags every entry and keeps the record intact.
  const tagged = withDelayedAir([
    { roomId: 'a', variant: 'dark-xiangqi' },
    { roomId: 'b', variant: 'jieqi' },
  ]);
  assert.deepEqual(tagged, [
    { roomId: 'a', variant: 'dark-xiangqi', delayedAir: true },
    { roomId: 'b', variant: 'jieqi', delayedAir: false },
  ]);
});

test('finished persisted events are public replay data', () => {
  const clock = expireClock(createClock(1, 1, 0), 2, 'white');
  assert.ok(clock);
  const events: GameEvent[] = [
    { type: 'room-created', at: 1, roomId: 'finished-room', variant: 'dark-chess' },
    { type: 'clock-expired', at: 2, roomId: 'finished-room', color: 'white', clock },
  ];

  assert.equal(canExposeFullEventReplay(events), true);
  assert.deepEqual(eventReplayResponse(events), { status: 200, body: { events } });
});

test('missing persisted events return not found for replay API', () => {
  assert.deepEqual(eventReplayResponse(null), { status: 404, body: { error: 'not_found' } });
});

test('production-like runtime requires database unless explicitly allowed', () => {
  assert.equal(isDatabaseRequired({ NODE_ENV: 'production' }), true);
  assert.equal(isDatabaseRequired({ RAILWAY_SERVICE_NAME: 'mistboard' }), true);
  assert.equal(
    isDatabaseRequired({ NODE_ENV: 'production', MISTBOARD_ALLOW_IN_MEMORY_PERSISTENCE: 'true' }),
    false,
  );
  assert.equal(isDatabaseRequired({ MISTBOARD_REQUIRE_DATABASE: '1' }), true);
  assert.equal(isDatabaseRequired({}), false);
});

test('admin debug token is required and constant-length checked', () => {
  const env: RuntimeEnv = { MISTBOARD_ADMIN_DEBUG_TOKEN: 'secret-admin-token' };

  assert.equal(isAdminDebugToken(undefined, env), false);
  assert.equal(isAdminDebugToken('wrong', env), false);
  assert.equal(isAdminDebugToken('secret-admin-token', env), true);
  assert.equal(isAdminDebugToken('secret-admin-token', {}), false);
});

test('drain token is separate from debug token and constant-length checked', () => {
  const env: RuntimeEnv = { MISTBOARD_DRAIN_TOKEN: 'secret-drain-token' };

  assert.equal(isDrainToken(undefined, env), false);
  assert.equal(isDrainToken('wrong', env), false);
  assert.equal(isDrainToken('secret-drain-token', env), true);
  assert.equal(isDrainToken('secret-drain-token', {}), false);
  // Debug token must NOT validate as drain token, even with same value.
  const mixed: RuntimeEnv = { MISTBOARD_ADMIN_DEBUG_TOKEN: 'secret-drain-token' };
  assert.equal(isDrainToken('secret-drain-token', mixed), false);
});

test('admin debug token can be read from a websocket subprotocol header', () => {
  assert.equal(
    adminDebugTokenFromProtocolHeader('foo, mistboard-admin-debug.secret-admin-token, bar'),
    'secret-admin-token',
  );
  assert.equal(
    adminDebugTokenFromProtocolHeader(['foo', 'mistboard-admin-debug.secret-admin-token']),
    'secret-admin-token',
  );
  assert.equal(adminDebugTokenFromProtocolHeader('foo, bar'), undefined);
});

test('seat token can be read from a websocket subprotocol header', () => {
  assert.equal(
    seatTokenFromProtocolHeader('foo, mistboard-seat.seat-token-123, bar'),
    'seat-token-123',
  );
  assert.equal(
    seatTokenFromProtocolHeader(['foo', 'mistboard-seat.seat-token-456']),
    'seat-token-456',
  );
  assert.equal(seatTokenFromProtocolHeader('foo, bar'), undefined);
});

test('production websocket origin defaults to https host and supports explicit allowlist', () => {
  const prod: RuntimeEnv = { NODE_ENV: 'production' };

  assert.equal(isAllowedWebSocketOrigin(undefined, 'mistboard.com', prod), false);
  assert.equal(isAllowedWebSocketOrigin('http://mistboard.com', 'mistboard.com', prod), false);
  assert.equal(isAllowedWebSocketOrigin('https://mistboard.com', 'mistboard.com', prod), true);
  assert.equal(
    isAllowedWebSocketOrigin('https://staging.mistboard.com', 'mistboard.com', {
      ...prod,
      MISTBOARD_ALLOWED_ORIGINS: 'https://mistboard.com, https://staging.mistboard.com',
    }),
    true,
  );
  assert.equal(isAllowedWebSocketOrigin(undefined, 'localhost:3001', {}), true);
});

test('websocket message rate window rejects over-limit bursts and recovers after window', () => {
  const timestamps: number[] = [];

  assert.equal(recordMessageTimestamp(timestamps, 1_000, 2, 1_000), true);
  assert.equal(recordMessageTimestamp(timestamps, 1_100, 2, 1_000), true);
  assert.equal(recordMessageTimestamp(timestamps, 1_200, 2, 1_000), false);
  assert.equal(recordMessageTimestamp(timestamps, 2_300, 2, 1_000), true);
  assert.deepEqual(timestamps, [2_300]);
});

// Parity: every literal client route in apps/web/src/main.ts must be in the SPA
// fallback allowlist. Static parse of main.ts catches the bug class where a new
// route is wired client-side but the server still 404s direct hits.
// Intentionally-parked or DEV-only client routes that should NOT 200 in prod.
const PARKED_CLIENT_ROUTES = new Set<string>([
  '/sound-lab', // DEV-only; gated by import.meta.env.DEV in main.ts
  '/jungle-cues', // DEV-only; gated by import.meta.env.DEV in main.ts
  '/showcase-sheet', // DEV-only; gated by import.meta.env.DEV in main.ts
  '/postgame-sheet', // DEV-only; gated by import.meta.env.DEV in main.ts
  '/game-sheet', // DEV-only (renamed postgame-sheet); gated by import.meta.env.DEV in main.ts
  '/learn/coordinates', // coordinate trainer; parked, gated off in prod (coordinateTrainerEnabled)
]);

function readMainTsSource(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const mainPath = resolve(here, '..', '..', 'web', 'src', 'main.ts');
  return readFileSync(mainPath, 'utf-8');
}

test('isClientRoute covers every literal route declared in main.ts', () => {
  const source = readMainTsSource();
  // Matches `path === '/foo'` or `path === '/foo/bar'` — the canonical pattern
  // for top-level routes in main.ts (e.g. wantsAbout, wantsContact). Parametric
  // routes matched against `path` (regex + startsWith) are parsed by the
  // parametric-matcher test below; helper functions at the bottom of main.ts
  // match against their own `value` parameter and are exercised by the explicit
  // parametric-route assertions.
  const literalRoutes = Array.from(source.matchAll(/path === '(\/[^']*)'/g))
    .map((match) => match[1]!)
    // `/` is served as the static index.html itself, no SPA fallback needed.
    .filter((route) => route !== '/' && !PARKED_CLIENT_ROUTES.has(route));
  assert.ok(literalRoutes.length > 0, 'expected to find literal routes in main.ts');
  for (const route of literalRoutes) {
    assert.equal(
      isClientRoute(route),
      true,
      `main.ts routes ${route} client-side but server isClientRoute() returns 404`,
    );
  }
});

// Sample paths for every parametric route matcher main.ts applies to `path`.
// Keys are the regex sources exactly as written in main.ts; the test below
// extracts the matchers from the source and fails when one has no sample here,
// so a new parametric route cannot ship without isClientRoute parity coverage
// (the bug class: /study/:id had no parity assert at all).
const PARAMETRIC_ROUTE_SAMPLES: Record<string, readonly string[]> = {
  '^\\/inbox(?:\\/([^/]+))?$': ['/inbox', '/inbox/somehandle'],
  '^\\/coach(?:\\/([^/]+))?$': ['/coach', '/coach/somehandle'],
  '^\\/players\\/([^/]+)$': ['/players/yin-sheng'],
  '^\\/changelog\\/\\d{4}-\\d{2}$': ['/changelog/2026-09'],
  '^\\/practice\\/([a-z-]+)\\/([a-z0-9-]+)$': ['/practice/endgames-soldier/soldier-vs-advisor'],
  '^\\/players\\/teams\\/([^/]+)$': ['/players/teams/hebei-team'],
  '^\\/zh-han[st](\\/broadcast\\/xiangqi(?:\\/(?!(?:board|calendar|about|ops)$)[^/]+)?)$': [
    '/zh-hans/broadcast/xiangqi',
    '/zh-hant/broadcast/xiangqi/crawler-cup',
  ],
  '^\\/zh-han[st](\\/players(?:\\/(?!teams$)[^/]+)?)$': [
    '/zh-hans/players',
    '/zh-hant/players/yin-sheng',
  ],
  '^(?:\\/(?:zh-hans|zh-hant))?\\/study\\/([A-Za-z0-9]+)$': [
    '/study/Ab12cd',
    '/zh-hans/study/Ab12cd',
    '/zh-hant/study/Ab12cd',
  ],
};

test('isClientRoute covers every parametric route matcher declared in main.ts', () => {
  const source = readMainTsSource();

  // Top-level parametric routes in main.ts are expressed against `path` in
  // three shapes: `path.match(/regex/)`, `/regex/.exec(path)`, and
  // `path.startsWith('/prefix/')`. Extract all three. Parser limitation: the
  // regex extraction reads lazily up to the closing `/)`; a future route regex
  // containing that character pair would be truncated, land outside the sample
  // map, and fail this test loudly (asking for a sample) rather than silently
  // passing.
  const regexSources = [
    ...source.matchAll(/path\.match\(\/(.*?)\/\)/g),
    ...source.matchAll(/\/(\^.*?)\/\.exec\(path\)/g),
  ].map((match) => match[1]!);
  assert.ok(regexSources.length >= 3, 'expected regex route matchers in main.ts');
  for (const regexSource of regexSources) {
    const samples = PARAMETRIC_ROUTE_SAMPLES[regexSource];
    assert.ok(
      samples,
      `main.ts matches paths against /${regexSource}/ but PARAMETRIC_ROUTE_SAMPLES has no entry for it; add sample paths so isClientRoute parity covers the route`,
    );
    for (const sample of samples) {
      assert.ok(
        new RegExp(regexSource).test(sample),
        `sample ${sample} no longer matches /${regexSource}/ — update PARAMETRIC_ROUTE_SAMPLES`,
      );
      assert.equal(
        isClientRoute(sample),
        true,
        `main.ts routes ${sample} client-side (via /${regexSource}/) but server isClientRoute() returns 404`,
      );
    }
  }

  const prefixes = Array.from(source.matchAll(/path\.startsWith\('(\/[^']*)'\)/g)).map(
    (match) => match[1]!,
  );
  assert.ok(prefixes.length >= 4, 'expected startsWith route matchers in main.ts');
  for (const prefix of prefixes) {
    const sample = prefix.endsWith('/') ? `${prefix}sample` : `${prefix}/sample`;
    assert.equal(
      isClientRoute(sample),
      true,
      `main.ts routes ${prefix}* client-side but server isClientRoute() rejects ${sample}`,
    );
  }
});

// One concrete path per branch of isNoindexRoute, including the parametric
// prefixes, so the parity check below actually exercises each one.
const NOINDEX_ROUTE_SAMPLES = [
  '/ops',
  '/titles',
  '/reports',
  '/engines',
  '/engine/pikafish',
  '/accounts',
  '/database',
  '/metrics',
  '/readouts',
  '/forum/reports',
  '/broadcast/xiangqi/ops',
  '/practice/position',
  '/account',
  '/account/settings',
  '/account/settings/profile',
  '/inbox',
  '/inbox/abc123',
  '/following',
  '/friends',
  '/notifications',
  '/correspondence',
  '/zh-hans/correspondence',
  '/zh-hant/correspondence',
  '/challenge/abc123',
  '/lag',
  '/verify-title',
  '/report',
  '/xiangqi/game/abc123',
  '/jungle-flip/game/abc123',
];

// A noindex route that is not a client route never reaches the shell handler
// that injects the tag, so the policy would be inert without anyone noticing.
test('every noindex route is a client route', () => {
  for (const route of NOINDEX_ROUTE_SAMPLES) {
    assert.equal(
      isClientRoute(route),
      true,
      `${route} is marked noindex but is not a client route, so the robots tag is never served`,
    );
  }
});

// Advertising a URL in the sitemap while telling crawlers not to index it is a
// direct contradiction, and it is the exact hand-mirror shape this file already
// guards elsewhere: two lists maintained separately, drifting silently.
test('no noindex route is advertised in the sitemap', () => {
  for (const route of SITEMAP_STATIC_ROUTES) {
    assert.equal(
      isNoindexRoute(route),
      false,
      `sitemap advertises ${route}, but isNoindexRoute() marks it noindex`,
    );
  }
});

// The play pages are search landing pages: each game's own URL, in three
// languages, admitted, indexable and in the sitemap. /play was a noindex alias
// of the home lobby until 2026-12-25.
test('every play page answers, stays indexable and is in the sitemap', () => {
  for (const locale of ['', '/zh-hans', '/zh-hant']) {
    for (const page of ['', ...PLAY_PAGE_SLUGS.map((slug) => `/${slug}`)]) {
      const route = `${locale}/play${page}`;
      assert.equal(isClientRoute(route), true, route);
      assert.equal(isNoindexRoute(route), false, route);
      assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
    }
  }
  for (const route of ['/play/chess', '/play/dark-chess', '/zh/play', '/play/go/x']) {
    assert.equal(isClientRoute(route), false, route);
  }
});

// Thin is not the same as private. These are ordinary public pages and a
// regression that swept them into the noindex set would quietly delist real
// content, which is far more expensive than the problem this policy solves.
test('public pages are never noindexed', () => {
  for (const route of ['/', '/about', '/player', '/source', '/leaderboard', '/privacy', '/terms']) {
    assert.equal(isNoindexRoute(route), false, `${route} is a public page and must stay indexable`);
  }
});

// /feed spent 2026-08-14 to 2026-08-27 noindexed because its name reads like a
// personalised timeline. It is the public announcement archive, it is in the
// sitemap, and the homepage News box and the site footer both link to it.
test('the announcement archive is indexable and answers on one URL', () => {
  assert.equal(isNoindexRoute('/feed'), false);
  assert.equal(isNoindexRoute('/feed/'), false);
  assert.ok(SITEMAP_STATIC_ROUTES.includes('/feed'));
  assert.equal(legacyPageRedirect('/news'), '/feed');
  assert.equal(legacyPageRedirect('/news/'), '/feed');
  assert.equal(legacyPageRedirect('/feed'), null);
  // Each month has its own page; only a well-formed month is a route.
  assert.equal(isClientRoute('/feed/2026-09'), true);
  assert.equal(isNoindexRoute('/feed/2026-09'), false);
  assert.equal(isClientRoute('/feed/2026-9'), false);
  assert.equal(isClientRoute('/feed/anything'), false);
});

// Migration 225 (2026-12-08) renamed the owner's @brianhliou-dev to @brianhliou;
// old profile links follow, and no other handle does.
test("the owner's old handle redirects to his profile, and only that handle", () => {
  assert.equal(legacyPageRedirect('/@/brianhliou-dev'), '/@/brianhliou');
  assert.equal(legacyPageRedirect('/@/brianhliou-dev/'), '/@/brianhliou');
  assert.equal(legacyPageRedirect('/@/BrianHLiou-Dev'), '/@/brianhliou');
  assert.equal(legacyPageRedirect('/@/brianhliou-dev/achievements'), '/@/brianhliou/achievements');
  for (const path of [
    '/@/brianhliou',
    '/@/brianhliou-test',
    '/@/brianhliou-devx',
    '/@/x/brianhliou-dev',
  ]) {
    assert.equal(legacyPageRedirect(path), null, path);
  }
});

// Site-played finished games had no canonical and served indexable until
// 2026-10-17; the archive's games are real events and stay indexable.
test('a site-played game page is noindexed; an archive game and the lists are not', () => {
  for (const route of ['/xiangqi/game/x1', '/jungle-flip/game/x1', '/jieqi/game/x1/']) {
    assert.equal(isNoindexRoute(route), true, route);
  }
  for (const route of ['/historical-xiangqi/game/x1', '/games', '/games/search', '/xiangqi']) {
    assert.equal(isNoindexRoute(route), false, route);
  }
});

// Finished rooms were filed as "Duplicate without user-selected canonical"
// until 2026-11-27; a room is a play surface, not a landing page.
test('every room page is noindexed; the room-adjacent public pages are not', () => {
  for (const route of ['/room/xmj_abc', '/room/jq_live', '/room/abc123/']) {
    assert.equal(isClientRoute(route), true, route);
    assert.equal(isNoindexRoute(route), true, route);
  }
  for (const route of ['/room', '/rooms', '/room-extra/x', '/watch']) {
    assert.equal(isNoindexRoute(route), false, route);
  }
});

test('isNoindexRoute ignores a trailing slash', () => {
  assert.equal(isNoindexRoute('/account/'), true);
  assert.equal(isNoindexRoute('/following/'), true);
  assert.equal(isNoindexRoute('/friends'), true);
  assert.equal(isNoindexRoute('/forum/reports/'), true);
});

test('admin preview noindex policy matches only admin shells and preserves public routes and assets', () => {
  for (const route of [
    '/titles',
    '/reports',
    '/engines',
    '/engine/pikafish',
    '/accounts',
    '/database',
    '/broadcast/xiangqi/ops',
    '/forum/reports',
    '/practice/position',
  ]) {
    assert.equal(isClientRoute(route), true, route);
    assert.equal(isNoindexRoute(route), true, route);
    assert.equal(isNoindexRoute(`${route}/`), true, route);
  }
  for (const route of ['/verify-title', '/report', '/bots', '/games/search']) {
    // /verify-title and /report are noindex utilities, not the private /titles
    // and /reports queues.
    assert.equal(isNoindexRoute(route), ['/verify-title', '/report'].includes(route), route);
  }
  for (const route of [
    '/engine',
    '/engine/fairy-stockfish/stockfish.js',
    '/engines-extra',
    '/accounts-extra',
    '/database-extra',
    '/titles-extra',
    '/reports-extra',
    '/broadcast/xiangqi',
    '/broadcast/xiangqi/ops-extra',
    '/forum/reports-extra',
    '/practice/position-extra',
    '/play-extra',
  ]) {
    assert.equal(isNoindexRoute(route), false, route);
  }
});

// The sitemap must never advertise a route the server 404s: every static route
// it lists (except '/', served as the static index itself) has to be accepted
// by the SPA fallback allowlist AND stay out of the parked/prod-404 set. This
// kills the hand-mirror class that once advertised /learn while server-policy
// parked it.
test('sitemap static routes are live client routes, never parked ones', () => {
  assert.ok(SITEMAP_STATIC_ROUTES.length > 0, 'expected sitemap static routes');
  for (const route of SITEMAP_STATIC_ROUTES) {
    assert.ok(sitemapPathIsTracked(route), `sitemap advertises a missing body: ${route}`);
    if (route === '/') continue;
    assert.equal(
      PARKED_CLIENT_ROUTES.has(route),
      false,
      `sitemap advertises ${route}, but it is parked/prod-404 (PARKED_CLIENT_ROUTES)`,
    );
    assert.equal(
      isClientRoute(route),
      true,
      `sitemap advertises ${route}, but isClientRoute() rejects it so prod serves a 404 shell`,
    );
  }
});

test('sitemap conformance exempts only current tracked gaps from planted body failures', () => {
  // A page can lose its knownGap as another #956 child lands. Check the current
  // contracts rather than assuming a particular route will always be a gap.
  const bodyFailures = ['body below floor'];
  for (const path of SITEMAP_STATIC_ROUTES) {
    const contract = CRAWLER_CONTENT_MANIFEST.find((entry) => entry.path === path);
    assert.ok(contract, path);
    assert.deepEqual(sitemapConformanceFailures(path, []), [], path);
    assert.deepEqual(
      sitemapConformanceFailures(path, bodyFailures),
      contract.knownGap ? [] : bodyFailures,
      path,
    );
  }
  // Planted sitemap route: even a passing body needs an independent contract.
  assert.deepEqual(sitemapConformanceFailures('/planted-unclassified', []), [
    'sitemap route has no crawler manifest entry: /planted-unclassified',
  ]);
});

test('every static sitemap URL passes its crawler floor or has a tracked gap without sockets', async (t) => {
  const staticDir = resolve(import.meta.dirname, '../../web/dist');
  const metadataFile = resolve(staticDir, 'prerender-sitemap.json');
  if (!existsSync(metadataFile)) {
    t.skip('host build supplies prerender-sitemap.json');
    return;
  }
  const baked = JSON.parse(readFileSync(metadataFile, 'utf8')) as Array<{
    path: string;
    file?: string;
  }>;
  const { auditCrawlerRoute } = await import(
    pathToFileURL(resolve(import.meta.dirname, '../../../scripts/crawler-floor.mjs')).href
  );
  const sources = crawlerFixtureSources();
  const fetchImpl = async (url: URL) => {
    if (url.pathname === '/leaderboard')
      return {
        status: 308,
        headers: new Headers({ location: '/player' }),
        text: async () => '',
      };
    const record = baked.find((entry) => entry.path === url.pathname && entry.file);
    if (record?.file)
      return {
        status: 200,
        headers: new Headers(),
        text: async () => readFileSync(resolve(staticDir, record.file!), 'utf8'),
      };
    let html = '';
    let status = 200;
    const headers = new Headers();
    const response = {
      writeHead(code: number, values: Record<string, string> = {}) {
        status = code;
        for (const [name, value] of Object.entries(values)) headers.set(name, value);
      },
      end(body: string) {
        html = body;
      },
    } as unknown as ServerResponse;
    await serveSpaShellWithRoutePreloads({
      ...sources,
      staticDir,
      response,
      pathname: url.pathname,
      publicHost: url.origin,
    });
    return { status, headers, text: async () => html };
  };
  // Aliases stay outside the sitemap, but still have crawler redirect contracts.
  for (const path of [...SITEMAP_STATIC_ROUTES, '/leaderboard']) {
    const entry = sitemapContract(path)!;
    const result = await auditCrawlerRoute(entry, {
      base: 'https://mistboard.test',
      manifest: CRAWLER_CONTENT_MANIFEST,
      fetchImpl,
    });
    assert.deepEqual(sitemapConformanceFailures(path, result.failures), [], path);
  }
  // Planted: the right redirect status cannot compensate for the wrong target.
  const wrongLocation = await auditCrawlerRoute(sitemapContract('/leaderboard')!, {
    base: 'https://mistboard.test',
    fetchImpl: async (url: URL) => ({
      ...(await fetchImpl(url)),
      headers: new Headers({ location: '/wrong' }),
    }),
  });
  assert.deepEqual(wrongLocation.failures, ['Location /wrong, expected /player']);
});

test('isClientRoute matches parametric SPA routes', () => {
  assert.equal(isClientRoute('/game/abc123'), true);
  assert.equal(isClientRoute('/dark-xiangqi/game/dxq_abc123'), true);
  assert.equal(isClientRoute('/jungle/game/jgl_abc123'), true);
  assert.equal(isClientRoute('/jungle-flip/game/jgf_abc123'), true);
  assert.equal(isClientRoute('/room/abc123'), true);
  assert.equal(isClientRoute('/challenge/seek_abc123'), true);
  assert.equal(isClientRoute('/puzzles/mini-xiangqi-red-back-rank-net-1'), true);
  assert.equal(isClientRoute('/account/settings/privacy'), true);
  assert.equal(isClientRoute('/@/brianhliou'), true);
  assert.equal(isClientRoute('/@/brianhliou/achievements'), true);
  assert.equal(isClientRoute('/@/brianhliou/vs/ana'), true);
  assert.equal(isClientRoute('/blog/dark-chess-concepts'), true);
  assert.equal(isClientRoute('/blog/community'), true);
  assert.equal(isClientRoute('/zh-hans/blog'), true);
  assert.equal(isClientRoute('/zh-hans/blog/community'), true);
  assert.equal(isClientRoute('/zh-hant/blog'), true);
  assert.equal(isClientRoute('/rules/fog-chess'), true);
  assert.equal(isClientRoute('/rules/xiangqi'), true);
  assert.equal(isClientRoute('/forum/general-discussion'), true);
  assert.equal(isClientRoute('/forum/t/topic_123/example-topic'), true);
  assert.equal(isClientRoute('/forum/redirect/post/post_123'), true);
  assert.equal(isClientRoute('/players'), true);
  assert.equal(isClientRoute('/players/yin-sheng'), true);
  assert.equal(isClientRoute('/players/yin-sheng/extra'), false);
  assert.equal(isClientRoute('/players/teams'), true);
  assert.equal(isClientRoute('/players/teams/hebei-team'), true);
  assert.equal(isClientRoute('/players/teams/hebei-team/extra'), false);
  // #1314: the index and player pages have zh URLs; the teams pages do not.
  assert.equal(isClientRoute('/zh-hans/players'), true);
  assert.equal(isClientRoute('/zh-hant/players/yin-sheng'), true);
  assert.equal(isClientRoute('/zh-hans/players/teams'), false);
  assert.equal(isClientRoute('/zh-hant/players/teams/hebei-team'), false);
  assert.equal(isClientRoute('/zh-hans/players/yin-sheng/extra'), false);
  assert.equal(isClientRoute('/broadcast/xiangqi'), true);
  assert.equal(isClientRoute('/broadcast/xiangqi/2025-wxc-sample'), true);
  assert.equal(isClientRoute('/broadcast/xiangqi/2025-wxc-sample/round/men-r1'), true);
  assert.equal(isClientRoute('/broadcast/xiangqi/board/2025-wxc-sample-men-r1-b01'), true);
  assert.equal(isClientRoute('/zh-hans/rules/fog-chess'), true);
  assert.equal(isClientRoute('/zh-hant/rules/fog-chess'), true);
  assert.equal(isClientRoute('/engine/random-engine'), true); // admin engine-profile page
  assert.equal(isClientRoute('/analysis/xiangqi'), true); // standalone analysis board
  assert.equal(isClientRoute('/analysis/jungle-flip'), true); // every catalog variant slug
  assert.equal(isClientRoute('/analysis/three-kingdoms-banqi'), true); // engine-less board
  assert.equal(isClientRoute('/analysis'), true); // bare /analysis opens the flagship
  assert.equal(isClientRoute('/analysis/chess960'), false); // unknown slug 404s
  // Every launched board answers under a zh prefix; retired, unknown and the
  // bare prefixed path do not; the same holds for the board editors (Chinese
  // Checkers has no editor).
  assert.equal(isClientRoute('/zh-hans/analysis/xiangqi'), true);
  assert.equal(isClientRoute('/zh-hant/analysis/banqi'), true);
  assert.equal(isClientRoute('/zh-hans/analysis/dark-chess'), true);
  assert.equal(isClientRoute('/zh-hans/analysis/atomic-xiangqi'), false);
  assert.equal(isClientRoute('/zh-hant/analysis/fortress-xiangqi'), false);
  assert.equal(isClientRoute('/zh-hans/analysis/chess960'), false);
  assert.equal(isClientRoute('/zh-hans/analysis'), false);
  assert.equal(isClientRoute('/zh-hans/editor/xiangqi'), true);
  assert.equal(isClientRoute('/zh-hans/editor/jieqi'), true);
  assert.equal(isClientRoute('/zh-hant/editor/banqi'), true);
  assert.equal(isClientRoute('/zh-hans/editor/fortress-xiangqi'), false);
  assert.equal(isClientRoute('/zh-hans/editor/gomoku'), true);
  assert.equal(isClientRoute('/zh-hant/editor/ffq-banqi'), true);
  assert.equal(isClientRoute('/zh-hans/editor/chinese-checkers'), true);
  assert.equal(isClientRoute('/zh-hans/editor/xiangqi-mahjong'), false);
  assert.equal(isClientRoute('/zh-hans/editor'), false);
  assert.equal(isClientRoute('/editor/xiangqi'), true); // board editor
  assert.equal(isClientRoute('/editor/jungle-flip'), true); // every catalog variant slug
  assert.equal(isClientRoute('/editor'), true); // bare /editor opens the flagship
  assert.equal(isClientRoute('/games'), true); // current games
  assert.equal(isClientRoute('/games/search'), true); // games database
  // The old index paths are 301s now (server-http), not client routes; the
  // per-game detail path is untouched and still serves the archive review shell.
  assert.equal(isClientRoute('/historical-xiangqi'), false);
  assert.equal(isClientRoute('/historical-xiangqi/games'), false);
  assert.equal(isClientRoute('/historical-xiangqi/game/hxq_abc123'), true);
});

// A renamed page has to do both halves: the old URL redirects, and it stops
// being a client route. Leaving it in isClientRoute would serve the SPA at two
// URLs; dropping it without the redirect would 404 every published link.
test('legacyPageRedirect sends the old games-database paths to /games/search, once', () => {
  assert.equal(legacyPageRedirect('/historical-xiangqi'), '/games/search');
  assert.equal(legacyPageRedirect('/historical-xiangqi/'), '/games/search');
  assert.equal(legacyPageRedirect('/historical-xiangqi/games'), '/games/search');
  // The redirect target is itself a client route, so the hop terminates.
  assert.equal(legacyPageRedirect('/games/search'), null);
  assert.equal(legacyPageRedirect('/games'), null);
  assert.equal(isClientRoute('/games/search'), true);
  // Game detail keeps its path: it is a different surface, still linked from
  // the opening explorer.
  assert.equal(legacyPageRedirect('/historical-xiangqi/game/hxq_abc123'), null);
});

// /zh-hans/puzzles/... served the 404 shell (2026-10-29): puzzles have one URL
// in every language, so the prefix hops off and the language rides as ?lang=.
test('localePuzzlesRedirect drops the language prefix from a puzzle URL, once', () => {
  assert.equal(localePuzzlesRedirect('/zh-hans/puzzles', ''), '/puzzles?lang=zh-hans');
  assert.equal(localePuzzlesRedirect('/zh-hant/puzzles/', ''), '/puzzles?lang=zh-hant');
  assert.equal(
    localePuzzlesRedirect('/zh-hans/puzzles/xq-mined-hxq_1-94', '?theme=x'),
    '/puzzles/xq-mined-hxq_1-94?theme=x&lang=zh-hans',
  );
  assert.equal(
    localePuzzlesRedirect('/zh-hans/puzzles/themes', ''),
    '/puzzles/themes?lang=zh-hans',
  );
  // The target is a client route and is not itself redirected.
  assert.equal(localePuzzlesRedirect('/puzzles', '?lang=zh-hans'), null);
  assert.equal(isClientRoute('/puzzles'), true);
  assert.equal(isClientRoute('/zh-hans/puzzles'), false);
  // Other zh paths are untouched.
  assert.equal(localePuzzlesRedirect('/zh-hans/rules', ''), null);
  assert.equal(localePuzzlesRedirect('/zh-hans/puzzlesx', ''), null);
});

test('legacyPageRedirect sends /challenges to /champions in each language, once', () => {
  assert.equal(legacyPageRedirect('/challenges'), '/champions');
  assert.equal(legacyPageRedirect('/challenges/'), '/champions');
  assert.equal(legacyPageRedirect('/zh-hans/challenges'), '/zh-hans/champions');
  assert.equal(legacyPageRedirect('/zh-hant/challenges'), '/zh-hant/champions');
  for (const target of ['/champions', '/zh-hans/champions', '/zh-hant/champions']) {
    // The target is a client route, so the hop terminates.
    assert.equal(legacyPageRedirect(target), null);
    assert.equal(isClientRoute(target), true);
  }
  // /challenge/:id is a correspondence invite, not the old engine page.
  assert.equal(legacyPageRedirect('/challenge/abc123'), null);
  assert.equal(legacyPageRedirect('/challenges/abc123'), null);
  assert.equal(legacyPageRedirect('/en/challenges'), null);
});

test('legacyPageRedirect sends the Chinese Taipei team page to the one Taiwan team', () => {
  assert.equal(legacyPageRedirect('/players/teams/chinese-taipei'), '/players/teams/taiwan');
  assert.equal(legacyPageRedirect('/players/teams/chinese-taipei/'), '/players/teams/taiwan');
  assert.equal(legacyPageRedirect('/players/teams/taiwan'), null);
  assert.equal(isClientRoute('/players/teams/taiwan'), true);
});

test('legacyPageRedirect sends a merged team page to the one team', () => {
  assert.equal(legacyPageRedirect('/players/teams/hebei-team'), '/players/teams/hebei');
  assert.equal(
    legacyPageRedirect('/players/teams/chengdu-chess-academy-team/'),
    '/players/teams/chengdu',
  );
  // The target, a club of its own and a malformed key all stay put.
  for (const key of ['hebei', 'shanghai-jinwaitan-xiangqi-team', 'constructor', '%E0%A4%A'])
    assert.equal(legacyPageRedirect(`/players/teams/${key}`), null);
  assert.equal(legacyPageRedirect('/players/teams'), null);
});

// A team redirect is permanent, so a name taken off the merge list must not
// have one: these are separate sides, or not shown to be the place's own.
test('legacyPageRedirect leaves a team page that is not a merged name where it is', () => {
  for (const key of [
    'germany-first-team',
    'germany-second-team',
    'malaysia-first-team',
    'malaysia-second-team',
    'new-york-2',
    'hangzhou-chess-association',
    'hangzhou-chess-association-team',
    'chongqing-board-games-centre-chongqing-xingyuan-glass-team',
    'shaanxi-sports-development-centre',
    'guangzhou-chess-academy-team',
    'anhui-chess-academy',
    'hubei-xiangqi-association',
  ]) {
    assert.equal(legacyPageRedirect(`/players/teams/${key}`), null, key);
    assert.equal(isClientRoute(`/players/teams/${key}`), true, key);
  }
});

test('isClientRoute lets vendored ceval engine assets fall through to static', () => {
  // /engine/:id is the admin engine-profile SPA page, but /engine/fairy-stockfish/*
  // are real vendored files. They MUST NOT be rewritten to index.html, or the local
  // analysis engine (ceval) loads HTML as a script and dies with "engine global
  // missing after script load" (prod regression 2026-07-05: `startsWith('/engine/')`
  // swallowed the asset subtree).
  assert.equal(isClientRoute('/engine/fairy-stockfish/stockfish.js'), false);
  assert.equal(isClientRoute('/engine/fairy-stockfish/stockfish.wasm'), false);
  assert.equal(isClientRoute('/engine/fairy-stockfish/stockfish.worker.js'), false);
  assert.equal(isClientRoute('/engine/fairy-stockfish/fortress-xiangqi.ini'), false);
});

test('isReviewShellRoute matches postgame review documents (COOP/COEP scope)', () => {
  // Bare dark-chess review + every /<variant>/game/:id review tenant.
  assert.equal(isReviewShellRoute('/game/abc123'), true);
  assert.equal(isReviewShellRoute('/xiangqi/game/xq_abc123'), true);
  assert.equal(isReviewShellRoute('/dark-xiangqi/game/dxq_abc123'), true);
  assert.equal(isReviewShellRoute('/fortress-xiangqi/game/fxq_abc123'), true);
  assert.equal(isReviewShellRoute('/jungle-flip/game/jgf_abc123'), true);
  assert.equal(isReviewShellRoute('/historical-xiangqi/game/hxq_abc123'), true);
  assert.equal(isReviewShellRoute('/game/abc123?ply=4'.split('?', 1)[0]!), true);
  // The standalone analysis board mounts the same ceval engine, so it needs the
  // COOP/COEP isolation headers too (else SharedArrayBuffer is unavailable).
  assert.equal(isReviewShellRoute('/analysis/xiangqi'), true);
  assert.equal(isReviewShellRoute('/analysis/banqi'), true);
  assert.equal(isReviewShellRoute('/analysis'), true);
  // A Chinese board (象棋AI分析, 揭棋在线分析) runs the same engine as its
  // English one; a retired or unknown board has no zh URL at all.
  assert.equal(isReviewShellRoute('/zh-hans/analysis/xiangqi'), true);
  assert.equal(isReviewShellRoute('/zh-hant/analysis/xiangqi'), true);
  assert.equal(isReviewShellRoute('/zh-hans/analysis/jieqi'), true);
  assert.equal(isReviewShellRoute('/zh-hant/analysis/gomoku'), true);
  assert.equal(isReviewShellRoute('/zh-hans/analysis/fortress-xiangqi'), false);
  assert.equal(isReviewShellRoute('/zh-hans/analysis/chess960'), false);
  assert.equal(isReviewShellRoute('/zh-hans/editor/xiangqi'), false);
  // The board editor has no engine: a plain client page, never cross-origin
  // isolated.
  assert.equal(isReviewShellRoute('/editor'), false);
  assert.equal(isReviewShellRoute('/editor/xiangqi'), false);
  // Practice from a position runs the engine against the learner; the practice
  // shelf itself mounts no board and stays a plain page. Only the exact path is
  // a route: anything under it 404s rather than booting the runner.
  assert.equal(isReviewShellRoute('/practice/position'), true);
  assert.equal(isReviewShellRoute('/practice'), false);
  assert.equal(isClientRoute('/practice/position'), true);
  assert.equal(isClientRoute('/practice/position/'), true);
  assert.equal(isClientRoute('/practice/position/extra'), false);
  assert.equal(isClientRoute('/practice/positions'), false);
  // One shelf exercise by slug (#521): a real set/position pair is a plain
  // client page (it only redirects to the study), anything else 404s.
  assert.equal(isClientRoute('/practice/endgames-horse/horse-vs-advisor'), true);
  assert.equal(isReviewShellRoute('/practice/endgames-horse/horse-vs-advisor'), false);
  assert.equal(isClientRoute('/practice/endgames-soldier/horse-vs-advisor'), false);
  assert.equal(isClientRoute('/practice/endgames-horse/no-such-position'), false);
  // The puzzle trainer mounts the same ceval engine after a puzzle is completed.
  // Both the list and a specific puzzle must be isolated, because the isolation
  // is fixed at document load and pushState nav between puzzles never reloads.
  assert.equal(isReviewShellRoute('/puzzles'), true);
  assert.equal(isReviewShellRoute('/puzzles/xq-mined-hxq_abc123-60'), true);
  assert.equal(isReviewShellRoute('/puzzles/bMpKA'), true);
  // Broadcast boards mount the engine and open in place from the event and
  // index pages, so the whole reader section is isolated; the ops console is not.
  assert.equal(isReviewShellRoute('/broadcast/xiangqi'), true);
  assert.equal(isReviewShellRoute('/broadcast/xiangqi/2026-xiangqi-league'), true);
  assert.equal(
    isReviewShellRoute('/broadcast/xiangqi/2026-xiangqi-league/round/2026-xiangqi-league-r05'),
    true,
  );
  assert.equal(isReviewShellRoute('/broadcast/xiangqi/board/2026-xiangqi-league-r05-b1'), true);
  assert.equal(isReviewShellRoute('/broadcast/xiangqi/calendar'), true);
  assert.equal(isReviewShellRoute('/broadcast/xiangqi/ops'), false);
  assert.equal(isReviewShellRoute('/broadcast/xiangqi/ops/tour/x'), false);
});

test('isReviewShellRoute excludes non-review surfaces (keeps them non-isolated)', () => {
  // Live rooms are postgame-engine-free; the rest of the site must stay
  // non-isolated so cross-origin flows (e.g. patron's Stripe redirect) are unaffected.
  assert.equal(isReviewShellRoute('/room/abc123'), false);
  assert.equal(isReviewShellRoute('/'), false);
  assert.equal(isReviewShellRoute('/patron'), false);
  assert.equal(isReviewShellRoute('/play'), false);
  assert.equal(isReviewShellRoute('/xiangqi/game/'), false); // no game id
  assert.equal(isReviewShellRoute('/historical-xiangqi/games'), false);
  assert.equal(isReviewShellRoute('/blog/dark-chess-concepts'), false);
  assert.equal(isReviewShellRoute('/a/b/game/c'), false); // too many segments
});

test('Gomoku analysis serves an isolated, indexable shell without an editor or study registration', () => {
  assert.equal(isClientRoute('/analysis/gomoku'), true);
  assert.equal(isClientRoute('/analysis/gomoku/'), true);
  assert.equal(isReviewShellRoute('/analysis/gomoku'), true);
  assert.equal(isNoindexRoute('/analysis/gomoku'), false);
  assert.equal(isNoindexRoute('/analysis/gomoku/'), false);
  // Out of the sitemap until Gomoku launched (2026-11-07); from 2026-12-02 every
  // launched board is listed, in all three languages.
  assert.equal(SITEMAP_STATIC_ROUTES.includes('/analysis/gomoku'), true);
  assert.equal(SITEMAP_STATIC_ROUTES.includes('/zh-hant/analysis/gomoku'), true);
  assert.equal(isClientRoute('/analysis/gomoku/extra'), false);
  // Chinese Checkers analysis: served like Gomoku's and, launched (#1232),
  // indexable and in the sitemap in all three languages.
  assert.equal(isClientRoute('/analysis/chinese-checkers'), true);
  assert.equal(isReviewShellRoute('/analysis/chinese-checkers'), true);
  assert.equal(isNoindexRoute('/analysis/chinese-checkers'), false);
  assert.equal(isNoindexRoute('/zh-hans/analysis/chinese-checkers'), false);
  assert.equal(SITEMAP_STATIC_ROUTES.includes('/analysis/chinese-checkers'), true);
  assert.equal(SITEMAP_STATIC_ROUTES.includes('/zh-hant/analysis/chinese-checkers'), true);
  assert.equal(isClientRoute('/analysis/chinese-checkers/extra'), false);
  assert.equal(isClientRoute('/analysis/unknown-variant'), false);
});

test('isClientRoute rejects unknown paths', () => {
  assert.equal(isClientRoute('/does-not-exist'), false);
  assert.equal(isClientRoute('/api/games/recent'), false);
  assert.equal(isClientRoute('/broadcast/xiangqi/board'), false);
  assert.equal(isClientRoute('/forum/general-discussion/extra'), false);
});

test('isPrivateOrReservedIp flags private, reserved, and unparseable addresses', () => {
  for (const ip of [
    '10.0.0.1',
    '172.16.5.4',
    '172.31.255.255',
    '192.168.1.1',
    '127.0.0.1',
    '169.254.10.1', // link-local
    '100.64.0.1', // CGNAT
    '100.127.255.1', // CGNAT upper
    '0.0.0.0',
    '::1', // IPv6 loopback
    'fc00::1', // unique-local
    'fd12:3456:789a::1', // unique-local
    'fe80::1ff:fe23:4567:890a', // link-local
    '::ffff:10.0.0.1', // IPv4-mapped private
    'unknown',
    '',
  ]) {
    assert.equal(isPrivateOrReservedIp(ip), true, `expected private/reserved: ${ip}`);
  }
});

test('isPrivateOrReservedIp treats real public addresses as public', () => {
  for (const ip of [
    '203.0.113.7',
    '8.8.8.8',
    '172.15.0.1', // just below 172.16/12
    '172.32.0.1', // just above 172.31
    '100.63.0.1', // just below CGNAT
    '100.128.0.1', // just above CGNAT
    '::ffff:8.8.8.8', // IPv4-mapped public
    '2606:4700:4700::1111', // public IPv6
  ]) {
    assert.equal(isPrivateOrReservedIp(ip), false, `expected public: ${ip}`);
  }
});

test('proxyTrustWarningFor warns only in production when the resolved IP is private', () => {
  const prod: RuntimeEnv = { RAILWAY_SERVICE_NAME: 'web' };
  // prod + private resolved IP → warns with the hop count, never header values
  const warning = proxyTrustWarningFor('10.0.0.5', 1, prod);
  assert.ok(warning?.includes('MISTBOARD_TRUSTED_PROXY_HOPS=1'));
  assert.equal(warning?.includes('10.0.0.5'), false);
  // prod + public resolved IP → no warning
  assert.equal(proxyTrustWarningFor('203.0.113.7', 1, prod), null);
  // non-production → never warns, even for a private IP
  assert.equal(proxyTrustWarningFor('10.0.0.5', 1, {}), null);
});

// Locale-prefixed study permalinks. The review-shell assert is the load-bearing
// one: that gate carries COOP/COEP, and a study page that misses it still
// renders but silently loses SharedArrayBuffer, so the engine dies on the
// localized URL only (same bug class as the /analysis saga).
test('locale-prefixed study permalinks are client routes AND review-shell routes', () => {
  for (const path of [
    '/study/Ab12cd',
    '/study/Ab12cd/Xy34ef',
    '/zh-hans/study/Ab12cd',
    '/zh-hans/study/Ab12cd/Xy34ef',
    '/zh-hant/study/Ab12cd',
    '/zh-hant/study/Ab12cd/Xy34ef',
  ]) {
    assert.equal(isClientRoute(path), true, `${path} should serve the SPA shell`);
    assert.equal(isReviewShellRoute(path), true, `${path} needs COOP/COEP for the engine`);
  }
});

test('the study list is a route in all three locales, and not a review shell', () => {
  for (const path of ['/study', '/zh-hans/study', '/zh-hant/study']) {
    assert.equal(isClientRoute(path), true, `${path} should serve the SPA shell`);
    assert.equal(isReviewShellRoute(path), false, `${path} mounts no engine`);
  }
});

test('a bogus locale prefix on a study path is not a route', () => {
  for (const path of [
    '/fr/study/Ab12cd',
    '/zh/study/Ab12cd',
    '/fr/study',
    '/zh/study',
    '/zh-hans/studies',
    '/study/Ab12cd/Xy34ef/extra',
  ]) {
    assert.equal(isClientRoute(path), false, `${path} should not match`);
  }
});

test('unified Ops and the legacy report routes are client shells kept out of search', () => {
  for (const path of ['/ops', '/ops/', '/metrics', '/readouts']) {
    assert.equal(isClientRoute(path), true, path);
    assert.equal(isNoindexRoute(path), true, path);
  }
});

test('withRequestQuery carries a tagged link through a redirect target', () => {
  assert.equal(withRequestQuery('/feed', ''), '/feed');
  assert.equal(withRequestQuery('/feed', '?'), '/feed');
  assert.equal(
    withRequestQuery('/feed', '?utm_source=x&utm_campaign=y'),
    '/feed?utm_source=x&utm_campaign=y',
  );
  // A target with its own query keeps it and gains the request's after it.
  assert.equal(
    withRequestQuery('/games/search?a=1', '?utm_source=x'),
    '/games/search?a=1&utm_source=x',
  );
  // A fragment stays last.
  assert.equal(
    withRequestQuery('/changelog#2026-12', '?utm_source=x'),
    '/changelog?utm_source=x#2026-12',
  );
});
