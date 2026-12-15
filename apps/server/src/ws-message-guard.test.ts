import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { after, before, test } from 'node:test';
import type { WebSocket } from 'ws';
import { createGomokuRoom, gomokuRooms, gomokuWs } from './gomoku-registration.js';
import { gomokuTenant } from './gomoku-tenant.js';
import { logger, wsCounters } from './obs.js';
import type { Client, Room } from './server-types.js';
import {
  attachClientMessageHandler,
  type WebSocketConnectionContext,
} from './server-ws-connection.js';
import { mintTenantSeatToken } from './variant-tenant/seat-session.js';
import { clearTenantRuntimeTimers } from './variant-tenant/ws.js';
import {
  clientMessageTypeLabel,
  guardClientMessage,
  WS_INTERNAL_ERROR_FRAME,
} from './ws-message-guard.js';

// #1416: a throw inside a WebSocket message handler used to become an
// unhandled rejection (`void handleMessage(...)`), which ends a Node 22
// process and every live game on it. These drive the production listeners and
// show the thrower's socket, another room, and the process all carry on.

class FakeSocket extends EventEmitter {
  sent: Record<string, unknown>[] = [];
  closed?: { code?: number; reason?: string };
  send(payload: string) {
    this.sent.push(JSON.parse(payload));
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
}

const gomokuFlag = process.env.MISTBOARD_GOMOKU_ENABLED;
before(() => {
  process.env.MISTBOARD_GOMOKU_ENABLED = 'true';
});
after(() => {
  if (gomokuFlag === undefined) delete process.env.MISTBOARD_GOMOKU_ENABLED;
  else process.env.MISTBOARD_GOMOKU_ENABLED = gomokuFlag;
  gomokuRooms.clear();
});

function watchUnhandledRejections(): { rejections: unknown[]; stop: () => void } {
  const rejections: unknown[] = [];
  const listener = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', listener);
  return { rejections, stop: () => process.off('unhandledRejection', listener) };
}

// Past the handler's own microtasks and the turn Node reports rejections on.
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test('chess stack: a throwing handler answers a generic error and nobody else notices', async (t) => {
  const watch = watchUnhandledRejections();
  t.after(watch.stop);
  const sent = new Map<string, Record<string, unknown>[]>();
  const ctx = {
    defaultRoomRegion: 'test',
    wsMessageLimit: 100,
    wsMessageWindowMs: 1_000,
    send: (client: Client, payload: unknown) => {
      const list = sent.get(client.id) ?? [];
      list.push(payload as Record<string, unknown>);
      sent.set(client.id, list);
    },
    handleResign: async () => {
      throw new Error('resign handler exploded');
    },
  } as unknown as WebSocketConnectionContext;
  const join = (roomId: string, clientId: string) => {
    const socket = new FakeSocket();
    const room = { id: roomId } as Room;
    const client = { id: clientId, messageTimestamps: [] as number[] } as unknown as Client;
    attachClientMessageHandler(ctx, socket as unknown as WebSocket, room, client);
    return socket;
  };
  const thrower = join('room-a', 'client-a-0001');
  const bystander = join('room-b', 'client-b-0001');

  thrower.emit('message', Buffer.from(JSON.stringify({ type: 'resign' })));
  await settle();

  assert.deepEqual(watch.rejections, [], 'no unhandled rejection reached the process');
  assert.deepEqual(sent.get('client-a-0001'), [{ type: 'error', reason: 'internal_error' }]);
  assert.equal(thrower.closed, undefined, 'the thrower keeps its socket');

  bystander.emit('message', Buffer.from(JSON.stringify({ type: 'ping', at: 1 })));
  thrower.emit('message', Buffer.from(JSON.stringify({ type: 'ping', at: 2 })));
  await settle();
  assert.equal(sent.get('client-b-0001')?.[0]?.type, 'pong', 'another room is still served');
  assert.equal(sent.get('client-a-0001')?.[1]?.type, 'pong', 'the thrower is still served');
});

test('variant tenant: a throwing handler answers a generic error and nobody else notices', async (t) => {
  const watch = watchUnhandledRejections();
  t.after(watch.stop);
  const ctx = { wsMessageLimit: 100, wsMessageWindowMs: 1_000 };
  const seated = async (seat: 'black' | 'white') => {
    const created = await createGomokuRoom();
    assert.ok(created.ok);
    const live = created.room as Parameters<typeof gomokuWs.handleConnection>[3];
    t.after(() => clearTenantRuntimeTimers(live));
    const { rawToken } = mintTenantSeatToken(live, seat, {
      userId: null,
      userHandle: null,
      userDisplayName: null,
    });
    const socket = new FakeSocket();
    await gomokuWs.handleConnection(
      ctx,
      socket as unknown as WebSocket,
      {
        url: `/?client=${seat}-player-0001`,
        headers: { host: 'localhost', 'sec-websocket-protocol': `mistboard-seat.${rawToken}` },
      } as IncomingMessage,
      live,
    );
    assert.equal(socket.sent[0]?.seat, seat);
    return socket;
  };
  const thrower = await seated('black');
  const bystander = await seated('white');
  t.mock.method(gomokuTenant.rules, 'moveFromMessage', () => {
    throw new Error('move parser exploded');
  });

  const before = thrower.sent.length;
  thrower.emit('message', Buffer.from(JSON.stringify({ type: 'move', to: 'h8' })));
  await settle();

  assert.deepEqual(watch.rejections, [], 'no unhandled rejection reached the process');
  assert.deepEqual(thrower.sent.slice(before), [{ type: 'error', reason: 'internal_error' }]);
  assert.equal(thrower.closed, undefined, 'the thrower keeps its socket');

  bystander.emit('message', Buffer.from(JSON.stringify({ type: 'ping', at: 1 })));
  thrower.emit('message', Buffer.from(JSON.stringify({ type: 'ping', at: 2 })));
  await settle();
  assert.equal(bystander.sent.at(-1)?.type, 'pong', 'another room is still served');
  assert.equal(thrower.sent.at(-1)?.type, 'pong', 'the thrower is still served');
});

test('the failure log names room, client and message type, never the frame', async (t) => {
  const logged: unknown[] = [];
  t.mock.method(logger, 'error', (fields: unknown) => {
    logged.push(fields);
  });
  const before = wsCounters.totalHandlerFailures;
  const raw = JSON.stringify({ type: 'move', from: 'e2', to: 'e4', hidden: 'secret-deal' });
  const errors: unknown[] = [];
  await guardClientMessage(
    { runtime: 'chess', roomId: 'room-a', clientId: 'client-a-0001', raw },
    async () => {
      throw new Error('boom');
    },
    () => errors.push(WS_INTERNAL_ERROR_FRAME),
  );
  assert.equal(wsCounters.totalHandlerFailures, before + 1);
  assert.equal(errors.length, 1);
  assert.equal(logged.length, 1);
  const fields = logged[0] as Record<string, unknown>;
  assert.equal(fields.kind, 'ws_message_handler_failure');
  assert.equal(fields.room_id, 'room-a');
  assert.equal(fields.client_id, 'client-a-0001');
  assert.equal(fields.message_type, 'move');
  const text = JSON.stringify(fields);
  assert.ok(!text.includes('secret-deal'));
  assert.ok(!text.includes('e4'));
});

test('a send that throws after a handler failure stays inside the guard', async (t) => {
  t.mock.method(logger, 'error', () => {});
  await guardClientMessage(
    { runtime: 'chess', roomId: 'room-a', clientId: 'client-a-0001', raw: '{}' },
    async () => {
      throw new Error('boom');
    },
    () => {
      throw new Error('socket gone');
    },
  );
});

test('message type labels come from the fixed vocabulary', () => {
  assert.equal(clientMessageTypeLabel(JSON.stringify({ type: 'resign' })), 'resign');
  assert.equal(clientMessageTypeLabel(JSON.stringify({ type: 'e2e4 secret' })), 'unknown');
  assert.equal(clientMessageTypeLabel('not json'), 'unknown');
});
