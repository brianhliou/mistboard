import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import {
  applyXmjMove,
  createXmjRoomState,
  createXmjSetup,
  engineMoveCost,
  type XmjAction,
  type XmjPlayerView,
  type XmjRoomState,
  type XmjSeat,
  type XmjTile,
  xmjBotAction,
  xmjPendingAction,
  xmjSearchBotAction,
  xmjSeatIndex,
  xmjViewFor,
} from '@mistboard/game';
import { lowClockMoveCostMs } from './engine-low-clock.js';
import {
  scheduleXmjBotMove,
  XMJ_BOT_CLIENT_ID,
  XMJ_BOT_ID,
  XMJ_BOT_THINK_MS,
  xmjBotDelayMs,
  xmjBotMove,
  xmjBotMoveAsync,
} from './server-xiangqi-mahjong-bots.js';
import { XmjBotSearchWorker, xmjBotSearchWorker } from './xiangqi-mahjong-bot-search-worker.js';

test.after(() => xmjBotSearchWorker.close());

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(tiles: readonly XmjTile[], random: () => number): XmjTile[] {
  const out = [...tiles];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as XmjTile, out[i] as XmjTile];
  }
  return out;
}

/**
 * The same table with everything the west seat cannot see dealt again: east's
 * concealed tiles and this hand's wall reshuffled together, and every later
 * hand's wall reshuffled.
 */
function hiddenRedealt(state: XmjRoomState, random: () => number): XmjRoomState {
  const { match } = state;
  const { hand } = match;
  const east = xmjSeatIndex('east');
  const pool = shuffled([...hand.hands[east], ...hand.wall], random);
  const count = hand.hands[east].length;
  const hands = [...hand.hands] as [XmjTile[], XmjTile[]];
  hands[east] = pool.slice(0, count);
  return {
    ...state,
    match: {
      ...match,
      walls: match.walls.map((wall, index) =>
        index > match.handIndex ? shuffled(wall, random) : wall,
      ),
      hand: { ...hand, hands, wall: pool.slice(count) },
    },
  };
}

test('the live worker plays the same move whatever the hidden tiles are', async () => {
  let checked = 0;
  let changed = 0;
  for (let seed = 1; seed <= 12; seed += 1) {
    const random = seeded(seed * 7919);
    let state = createXmjRoomState(createXmjSetup(seeded(seed)), `xmj_blind_${seed}`);
    for (let step = 0; step < 400 && state.status.type === 'playing'; step += 1) {
      const now = 1_000 + step * 100;
      const live = !state.match.between;
      const move = await xmjBotMoveAsync(state, 'west', now);
      if (live && move !== null) {
        const twin = hiddenRedealt(state, random);
        const east = xmjSeatIndex('east');
        if (twin.match.hand.hands[east].join() !== state.match.hand.hands[east].join()) {
          changed += 1;
        }
        assert.deepEqual(xmjViewFor(twin, 'west'), xmjViewFor(state, 'west'));
        assert.deepEqual(
          await xmjBotMoveAsync(twin, 'west', now),
          move,
          `seed ${seed}, step ${step}`,
        );
        checked += 1;
      }
      const next =
        move ?? (await xmjBotMoveAsync(state, 'east', now)) ?? xmjPendingAction(state)?.move;
      if (!next) break;
      state = applyXmjMove(state, next);
    }
  }
  // Not vacuous: the bot decided many times, and the redeal moved east's tiles.
  assert.ok(checked > 300, `only ${checked} bot decisions checked`);
  assert.ok(changed > checked / 2, `east's tiles changed in only ${changed} of ${checked}`);
});

test('Misty keeps its identity and uses the unmodified default search in the worker', async () => {
  const state = createXmjRoomState(createXmjSetup(seeded(42)));
  const view = xmjViewFor(state, 'east');
  const expected = xmjSearchBotAction(view, 'east');
  const sync = xmjBotMove(state, 'east', 1234);
  assert.deepEqual(sync, { ...expected, by: 'east', at: 1234 });
  assert.deepEqual(await xmjBotMoveAsync(state, 'east', 1234), sync);
  assert.equal(XMJ_BOT_ID, 'misty');
  assert.equal(XMJ_BOT_CLIENT_ID, 'misty-xiangqi-mahjong');
  assert.equal(await xmjBotMoveAsync(state, 'west'), null);
});

