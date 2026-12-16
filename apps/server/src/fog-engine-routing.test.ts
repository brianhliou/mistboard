// Web's side of the standalone fog engine service: which endpoint the
// server-environment engine calls go to, and the wake before work reaches a
// service that may be asleep.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { EngineTurnRequest } from '@mistboard/game';
import { knownEngineIds, loadEngine } from './engine-registry.js';
import {
  DEFAULT_FOG_ENGINE_WAKE_BUDGET_MS,
  engineMayBeAsleep,
  markEngineContact,
  resetEngineContactForTests,
  waitForEngineAwake,
} from './fog-engine-wake.js';
import {
  fogEngineKeepaliveStateForTests,
  InternalEngineClientError,
  internalEngineAnalysisConfigured,
  releaseInternalEngineReservation,
  requestInternalEngineReservation,
  resetFogEngineKeepaliveForTests,
  resolveInternalEngineEndpoint,
  runFogEngineKeepaliveTick,
  wakeInternalEngineIfIdle,
} from './internal-engine-client.js';
import { FOG_ENGINE_PREWAKE_PATH, tryHandle as handleEnginesRoute } from './routes/engines.js';
import { requestLiveEngineTurnWithRenewal } from './server-live-engine-reservations.js';

const ENV_NAMES = [
  'MISTBOARD_FOG_ENGINE_URL',
  'MISTBOARD_FOG_ENGINE_TOKEN',
  'MISTBOARD_INTERNAL_ENGINE_URL',
  'MISTBOARD_INTERNAL_ENGINE_TOKEN',
  'MISTBOARD_FOG_ENGINE_WAKE_BUDGET_MS',
  'MISTBOARD_FOG_ENGINE_IDLE_MS',
  'MISTBOARD_FOG_ENGINE_KEEPALIVE_MS',
] as const;

// ── Routing ──────────────────────────────────────────────────────────────────

test('with MISTBOARD_FOG_ENGINE_URL unset, engine calls go to engine-worker as before', () => {
  assert.deepEqual(
    resolveInternalEngineEndpoint({
      MISTBOARD_INTERNAL_ENGINE_URL: 'http://engine-worker.internal:3001',
      MISTBOARD_INTERNAL_ENGINE_TOKEN: 'worker-token',
    }),
    { baseUrl: 'http://engine-worker.internal:3001', token: 'worker-token', target: 'internal' },
  );
  // A blank fog URL is unset, not a fog route.
  assert.equal(
    resolveInternalEngineEndpoint({
      MISTBOARD_FOG_ENGINE_URL: '  ',
      MISTBOARD_INTERNAL_ENGINE_URL: 'http://engine-worker.internal:3001',
      MISTBOARD_INTERNAL_ENGINE_TOKEN: 'worker-token',
    })?.target,
    'internal',
  );
  assert.equal(resolveInternalEngineEndpoint({}), null);
});

test('MISTBOARD_FOG_ENGINE_URL moves engine calls to the fog service, own token first', () => {
  const base = {
    MISTBOARD_FOG_ENGINE_URL: 'https://fog.example.test',
    MISTBOARD_INTERNAL_ENGINE_URL: 'http://engine-worker.internal:3001',
    MISTBOARD_INTERNAL_ENGINE_TOKEN: 'worker-token',
  };
  assert.deepEqual(resolveInternalEngineEndpoint(base), {
    baseUrl: 'https://fog.example.test',
    token: 'worker-token',
    target: 'fog',
  });
  assert.deepEqual(
    resolveInternalEngineEndpoint({ ...base, MISTBOARD_FOG_ENGINE_TOKEN: 'fog-token' }),
    { baseUrl: 'https://fog.example.test', token: 'fog-token', target: 'fog' },
  );
});

