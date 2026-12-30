import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_BOT_BACKSTOP_MS,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
  type ChineseCheckersMove,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  engineMoveCost,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { chineseCheckersBotSearchWorker } from './chinese-checkers-bot-worker.js';
import {
  CHINESE_CHECKERS_FALLBACK_BEAT_MS,
  type ChineseCheckersEngineContext,
  type ChineseCheckersReplyPaceInput,
  chineseCheckersReplyWaitMs,
  chineseCheckersSearchMs,
  playChineseCheckersEngineMoveIfReady,
  scheduleChineseCheckersEngineMove,
  workerMoveProvider,
} from './chinese-checkers-engine.js';
import {
  type ChineseCheckersRuntimeRoom,
  chineseCheckersMoveFromMessage,
  chineseCheckersTenant,
} from './chinese-checkers-tenant.js';
import { ENGINE_FAILURE_ABORTED_REASON } from './engine-failure-abort.js';
import { LOW_CLOCK, lowClockEmergencyMs, lowClockOverheadMs } from './engine-low-clock.js';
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
  // The pacer is injected so the test never sleeps; it sees the turn's inputs.
  const paced: ChineseCheckersReplyPaceInput[] = [];
  await playChineseCheckersEngineMoveIfReady(
    ctx,
    room,
    async () => legal,
    (input) => {
      paced.push(input);
      return 0;
    },
  );
  assert.deepEqual(broadcasts, ['move-played']);
  assert.equal(room.projection.state.ply, 1);
  assert.deepEqual(room.projection.state.status, { type: 'playing', turn: 'blue' });
  assert.equal(paced.length, 1);
  assert.equal(paced[0]!.roomId, room.id);
  assert.equal(paced[0]!.ply, 0);
  assert.equal(paced[0]!.engineVsEngine, false);
  assert.equal(paced[0]!.correspondence, false);
  assert.equal(
    paced[0]!.legalCount,
    getChineseCheckersLegalMoves(
      chineseCheckersKernelState(
        createChineseCheckersRoomState('x', CHINESE_CHECKERS_DEFAULT_RULES),
      ),
    ).length,
  );
  assert.ok(paced[0]!.computeMs >= 0 && paced[0]!.computeMs < 1_000);
});

// Every number below is an input, so no test waits on a real timer. The wait
// in the loop itself runs on createReplyTurn's unref'd timer.
const PACE_BASE: ChineseCheckersReplyPaceInput = {
  roomId: 'ccp_pace',
  ply: 10,
  legalCount: 67,
  remainingMs: null,
  incrementMs: 0,
  computeMs: 0,
};

test('with shared pacing on, the reply follows the shared formula', () => {
  const on = { ...PACE_BASE, enabled: true };
  // Untimed: the shared paced target (0.7 s to 12 s), less the search time.
  const untimed = chineseCheckersReplyWaitMs(on);
  assert.ok(untimed >= 700 && untimed <= 12_000, String(untimed));
  assert.equal(chineseCheckersReplyWaitMs({ ...on, computeMs: 200 }), untimed - 200);
  // One legal move keeps only the short beat (about 0.45 to 0.95 s).
  const single = chineseCheckersReplyWaitMs({ ...on, legalCount: 1 });
  assert.ok(single >= 450 && single <= 950, String(single));
  // A bot clock in the emergency band, correspondence and engine-vs-engine never wait.
  const emergencyMs = lowClockEmergencyMs('chinese-checkers');
  assert.equal(
    chineseCheckersReplyWaitMs({ ...on, remainingMs: emergencyMs - 1, initialMs: 60_000 }),
    0,
  );
  // Above it, a short clock still waits, inside the turn's small allowance.
  const short = chineseCheckersReplyWaitMs({ ...on, remainingMs: 9_000, initialMs: 60_000 });
  assert.ok(short > 0 && short < 500, String(short));
  assert.equal(chineseCheckersReplyWaitMs({ ...on, correspondence: true }), 0);
  assert.equal(chineseCheckersReplyWaitMs({ ...on, engineVsEngine: true }), 0);
});

test('with shared pacing off, a reply still waits a beat that shrinks with the clock', () => {
  const off = { ...PACE_BASE, enabled: false };
  assert.equal(chineseCheckersReplyWaitMs(off), CHINESE_CHECKERS_FALLBACK_BEAT_MS);
  // The search time counts toward the beat; a long search adds nothing.
  assert.equal(
    chineseCheckersReplyWaitMs({ ...off, computeMs: 300 }),
    CHINESE_CHECKERS_FALLBACK_BEAT_MS - 300,
  );
  assert.equal(chineseCheckersReplyWaitMs({ ...off, computeMs: 2_000 }), 0);
  // A full minute or more on the bot's clock keeps the whole beat; half a
  // minute halves it; under ten seconds there is none.
  const timed = { ...off, initialMs: 180_000, incrementMs: 2_000 };
  assert.equal(
    chineseCheckersReplyWaitMs({ ...timed, remainingMs: 120_000 }),
    CHINESE_CHECKERS_FALLBACK_BEAT_MS,
  );
  assert.equal(
    chineseCheckersReplyWaitMs({ ...timed, remainingMs: 30_000 }),
    CHINESE_CHECKERS_FALLBACK_BEAT_MS / 2,
  );
  assert.equal(chineseCheckersReplyWaitMs({ ...timed, remainingMs: 9_999 }), 0);
  // The hold never takes the clock into the shared reserve (5 s here; 10% of
  // a long starting clock).
  assert.equal(
    chineseCheckersReplyWaitMs({ ...off, initialMs: 600_000, remainingMs: 60_200 }),
    200,
  );
  // Correspondence and engine-vs-engine still never wait.
  assert.equal(chineseCheckersReplyWaitMs({ ...off, correspondence: true }), 0);
  assert.equal(chineseCheckersReplyWaitMs({ ...off, engineVsEngine: true }), 0);
});

