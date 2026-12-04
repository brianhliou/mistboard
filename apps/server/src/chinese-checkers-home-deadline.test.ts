// The starting-corner deadline on the server (#1232): a new room is stamped
// with the default, a stored game replays under its own stamp, a game with no
// stamp (created before the deadline) replays with it off, and a malformed
// stamp is refused rather than replayed under other rules.
//
// Planted failure: the unstamped log below moves a piece back into Red's
// starting corner after Red's move 50, which the default rules refuse. If
// replay applied today's default instead of the stamp, the log would not
// replay and the "replays a game with no stamp" case fails.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersState,
  chineseCheckersKernelState,
  createChineseCheckersGame,
  randomChineseCheckersMove,
} from '@mistboard/game';
import {
  type ChineseCheckersEvent,
  chineseCheckersRulesFromSetup,
  chineseCheckersTenant,
  createChineseCheckersSetup,
} from './chinese-checkers-tenant.js';
import {
  createTenantRuntimeRoom,
  createTenantRuntimeRoomFromEvents,
  replayTenantEvents,
} from './variant-tenant/runtime.js';

const ROOM_ID = 'ccp_deadline-1';
// How a game with no stamp was played: no deadline, the filled-target win.
const NO_DEADLINE = {
  ...CHINESE_CHECKERS_DEFAULT_RULES,
  homeDeadlineMove: null,
  winRule: 'filled-target' as const,
};

/** Random moves with no deadline until, after Red's move 50, a move lands in
 *  the mover's own starting corner: legal then, illegal under the default. */
function lateReentry(): ChineseCheckersMove[] {
  for (let seed = 1; seed < 200; seed += 1) {
    let state: ChineseCheckersState = createChineseCheckersGame(NO_DEADLINE);
    const start = state.board.slice();
    const moves: ChineseCheckersMove[] = [];
    while (state.status.type === 'playing' && state.ply < 400) {
      const move = randomChineseCheckersMove(state, seed * 7919 + state.ply);
      if (!move) break;
      const mover = state.turn;
      const next = applyChineseCheckersMove(state, move);
      assert.ok(next.ok);
      moves.push(move);
      state = next.state;
      if (state.ply > 101 && start[move.to] === mover) return moves;
    }
  }
  throw new Error('no late re-entry found');
}

function log(moves: readonly ChineseCheckersMove[], setup?: unknown): ChineseCheckersEvent[] {
  const events: ChineseCheckersEvent[] = [
    {
      type: 'room-created',
      at: 1_000,
      roomId: ROOM_ID,
      gameSpecId: CHINESE_CHECKERS_SPEC_ID,
      creatorPreference: 'red',
      rated: false,
      ...(setup !== undefined ? { setup } : {}),
    } as ChineseCheckersEvent,
    { type: 'seat-assigned', at: 1_001, roomId: ROOM_ID, clientId: 'c-red', seat: 'red' },
    { type: 'seat-assigned', at: 1_002, roomId: ROOM_ID, clientId: 'c-blue', seat: 'blue' },
  ];
  moves.forEach((move, i) => {
    events.push({
      type: 'move-played',
      at: 2_000 + i,
      roomId: ROOM_ID,
      color: i % 2 === 0 ? 'red' : 'blue',
      move,
    });
  });
  return events;
}

test('a new room is stamped with the default deadline and plays under it', () => {
  assert.deepEqual(createChineseCheckersSetup(), {
    homeDeadlineMove: CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT,
    winRule: 'all-pieces-home',
  });
  assert.equal(CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT, 50);
  const created = createTenantRuntimeRoom(chineseCheckersTenant, ROOM_ID, { now: 1_000 });
  assert.ok(created.ok);
  const first = created.room.events[0];
  assert.equal(first?.type, 'room-created');
  assert.deepEqual((first as { setup?: unknown }).setup, {
    homeDeadlineMove: 50,
    winRule: 'all-pieces-home',
  });
  assert.equal(created.room.projection.state.rules.homeDeadlineMove, 50);
});

