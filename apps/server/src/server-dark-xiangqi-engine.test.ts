import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { DarkXiangqiRuntimeRoom } from './dark-xiangqi-runtime.js';
import { darkXiangqiTenant } from './dark-xiangqi-tenant.js';
import {
  type DarkXiangqiEngineContext,
  playDarkXiangqiEngineMoveIfReady,
  scheduleDarkXiangqiEngineMove,
} from './server-dark-xiangqi-engine.js';
import type { DarkXiangqiLiveRoom } from './server-ws-dark-xiangqi.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from './variant-tenant/runtime.js';

const darkXiangqiFlag = 'MISTBOARD_DARK_XIANGQI_ENABLED';

test('Dark Xiangqi engine loop fails closed (forfeits) on illegal move output', async () => {
  await withFlag(async () => {
    const previousUrl = process.env.MISTBOARD_INTERNAL_ENGINE_URL;
    const previousToken = process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN;
    const service = createServer(async (req, res) => {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/internal/engine/turn');
      const request = JSON.parse(await readBody(req)) as { gameId: string; sessionId: string };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          protocolVersion: '1',
          gameId: request.gameId,
          sessionId: request.sessionId,
          move: { from: 'i10', to: 'i9' },
        }),
      );
    });
    await listen(service);

    try {
      process.env.MISTBOARD_INTERNAL_ENGINE_URL = `http://127.0.0.1:${serverPort(service)}`;
      process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN = 'test-token';
      const room = pveRoom('red');
      const ctx = engineCtx(room);

      await playDarkXiangqiEngineMoveIfReady(ctx, room);

      const last = room.events.at(-1);
      assert.equal(last?.type, 'seat-forfeited');
      assert.equal(last?.type === 'seat-forfeited' && last.color, 'red');
      assert.equal(room.projection.state.status.type, 'finished');
    } finally {
      restoreEnv('MISTBOARD_INTERNAL_ENGINE_URL', previousUrl);
      restoreEnv('MISTBOARD_INTERNAL_ENGINE_TOKEN', previousToken);
      await close(service);
    }
  });
});

test('Dark Xiangqi engine loop suppresses duplicate dispatch while thinking', async () => {
  await withFlag(async () => {
    const previousUrl = process.env.MISTBOARD_INTERNAL_ENGINE_URL;
    const previousToken = process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN;
    let requestCount = 0;
    let releaseFirst!: () => void;
    const firstReached = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let allowRespond!: () => void;
    const respondGate = new Promise<void>((resolve) => {
      allowRespond = resolve;
    });

    const service = createServer(async (req, res) => {
      requestCount += 1;
      const request = JSON.parse(await readBody(req)) as { gameId: string; sessionId: string };
      if (requestCount === 1) {
        releaseFirst();
        await respondGate;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          protocolVersion: '1',
          gameId: request.gameId,
          sessionId: request.sessionId,
          move: { from: 'b3', to: 'e3' },
        }),
      );
    });
    await listen(service);

    try {
      process.env.MISTBOARD_INTERNAL_ENGINE_URL = `http://127.0.0.1:${serverPort(service)}`;
      process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN = 'test-token';
      const room = pveRoom('red');
      const ctx = engineCtx(room);

      const first = playDarkXiangqiEngineMoveIfReady(ctx, room);
      await firstReached;

      // Simulate a reconnect/reschedule while the engine is still thinking.
      scheduleDarkXiangqiEngineMove(ctx, room);
      assert.equal(room.engineTimer, null, 'must not schedule a timer while a turn is in flight');
      await playDarkXiangqiEngineMoveIfReady(ctx, room);
      assert.equal(requestCount, 1, 'must not dispatch a duplicate engine turn');

      allowRespond();
      await first;

      assert.equal(requestCount, 1);
      assert.equal(room.events.at(-1)?.type, 'move-played');
    } finally {
      restoreEnv('MISTBOARD_INTERNAL_ENGINE_URL', previousUrl);
      restoreEnv('MISTBOARD_INTERNAL_ENGINE_TOKEN', previousToken);
      await close(service);
    }
  });
});