test('search thread yields the event loop, handles concurrent jobs, and restarts after close', async () => {
  const worker = new XmjBotSearchWorker();
  try {
    const state = createXmjRoomState({ ...createXmjSetup(seeded(1)), firstDealer: 'east' });
    const view = xmjViewFor(state, 'east');
    let answered = false;
    const first = worker.search(view, 'east').then((action) => {
      answered = true;
      return action;
    });
    await yieldLoop();
    assert.equal(answered, false, 'cold search must leave the server loop free');
    const second = worker.search(view, 'east');
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(a, xmjSearchBotAction(view, 'east'));
    assert.deepEqual(b, a);
    const cancelled = worker.search(view, 'east');
    const rejected = assert.rejects(cancelled, /stopped/);
    worker.close();
    await rejected;
    assert.deepEqual(await worker.search(view, 'east'), a);
  } finally {
    worker.close();
  }
});

// Search completion is separate from the display timer; simulate both without
// waiting real seconds, and let appendEvent observe exactly what live rooms get.
test('scheduler sends only a redacted view, paces the answer and discards stale decisions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: (action: XmjAction | null) => void;
  const state = createXmjRoomState({ ...createXmjSetup(seeded(7)), firstDealer: 'east' });
  const calls: { view: XmjPlayerView; seat: XmjSeat }[] = [];
  t.mock.method(xmjBotSearchWorker, 'search', (view: XmjPlayerView, seat: XmjSeat) => {
    calls.push({ view, seat });
    return new Promise<XmjAction | null>((resolve) => {
      finish = resolve;
    });
  });
  type Room = Parameters<typeof scheduleXmjBotMove>[1];
  type Context = Parameters<typeof scheduleXmjBotMove>[0];
  const room = {
    id: 'worker-test',
    engineTimer: null,
    events: [],
    projection: { state, seats: { east: XMJ_BOT_CLIENT_ID, west: 'human' } },
  } as unknown as Room;
  const appended: unknown[] = [];
  const ctx = {
    appendEvent: async (_room: Room, event: unknown) => {
      appended.push(event);
      return 0;
    },
    broadcastEventAppended: () => {},
  } as Context;
  scheduleXmjBotMove(ctx, room);
  assert.equal(calls.length, 1, 'readiness must not run a second search');
  assert.equal(calls[0]!.view.hands.west, null);
  assert.equal(JSON.stringify(calls[0]!.view), JSON.stringify(xmjViewFor(state, 'east')));
  const action = xmjBotAction(calls[0]!.view, 'east');
  assert.ok(action);
  finish(action);
  await yieldLoop();
  t.mock.timers.tick(699);
  await yieldLoop();
  assert.equal(appended.length, 0);
  t.mock.timers.tick(1);
  await yieldLoop();
  assert.equal(appended.length, 1);

  // The timer can fire while search is still running; a later projection
  // invalidates the answer even when its move could still look legal.
  scheduleXmjBotMove(ctx, room);
  t.mock.timers.tick(700);
  room.projection.state = { ...state };
  finish(action);
  await yieldLoop();
  assert.equal(appended.length, 1);

  // Re-arming the same projection also invalidates the earlier job.
  scheduleXmjBotMove(ctx, room);
  const oldFinish = finish;
  t.mock.timers.tick(700);
  scheduleXmjBotMove(ctx, room);
  oldFinish(action);
  await yieldLoop();
  assert.equal(appended.length, 1);
  room.stopping = true;
  finish(action);
  t.mock.timers.tick(700);
  await yieldLoop();
  assert.equal(appended.length, 1);
});

test('a failed search falls back to the heuristic move instead of stalling the game', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = createXmjRoomState({ ...createXmjSetup(seeded(7)), firstDealer: 'east' });
  t.mock.method(xmjBotSearchWorker, 'search', () =>
    Promise.reject(new Error('XMJ search queue full')),
  );
  type Room = Parameters<typeof scheduleXmjBotMove>[1];
  type Context = Parameters<typeof scheduleXmjBotMove>[0];
  const room = {
    id: 'worker-fallback-test',
    engineTimer: null,
    events: [],
    projection: { state, seats: { east: XMJ_BOT_CLIENT_ID, west: 'human' } },
  } as unknown as Room;
  const appended: { move?: unknown }[] = [];
  const ctx = {
    appendEvent: async (_room: Room, event: { move?: unknown }) => {
      appended.push(event);
      return 0;
    },
    broadcastEventAppended: () => {},
  } as unknown as Context;
  scheduleXmjBotMove(ctx, room);
  await yieldLoop();
  t.mock.timers.tick(700);
  await yieldLoop();
  assert.equal(appended.length, 1, 'Misty must still move when the search fails');
  const expected = xmjBotAction(xmjViewFor(state, 'east'), 'east');
  assert.ok(expected);
  assert.equal(
    JSON.stringify({ ...(appended[0]!.move as object), at: 0 }),
    JSON.stringify({ ...expected, by: 'east', at: 0 }),
  );
});

