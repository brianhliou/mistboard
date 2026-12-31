// Observability: a single logger + a periodic metrics tick. Kept deliberately
// minimal: stdout-only, no SaaS dependency. In dev (TTY) we pretty-print; in
// prod we emit JSON lines that Railway's log capture indexes natively.
//
// Add structured fields to logs by passing an object as the first arg:
//   logger.info({ kind: 'engine_move', game_id, mode, ms }, 'engine move ok');
//
// The metrics tick emits a `kind: 'metrics'` line every N seconds with the
// gauges that matter for capacity decisions: room count, ws client count,
// event-loop lag percentiles, heap/rss.

import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import {
  monitorEventLoopDelay,
  PerformanceObserver,
  constants as perfConstants,
  performance,
} from 'node:perf_hooks';
import pino, { type Logger } from 'pino';
import { DailyRttAccumulator, normalizeLatencyRegion } from './daily-rtt.js';
import {
  ALERT_LOG_KINDS,
  type EngineAlertEmailPayload,
  sendEngineAlertNotification,
} from './engine-alert-email.js';
import { isTimeoutish, type KnownEngineFailure } from './engine-known-failures.js';
import {
  type HttpCounters,
  httpAlertLimits,
  httpApiLatencyAlert,
  httpCounters,
  httpMetricFields,
  httpRouteGroup,
  httpServerErrorAlert,
  httpStatusClass,
} from './http-metrics.js';
import { HTTP_ROUTE_WORDS } from './http-route-words.js';
import {
  deliverEnginePoolWaitDigest,
  persistEnginePoolWait,
  poolWaitDayWarrantsDigest,
} from './persistence-engine-capacity.js';

const isProd = process.env.NODE_ENV === 'production' || !process.stdout.isTTY;
const level = process.env.LOG_LEVEL ?? 'info';

export const logger: Logger = pino(
  isProd
    ? { level }
    : {
        level,
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname' },
        },
      },
);

export interface ObsSources {
  roomCount: () => number;
  wsClientCount: () => number;
}

export const LOOP_LAG_WARMUP_GRACE_MS = 120_000;
const WORK_PULSE_MS = 20;
const MAX_COMPLETED_WORK = 1024;
const MAX_STALL_WORK = 20;

// Page routes. /api routes are named segment by segment below.
const HTTP_ROUTE_PATTERNS: [RegExp, string][] = [
  [/^\/study\/[^/]+\/[^/]+\/?$/, '/study/:id/:chapterId'],
  [/^\/study\/[^/]+\/?$/, '/study/:id'],
  [
    /^\/(game|watch|player|profile|u|bot|blog|articles|rules|practice|analysis|editor)\/[^/]+(?:\/.*)?$/,
    '/$1/:id',
  ],
  [/^\/(players\/teams|players|puzzles)\/[^/]+(?:\/.*)?$/, '/$1/:id'],
  [/^\/(assets|og)\/.*$/, '/$1/:path'],
];
const API_ROUTE_MAX_SEGMENTS = 8;

// Only literal route grammar leaves this function. Unknown paths fail closed;
// neither query strings nor user-controlled ids/slugs become diagnostic labels.
// An /api path keeps each segment that is a route word (HTTP_ROUTE_WORDS) and
// names every other one ':id', so the label is the matched pattern
// ('/api/xiangqi/broadcasts/boards/:id/events') with bounded cardinality.
export function httpRoutePattern(url: string): string {
  const pathname = url.split('?', 1)[0] ?? '/';
  if (pathname.startsWith('/api/') || pathname === '/api') return apiRoutePattern(pathname);
  const locale = pathname.match(/^\/(zh-hans|zh-hant|vi)(?=\/)/)?.[0] ?? '';
  const path = pathname.slice(locale.length);
  if (/^\/(?:|health|metrics|players|players\/teams|puzzles)\/?$/.test(path)) return locale + path;
  for (const [pattern, label] of HTTP_ROUTE_PATTERNS) {
    if (pattern.test(path)) return locale + path.replace(pattern, label);
  }
  return '/:unclassified';
}

function apiRoutePattern(pathname: string): string {
  // A trailing slash names the same route.
  const end = pathname.length > 1 && pathname.endsWith('/') ? pathname.length - 1 : pathname.length;
  let label = '';
  let from = 1;
  for (let i = 0; from <= end; i += 1) {
    if (i === API_ROUTE_MAX_SEGMENTS) return `${label}/:rest`;
    const slash = pathname.indexOf('/', from);
    const to = slash === -1 || slash > end ? end : slash;
    const segment = pathname.slice(from, to);
    label += HTTP_ROUTE_WORDS.has(segment) ? `/${segment}` : '/:id';
    from = to + 1;
  }
  return label;
}

type BackgroundJobName =
  | 'engine_pool_wait_digest'
  | 'tenant_deadline_sweep'
  | 'patron_expiry_sweep'
  | 'study_curator'
  | 'xiangqi_broadcast_poll'
  | 'xiangqi_broadcast_analysis'
  | 'fair_play_scorer'
  | 'bot_vs_bot_scheduler'
  | 'game_analysis'
  | 'game_decisions'
  | 'guest_abort_sweep'
  | 'stale_paused_sweep'
  | 'engine_seat_renewal'
  | 'fog_engine_keepalive'
  | 'uci_session_sweep'
  | 'puzzle_snapshot_load'
  | 'sitemap_warmup'
  | `sitemap_section_refresh:${string}`
  | 'player_pages_refresh'
  | 'xiangqi_broadcast_index_refresh';

type WorkSpan = {
  kind: 'http' | 'job';
  name: string;
  method?: string;
  started_at_ms: number;
  finished_at_ms?: number;
};
// cpuUserUs/cpuSystemUs: process.cpuUsage() across the window, all threads.
// A stall with little CPU was a wait (sync I/O, a throttled container), not work.
type StallWindow = { start: number; end: number; cpuUserUs?: number; cpuSystemUs?: number };

const MAX_GC_PAUSES = 1024;
const GC_KIND_LABELS = new Map<number, string>([
  [perfConstants.NODE_PERFORMANCE_GC_MAJOR, 'major'],
  [perfConstants.NODE_PERFORMANCE_GC_MINOR, 'minor'],
  [perfConstants.NODE_PERFORMANCE_GC_INCREMENTAL, 'incremental'],
  [perfConstants.NODE_PERFORMANCE_GC_WEAKCB, 'weakcb'],
]);

export type GcStallFields = {
  gc_count: number;
  gc_pause_ms: number;
  gc_pause_max_ms: number;
  gc_pause_max_kind: string;
  gc_pauses_dropped: number;
};

/** Garbage-collection pauses of the current metrics tick, in epoch ms. */
export class GcPauses {
  private starts: number[] = [];
  private durations: number[] = [];
  private kinds: number[] = [];
  private cursor = 0;
  private dropped = 0;

  // Full, it overwrites the oldest pause: the stall being reported is recent.
  record(startMs: number, durationMs: number, kind: number): void {
    if (this.starts.length < MAX_GC_PAUSES) {
      this.starts.push(startMs);
      this.durations.push(durationMs);
      this.kinds.push(kind);
      return;
    }
    this.starts[this.cursor] = startMs;
    this.durations[this.cursor] = durationMs;
    this.kinds[this.cursor] = kind;
    this.cursor = (this.cursor + 1) % MAX_GC_PAUSES;
    this.dropped += 1;
  }

