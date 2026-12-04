// The win rule on the setup stamp (#1232, decided 2026-12-04). New rooms stamp
// `winRule: 'all-pieces-home'` beside the deadline; a stored game whose stamp
// has no `winRule` was played under 'filled-target', the rule every earlier
// game used, and replays under it; an unknown value is refused, never read as
// another rule.
//
// Planted failure: the line below ends at ply 5 under filled-target (Red fills
// Blue's corner around Blue's own pieces) and is still in progress under
// all-pieces-home. If replay took the win rule from today's default instead of
// the stamp, the "replays an old-rule finish as finished" case fails.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  chineseCheckersKernelState,
} from '@mistboard/game';
import {
  type ChineseCheckersEvent,
  chineseCheckersRulesFromSetup,
  chineseCheckersTenant,
  createChineseCheckersSetup,
} from './chinese-checkers-tenant.js';
import { createTenantRuntimeRoom, replayTenantEvents } from './variant-tenant/runtime.js';

const ROOM_ID = 'ccp_winrule-1';
/** Red wins at ply 5 under filled-target; plays on under all-pieces-home. */
const OLD_FINISH: ChineseCheckersMove[] = '8-12 43-34 1-17 34-29 12-43'.split(' ').map((m) => {
  const [from, to] = m.split('-').map(Number) as [number, number];
  return { from, to };
});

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

test('a new room is stamped with all-pieces-home beside the deadline', () => {
  assert.deepEqual(createChineseCheckersSetup(), {
    homeDeadlineMove: 50,
    winRule: 'all-pieces-home',
  });
  const created = createTenantRuntimeRoom(chineseCheckersTenant, ROOM_ID, { now: 1_000 });
  assert.ok(created.ok);
  const first = created.room.events[0] as { setup?: unknown };
  assert.deepEqual(first.setup, { homeDeadlineMove: 50, winRule: 'all-pieces-home' });
  assert.equal(created.room.projection.state.rules.winRule, 'all-pieces-home');
});

test('reads the win rule: stamped, absent as filled-target, unknown refused', () => {
  assert.equal(
    chineseCheckersRulesFromSetup({ homeDeadlineMove: 50, winRule: 'all-pieces-home' }).winRule,
    'all-pieces-home',
  );
  assert.equal(
    chineseCheckersRulesFromSetup({ homeDeadlineMove: 50, winRule: 'filled-target' }).winRule,
    'filled-target',
  );
  // Every game before 2026-12-04 was stamped without it, or not at all.
  assert.equal(chineseCheckersRulesFromSetup({ homeDeadlineMove: 50 }).winRule, 'filled-target');
  assert.equal(chineseCheckersRulesFromSetup({ homeDeadlineMove: null }).winRule, 'filled-target');
  assert.equal(chineseCheckersRulesFromSetup(undefined).winRule, 'filled-target');
  assert.equal(chineseCheckersRulesFromSetup(null).winRule, 'filled-target');
  for (const bad of [
    { homeDeadlineMove: 50, winRule: 'most-pieces-home' },
    { homeDeadlineMove: 50, winRule: null },
    { homeDeadlineMove: 50, winRule: 1 },
    { homeDeadlineMove: 50, winRule: '' },
  ]) {
    assert.throws(() => chineseCheckersRulesFromSetup(bad), /invalid setup/, JSON.stringify(bad));
  }
});

test('replays an old-rule finish as finished when the stamp has no win rule', () => {
  for (const setup of [{ homeDeadlineMove: 50 }, undefined]) {
    const projection = replayTenantEvents(chineseCheckersTenant, log(OLD_FINISH, setup));
    assert.equal(projection.state.rules.winRule, 'filled-target');
    const kernel = chineseCheckersKernelState(projection.state);
    assert.deepEqual(
      kernel.status,
      { type: 'finished', winner: 'red', reason: 'home' },
      JSON.stringify(setup),
    );
  }
});

test('the same line under a new stamp is still in progress', () => {
  const projection = replayTenantEvents(
    chineseCheckersTenant,
    log(OLD_FINISH, createChineseCheckersSetup()),
  );
  assert.equal(projection.state.rules.winRule, 'all-pieces-home');
  assert.equal(chineseCheckersKernelState(projection.state).status.type, 'playing');
  assert.equal(projection.state.ply, OLD_FINISH.length);
});

test('an unknown win rule does not replay as another rule set', () => {
  assert.throws(() =>
    replayTenantEvents(
      chineseCheckersTenant,
      log(OLD_FINISH, { homeDeadlineMove: 50, winRule: 'most-pieces-home' }),
    ),
  );
});
