import assert from 'node:assert/strict';
import test from 'node:test';
import { botEngineVersion } from './bot-engine-versions.js';
import {
  GO_TOP_PASS_HEADROOM_MS,
  GO_TOP_SEARCH_CAP_MS,
  goBotDecisionPayload,
  goBotMoveBudget,
  goBotSearchCapMs,
  goKatagoFailureEvent,
} from './server-go-bots.js';
import { queueEngineDecision } from './variant-tenant/engine-decisions.js';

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

test('time spent waiting for the engine to start comes out of the bank', () => {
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