  across(windows: StallWindow[]): GcStallFields {
    let count = 0;
    let total = 0;
    let longest = 0;
    let longestKind = -1;
    for (let i = 0; i < this.starts.length; i += 1) {
      const start = this.starts[i]!;
      const duration = this.durations[i]!;
      if (!windows.some((w) => start < w.end && start + duration > w.start)) continue;
      count += 1;
      total += duration;
      if (duration > longest) {
        longest = duration;
        longestKind = this.kinds[i]!;
      }
    }
    return {
      gc_count: count,
      gc_pause_ms: roundTenth(total),
      gc_pause_max_ms: roundTenth(longest),
      gc_pause_max_kind: count === 0 ? 'none' : (GC_KIND_LABELS.get(longestKind) ?? 'other'),
      gc_pauses_dropped: this.dropped,
    };
  }

  endTick(): void {
    this.starts = [];
    this.durations = [];
    this.kinds = [];
    this.cursor = 0;
    this.dropped = 0;
  }
}

export function cpuStallFields(windows: StallWindow[]): {
  cpu_window_ms: number;
  cpu_user_ms: number;
  cpu_system_ms: number;
} {
  let wall = 0;
  let user = 0;
  let system = 0;
  for (const w of windows) {
    wall += w.end - w.start;
    user += w.cpuUserUs ?? 0;
    system += w.cpuSystemUs ?? 0;
  }
  return {
    cpu_window_ms: wall,
    cpu_user_ms: roundTenth(user / 1000),
    cpu_system_ms: roundTenth(system / 1000),
  };
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

export class InFlightWork {
  private active = new Map<number, WorkSpan>();
  private completed: WorkSpan[] = [];
  private completedCursor = 0;
  private evicted = 0;
  private nextId = 0;

  startHttp(method: string, url: string, at = Date.now()): () => void {
    return this.start({
      kind: 'http',
      name: httpRoutePattern(url),
      method: /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)$/.test(method)
        ? method
        : 'OTHER',
      started_at_ms: at,
    });
  }

  startJob(name: BackgroundJobName, at = Date.now()): () => void {
    return this.start({ kind: 'job', name, started_at_ms: at });
  }

  private start(span: WorkSpan): () => void {
    const id = this.nextId++;
    this.active.set(id, span);
    return () => {
      if (!this.active.delete(id)) return;
      span.finished_at_ms = Date.now();
      // Work shorter than the sampling resolution cannot span a measured stall.
      if (span.finished_at_ms - span.started_at_ms < WORK_PULSE_MS) return;
      if (this.completed.length < MAX_COMPLETED_WORK) this.completed.push(span);
      else {
        this.completed[this.completedCursor] = span;
        this.completedCursor = (this.completedCursor + 1) % MAX_COMPLETED_WORK;
        this.evicted += 1;
      }
    };
  }

  across(windows: StallWindow[], now = Date.now()): { work: string; omitted: number } {
    const candidates = [...this.active.values(), ...this.completed]
      .filter((span) =>
        windows.some(
          ({ start, end }) => span.started_at_ms < end && (span.finished_at_ms ?? now) > start,
        ),
      )
      .sort(
        (a, b) =>
          (b.finished_at_ms ?? now) -
          b.started_at_ms -
          ((a.finished_at_ms ?? now) - a.started_at_ms),
      );
    return {
      work: JSON.stringify(
        candidates.slice(0, MAX_STALL_WORK).map((span) => ({
          ...span,
          elapsed_ms: (span.finished_at_ms ?? now) - span.started_at_ms,
        })),
      ),
      omitted: this.evicted + Math.max(0, candidates.length - MAX_STALL_WORK),
    };
  }

  endTick(): void {
    this.completed = [];
    this.completedCursor = 0;
    this.evicted = 0;
  }
}

export const inFlightWork = new InFlightWork();

export async function observeBackgroundJob<T>(
  name: BackgroundJobName,
  run: () => Promise<T>,
): Promise<T> {
  const end = inFlightWork.startJob(name);
  try {
    return await run();
  } finally {
    end();
  }
}

/** The synchronous twin, for a timer whose whole body runs on one loop turn. */
export function observeBackgroundJobSync<T>(name: BackgroundJobName, run: () => T): T {
  const end = inFlightWork.startJob(name);
  try {
    return run();
  } finally {
    end();
  }
}

export function trackHttpRequest(
  request: IncomingMessage,
  response: ServerResponse,
  counters: HttpCounters = httpCounters,
): void {
  const startedAt = performance.now();
  const end = inFlightWork.startHttp(request.method ?? 'OTHER', request.url ?? '/');
  // Grouped now: a route may rewrite request.url before it answers.
  const group = httpRouteGroup(request.method, request.url ?? '/');
  // The slow-API alert names routes by pattern, never by raw path (#1471).
  const route = group === 'api' ? httpRoutePattern(request.url ?? '/') : undefined;
  let counted = false;
  const settle = (finished: boolean) => {
    end();
    response.off('finish', onFinish);
    response.off('close', onClose);
    if (counted) return;
    counted = true;
    counters.record(
      group,
      httpStatusClass(response.statusCode, finished),
      performance.now() - startedAt,
      route,
    );
  };
  const onFinish = () => settle(true);
  // A close after the last byte was handed off still counts as answered.
  const onClose = () => settle(response.writableFinished);
  response.once('finish', onFinish);
  response.once('close', onClose);
}

/** Wrap the Node HTTP entry, whose responses have the real stream lifecycle. */
export function observeHttpHandler(handler: RequestListener): RequestListener {
  return (request, response) => {
    trackHttpRequest(request, response);
    handler(request, response);
  };
}

// Engine-move counters. Incremented from the room-manager engine-move path.
// The metrics tick emits both "since last tick" deltas (for rate alerts) and
// running totals (for sanity checks on dashboards).
//
// Why this exists: a silent regression in 2026-05 caused 100% of live Tier1
// PvE moves to fall back to builtin-random-legal. Games kept completing, so
// nothing surfaced — except a fallback rate that should be ~0 but was 1.0.
// Watch the `engine_fallback_rate` and page when it's not near zero for any
// engine that's supposed to play.
// A known engine failure is data, not a page, until it stops being rare: this many
// in an hour on one service warns once. The Fog Xiangqi belief timeout ran a few
// a week when it was made known (2026-10-17).
const KNOWN_FAILURE_SPIKE_THRESHOLD = 3;
const KNOWN_FAILURE_SPIKE_WINDOW_MS = 60 * 60 * 1000;

