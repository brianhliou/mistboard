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
  engineMayBeAsleep,
  markEngineContact,
  resetEngineContactForTests,
  waitForEngineAwake,
} from './fog-engine-wake.js';
import {
  InternalEngineClientError,
  internalEngineAnalysisConfigured,
  requestInternalEngineReservation,
  resolveInternalEngineEndpoint,
} from './internal-engine-client.js';
import { requestLiveEngineTurnWithRenewal } from './server-live-engine-reservations.js';

const ENV_NAMES = [
  'MISTBOARD_FOG_ENGINE_URL',
  'MISTBOARD_FOG_ENGINE_TOKEN',
  'MISTBOARD_INTERNAL_ENGINE_URL',
  'MISTBOARD_INTERNAL_ENGINE_TOKEN',
  'MISTBOARD_FOG_ENGINE_WAKE_BUDGET_MS',
  'MISTBOARD_FOG_ENGINE_IDLE_MS',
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
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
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

// ── Helpers ──────────────────────────────────────────────────────────────────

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
