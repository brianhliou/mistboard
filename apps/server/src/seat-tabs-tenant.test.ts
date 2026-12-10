import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test, { type TestContext } from 'node:test';
import {
  createFFQBanqiDeal,
  FFQ_BANQI_SPEC_ID,
  type FFQBanqiState,
  getFFQBanqiLegalMoves,
} from '@mistboard/game';
import type { WebSocket } from 'ws';
import { ffqBanqiTenant } from './ffq-banqi-tenant.js';
import { tenantConnectedSeats } from './variant-tenant/lifecycle.js';
import { createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';
import { clearTenantRuntimeTimers, createTenantWsRuntime } from './variant-tenant/ws.js';

// Every tab of one browser shares the per-room client id, so they all stay
// live on the seat. A different id on the same seat (another device, reached
// by the seat token or the account) still takes the seat over with 4000, and
// the older screen's "Play here" reconnects with its own id to take it back.
// FFQ banqi is the fixture because it hides face-down pieces: an extra tab
// must get the seat's own view and nothing more.

const ws = createTenantWsRuntime(ffqBanqiTenant);
type LiveRoom = Parameters<typeof ws.handleConnection>[3];
const CTX = { defaultRoomRegion: 'test', wsMessageLimit: 1000, wsMessageWindowMs: 1000 };

class FakeSocket {
  sent: Record<string, unknown>[] = [];
  closes: { code?: number; reason?: string }[] = [];
  readyState = 1;
  private handlers = new Map<string, (arg: unknown) => void>();
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
  }
  on(event: string, cb: (arg: unknown) => void): this {
    this.handlers.set(event, cb);
    return this;
  }
  async receive(message: unknown): Promise<void> {
    this.handlers.get('message')?.(JSON.stringify(message));
    await settle();
  }
  // The browser went away: what ws does when the peer closes.
  disconnect(): void {
    this.readyState = 3;
    this.handlers.get('close')?.(1001);
  }
  asWebSocket(): WebSocket {
    return this as unknown as WebSocket;
  }
}

async function settle(): Promise<void> {
  for (let n = 0; n < 10; n++) await new Promise((resolve) => setImmediate(resolve));
}

function request(id: string, token?: string): IncomingMessage {
  return {
    url: `/?client=${id}`,
    headers: {
      host: 'localhost',
      ...(token ? { 'sec-websocket-protocol': `mistboard-seat.${token}` } : {}),
    },
  } as IncomingMessage;
}

function roomFor(t: TestContext): LiveRoom {
  const hydrated = createTenantRuntimeRoomFromEvents(ffqBanqiTenant, [
    {
      type: 'room-created',
      at: Date.now(),
      roomId: 'ffq_tabs',
      gameSpecId: FFQ_BANQI_SPEC_ID,
      setup: { deal: createFFQBanqiDeal(801) },
    },
  ]);
  assert.ok(hydrated.ok);
  const room = hydrated.room as LiveRoom;
  t.after(() => clearTenantRuntimeTimers(room));
  return room;
}

async function join(room: LiveRoom, id: string, token?: string): Promise<FakeSocket> {
  const socket = new FakeSocket();
  await ws.handleConnection(CTX, socket.asWebSocket(), request(id, token), room);
  return socket;
}

function hello(socket: FakeSocket) {
  const frame = socket.sent.find((frame) => frame.type === 'hello');
  assert.ok(frame);
  return frame;
}

function tokenOf(socket: FakeSocket): string {
  const token = hello(socket).seatToken;
  assert.equal(typeof token, 'string');
  return token as string;
}

function lastConnectedSeats(socket: FakeSocket): Record<string, boolean> | undefined {
  const frame = [...socket.sent].reverse().find((f) => f.connectedSeats !== undefined);
  return frame?.connectedSeats as Record<string, boolean> | undefined;
}

function flipMove(room: LiveRoom) {
  const move = getFFQBanqiLegalMoves(room.projection.state).find((m) => m.from === m.to);
  assert.ok(move, 'a flip is available');
  return { type: 'move', ...move };
}

function assertNoHiddenLeak(socket: FakeSocket, label: string): void {
  const wire = JSON.stringify(socket.sent);
  assert.ok(!wire.includes('"setup"'), `${label}: no setup`);
  assert.ok(!wire.includes('"deal"'), `${label}: no deal`);
  for (const frame of socket.sent) {
    const state = frame.state as FFQBanqiState | undefined;
    if (!state) continue;
    for (const piece of state.board)
      if (piece?.faceDown) assert.deepEqual(piece, { faceDown: true }, `${label}: masked`);
  }
}