export class EngineCounters {
  totalMoves = 0;
  totalFallbacks = 0;
  totalMoveFailures = 0;
  totalReservationFailures = 0;
  totalReservationBusy = 0;
  totalReservationReleaseFailures = 0;
  totalTurnsStarted = 0;
  totalTurnsCompleted = 0;
  totalTurnsFailed = 0;
  totalTurnTimeouts = 0;
  totalTurnDeadlineGuards = 0;
  totalPythonPoolErrors = 0;
  totalPythonPoolTimeouts = 0;
  totalPythonPoolRetries = 0;
  totalKnownFailures = 0;
  private lastEmittedMoves = 0;
  private lastEmittedFallbacks = 0;
  private lastEmittedMoveFailures = 0;
  private lastEmittedReservationFailures = 0;
  private lastEmittedReservationBusy = 0;
  private lastEmittedReservationReleaseFailures = 0;
  private lastEmittedTurnsStarted = 0;
  private lastEmittedTurnsCompleted = 0;
  private lastEmittedTurnsFailed = 0;
  private lastEmittedTurnTimeouts = 0;
  private lastEmittedTurnDeadlineGuards = 0;
  private lastEmittedPythonPoolErrors = 0;
  private lastEmittedPythonPoolTimeouts = 0;
  private lastEmittedPythonPoolRetries = 0;
  private lastEmittedKnownFailures = 0;
  private knownFailuresTick = new Map<KnownEngineFailure, number>();
  private knownFailureTimes: number[] = [];
  private knownFailureSpikeOpen = false;
  private turnElapsedSamples: number[] = [];
  private turnQueueWaitSamples: number[] = [];

  recordMove(fallback: boolean): void {
    this.totalMoves += 1;
    if (fallback) this.totalFallbacks += 1;
  }

  recordMoveFailure(): void {
    this.totalMoveFailures += 1;
  }

  recordReservationFailure(input: { busy: boolean }): void {
    this.totalReservationFailures += 1;
    if (input.busy) this.totalReservationBusy += 1;
  }

  recordReservationReleaseFailure(): void {
    this.totalReservationReleaseFailures += 1;
  }

  recordTurnStarted(): void {
    this.totalTurnsStarted += 1;
  }

  recordTurnCompleted(input: {
    decisionSource?: string | null;
    elapsedMs: number;
    queueWaitMs: number;
  }): void {
    this.totalTurnsCompleted += 1;
    if (input.decisionSource === 'deadline-guard') this.totalTurnDeadlineGuards += 1;
    this.recordTurnTiming(input);
  }

  recordTurnFailed(input: {
    elapsedMs?: number | null;
    error?: string | null;
    queueWaitMs?: number | null;
  }): void {
    this.totalTurnsFailed += 1;
    if (isTimeoutish(input.error)) this.totalTurnTimeouts += 1;
    this.recordTurnTiming(input);
  }

  recordPythonPoolError(input: { timeout?: boolean } = {}): void {
    this.totalPythonPoolErrors += 1;
    if (input.timeout) this.totalPythonPoolTimeouts += 1;
  }

  // R1-recover: a move failure that we re-dispatched to a healthy worker rather
  // than surfacing as a failed turn. Retry rate ≈ recovery health.
  recordPythonPoolRetry(): void {
    this.totalPythonPoolRetries += 1;
  }

  // A failure matching a known signature (engine-known-failures.ts). Counted
  // INSTEAD of the counters that page, so it stays visible as data in the
  // metrics line without emailing. A spike still warns (see snapshot).
  recordKnownFailure(signature: KnownEngineFailure, nowMs = Date.now()): void {
    this.totalKnownFailures += 1;
    this.knownFailuresTick.set(signature, (this.knownFailuresTick.get(signature) ?? 0) + 1);
    this.knownFailureTimes.push(nowMs);
  }

  // Known failures in the last hour, and whether that count just reached the
  // spike threshold this tick. Edge-triggered: one warning per spike, re-armed
  // once the hour count drops back below the threshold.
  private knownFailureSpike(nowMs: number): { lastHour: number; spike: boolean } {
    const cutoff = nowMs - KNOWN_FAILURE_SPIKE_WINDOW_MS;
    this.knownFailureTimes = this.knownFailureTimes.filter((at) => at > cutoff);
    const lastHour = this.knownFailureTimes.length;
    const over = lastHour >= KNOWN_FAILURE_SPIKE_THRESHOLD;
    const spike = over && !this.knownFailureSpikeOpen;
    this.knownFailureSpikeOpen = over;
    return { lastHour, spike };
  }

  private recordTurnTiming(input: {
    elapsedMs?: number | null;
    queueWaitMs?: number | null;
  }): void {
    if (typeof input.elapsedMs === 'number' && Number.isFinite(input.elapsedMs)) {
      this.turnElapsedSamples.push(input.elapsedMs);
    }
    if (typeof input.queueWaitMs === 'number' && Number.isFinite(input.queueWaitMs)) {
      this.turnQueueWaitSamples.push(input.queueWaitMs);
    }
  }

