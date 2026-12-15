import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { alertThrottleKey, type EngineAlertEmailPayload } from './engine-alert-email.js';
import {
  API_P95_ALERT_KIND,
  HTTP_5XX_ALERT_KIND,
  type HttpAlertLimits,
  type HttpAlertWindow,
  HttpCounters,
  httpAlertLimits,
  httpApiLatencyAlert,
  httpCounters,
  httpMetricFields,
  httpRouteGroup,
  httpServerErrorAlert,
} from './http-metrics.js';
import { infraAlertFields, logger, startObservability, trackHttpRequest } from './obs.js';
import { answerApiFailure, logHttpRouteFailure } from './server-http.js';

const LIMITS: HttpAlertLimits = {
  serverErrorRatePct: 5,
  serverErrorMinCount: 20,
  apiP95Ms: 3_000,
  apiP95MinRequests: 100,
};

function windowOf(fields: Partial<HttpAlertWindow>): HttpAlertWindow {
  return {
    windowMs: 5 * 60_000,
    responses: 0,
    serverErrors: 0,
    apiRequests: 0,
    apiAtOrOverP95Limit: 0,
    ...fields,
  };
}

test('route groups: static, page, api and the poll routes apart', () => {
  const cases: [string, string, string][] = [
    ['GET', '/assets/index-abc123.js', 'static'],
    ['GET', '/og/game/xq_1.png?lang=zh-hans', 'static'],
    ['GET', '/engine/pikafish-jieqi/pikafish.wasm?v=3', 'static'],
    ['GET', '/sitemap.xml', 'static'],
    ['GET', '/robots.txt', 'static'],
    ['GET', '/', 'page'],
    ['GET', '/game/abc', 'page'],
    ['GET', '/zh-hans/rules/banqi/', 'page'],
    ['GET', '/study/s1/c2?ply=4', 'page'],
    ['GET', '/api/games/abc/events', 'api'],
    ['POST', '/api/lobby', 'api'],
    ['DELETE', '/api/lobby/ticket-1', 'api'],
    ['POST', '/admin/drain', 'api'],
    ['GET', '/health', 'heartbeat'],
    ['GET', '/api/ping?t=1', 'heartbeat'],
    ['POST', '/api/live-invites/heartbeat', 'heartbeat'],
    ['GET', '/api/live-invites', 'heartbeat'],
    ['GET', '/api/lobby/ticket-1', 'heartbeat'],
    ['GET', '/api/live-stats', 'heartbeat'],
    ['GET', '/api/watch/live', 'heartbeat'],
    ['GET', '/api/players/online', 'heartbeat'],
    ['GET', '/api/relations/online-following', 'heartbeat'],
  ];
  for (const [method, url, group] of cases) {
    assert.equal(httpRouteGroup(method, url), group, `${method} ${url}`);
  }
});

function fakeResponse(statusCode: number) {
  return Object.assign(new EventEmitter(), { statusCode, writableFinished: false });
}

test('every finished response is counted by group and status class, an abort as aborted', (t) => {
  const counters = new HttpCounters({ apiSlowMs: 3_000 });
  let clock = 1_000;
  t.mock.method(performance, 'now', () => clock);
  const answer = (method: string, url: string, status: number, ms: number, event = 'finish') => {
    const response = fakeResponse(status);
    trackHttpRequest(
      { method, url } as IncomingMessage,
      response as unknown as ServerResponse,
      counters,
    );
    clock += ms;
    response.emit(event);
    response.emit('close'); // the close after a finish must not count twice
  };
  answer('GET', '/api/games/a', 200, 10);
  answer('GET', '/api/games/b', 200, 30);
  answer('POST', '/api/lobby', 500, 50);
  answer('GET', '/api/games/c', 404, 20);
  answer('GET', '/game/a', 302, 5);
  answer('GET', '/assets/a.js', 200, 2);
  answer('GET', '/api/ping', 200, 1);
  answer('GET', '/api/games/d', 200, 99, 'close'); // client went away first

  const { groups, window } = counters.snapshot(10_000);
  assert.equal(groups.api.requests, 5);
  assert.deepEqual(groups.api.byClass, { '2xx': 2, '3xx': 0, '4xx': 1, '5xx': 1, aborted: 1 });
  assert.equal(groups.api.p50Ms, 20);
  assert.equal(groups.api.p95Ms, 50);
  assert.equal(groups.api.maxMs, 50);
  assert.equal(groups.page.byClass['3xx'], 1);
  assert.equal(groups.static.byClass['2xx'], 1);
  assert.equal(groups.heartbeat.requests, 1);
  assert.deepEqual(window, {
    windowMs: 5 * 60_000,
    responses: 7,
    serverErrors: 1,
    apiRequests: 4,
    apiAtOrOverP95Limit: 0,
  });

  const fields = httpMetricFields(groups);
  assert.equal(fields.http_api_tick, 5);
  assert.equal(fields.http_api_5xx_tick, 1);
  assert.equal(fields.http_api_aborted_tick, 1);
  assert.equal(fields.http_api_p95_ms, 50);
  assert.equal(fields.http_heartbeat_tick, 1);
  assert.equal(fields.http_static_max_ms, 2);

  // The next tick starts empty; the window still holds the last one.
  const next = counters.snapshot(15_000);
  assert.equal(next.groups.api.requests, 0);
  assert.equal(next.groups.api.p95Ms, 0);
  assert.equal(next.window.serverErrors, 1);
  // Five minutes on, the old tick has left the window.
  assert.equal(counters.snapshot(10_000 + 5 * 60_000).window.serverErrors, 0);
});

