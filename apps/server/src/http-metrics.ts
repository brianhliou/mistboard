// HTTP response counters for the 5 s metrics line and the HTTP alerts (#1417).
//
// Every response the Node request handler finishes is counted by route group
// and status class, with its latency. WebSocket upgrades never reach the
// request handler, so they are excluded by construction. Railway's own p99 is
// dominated by those upgrades and the poll routes, so it cannot alert; these
// counters can, because the poll routes have a group of their own.
//
// Labels are fixed words only: a group, a status class. No path, id or query
// leaves this file.
import type { EngineAlertEmailPayload } from './engine-alert-email.js';

export const HTTP_ROUTE_GROUPS = ['static', 'page', 'api', 'heartbeat'] as const;
export type HttpRouteGroup = (typeof HTTP_ROUTE_GROUPS)[number];
export const HTTP_STATUS_CLASSES = ['2xx', '3xx', '4xx', '5xx', 'aborted'] as const;
export type HttpStatusClass = (typeof HTTP_STATUS_CLASSES)[number];

// Routes a page calls on a timer to say it is still there or to ask whether
// anything changed. Their volume and latency say how many tabs are open, not
// how the site is doing, so they are kept out of the api group.
const HEARTBEAT_PATHS = new Set([
  '/health',
  '/api/ping',
  '/api/live-invites',
  '/api/live-invites/heartbeat',
  '/api/live-stats',
  '/api/watch/live',
  '/api/players/online',
  '/api/relations/online-following',
]);
// GET /api/lobby/:id is the seeker's poll that keeps its seek listed.
const LOBBY_SEEK_POLL = /^\/api\/lobby\/[^/]+$/;

export function httpRouteGroup(method: string | undefined, url: string): HttpRouteGroup {
  const raw = url.split('?', 1)[0] ?? '/';
  const pathname = raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
  if (HEARTBEAT_PATHS.has(pathname)) return 'heartbeat';
  if (method === 'GET' && LOBBY_SEEK_POLL.test(pathname)) return 'heartbeat';
  if (pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/admin/')) {
    return 'api';
  }
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  return last.includes('.') ? 'static' : 'page';
}

export function httpStatusClass(statusCode: number, finished: boolean): HttpStatusClass {
  if (!finished) return 'aborted';
  if (statusCode >= 500) return '5xx';
  if (statusCode >= 400) return '4xx';
  if (statusCode >= 300) return '3xx';
  return '2xx';
}

// One tick keeps at most this many latency samples per group; past it, a
// reservoir keeps an even sample, so a flood cannot grow memory.
const MAX_LATENCY_SAMPLES_PER_TICK = 2_048;

// The alerts judge a rolling window of ticks, not one 5 s tick: one slow
// request in a quiet tick is not an incident.
export const HTTP_ALERT_WINDOW_MS = 5 * 60 * 1000;
// Starting thresholds, deliberately loose (2026-12-13): page on an outage,
// not on a bad request. Each is overridable by env, 0 disables.
export const HTTP_5XX_ALERT_RATE_PCT = 5;
export const HTTP_5XX_ALERT_MIN_COUNT = 20;
export const API_P95_ALERT_MS = 3_000;
export const API_P95_ALERT_MIN_REQUESTS = 100;
export const HTTP_5XX_ALERT_KIND = 'http_5xx_rate';
export const API_P95_ALERT_KIND = 'http_api_p95';

export type HttpAlertLimits = {
  serverErrorRatePct: number;
  serverErrorMinCount: number;
  apiP95Ms: number;
  apiP95MinRequests: number;
};

export function httpAlertLimits(env: NodeJS.ProcessEnv = process.env): HttpAlertLimits {
  return {
    serverErrorRatePct: envInt(env, 'MISTBOARD_ALERT_HTTP_5XX_RATE_PCT', HTTP_5XX_ALERT_RATE_PCT),
    serverErrorMinCount: envInt(
      env,
      'MISTBOARD_ALERT_HTTP_5XX_MIN_COUNT',
      HTTP_5XX_ALERT_MIN_COUNT,
    ),
    apiP95Ms: envInt(env, 'MISTBOARD_ALERT_API_P95_MS', API_P95_ALERT_MS),
    apiP95MinRequests: envInt(
      env,
      'MISTBOARD_ALERT_API_P95_MIN_REQUESTS',
      API_P95_ALERT_MIN_REQUESTS,
    ),
  };
}

function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

type GroupTick = {
  byClass: Record<HttpStatusClass, number>;
  samples: number[];
  seen: number;
};

export type HttpGroupStats = {
  requests: number;
  byClass: Record<HttpStatusClass, number>;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
};

/** The window the alerts read: sums over the last HTTP_ALERT_WINDOW_MS of ticks. */
export type HttpAlertWindow = {
  windowMs: number;
  responses: number;
  serverErrors: number;
  apiRequests: number;
  apiAtOrOverP95Limit: number;
};

type WindowTick = {
  at: number;
  responses: number;
  serverErrors: number;
  apiRequests: number;
  apiSlow: number;
};

export class HttpCounters {
  private groups = new Map<HttpRouteGroup, GroupTick>();
  private window: WindowTick[] = [];
  private tickApiSlow = 0;
  private readonly random: () => number;
  apiSlowMs: number;

  constructor(options: { apiSlowMs?: number; random?: () => number } = {}) {
    this.apiSlowMs = options.apiSlowMs ?? httpAlertLimits().apiP95Ms;
    this.random = options.random ?? Math.random;
  }

