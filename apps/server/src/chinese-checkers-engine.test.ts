import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  applyChineseCheckersRoomMove,
  type ChineseCheckersMove,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { chineseCheckersBotSearchWorker } from './chinese-checkers-bot-worker.js';
import {
  type ChineseCheckersEngineContext,
  playChineseCheckersEngineMoveIfReady,
  workerMoveProvider,
} from './chinese-checkers-engine.js';
import {
  type ChineseCheckersRuntimeRoom,
  chineseCheckersMoveFromMessage,
  chineseCheckersTenant,
} from './chinese-checkers-tenant.js';
import { ENGINE_FAILURE_ABORTED_REASON } from './engine-failure-abort.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { appendTenantRuntimeEvent, createTenantRuntimeRoom } from './variant-tenant/runtime.js';
import { clearTenantRuntimeTimers } from './variant-tenant/ws.js';

const rooms: ChineseCheckersRuntimeRoom[] = [];
afterEach(() => {
  for (const room of rooms.splice(0))
    clearTenantRuntimeTimers(room as Parameters<typeof clearTenantRuntimeTimers>[0]);
});

function fixture(botSeat: ChineseCheckersSide = 'red', level = 1) {
  const created = createTenantRuntimeRoom(chineseCheckersTenant, `ccp_test_${rooms.length}`);
  assert.ok(created.ok);
  const room = created.room as ChineseCheckersRuntimeRoom;
  rooms.push(room);
  for (const seat of chineseCheckersTenant.colors)
    appendTenantRuntimeEvent(chineseCheckersTenant, room, {
      type: 'seat-assigned',
      at: Date.now(),
      roomId: room.id,
      seat,
      clientId: seat === botSeat ? `chinese-checkers-level-${level}` : 'human-player',
    });
  const broadcasts: string[] = [];
  const ctx: ChineseCheckersEngineContext = {
    appendEvent: async (target, event) => {
      appendTenantRuntimeEvent(chineseCheckersTenant, target, event);
      return target.events.length - 1;
    },
    broadcastEventAppended: (_room, event) => {
      broadcasts.push(event.type);
    },
  };
  return { room, ctx, broadcasts };
}

test('the bot plays a legal reply and hands the turn back', async () => {
  const { room, ctx, broadcasts } = fixture('red');
  const legal = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state))[0]!;
  await playChineseCheckersEngineMoveIfReady(ctx, room, async () => legal);
  assert.deepEqual(broadcasts, ['move-played']);
  assert.equal(room.projection.state.ply, 1);
  assert.deepEqual(room.projection.state.status, { type: 'playing', turn: 'blue' });
});

// Planted failure: the referee checks every bot reply. A searcher that returns
// an illegal move (here the human's own piece, then a hole it cannot reach)
// must never land as a move; it ends the game as an engine failure.
test('an illegal bot reply is refused and aborts as an engine failure', async () => {
  const start = createChineseCheckersRoomState('x');
  const blueFrom = start.board.indexOf('blue');
  const redFrom = start.board.indexOf('red');
  const bad: ChineseCheckersMove[] = [
    { from: blueFrom, to: blueFrom },
    { from: redFrom, to: start.board.indexOf('blue') },
  ];
  for (const move of bad) {
    const { room, ctx, broadcasts } = fixture('red');
    assert.equal(chineseCheckersTenant.rules.isLegalMove(room.projection.state, move), false);
    await playChineseCheckersEngineMoveIfReady(ctx, room, async () => move);
    assert.equal(room.projection.state.ply, 0, `${move.from}-${move.to} landed`);
    assert.equal(room.events.at(-1)?.type, 'seat-forfeited');
    assert.deepEqual(broadcasts, ['seat-forfeited']);
    assert.deepEqual(buildTenantGameSummary(chineseCheckersTenant, room).abortedAs, {
      termination: 'engine-failure',
      abortedReason: ENGINE_FAILURE_ABORTED_REASON,
    });
  }
});

test('a human turn, a finished game or an empty seat never asks the bot', async () => {
  for (const change of ['human', 'finish', 'empty'] as const) {
    const { room, ctx } = fixture('blue');
    if (change === 'finish')
      room.projection.state = chineseCheckersTenant.rules.finish(
        room.projection.state,
        'red',
        'resignation',
      );
    if (change === 'empty') {
      const human = getChineseCheckersLegalMoves(
        chineseCheckersKernelState(room.projection.state),
      )[0]!;
      const next = applyChineseCheckersRoomMove(room.projection.state, human);
      assert.ok(next.ok);
      room.projection.state = next.state;
      delete room.projection.seats.red;
    }
    let calls = 0;
    await playChineseCheckersEngineMoveIfReady(ctx, room, async () => {
      calls++;
      return null;
    });
    assert.equal(calls, 0, change);
  }
});

test('the worker thread searches off the event loop and returns a legal move', async () => {
  const state = createChineseCheckersRoomState('ccp_worker');
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  try {
    const move = await workerMoveProvider(state, 8, 7);
    assert.ok(move);
    assert.equal(chineseCheckersTenant.rules.isLegalMove(state, move), true);
    // Level 8 searches for about a second; the loop kept ticking meanwhile.
    assert.ok(ticks > 20, `event loop ticked ${ticks} times during the search`);
  } finally {
    clearInterval(timer);
    chineseCheckersBotSearchWorker.close();
  }
});

test('the referee tells the mover why a move was refused, and nothing for a legal one', () => {
  const state = createChineseCheckersRoomState('ccp_reject');
  const legal = getChineseCheckersLegalMoves(chineseCheckersKernelState(state))[0]!;
  const reject = chineseCheckersTenant.wire?.rejectionFor;
  assert.ok(reject);
  assert.equal(reject(state, legal, 'red'), null);
  const blue = state.board.indexOf('blue');
  assert.deepEqual(reject(state, { from: blue, to: legal.to }, 'red'), {
    type: 'move-rejected',
    from: blue,
    to: legal.to,
    reason: 'not-your-piece',
  });
  assert.equal(
    (reject(state, { from: legal.from, to: 60 }, 'red') as { reason: string }).reason,
    'unreachable',
  );
});

test('move messages parse hole ids or one notation string, and nothing else', () => {
  assert.deepEqual(chineseCheckersMoveFromMessage({ from: 3, to: 9 }), { from: 3, to: 9 });
  assert.equal(chineseCheckersMoveFromMessage({ from: 3, to: 121 }), null);
  assert.equal(chineseCheckersMoveFromMessage({ from: -1, to: 9 }), null);
  assert.equal(chineseCheckersMoveFromMessage({ from: '3', to: 9 }), null);
  assert.equal(chineseCheckersMoveFromMessage({}), null);
});