// #1431: a Fog bot create refused with 503 engine_busy is a server error the
// http_5xx_rate alert counts, in the api group, not a 4xx it would miss.
test('a 503 engine_busy from POST /api/rooms counts as an api 5xx', (t) => {
  const counters = new HttpCounters({ apiSlowMs: 3_000 });
  t.mock.method(performance, 'now', () => 1_000);
  const response = fakeResponse(503);
  trackHttpRequest(
    { method: 'POST', url: '/api/rooms' } as IncomingMessage,
    response as unknown as ServerResponse,
    counters,
  );
  response.emit('finish');
  const { groups, window } = counters.snapshot(10_000);
  assert.equal(groups.api.byClass['5xx'], 1);
  assert.equal(window.serverErrors, 1);
});

test('a flood keeps a bounded latency sample', () => {
  const counters = new HttpCounters({ apiSlowMs: 3_000, random: () => 0.999 });
  for (let i = 0; i < 50_000; i += 1) counters.record('static', '2xx', i % 7);
  const { groups } = counters.snapshot();
  assert.equal(groups.static.requests, 50_000);
  assert.ok(groups.static.maxMs <= 6);
});

test('the 5xx alert fires on a share at the limit with enough errors', () => {
  const alert = httpServerErrorAlert(windowOf({ responses: 200, serverErrors: 25 }), LIMITS);
  assert.ok(alert);
  assert.equal(alert.alert_kind, HTTP_5XX_ALERT_KIND);
  assert.equal(alert.severity, 'warning');
  assert.equal(alert.server_error_rate_pct, 12.5);
  assert.equal(alert.server_error_rate_limit_pct, 5);
  assert.ok(httpServerErrorAlert(windowOf({ responses: 400, serverErrors: 20 }), LIMITS));
});

test('the 5xx alert stays quiet under the share, under the count, or disabled', () => {
  // 2% of a busy window.
  assert.equal(httpServerErrorAlert(windowOf({ responses: 1000, serverErrors: 20 }), LIMITS), null);
  // Half of a quiet window is still only five errors.
  assert.equal(httpServerErrorAlert(windowOf({ responses: 10, serverErrors: 5 }), LIMITS), null);
  assert.equal(httpServerErrorAlert(windowOf({}), LIMITS), null);
  assert.equal(
    httpServerErrorAlert(windowOf({ responses: 100, serverErrors: 100 }), {
      ...LIMITS,
      serverErrorRatePct: 0,
    }),
    null,
  );
});

test('the api p95 alert fires exactly when the nearest-rank p95 reaches the limit', () => {
  // 100 requests: p95 is the 95th smallest, so 6 slow ones put it at the limit.
  const alert = httpApiLatencyAlert(windowOf({ apiRequests: 100, apiAtOrOverP95Limit: 6 }), LIMITS);
  assert.ok(alert);
  assert.equal(alert.alert_kind, API_P95_ALERT_KIND);
  assert.equal(alert.api_p95_limit_ms, 3_000);
  assert.equal(
    httpApiLatencyAlert(windowOf({ apiRequests: 100, apiAtOrOverP95Limit: 5 }), LIMITS),
    null,
  );
  // Cross-check the count rule against a real sorted sample.
  for (const slow of [5, 6]) {
    const samples = [...Array(100 - slow).fill(10), ...Array(slow).fill(4_000)].sort(
      (a, b) => a - b,
    );
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    const fired = httpApiLatencyAlert(
      windowOf({ apiRequests: 100, apiAtOrOverP95Limit: slow }),
      LIMITS,
    );
    assert.equal(fired !== null, p95 >= 3_000);
  }
});