// Planted failure: the referee checks every bot reply. A searcher that returns
// an illegal move (here the human's own piece, then a hole it cannot reach)
// must never land as a move; it ends the game as an engine failure.
test('an illegal bot reply is refused and aborts as an engine failure', async () => {
  const start = createChineseCheckersRoomState('x', CHINESE_CHECKERS_DEFAULT_RULES);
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

test('a bot whose move write keeps failing backs off instead of retrying at once (#1396)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { room, ctx } = fixture('red');
  const legal = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state))[0]!;
  let searches = 0;
  const failing: ChineseCheckersEngineContext = {
    ...ctx,
    appendEvent: async () => {
      throw new Error('planted: the event writer is down');
    },
  };
  scheduleChineseCheckersEngineMove(
    failing,
    room,
    async () => {
      searches++;
      return legal;
    },
    () => 0,
  );
  for (let elapsed = 0; elapsed < 180_000; elapsed += 100) {
    t.mock.timers.tick(100);
    await nextTurn();
  }
  // Turns at 0, 1, 3, 7, 15, 31, 63 and 123 seconds; at once would be every tick.
  assert.equal(searches, 8);
  assert.equal(room.projection.state.ply, 0);
});

test("the search takes the turn's share of the clock, so the longest game fits (#1485)", () => {
  const moves = engineMoveCost('chinese-checkers-level-7')!.moves!;
  const overheadMs = lowClockOverheadMs('chinese-checkers');
  /** The clock left after a game whose every search runs to `searchMs`. */
  const clockAfter = (
    initialMs: number,
    searchMs: (remainingMs: number, ply: number) => number,
  ) => {
    let remainingMs = initialMs;
    for (let move = 0; move < moves && remainingMs > 0; move += 1)
      remainingMs -= searchMs(remainingMs, move * 2) + overheadMs;
    return remainingMs;
  };
  const timed = (initialMs: number, remainingMs: number, ply = 0) =>
    chineseCheckersSearchMs({ ...PACE_BASE, ply, initialMs, remainingMs })!;
  // A search that always ran to the backstop flagged at both of these clocks.
  for (const initialMs of [30_000, 180_000]) {
    assert.ok(clockAfter(initialMs, () => CHINESE_CHECKERS_BOT_BACKSTOP_MS) <= 0);
    const left = clockAfter(initialMs, (remainingMs, ply) => timed(initialMs, remainingMs, ply));
    assert.ok(left > 0, `${left} ms left of ${initialMs}`);
  }
  // A long clock keeps the whole search, and an empty one still gets the shortest.
  assert.equal(timed(600_000, 600_000), CHINESE_CHECKERS_BOT_BACKSTOP_MS);
  assert.equal(timed(30_000, 100), LOW_CLOCK.searchMs);
  // No clock on the bot: the level's own bounds stand.
  assert.equal(chineseCheckersSearchMs(PACE_BASE), undefined);
  assert.equal(
    chineseCheckersSearchMs({
      ...PACE_BASE,
      initialMs: 86_400_000,
      remainingMs: 86_400_000,
      correspondence: true,
    }),
    undefined,
  );
});

test('the live bot hands its search that cap, and the worker keeps to it', async () => {
  const { room, ctx } = fixture('red', 7);
  room.projection.clock = {
    activeColor: 'red',
    initialMs: 30_000,
    incrementMs: 0,
    remainingMs: { red: 1_000, blue: 30_000 },
    runningSince: null,
  };
  const caps: (number | undefined)[] = [];
  const legal = getChineseCheckersLegalMoves(chineseCheckersKernelState(room.projection.state))[0]!;
  await playChineseCheckersEngineMoveIfReady(
    ctx,
    room,
    async (_state, _level, _seed, timeMs) => {
      caps.push(timeMs);
      return legal;
    },
    () => 0,
  );
  assert.deepEqual(caps, [LOW_CLOCK.searchMs]);
  const state = chineseCheckersKernelState(
    createChineseCheckersRoomState('ccp_cap', CHINESE_CHECKERS_DEFAULT_RULES),
  );
  try {
    const { move, info } = await chineseCheckersBotSearchWorker.search(state, 7, 7, 10);
    assert.ok(move);
    assert.ok(info!.nodes < 1_000_000 && info!.elapsedMs < 1_000, JSON.stringify(info));
  } finally {
    chineseCheckersBotSearchWorker.close();
  }
});

test('the worker thread searches off the event loop and returns a legal move', async () => {
  const state = createChineseCheckersRoomState('ccp_worker', CHINESE_CHECKERS_DEFAULT_RULES);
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
  const state = createChineseCheckersRoomState('ccp_reject', CHINESE_CHECKERS_DEFAULT_RULES);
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
    (
      reject(state, { from: legal.from, to: (CHINESE_CHECKERS_HOLE_COUNT - 1) / 2 }, 'red') as {
        reason: string;
      }
    ).reason,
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