/** The clock a bot has left after `moves` discards, each costing what `wait` says. */
function clockAfter(
  moves: number,
  clock: { initialMs: number; incrementMs: number },
  wait: (remainingMs: number) => number,
): number {
  let remainingMs = clock.initialMs;
  for (let move = 0; move < moves && remainingMs > 0; move += 1) {
    remainingMs -= wait(remainingMs);
    if (remainingMs > 0) remainingMs += clock.incrementMs;
  }
  return remainingMs;
}

test('the wait shrinks with the clock, so a whole match fits on the shortest one (#1485)', () => {
  const state = createXmjRoomState({ ...createXmjSetup(seeded(7)), firstDealer: 'east' });
  const matchDiscards = engineMoveCost(XMJ_BOT_CLIENT_ID)!.moves!;
  const cheapestMs = lowClockMoveCostMs('xiangqi-mahjong');
  // The fixed wait this replaced ran out before a long match did.
  const shortest = { initialMs: 30_000, incrementMs: 0 };
  assert.ok(clockAfter(matchDiscards, shortest, () => XMJ_BOT_THINK_MS) <= 0);
  for (const clock of [shortest, { initialMs: 60_000, incrementMs: 0 }]) {
    const waits: number[] = [];
    const left = clockAfter(matchDiscards, clock, (remainingMs) => {
      waits.push(xmjBotDelayMs(state, 0, { ...clock, remainingMs }));
      return waits.at(-1)!;
    });
    assert.ok(left > clock.initialMs / 10, `${left} ms left of ${clock.initialMs}`);
    assert.equal(waits[0], XMJ_BOT_THINK_MS, 'a fresh clock keeps the usual wait');
    assert.ok(
      waits.every((wait, i) => i === 0 || wait <= waits[i - 1]!),
      'the wait only ever shrinks',
    );
  }
  // Never under one cheapest move: the wait is a function of the clock, so it
  // cannot give away a hand the bot found easy.
  assert.equal(xmjBotDelayMs(state, 0, { ...shortest, remainingMs: 40 }), cheapestMs);
  // An untimed game, and any game with time to spare, waits as before.
  assert.equal(xmjBotDelayMs(state, 0), XMJ_BOT_THINK_MS);
  assert.equal(
    xmjBotDelayMs(state, 0, { initialMs: 300_000, incrementMs: 5_000, remainingMs: 290_000 }),
    XMJ_BOT_THINK_MS,
  );
});

test('the scheduler reads the running clock, and only while it runs on the bot', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = createXmjRoomState({ ...createXmjSetup(seeded(7)), firstDealer: 'east' });
  const action = xmjBotAction(xmjViewFor(state, 'east'), 'east');
  t.mock.method(xmjBotSearchWorker, 'search', async () => action);
  type Room = Parameters<typeof scheduleXmjBotMove>[1];
  type Context = Parameters<typeof scheduleXmjBotMove>[0];
  const cheapestMs = lowClockMoveCostMs('xiangqi-mahjong');
  for (const [activeColor, waitMs] of [
    ['east', cheapestMs],
    ['west', XMJ_BOT_THINK_MS],
  ] as const) {
    const appended: unknown[] = [];
    const room = {
      id: 'low-clock-test',
      engineTimer: null,
      events: [],
      projection: {
        state,
        seats: { east: XMJ_BOT_CLIENT_ID, west: 'human' },
        clock: {
          activeColor,
          initialMs: 30_000,
          incrementMs: 0,
          remainingMs: { east: 1_000, west: 1_000 },
          runningSince: null,
        },
      },
    } as unknown as Room;
    const ctx = {
      appendEvent: async (_room: Room, event: unknown) => {
        appended.push(event);
        return 0;
      },
      broadcastEventAppended: () => {},
    } as unknown as Context;
    scheduleXmjBotMove(ctx, room);
    await yieldLoop();
    t.mock.timers.tick(waitMs - 1);
    await yieldLoop();
    assert.equal(appended.length, 0, `${activeColor} to move answered early`);
    t.mock.timers.tick(1);
    await yieldLoop();
    assert.equal(appended.length, 1, `${activeColor} to move did not answer at ${waitMs} ms`);
  }
});