test('the api p95 alert stays quiet below its request floor or disabled', () => {
  assert.equal(
    httpApiLatencyAlert(windowOf({ apiRequests: 99, apiAtOrOverP95Limit: 99 }), LIMITS),
    null,
  );
  assert.equal(
    httpApiLatencyAlert(windowOf({ apiRequests: 500, apiAtOrOverP95Limit: 500 }), {
      ...LIMITS,
      apiP95Ms: 0,
    }),
    null,
  );
});

test('the HTTP alerts throttle in their own buckets', () => {
  const keys = new Set([
    alertThrottleKey(httpServerErrorAlert(windowOf({ responses: 40, serverErrors: 40 }), LIMITS)!),
    alertThrottleKey(
      httpApiLatencyAlert(windowOf({ apiRequests: 200, apiAtOrOverP95Limit: 200 }), LIMITS)!,
    ),
    alertThrottleKey(
      infraAlertFields(
        { rssMb: 5_000, loopLagP99Ms: 0, loopLagMaxMs: 0 },
        { rssWarnMb: 4_096, rssMb: 19_660, loopLagP99Ms: 0 },
      )!,
    ),
  ]);
  assert.equal(keys.size, 3);
});

test('the limits read their env overrides and keep the named defaults', () => {
  assert.deepEqual(httpAlertLimits({}), LIMITS);
  assert.deepEqual(
    httpAlertLimits({
      MISTBOARD_ALERT_HTTP_5XX_RATE_PCT: '10',
      MISTBOARD_ALERT_API_P95_MS: '0',
      MISTBOARD_ALERT_API_P95_MIN_REQUESTS: 'nope',
    }),
    { ...LIMITS, serverErrorRatePct: 10, apiP95Ms: 0 },
  );
});

test('the metrics tick logs the HTTP fields and sends a 5xx alert', async (t) => {
  const metrics: Record<string, unknown>[] = [];
  t.mock.method(logger, 'info', (fields: Record<string, unknown>) => {
    if (fields.kind === 'metrics') metrics.push(fields);
  });
  t.mock.method(logger, 'warn', () => {});
  const alerts: EngineAlertEmailPayload[] = [];
  const stop = startObservability({ roomCount: () => 0, wsClientCount: () => 0 }, 50, (alert) => {
    alerts.push(alert);
  });
  t.after(stop);
  for (let i = 0; i < 30; i += 1) httpCounters.record('api', '5xx', 12);
  for (let i = 0; i < 20 && metrics.length === 0; i += 1) await delay(25);
  assert.ok(metrics.some((m) => m.http_api_5xx_tick === 30 && m.http_api_p95_ms === 12));
  assert.ok(alerts.some((a) => a.alert_kind === HTTP_5XX_ALERT_KIND));
  assert.ok(!alerts.some((a) => a.alert_kind === API_P95_ALERT_KIND));
});

test('a route failure logs its route pattern and stack, never the raw path', (t) => {
  const errors: Record<string, unknown>[] = [];
  const warnings: Record<string, unknown>[] = [];
  t.mock.method(logger, 'error', (fields: Record<string, unknown>) => errors.push(fields));
  t.mock.method(logger, 'warn', (fields: Record<string, unknown>) => warnings.push(fields));
  logHttpRouteFailure('/sitemap-games-3.xml', new Error('db down'), '500');
  logHttpRouteFailure('/study/secret-study/secret-chapter?token=x', new Error('gone'), 'fallback');
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.kind, 'http_route_failure');
  assert.equal(errors[0]!.answer, '500');
  assert.match(String(errors[0]!.stack), /db down\n\s+at /);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0]!.route), /^\/study\/:id/);
  assert.ok(!JSON.stringify(warnings).includes('secret'));

  const response = { headersSent: false, writeHead() {}, end() {} };
  answerApiFailure(
    response as unknown as Parameters<typeof answerApiFailure>[0],
    '/api/games/secret-room',
    new Error('boom'),
  );
  const api = errors.at(-1)!;
  assert.equal(api.kind, 'api_handler_failure');
  assert.equal(api.route, '/api/games/:id');
  assert.match(String(api.stack), /boom\n\s+at /);
});
