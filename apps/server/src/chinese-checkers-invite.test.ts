// Chinese checkers between two people (#1232): the creator opens an invite room
// over POST /api/rooms (mode 'pvp'), sends its URL, and the friend who opens it
// takes the second seat. The game is casual and real-time, and its log replays
// to the board both seats saw. With the flag off neither door opens: the create
// route answers 404 (game-spec-request-gate.test.ts) and a socket for the room,
// live or persisted, is refused before the room is read.
//
// Planted failures: the recorded move list must equal the log's moves in order,
// so a dropped or reordered move fails; the replay must equal the live board,
// so a log that cannot rebuild it fails; and the flag-off cases each assert the
// room was never hydrated, so a gate checked after the read fails.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  type ChineseCheckersMove,
  chineseCheckersKernelState,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import type { WebSocket } from 'ws';
import {
  chineseCheckersRooms,
  createChineseCheckersRoom,
} from './chinese-checkers-registration.js';
import {
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
} from './chinese-checkers-tenant.js';
import { resolveWebSocketLiveRuntime } from './server-ws-connection.js';
import './variant-tenant/register-tenants.js';
import { variantTenantForSpecId } from './variant-tenant/registry.js';
import { replayTenantEvents, tenantRoomOffersRematch } from './variant-tenant/runtime.js';

const FLAG = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
const originalFlag = process.env[FLAG];
const TC = { initialMs: 300_000, incrementMs: 5_000 };
const WS_CTX = { defaultRoomRegion: 'test', wsMessageLimit: 1_000, wsMessageWindowMs: 1_000 };

