/**
 * A bot is on move right after a third repetition that a 'wxf-v2' room plays
 * past. An engine that took the third occurrence as the end of the game would
 * answer no move, and two such answers make the bot resign, so the real engines
 * are asked too whenever their binaries are on this machine.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import type { XiangqiMove } from '@mistboard/game';
import {
  playXiangqiEngineMoveIfReady,
  type XiangqiEngineMoveProvider,
} from './server-xiangqi-engine.js';
import { clearTenantRuntimeTimers } from './variant-tenant/lifecycle.js';
import './variant-tenant/register-tenants.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from './variant-tenant/runtime.js';
import { xiangqiFsfPath } from './xiangqi-fsf-engine.js';
import { pikafishXiangqiNetPath, pikafishXiangqiPath } from './xiangqi-pikafish-paths.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

process.env.MISTBOARD_XIANGQI_ENABLED = 'true';

// Stored game xq_483eaf3b: Black's chariot chases the red cannon, and Red's last
// move brings the position back for the third time. Black repeats with i8i9.
const CHASE =
  'h1g3 h10g8 b3b5 b8e8 b5g5 h8h6 g5g8 i10i8 g8g9 h6i6 h3i3 i6i3 i1i3 i8i9 g9g8 i9i8 g8g9 i8i9 g9g8 i9i8 g8g9'.split(
    ' ',
  );

function token(text: string): XiangqiMove {
  const [, from, to] = /^([a-i]\d+)([a-i]\d+)$/.exec(text) ?? [];
  return { from, to } as XiangqiMove;
}

/** The bot is Black, the side at fault, and Red has just completed the third repetition. */
function botAfterTheThirdRepetition(engineId: string) {
  const start = Date.now() - 60_000;
  const roomId = 'xq_repetition_bot';
  const created = createTenantRuntimeRoom(xiangqiTenant, roomId, {
    now: start,
    timeControl: { initialMs: 600_000, incrementMs: 5_000 },
  });
  if (!created.ok) throw new Error(created.error);
  const room = created.room;
  for (const [seat, clientId] of [
    ['red', 'human-client'],
    ['black', engineId],
  ] as const) {
    appendTenantRuntimeEvent(xiangqiTenant, room, {
      type: 'seat-assigned',
      at: start,
      roomId,
      clientId,
      seat,
    });
  }
  for (const [ply, text] of CHASE.entries()) {
    appendTenantRuntimeEvent(xiangqiTenant, room, {
      type: 'move-played',
      at: start + (ply + 1) * 100,
      roomId,
      color: ply % 2 === 0 ? 'red' : 'black',
      move: token(text),
    });
  }
  assert.deepEqual(room.projection.state.status, { type: 'playing', turn: 'black' });
  return Object.assign(room, { clients: new Set() });
}

async function botPlays(engineId: string, provider?: XiangqiEngineMoveProvider) {
  const room = botAfterTheThirdRepetition(engineId);
  const appended: { type: string; move?: XiangqiMove }[] = [];
  const ctx = {
    appendEvent: async (target: unknown, event: { type: string }) => {
      appended.push(event);
      return appendTenantRuntimeEvent(xiangqiTenant, target as never, event as never);
    },
    broadcastEventAppended: () => {},
  };
  try {
    await playXiangqiEngineMoveIfReady(ctx as never, room as never, provider);
  } finally {
    clearTenantRuntimeTimers(room as never);
  }
  assert.deepEqual(
    appended.map((event) => event.type),
    ['move-played'],
  );
  assert.deepEqual(room.projection.state.status, { type: 'playing', turn: 'red' });
  return appended[0]!.move!;
}

test('the bot is asked with the whole game and plays its move', async () => {
  let asked: string[] = [];
  const move = await botPlays('fairy-stockfish-xiangqi-level-4', async (_engineId, history) => {
    asked = history;
    return { best: 'a9a8', cp: 60, mate: null, depth: 1 };
  });
  assert.equal(asked.length, CHASE.length);
  assert.deepEqual(move, { from: 'a10', to: 'a9' });
});

test('an engine that asks to repeat the chase is overruled', async () => {
  const move = await botPlays('fairy-stockfish-xiangqi-level-4', async () => ({
    best: 'i7i8',
    cp: 60,
    mate: null,
    depth: 1,
  }));
  assert.notDeepEqual(move, { from: 'i8', to: 'i9' });
});

function missing(resolvePaths: () => string[]): string | false {
  try {
    return resolvePaths().every((path) => existsSync(path)) ? false : 'engine files not found';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test('the real Pikafish moves on', {
  skip: missing(() => {
    const bin = pikafishXiangqiPath();
    return [bin, pikafishXiangqiNetPath(bin)];
  }),
}, async () => {
  await botPlays('pikafish-xiangqi-level-5');
});

test('the real Fairy-Stockfish moves on', { skip: missing(() => [xiangqiFsfPath()]) }, async () => {
  await botPlays('fairy-stockfish-xiangqi-level-4');
});