  snapshot(nowMs = Date.now()): {
    deadlineGuards: number;
    deadlineGuardsDelta: number;
    knownFailures: number;
    knownFailuresDelta: number;
    knownFailuresBySignatureTick: Record<string, number>;
    knownFailuresLastHour: number;
    knownFailureSpike: boolean;
    moves: number;
    fallbacks: number;
    moveFailures: number;
    movesDelta: number;
    fallbacksDelta: number;
    moveFailuresDelta: number;
    pythonPoolErrors: number;
    pythonPoolErrorsDelta: number;
    pythonPoolTimeouts: number;
    pythonPoolTimeoutsDelta: number;
    pythonPoolRetries: number;
    pythonPoolRetriesDelta: number;
    rate: number;
    reservationFailures: number;
    reservationFailuresDelta: number;
    reservationBusy: number;
    reservationBusyDelta: number;
    reservationReleaseFailures: number;
    reservationReleaseFailuresDelta: number;
    turnElapsedMax: number | null;
    turnElapsedP50: number | null;
    turnElapsedP95: number | null;
    turnLatencySamples: number;
    turnQueueWaitMax: number | null;
    turnQueueWaitP50: number | null;
    turnQueueWaitP95: number | null;
    turnTimeouts: number;
    turnTimeoutsDelta: number;
    turnsCompleted: number;
    turnsCompletedDelta: number;
    turnsFailed: number;
    turnsFailedDelta: number;
    turnsStarted: number;
    turnsStartedDelta: number;
  } {
    const movesDelta = this.totalMoves - this.lastEmittedMoves;
    const fallbacksDelta = this.totalFallbacks - this.lastEmittedFallbacks;
    const moveFailuresDelta = this.totalMoveFailures - this.lastEmittedMoveFailures;
    const reservationFailuresDelta =
      this.totalReservationFailures - this.lastEmittedReservationFailures;
    const reservationBusyDelta = this.totalReservationBusy - this.lastEmittedReservationBusy;
    const reservationReleaseFailuresDelta =
      this.totalReservationReleaseFailures - this.lastEmittedReservationReleaseFailures;
    const turnsStartedDelta = this.totalTurnsStarted - this.lastEmittedTurnsStarted;
    const turnsCompletedDelta = this.totalTurnsCompleted - this.lastEmittedTurnsCompleted;
    const turnsFailedDelta = this.totalTurnsFailed - this.lastEmittedTurnsFailed;
    const turnTimeoutsDelta = this.totalTurnTimeouts - this.lastEmittedTurnTimeouts;
    const deadlineGuardsDelta = this.totalTurnDeadlineGuards - this.lastEmittedTurnDeadlineGuards;
    const pythonPoolErrorsDelta = this.totalPythonPoolErrors - this.lastEmittedPythonPoolErrors;
    const pythonPoolTimeoutsDelta =
      this.totalPythonPoolTimeouts - this.lastEmittedPythonPoolTimeouts;
    const pythonPoolRetriesDelta = this.totalPythonPoolRetries - this.lastEmittedPythonPoolRetries;
    this.lastEmittedMoves = this.totalMoves;
    this.lastEmittedFallbacks = this.totalFallbacks;
    this.lastEmittedMoveFailures = this.totalMoveFailures;
    this.lastEmittedReservationFailures = this.totalReservationFailures;
    this.lastEmittedReservationBusy = this.totalReservationBusy;
    this.lastEmittedReservationReleaseFailures = this.totalReservationReleaseFailures;
    this.lastEmittedTurnsStarted = this.totalTurnsStarted;
    this.lastEmittedTurnsCompleted = this.totalTurnsCompleted;
    this.lastEmittedTurnsFailed = this.totalTurnsFailed;
    this.lastEmittedTurnTimeouts = this.totalTurnTimeouts;
    this.lastEmittedTurnDeadlineGuards = this.totalTurnDeadlineGuards;
    this.lastEmittedPythonPoolErrors = this.totalPythonPoolErrors;
    this.lastEmittedPythonPoolTimeouts = this.totalPythonPoolTimeouts;
    this.lastEmittedPythonPoolRetries = this.totalPythonPoolRetries;
    const knownFailuresDelta = this.totalKnownFailures - this.lastEmittedKnownFailures;
    this.lastEmittedKnownFailures = this.totalKnownFailures;
    const knownFailuresBySignatureTick = Object.fromEntries(this.knownFailuresTick);
    this.knownFailuresTick.clear();
    const { lastHour: knownFailuresLastHour, spike: knownFailureSpike } =
      this.knownFailureSpike(nowMs);
    const rate = movesDelta > 0 ? fallbacksDelta / movesDelta : 0;
    const elapsedStats =
      this.turnElapsedSamples.length > 0 ? latencyStats(this.turnElapsedSamples) : null;
    const queueStats =
      this.turnQueueWaitSamples.length > 0 ? latencyStats(this.turnQueueWaitSamples) : null;
    this.turnElapsedSamples = [];
    this.turnQueueWaitSamples = [];
    return {
      deadlineGuards: this.totalTurnDeadlineGuards,
      deadlineGuardsDelta,
      knownFailures: this.totalKnownFailures,
      knownFailuresDelta,
      knownFailuresBySignatureTick,
      knownFailuresLastHour,
      knownFailureSpike,
      moves: this.totalMoves,
      fallbacks: this.totalFallbacks,
      moveFailures: this.totalMoveFailures,
      movesDelta,
      fallbacksDelta,
      moveFailuresDelta,
      pythonPoolErrors: this.totalPythonPoolErrors,
      pythonPoolErrorsDelta,
      pythonPoolTimeouts: this.totalPythonPoolTimeouts,
      pythonPoolTimeoutsDelta,
      pythonPoolRetries: this.totalPythonPoolRetries,
      pythonPoolRetriesDelta,
      rate,
      reservationFailures: this.totalReservationFailures,
      reservationFailuresDelta,
      reservationBusy: this.totalReservationBusy,
      reservationBusyDelta,
      reservationReleaseFailures: this.totalReservationReleaseFailures,
      reservationReleaseFailuresDelta,
      turnElapsedMax: elapsedStats?.max ?? null,
      turnElapsedP50: elapsedStats?.p50 ?? null,
      turnElapsedP95: elapsedStats?.p95 ?? null,
      turnLatencySamples: elapsedStats?.samples ?? 0,
      turnQueueWaitMax: queueStats?.max ?? null,
      turnQueueWaitP50: queueStats?.p50 ?? null,
      turnQueueWaitP95: queueStats?.p95 ?? null,
      turnTimeouts: this.totalTurnTimeouts,
      turnTimeoutsDelta,
      turnsCompleted: this.totalTurnsCompleted,
      turnsCompletedDelta,
      turnsFailed: this.totalTurnsFailed,
      turnsFailedDelta,
      turnsStarted: this.totalTurnsStarted,
      turnsStartedDelta,
    };
  }
}

export const engineCounters = new EngineCounters();

export type AuthStartOutcome =
  | 'delivery_failed'
  | 'dev-response'
  | 'rate_limited'
  | 'rejected'
  | 'sent';
export type AuthConfirmOutcome = 'rate_limited' | 'rejected' | 'success';

// Aggregate auth outcomes only. These counters deliberately never receive an
// email address, IP address, challenge id, or account id.
export class AuthCounters {
  totalStartRequests = 0;
  totalCodesSent = 0;
  totalStartRateLimited = 0;
  totalDeliveryFailures = 0;
  totalConfirmRequests = 0;
  totalConfirmSuccesses = 0;
  totalConfirmRateLimited = 0;
  private lastEmittedStartRequests = 0;
  private lastEmittedCodesSent = 0;
  private lastEmittedStartRateLimited = 0;
  private lastEmittedDeliveryFailures = 0;
  private lastEmittedConfirmRequests = 0;
  private lastEmittedConfirmSuccesses = 0;
  private lastEmittedConfirmRateLimited = 0;

  recordStart(outcome: AuthStartOutcome): void {
    this.totalStartRequests += 1;
    if (outcome === 'sent') this.totalCodesSent += 1;
    if (outcome === 'rate_limited') this.totalStartRateLimited += 1;
    if (outcome === 'delivery_failed') this.totalDeliveryFailures += 1;
  }

  recordConfirm(outcome: AuthConfirmOutcome): void {
    this.totalConfirmRequests += 1;
    if (outcome === 'success') this.totalConfirmSuccesses += 1;
    if (outcome === 'rate_limited') this.totalConfirmRateLimited += 1;
  }

  snapshot(): {
    codesSent: number;
    codesSentDelta: number;
    confirmRateLimited: number;
    confirmRateLimitedDelta: number;
    confirmRequests: number;
    confirmRequestsDelta: number;
    confirmSuccesses: number;
    confirmSuccessesDelta: number;
    deliveryFailures: number;
    deliveryFailuresDelta: number;
    startRateLimited: number;
    startRateLimitedDelta: number;
    startRequests: number;
    startRequestsDelta: number;
  } {
    const result = {
      codesSent: this.totalCodesSent,
      codesSentDelta: this.totalCodesSent - this.lastEmittedCodesSent,
      confirmRateLimited: this.totalConfirmRateLimited,
      confirmRateLimitedDelta: this.totalConfirmRateLimited - this.lastEmittedConfirmRateLimited,
      confirmRequests: this.totalConfirmRequests,
      confirmRequestsDelta: this.totalConfirmRequests - this.lastEmittedConfirmRequests,
      confirmSuccesses: this.totalConfirmSuccesses,
      confirmSuccessesDelta: this.totalConfirmSuccesses - this.lastEmittedConfirmSuccesses,
      deliveryFailures: this.totalDeliveryFailures,
      deliveryFailuresDelta: this.totalDeliveryFailures - this.lastEmittedDeliveryFailures,
      startRateLimited: this.totalStartRateLimited,
      startRateLimitedDelta: this.totalStartRateLimited - this.lastEmittedStartRateLimited,
      startRequests: this.totalStartRequests,
      startRequestsDelta: this.totalStartRequests - this.lastEmittedStartRequests,
    };
    this.lastEmittedCodesSent = this.totalCodesSent;
    this.lastEmittedConfirmRateLimited = this.totalConfirmRateLimited;
    this.lastEmittedConfirmRequests = this.totalConfirmRequests;
    this.lastEmittedConfirmSuccesses = this.totalConfirmSuccesses;
    this.lastEmittedDeliveryFailures = this.totalDeliveryFailures;
    this.lastEmittedStartRateLimited = this.totalStartRateLimited;
    this.lastEmittedStartRequests = this.totalStartRequests;
    return result;
  }
}

