import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  createGoRoomState,
  createGoState,
  type GoRoomState,
  parseGoMove,
  playGoMove,
} from '@mistboard/game';
import { botEngineVersion } from './bot-engine-versions.js';
import { GoKatagoProvider, type GtpSpawner } from './go-katago-engine.js';
import { goTenant } from './go-tenant.js';
import {
  GO_TOP_PASS_HEADROOM_MS,
  GO_TOP_SEARCH_CAP_MS,
  goBotDecisionPayload,
  goBotMoveBudget,
  goBotReplyPace,
  goBotSearchCapMs,
  goKatagoFailureEvent,
  scheduleGoBotMove,
} from './server-go-bots.js';
import { queueEngineDecision } from './variant-tenant/engine-decisions.js';
import { appendTenantEvent } from './variant-tenant/events.js';
import { scheduleTenantLifecycleTimers } from './variant-tenant/lifecycle.js';
import {
  appendTenantRuntimeEvent,
  createTenantRuntimeRoom,
  replayTenantEvents,
} from './variant-tenant/runtime.js';

const at = { roomId: 'go_budget', ply: 30, engineId: 'go-katago-level-8' };
const blitz = (remainingMs: number) => ({
  remainingMs,
  incrementMs: 0,
  initialMs: 30_000,
  correspondence: false,
});

// Prod game go_27dd05f1 lost on time at 30+0: the bot thought about 1.5 s a
// move whatever its clock said.
test('at 30+0 the bot budget shrinks with the bank and stays inside it', () => {
  const healthy = goBotMoveBudget(blitz(30_000), at);
  assert.ok(healthy.searchMs > 500 && healthy.searchMs <= 2_000, `${healthy.searchMs}`);

  let previous = healthy.searchMs;
  for (const remainingMs of [20_000, 10_000, 5_000, 3_000, 1_500, 800]) {
    const budget = goBotMoveBudget(blitz(remainingMs), at);
    assert.ok(budget.searchMs <= previous, `search grows at ${remainingMs}`);
    previous = budget.searchMs;
    // The hard deadline, the search and the reply hold all fit in the bank.
    assert.ok(budget.limitMs < remainingMs, `limit ${budget.limitMs} of ${remainingMs}`);
    assert.ok(budget.searchMs <= budget.limitMs);
    assert.ok(budget.holdMs <= budget.searchMs);
  }
  const nearlyEmpty = goBotMoveBudget(blitz(1_500), at);
  assert.ok(nearlyEmpty.searchMs <= 100, `${nearlyEmpty.searchMs}`);
  assert.ok(nearlyEmpty.limitMs <= 1_000);
});

test('time a failed search spent this turn comes out of the bank', () => {
  const fresh = goBotMoveBudget(blitz(3_000), at);
  const waited = goBotMoveBudget(blitz(3_000), { ...at, waitedMs: 1_500 });
  assert.ok(waited.limitMs < 1_500, `${waited.limitMs}`);
  assert.ok(waited.searchMs <= fresh.searchMs);
});

test('an untimed game searches the full budget', () => {
  const budget = goBotMoveBudget(
    { remainingMs: null, incrementMs: 0, initialMs: null, correspondence: false },
    at,
  );
  assert.equal(budget.searchMs, 2_000);
  assert.ok(budget.limitMs >= 3_000);
});

test('a KataGo failure aborts before both sides have moved, else forfeits the bot seat', () => {
  const state = (moveNumber: number) => ({ id: 'go_fail', moveNumber }) as never;
  assert.deepEqual(goKatagoFailureEvent(state(1), 'black', 5), {
    type: 'game-aborted',
    at: 5,
    roomId: 'go_fail',
    reason: 'engine-unavailable',
  });
  assert.deepEqual(goKatagoFailureEvent(state(2), 'white', 5), {
    type: 'seat-forfeited',
    at: 5,
    roomId: 'go_fail',
    color: 'white',
  });
});

const clockOf = (minutes: number, incrementSec: number, remainingMs = minutes * 60_000) => ({
  remainingMs,
  incrementMs: incrementSec * 1_000,
  initialMs: minutes * 60_000,
  correspondence: false,
});
const top = { ...at, level: 8 as const };

