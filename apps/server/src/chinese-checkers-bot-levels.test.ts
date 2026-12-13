// Chinese checkers bot levels (#1232). Level 8 is reserved for a future network
// bot (decided 2026-12-03; today it is the same search as level 7): a new game
// against it is refused, while a game already recorded against it still loads,
// names its bot and replays.
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, test } from 'node:test';
import {
  chineseCheckersRooms,
  createChineseCheckersRoom,
} from './chinese-checkers-registration.js';
import {
  type ChineseCheckersEvent,
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
} from './chinese-checkers-tenant.js';
import type { HttpApiContext } from './routes/lib.js';
import { tryHandle } from './routes/rooms.js';
import './variant-tenant/register-tenants.js';
import { variantTenantForSpecId } from './variant-tenant/registry.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoom,
  replayTenantEvents,
} from './variant-tenant/runtime.js';

const FLAG = 'MISTBOARD_CHINESE_CHECKERS_ENABLED';
const originalFlag = process.env[FLAG];

afterEach(() => {
  const registration = variantTenantForSpecId('chinese-checkers')!;
  for (const room of chineseCheckersRooms.values()) registration.clearRuntimeTimers(room as never);
  chineseCheckersRooms.clear();
  if (originalFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = originalFlag;
});

async function post(body: Record<string, unknown>) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  request.method = 'POST';
  request.headers = {};
  let status = 0;
  let payload = '';
  const response = {
    writeHead(code: number) {
      status = code;
    },
    end(text: string) {
      payload = text;
    },
  } as unknown as ServerResponse;
  const handled = await tryHandle(
    {
      databaseRequired: false,
      refusesCreate: () => false,
      drainDeadlineMs: () => null,
    } as unknown as HttpApiContext,
    request,
    response,
    '/api/rooms',
  );
  assert.equal(handled, true);
  return { status, data: JSON.parse(payload) as Record<string, unknown> };
}

const botGame = (engineId: string) =>
  post({ gameSpecId: 'chinese-checkers', mode: 'pve', preferredColor: 'red', engineId });

test('a new bot game is refused at level 8 and opened at level 7', async () => {
  process.env[FLAG] = 'true';
  assert.deepEqual(await botGame('chinese-checkers-level-8'), {
    status: 400,
    data: { error: 'invalid_engine' },
  });
  const level7 = await botGame('chinese-checkers-level-7');
  assert.equal(level7.status, 201, JSON.stringify(level7.data));
  assert.equal(level7.data.mode, 'pve');
  const room = chineseCheckersRooms.get(String(level7.data.roomId));
  assert.ok(room, 'the level 7 room is live');
  assert.ok(
    room.events.some(
      (event) => event.type === 'seat-assigned' && event.clientId === 'chinese-checkers-level-7',
    ),
    'the bot holds a seat at level 7',
  );
});

test('the room factory refuses a level 8 bot seat', async () => {
  process.env[FLAG] = 'true';
  await assert.rejects(
    createChineseCheckersRoom(undefined, 'red', {
      engineId: 'chinese-checkers-level-8',
      seat: 'blue',
    }),
    /invalid engine seat/,
  );
});

test('a game recorded against level 8 still names its bot and replays', () => {
  const created = createTenantRuntimeRoom(chineseCheckersTenant, 'ccp_level8_recorded');
  assert.ok(created.ok);
  const room = created.room as ChineseCheckersRuntimeRoom;
  for (const seat of chineseCheckersTenant.colors)
    appendTenantRuntimeEvent(chineseCheckersTenant, room, {
      type: 'seat-assigned',
      at: Date.now(),
      roomId: room.id,
      seat,
      clientId: seat === 'blue' ? 'chinese-checkers-level-8' : 'human-player',
    });
  const registration = variantTenantForSpecId('chinese-checkers')!;
  assert.equal(registration.isEngineClientId?.('chinese-checkers-level-8'), true);
  assert.equal(registration.engineDisplayName?.('chinese-checkers-level-8'), 'Misty Level 8');
  assert.equal(
    chineseCheckersTenant.engine!.displayName('chinese-checkers-level-8'),
    'Misty Level 8',
  );
  assert.match(
    chineseCheckersTenant.engine?.engineVersion?.('chinese-checkers-level-8') ?? '',
    /^cc-[a-z-]+@/,
  );
  const { state } = replayTenantEvents(
    chineseCheckersTenant,
    room.events as readonly ChineseCheckersEvent[],
  );
  assert.deepEqual(state.status, { type: 'playing', turn: 'red' });
  assert.equal(registration.replays!(room.events, room.id), true);
});
