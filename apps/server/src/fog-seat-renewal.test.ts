import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { EngineTurnRequest } from '@mistboard/game';
import type { DeployGateRoom } from './deploy-gate.js';
import {
  DEFAULT_ENGINE_RESERVATION_TTL_MS,
  type EngineHttpService,
  type EngineTurnHandler,
  startEngineHttpService,
} from './engine-service.js';
import {
  InternalEngineClientError,
  requestInternalEngineReservation,
} from './internal-engine-client.js';
import { logger } from './obs.js';
import {
  type LiveEngineReservationHolder,
  type LiveEngineReservationSet,
  renewThinkingEngineSeats,
  requestLiveEngineTurnWithRenewal,
  SEAT_RENEWAL_INTERVAL_MS,
} from './server-live-engine-reservations.js';

// #1375: the fog worker frees a seat no turn has used for its TTL, and a human
// thinking that long on one move used to cost the bot its seat; the room
// renews the seat while the player to move is at the board.
// #1431: the TTL is 10 minutes (it was 30), so a seat whose game was abandoned,
// and whose renewals therefore stopped, frees in about 10 minutes.

const MINUTE = 60_000;
const START = 1_800_000_000_000;

type SeatRoom = LiveEngineReservationSet & DeployGateRoom;

const noTurns: EngineTurnHandler = async () => {
  throw new Error('no turn is played here');
};