test('level 8 searches as before in blitz and up to three times longer in a long game', () => {
  // Blitz and rapid up to a 10-minute game keep the old 2 s cap.
  for (const [minutes, inc] of [
    [1, 0],
    [3, 2],
    [5, 3],
    [10, 0],
  ] as const) {
    assert.equal(goBotSearchCapMs(clockOf(minutes, inc), 8), 2_000, `${minutes}+${inc}`);
    const clock = clockOf(minutes, inc);
    const today = goBotMoveBudget(clock, at);
    const budget = goBotMoveBudget(clock, top);
    assert.equal(budget.searchMs, today.searchMs, `${minutes}+${inc}`);
    assert.equal(budget.holdMs, today.holdMs);
    // Room for KataGo's check of a closing pass, inside the bot's own clock.
    const room = Math.min(today.searchMs + GO_TOP_PASS_HEADROOM_MS, clock.remainingMs - 500);
    assert.ok(budget.limitMs >= room && budget.limitMs < clock.remainingMs, `${minutes}+${inc}`);
  }
  // Thirty minutes and longer: the full cap, three times the old one.
  assert.equal(GO_TOP_SEARCH_CAP_MS, 6_000);
  for (const [minutes, inc] of [
    [30, 0],
    [60, 30],
    [20, 30],
  ] as const) {
    assert.equal(
      goBotSearchCapMs(clockOf(minutes, inc), 8),
      GO_TOP_SEARCH_CAP_MS,
      `${minutes}+${inc}`,
    );
  }
  // In between it grows with the game: 15+10 is a 21.7-minute game.
  const mid = goBotSearchCapMs(clockOf(15, 10), 8);
  assert.ok(mid > 2_000 && mid < GO_TOP_SEARCH_CAP_MS, `${mid}`);
  assert.ok(goBotSearchCapMs(clockOf(15, 0), 8) < mid, 'the increment counts');

  const long = goBotMoveBudget(clockOf(60, 30), top);
  assert.equal(long.searchMs, GO_TOP_SEARCH_CAP_MS);
  // Never past about 10 s: the search is 6 s, KataGo is told 4.5 of it.
  assert.ok(long.searchMs <= 10_000);
  assert.ok(
    long.limitMs >= long.searchMs &&
      long.limitMs === GO_TOP_SEARCH_CAP_MS + GO_TOP_PASS_HEADROOM_MS,
  );
});

test('a long game still sizes level 8 by its bank, so a low clock never flags', () => {
  let previous = Number.POSITIVE_INFINITY;
  for (const remainingMs of [1_800_000, 120_000, 60_000, 20_000, 5_000, 1_500]) {
    const budget = goBotMoveBudget(clockOf(30, 0, remainingMs), top);
    assert.ok(budget.searchMs <= previous, `search grows at ${remainingMs}`);
    previous = budget.searchMs;
    assert.ok(budget.limitMs < remainingMs, `limit ${budget.limitMs} of ${remainingMs}`);
  }
  assert.ok(goBotMoveBudget(clockOf(30, 0, 20_000), top).searchMs < 1_000);
  // Most of an increment is spent: 30 s a move holds the full search to the end.
  assert.equal(goBotMoveBudget(clockOf(60, 30, 40_000), top).searchMs, GO_TOP_SEARCH_CAP_MS);
});

test('untimed and correspondence games give level 8 the full cap and leave 1 to 7 alone', () => {
  const untimed = { remainingMs: null, incrementMs: 0, initialMs: null, correspondence: false };
  assert.equal(goBotMoveBudget(untimed, top).searchMs, GO_TOP_SEARCH_CAP_MS);
  assert.equal(
    goBotSearchCapMs({ ...clockOf(0, 0), correspondence: true }, 8),
    GO_TOP_SEARCH_CAP_MS,
  );
  for (const level of [1, 2, 3, 4, 5, 6, 7] as const) {
    assert.equal(goBotSearchCapMs(untimed, level), 2_000, `level ${level}`);
    assert.equal(goBotSearchCapMs(clockOf(60, 30), level), 2_000, `level ${level}`);
    assert.deepEqual(
      goBotMoveBudget(clockOf(60, 30), { ...at, engineId: `go-bot-level-${level}`, level }),
      goBotMoveBudget(clockOf(60, 30), { ...at, engineId: `go-bot-level-${level}` }),
    );
  }
});