test('two tabs of one browser both stay open on the seat and both can move', async (t) => {
  const room = roomFor(t);
  const redTab1 = await join(room, 'client-red');
  assert.equal(hello(redTab1).seat, 'red');
  const black = await join(room, 'client-black');
  const watcher = await join(room, 'watcher');
  assert.equal(hello(watcher).seat, 'spectator');

  const redTab2 = await join(room, 'client-red', tokenOf(redTab1));
  assert.equal(hello(redTab2).seat, 'red');
  assert.deepEqual(redTab1.closes, [], 'the first tab is not displaced');
  assert.deepEqual(redTab2.closes, []);
  assert.equal([...room.clients].filter((client) => client.displaced).length, 0);
  const tab1Before = redTab1.sent.length;

  await redTab2.receive(flipMove(room));
  assert.equal(room.projection.state.ply, 1, 'the second tab moved');
  await black.receive(flipMove(room));
  assert.equal(room.projection.state.ply, 2);
  await redTab1.receive(flipMove(room));
  assert.equal(room.projection.state.ply, 3, 'the first tab moved too');
  assert.deepEqual(redTab1.closes, []);
  assert.deepEqual(redTab2.closes, []);

  // Both tabs got the same move frames since the second joined: the seat's view.
  // serverAt is stamped per send, so two tabs can differ by a millisecond.
  const moves = (socket: FakeSocket, from: number) =>
    socket.sent
      .slice(from)
      .filter((frame) => frame.type === 'event-appended')
      .map(({ serverAt: _serverAt, ...frame }) => frame);
  assert.equal(moves(redTab2, 0).length, 3);
  assert.deepEqual(moves(redTab1, tab1Before), moves(redTab2, 0));
  // The extra tab and the spectator carry no hidden identities.
  assertNoHiddenLeak(redTab2, 'second red tab');
  assertNoHiddenLeak(watcher, 'spectator');
});

test('closing one tab keeps the seat connected and arms no abandonment timer', async (t) => {
  const room = roomFor(t);
  const redTab1 = await join(room, 'client-red');
  const redTab2 = await join(room, 'client-red', tokenOf(redTab1));
  assert.equal(room.abortDeadline, null, 'a seated player is waiting: no join window');

  redTab2.disconnect();
  await settle();
  assert.equal(room.clients.size, 1);
  assert.equal(tenantConnectedSeats(ffqBanqiTenant, room.clients).red, true);
  assert.equal(room.abortDeadline, null, 'still connected: no abandonment window');
  assert.equal(room.forfeitTimer, null);
  assert.equal(lastConnectedSeats(redTab1)?.red, true, 'the open tab still shows red connected');

  // The last tab leaving is what arms the window.
  redTab1.disconnect();
  await settle();
  assert.equal(room.clients.size, 0);
  assert.notEqual(room.abortDeadline, null, 'nobody left: the join window arms');
});

test('another device takes the seat from every tab; Play here takes it back', async (t) => {
  const room = roomFor(t);
  const redTab1 = await join(room, 'client-red');
  const token = tokenOf(redTab1);
  const black = await join(room, 'client-black');
  const redTab2 = await join(room, 'client-red', token);

  const phone = await join(room, 'client-phone', token);
  assert.equal(hello(phone).seat, 'red');
  const takeover = { code: 4000, reason: 'duplicate session' };
  assert.deepEqual(redTab1.closes, [takeover], 'the first tab hands the seat over');
  assert.deepEqual(redTab2.closes, [takeover], 'the second tab hands the seat over');
  redTab1.disconnect();
  redTab2.disconnect();
  await phone.receive(flipMove(room));
  assert.equal(room.projection.state.ply, 1, 'the phone holds the seat');
  await black.receive(flipMove(room));

  // "Play here" on the old screen: a fresh socket with its own id and token.
  const reclaimed = await join(room, 'client-red', token);
  assert.equal(hello(reclaimed).seat, 'red');
  assert.deepEqual(phone.closes, [takeover], 'the phone is displaced in turn');
  phone.disconnect();
  const before = room.projection.state.ply;
  await reclaimed.receive(flipMove(room));
  assert.equal(room.projection.state.ply, before + 1, 'the reclaimed screen moves');
});

test('a socket that closed during the join is never counted as seated', async (t) => {
  const room = roomFor(t);
  const socket = new FakeSocket();
  socket.readyState = 3;
  await ws.handleConnection(CTX, socket.asWebSocket(), request('client-gone'), room);
  assert.equal(room.clients.size, 0);
  assert.equal(tenantConnectedSeats(ffqBanqiTenant, room.clients).red, false);
});
