import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { DeployGateRoom } from './deploy-gate.js';
import { type EngineHttpService, startEngineHttpService } from './engine-service.js';
import {
  InternalEngineClientError,
  requestInternalEngineReservation,
} from './internal-engine-client.js';
import {
  type LiveEngineReservationSet,
  renewThinkingEngineSeats,
} from './server-live-engine-reservations.js';

// #1375: the fog worker frees a seat no turn has used for 30 minutes. A human
// can spend that long on one move at 30 + 20, and the bot then lost its seat.

const MINUTE = 60_000;
const START = 1_800_000_000_000;

type SeatRoom = LiveEngineReservationSet & DeployGateRoom;

async function withOneSeatWorker(
  t: TestContext,
  run: (service: EngineHttpService) => Promise<void>,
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
    reservationTtlMs: 30 * MINUTE,
    handler: async () => {
      throw new Error('no turn is played here');
    },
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

test('a fog bot keeps its seat through a 35-minute think', async (t) => {
  await withOneSeatWorker(t, async () => {
    const room = seatRoom((await requestInternalEngineReservation(SEAT)).reservationId);
    for (let minute = 5; minute <= 35; minute += 5) {
      t.mock.timers.setTime(START + minute * MINUTE);
      assert.deepEqual(await renewThinkingEngineSeats([room]), { renewed: 1, failed: 0 });
    }
    // The worker has one seat and this game still has it.
    await assert.rejects(requestInternalEngineReservation(SEAT), isFull);
  });
});

test('a seat nobody is playing for still expires after 30 minutes', async (t) => {
  await withOneSeatWorker(t, async () => {
    const { reservationId } = await requestInternalEngineReservation(SEAT);
    const finished = seatRoom(reservationId);
    finished.projection.state.status.type = 'finished';
    const paused = seatRoom(reservationId);
    paused.projection.paused = true;
    const leftTheBoard = seatRoom(reservationId, { seats: ['spectator'] });
    for (let minute = 5; minute <= 30; minute += 5) {
      t.mock.timers.setTime(START + minute * MINUTE);
      const swept = await renewThinkingEngineSeats([finished, paused, leftTheBoard]);
      assert.deepEqual(swept, { renewed: 0, failed: 0 });
    }
    await requestInternalEngineReservation(SEAT);
  });
});

test('a renewal never brings back a seat the worker has let go', async (t) => {
  await withOneSeatWorker(t, async () => {
    const room = seatRoom((await requestInternalEngineReservation(SEAT)).reservationId);
    t.mock.timers.setTime(START + 31 * MINUTE);
    assert.deepEqual(await renewThinkingEngineSeats([room]), { renewed: 0, failed: 1 });
    await requestInternalEngineReservation(SEAT);
  });
});