test('a KataGo move writes a live-engine-decision with its visits, win rate and time', () => {
  const budget = goBotMoveBudget(clockOf(60, 30), top);
  const payload = goBotDecisionPayload({
    roomId: 'go_artifact',
    engineId: 'go-bot-level-8',
    seat: 'white',
    ply: 12,
    size: 9,
    played: 'D4',
    record: {
      decision: {
        move: { type: 'place', point: 30 },
        resign: false,
        info: {
          reason: 'search',
          playouts: 812,
          winRate: 0.73,
          pv: [{ type: 'place', point: 30 }],
          elapsedMs: 4_610,
        },
      },
      budget,
      level: 8,
      searcher: 'katago',
      remainingMs: 3_100_000,
      incrementMs: 30_000,
      thinkTimeMs: 4_700,
    },
  });
  assert.equal(payload.variant, 'go');
  assert.equal(payload.engine_id, 'go-bot-level-8');
  assert.equal(payload.engine_version, botEngineVersion('go-bot-level-8'));
  assert.match(String(payload.engine_version), /kata9x9-b18c384nbt/);
  assert.equal(payload.engine_seat, 'white');
  assert.equal(payload.ply, 12);
  assert.equal(payload.move, 'D4');
  assert.equal(payload.engine_move, 'D4');
  assert.equal(payload.failed_closed, false);
  assert.equal(payload.movetime_ms, GO_TOP_SEARCH_CAP_MS);
  assert.equal(payload.remaining_ms, 3_100_000);
  assert.equal(payload.increment_ms, 30_000);
  assert.equal(payload.think_time_ms, 4_700);
  assert.equal(payload.limit_ms, budget.limitMs);
  assert.equal(payload.legal_count, 82);
  // What KataGo searched, against what the level is configured for.
  assert.equal(payload.visits, 812);
  assert.equal(payload.win_rate, 0.73);
  assert.equal(payload.net, 'kata9x9');
  assert.equal(payload.searcher, 'katago');
  assert.equal(payload.level, 8);
  assert.ok(Number(payload.configured_visits) >= 10_000);
  assert.equal(payload.tier_nodes, payload.configured_visits);
  assert.deepEqual(payload.search, {
    depth: 0,
    nodes: 812,
    time_ms: 4_610,
    cp: null,
    mate: null,
    pv: ['D4'],
  });
  // It rides the room's queue, flushed when the game ends.
  const room: Parameters<typeof queueEngineDecision>[0] = { id: 'go_artifact' };
  queueEngineDecision(room, payload);
  assert.equal(room.pendingDebugArtifacts?.[0]?.artifactType, 'live-engine-decision');
  assert.equal(room.pendingDebugArtifacts?.[0]?.ply, 12);
});

test('a TypeScript-searched move records no KataGo net or configured visits', () => {
  const payload = goBotDecisionPayload({
    roomId: 'go_artifact',
    engineId: 'go-bot-level-3',
    seat: 'black',
    ply: 4,
    size: 9,
    played: 'pass',
    record: {
      decision: {
        move: { type: 'pass' },
        resign: false,
        info: { reason: 'search', playouts: 40, winRate: 0.5, pv: [], elapsedMs: 30 },
      },
      budget: goBotMoveBudget(clockOf(5, 3), at),
      level: 3,
      searcher: 'typescript',
      remainingMs: 300_000,
      incrementMs: 3_000,
      thinkTimeMs: 35,
    },
  });
  assert.equal(payload.net, null);
  assert.equal(payload.configured_visits, null);
  assert.equal(payload.tier_nodes, null);
  assert.equal(payload.move, 'pass');
});

/** The state after `moves`, and what a level 1 search of it reports. */
function goReply(moves: readonly string[], winRate = 0.55, best = 'C3') {
  let go = createGoState({ size: 9 });
  for (const move of moves) {
    const played = playGoMove(go, parseGoMove(move, 9)!);
    assert.ok(played.ok, move);
    go = played.state;
  }
  return {
    room: { id: 'go_pace', seats: { black: 'human', white: 'go-bot-level-1' } },
    state: { ...createGoRoomState('go_pace'), go } as GoRoomState,
    engineId: 'go-bot-level-1',
    decision: {
      move: parseGoMove(best, 9)!,
      resign: false,
      info: { reason: 'search' as const, playouts: 1, winRate, pv: [], elapsedMs: 200 },
    },
    computeMs: 240,
    enabled: true,
  };
}
const midgame = ['E5', 'C3', 'G7', 'G3', 'C7', 'E3', 'E7'];