  record(group: HttpRouteGroup, statusClass: HttpStatusClass, latencyMs: number): void {
    let tick = this.groups.get(group);
    if (!tick) {
      tick = { byClass: emptyClasses(), samples: [], seen: 0 };
      this.groups.set(group, tick);
    }
    tick.byClass[statusClass] += 1;
    if (statusClass === 'aborted') return;
    tick.seen += 1;
    if (tick.samples.length < MAX_LATENCY_SAMPLES_PER_TICK) tick.samples.push(latencyMs);
    else {
      const slot = Math.floor(this.random() * tick.seen);
      if (slot < MAX_LATENCY_SAMPLES_PER_TICK) tick.samples[slot] = latencyMs;
    }
    if (group === 'api' && this.apiSlowMs > 0 && latencyMs >= this.apiSlowMs) {
      this.tickApiSlow += 1;
    }
  }

  /** Ends the tick: its per-group stats, and the rolling window the alerts read. */
  snapshot(now = Date.now()): {
    groups: Record<HttpRouteGroup, HttpGroupStats>;
    window: HttpAlertWindow;
  } {
    const groups = {} as Record<HttpRouteGroup, HttpGroupStats>;
    for (const group of HTTP_ROUTE_GROUPS) {
      const tick = this.groups.get(group);
      const byClass = tick?.byClass ?? emptyClasses();
      const sorted = [...(tick?.samples ?? [])].sort((a, b) => a - b);
      groups[group] = {
        requests: HTTP_STATUS_CLASSES.reduce((sum, c) => sum + byClass[c], 0),
        byClass,
        p50Ms: Math.round(nearestRank(sorted, 0.5)),
        p95Ms: Math.round(nearestRank(sorted, 0.95)),
        maxMs: Math.round(sorted[sorted.length - 1] ?? 0),
      };
    }
    const api = groups.api;
    this.window.push({
      at: now,
      responses: HTTP_ROUTE_GROUPS.reduce(
        (sum, g) => sum + groups[g].requests - groups[g].byClass.aborted,
        0,
      ),
      serverErrors: HTTP_ROUTE_GROUPS.reduce((sum, g) => sum + groups[g].byClass['5xx'], 0),
      apiRequests: api.requests - api.byClass.aborted,
      apiSlow: this.tickApiSlow,
    });
    while (this.window.length > 0 && this.window[0]!.at <= now - HTTP_ALERT_WINDOW_MS) {
      this.window.shift();
    }
    this.groups.clear();
    this.tickApiSlow = 0;
    const window: HttpAlertWindow = {
      windowMs: HTTP_ALERT_WINDOW_MS,
      responses: 0,
      serverErrors: 0,
      apiRequests: 0,
      apiAtOrOverP95Limit: 0,
    };
    for (const tick of this.window) {
      window.responses += tick.responses;
      window.serverErrors += tick.serverErrors;
      window.apiRequests += tick.apiRequests;
      window.apiAtOrOverP95Limit += tick.apiSlow;
    }
    return { groups, window };
  }
}

export const httpCounters = new HttpCounters();

/** The metrics-line fields: per group, the count per status class and latency. */
export function httpMetricFields(
  groups: Record<HttpRouteGroup, HttpGroupStats>,
): Record<string, number> {
  const fields: Record<string, number> = {};
  for (const group of HTTP_ROUTE_GROUPS) {
    const stats = groups[group];
    fields[`http_${group}_tick`] = stats.requests;
    for (const statusClass of HTTP_STATUS_CLASSES) {
      fields[`http_${group}_${statusClass}_tick`] = stats.byClass[statusClass];
    }
    fields[`http_${group}_p50_ms`] = stats.p50Ms;
    fields[`http_${group}_p95_ms`] = stats.p95Ms;
    fields[`http_${group}_max_ms`] = stats.maxMs;
  }
  return fields;
}

/** A 5xx share over the window at or past the limit, with enough 5xx to mean it. */
export function httpServerErrorAlert(
  window: HttpAlertWindow,
  limits: HttpAlertLimits = httpAlertLimits(),
): EngineAlertEmailPayload | null {
  if (limits.serverErrorRatePct <= 0 || window.responses === 0) return null;
  if (window.serverErrors < Math.max(1, limits.serverErrorMinCount)) return null;
  const ratePct = (window.serverErrors / window.responses) * 100;
  if (ratePct < limits.serverErrorRatePct) return null;
  return {
    severity: 'warning',
    alert_kind: HTTP_5XX_ALERT_KIND,
    window_minutes: Math.round(window.windowMs / 60_000),
    responses: window.responses,
    server_errors: window.serverErrors,
    server_error_rate_pct: Math.round(ratePct * 10) / 10,
    server_error_rate_limit_pct: limits.serverErrorRatePct,
  };
}

/**
 * The api group's p95 over the window at or past the limit. The nearest-rank
 * p95 of n samples reaches the limit exactly when at least n - ceil(0.95 n) + 1
 * of them do, so a count of slow requests answers it with no sample kept.
 */
export function httpApiLatencyAlert(
  window: HttpAlertWindow,
  limits: HttpAlertLimits = httpAlertLimits(),
): EngineAlertEmailPayload | null {
  if (limits.apiP95Ms <= 0) return null;
  const n = window.apiRequests;
  if (n === 0 || n < limits.apiP95MinRequests) return null;
  const needed = n - Math.ceil(n * 0.95) + 1;
  if (window.apiAtOrOverP95Limit < needed) return null;
  return {
    severity: 'warning',
    alert_kind: API_P95_ALERT_KIND,
    window_minutes: Math.round(window.windowMs / 60_000),
    api_requests: n,
    api_requests_at_or_over_limit: window.apiAtOrOverP95Limit,
    api_p95_limit_ms: limits.apiP95Ms,
  };
}

function emptyClasses(): Record<HttpStatusClass, number> {
  return { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, aborted: 0 };
}

function nearestRank(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]!;
}