export const authCounters = new AuthCounters();

type EngineCounterSnapshot = ReturnType<EngineCounters['snapshot']>;

export type EngineAlertFields = {
  severity: 'critical' | 'warning';
  engine_fallbacks_tick?: number;
  engine_move_failures_tick?: number;
  engine_reservation_busy_tick?: number;
  engine_reservation_errors_tick?: number;
  engine_reservation_release_failures_tick?: number;
  engine_turn_timeouts_tick?: number;
  engine_turns_failed_tick?: number;
  python_pool_errors_tick?: number;
  python_pool_timeouts_tick?: number;
  python_pool_retries_tick?: number;
};

// A known signature (engine-known-failures.ts) that is no longer rare may have a
// new cause behind it. Its own alert kind, so the email throttle never folds it
// into an unrelated engine warning: the spike is edge-triggered and would be lost.
export function knownFailureSpikeAlert(
  engine: EngineCounterSnapshot,
): EngineAlertEmailPayload | null {
  if (!engine.knownFailureSpike) return null;
  return {
    severity: 'warning',
    alert_kind: 'engine_known_failure_spike',
    engine_known_failures_last_hour: engine.knownFailuresLastHour,
    threshold_per_hour: KNOWN_FAILURE_SPIKE_THRESHOLD,
  };
}

export function engineAlertFields(engine: EngineCounterSnapshot): EngineAlertFields | null {
  const critical: EngineAlertFields = { severity: 'critical' };
  let hasCritical = false;
  const setCritical = (key: keyof Omit<EngineAlertFields, 'severity'>, value: number) => {
    if (value <= 0) return;
    critical[key] = value;
    hasCritical = true;
  };
  const reservationErrorsDelta = Math.max(
    0,
    engine.reservationFailuresDelta - engine.reservationBusyDelta,
  );
  setCritical('engine_fallbacks_tick', engine.fallbacksDelta);
  setCritical('engine_move_failures_tick', engine.moveFailuresDelta);
  setCritical('engine_turns_failed_tick', engine.turnsFailedDelta);
  setCritical('engine_turn_timeouts_tick', engine.turnTimeoutsDelta);
  setCritical('python_pool_errors_tick', engine.pythonPoolErrorsDelta);
  setCritical('python_pool_timeouts_tick', engine.pythonPoolTimeoutsDelta);
  setCritical('engine_reservation_errors_tick', reservationErrorsDelta);
  setCritical('engine_reservation_release_failures_tick', engine.reservationReleaseFailuresDelta);
  if (hasCritical) return critical;

  // Warning-level: no move actually failed this tick, but something is off.
  // - reservation_busy: capacity pressure (seat cap hit).
  // - pool_retries: a worker crashed/errored but R1-recover recovered the move
  //   on a healthy peer. The move succeeded, so it's not critical — but recovery
  //   MASKS worker instability, so surface it (else a crash-looping worker stays
  //   invisible behind successful retries).
  if (engine.reservationBusyDelta > 0 || engine.pythonPoolRetriesDelta > 0) {
    const warning: EngineAlertFields = { severity: 'warning' };
    if (engine.reservationBusyDelta > 0) {
      warning.engine_reservation_busy_tick = engine.reservationBusyDelta;
    }
    if (engine.pythonPoolRetriesDelta > 0) {
      warning.python_pool_retries_tick = engine.pythonPoolRetriesDelta;
    }
    return warning;
  }
  return null;
}

// Infra alert thresholds: process memory (RSS) and event-loop lag — the box-level
// health the engine-move counters don't cover. The variant PvE engines run in this
// process (jungle's in-process αβ) or as subprocesses it spawns, so a saturated event
// loop or runaway RSS is the overload symptom, and nothing else pages on it. Limits are
// env-tunable; 0 disables a check.
//
// RSS is TWO bands, because the web service idles ~0.3 GB on a 24 GB-per-replica box: a
// single OOM-near-ceiling threshold would let a leak run for hours before paging. So a
// WARNING fires at an anomaly level well above normal but far below the ceiling (catch the
// leak early, ~15 GB of runway to react), and a CRITICAL fires near the ceiling (actual
// OOM risk). NB: process.memoryUsage() is the NODE process only — engine subprocesses have
// their own RSS — so multi-GB here is genuinely anomalous, not engine fan-out.
export type InfraGauges = {
  rssMb: number;
  loopLagP99Ms: number;
  loopLagMaxMs: number;
};

export type InfraAlertLimits = {
  rssWarnMb: number; // RSS at/above this (but below rssMb) → warning (leak/anomaly). 0 disables.
  rssMb: number; // RSS at/above this → critical (OOM risk). 0 disables.
  loopLagP99Ms: number; // loop-lag p99 at/above this → warning (CPU saturation). 0 disables.
};

export function infraAlertLimits(): InfraAlertLimits {
  return {
    // Defaults calibrated to a 24 GB (24576 MiB) ceiling: warn at ~4 GB (≈11× the ~0.37 GB
    // peak, 17% of ceiling), critical at ~80% of the ceiling. Override per the real box size.
    rssWarnMb: envInt('MISTBOARD_ALERT_RSS_WARN_MB', 4096),
    rssMb: envInt('MISTBOARD_ALERT_RSS_MB', 19660),
    loopLagP99Ms: envInt('MISTBOARD_ALERT_LOOP_LAG_P99_MS', 400),
  };
}