test('a fog URL with no token fails closed instead of falling back to engine-worker', async () => {
  const restore = setEnv({
    MISTBOARD_FOG_ENGINE_URL: 'http://127.0.0.1:9',
    MISTBOARD_INTERNAL_ENGINE_URL: 'http://127.0.0.1:9',
  });
  try {
    assert.equal(resolveInternalEngineEndpoint(), null);
    assert.equal(internalEngineAnalysisConfigured(), false);
    await assert.rejects(
      requestInternalEngineReservation({ engineId: 'python-v2-v1.6', color: 'black' }),
      (err: unknown) => err instanceof InternalEngineClientError && err.reason === 'missing_config',
    );
  } finally {
    restore();
  }
});

test('every engine on the internal engine endpoint is a fog engine', () => {
  // The fog URL moves the whole endpoint, so it must carry nothing but fog.
  // Its callers reserve and play only python-subprocess engines
  // (server-live-engine-reservations.ts) and analyse only fog games
  // (dark-chess-analysis.ts). Fog Chess engines carry no gameSpecId.
  const python = knownEngineIds()
    .map((id) => loadEngine(id))
    .filter((engine) => engine.config.kind === 'python-subprocess');
  assert.ok(python.length > 0);
  for (const engine of python) {
    const spec = (engine as { gameSpecId?: string }).gameSpecId;
    assert.ok(
      spec === undefined || spec === 'dark-chess' || spec === 'dark-xiangqi',
      `${engine.id} is a python-subprocess engine for ${spec}, not a fog variant`,
    );
  }
});

// ── Wake: the probe loop ─────────────────────────────────────────────────────

function fakeClock(start = 1_000_000) {
  let t = start;
  const sleeps: number[] = [];
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}