async function withOneSeatWorker(
  t: TestContext,
  run: (service: EngineHttpService) => Promise<void>,
  handler: EngineTurnHandler = noTurns,
): Promise<void> {
  const saved = {
    MISTBOARD_FOG_ENGINE_URL: process.env.MISTBOARD_FOG_ENGINE_URL,
    MISTBOARD_INTERNAL_ENGINE_TOKEN: process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN,
    MISTBOARD_INTERNAL_ENGINE_URL: process.env.MISTBOARD_INTERNAL_ENGINE_URL,
    MISTBOARD_LIVE_ENGINE_SEATS: process.env.MISTBOARD_LIVE_ENGINE_SEATS,
  };
  process.env.MISTBOARD_LIVE_ENGINE_SEATS = '1';
  delete process.env.MISTBOARD_FOG_ENGINE_URL;
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const service = await startEngineHttpService({
    host: '127.0.0.1',
    port: 0,
    token: 'test-token',
    // The production default, so these tests pin the TTL prod runs.
    reservationTtlMs: DEFAULT_ENGINE_RESERVATION_TTL_MS,
    handler,
  });
  process.env.MISTBOARD_INTERNAL_ENGINE_URL = `http://127.0.0.1:${service.port}`;
  process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN = 'test-token';
  try {
    await run(service);
  } finally {
    await service.close();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function seatRoom(engineReservationId: string, overrides: { seats?: string[] } = {}): SeatRoom {
  return {
    clients: (overrides.seats ?? ['white']).map((seat) => ({ seat })),
    engineReservationId,
    events: [{ at: START }],
    id: 'fog-room',
    projection: {
      state: {
        clock: {
          activeColor: 'white',
          remainingMs: { white: 40 * MINUTE, black: 30 * MINUTE },
          runningSince: START,
        },
        status: { type: 'playing' },
      },
      timeControl: {},
    },
  };
}

const SEAT = { color: 'black', engineId: 'fog-bot' } as const;

const isFull = (err: unknown) => err instanceof InternalEngineClientError && err.status === 429;

test('the seat TTL is 10 minutes and a renewal fits three times inside it', () => {
  assert.equal(DEFAULT_ENGINE_RESERVATION_TTL_MS, 10 * MINUTE);
  assert.ok(SEAT_RENEWAL_INTERVAL_MS * 3 <= DEFAULT_ENGINE_RESERVATION_TTL_MS);
});

test('a fog bot keeps its seat through a 25-minute think', async (t) => {
  await withOneSeatWorker(t, async () => {
    const room = seatRoom((await requestInternalEngineReservation(SEAT)).reservationId);
    for (
      let elapsed = SEAT_RENEWAL_INTERVAL_MS;
      elapsed <= 25 * MINUTE;
      elapsed += SEAT_RENEWAL_INTERVAL_MS
    ) {
      t.mock.timers.setTime(START + elapsed);
      assert.deepEqual(await renewThinkingEngineSeats([room]), { renewed: 1, failed: 0 });
    }
    // The worker has one seat and this game still has it.
    await assert.rejects(requestInternalEngineReservation(SEAT), isFull);
  });
});

test('a seat nobody is playing for expires after 10 minutes', async (t) => {
  await withOneSeatWorker(t, async () => {
    const { reservationId } = await requestInternalEngineReservation(SEAT);
    const finished = seatRoom(reservationId);
    finished.projection.state.status.type = 'finished';
    const paused = seatRoom(reservationId);
    paused.projection.paused = true;
    const leftTheBoard = seatRoom(reservationId, { seats: ['spectator'] });
    for (
      let elapsed = SEAT_RENEWAL_INTERVAL_MS;
      elapsed < 10 * MINUTE;
      elapsed += SEAT_RENEWAL_INTERVAL_MS
    ) {
      t.mock.timers.setTime(START + elapsed);
      const swept = await renewThinkingEngineSeats([finished, paused, leftTheBoard]);
      assert.deepEqual(swept, { renewed: 0, failed: 0 });
      // Still held inside the TTL.
      await assert.rejects(requestInternalEngineReservation(SEAT), isFull);
    }
    const logged: Record<string, unknown>[] = [];
    t.mock.method(logger, 'info', (fields: Record<string, unknown>) => logged.push(fields));
    t.mock.timers.setTime(START + 10 * MINUTE);
    await requestInternalEngineReservation(SEAT);
    // The lapse is logged, so prod shows abandoned games freeing their seats (#1431).
    const expired = logged.filter((f) => f.kind === 'live_engine_reservation_expired');
    assert.equal(expired.length, 1);
    assert.equal(expired[0].reservation_id, reservationId);
    assert.equal(expired[0].idle_ms, 10 * MINUTE);
    assert.equal(expired[0].active_seats, 0);
  });
});

test('a renewal never brings back a seat the worker has let go', async (t) => {
  await withOneSeatWorker(t, async () => {
    const room = seatRoom((await requestInternalEngineReservation(SEAT)).reservationId);
    t.mock.timers.setTime(START + 11 * MINUTE);
    assert.deepEqual(await renewThinkingEngineSeats([room]), { renewed: 0, failed: 1 });
    await requestInternalEngineReservation(SEAT);
  });
});

// #1431: the bot's next turn after its seat lapsed (the human came back after
// the TTL with no renewal in between, say from a dropped connection) meets 409
// invalid_engine_reservation, reserves a fresh seat once and plays.
const playsE5: EngineTurnHandler = async (request) => ({
  protocolVersion: '1',
  gameId: request.gameId,
  sessionId: request.sessionId,
  move: { from: 'e7', to: 'e5' },
});

function fogTurnRequest(): EngineTurnRequest {
  return {
    protocolVersion: '1',
    gameId: 'lapsed-game',
    engineId: SEAT.engineId,
    sessionId: 'lapsed-session',
    color: SEAT.color,
    ply: 1,
    engineSeed: 7,
    clock: { remaining_ms: null, increment_ms: 0 },
    legalMoves: [{ from: 'e7', to: 'e5' }],
    observationTranscript: [],
  } as unknown as EngineTurnRequest;
}

const BUDGET = { computeBudgetMs: 1_000, watchdogTimeoutMs: 5_000 };

test('a lapsed seat: the bot re-reserves once on its next turn and plays', async (t) => {
  await withOneSeatWorker(
    t,
    async () => {
      const { reservationId } = await requestInternalEngineReservation(SEAT);
      const holder: LiveEngineReservationHolder = {
        id: 'lapsed-room',
        engineReservationId: reservationId,
      };
      t.mock.timers.setTime(START + 11 * MINUTE);
      const response = await requestLiveEngineTurnWithRenewal({
        holder,
        request: fogTurnRequest(),
        budget: BUDGET,
      });
      assert.deepEqual(response.move, { from: 'e7', to: 'e5' });
      assert.ok(holder.engineReservationId);
      assert.notEqual(holder.engineReservationId, reservationId, 'a fresh seat');
      // The one seat is this game's again.
      await assert.rejects(requestInternalEngineReservation(SEAT), isFull);
    },
    playsE5,
  );
});

test('a lapsed seat on a full worker: the turn fails with capacity full, as before', async (t) => {
  await withOneSeatWorker(
    t,
    async () => {
      const { reservationId } = await requestInternalEngineReservation(SEAT);
      const holder: LiveEngineReservationHolder = {
        id: 'lapsed-room',
        engineReservationId: reservationId,
      };
      t.mock.timers.setTime(START + 11 * MINUTE);
      // Another game takes the freed seat before the bot's turn comes round.
      await requestInternalEngineReservation(SEAT);
      await assert.rejects(
        requestLiveEngineTurnWithRenewal({ holder, request: fogTurnRequest(), budget: BUDGET }),
        isFull,
      );
    },
    playsE5,
  );
});
