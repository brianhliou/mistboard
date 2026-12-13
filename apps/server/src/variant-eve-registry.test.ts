// Conformance: every variant that offers a bot ladder can be rated.
//
// The fortress and duck ladders shipped with tiers nobody had measured because
// the EvE runner only knew standard xiangqi. This test makes that impossible to
// repeat: a first-party bot profile that maps a variant to an engine, or a
// registry entry that names a Fairy-Stockfish rung for a variant, fails the
// build until variant-eve-registry.ts has an adapter for that variant.

import assert from 'node:assert/strict';
import test from 'node:test';
import { knownEngineIds, loadEngine } from './engine-registry.js';
import { eveGameVisibility, eveTermination } from './engine-runner.js';
import { FIRST_PARTY_BOT_PROFILES } from './first-party-bots.js';
import {
  EVE_VARIANT_IDS,
  eveAdapterFor,
  eveRoomId,
  eveWorkerCapabilities,
} from './variant-eve-registry.js';

// Bots whose engines are not UCI ladders the EvE runner plays (the python-worker
// dark-chess engines, the Misty variant engines). Each needs its own reason.
const NOT_EVE_RATED_VARIANTS: ReadonlyMap<string, string> = new Map([
  [
    'atomic-xiangqi',
    'retired; historical bot and engine catalogue entries remain until #811 cleanup',
  ],
  ['dark-chess', 'python-worker engine; rated by the dark-chess EvE runner, not a tenant adapter'],
  ['dark-xiangqi', 'Misty DXQ, engine-service; no UCI ladder to round-robin'],
  [
    'xiangqi-mahjong',
    'one in-process heuristic tile bot over a four-hand match; no ladder, nothing to rank it against',
  ],
]);

// Variants with an adapter that plays scheduled data games (#488) but that is
// NOT ladder-rated: no random floor, so no anchor, so no job of theirs can carry
// a rating_policy and nothing reaches the Elo report. Each needs its reason.
const EVE_DATA_ONLY_VARIANTS: ReadonlyMap<string, string> = new Map([
  [
    'jungle',
    'KataGo over Misty plus two retired Misty levels, no random floor yet; never ladder-rated',
  ],
  [
    'go',
    'people play it against each other and the bot (#1231), but the bot ladder has no random floor and no published ratings',
  ],
  [
    'chinese-checkers',
    'unlaunched (#1232); L1 already scores ~0.96 against random, so the L4 = random+400 anchor cannot hold; ladder left open',
  ],
]);

test('data-only adapters have no random floor, so nothing can rate them', () => {
  for (const variant of EVE_VARIANT_IDS) {
    const adapter = eveAdapterFor(variant)!;
    if (EVE_DATA_ONLY_VARIANTS.has(variant)) {
      assert.equal(adapter.randomEngineId, undefined, `${variant} must not have a rating anchor`);
    } else {
      assert.ok(adapter.randomEngineId, `${variant}: a rated adapter needs its random floor`);
    }
  }
  for (const variant of EVE_DATA_ONLY_VARIANTS.keys()) {
    assert.ok(eveAdapterFor(variant), `${variant} is listed data-only but has no adapter`);
  }
});

