/**
 * A third repetition completed by the side that is not at fault leaves a new
 * xiangqi room playing (rooms stamped 'wxf-v2'), end to end through the real ws
 * adapter and room factory (in-memory, no DB): both seats are told whose move
 * it is, a reload and a rebuilt room read the same game back, and the side at
 * fault loses only when it repeats on its own move.
 */

import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';
import { createStandardXiangqiStateFromSetup, type XiangqiMove } from '@mistboard/game';
import type { WebSocket } from 'ws';
import { tenantExportBinding } from './game-export-tenant.js';
import { xiangqiPostgameForApi } from './routes/xiangqi-games.js';
import { handleXiangqiWebSocketConnection } from './server-ws-xiangqi.js';
import type { XiangqiLiveRoom } from './server-xiangqi-types.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { createTenantRuntimeRoomFromEvents, replayTenantEvents } from './variant-tenant/runtime.js';
import { xiangqiExportUci, xiangqiPgnWriter, xiangqiWxfLabels } from './xiangqi-game-export.js';
import { createXiangqiRoom } from './xiangqi-registration.js';
import type { XiangqiEvent, XiangqiRuntimeRoom } from './xiangqi-runtime.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

process.env.MISTBOARD_XIANGQI_ENABLED = 'true';

const WS_CTX = { defaultRoomRegion: 'test', wsMessageLimit: 1_000, wsMessageWindowMs: 1_000 };

// Stored game xq_483eaf3b. Black's chariot chases the red cannon on i9 and i8;
// Red's last g8g9 brings the position back for the third time.
const CHASE =
  'h1g3 h10g8 b3b5 b8e8 b5g5 h8h6 g5g8 i10i8 g8g9 h6i6 h3i3 i6i3 i1i3 i8i9 g9g8 i9i8 g8g9 i8i9 g9g8 i9i8 g8g9'
    .split(' ')
    .map(token);

function token(text: string): XiangqiMove {
  const [, from, to] = /^([a-i]\d+)([a-i]\d+)$/.exec(text) ?? [];
  return { from, to } as XiangqiMove;
}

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
  async play(move: XiangqiMove): Promise<void> {
    this.handlers.get('message')?.(JSON.stringify({ type: 'move', ...move }));
    await settle();
  }
  /** The newest board state this client was sent. */
  state(): { status: unknown; adjudicationRule?: string; legalMoves: XiangqiMove[] } {
    return this.sent.filter((frame) => frame.state).at(-1)!.state as ReturnType<
      FakeSocket['state']
    >;
  }
}

const hello = (socket: FakeSocket) => socket.sent.find((frame) => frame.type === 'hello')!;

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function connect(
  room: XiangqiLiveRoom,
  clientId: string,
  seatToken?: unknown,
): Promise<FakeSocket> {
  const socket = new FakeSocket();
  const headers = {
    host: 'localhost',
    ...(seatToken ? { 'sec-websocket-protocol': `mistboard-seat.${seatToken}` } : {}),
  };
  await handleXiangqiWebSocketConnection(
    WS_CTX,
    socket as unknown as WebSocket,
    { url: `/?client=${clientId}`, headers } as IncomingMessage,
    room,
  );
  await settle();
  return socket;
}

async function roomAtTheThirdRepetition() {
  const created = await createXiangqiRoom({ initialMs: 600_000, incrementMs: 5_000 }, 'red');
  assert.ok(created.ok);
  const room = created.room;
  const sockets = [await connect(room, 'c-a'), await connect(room, 'c-b')];
  const red = sockets.find((socket) => hello(socket).seat === 'red')!;
  const black = sockets.find((socket) => hello(socket).seat === 'black')!;
  const blackId = black === sockets[0] ? 'c-a' : 'c-b';
  for (const [ply, move] of CHASE.entries()) await (ply % 2 === 0 ? red : black).play(move);
  assert.equal(movesIn(room.events), CHASE.length);
  return { room, red, black, blackId };
}

const movesIn = (events: readonly { type: string }[]) =>
  events.filter((event) => event.type === 'move-played').length;

const BLACK_TO_MOVE = { type: 'playing', turn: 'black' };
const RED_WINS = { type: 'finished', winner: 'red', reason: 'perpetual-chase' };

async function assertReadsBack(room: XiangqiRuntimeRoom, plies: number) {
  const payload = await xiangqiPostgameForApi(room.id, {
    isPersistenceEnabled: () => false,
    getGameSummary: async () => null,
    loadRoomEvents: async () => null,
    getLiveRoom: () => room,
  });
  assert.ok(payload);
  assert.equal(payload.history.truth.length, plies + 1);
  assert.equal(payload.view.adjudicationRule, 'wxf-v2');
  const exported = tenantExportBinding(xiangqiTenant, {
    gameRouteBase: '/xiangqi/game',
    uci: xiangqiExportUci,
    san: (moves, state) =>
      xiangqiWxfLabels(moves, createStandardXiangqiStateFromSetup(state.id, state)),
    writePgn: (moves, state) =>
      xiangqiPgnWriter(moves, 'wxf', createStandardXiangqiStateFromSetup(state.id, state)),
  }).finishedGame(room.events as XiangqiEvent[], room.id);
  assert.equal(exported?.plies.length, plies);
  assert.ok(exported?.plies.every((ply) => ply.san !== null));
}

test('the room plays on, a reload and a rebuilt room agree, and the repeat loses', async () => {
  const { room, red, black, blackId } = await roomAtTheThirdRepetition();
  assert.deepEqual(room.projection.state.status, BLACK_TO_MOVE);
  assert.equal(room.projection.clock?.activeColor, 'black');
  for (const socket of [red, black]) assert.deepEqual(socket.state().status, BLACK_TO_MOVE);

  // Reload: the same client on a new socket gets the live game with its moves.
  const reloaded = await connect(room, blackId, hello(black).seatToken);
  assert.equal(hello(reloaded).seat, 'black');
  assert.deepEqual(reloaded.state().status, BLACK_TO_MOVE);
  assert.equal(reloaded.state().adjudicationRule, 'wxf-v2');
  assert.ok(reloaded.state().legalMoves.length > 1);

  // A server restart rebuilds the room from its events alone.
  const rebuilt = createTenantRuntimeRoomFromEvents(xiangqiTenant, room.events as XiangqiEvent[]);
  assert.ok(rebuilt.ok);
  assert.deepEqual(rebuilt.room.projection.state, room.projection.state);

  await reloaded.play(token('i8i9'));
  assert.deepEqual(room.projection.state.status, RED_WINS);
  assert.deepEqual(red.state().status, RED_WINS);
  assert.deepEqual(
    replayTenantEvents(xiangqiTenant, room.events as XiangqiEvent[]).state.status,
    RED_WINS,
  );
  const summary = buildTenantGameSummary(xiangqiTenant, room);
  assert.equal(summary.termination, 'perpetual-chase');
  await assertReadsBack(room, CHASE.length + 1);
});

test('the side at fault varies and the game goes on to an ordinary end', async () => {
  const { room, red, black } = await roomAtTheThirdRepetition();
  await black.play(token('a10a9'));
  assert.deepEqual(room.projection.state.status, { type: 'playing', turn: 'red' });
  await red.play(token('a1a2'));
  assert.equal(movesIn(room.events), CHASE.length + 2);
  assert.deepEqual(
    replayTenantEvents(xiangqiTenant, room.events as XiangqiEvent[]).state,
    room.projection.state,
  );
});