test('the wake probes with backoff until /health answers', async () => {
  const clock = fakeClock();
  const replies = [false, false, true];
  const timeouts: number[] = [];
  const result = await waitForEngineAwake({
    probe: async (timeoutMs) => {
      timeouts.push(timeoutMs);
      clock.advance(100);
      const reply = replies.shift();
      if (reply === undefined) throw new Error('probed after ready');
      if (!reply) throw new Error('connect ECONNREFUSED');
      return true;
    },
    deadlineAt: clock.now() + 10_000,
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(result.awake, true);
  assert.equal(result.attempts, 3);
  assert.deepEqual(clock.sleeps, [250, 500]);
  assert.equal(result.elapsedMs, 3 * 100 + 250 + 500);
  assert.equal(result.lastFailure, 'connect ECONNREFUSED');
  assert.ok(timeouts.every((ms) => ms <= 3_000));
});

test('the wake gives up at its deadline and never sleeps or probes past it', async () => {
  const clock = fakeClock();
  const deadlineAt = clock.now() + 4_000;
  const probeTimeouts: number[] = [];
  const result = await waitForEngineAwake({
    probe: async (timeoutMs) => {
      probeTimeouts.push(timeoutMs);
      clock.advance(timeoutMs);
      return false;
    },
    deadlineAt,
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(result.awake, false);
  assert.equal(result.lastFailure, 'not_ready');
  assert.ok(clock.now() <= deadlineAt, `clock ${clock.now() - deadlineAt}ms past the deadline`);
  // First probe gets the 3 s cap, later ones only what is left.
  assert.equal(probeTimeouts[0], 3_000);
  assert.ok(probeTimeouts.slice(1).every((ms) => ms <= 1_000));
});

test('a service is treated as possibly asleep only past the idle window', () => {
  resetEngineContactForTests();
  assert.equal(engineMayBeAsleep('http://fog', 0, 1_000), true);
  markEngineContact('http://fog', 10_000);
  assert.equal(engineMayBeAsleep('http://fog', 10_999, 1_000), false);
  assert.equal(engineMayBeAsleep('http://fog', 11_000, 1_000), true);
  assert.equal(engineMayBeAsleep('http://other', 10_500, 1_000), true);
});

// ── Wake: against a scripted fog service ─────────────────────────────────────

type HealthReply = 503 | 200;
type StubService = {
  url: string;
  health: number;
  reservations: number;
  turns: Array<{ raw: string; timeoutHeader: string | undefined }>;
  close(): Promise<void>;
};

async function startStub(script: {
  health?: HealthReply[];
  reservations?: Array<502 | 201>;
  /** Listen on this port (a service coming up where connections were refused). */
  port?: number;
}): Promise<StubService> {
  const health = [...(script.health ?? [])];
  const reservations = [...(script.reservations ?? [])];
  const stub: StubService = {
    url: '',
    health: 0,
    reservations: 0,
    turns: [],
    close: async () => {},
  };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    if (req.url === '/health') {
      stub.health += 1;
      const status = health.shift() ?? 200;
      return json(res, status, { ok: status === 200 });
    }
    if (req.url === '/internal/engine/reservations') {
      stub.reservations += 1;
      const status = reservations.shift() ?? 201;
      if (status === 502) return json(res, 502, { error: 'bad gateway' });
      const body = JSON.parse(raw) as { engineId: string };
      return json(res, 201, {
        reservationId: `seat-${stub.reservations}`,
        engineId: body.engineId,
        expiresAt: Date.now() + 60_000,
        capacity: { activeSeats: 1, maxSeats: 4 },
      });
    }
    if (req.url?.startsWith('/internal/engine/reservations/') && req.url.endsWith('/release')) {
      return json(res, 200, { released: true });
    }
    if (req.url === '/internal/engine/turn') {
      const timeoutHeader = req.headers['x-mistboard-engine-timeout-ms'];
      stub.turns.push({
        raw,
        timeoutHeader: typeof timeoutHeader === 'string' ? timeoutHeader : undefined,
      });
      const body = JSON.parse(raw) as Record<string, unknown>;
      return json(res, 200, {
        protocolVersion: '1',
        gameId: body.gameId,
        sessionId: body.sessionId,
        move: { from: 'e7', to: 'e5' },
      });
    }
    return json(res, 404, { error: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(script.port ?? 0, '127.0.0.1', resolve));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.close = () => closeServer(server);
  return stub;
}

test('a cold fog service is woken before the turn, which is sent once and fits the deadline', async () => {
  resetEngineContactForTests();
  const fog = await startStub({ health: [503, 503, 200] });
  const worker = await startStub({});
  const restore = setEnv({
    MISTBOARD_FOG_ENGINE_URL: fog.url,
    MISTBOARD_INTERNAL_ENGINE_URL: worker.url,
    MISTBOARD_INTERNAL_ENGINE_TOKEN: 'test-token',
  });
  try {
    const request = minimalTurnRequest();
    const holder = { id: 'wake-room', engineReservationId: 'seat-0' };
    const budget = { computeBudgetMs: 1_000, watchdogTimeoutMs: 5_000 };
    const response = await requestLiveEngineTurnWithRenewal({ holder, request, budget });
    assert.deepEqual(response.move, { from: 'e7', to: 'e5' });
    assert.equal(fog.health, 3, 'probed until /health answered 200');
    assert.equal(fog.turns.length, 1, 'the turn is sent once, after the wake');
    // Hidden information: the fog service gets the same redacted bytes web built.
    assert.equal(fog.turns[0]!.raw, JSON.stringify(request));
    // The wake's 750 ms of backoff came out of the turn's own deadline.
    const watchdog = Number(fog.turns[0]!.timeoutHeader);
    assert.ok(watchdog <= 5_000 - 700, `first attempt kept a ${watchdog} ms watchdog`);
    assert.equal(worker.turns.length + worker.health + worker.reservations, 0);

    // A second turn right after: the service just answered, so no probe.
    await requestLiveEngineTurnWithRenewal({ holder, request, budget });
    assert.equal(fog.health, 3);
    assert.equal(fog.turns.length, 2);
    assert.equal(fog.turns[1]!.timeoutHeader, '5000');
  } finally {
    restore();
    await fog.close();
    await worker.close();
  }
});

test('a reservation waits out the wake and retries a proxy 502 that never reached the service', async () => {
  resetEngineContactForTests();
  const fog = await startStub({ health: [503, 200], reservations: [502, 201] });
  const restore = setEnv({
    MISTBOARD_FOG_ENGINE_URL: fog.url,
    MISTBOARD_FOG_ENGINE_TOKEN: 'fog-token',
  });
  try {
    const reservation = await requestInternalEngineReservation({
      engineId: 'python-v2-v1.6',
      color: 'black',
    });
    assert.equal(reservation.reservationId, 'seat-2');
    assert.equal(fog.reservations, 2);
    assert.ok(fog.health >= 3, `expected a re-probe after the 502, saw ${fog.health} probes`);
  } finally {
    restore();
    await fog.close();
  }
});

test('with the fog URL unset, nothing probes /health and engine-worker gets the turn', async () => {
  resetEngineContactForTests();
  const worker = await startStub({});
  const restore = setEnv({
    MISTBOARD_INTERNAL_ENGINE_URL: worker.url,
    MISTBOARD_INTERNAL_ENGINE_TOKEN: 'test-token',
  });
  try {
    const request = minimalTurnRequest();
    await requestLiveEngineTurnWithRenewal({
      holder: { id: 'worker-room', engineReservationId: 'seat-0' },
      request,
      budget: { computeBudgetMs: 1_000, watchdogTimeoutMs: 5_000 },
    });
    assert.equal(worker.health, 0);
    assert.equal(worker.turns.length, 1);
    assert.equal(worker.turns[0]!.timeoutHeader, '5000');
  } finally {
    restore();
    await worker.close();
  }
});

// ── Wake: refused connections, one probe loop, pre-wake, keepalive ───────────

test('a seat request sent while the fog service still refuses connections waits for it to bind', async () => {
  resetEngineContactForTests();
  resetFogEngineKeepaliveForTests();
  const port = await freePort();
  const restore = setEnv({
    MISTBOARD_FOG_ENGINE_URL: `http://127.0.0.1:${port}`,
    MISTBOARD_FOG_ENGINE_TOKEN: 'fog-token',
  });
  let fog: StubService | null = null;
  try {
    const startedAt = Date.now();
    const pending = requestInternalEngineReservation({
      engineId: 'python-v2-v1.6',
      color: 'black',
    });
    // Nothing listens yet: every probe meets ECONNREFUSED, as on a prod wake.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    fog = await startStub({ port });
    const reservation = await pending;
    assert.equal(reservation.reservationId, 'seat-1');
    assert.ok(Date.now() - startedAt >= 1_400, 'it waited for the bind, not one refusal');
    assert.equal(fog.reservations, 1, 'the seat is requested once, after the service answered');
    assert.ok(fog.health >= 1);
  } finally {
    restore();
    resetFogEngineKeepaliveForTests();
    await fog?.close();
  }
});

test('the default wake budget waits out a wake longer than 30 s of refused connections', async () => {
  resetEngineContactForTests();
  resetFogEngineKeepaliveForTests();
  const fog = await startStub({});
  const restore = setEnv({
    MISTBOARD_FOG_ENGINE_URL: fog.url,
    MISTBOARD_FOG_ENGINE_TOKEN: 'fog-token',
  });
  try {
    // A virtual clock: the service refuses until 32 s in (prod's 10.7 s of
    // refusals plus the pool warmup, with room to spare).
    let virtual = 0;
    let answeredAt: number | null = null;
    const reservation = await requestInternalEngineReservation(
      { engineId: 'python-v2-v1.6', color: 'black' },
      {
        now: () => virtual,
        sleep: async (ms) => {
          virtual += ms;
        },
        probe: async () => {
          if (virtual < 32_000) throw new Error('connect ECONNREFUSED 127.0.0.1');
          answeredAt = virtual;
          return true;
        },
      },
    );
    assert.notEqual(answeredAt, null, 'the wake kept probing until the service answered');
    assert.ok(DEFAULT_FOG_ENGINE_WAKE_BUDGET_MS >= 45_000);
    assert.equal(reservation.reservationId, 'seat-1');
    assert.equal(fog.reservations, 1);
  } finally {
    restore();
    resetFogEngineKeepaliveForTests();
    await fog.close();
  }
});

test('callers waking the same service share one probe loop', async () => {
  resetEngineContactForTests();
  resetFogEngineKeepaliveForTests();
  const fog = await startStub({ health: [503, 503, 200] });
  const restore = setEnv({ MISTBOARD_FOG_ENGINE_URL: fog.url, MISTBOARD_FOG_ENGINE_TOKEN: 't' });
  try {
    const deadline = Date.now() + 10_000;
    const [first, second, third] = await Promise.all([
      wakeInternalEngineIfIdle(deadline),
      wakeInternalEngineIfIdle(deadline + 50),
      wakeInternalEngineIfIdle(deadline - 50),
    ]);
    assert.equal(first?.awake, true);
    assert.equal(second?.awake, true);
    assert.equal(third?.awake, true);
    assert.equal(fog.health, 3, 'three callers, one wake: 503, 503, 200');
    // Awake now, so nothing probes again.
    assert.equal(await wakeInternalEngineIfIdle(Date.now() + 10_000), null);
    assert.equal(fog.health, 3);
  } finally {
    restore();
    resetFogEngineKeepaliveForTests();
    await fog.close();
  }
});

test('opening fog bot setup pre-wakes the service without waiting, and the seat request joins that wake', async () => {
  resetEngineContactForTests();
  resetFogEngineKeepaliveForTests();
  const fog = await startStub({ health: [503, 200] });
  const restore = setEnv({ MISTBOARD_FOG_ENGINE_URL: fog.url, MISTBOARD_FOG_ENGINE_TOKEN: 't' });
  try {
    const wrong = fakeResponse();
    assert.equal(
      await handleEnginesRoute(null, fakeRequest('GET'), wrong.response, FOG_ENGINE_PREWAKE_PATH),
      true,
    );
    assert.equal(wrong.status(), 405);

    const reply = fakeResponse();
    const handled = handleEnginesRoute(
      null,
      fakeRequest('POST'),
      reply.response,
      FOG_ENGINE_PREWAKE_PATH,
    );
    assert.equal(await handled, true);
    // Answered before the service woke: the 202 never waits on the wake.
    assert.equal(reply.status(), 202);
    assert.equal(fog.health <= 1, true);

    const reservation = await requestInternalEngineReservation({
      engineId: 'python-v2-v1.6',
      color: 'black',
    });
    assert.equal(reservation.reservationId, 'seat-1');
    assert.equal(fog.health, 2, 'the seat request waited on the pre-wake, not a second loop');
  } finally {
    restore();
    resetFogEngineKeepaliveForTests();
    await fog.close();
  }
});

test('a pre-wake swallows a service that never answers', async () => {
  resetEngineContactForTests();
  resetFogEngineKeepaliveForTests();
  const port = await freePort();
  const restore = setEnv({
    MISTBOARD_FOG_ENGINE_URL: `http://127.0.0.1:${port}`,
    MISTBOARD_FOG_ENGINE_TOKEN: 't',
    MISTBOARD_FOG_ENGINE_WAKE_BUDGET_MS: '300',
  });
  try {
    const reply = fakeResponse();
    await handleEnginesRoute(null, fakeRequest('POST'), reply.response, FOG_ENGINE_PREWAKE_PATH);
    assert.equal(reply.status(), 202);
    // The wake gives up inside its budget with nothing thrown or unhandled.
    const result = await wakeInternalEngineIfIdle(Date.now() + 300);
    assert.equal(result?.awake, false);
  } finally {
    restore();
    resetFogEngineKeepaliveForTests();
  }
});

test('while a fog seat is held the service is kept awake, so a long think costs the bot no wake', async () => {
  resetEngineContactForTests();
  resetFogEngineKeepaliveForTests();
  const fog = await startStub({});
  const restore = setEnv({ MISTBOARD_FOG_ENGINE_URL: fog.url, MISTBOARD_FOG_ENGINE_TOKEN: 't' });
  try {
    assert.equal(await runFogEngineKeepaliveTick(), 'idle', 'no seat, no ping');
    const reservation = await requestInternalEngineReservation({
      engineId: 'python-v2-v1.6',
      color: 'black',
    });
    assert.deepEqual(fogEngineKeepaliveStateForTests(), {
      seats: [reservation.reservationId],
      armed: true,
    });
    // The player thinks for minutes: the last answer from the service is old.
    markEngineContact(fog.url, Date.now() - 5 * 60 * 1_000);
    const healthBefore = fog.health;
    assert.equal(await runFogEngineKeepaliveTick(), 'pinged');
    assert.equal(fog.health, healthBefore + 1);

    // The bot's turn then goes out with its whole watchdog: no wake came out of
    // the bot's time, so the clock pays only for the engine's own thinking.
    const holder = { id: 'keepalive-room', engineReservationId: reservation.reservationId };
    await requestLiveEngineTurnWithRenewal({
      holder,
      request: minimalTurnRequest(),
      budget: { computeBudgetMs: 1_000, watchdogTimeoutMs: 5_000 },
    });
    assert.equal(fog.health, healthBefore + 1, 'the turn did not probe');
    assert.equal(fog.turns.at(-1)!.timeoutHeader, '5000');

    // A seat idle past the service's own seat lifetime (10 minutes, #1431) stops counting.
    assert.equal(await runFogEngineKeepaliveTick({ now: Date.now() + 11 * 60 * 1_000 }), 'idle');
    assert.deepEqual(fogEngineKeepaliveStateForTests(), { seats: [], armed: false });

    // And a released seat ends the keepalive at once.
    const second = await requestInternalEngineReservation({
      engineId: 'python-v2-v1.6',
      color: 'white',
    });
    assert.equal(fogEngineKeepaliveStateForTests().armed, true);
    await releaseInternalEngineReservation(second.reservationId, 'game_over');
    assert.deepEqual(fogEngineKeepaliveStateForTests(), { seats: [], armed: false });
  } finally {
    restore();
    resetFogEngineKeepaliveForTests();
    await fog.close();
  }
});

test('engine-worker routing never arms the fog keepalive', async () => {
  resetEngineContactForTests();
  resetFogEngineKeepaliveForTests();
  const worker = await startStub({});
  const restore = setEnv({
    MISTBOARD_INTERNAL_ENGINE_URL: worker.url,
    MISTBOARD_INTERNAL_ENGINE_TOKEN: 'test-token',
  });
  try {
    await requestInternalEngineReservation({ engineId: 'python-v2-v1.6', color: 'black' });
    assert.deepEqual(fogEngineKeepaliveStateForTests(), { seats: [], armed: false });
    assert.equal(worker.health, 0);
  } finally {
    restore();
    await worker.close();
  }
});

// ── Helpers ──────────────────────────────────────────────────────────────────

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await closeServer(server);
  return port;
}

function fakeRequest(method: string): IncomingMessage {
  return { method, headers: {} } as unknown as IncomingMessage;
}

function fakeResponse(): { response: ServerResponse; status: () => number | null } {
  let status: number | null = null;
  const response = {
    writeHead(code: number) {
      status = code;
      return response;
    },
    setHeader() {},
    end() {},
  } as unknown as ServerResponse;
  return { response, status: () => status };
}

function minimalTurnRequest(): EngineTurnRequest {
  return {
    protocolVersion: '1',
    gameId: 'wake-game',
    engineId: 'python-v2-v1.6',
    sessionId: 'wake-session',
    color: 'black',
    ply: 1,
    engineSeed: 7,
    clock: { remaining_ms: null, increment_ms: 0 },
    legalMoves: [{ from: 'e7', to: 'e5' }],
    observationTranscript: [],
  } as unknown as EngineTurnRequest;
}

/** Clear every engine-routing env var, then set the given ones; returns a restore. */
function setEnv(values: Partial<Record<(typeof ENV_NAMES)[number], string>>): () => void {
  const previous = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
  for (const name of ENV_NAMES) delete process.env[name];
  for (const [name, value] of Object.entries(values)) process.env[name] = value;
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}