test('a found Go move is held for a human pause, and only the beat when nothing is at stake', () => {
  const clock = clockOf(10, 5);
  const targets = Array.from({ length: 300 }, (_, i) => {
    const input = goReply(midgame);
    return goBotReplyPace({ ...input, clock, room: { ...input.room, id: `go_${i}` } });
  }).map((pace) => {
    assert.equal(pace.reason, 'paced');
    assert.equal(pace.waitMs, pace.targetMs - 240);
    return pace.targetMs;
  });
  targets.sort((a, b) => a - b);
  const median = targets[150]!;
  assert.ok(median > 1_500 && median < 5_000, `median reply ${median}`);
  assert.ok(new Set(targets).size > 100, 'the pause varies from move to move');

  for (const beat of [
    goReply(midgame, 0.999),
    goReply(midgame, 0.001),
    goReply(midgame, 0.5, 'pass'),
  ]) {
    const pace = goBotReplyPace({ ...beat, clock });
    assert.equal(pace.reason, 'decisive');
    assert.ok(pace.targetMs < 1_000, `beat ${pace.targetMs}`);
  }
  const both = { black: 'go-bot-level-6', white: 'go-bot-level-1' };
  const live = goReply(midgame);
  assert.equal(goBotReplyPace({ ...live, clock, enabled: false }).waitMs, 0);
  assert.equal(goBotReplyPace({ ...live, clock: { ...clock, correspondence: true } }).waitMs, 0);
  assert.equal(goBotReplyPace({ ...live, clock, room: { id: 'go_both', seats: both } }).waitMs, 0);
});

/** The bot's clock after `botMoves` moves that each take the slow end of a real
 * level 1 move (364 ms, p95 on prod) plus the hold; the lowest point it reached. */
function lowestClock(base: number, inc: number, botMoves: number, hold = 1): number {
  const input = goReply(midgame);
  let remainingMs = base * 1_000;
  let lowest = remainingMs;
  for (let move = 0; move < botMoves; move += 1) {
    const clock = { ...clockOf(base / 60, inc), remainingMs };
    const pace = goBotReplyPace({
      ...input,
      room: { ...input.room, id: `go_clock_${move}` },
      clock,
      computeMs: 364,
    });
    remainingMs -= 364 + (hold === 1 ? pace.waitMs : hold);
    lowest = Math.min(lowest, remainingMs);
    if (remainingMs <= 0) return remainingMs;
    remainingMs += inc * 1_000;
  }
  return lowest;
}

test('the hold never costs the bot a fast game: 100 bot moves at every fast clock', () => {
  // The longest live game to 2026-12-26 had 87 bot moves.
  for (const [base, inc] of [
    [60, 0],
    [30, 5],
    [60, 1],
    [180, 2],
    [300, 0],
  ] as const) {
    const low = lowestClock(base, inc, 100);
    assert.ok(low > 0, `${base}+${inc}: ${low}`);
  }
  // With no increment 30 s covers 80 moves at 364 ms, so check a usual game there.
  assert.ok(lowestClock(30, 0, 60) > 0);
  // Planted failure: a flat 2 s pause that ignores the clock runs out.
  assert.ok(lowestClock(60, 0, 60, 2_000) <= 0);
});

