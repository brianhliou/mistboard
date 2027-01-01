import assert from 'node:assert/strict';
import test from 'node:test';
import { DARK_XIANGQI_SPEC_ID, XIANGQI_SPEC_ID } from '@mistboard/game';
import { buildDarkXiangqiGameSummary, darkXiangqiTenant } from './dark-xiangqi-tenant.js';
import {
  ENGINE_FAILURE_ABORTED_REASON,
  engineFailureOutcome,
  terminationMatchesLog,
} from './engine-failure-abort.js';
import { DARK_XIANGQI_DEFAULT_ENGINE_ID } from './engines/registry.js';
import { buildTenantGameSummary } from './variant-tenant/events.js';
import { createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

// The three game-summary builders (variant-tenant/events.ts buildTenantGameSummary,
// dark-xiangqi-tenant.ts buildDarkXiangqiGameSummary, room-manager.ts
// buildGameSummary) all call this one function. The first tests pin the rule;
// the last two drive the first two builders (room-manager.test.ts has the third).

const voided = {
  abortedAs: { termination: 'engine-failure', abortedReason: ENGINE_FAILURE_ABORTED_REASON },
};

test('a bot that fails against a person loses, with the failure as the recorded cause', () => {
  // dxq_7ef3252b: Misty on black, "Abandonment - Red is victorious".
  assert.deepEqual(
    engineFailureOutcome({
      mode: 'pve',
      engineSeat: 'black',
      winner: 'red',
      reason: 'abandonment',
    }),
    { termination: 'engine-failure' },
  );
  assert.deepEqual(
    engineFailureOutcome({
      mode: 'pve',
      engineSeat: 'white',
      winner: 'black',
      reason: 'abandonment',
    }),
    { termination: 'engine-failure' },
  );
});

test('a bot that fails against a bot still voids the game', () => {
  assert.deepEqual(
    engineFailureOutcome({
      mode: 'eve',
      engineSeat: 'black',
      winner: 'red',
      reason: 'abandonment',
    }),
    voided,
  );
});

test('a person abandoning against a bot, or against a person, is a real result', () => {
  for (const args of [
    { mode: 'pve', engineSeat: 'black', winner: 'black' },
    { mode: 'pvp', engineSeat: null, winner: 'red' },
  ] as const) {
    assert.deepEqual(engineFailureOutcome({ ...args, reason: 'abandonment' }), {}, args.mode);
  }
});

test('never fires on a real result, whoever was playing', () => {
  for (const mode of ['pve', 'eve'] as const) {
    for (const reason of [
      'checkmate',
      'resignation',
      'timeout',
      'general-captured',
      'king-captured',
      'stalemate',
      'repetition',
      'dead-position',
    ]) {
      assert.deepEqual(
        engineFailureOutcome({ mode, engineSeat: 'black', winner: 'red', reason }),
        {},
        `${mode} ${reason}`,
      );
    }
    // A draw has no loser, so nothing was forfeited.
    for (const winner of [null, undefined]) {
      assert.deepEqual(
        engineFailureOutcome({ mode, engineSeat: 'black', winner, reason: 'abandonment' }),
        {},
      );
    }
  }
});

test('a stored engine failure matches only a log that ends in abandonment', () => {
  assert.equal(terminationMatchesLog('engine-failure', 'abandonment'), true);
  assert.equal(terminationMatchesLog('checkmate', 'checkmate'), true);
  assert.equal(terminationMatchesLog('engine-failure', 'resignation'), false);
  assert.equal(terminationMatchesLog('abandonment', 'engine-failure'), false);
  assert.equal(terminationMatchesLog('other', 'abandonment'), false);
});

function forfeitedGame(gameSpecId: string, botId: string, forfeits: 'red' | 'black'): never[] {
  const roomId = 'xq_bot_failed';
  return [
    { type: 'room-created', at: 1, roomId, gameSpecId },
    { type: 'seat-assigned', at: 2, roomId, clientId: 'person', seat: 'red' },
    { type: 'seat-assigned', at: 3, roomId, clientId: botId, seat: 'black' },
    { type: 'move-played', at: 4, roomId, color: 'red', move: { from: 'a4', to: 'a5' } },
    { type: 'seat-forfeited', at: 5, roomId, color: forfeits },
  ] as never[];
}

const builders = {
  generic: (forfeits: 'red' | 'black') => {
    const created = createTenantRuntimeRoomFromEvents(
      xiangqiTenant,
      forfeitedGame(XIANGQI_SPEC_ID, 'pikafish-xiangqi-level-8', forfeits),
    );
    assert.ok(created.ok);
    return buildTenantGameSummary(xiangqiTenant, created.room);
  },
  'fog xiangqi': (forfeits: 'red' | 'black') => {
    const created = createTenantRuntimeRoomFromEvents(
      darkXiangqiTenant,
      forfeitedGame(DARK_XIANGQI_SPEC_ID, DARK_XIANGQI_DEFAULT_ENGINE_ID, forfeits),
    );
    assert.ok(created.ok);
    return buildDarkXiangqiGameSummary(created.room);
  },
};

for (const [name, build] of Object.entries(builders)) {
  test(`${name} summary: the person wins when the bot fails, and nobody's rating moves`, () => {
    const summary = build('black');
    assert.equal(summary.mode, 'pve');
    assert.equal(summary.result, 'red-wins');
    assert.equal(summary.termination, 'engine-failure');
    assert.equal(summary.abortedAs, undefined);
    assert.equal(summary.rated, false);
  });

  test(`${name} summary: a person who abandons against a bot still loses`, () => {
    const summary = build('red');
    assert.equal(summary.result, 'black-wins');
    assert.equal(summary.termination, 'abandonment');
    assert.equal(summary.abortedAs, undefined);
  });
}