afterEach(() => {
  const registration = variantTenantForSpecId('chinese-checkers')!;
  for (const room of chineseCheckersRooms.values()) registration.clearRuntimeTimers(room as never);
  chineseCheckersRooms.clear();
  if (originalFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = originalFlag;
});

class FakeSocket {
  sent: Record<string, unknown>[] = [];
  private handlers = new Map<string, (arg: unknown) => void>();
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {}
  on(event: string, cb: (arg: unknown) => void): this {
    this.handlers.set(event, cb);
    return this;
  }
  receive(message: unknown): void {
    this.handlers.get('message')?.(JSON.stringify(message));
  }
  ofType(type: string): Record<string, unknown>[] {
    return this.sent.filter((payload) => payload.type === type);
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** A visitor opening the room URL: a fresh browser, no seat token, no account. */
async function openLink(room: ChineseCheckersRuntimeRoom, clientId: string) {
  const registration = variantTenantForSpecId('chinese-checkers')!;
  const socket = new FakeSocket();
  await registration.attachWebSocket(
    WS_CTX,
    socket as unknown as WebSocket,
    { url: `/?room=${room.id}&client=${clientId}`, headers: { host: 'localhost' } } as never,
    room as never,
  );
  await settle();
  const hello = socket.ofType('hello')[0];
  assert.ok(hello, `${clientId} got a hello`);
  return { socket, seat: hello.seat as string };
}

const PLIES = 6;

test('two people join by link, play a recorded game to a finish, and the log replays it', async () => {
  process.env[FLAG] = 'true';
  const created = await createChineseCheckersRoom(TC, 'random');
  assert.ok(created.ok);
  const room = chineseCheckersRooms.get(created.room.id);
  assert.ok(room, 'the invite room is live');
  assert.equal(room.rated, false, 'a game between people is casual');
  assert.equal(
    room.events.some((event) => event.type === 'seat-assigned'),
    false,
    'nobody holds a seat until the link is opened',
  );

  const host = await openLink(room, 'host-browser');
  const friend = await openLink(room, 'friend-browser');
  assert.deepEqual(new Set([host.seat, friend.seat]), new Set(['red', 'blue']));
  const late = await openLink(room, 'third-browser');
  assert.equal(late.seat, 'spectator', 'a third visitor watches, both seats are taken');
  const bySeat = { [host.seat]: host, [friend.seat]: friend } as Record<
    'red' | 'blue',
    typeof host
  >;

  // Each side plays its first legal move in hole order, recorded as sent.
  const recorded: ChineseCheckersMove[] = [];
  for (let ply = 0; ply < PLIES; ply += 1) {
    const mover = ply % 2 === 0 ? 'red' : 'blue';
    const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
    assert.ok(move, `ply ${ply} has a legal move`);
    recorded.push(move);
    bySeat[mover].socket.receive({ type: 'move', from: move.from, to: move.to });
    await settle();
  }
  assert.equal(room.projection.state.status.type, 'playing');
  bySeat.blue.socket.receive({ type: 'resign' });
  await settle();

  // Widened: TypeScript keeps the 'playing' narrowing above across the await.
  const status: { type: string; winner?: unknown; reason?: unknown } = room.projection.state.status;
  assert.deepEqual(
    { type: status.type, winner: status.winner, reason: status.reason },
    { type: 'finished', winner: 'red', reason: 'resignation' },
  );

  const played = room.events.flatMap((event) =>
    event.type === 'move-played' ? [{ color: event.color, move: event.move }] : [],
  );
  assert.deepEqual(
    played,
    recorded.map((move, ply) => ({ color: ply % 2 === 0 ? 'red' : 'blue', move })),
  );
  // Both people, and the visitor watching, were sent every move as it was played.
  for (const seat of [host, friend, late])
    assert.deepEqual(
      seat.socket
        .ofType('event-appended')
        .map((payload) => payload.event as { type: string; move?: ChineseCheckersMove })
        .filter((event) => event.type === 'move-played')
        .map((event) => event.move),
      recorded,
    );

  const registration = variantTenantForSpecId('chinese-checkers')!;
  assert.equal(registration.replays?.(room.events, room.id), true, 'the log is replayable');
  const replayed = replayTenantEvents(chineseCheckersTenant, room.events);
  assert.deepEqual(replayed.state.board, room.projection.state.board, 'replay matches the board');
  assert.deepEqual(replayed.state.status, room.projection.state.status);
  const exported = registration.export?.finishedGame(room.events, room.id);
  assert.ok(exported, 'a finished game between people exports');

  // Rematch between the two people: offered, as on Gomoku, through a fresh
  // casual room from the lobby factory.
  assert.equal(tenantRoomOffersRematch(chineseCheckersTenant, room), true);
});

// The third browser on the link watches: it is sent the whole board, the
// clocks and both seats, and nothing it sends plays. Planted failures: its own
// move must not reach the log, and its rematch offer after the finish must not
// register as either player's.
test('a third browser watches the full board and clocks, and cannot move or offer a rematch', async () => {
  process.env[FLAG] = 'true';
  const created = await createChineseCheckersRoom(TC, 'random');
  assert.ok(created.ok);
  const room = chineseCheckersRooms.get(created.room.id)!;
  const host = await openLink(room, 'host-browser');
  const friend = await openLink(room, 'friend-browser');
  const bySeat = { [host.seat]: host, [friend.seat]: friend } as Record<
    'red' | 'blue',
    typeof host
  >;
  for (let ply = 0; ply < 2; ply += 1) {
    const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
    bySeat[ply % 2 === 0 ? 'red' : 'blue'].socket.receive({
      type: 'move',
      from: move!.from,
      to: move!.to,
    });
    await settle();
  }

  const watcher = await openLink(room, 'third-browser');
  assert.equal(watcher.seat, 'spectator');
  const hello = watcher.socket.ofType('hello')[0]!;
  const view = hello.state as { board: unknown[]; legalMoves: unknown[]; ply: number };
  assert.deepEqual(view.board, room.projection.state.board, 'every marble of both sides');
  assert.equal(view.ply, 2);
  assert.deepEqual(view.legalMoves, [], 'a spectator is offered no move');
  assert.deepEqual(hello.timeControl, TC);
  assert.ok(hello.clock, 'the clocks ride the hello');
  const seats = hello.seats as Record<string, unknown>;
  assert.ok(seats.red && seats.blue, 'both seats are named as taken');

  // Red to move; the watcher tries Red's legal move, and the log does not move.
  const before = room.events.length;
  const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state));
  watcher.socket.receive({ type: 'move', from: move!.from, to: move!.to });
  watcher.socket.receive({ type: 'resign' });
  await settle();
  assert.equal(
    room.events.slice(before).some((event) => event.type === 'move-played'),
    false,
    "a spectator's move is not played",
  );
  assert.equal(room.projection.state.status.type, 'playing', "a spectator's resign ends nothing");

  bySeat.blue.socket.receive({ type: 'resign' });
  await settle();
  assert.equal(room.projection.state.status.type, 'finished');
  const offered = (socket: FakeSocket) =>
    socket
      .ofType('rematch:state')
      .some((payload) => Object.values(payload.offers as Record<string, boolean>).some(Boolean));
  watcher.socket.receive({ type: 'rematch:offer' });
  await settle();
  assert.equal(offered(host.socket) || offered(friend.socket), false, 'nobody has offered');
  assert.deepEqual(
    Object.keys((room as unknown as { rematch: { offers: object } }).rematch.offers),
    [],
    "a spectator's rematch offer is nobody's",
  );
  // The same channel carries a player's offer, so the check above is not vacuous.
  host.socket.receive({ type: 'rematch:offer' });
  await settle();
  assert.equal(offered(friend.socket), true, "a player's offer reaches the other player");
});

test('flag off: a link to a live or persisted invite room is refused before the room is read', async () => {
  process.env[FLAG] = 'true';
  const created = await createChineseCheckersRoom(TC, 'random');
  assert.ok(created.ok);
  const live = created.room;
  process.env[FLAG] = 'false';

  const registration = variantTenantForSpecId('chinese-checkers')!;
  const refused = { kind: 'variant-tenant-unavailable', reason: 'game spec disabled' };
  assert.deepEqual(await resolveWebSocketLiveRuntime([registration], live.id), refused);

  let hydrations = 0;
  const persisted = {
    ...registration,
    rooms: new Map(),
    getOrLoadRoom: async () => {
      hydrations += 1;
      return live as never;
    },
  };
  assert.deepEqual(await resolveWebSocketLiveRuntime([persisted], live.id), refused);
  assert.equal(hydrations, 0, 'a refused link never loads the room');

  // And no new invite room opens behind the flag.
  assert.deepEqual(await createChineseCheckersRoom(TC, 'random'), {
    ok: false,
    error: 'chinese_checkers_disabled',
  });

  // Planted: with the flag back on, the same link resolves to the room.
  process.env[FLAG] = 'true';
  const admitted = await resolveWebSocketLiveRuntime([registration], live.id);
  assert.equal(admitted.kind, 'variant-tenant');
});
