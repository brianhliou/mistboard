import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BANQI_PLAYABLE_ENGINES } from './banqi-engine.js';
import {
  botLadderFor,
  pickCalibrationPairing,
  pickContentPairing,
  pickPairing,
  xiangqiBotLadder,
} from './bot-vs-bot-pairing.js';
import { mistyDuckEngineAvailable, mistyDuckEngineTierFor } from './duck-xiangqi-misty-engine.js';
import { FIRST_PARTY_BOT_PROFILES, firstPartyBotForEngine } from './first-party-bots.js';
import { JIEQI_ABJCHESS_ENGINE_ID, JIEQI_JQE_ENGINE_ID } from './jieqi-engine.js';

const LADDER = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']; // 9 rungs

// Deterministic rng from a fixed sequence (cycles).
function seqRng(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length]!;
}

test('the live ladder is the 9 public rungs, strength-ascending', () => {
  const ladder = xiangqiBotLadder();
  assert.equal(ladder.length, 9);
  assert.equal(ladder.filter((id) => id.startsWith('fairy-stockfish-xiangqi-level-')).length, 8);
  assert.ok(ladder[ladder.length - 1]!.includes('pikafish'));
});

test('content pairing only draws from the top rungs', () => {
  const top = new Set(['r6', 'r7', 'r8']); // top 3 of a 9-rung ladder
  for (let i = 0; i < 50; i++) {
    const rng = seqRng([i / 50, ((i * 7) % 50) / 50]);
    const p = pickContentPairing(rng, LADDER);
    assert.ok(top.has(p.redEngineId), `red ${p.redEngineId} not in top`);
    assert.ok(top.has(p.blackEngineId), `black ${p.blackEngineId} not in top`);
  }
});

test('content pairing allows mirrors', () => {
  // Both weightedPick draws land on the strongest rung.
  const p = pickContentPairing(seqRng([0.999, 0.999]), LADDER);
  assert.equal(p.redEngineId, 'r8');
  assert.equal(p.blackEngineId, 'r8');
});

test('calibration pairing is never a mirror', () => {
  for (let i = 0; i < 200; i++) {
    const rng = seqRng([(i % 9) / 9, (i % 10) / 10, (i % 3) / 3, (i % 2) / 2]);
    const p = pickCalibrationPairing(rng, LADDER);
    assert.notEqual(p.redEngineId, p.blackEngineId);
    assert.ok(LADDER.includes(p.redEngineId));
    assert.ok(LADDER.includes(p.blackEngineId));
  }
});

test('calibration pairing favours near neighbours', () => {
  // i picked mid-ladder, delta roll < 0.7 → ±1, direction down.
  const p = pickCalibrationPairing(seqRng([4 / 9, 0.1, 0.99]), LADDER);
  const gap = Math.abs(LADDER.indexOf(p.redEngineId) - LADDER.indexOf(p.blackEngineId));
  assert.equal(gap, 1);
});

test('calibration pairing needs at least two rungs', () => {
  assert.throws(() => pickCalibrationPairing(seqRng([0]), ['solo']));
});

test('pickPairing routes by calibration ratio', () => {
  // ratio 0 → always content; ratio 1 → always calibration.
  assert.equal(pickPairing(seqRng([0.5, 0.9, 0.9]), LADDER, 0).lane, 'content');
  assert.equal(pickPairing(seqRng([0.0, 0.5, 0.5, 0.5]), LADDER, 1).lane, 'calibration');
});

test('each variant ladder is the engines its first-party bots play, and only its own', () => {
  for (const variant of [
    'xiangqi',
    'jieqi',
    'duck-xiangqi',
    'crazyhouse-xiangqi',
    'fortress-xiangqi',
    'banqi',
    'jungle',
  ]) {
    const ladder = botLadderFor(variant);
    assert.ok(ladder, variant);
    // jqe is held behind MISTBOARD_JQE_ENABLED (off here); the test below covers it.
    const fronted = FIRST_PARTY_BOT_PROFILES.filter((bot) => !bot.offLadder)
      .map((bot) => bot.engines[variant])
      .filter((id): id is string => typeof id === 'string' && id !== JIEQI_JQE_ENGINE_ID)
      // Misty's Duck Xiangqi is offered only where installed (duck-xiangqi-misty-engine.test.ts).
      .filter((id) => !mistyDuckEngineTierFor(id) || mistyDuckEngineAvailable(id));
    // Every offered bot is on the ladder...
    for (const id of fronted) assert.ok(ladder.includes(id), `${variant}: ${id} missing`);
    // ...and every rung is one.
    for (const id of ladder) {
      const bot = firstPartyBotForEngine(id);
      assert.ok(bot && Object.hasOwn(bot.engines, variant), `${variant}: ${id} is no bot's`);
    }
    const expected = variant === 'banqi' ? BANQI_PLAYABLE_ENGINES.map((tier) => tier.id) : fronted;
    assert.deepEqual(new Set(ladder), new Set(expected), variant);
  }
  // The worst-move bot is a first-party bot but never a rung.
  assert.ok(!botLadderFor('xiangqi')!.includes('fairy-stockfish-xiangqi-worst'));
  assert.ok(botLadderFor('jungle-flip')!.includes('misty-jungle-flip'));
  assert.ok(!botLadderFor('jungle-flip')!.includes('misty-jungle-flip-level-7'));
  // No ladder, no fallback: a variant without one answers null, not xiangqi's.
  assert.equal(botLadderFor('crossroads-chess'), null);
  assert.equal(botLadderFor('constructor'), null);
});

test('the jieqi EvE ladder schedules jqe only while MISTBOARD_JQE_ENABLED is on, under AB-JChess', () => {
  const prior = process.env.MISTBOARD_JQE_ENABLED;
  try {
    delete process.env.MISTBOARD_JQE_ENABLED;
    const off = botLadderFor('jieqi')!;
    assert.ok(!off.includes(JIEQI_JQE_ENGINE_ID));
    assert.equal(off.at(-1), JIEQI_ABJCHESS_ENGINE_ID);
    process.env.MISTBOARD_JQE_ENABLED = '1';
    const on = botLadderFor('jieqi')!;
    // AB-JChess-20261031 took the top back from jqe (2026-10-31): jqe is one rung under it.
    assert.deepEqual(on.slice(-2), [JIEQI_JQE_ENGINE_ID, JIEQI_ABJCHESS_ENGINE_ID]);
    assert.deepEqual(
      on.filter((id) => id !== JIEQI_JQE_ENGINE_ID),
      off,
    );
  } finally {
    if (prior === undefined) delete process.env.MISTBOARD_JQE_ENABLED;
    else process.env.MISTBOARD_JQE_ENABLED = prior;
  }
});

test('retired atomic has no scheduled bot ladder', () => {
  assert.equal(botLadderFor('atomic-xiangqi'), null);
});