export function infraAlertFields(
  gauges: InfraGauges,
  limits: InfraAlertLimits = infraAlertLimits(),
  uptimeMs = process.uptime() * 1000,
): EngineAlertEmailPayload | null {
  const fields: EngineAlertEmailPayload = { severity: 'warning', alert_kind: 'infra' };
  let breached = false;
  let critical = false;
  if (limits.rssMb > 0 && gauges.rssMb >= limits.rssMb) {
    fields.rss_mb = gauges.rssMb;
    fields.rss_limit_mb = limits.rssMb;
    breached = true;
    critical = true; // near the ceiling → OOM risk
  } else if (limits.rssWarnMb > 0 && gauges.rssMb >= limits.rssWarnMb) {
    fields.rss_mb = gauges.rssMb;
    fields.rss_warn_mb = limits.rssWarnMb;
    breached = true; // anomalously high → likely a leak; warning, lots of runway left
  }
  if (
    uptimeMs >= LOOP_LAG_WARMUP_GRACE_MS &&
    limits.loopLagP99Ms > 0 &&
    gauges.loopLagP99Ms >= limits.loopLagP99Ms
  ) {
    fields.loop_lag_p99_ms = Math.round(gauges.loopLagP99Ms);
    fields.loop_lag_max_ms = Math.round(gauges.loopLagMaxMs);
    fields.loop_lag_limit_ms = limits.loopLagP99Ms;
    breached = true;
  }
  if (!breached) return null;
  if (critical) fields.severity = 'critical';
  return fields;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

// Wire-format counters for the snapshot→delta protocol. Watching:
// - `snapshot_requests`: rate of clients asking for a fresh snapshot.
//   Should be near-zero in steady state. A sustained nonzero rate
//   indicates a gap-detection loop on some client (seq skip → request →
//   reconcile → next event also skipped → repeat). Added 2026-05-22 as
//   the readback signal for the snapshot→delta migration (Phase 3).
// - `unknown_messages`: rate of WS frames with no matching handler.
// - `parse_failures`: rate of WS frames that failed JSON.parse or
//   shape validation.
// - `handler_failures`: WS messages whose handler threw (ws-message-guard.ts).
//   Should be zero; each one also logs `ws_message_handler_failure`.
class WsCounters {
  totalSnapshotRequests = 0;
  totalUnknownMessages = 0;
  totalParseFailures = 0;
  totalHandlerFailures = 0;
  private latencyByRegion = new Map<string, number[]>();
  private dailyLatency = new DailyRttAccumulator();
  private lastEmittedSnapshotRequests = 0;
  private lastEmittedUnknownMessages = 0;
  private lastEmittedParseFailures = 0;
  private lastEmittedHandlerFailures = 0;

  recordSnapshotRequest(): void {
    this.totalSnapshotRequests += 1;
  }
  recordUnknownMessage(): void {
    this.totalUnknownMessages += 1;
  }
  recordParseFailure(): void {
    this.totalParseFailures += 1;
  }
  recordHandlerFailure(): void {
    this.totalHandlerFailures += 1;
  }
  recordLatencySample(region: string, rttMs: number, atMs = Date.now()): void {
    const normalizedRegion = normalizeLatencyRegion(region);
    this.dailyLatency.record(normalizedRegion, rttMs, atMs);
    const samples = this.latencyByRegion.get(normalizedRegion) ?? [];
    samples.push(rttMs);
    this.latencyByRegion.set(normalizedRegion, samples);
  }

  snapshotDailyLatency(atMs = Date.now(), thresholdsMs: readonly number[] = []) {
    return this.dailyLatency.snapshot(atMs, thresholdsMs);
  }

  snapshot(): {
    snapshotRequests: number;
    unknownMessages: number;
    parseFailures: number;
    snapshotRequestsDelta: number;
    unknownMessagesDelta: number;
    parseFailuresDelta: number;
    handlerFailures: number;
    handlerFailuresDelta: number;
    latencySamples: number;
    latencyP50: number | null;
    latencyP95: number | null;
    latencyMax: number | null;
    latencyByRegion: Record<string, { samples: number; p50: number; p95: number; max: number }>;
  } {
    const snapshotRequestsDelta = this.totalSnapshotRequests - this.lastEmittedSnapshotRequests;
    const unknownMessagesDelta = this.totalUnknownMessages - this.lastEmittedUnknownMessages;
    const parseFailuresDelta = this.totalParseFailures - this.lastEmittedParseFailures;
    this.lastEmittedSnapshotRequests = this.totalSnapshotRequests;
    this.lastEmittedUnknownMessages = this.totalUnknownMessages;
    this.lastEmittedParseFailures = this.totalParseFailures;
    const handlerFailuresDelta = this.totalHandlerFailures - this.lastEmittedHandlerFailures;
    this.lastEmittedHandlerFailures = this.totalHandlerFailures;
    const allLatency: number[] = [];
    const latencyByRegion: Record<
      string,
      { samples: number; p50: number; p95: number; max: number }
    > = {};
    for (const [region, samples] of this.latencyByRegion) {
      allLatency.push(...samples);
      latencyByRegion[region] = latencyStats(samples);
    }
    this.latencyByRegion.clear();
    const globalLatency = allLatency.length > 0 ? latencyStats(allLatency) : null;
    return {
      snapshotRequests: this.totalSnapshotRequests,
      unknownMessages: this.totalUnknownMessages,
      parseFailures: this.totalParseFailures,
      snapshotRequestsDelta,
      unknownMessagesDelta,
      parseFailuresDelta,
      handlerFailures: this.totalHandlerFailures,
      handlerFailuresDelta,
      latencySamples: allLatency.length,
      latencyP50: globalLatency?.p50 ?? null,
      latencyP95: globalLatency?.p95 ?? null,
      latencyMax: globalLatency?.max ?? null,
      latencyByRegion,
    };
  }
}

export const wsCounters = new WsCounters();

// Fire-and-forget an alert email, logging the delivery outcome. Shared by the
// engine-counter alerts and the infra (memory / loop-lag) alerts. The promise
// never rejects; a caller about to exit may wait on it.
export function dispatchAlertEmail(alert: EngineAlertEmailPayload): Promise<void> {
  return sendEngineAlertNotification(alert)
    .then((result) => {
      if (result.status === 'sent') {
        logger.info(
          { kind: 'engine_alert_email_sent', severity: alert.severity },
          'alert email sent',
        );
      }
      if (result.status === 'failed') {
        logger.error(
          {
            kind: 'engine_alert_email_failed',
            provider: 'resend',
            severity: alert.severity,
            status: result.statusCode,
            error: result.error,
          },
          'alert email failed',
        );
      }
    })
    .catch((err) => {
      logger.error(
        {
          kind: 'engine_alert_email_failed',
          provider: 'resend',
          severity: alert.severity,
          error: (err as Error).message,
        },
        'alert email failed',
      );
    });
}

// Capacity waits are early warnings, not pages. Keep one bounded summary per pool
// and send the completed 24-hour window even if no further waits arrive.
const poolWaits = new Map<string, { count: number; maxWaitMs: number; maxQueueDepth: number }>();
let poolWaitDigestTimer: ReturnType<typeof setTimeout> | undefined;

/** A request has waited past the warning threshold and is still queued. */
export function logEnginePoolWait(pool: string, waitMs: number, queueDepth: number): void {
  logger.warn({ kind: 'engine_pool_queue_wait', pool, wait_ms: waitMs, queue_depth: queueDepth });
}

/** A slow wait ended with a slot; `waitMs` is the whole wait. Feeds the daily digest. */
export function recordEnginePoolWait(pool: string, waitMs: number, queueDepth: number): void {
  void persistEnginePoolWait(pool, waitMs, queueDepth)
    .then((stored) => {
      if (!stored) recordMemoryPoolWait(pool, waitMs, queueDepth);
    })
    .catch(() => {
      logger.error({ kind: 'engine_pool_wait_persistence_failed', pool });
      recordMemoryPoolWait(pool, waitMs, queueDepth);
    });
}

// Memory-only dev/CLI mode also gets a digest; production uses the durable UTC
// day above, since a process-local 24-hour timer cannot survive regular deploys.
function recordMemoryPoolWait(pool: string, waitMs: number, queueDepth: number): void {
  const summary = poolWaits.get(pool) ?? { count: 0, maxWaitMs: 0, maxQueueDepth: 0 };
  summary.count += 1;
  summary.maxWaitMs = Math.max(summary.maxWaitMs, waitMs);
  summary.maxQueueDepth = Math.max(summary.maxQueueDepth, queueDepth);
  poolWaits.set(pool, summary);
  if (poolWaitDigestTimer) return;
  poolWaitDigestTimer = setTimeout(
    () => {
      const summaries = [...poolWaits];
      poolWaits.clear();
      poolWaitDigestTimer = undefined;
      if (
        !poolWaitDayWarrantsDigest(
          summaries.map(([, s]) => ({ count: s.count, maxWaitMs: s.maxWaitMs })),
        )
      ) {
        return;
      }
      dispatchAlertEmail({
        severity: 'warning',
        kind: 'engine_pool_queue_wait',
        window_hours: 24,
        wait_count: summaries.reduce((sum, [, s]) => sum + s.count, 0),
        pools: summaries
          .map(
            ([name, s]) =>
              `${name}: count=${s.count}, max_wait_ms=${s.maxWaitMs}, max_queue_depth=${s.maxQueueDepth}`,
          )
          .join('; '),
      });
    },
    24 * 60 * 60 * 1_000,
  );
  poolWaitDigestTimer.unref();
}

export function startObservability(
  sources: ObsSources,
  intervalMs = 5_000,
  notify: (alert: EngineAlertEmailPayload) => void = dispatchAlertEmail,
): () => void {
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  const limits = infraAlertLimits();
  const httpLimits = httpAlertLimits();
  httpCounters.apiSlowMs = httpLimits.apiP95Ms;
  let lastTickAt = Date.now();
  let previousHeapMb = Math.round(process.memoryUsage().heapUsed / (1024 * 1024));
  let lastPulseAt = lastTickAt;
  let pulseLagMaxMs = 0;
  let stalls: StallWindow[] = [];
  let lastPulseCpu = process.cpuUsage();
  let tickStartCpu = lastPulseCpu;
  const sampleStall = (now: number) => {
    const limit = limits.loopLagP99Ms;
    const lag = Math.max(0, now - lastPulseAt - WORK_PULSE_MS);
    const cpu = process.cpuUsage();
    pulseLagMaxMs = Math.max(pulseLagMaxMs, lag);
    if (limit > 0 && lag >= limit) {
      stalls.push({
        start: lastPulseAt,
        end: now,
        cpuUserUs: cpu.user - lastPulseCpu.user,
        cpuSystemUs: cpu.system - lastPulseCpu.system,
      });
    }
    lastPulseAt = now;
    lastPulseCpu = cpu;
  };
  const pulse = setInterval(() => sampleStall(Date.now()), WORK_PULSE_MS);
  pulse.unref();
  // GC pauses run on the loop thread, so a long one is a stall by itself.
  // Entry times are on the monotonic clock; stall windows are epoch ms.
  const gcPauses = new GcPauses();
  const recordGc = (entries: readonly PerformanceEntry[]) => {
    const epochOffset = Date.now() - performance.now();
    for (const entry of entries) {
      // `detail` is Node's; the web workspace type-checks this file against DOM types.
      const { detail } = entry as { detail?: { kind?: number } | null };
      const kind = detail?.kind ?? -1;
      gcPauses.record(entry.startTime + epochOffset, entry.duration, kind);
    }
  };
  const gcObserver = new PerformanceObserver((list) => recordGc(list.getEntries()));
  gcObserver.observe({ entryTypes: ['gc'] });
  let digestRunning = false;
  const deliverDigest = (): void => {
    if (digestRunning) return;
    digestRunning = true;
    const endWork = inFlightWork.startJob('engine_pool_wait_digest');
    void deliverEnginePoolWaitDigest()
      .then((result) => {
        if (result?.status === 'failed') logger.error({ kind: 'engine_pool_wait_digest_failed' });
      })
      .catch(() => {
        logger.error({ kind: 'engine_pool_wait_digest_failed' });
      })
      .finally(() => {
        endWork();
        digestRunning = false;
      });
  };
  deliverDigest();
  const digestTimer = setInterval(deliverDigest, 60_000);
  digestTimer.unref();

  const timer = setInterval(() => {
    const now = Date.now();
    const tickStart = lastTickAt;
    const tickMs = now - lastTickAt;
    lastTickAt = now;
    sampleStall(now);
    const mem = process.memoryUsage();
    const engine = engineCounters.snapshot();
    const auth = authCounters.snapshot();
    const ws = wsCounters.snapshot();
    const loopLagP50Ms = nsToMs(histogram.percentile(50));
    const loopLagP99Ms = nsToMs(histogram.percentile(99));
    // The perf histogram's own timer may run after this metrics timer on a
    // blocked turn. The pulse captures that delay before histogram.reset().
    const loopLagMaxMs = Math.max(nsToMs(histogram.max), pulseLagMaxMs);
    const rssMb = Math.round(mem.rss / (1024 * 1024));
    const heapUsedMb = Math.round(mem.heapUsed / (1024 * 1024));

    const engineAlert = engineAlertFields(engine);
    if (engineAlert) {
      const logAlert = engineAlert.severity === 'critical' ? logger.error : logger.warn;
      logAlert.call(logger, { kind: ALERT_LOG_KINDS.engine, ...engineAlert }, 'engine alert');
      notify(engineAlert);
    }
    const spikeAlert = knownFailureSpikeAlert(engine);
    if (spikeAlert) {
      logger.warn({ kind: ALERT_LOG_KINDS.engine, ...spikeAlert }, 'engine alert');
      notify(spikeAlert);
    }

    // Infra alerts: box-level health (RSS / event-loop lag) the engine-move counters
    // don't cover. The variant PvE engines run on this process, so a saturated loop or
    // runaway RSS is the overload symptom — nothing else pages on it.
    const infraAlert = infraAlertFields({ rssMb, loopLagP99Ms, loopLagMaxMs }, limits);
    const limit = limits.loopLagP99Ms;
    const lagOverLimit = limit > 0 && Math.max(loopLagP99Ms, loopLagMaxMs) >= limit;
    // Attribution is a set of overlapping candidates, not a claim of causation.
    // Keep diagnostics in logs during warm-up as well as on alerting ticks.
    // sampleStall(now) above left lastPulseCpu at this instant.
    const tickCpu = lastPulseCpu;
    if (stalls.length > 0 || lagOverLimit) {
      const windows: StallWindow[] =
        stalls.length > 0
          ? stalls
          : [
              {
                start: tickStart,
                end: now,
                cpuUserUs: tickCpu.user - tickStartCpu.user,
                cpuSystemUs: tickCpu.system - tickStartCpu.system,
              },
            ];
      const work = inFlightWork.across(windows, now);
      // Pauses that ended just before this callback may still sit in the
      // observer's queue; take them now rather than miss the one that mattered.
      recordGc(gcObserver.takeRecords());
      const attribution = {
        attribution_window: stalls.length > 0 ? 'pulse' : 'metrics_tick',
        in_flight_work: work.work,
        stall_work_omitted: work.omitted,
        heap_sample_interval_ms: tickMs,
        heap_before_mb: previousHeapMb,
        heap_after_mb: heapUsedMb,
        ...gcPauses.across(windows),
        ...cpuStallFields(windows),
      };
      logger.warn(
        { kind: 'loop_stall', loop_lag_max_ms: loopLagMaxMs, ...attribution },
        'loop stall',
      );
      if (infraAlert?.loop_lag_limit_ms !== undefined) Object.assign(infraAlert, attribution);
    }
    if (infraAlert) {
      const logAlert = infraAlert.severity === 'critical' ? logger.error : logger.warn;
      logAlert.call(logger, { kind: ALERT_LOG_KINDS.infra, ...infraAlert }, 'infra alert');
      notify(infraAlert);
    }

    // HTTP alerts judge the rolling window, each under its own throttle bucket.
    const http = httpCounters.snapshot(now);
    for (const httpAlert of [
      httpServerErrorAlert(http.window, httpLimits),
      httpApiLatencyAlert(http.window, httpLimits, () => httpCounters.slowestApiRoutes()),
    ]) {
      if (!httpAlert) continue;
      logger.warn({ kind: ALERT_LOG_KINDS.http, ...httpAlert }, 'http alert');
      notify(httpAlert);
    }

    logger.info(
      {
        kind: 'metrics',
        rooms: sources.roomCount(),
        ws_clients: sources.wsClientCount(),
        loop_lag_p50_ms: loopLagP50Ms,
        loop_lag_p99_ms: loopLagP99Ms,
        loop_lag_max_ms: loopLagMaxMs,
        heap_used_mb: heapUsedMb,
        rss_mb: rssMb,
        tick_ms: tickMs,
        ...httpMetricFields(http.groups),
        auth_start_requests_total: auth.startRequests,
        auth_start_requests_tick: auth.startRequestsDelta,
        auth_codes_sent_total: auth.codesSent,
        auth_codes_sent_tick: auth.codesSentDelta,
        auth_start_rate_limited_total: auth.startRateLimited,
        auth_start_rate_limited_tick: auth.startRateLimitedDelta,
        auth_delivery_failures_total: auth.deliveryFailures,
        auth_delivery_failures_tick: auth.deliveryFailuresDelta,
        auth_confirm_requests_total: auth.confirmRequests,
        auth_confirm_requests_tick: auth.confirmRequestsDelta,
        auth_confirm_successes_total: auth.confirmSuccesses,
        auth_confirm_successes_tick: auth.confirmSuccessesDelta,
        auth_confirm_rate_limited_total: auth.confirmRateLimited,
        auth_confirm_rate_limited_tick: auth.confirmRateLimitedDelta,
        engine_moves_total: engine.moves,
        engine_fallbacks_total: engine.fallbacks,
        engine_move_failures_total: engine.moveFailures,
        engine_moves_tick: engine.movesDelta,
        engine_fallbacks_tick: engine.fallbacksDelta,
        engine_move_failures_tick: engine.moveFailuresDelta,
        engine_fallback_rate: Number(engine.rate.toFixed(4)),
        engine_reservation_failures_total: engine.reservationFailures,
        engine_reservation_failures_tick: engine.reservationFailuresDelta,
        engine_reservation_busy_total: engine.reservationBusy,
        engine_reservation_busy_tick: engine.reservationBusyDelta,
        engine_reservation_release_failures_total: engine.reservationReleaseFailures,
        engine_reservation_release_failures_tick: engine.reservationReleaseFailuresDelta,
        engine_turns_started_total: engine.turnsStarted,
        engine_turns_started_tick: engine.turnsStartedDelta,
        engine_turns_completed_total: engine.turnsCompleted,
        engine_turns_completed_tick: engine.turnsCompletedDelta,
        engine_turns_failed_total: engine.turnsFailed,
        engine_turns_failed_tick: engine.turnsFailedDelta,
        engine_turn_timeouts_total: engine.turnTimeouts,
        engine_turn_timeouts_tick: engine.turnTimeoutsDelta,
        engine_turn_deadline_guards_total: engine.deadlineGuards,
        engine_turn_deadline_guards_tick: engine.deadlineGuardsDelta,
        engine_known_failures_total: engine.knownFailures,
        engine_known_failures_tick: engine.knownFailuresDelta,
        engine_known_failures_by_signature_tick: engine.knownFailuresBySignatureTick,
        engine_known_failures_last_hour: engine.knownFailuresLastHour,
        engine_turn_latency_samples_tick: engine.turnLatencySamples,
        engine_turn_elapsed_p50_ms: engine.turnElapsedP50,
        engine_turn_elapsed_p95_ms: engine.turnElapsedP95,
        engine_turn_elapsed_max_ms: engine.turnElapsedMax,
        engine_turn_queue_wait_p50_ms: engine.turnQueueWaitP50,
        engine_turn_queue_wait_p95_ms: engine.turnQueueWaitP95,
        engine_turn_queue_wait_max_ms: engine.turnQueueWaitMax,
        python_pool_errors_total: engine.pythonPoolErrors,
        python_pool_errors_tick: engine.pythonPoolErrorsDelta,
        python_pool_timeouts_total: engine.pythonPoolTimeouts,
        python_pool_timeouts_tick: engine.pythonPoolTimeoutsDelta,
        python_pool_retries_total: engine.pythonPoolRetries,
        python_pool_retries_tick: engine.pythonPoolRetriesDelta,
        ws_snapshot_requests_total: ws.snapshotRequests,
        ws_snapshot_requests_tick: ws.snapshotRequestsDelta,
        ws_unknown_messages_total: ws.unknownMessages,
        ws_unknown_messages_tick: ws.unknownMessagesDelta,
        ws_parse_failures_total: ws.parseFailures,
        ws_parse_failures_tick: ws.parseFailuresDelta,
        ws_handler_failures_total: ws.handlerFailures,
        ws_handler_failures_tick: ws.handlerFailuresDelta,
        ws_latency_samples_tick: ws.latencySamples,
        ws_latency_p50_ms: ws.latencyP50,
        ws_latency_p95_ms: ws.latencyP95,
        ws_latency_max_ms: ws.latencyMax,
        ws_latency_by_region: ws.latencyByRegion,
      },
      'metrics',
    );
    histogram.reset();
    inFlightWork.endTick();
    gcPauses.endTick();
    stalls = [];
    pulseLagMaxMs = 0;
    previousHeapMb = heapUsedMb;
    tickStartCpu = tickCpu;
  }, intervalMs);
  timer.unref();

  return () => {
    clearInterval(timer);
    clearInterval(digestTimer);
    clearInterval(pulse);
    gcObserver.disconnect();
    histogram.disable();
  };
}

function nsToMs(ns: number): number {
  return Math.round(ns / 1e4) / 100;
}

function latencyStats(samples: number[]): {
  samples: number;
  p50: number;
  p95: number;
  max: number;
} {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1] ?? 0,
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return sorted[index]!;
}