test('binary-backed adapters ask workers for their engine, and the worker probes it', () => {
  assert.equal(eveAdapterFor('ffq-banqi')?.requiredCapability, 'ffq_banqi_engine');
  assert.equal(eveAdapterFor('banqi')?.requiredCapability, 'banqi_engine');
  assert.equal(eveAdapterFor('gomoku')?.requiredCapability, 'gomoku_engine');
  assert.equal(eveAdapterFor('jungle')?.requiredCapability, 'jungle_engine');
  assert.equal(eveAdapterFor('jungle-flip')?.requiredCapability, 'jungle_flip_engine');
  assert.equal(
    eveAdapterFor('three-kingdoms-banqi')?.requiredCapability,
    'three_kingdoms_banqi_engine',
  );
  const capabilities = eveWorkerCapabilities();
  assert.deepEqual(Object.keys(capabilities).sort(), [
    'banqi_engine',
    'ffq_banqi_engine',
    'gomoku_engine',
    'jungle_engine',
    'jungle_flip_engine',
    'three_kingdoms_banqi_engine',
  ]);
  for (const value of Object.values(capabilities)) assert.equal(typeof value, 'boolean');
  // A missing binary is false, never an error: point both resolvers at nothing.
  const saved = {
    banqi: process.env.MISTBOARD_BANQI_ENGINE_PATH,
    jungle: process.env.MISTBOARD_JUNGLE_ENGINE_PATH,
    flip: process.env.MISTBOARD_JUNGLE_FLIP_ENGINE_PATH,
    ffq: process.env.MISTBOARD_FFQ_BANQI_ENGINE_PATH,
    tk: process.env.MISTBOARD_THREE_KINGDOMS_BANQI_ENGINE_PATH,
    rapfi: process.env.RAPFI_BIN,
  };
  process.env.MISTBOARD_FFQ_BANQI_ENGINE_PATH = '/nonexistent/ffq-banqi-engine';
  process.env.MISTBOARD_BANQI_ENGINE_PATH = '/nonexistent/banqi-engine';
  process.env.MISTBOARD_JUNGLE_ENGINE_PATH = '/nonexistent/jungle-engine';
  process.env.MISTBOARD_JUNGLE_FLIP_ENGINE_PATH = '/nonexistent/jungle-flip-engine';
  process.env.MISTBOARD_THREE_KINGDOMS_BANQI_ENGINE_PATH = '/nonexistent/three-kingdoms-engine';
  process.env.RAPFI_BIN = '/nonexistent/rapfi';
  try {
    assert.deepEqual(eveWorkerCapabilities(), {
      banqi_engine: false,
      ffq_banqi_engine: false,
      gomoku_engine: false,
      jungle_engine: false,
      jungle_flip_engine: false,
      three_kingdoms_banqi_engine: false,
    });
  } finally {
    for (const [key, value] of [
      ['RAPFI_BIN', saved.rapfi],
      ['MISTBOARD_FFQ_BANQI_ENGINE_PATH', saved.ffq],
      ['MISTBOARD_BANQI_ENGINE_PATH', saved.banqi],
      ['MISTBOARD_JUNGLE_ENGINE_PATH', saved.jungle],
      ['MISTBOARD_JUNGLE_FLIP_ENGINE_PATH', saved.flip],
      ['MISTBOARD_THREE_KINGDOMS_BANQI_ENGINE_PATH', saved.tk],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('every first-party bot variant has an EvE adapter or a stated reason not to', () => {
  const missing: string[] = [];
  for (const profile of FIRST_PARTY_BOT_PROFILES) {
    for (const variant of Object.keys(profile.engines)) {
      if (eveAdapterFor(variant)) continue;
      if (NOT_EVE_RATED_VARIANTS.has(variant)) continue;
      missing.push(`${profile.id} -> ${variant}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    `these bot variants cannot be rated: ${missing.join(', ')}. Add a VariantEveAdapter to ` +
      'apps/server/src/variant-eve-registry.ts, or a reason to NOT_EVE_RATED_VARIANTS in ' +
      'variant-eve-registry.test.ts',
  );
});

test('NOT_EVE_RATED_VARIANTS excuses only bot variants that still lack an adapter', () => {
  // An excuse left behind after its variant gained an adapter, or lost its
  // bot, reads as a live decision and would quietly excuse the next rename.
  const botVariants = new Set(
    FIRST_PARTY_BOT_PROFILES.flatMap((profile) => Object.keys(profile.engines)),
  );
  const stale = [...NOT_EVE_RATED_VARIANTS.keys()].filter(
    (variant) => eveAdapterFor(variant) !== null || !botVariants.has(variant),
  );
  assert.deepEqual(
    stale,
    [],
    `stale NOT_EVE_RATED_VARIANTS entries: ${stale.join(', ')}. Delete them from ` +
      'variant-eve-registry.test.ts (the variant has an adapter now, or no first-party bot).',
  );
});

test('every Fairy-Stockfish registry rung belongs to a variant with an adapter that knows it', () => {
  const orphans: string[] = [];
  for (const engineId of knownEngineIds()) {
    const engine = loadEngine(engineId);
    if (engine.config.kind !== 'fairy-stockfish') continue;
    // Temporary catalogue entries for historical games; never executable by EvE.
    if (engine.gameSpecId === 'atomic-xiangqi') continue;
    const adapter = eveAdapterFor(engine.gameSpecId);
    if (!adapter || adapter.tierFor(engineId) === null) orphans.push(engineId);
  }
  assert.deepEqual(orphans, []);
});

test('every adapter ladder and random floor is in the engine registry', () => {
  // The tournament enqueue resolves engines through loadEngine, so a rung the
  // registry does not know cannot be queued even if the adapter plays it.
  const known = new Set<string>(knownEngineIds());
  for (const variant of EVE_VARIANT_IDS) {
    const adapter = eveAdapterFor(variant)!;
    if (adapter.randomEngineId) {
      assert.ok(known.has(adapter.randomEngineId), `${adapter.randomEngineId} not registered`);
      assert.equal(loadEngine(adapter.randomEngineId).gameSpecId, variant);
    }
  }
  for (const engineId of knownEngineIds()) {
    const engine = loadEngine(engineId);
    if (engine.config.kind !== 'fairy-stockfish') continue;
    assert.ok(engine.gameSpecId, `${engineId} has no gameSpecId`);
  }
});

test('EvE room ids sit under the tenant prefix', () => {
  assert.equal(eveRoomId(eveAdapterFor('xiangqi')!, 'task1'), 'xq_eve_task1');
  assert.equal(eveRoomId(eveAdapterFor('fortress-xiangqi')!, 'task1'), 'fxq_eve_task1');
  assert.equal(eveRoomId(eveAdapterFor('duck-xiangqi')!, 'task1'), 'dkx_eve_task1');
  assert.equal(eveRoomId(eveAdapterFor('three-kingdoms-banqi')!, 'task1'), 'tkb_eve_task1');
  assert.equal(eveRoomId(eveAdapterFor('jungle-flip')!, 'task1'), 'jgf_eve_task1');
  assert.equal(eveRoomId(eveAdapterFor('gomoku')!, 'task1'), 'gmk_eve_task1');
  assert.equal(eveRoomId(eveAdapterFor('chinese-checkers')!, 'task1'), 'ccp_eve_task1');
  assert.equal(eveAdapterFor('crossroads-chess'), null);
});

test('EvE rows store terminations the games table accepts, and only a public ask is public', () => {
  // jieqi's kernel ends a game on 'no-capture-clock'; the column's allowlist
  // spells it 'progress-clock' (games_termination_check), as a live room stores it.
  const jieqi = eveAdapterFor('jieqi')!;
  assert.equal(eveTermination(jieqi, 'no-capture-clock'), 'progress-clock');
  assert.equal(eveTermination(jieqi, 'checkmate'), 'checkmate');
  assert.equal(eveTermination(jieqi, 'truncated'), 'truncated');
  assert.equal(eveTermination(eveAdapterFor('xiangqi')!, 'checkmate'), 'checkmate');

  assert.equal(eveGameVisibility({ visibility: 'public' }), 'public');
  assert.equal(eveGameVisibility({}), 'link');
  assert.equal(eveGameVisibility({ visibility: 'unlisted' }), 'link');
  assert.equal(eveGameVisibility({ visibility: 'PUBLIC' }), 'link');
});

test('retired atomic cannot be run by EvE even while its catalogue remains', () => {
  assert.equal(eveAdapterFor('atomic-xiangqi'), null);
  assert.ok(!EVE_VARIANT_IDS.includes('atomic-xiangqi'));
});

// A bot-vs-bot game plays the rules a live game plays. Live rooms stamp their rule
// version on the setup (xiangqi's 120-ply progress clock, jieqi's repetition and
// adjudication rule); an EvE setup that omits a stamp replays under the legacy rule
// (xiangqi ladders and the 2026-11-11 title match drew at 60 capture-free plies).
// The deal itself is random, so only the scalar stamps must match.
test('every EvE adapter stamps the rules its live tenant stamps', () => {
  for (const variant of EVE_VARIANT_IDS) {
    const adapter = eveAdapterFor(variant);
    assert.ok(adapter, variant);
    const rules = adapter.tenant.rules as { createSetup?: () => unknown };
    const live = rules.createSetup?.();
    if (live === undefined) continue;
    assert.ok(adapter.createSetup, `${variant}: live rooms stamp a setup, EvE rooms do not`);
    const eve = adapter.createSetup(1n) as Record<string, unknown>;
    if (live === null || typeof live !== 'object' || Array.isArray(live)) continue;
    for (const [key, value] of Object.entries(live)) {
      if (value !== null && typeof value === 'object') continue;
      // Gomoku's dealt turn varies with the opening, rather than stamping a rule.
      if (variant === 'gomoku' && key === 'turn') continue;
      assert.deepEqual(eve?.[key], value, `${variant}: EvE setup.${key}`);
    }
  }
});

test('every native Rapfi catalogue rung is executable by the Gomoku adapter', () => {
  const adapter = eveAdapterFor('gomoku');
  assert.ok(adapter);
  assert.deepEqual(adapter.colors, ['black', 'white']);
  for (const id of knownEngineIds()) {
    const engine = loadEngine(id);
    if (engine.config.kind !== 'rapfi-gomocup') continue;
    assert.deepEqual(adapter.tierFor(id), { id, movetimeMs: engine.config.movetime_ms });
  }
  assert.equal(adapter.randomEngineId, 'random-legal-gomoku');
});
