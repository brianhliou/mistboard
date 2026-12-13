/**
 * Lag compensation on the tenant stack (#1411): a seated human's move carries
 * the client's measured round trip as `lagMs`; the server credits it, capped,
 * stores the credit on the move event, and the reducer charges the mover that
 * much less. Replaying the stored events reproduces the live clock.
 *
 * Driven directly with a fake socket and an in-memory xiangqi room (persistence
 * is not initialised, so appends stay in memory).
 */

import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';
import { XIANGQI_SPEC_ID } from '@mistboard/game';
import type { WebSocket } from 'ws';
import type { XiangqiEvent } from '../xiangqi-runtime.js';
import { xiangqiTenant } from '../xiangqi-tenant.js';
import { clearTenantRuntimeTimers } from './lifecycle.js';
import { createTenantRuntimeRoomFromEvents } from './runtime.js';
import { createTenantWsRuntime } from './ws.js';

process.env.MISTBOARD_XIANGQI_ENABLED = 'true';

const xiangqiWs = createTenantWsRuntime(xiangqiTenant);
type XiangqiLiveRoom = Parameters<typeof xiangqiWs.handleConnection>[3];

const WS_CTX = { wsMessageLimit: 100, wsMessageWindowMs: 1_000 } as const;
const INITIAL_MS = 600_000;
const THINK_MS = 5_000;

class FakeSocket {
  sent: unknown[] = [];
  private handlers = new Map<string, (arg: unknown) => void>();

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {}

  on(event: string, cb: (arg: unknown) => void): this {
    this.handlers.set(event, cb);
    return this;
  }

  receive(message: unknown): void {
    this.handlers.get('message')?.(JSON.stringify(message));
  }

  asWebSocket(): WebSocket {
    return this as unknown as WebSocket;
  }
}

function fakeRequest(clientId: string): IncomingMessage {
  return {
    url: `/?client=${clientId}`,
    headers: { host: 'localhost' },
  } as unknown as IncomingMessage;
}

// A live timed xiangqi room, both seats taken, red's clock running for 5 s.
function timedXiangqiRoom(roomId: string): XiangqiLiveRoom {
  const armedAt = Date.now() - THINK_MS;
  const events: XiangqiEvent[] = [
    { type: 'room-created', at: armedAt - 3_000, roomId, gameSpecId: XIANGQI_SPEC_ID },
    { type: 'seat-assigned', at: armedAt - 2_000, roomId, clientId: 'client-red', seat: 'red' },
    { type: 'seat-assigned', at: armedAt - 1_000, roomId, clientId: 'client-black', seat: 'black' },
    {
      type: 'clock-started',
      at: armedAt,
      roomId,
      clock: {
        activeColor: 'red',
        incrementMs: 0,
        initialMs: INITIAL_MS,
        remainingMs: { black: INITIAL_MS, red: INITIAL_MS },
        runningSince: armedAt,
      },
    },
  ];
  const created = createTenantRuntimeRoomFromEvents(xiangqiTenant, events);
  assert.ok(created.ok, 'fixture event log must hydrate');
  return created.room as unknown as XiangqiLiveRoom;
}

async function redMoves(room: XiangqiLiveRoom, lagMs: unknown) {
  // Leave red open so this socket takes the seat without a token.
  delete room.projection.seats.red;
  const socket = new FakeSocket();
  await xiangqiWs.handleConnection(WS_CTX, socket.asWebSocket(), fakeRequest('lag-red'), room);
  assert.equal((socket.sent[0] as { seat: string }).seat, 'red');
  const runningSince = room.projection.clock?.runningSince;
  assert.ok(typeof runningSince === 'number');
  socket.receive({ type: 'move', from: 'a1', to: 'a2', lagMs });
  for (let i = 0; i < 20 && room.events.at(-1)?.type !== 'move-played'; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const move = room.events.at(-1);
  assert.equal(move?.type, 'move-played', JSON.stringify(socket.sent.at(-1)));
  return { move: move as Extract<XiangqiEvent, { type: 'move-played' }>, runningSince };
}

test('tenant: a 300 ms reported lag is credited, stored on the event and replayed', async () => {
  const room = timedXiangqiRoom('xq_lag_credit');
  try {
    const { move, runningSince } = await redMoves(room, 300);
    assert.equal(move.lagCreditMs, 300);
    const elapsed = move.at - runningSince;
    assert.ok(elapsed >= THINK_MS);
    assert.equal(room.projection.clock?.remainingMs.red, INITIAL_MS - elapsed + 300);
    assert.equal(room.projection.clock?.lagQuotaMs?.red, 1_000 - 300 + 500);

    const replayed = createTenantRuntimeRoomFromEvents(xiangqiTenant, room.events);
    assert.ok(replayed.ok);
    assert.deepEqual(replayed.room.projection.clock, room.projection.clock);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('tenant: a forged 10 s lag is capped at the per-move limit', async () => {
  const room = timedXiangqiRoom('xq_lag_forged');
  try {
    const { move, runningSince } = await redMoves(room, 10_000);
    assert.equal(move.lagCreditMs, 1_000);
    assert.equal(
      room.projection.clock?.remainingMs.red,
      INITIAL_MS - (move.at - runningSince) + 1_000,
    );
  } finally {
    clearTenantRuntimeTimers(room);
  }
});

test('tenant: a move without a usable lag stores nothing and is charged in full', async () => {
  const room = timedXiangqiRoom('xq_lag_none');
  try {
    const { move, runningSince } = await redMoves(room, 'fast');
    assert.equal('lagCreditMs' in move, false);
    assert.equal(room.projection.clock?.remainingMs.red, INITIAL_MS - (move.at - runningSince));
    assert.equal(room.projection.clock?.lagQuotaMs, undefined);
  } finally {
    clearTenantRuntimeTimers(room);
  }
});