test('Dark Xiangqi engine loop drops a stale response when ply has already advanced', async () => {
  await withFlag(async () => {
    const previousUrl = process.env.MISTBOARD_INTERNAL_ENGINE_URL;
    const previousToken = process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN;
    let firstReached!: () => void;
    const reached = new Promise<void>((resolve) => {
      firstReached = resolve;
    });
    let allowRespond!: () => void;
    const respondGate = new Promise<void>((resolve) => {
      allowRespond = resolve;
    });

    const service = createServer(async (req, res) => {
      const request = JSON.parse(await readBody(req)) as { gameId: string; sessionId: string };
      firstReached();
      await respondGate;
      res.writeHead(200, { 'content-type': 'application/json' });
      // Legal on ply 0 (b3 -> e3), illegal once ply has advanced to 2 after b3e3 + b8e8.
      res.end(
        JSON.stringify({
          protocolVersion: '1',
          gameId: request.gameId,
          sessionId: request.sessionId,
          move: { from: 'b3', to: 'e3' },
        }),
      );
    });
    await listen(service);

    try {
      process.env.MISTBOARD_INTERNAL_ENGINE_URL = `http://127.0.0.1:${serverPort(service)}`;
      process.env.MISTBOARD_INTERNAL_ENGINE_TOKEN = 'test-token';
      const room = pveRoom('red');
      const ctx = engineCtx(room);

      const inFlight = playDarkXiangqiEngineMoveIfReady(ctx, room);
      await reached;

      // Advance two plies (red plays b3->e3, black replies b8->e8): red is to move again at ply 2.
      appendTenantRuntimeEvent(darkXiangqiTenant, room, {
        type: 'move-played',
        at: 10,
        roomId: room.id,
        color: 'red',
        move: { from: 'b3', to: 'e3' },
      });
      appendTenantRuntimeEvent(darkXiangqiTenant, room, {
        type: 'move-played',
        at: 20,
        roomId: room.id,
        color: 'black',
        move: { from: 'b8', to: 'e8' },
      });
      const eventsBefore = room.events.length;

      allowRespond();
      await inFlight;

      assert.equal(room.events.length, eventsBefore, 'stale ply-0 response must be ignored');
      assert.deepEqual(room.projection.state.status, { type: 'playing', turn: 'red' });
    } finally {
      restoreEnv('MISTBOARD_INTERNAL_ENGINE_URL', previousUrl);
      restoreEnv('MISTBOARD_INTERNAL_ENGINE_TOKEN', previousToken);
      await close(service);
    }
  });
});

function pveRoom(engineSeat: 'red' | 'black'): DarkXiangqiLiveRoom {
  const created = createTenantRuntimeRoom(darkXiangqiTenant, 'dxq_engine_test');
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error('room create failed');
  const room = created.room;
  appendTenantRuntimeEvent(darkXiangqiTenant, room, {
    type: 'seat-assigned',
    at: 1,
    roomId: room.id,
    clientId: 'python-fdx-v1.0',
    seat: engineSeat,
  });
  appendTenantRuntimeEvent(darkXiangqiTenant, room, {
    type: 'seat-assigned',
    at: 2,
    roomId: room.id,
    clientId: 'human',
    seat: engineSeat === 'red' ? 'black' : 'red',
  });
  return room as DarkXiangqiLiveRoom;
}

function engineCtx(room: DarkXiangqiRuntimeRoom): DarkXiangqiEngineContext {
  return {
    appendEvent: async (_room, event) => appendTenantRuntimeEvent(darkXiangqiTenant, room, event),
    broadcastEventAppended: () => {},
    now: () => 1_000,
  };
}

async function withFlag(fn: () => Promise<void>): Promise<void> {
  const before = process.env[darkXiangqiFlag];
  process.env[darkXiangqiFlag] = 'true';
  try {
    await fn();
  } finally {
    restoreEnv(darkXiangqiFlag, before);
  }
}

async function readBody(req: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function serverPort(server: Server): number {
  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.notEqual(address, null);
  return (address as AddressInfo).port;
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