/** A room with the bot to answer E5, on a provider that finds C3 at once. */
function heldRoom(id: string) {
  const created = createTenantRuntimeRoom(goTenant, id, {
    now: Date.now(),
    timeControl: { initialMs: 600_000, incrementMs: 5_000 },
  } as never);
  assert.ok(created.ok);
  const room = created.room;
  const append = (event: unknown) => appendTenantRuntimeEvent(goTenant, room, event as never);
  const at = Date.now();
  append({ type: 'seat-assigned', roomId: id, at, seat: 'black', clientId: 'human' });
  append({ type: 'seat-assigned', roomId: id, at, seat: 'white', clientId: 'go-bot-level-1' });
  append({ type: 'move-played', roomId: id, at, color: 'black', move: parseGoMove('E5', 9) });
  const { decision } = goReply(midgame);
  const provider = {
    loadState: () => 'up',
    warmFor: async () => {},
    specFor: () => ({}),
    decide: async () => decision,
  } as never;
  const ctx = {
    appendEvent: async (_: unknown, e: unknown) => append(e),
    broadcastEventAppended() {},
  };
  return { room, append, start: () => scheduleGoBotMove(ctx as never, room, { provider }) };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the bot answers after its pause, and a resign during the pause drops the move', async (t) => {
  const before = process.env.MISTBOARD_BOT_PACING;
  process.env.MISTBOARD_BOT_PACING = 'true';
  t.after(() => {
    if (before === undefined) delete process.env.MISTBOARD_BOT_PACING;
    else process.env.MISTBOARD_BOT_PACING = before;
  });
  const moves = (room: { events: { type: string }[] }) =>
    room.events.filter((event) => event.type === 'move-played').length;

  const answered = heldRoom('go_held');
  const startedAt = Date.now();
  answered.start();
  await pause(500);
  assert.equal(moves(answered.room), 1, 'the bot answered at once');
  while (moves(answered.room) < 2 && Date.now() - startedAt < 13_000) await pause(25);
  assert.equal(moves(answered.room), 2);
  const decision = answered.room.pendingDebugArtifacts?.[0]?.payload as Record<string, unknown>;
  assert.equal(decision.pace_reason, 'paced');
  assert.ok(Date.now() - startedAt >= Number(decision.pace_wait_ms));

  const resigned = heldRoom('go_resigned');
  resigned.start();
  await pause(450);
  resigned.append({ type: 'seat-resigned', roomId: 'go_resigned', at: Date.now(), color: 'black' });
  resigned.start();
  await pause(Number(decision.pace_target_ms) + 3_000);
  assert.equal(moves(resigned.room), 1);
});

const GO_RULES =
  '{"friendlyPassOk":true,"hasButton":false,"ko":"POSITIONAL","scoring":"AREA","suicide":false,"tax":"NONE","whiteHandicapBonus":"N"}';

/** A KataGo whose net loads for `loadMs` (forever when null), then answers;
 * its process dies under each of its first `crashes` searches. */
function loadingProvider(loadMs: number | null, crashes = 0) {
  let searches = 0;
  let spawns = 0;
  const spawner: GtpSpawner = (_net, handlers) => {
    spawns += 1;
    let alive = true;
    const say = (text: string) => alive && handlers.onData(text);
    return {
      write(text) {
        for (const command of text.split('\n').filter(Boolean)) {
          if (command === 'kata-get-rules') {
            if (loadMs !== null) setTimeout(() => say(`= ${GO_RULES}\n\n`), loadMs);
          } else if (command.startsWith('kata-genmove_analyze')) {
            searches += 1;
            if (searches <= crashes) {
              alive = false;
              handlers.onExit('exited 1');
              return;
            }
            say(
              '=\ninfo move C3 visits 30 winrate 0.5 pv C3 rootInfo visits 31 utility 0.1 winrate 0.5 currentPlayer B\nplay C3\n\n',
            );
          } else say('= \n\n');
        }
      },
      kill() {
        alive = false;
      },
      setActive() {},
    };
  };
  return {
    provider: new GoKatagoProvider(new Set(['human', 'small']), spawner),
    spawns: () => spawns,
  };
}

