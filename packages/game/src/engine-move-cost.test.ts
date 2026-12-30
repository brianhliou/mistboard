import assert from 'node:assert/strict';
import test from 'node:test';
import { CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS } from './chinese-checkers-levels.js';
import {
  ENGINE_CLOCK_MOVES,
  ENGINE_SAFE_MOVE_MS,
  engineAffordsClock,
  engineMoveCost,
} from './engine-move-cost.js';
import {
  CUSTOM_INCREMENT_STEPS_MS,
  CUSTOM_INITIAL_STEPS_MS,
  engineIncrementFloor,
  isAllowedEngineTimeControl,
  playableEngineTimeControl,
  TIME_CONTROLS,
} from './time-controls.js';
import { CHINESE_CHECKERS_DEFAULT_RULES } from './variants-chinese-checkers.js';

const clock = (minutes: number, seconds: number) => ({
  initialMs: minutes * 60_000,
  incrementMs: seconds * 1_000,
});
const allowed = (gameSpecId: string, engineId: string, minutes: number, seconds: number) =>
  isAllowedEngineTimeControl(gameSpecId, clock(minutes, seconds), engineId);

test('KataGo Jungle takes the clocks it can play 300 moves on', () => {
  const plays = (minutes: number, seconds: number) =>
    allowed('jungle', 'katago-jungle', minutes, seconds);
  assert.deepEqual(
    [plays(1, 1), plays(0.5, 1), plays(5, 0), plays(10, 0)],
    [true, true, true, true],
  );
  assert.deepEqual(
    [plays(0.5, 0), plays(1, 0), plays(3, 0), plays(4, 0)],
    [false, false, false, false],
  );
  // Every preset stays open to it, so its default does too.
  for (const tc of TIME_CONTROLS) {
    assert.equal(isAllowedEngineTimeControl('jungle', tc, 'katago-jungle'), true, tc.id);
  }
});

test('the rule: the increment pays for the move, or the start covers 300 of the rest', () => {
  const cost = { fastestMs: 1_000 };
  assert.equal(engineAffordsClock(cost, { initialMs: 30_000, incrementMs: 1_000 }), true);
  assert.equal(engineAffordsClock(cost, { initialMs: 299_999, incrementMs: 0 }), false);
  assert.equal(engineAffordsClock(cost, { initialMs: 300_000, incrementMs: 0 }), true);
  assert.equal(engineAffordsClock({ ...cost, moves: 100 }, clock(2, 0)), true);
  assert.equal(engineAffordsClock({ ...cost, moves: 121 }, clock(2, 0)), false);
  assert.equal(ENGINE_CLOCK_MOVES, 300);
  // A bot no person can outpace is offered every clock, whatever 300 moves cost it.
  assert.equal(engineAffordsClock({ fastestMs: ENGINE_SAFE_MOVE_MS }, clock(0.5, 0)), true);
  assert.equal(engineAffordsClock({ fastestMs: ENGINE_SAFE_MOVE_MS + 1 }, clock(0.5, 0)), false);
});

test('an engine nobody measured, or none named, is not held to a cost', () => {
  assert.equal(engineMoveCost('somebody-elses-bot'), null);
  assert.equal(engineMoveCost('not-katago-jungle'), null);
  assert.equal(allowed('jungle', 'somebody-elses-bot', 1, 0), true);
  assert.equal(isAllowedEngineTimeControl('jungle', clock(1, 0)), true);
  assert.equal(isAllowedEngineTimeControl('jungle', clock(1, 0), null), true);
});

test('naming the engine never widens the Fog floor', () => {
  for (const [spec, engineId] of [
    ['dark-chess', 'python-v2-v1.6'],
    ['dark-xiangqi', 'python-fdx-v1.1'],
  ] as const) {
    for (const initialMs of CUSTOM_INITIAL_STEPS_MS) {
      for (const incrementMs of CUSTOM_INCREMENT_STEPS_MS) {
        const tc = { initialMs, incrementMs };
        assert.equal(
          isAllowedEngineTimeControl(spec, tc, engineId),
          isAllowedEngineTimeControl(spec, tc),
          `${spec} ${JSON.stringify(tc)}`,
        );
      }
    }
  }
});

test('the bounds the costs lean on are the ones the games enforce', () => {
  for (const engineId of CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS) {
    assert.equal(engineMoveCost(engineId)?.moves, CHINESE_CHECKERS_DEFAULT_RULES.maxPlies / 2);
  }
  // Half the plies the Go playouts allow a 9x9 game (go-bot.ts maxPlies).
  for (const engineId of ['go-bot-level-1', 'go-bot-level-8'])
    assert.equal(engineMoveCost(engineId)?.moves, Math.ceil((3 * 9 * 9) / 2));
});

test('every level of these three games takes every clock but one (#1485)', () => {
  const refused = (gameSpecId: string, engineIds: readonly string[]) =>
    engineIds.flatMap((engineId) =>
      CUSTOM_INITIAL_STEPS_MS.flatMap((initialMs) =>
        CUSTOM_INCREMENT_STEPS_MS.filter(
          (incrementMs) =>
            !isAllowedEngineTimeControl(gameSpecId, { initialMs, incrementMs }, engineId),
        ).map((incrementMs) => `${engineId} ${initialMs / 60_000}+${incrementMs / 1_000}`),
      ),
    );
  assert.deepEqual(refused('chinese-checkers', CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS), []);
  assert.deepEqual(refused('xiangqi-mahjong', ['misty-xiangqi-mahjong']), []);
  const go = Array.from({ length: 8 }, (_, i) => `go-bot-level-${i + 1}`);
  assert.deepEqual(refused('go', go), ['go-bot-level-8 0.5+0']);
});

test('the slider floor is the smallest step that is enough, and where it ends', () => {
  const floor = (engineId: string, minutes: number, gameSpecId = 'jungle') =>
    engineIncrementFloor(gameSpecId, engineId, minutes * 60_000);
  for (const minutes of [0.5, 1, 3, 4]) {
    assert.deepEqual(floor('katago-jungle', minutes), {
      incrementMs: 1_000,
      untilInitialMs: 5 * 60_000,
    });
  }
  assert.equal(floor('katago-jungle', 5), null);
  assert.equal(floor('misty-jungle-level-2', 0.5), null);
  assert.equal(engineIncrementFloor('jungle', undefined, 30_000), null);
  // A bot slower than a second a move needs more than one: a Fog bot's cost,
  // asked of a game that has no presets-only rule of its own.
  assert.deepEqual(floor('python-v2-v1.6', 1), {
    incrementMs: 5_000,
    untilInitialMs: 10 * 60_000,
  });
});

test('a clock carried over is raised to the nearest one the engine can play', () => {
  const playable = (minutes: number, seconds: number, engineId: string, spec = 'jungle') =>
    playableEngineTimeControl(spec, clock(minutes, seconds), engineId);
  assert.deepEqual(playable(1, 0, 'katago-jungle'), clock(1, 1));
  assert.deepEqual(playable(1, 1, 'katago-jungle'), clock(1, 1));
  assert.deepEqual(playable(10, 0, 'katago-jungle'), clock(10, 0));
  assert.deepEqual(playable(1, 0, 'misty-jungle-level-2'), clock(1, 0));
  // Fog bots take two presets: 5+0 is one step from 5+5, and 1+0 from neither.
  assert.deepEqual(playable(5, 0, 'python-v2-v1.6', 'dark-chess'), clock(5, 5));
  assert.deepEqual(playable(1, 0, 'python-v2-v1.6', 'dark-chess'), clock(10, 5));
});