test('reads the stamp: present, absent as no deadline, malformed refused', () => {
  assert.equal(chineseCheckersRulesFromSetup({ homeDeadlineMove: 50 }).homeDeadlineMove, 50);
  assert.equal(chineseCheckersRulesFromSetup({ homeDeadlineMove: 30 }).homeDeadlineMove, 30);
  assert.equal(chineseCheckersRulesFromSetup({ homeDeadlineMove: null }).homeDeadlineMove, null);
  assert.equal(chineseCheckersRulesFromSetup(undefined).homeDeadlineMove, null);
  assert.equal(chineseCheckersRulesFromSetup(null).homeDeadlineMove, null);
  for (const bad of [
    {},
    { homeDeadlineMove: 0 },
    { homeDeadlineMove: 2.5 },
    { homeDeadlineMove: '50' },
    7,
  ]) {
    assert.throws(() => chineseCheckersRulesFromSetup(bad), /invalid setup/);
  }
});

test('replays a game with no stamp under no deadline, through a late re-entry', () => {
  const moves = lateReentry();
  const projection = replayTenantEvents(chineseCheckersTenant, log(moves));
  assert.equal(projection.state.rules.homeDeadlineMove, null);
  assert.equal(projection.state.ply, moves.length);
  const hydrated = createTenantRuntimeRoomFromEvents(chineseCheckersTenant, log(moves));
  assert.ok(hydrated.ok);
  assert.equal(hydrated.room.projection.state.ply, moves.length);
});

test('a stamped room refuses the same move back into the closed corner', () => {
  const moves = lateReentry();
  const before = createTenantRuntimeRoomFromEvents(
    chineseCheckersTenant,
    log(moves.slice(0, -1), { homeDeadlineMove: null }),
  );
  assert.ok(before.ok);
  const last = moves.at(-1)!;
  assert.equal(chineseCheckersTenant.rules.isLegalMove(before.room.projection.state, last), true);
  // The same position under the default stamp: replaying a no-deadline game's
  // first 100+ plies under a deadline would end it at the deadline, so build
  // the stamped state directly from the unstamped one.
  const stamped = {
    ...before.room.projection.state,
    rules: { ...before.room.projection.state.rules, homeDeadlineMove: 50 },
  };
  assert.equal(chineseCheckersTenant.rules.isLegalMove(stamped, last), false);
  assert.throws(
    () => chineseCheckersTenant.rules.applyMove(stamped, last),
    /illegal move .*home-closed/,
  );
});

test('a stamped game that leaves a piece home past move 50 ends by the deadline', () => {
  // Red never moves its tip piece (hole 0); Blue plays at random.
  let state: ChineseCheckersState = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const moves: ChineseCheckersMove[] = [];
  let seed = 1;
  while (state.status.type === 'playing') {
    let move = randomChineseCheckersMove(state, seed++);
    while (move && state.turn === 'red' && move.from === 0)
      move = randomChineseCheckersMove(state, seed++);
    assert.ok(move);
    moves.push(move);
    const next = applyChineseCheckersMove(state, move);
    assert.ok(next.ok);
    state = next.state;
  }
  assert.deepEqual(state.status, { type: 'finished', winner: 'blue', reason: 'home-deadline' });
  assert.equal(state.ply, 99);
  const projection = replayTenantEvents(
    chineseCheckersTenant,
    log(moves, createChineseCheckersSetup()),
  );
  const kernel = chineseCheckersKernelState(projection.state);
  assert.deepEqual(kernel.status, { type: 'finished', winner: 'blue', reason: 'home-deadline' });
  // Unstamped, the same moves are a game still in progress.
  const unstamped = replayTenantEvents(chineseCheckersTenant, log(moves));
  assert.equal(unstamped.state.status.type, 'playing');
});

test('a malformed stamp does not replay as another rule set', () => {
  const projection = (() => {
    try {
      return replayTenantEvents(chineseCheckersTenant, log([], { homeDeadlineMove: 0 }));
    } catch (error) {
      return error;
    }
  })();
  assert.ok(projection instanceof Error, 'a malformed stamp must not replay');
});