/** A bot room on the real writer, timers and scheduler, on a mocked clock. */
async function loadingRoom(
  t: TestContext,
  id: string,
  provider: GoKatagoProvider,
  options: { timeControl: { initialMs: number; incrementMs: number }; moves?: readonly string[] },
) {
  const before = process.env.MISTBOARD_BOT_PACING;
  process.env.MISTBOARD_BOT_PACING = 'false';
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  t.after(() => {
    provider.close();
    if (before === undefined) delete process.env.MISTBOARD_BOT_PACING;
    else process.env.MISTBOARD_BOT_PACING = before;
  });
  const created = createTenantRuntimeRoom(goTenant, id, {
    now: Date.now(),
    timeControl: options.timeControl,
  } as never);
  assert.ok(created.ok);
  const { room } = created;
  const writer = {
    scheduleLifecycleTimers: (r: unknown) =>
      scheduleTenantLifecycleTimers(goTenant, r as never, ctx as never),
    scheduleEngineMove: (r: unknown) => {
      scheduleGoBotMove(ctx as never, r as never, { provider });
    },
  };
  const ctx = {
    appendEvent: (r: unknown, event: unknown) =>
      appendTenantEvent(goTenant, r as never, event as never, writer as never),
    broadcastEventAppended() {},
  };
  const seat = (color: string, clientId: string) =>
    ctx.appendEvent(room, {
      type: 'seat-assigned',
      roomId: id,
      at: Date.now(),
      seat: color,
      clientId,
    });
  for (const [ply, move] of (options.moves ?? []).entries()) {
    appendTenantRuntimeEvent(goTenant, room, {
      type: 'move-played',
      roomId: id,
      at: Date.now(),
      color: ply % 2 ? 'white' : 'black',
      move: parseGoMove(move, 9),
    } as never);
  }
  await seat('white', 'human');
  await seat('black', 'go-bot-level-1');
  const moves = () => room.events.filter((event) => event.type === 'move-played').length;
  /** Let `ms` pass in small steps, with every promise settled between them. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      t.mock.timers.tick(100);
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { room, moves, pass };
}

test('a first move waits out a load longer than any move deadline, then the game goes on', async (t) => {
  const { provider, spawns } = loadingProvider(20_000);
  const { room, moves, pass } = await loadingRoom(t, 'go_cold', provider, {
    timeControl: { initialMs: 600_000, incrementMs: 0 },
  });
  await pass(19_500);
  assert.equal(room.projection.state.status.type, 'playing', 'the game waits');
  assert.equal(moves(), 0);
  assert.equal(room.abortDeadline, null, 'no countdown runs against a loading bot');
  await pass(3_000);
  assert.equal(moves(), 1, 'the bot plays once loaded');
  assert.equal(room.projection.state.status.type, 'playing');
  assert.equal(spawns(), 1, 'the load was not killed and started over');
  assert.notEqual(room.abortDeadline, null, "the human's own first-move window is open");
});

test('a load longer than the bot has on its clock neither flags it nor costs it time', async (t) => {
  const { provider } = loadingProvider(12_000);
  const { room, moves, pass } = await loadingRoom(t, 'go_cold_clock', provider, {
    timeControl: { initialMs: 5_000, incrementMs: 0 },
    moves: ['E5', 'G7'],
  });
  assert.equal(room.projection.clock?.activeColor, 'black');
  await pass(11_500);
  assert.equal(room.projection.state.status.type, 'playing', 'the flag does not fall');
  await pass(2_000);
  assert.equal(moves(), 3);
  const clock = room.projection.clock!;
  assert.ok(clock.remainingMs.black > 4_000, `charged for the load: ${clock.remainingMs.black}`);
  assert.equal(clock.activeColor, 'white');
  // The log replays to the same clock, and the human's own clock still counts.
  assert.deepEqual(replayTenantEvents(goTenant, room.events).clock, clock);
  await pass(6_000);
  assert.deepEqual(room.projection.state.status, {
    type: 'finished',
    winner: 'black',
    reason: 'timeout',
  });
});

test('a process that dies mid-game is waited for when its restart outlasts the move', async (t) => {
  const { provider, spawns } = loadingProvider(8_000, 1);
  const { room, moves, pass } = await loadingRoom(t, 'go_restart', provider, {
    timeControl: { initialMs: 600_000, incrementMs: 0 },
    moves: ['E5', 'G7'],
  });
  await pass(30_000);
  assert.equal(room.projection.state.status.type, 'playing');
  assert.equal(moves(), 3);
  assert.equal(spawns(), 2);
});

test('an engine that never loads still ends the game', async (t) => {
  const { provider } = loadingProvider(null);
  const { room, pass } = await loadingRoom(t, 'go_dead', provider, {
    timeControl: { initialMs: 600_000, incrementMs: 0 },
  });
  await pass(45_000);
  assert.deepEqual(room.projection.state.status, {
    type: 'aborted',
    reason: 'engine-unavailable',
  });
});
