import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type {
  EngineObservationPush,
  EngineTurnRequest,
  EngineTurnResponse,
  Move,
  Square,
} from '@mistboard/game';
import { type KnownEngineFailure, parseKnownEngineFailure } from './engine-known-failures.js';
import {
  DEFAULT_FOG_ENGINE_IDLE_MS,
  DEFAULT_FOG_ENGINE_WAKE_BUDGET_MS,
  type EngineWakeProbe,
  type EngineWakeResult,
  engineMayBeAsleep,
  httpHealthProbe,
  markEngineContact,
  positiveMsFromEnv,
  waitForEngineAwake,
} from './fog-engine-wake.js';
import { logger, observeBackgroundJob } from './obs.js';

const ENGINE_TURN_PATH = '/internal/engine/turn';
const ENGINE_OBSERVE_PATH = '/internal/engine/observe';
const ENGINE_RESERVATIONS_PATH = '/internal/engine/reservations';
const DEFAULT_TRANSPORT_GRACE_MS = 1_000;
const DEFAULT_CONTROL_TIMEOUT_MS = 5_000;
const ERROR_BODY_TAIL_CHARS = 1_000;
// A well-formed EngineTurnResponse is a few hundred bytes; 1 MiB is a generous
// ceiling that still stops a hostile (or broken) endpoint from streaming an
// unbounded body to exhaust our memory. Applies to every engine response,
// including our own worker's — its responses are far below this.
const MAX_RESPONSE_BYTES = 1_048_576;

export type InternalEngineClientErrorReason =
  | 'missing_config'
  | 'timeout'
  | 'http_error'
  | 'invalid_response'
  | 'network_error';

export class InternalEngineClientError extends Error {
  readonly diagnostics?: Record<string, unknown>;
  readonly status?: number;
  readonly timeoutMs?: number;
  /** The worker's own classification of the failure (engine-known-failures.ts). */
  readonly knownFailure?: KnownEngineFailure;

  constructor(
    readonly reason: InternalEngineClientErrorReason,
    message: string,
    options: {
      diagnostics?: Record<string, unknown>;
      knownFailure?: KnownEngineFailure;
      status?: number;
      timeoutMs?: number;
    } = {},
  ) {
    super(message);
    this.diagnostics = options.diagnostics;
    this.knownFailure = options.knownFailure;
    this.status = options.status;
    this.timeoutMs = options.timeoutMs;
  }
}

/**
 * A single engine HTTP endpoint (base URL + bearer token). The live path
 * resolves this from the server's environment; the bot-match arbiter holds a
 * distinct endpoint per seat so it can drive two independent engines (e.g. our
 * live Misty and an external third-party bot) in one process.
 */
export type EngineEndpoint = { baseUrl: string; token: string };

/**
 * POST an `EngineTurnRequest` to an explicit engine endpoint. This is the
 * endpoint-parameterized core; `requestInternalEngineTurn` wraps it with the
 * server-environment endpoint for the live path.
 */
export async function requestEngineTurnAt(
  endpoint: EngineEndpoint,
  request: EngineTurnRequest,
  watchdogTimeoutMs: number,
  options: {
    computeBudgetMs?: number;
    reservationId?: string;
    /**
     * Whether to trust and pass through the response's free-form `diagnostics`
     * blob. Defaults to true for our own worker. Set false for UNTRUSTED
     * external endpoints so their arbitrary object never flows into our
     * telemetry / storage / UI.
     */
    trustDiagnostics?: boolean;
  } = {},
): Promise<EngineTurnResponse> {
  const { baseUrl, token } = endpoint;
  const reservationId = options.reservationId;

  const timeoutMs = Math.max(1, watchdogTimeoutMs + DEFAULT_TRANSPORT_GRACE_MS);
  const computeBudgetMs = Math.max(
    1,
    Math.min(watchdogTimeoutMs, Math.floor(options.computeBudgetMs ?? watchdogTimeoutMs)),
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(engineTurnUrl(baseUrl), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(reservationId ? { 'x-mistboard-engine-reservation-id': reservationId } : {}),
        'x-mistboard-engine-timeout-ms': String(watchdogTimeoutMs),
        'x-mistboard-engine-compute-budget-ms': String(computeBudgetMs),
      },
      body: JSON.stringify(request),
      signal: controller.signal,
    });

    if (!response.ok) {
      const bodyTail = (
        await readCappedText(response, ERROR_BODY_TAIL_CHARS * 4).catch(() => '')
      ).slice(-ERROR_BODY_TAIL_CHARS);
      const knownFailure = knownFailureFromBody(bodyTail);
      throw new InternalEngineClientError(
        'http_error',
        `internal engine service returned HTTP ${response.status}`,
        {
          status: response.status,
          diagnostics: { status: response.status, bodyTail },
          ...(knownFailure ? { knownFailure } : {}),
        },
      );
    }

    let text: string;
    try {
      text = await readCappedText(response, MAX_RESPONSE_BYTES);
    } catch (err) {
      if (err instanceof InternalEngineClientError) throw err;
      throw new InternalEngineClientError(
        'network_error',
        `failed reading engine response: ${(err as Error).message}`,
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (err) {
      throw new InternalEngineClientError(
        'invalid_response',
        `internal engine service returned invalid JSON: ${(err as Error).message}`,
      );
    }
    const parsed = parseEngineTurnResponse(payload, request, {
      includeDiagnostics: options.trustDiagnostics !== false,
    });
    markEngineContact(baseUrl);
    return parsed;
  } catch (err) {
    if (err instanceof InternalEngineClientError) throw err;
    if (isAbortError(err)) {
      throw new InternalEngineClientError(
        'timeout',
        `internal engine service timed out after ${timeoutMs}ms`,
        { timeoutMs },
      );
    }
    throw new InternalEngineClientError(
      'network_error',
      `internal engine service request failed: ${(err as Error).message}`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Live path: POST an engine turn to the server-environment engine service
 * (`MISTBOARD_INTERNAL_ENGINE_URL` / `MISTBOARD_INTERNAL_ENGINE_TOKEN`).
 * Thin wrapper over {@link requestEngineTurnAt}.
 */
export async function requestInternalEngineTurn(
  request: EngineTurnRequest,
  watchdogTimeoutMs: number,
  reservationId?: string,
  options: { computeBudgetMs?: number } = {},
): Promise<EngineTurnResponse> {
  const endpoint = engineEndpointFromEnv();
  const response = await requestEngineTurnAt(endpoint, request, watchdogTimeoutMs, {
    computeBudgetMs: options.computeBudgetMs,
    reservationId,
  });
  if (endpoint.target === 'fog' && reservationId) holdFogEngineSeat(reservationId);
  return response;
}

/**
 * Push a post-move observation to an engine endpoint (the "observe right after
 * you move" step). Fire-and-forget from the caller's view: it POSTs the push
 * and returns once acked. Best-effort — callers (the arbiter) treat a failure as
 * non-fatal, since the same observation also reaches the engine in its next turn
 * request. No reservation required (this requests no compute).
 */
export async function pushEngineObservationAt(
  endpoint: EngineEndpoint,
  push: EngineObservationPush,
): Promise<void> {
  await engineControlJsonAt(endpoint, ENGINE_OBSERVE_PATH, {
    method: 'POST',
    body: JSON.stringify(push),
  });
}

export type InternalEngineReservationResponse = {
  reservationId: string;
  engineId: string;
  expiresAt: number;
  capacity: {
    activeSeats: number;
    maxSeats: number;
  };
};

/** Reserve an engine seat at an explicit endpoint (endpoint-parameterized core). */
export async function requestEngineReservationAt(
  endpoint: EngineEndpoint,
  input: { color: 'white' | 'black'; engineId: string },
): Promise<InternalEngineReservationResponse> {
  const response = await engineControlJsonAt(endpoint, ENGINE_RESERVATIONS_PATH, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return parseReservationResponse(response);
}

/** Release an engine seat at an explicit endpoint. */
export async function releaseEngineReservationAt(
  endpoint: EngineEndpoint,
  reservationId: string,
  reason: string,
): Promise<void> {
  await engineControlJsonAt(
    endpoint,
    `${ENGINE_RESERVATIONS_PATH}/${encodeURIComponent(reservationId)}/release`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export async function requestInternalEngineReservation(
  input: { color: 'white' | 'black'; engineId: string },
  wake: FogEngineWakeDeps = {},
): Promise<InternalEngineReservationResponse> {
  const endpoint = engineEndpointFromEnv();
  if (endpoint.target !== 'fog') return requestEngineReservationAt(endpoint, input);
  // A reservation is the first call a fog game makes, so it is the one that
  // meets a sleeping service. Wake it inside the wake budget; if the seat
  // request still fails without reaching the service (refused, proxy 502-504),
  // wake again and retry. A timeout is not retried: the service may have made
  // the seat, and a second one would hold capacity until it expires.
  const now = wake.now ?? Date.now;
  const deadlineAt = wake.deadlineAt ?? now() + fogEngineWakeBudgetMs();
  for (;;) {
    await wakeInternalEngineIfIdle(deadlineAt, wake);
    try {
      const reservation = await requestEngineReservationAt(endpoint, input);
      holdFogEngineSeat(reservation.reservationId);
      return reservation;
    } catch (err) {
      if (!isUnreachedEngineError(err) || now() >= deadlineAt) throw err;
      forgetEngineContact(endpoint.baseUrl);
      const sleep = wake.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
      await sleep(Math.max(0, Math.min(500, deadlineAt - now())));
    }
  }
}

export async function releaseInternalEngineReservation(
  reservationId: string,
  reason: string,
): Promise<void> {
  releaseFogEngineSeat(reservationId);
  await releaseEngineReservationAt(engineEndpointFromEnv(), reservationId, reason);
}

/**
 * Restart the TTL of a seat whose game is waiting on a human's long think.
 * Throws an http_error 409 when the service no longer has the seat, and 404
 * from a service deployed before the route existed; either way the seat is as
 * it was, and the next turn renews it on its own 409.
 */
export async function renewInternalEngineReservation(reservationId: string): Promise<void> {
  await engineControlJsonAt(
    engineEndpointFromEnv(),
    `${ENGINE_RESERVATIONS_PATH}/${encodeURIComponent(reservationId)}/renew`,
    { method: 'POST' },
  );
  // Counted by the keepalive for as long as it is renewed, unless the game
  // ended and released it while this request was out.
  if (heldFogSeats.has(reservationId)) holdFogEngineSeat(reservationId);
}

/** Which engine service the server-environment calls go to. */
export type ResolvedEngineEndpoint = EngineEndpoint & { target: 'fog' | 'internal' };

/**
 * The server-environment engine endpoint. Every caller of it is fog-only (the
 * python-subprocess engines are Fog Chess Misty and Fog Xiangqi, pinned by
 * fog-engine-routing.test.ts), so `MISTBOARD_FOG_ENGINE_URL`, when set, moves
 * all of it to the standalone fog engine service, with
 * `MISTBOARD_FOG_ENGINE_TOKEN` or, failing that, the shared
 * `MISTBOARD_INTERNAL_ENGINE_TOKEN`. Unset, it is engine-worker exactly as
 * before. Null when the chosen service has no URL or token.
 */
export function resolveInternalEngineEndpoint(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedEngineEndpoint | null {
  const fogUrl = env.MISTBOARD_FOG_ENGINE_URL?.trim();
  if (fogUrl) {
    const token = (
      env.MISTBOARD_FOG_ENGINE_TOKEN?.trim() || env.MISTBOARD_INTERNAL_ENGINE_TOKEN?.trim()
    )?.trim();
    // Fail closed: a fog URL without a token never falls back to engine-worker,
    // which would hide a half-done cutover behind working moves.
    return token ? { baseUrl: fogUrl, token, target: 'fog' } : null;
  }
  const baseUrl = env.MISTBOARD_INTERNAL_ENGINE_URL?.trim();
  const token = env.MISTBOARD_INTERNAL_ENGINE_TOKEN?.trim();
  return baseUrl && token ? { baseUrl, token, target: 'internal' } : null;
}

function engineEndpointFromEnv(): ResolvedEngineEndpoint {
  const endpoint = resolveInternalEngineEndpoint();
  if (!endpoint) {
    throw new InternalEngineClientError(
      'missing_config',
      'internal engine service URL/token is not configured',
    );
  }
  return endpoint;
}

export type FogEngineWakeDeps = {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Test seam: replaces GET <fog url>/health. */
  probe?: EngineWakeProbe;
  /**
   * Reservation only: give up waking and retrying by this time. Omitted, the
   * wake budget (MISTBOARD_FOG_ENGINE_WAKE_BUDGET_MS, default 45 s) from now;
   * a renewal inside a live turn passes the turn's deadline instead.
   */
  deadlineAt?: number;
};

function fogEngineWakeBudgetMs(): number {
  return positiveMsFromEnv(
    process.env.MISTBOARD_FOG_ENGINE_WAKE_BUDGET_MS,
    DEFAULT_FOG_ENGINE_WAKE_BUDGET_MS,
  );
}

function forgetEngineContact(baseUrl: string): void {
  markEngineContact(baseUrl, Number.NEGATIVE_INFINITY);
}

/**
 * Before work goes to the fog engine service: if nothing has answered from it
 * within the idle window (MISTBOARD_FOG_ENGINE_IDLE_MS, default 4 min), probe
 * its /health until it answers or `deadlineAt` passes. Null when no probe was
 * needed (engine-worker routing, or a recent answer). Never throws.
 */
export async function wakeInternalEngineIfIdle(
  deadlineAt: number,
  deps: FogEngineWakeDeps = {},
): Promise<EngineWakeResult | null> {
  const endpoint = resolveInternalEngineEndpoint();
  if (endpoint?.target !== 'fog') return null;
  const now = deps.now ?? Date.now;
  const idleMs = positiveMsFromEnv(
    process.env.MISTBOARD_FOG_ENGINE_IDLE_MS,
    DEFAULT_FOG_ENGINE_IDLE_MS,
  );
  if (!engineMayBeAsleep(endpoint.baseUrl, now(), idleMs)) return null;
  const baseUrl = endpoint.baseUrl;
  // One probe loop per service: a pre-wake from room setup, the seat request
  // right behind it and a turn of another game all wait on the same wake, so a
  // wake sends one /health at a time however many callers are waiting.
  const shared = inflightWakes.get(baseUrl);
  if (shared) {
    // Join the running wake, but stop waiting at this caller's own deadline,
    // exactly as a wake of its own would have.
    const joinedAt = now();
    const joined = await raceWakeDeadline(shared.promise, deadlineAt - joinedAt, () => ({
      awake: false,
      attempts: 0,
      elapsedMs: now() - joinedAt,
      lastFailure: 'joined wake still running at the deadline',
    }));
    if (joined.awake || now() >= deadlineAt) return { ...joined, elapsedMs: now() - joinedAt };
    // That wake gave up before this caller's deadline: wake again below.
  }
  const started = waitForEngineAwake({
    probe: deps.probe ?? httpHealthProbe(baseUrl),
    deadlineAt,
    now,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  }).then((result) => {
    if (result.awake) markEngineContact(baseUrl);
    const line = {
      kind: 'fog_engine_wake',
      awake: result.awake,
      attempts: result.attempts,
      elapsed_ms: result.elapsedMs,
      last_failure: result.lastFailure,
    };
    if (result.awake) logger.info(line, 'fog engine wake');
    else logger.warn(line, 'fog engine did not wake within its budget');
    return result;
  });
  const entry = { promise: started };
  inflightWakes.set(baseUrl, entry);
  void started.finally(() => {
    if (inflightWakes.get(baseUrl) === entry) inflightWakes.delete(baseUrl);
  });
  return started;
}

const inflightWakes = new Map<string, { promise: Promise<EngineWakeResult> }>();

function raceWakeDeadline(
  wake: Promise<EngineWakeResult>,
  waitMs: number,
  timedOut: () => EngineWakeResult,
): Promise<EngineWakeResult> {
  if (waitMs <= 0) return Promise.resolve(timedOut());
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(timedOut()), waitMs);
    timer.unref?.();
    void wake.then((result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

/**
 * Start waking the fog engine service without waiting for it: called when a
 * player opens fog bot setup or posts a fog bot room, so the wake (about 20 s
 * after the service slept) runs while the player is still choosing, not after
 * they press start. Deduplicated with every other wake, a no-op when the
 * service answered recently or web routes to engine-worker, and it never
 * throws: a failure is logged, and the seat request that follows wakes again.
 */
export function prewakeFogEngine(source: string): void {
  void wakeInternalEngineIfIdle(Date.now() + fogEngineWakeBudgetMs()).then(
    (result) => {
      if (result) logger.info({ kind: 'fog_engine_prewake', source, awake: result.awake });
    },
    (err) => {
      logger.warn(
        { kind: 'fog_engine_prewake_failed', source, error: (err as Error).message },
        'fog engine pre-wake failed',
      );
    },
  );
}

// ── Keepalive while a fog game holds a seat ──────────────────────────────────
//
// The host sleeps the fog service after about 6 min with no traffic. A player
// who thinks that long on one move would otherwise come back to a sleeping
// service, and the bot's next turn would spend the ~20 s wake on its own clock
// (and, at a short clock, flag). So while this process holds a fog seat that
// was used within the service's own seat lifetime, it pings /health every
// 2 min: the service never sleeps under a live game, and every wake happens
// during room creation, before the game or any clock exists. A seat released,
// renewed away or idle past that lifetime stops counting, so a leaked id keeps
// the service awake at most that long.

const FOG_KEEPALIVE_INTERVAL_MS = 2 * 60 * 1_000;
/** Mirrors the engine service's seat TTL (DEFAULT_ENGINE_RESERVATION_TTL_MS). */
const FOG_SEAT_IDLE_LIMIT_MS = 10 * 60 * 1_000;
const heldFogSeats = new Map<string, number>();
let fogKeepaliveTimer: ReturnType<typeof setInterval> | null = null;

function holdFogEngineSeat(reservationId: string, at: number = Date.now()): void {
  if (resolveInternalEngineEndpoint()?.target !== 'fog') return;
  heldFogSeats.set(reservationId, at);
  if (fogKeepaliveTimer === null) {
    fogKeepaliveTimer = setInterval(
      () => {
        void observeBackgroundJob('fog_engine_keepalive', () => runFogEngineKeepaliveTick());
      },
      positiveMsFromEnv(process.env.MISTBOARD_FOG_ENGINE_KEEPALIVE_MS, FOG_KEEPALIVE_INTERVAL_MS),
    );
    fogKeepaliveTimer.unref?.();
  }
}

/** A seat this process no longer holds (released, or replaced by a renewal). */
export function releaseFogEngineSeat(reservationId: string): void {
  heldFogSeats.delete(reservationId);
  if (heldFogSeats.size === 0) stopFogKeepalive();
}

function stopFogKeepalive(): void {
  if (fogKeepaliveTimer !== null) clearInterval(fogKeepaliveTimer);
  fogKeepaliveTimer = null;
}

/** One keepalive step; exported so tests drive it without waiting 2 min. */
export async function runFogEngineKeepaliveTick(
  options: { now?: number; probe?: EngineWakeProbe } = {},
): Promise<'pinged' | 'failed' | 'idle'> {
  const at = options.now ?? Date.now();
  for (const [id, lastUsedAt] of heldFogSeats) {
    if (at - lastUsedAt >= FOG_SEAT_IDLE_LIMIT_MS) heldFogSeats.delete(id);
  }
  const endpoint = resolveInternalEngineEndpoint();
  if (heldFogSeats.size === 0 || endpoint?.target !== 'fog') {
    heldFogSeats.clear();
    stopFogKeepalive();
    return 'idle';
  }
  try {
    await (options.probe ?? httpHealthProbe(endpoint.baseUrl))(3_000);
    markEngineContact(endpoint.baseUrl);
    return 'pinged';
  } catch (err) {
    logger.warn(
      {
        kind: 'fog_engine_keepalive_failed',
        seats: heldFogSeats.size,
        error: (err as Error).message,
      },
      'fog engine keepalive ping failed',
    );
    return 'failed';
  }
}

/** Test seam: seats the keepalive counts, and whether its timer is armed. */
export function fogEngineKeepaliveStateForTests(): { seats: string[]; armed: boolean } {
  return { seats: [...heldFogSeats.keys()], armed: fogKeepaliveTimer !== null };
}

export function resetFogEngineKeepaliveForTests(): void {
  heldFogSeats.clear();
  stopFogKeepalive();
  inflightWakes.clear();
}

/** The request never reached the service: safe to send again. */
function isUnreachedEngineError(err: unknown): boolean {
  if (!(err instanceof InternalEngineClientError)) return false;
  if (err.reason === 'network_error') return true;
  return err.reason === 'http_error' && [502, 503, 504].includes(err.status ?? 0);
}

async function engineControlJsonAt(
  endpoint: EngineEndpoint,
  path: string,
  init: {
    body?: string;
    method: 'GET' | 'POST';
  },
): Promise<unknown> {
  const { baseUrl, token } = endpoint;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_CONTROL_TIMEOUT_MS);
  try {
    const response = await fetch(internalEngineUrl(baseUrl, path), {
      method: init.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body ? { body: init.body } : {}),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new InternalEngineClientError(
        'http_error',
        `internal engine service returned HTTP ${response.status}`,
        {
          status: response.status,
          diagnostics: {
            status: response.status,
            bodyTail: (await response.text()).slice(-ERROR_BODY_TAIL_CHARS),
          },
        },
      );
    }
    try {
      const json = await response.json();
      markEngineContact(baseUrl);
      return json;
    } catch (err) {
      throw new InternalEngineClientError(
        'invalid_response',
        `internal engine service returned invalid JSON: ${(err as Error).message}`,
      );
    }
  } catch (err) {
    if (err instanceof InternalEngineClientError) throw err;
    if (isAbortError(err)) {
      throw new InternalEngineClientError(
        'timeout',
        `internal engine service control request timed out after ${DEFAULT_CONTROL_TIMEOUT_MS}ms`,
        { timeoutMs: DEFAULT_CONTROL_TIMEOUT_MS },
      );
    }
    throw new InternalEngineClientError(
      'network_error',
      `internal engine service control request failed: ${(err as Error).message}`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

function engineTurnUrl(baseUrl: string): string {
  return internalEngineUrl(baseUrl, ENGINE_TURN_PATH);
}

function internalEngineUrl(baseUrl: string, path: string): string {
  const base = new URL(baseUrl);
  if (!base.pathname.endsWith('/')) base.pathname = `${base.pathname}/`;
  return new URL(path.slice(1), base).toString();
}

function parseEngineTurnResponse(
  value: unknown,
  request: EngineTurnRequest,
  options: { includeDiagnostics?: boolean } = {},
): EngineTurnResponse {
  if (!isObject(value)) throw invalidResponse('top-level response is not an object');
  if (value.protocolVersion !== '1') throw invalidResponse('unsupported protocol version');
  if (value.gameId !== request.gameId) throw invalidResponse('response gameId mismatch');
  if (value.sessionId !== request.sessionId) throw invalidResponse('response sessionId mismatch');

  const move = parseMove(value.move);
  // Untrusted endpoints (external bots) never get their arbitrary diagnostics
  // blob into our system — only the validated move survives.
  const diagnostics =
    options.includeDiagnostics !== false && isObject(value.diagnostics)
      ? value.diagnostics
      : undefined;
  return {
    protocolVersion: '1',
    gameId: request.gameId,
    sessionId: request.sessionId,
    move,
    ...(diagnostics ? { diagnostics } : {}),
  };
}

function parseReservationResponse(value: unknown): InternalEngineReservationResponse {
  if (!isObject(value)) throw invalidResponse('reservation response is not an object');
  if (typeof value.reservationId !== 'string') {
    throw invalidResponse('missing reservationId');
  }
  if (typeof value.engineId !== 'string') throw invalidResponse('missing engineId');
  if (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) {
    throw invalidResponse('missing expiresAt');
  }
  if (!isObject(value.capacity)) throw invalidResponse('missing capacity');
  if (
    typeof value.capacity.activeSeats !== 'number' ||
    !Number.isFinite(value.capacity.activeSeats)
  ) {
    throw invalidResponse('missing activeSeats');
  }
  if (typeof value.capacity.maxSeats !== 'number' || !Number.isFinite(value.capacity.maxSeats)) {
    throw invalidResponse('missing maxSeats');
  }
  return {
    reservationId: value.reservationId,
    engineId: value.engineId,
    expiresAt: value.expiresAt,
    capacity: {
      activeSeats: value.capacity.activeSeats,
      maxSeats: value.capacity.maxSeats,
    },
  };
}

function parseMove(value: unknown): Move {
  if (!isObject(value)) throw invalidResponse('missing move');
  if (!isSquare(value.from) || !isSquare(value.to)) {
    throw invalidResponse('invalid move squares');
  }
  const promotion = parsePromotion(value.promotion);
  return {
    from: value.from,
    to: value.to,
    ...(promotion ? { promotion } : {}),
  };
}

function invalidResponse(message: string): InternalEngineClientError {
  return new InternalEngineClientError('invalid_response', message);
}

function parsePromotion(value: unknown): Move['promotion'] | null {
  if (value === undefined) return null;
  if (value === 'queen' || value === 'rook' || value === 'bishop' || value === 'knight') {
    return value;
  }
  throw invalidResponse('invalid promotion');
}

function isSquare(value: unknown): value is Square {
  return typeof value === 'string' && /^[a-i](?:[1-9]|10)$/.test(value);
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The worker's `known_failure` tag on an error body (engine-known-failures.ts). */
function knownFailureFromBody(body: string): KnownEngineFailure | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return isObject(parsed) ? parseKnownEngineFailure(parsed.known_failure) : null;
  } catch {
    return null;
  }
}

/**
 * Read a response body as text, aborting if it exceeds `maxBytes`. Defends
 * against a hostile/broken endpoint streaming an unbounded body: we check the
 * declared Content-Length first, then enforce the cap while streaming (a lying
 * or absent header can't get past the streamed count).
 */
async function readCappedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new InternalEngineClientError(
      'invalid_response',
      `engine response too large: content-length ${declared} exceeds ${maxBytes} bytes`,
    );
  }
  const body = response.body;
  if (!body) return response.text();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new InternalEngineClientError(
          'invalid_response',
          `engine response exceeded ${maxBytes} bytes`,
        );
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

// ── Post-game analysis (fog chess) ──────────────────────────────────────────

const ENGINE_ANALYZE_PATH = '/internal/engine/analyze';
// A whole-game analysis runs one solve per ply plus Stockfish grading —
// minutes, not milliseconds.
const DEFAULT_ANALYSIS_TIMEOUT_MS = 15 * 60 * 1_000;
// Analysis documents carry per-ply rows for both seats; far larger than a
// turn response, still bounded.
const MAX_ANALYSIS_RESPONSE_BYTES = 64 * 1_048_576;
const ENGINE_ANALYZE_JOBS_PATH = '/internal/engine/analyze/jobs';
// Starting a job and reading its state are both answered at once.
const ANALYSIS_JOB_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_ANALYSIS_POLL_INTERVAL_MS = 2_000;
// Consecutive lost reads of a running job before the analysis is given up.
const MAX_ANALYSIS_FAILED_READS = 5;

export type EngineAnalysisRequestPayload = {
  publication: unknown;
  options?: {
    sfDepth?: number;
    iterations?: number;
    iSample?: number;
    timeBudgetSeconds?: number;
    seat?: 'white' | 'black' | 'both';
    /** Per-ply belief solve; false = grading only (the fast local profile). */
    search?: boolean;
  };
};

/**
 * One JSON request to the engine's analysis routes: the reply parsed, or an
 * `InternalEngineClientError` for a non-2xx status, a timeout, a network
 * failure or an oversized or unparsable body.
 */
async function engineAnalysisJsonAt(
  endpoint: EngineEndpoint,
  request: { body?: string; method: 'GET' | 'POST'; path: string; timeoutMs: number },
): Promise<unknown> {
  const { baseUrl, token } = endpoint;
  const { body, method, timeoutMs } = request;
  const url = new URL(internalEngineUrl(baseUrl, request.path));
  // node:http, NOT fetch. Node's fetch caps response headers at 300s no matter
  // what the AbortController says, so an analysis running longer than five
  // minutes died as an opaque "fetch failed" while the engine happily kept
  // computing. The synchronous route (an engine service without the job
  // routes) still holds one request open that long.
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise<unknown>((resolve, reject) => {
    let settled = false;
    const fail = (err: InternalEngineClientError): void => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(err);
    };

    const req = send(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_ANALYSIS_RESPONSE_BYTES) {
            fail(
              new InternalEngineClientError(
                'invalid_response',
                `engine analysis response exceeded ${MAX_ANALYSIS_RESPONSE_BYTES} bytes`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          const text = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            reject(
              new InternalEngineClientError(
                'http_error',
                `internal engine analysis returned HTTP ${status}`,
                {
                  status,
                  diagnostics: { status, bodyTail: text.slice(-ERROR_BODY_TAIL_CHARS) },
                },
              ),
            );
            return;
          }
          try {
            const parsed = JSON.parse(text) as unknown;
            markEngineContact(baseUrl);
            resolve(parsed);
          } catch (err) {
            reject(
              new InternalEngineClientError(
                'invalid_response',
                `internal engine analysis returned invalid JSON: ${(err as Error).message}`,
              ),
            );
          }
        });
        res.on('error', (err) =>
          fail(
            new InternalEngineClientError(
              'network_error',
              `internal engine analysis response failed: ${err.message}`,
            ),
          ),
        );
      },
    );

    req.setTimeout(timeoutMs, () => {
      fail(
        new InternalEngineClientError(
          'timeout',
          `internal engine analysis timed out after ${timeoutMs}ms`,
          { timeoutMs },
        ),
      );
    });
    req.on('error', (err) =>
      fail(
        new InternalEngineClientError(
          'network_error',
          `internal engine analysis request failed: ${err.message}`,
        ),
      ),
    );
    req.end(body);
  });
}

export type EngineAnalysisRequestOptions = {
  /** Gap between two reads of a running job. Tests shorten it. */
  pollIntervalMs?: number;
};

/**
 * Send a finished game's publication payload to an engine endpoint for
 * analysis and return the raw analysis document (validated by the caller:
 * dark-chess-analysis owns the schema).
 *
 * The analysis is started as a job and read back with short requests (#1478).
 * One request held open for the whole run fails behind any front door that
 * wants the first response byte within a fixed time (the fog engine host's
 * allows 120s), and an analysis takes minutes by design. An engine service
 * that predates the job routes answers 404 to the start; it gets the one long
 * request it understands, because the two services deploy separately.
 *
 * `timeoutMs` bounds the whole analysis either way.
 */
export async function requestEngineAnalysisAt(
  endpoint: EngineEndpoint,
  payload: EngineAnalysisRequestPayload,
  timeoutMs: number = DEFAULT_ANALYSIS_TIMEOUT_MS,
  options: EngineAnalysisRequestOptions = {},
): Promise<unknown> {
  const deadline = Date.now() + timeoutMs;
  const body = JSON.stringify(payload);
  let started: unknown;
  try {
    started = await engineAnalysisJsonAt(endpoint, {
      method: 'POST',
      path: ENGINE_ANALYZE_JOBS_PATH,
      body,
      timeoutMs: Math.min(timeoutMs, ANALYSIS_JOB_REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (
      err instanceof InternalEngineClientError &&
      err.reason === 'http_error' &&
      err.status === 404
    ) {
      return engineAnalysisJsonAt(endpoint, {
        method: 'POST',
        path: ENGINE_ANALYZE_PATH,
        body,
        timeoutMs,
      });
    }
    throw err;
  }
  const jobId = isObject(started) && typeof started.jobId === 'string' ? started.jobId : '';
  if (!jobId) {
    throw new InternalEngineClientError(
      'invalid_response',
      'internal engine analysis start returned no job id',
    );
  }

  const jobPath = `${ENGINE_ANALYZE_JOBS_PATH}/${encodeURIComponent(jobId)}`;
  const pollIntervalMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_ANALYSIS_POLL_INTERVAL_MS);
  let failedReads = 0;
  for (;;) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new InternalEngineClientError(
        'timeout',
        `internal engine analysis timed out after ${timeoutMs}ms`,
        { timeoutMs },
      );
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remainingMs)));
    let state: unknown;
    try {
      state = await engineAnalysisJsonAt(endpoint, {
        method: 'GET',
        path: jobPath,
        timeoutMs: ANALYSIS_JOB_REQUEST_TIMEOUT_MS,
      });
    } catch (err) {
      // One read lost on the way says nothing about the job, which is still
      // running on the engine. A 404 is the engine saying it no longer holds
      // the job (it restarted), so that one is final.
      failedReads += 1;
      if (isRetryableAnalysisRead(err) && failedReads <= MAX_ANALYSIS_FAILED_READS) continue;
      throw err;
    }
    failedReads = 0;
    if (!isObject(state)) {
      throw new InternalEngineClientError(
        'invalid_response',
        'internal engine analysis job state is not an object',
      );
    }
    if (state.status === 'running') continue;
    if (state.status === 'done' && state.document !== undefined) return state.document;
    if (state.status === 'failed') {
      // The same error the synchronous route's reply would have raised.
      const status = typeof state.httpStatus === 'number' ? state.httpStatus : 500;
      throw new InternalEngineClientError(
        'http_error',
        `internal engine analysis returned HTTP ${status}`,
        {
          status,
          diagnostics: {
            status,
            bodyTail: JSON.stringify({ error: state.error ?? null }).slice(-ERROR_BODY_TAIL_CHARS),
          },
        },
      );
    }
    throw new InternalEngineClientError(
      'invalid_response',
      'internal engine analysis job state has no known status',
    );
  }
}

function isRetryableAnalysisRead(err: unknown): boolean {
  if (!(err instanceof InternalEngineClientError)) return false;
  if (err.reason === 'network_error' || err.reason === 'timeout') return true;
  return err.reason === 'http_error' && [429, 502, 503, 504].includes(err.status ?? 0);
}

/**
 * Live path: analysis via the server-environment engine service
 * (`MISTBOARD_INTERNAL_ENGINE_URL` / `MISTBOARD_INTERNAL_ENGINE_TOKEN`).
 */
export async function requestInternalEngineAnalysis(
  payload: EngineAnalysisRequestPayload,
  timeoutMs?: number,
  options?: EngineAnalysisRequestOptions,
): Promise<unknown> {
  const endpoint = engineEndpointFromEnv();
  // Analysis runs minutes, so a fog service woken by it can spend the wake
  // budget first. The analysis itself is started once, as before.
  if (endpoint.target === 'fog') {
    await wakeInternalEngineIfIdle(Date.now() + fogEngineWakeBudgetMs());
  }
  return requestEngineAnalysisAt(endpoint, payload, timeoutMs, options);
}

/** True when the internal engine service is configured in this environment —
 *  the fog analysis route's engine-availability gate. */
export function internalEngineAnalysisConfigured(): boolean {
  return resolveInternalEngineEndpoint() !== null;
}
