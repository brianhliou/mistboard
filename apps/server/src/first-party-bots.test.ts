import assert from 'node:assert/strict';
import test from 'node:test';
import { CRAZYHOUSE_XIANGQI_PLAYABLE_ENGINES } from './crazyhouse-xiangqi-fsf-engine.js';
import { DUCK_XIANGQI_PLAYABLE_ENGINES } from './duck-xiangqi-fsf-engine.js';
import { FFQ_BANQI_ALL_ENGINE_TIERS } from './ffq-banqi-engine.js';
import {
  botEngineAttributions,
  FIRST_PARTY_BOT_PROFILES,
  firstPartyBotEngineFor,
  firstPartyBotForEngine,
  firstPartyBotForId,
  liveSeatEngineName,
  liveSeatProfileIdentity,
  MISTY_RELEVELLED_ENGINE_LEVELS,
  mistyLevelForEngine,
  persistedSeatDisplayName,
} from './first-party-bots.js';
import { FORTRESS_XIANGQI_PLAYABLE_ENGINES } from './fortress-xiangqi-fsf-engine.js';
import { JIEQI_PLAYABLE_ENGINES } from './jieqi-engine.js';
import { THREE_KINGDOMS_BANQI_ALL_ENGINE_TIERS } from './three-kingdoms-banqi-engine.js';
import { XIANGQI_PLAYABLE_ENGINES } from './xiangqi-engine-catalog.js';

test('Rapfi fronts the distinct strongest Gomoku engine without absorbing Levels 1-8', () => {
  const bot = firstPartyBotForId('rapfi');
  assert.ok(bot);
  assert.equal(bot.displayName, 'Rapfi');
  assert.deepEqual(bot.engines, { gomoku: 'rapfi-strongest' });
  assert.equal(bot.defaultGameSpecId, 'gomoku');
  assert.equal(firstPartyBotForEngine('rapfi-strongest'), bot);
  assert.equal(firstPartyBotEngineFor('rapfi', 'gomoku'), 'rapfi-strongest');
  assert.equal(firstPartyBotEngineFor('rapfi', 'xiangqi'), null);
  assert.ok(
    botEngineAttributions().some(
      (row) =>
        row.botId === 'rapfi' && row.variant === 'gomoku' && row.engineId === 'rapfi-strongest',
    ),
  );
  for (let level = 1; level <= 8; level += 1) {
    const id = `rapfi-level-${level}`;
    assert.equal(firstPartyBotForEngine(id)?.id, id);
    assert.equal(firstPartyBotEngineFor(id, 'gomoku'), id);
  }
  for (const id of ['rapfi-level-9', 'rapfi-strongest-extra', 'rapfi-random']) {
    assert.equal(firstPartyBotForEngine(id), null, id);
  }
});

test('Misty level snapshots resolve only engines offered for that variant', () => {
  for (const [variant, base] of [
    ['banqi', 'misty-banqi'],
    ['jungle-flip', 'misty-jungle-flip'],
  ]) {
    assert.equal(mistyLevelForEngine(variant!, base), 7);
    for (const level of [1, 2, 3, 4, 5, 6, 8]) {
      assert.equal(mistyLevelForEngine(variant!, `${base}-level-${level}`), level);
    }
    assert.equal(mistyLevelForEngine(variant!, null), null);
    assert.equal(mistyLevelForEngine(variant!, 'unknown'), null);
  }
  assert.equal(mistyLevelForEngine('banqi', 'misty-jungle-flip-level-1'), null);
  assert.equal(mistyLevelForEngine('jungle-flip', 'misty-banqi-level-1'), null);
  assert.equal(mistyLevelForEngine('dark-chess', 'python-v2-v1.6'), null);
});

test('Misty owns every Three Kingdoms and FFQ tier with its exact seat label and level', () => {
  for (const [variant, tiers] of [
    ['three-kingdoms-banqi', THREE_KINGDOMS_BANQI_ALL_ENGINE_TIERS],
    ['ffq-banqi', FFQ_BANQI_ALL_ENGINE_TIERS],
  ] as const) {
    assert.equal(firstPartyBotEngineFor('misty', variant), `misty-${variant}-level-4`);
    for (const tier of tiers) {
      assert.equal(firstPartyBotForEngine(tier.id)?.id, 'misty', tier.id);
      const label = tier.level === undefined ? 'Misty' : `Misty Level ${tier.level}`;
      assert.equal(
        liveSeatEngineName(tier.id, undefined, () => 'Old engine name'),
        label,
      );
      assert.equal(
        liveSeatEngineName(tier.id, 'misty', () => 'Old engine name'),
        label,
      );
      assert.equal(
        persistedSeatDisplayName({
          subjectType: 'bot',
          subjectId: 'misty',
          engineId: tier.id,
          displayName: 'Misty',
        }),
        label,
      );
      const retired = 'retired' in tier && tier.retired;
      if (!retired) assert.equal(mistyLevelForEngine(variant, tier.id), tier.level ?? null);
      const otherVariant = variant === 'ffq-banqi' ? 'three-kingdoms-banqi' : 'ffq-banqi';
      assert.equal(mistyLevelForEngine(otherVariant, tier.id), null);
    }
    for (const id of [
      `misty-${variant}-level-0`,
      `misty-${variant}-level-9`,
      `misty-${variant}-other`,
    ]) {
      assert.equal(firstPartyBotForEngine(id), null, id);
    }
  }
});

test('a re-levelled Fanfanqi id counts only under a level that plays at its strength (#1331)', () => {
  // Old L5-L8 (5k, 10k, 25k, 50k nodes) match no rung of the seven-level
  // ladder: L7 searches 1M nodes since 2026-12-17.
  const expected: Record<string, number | null> = {
    'misty-ffq-banqi-level-5': null,
    'misty-ffq-banqi-level-6': null,
    'misty-ffq-banqi-level-7': null,
    'misty-ffq-banqi-level-8': null,
  };
  for (const [engineId, level] of Object.entries(expected)) {
    assert.equal(mistyLevelForEngine('ffq-banqi', engineId), level, engineId);
  }
  assert.deepEqual(
    MISTY_RELEVELLED_ENGINE_LEVELS.map((row) => [row.engineId, row.level]),
    Object.entries(expected),
  );
  for (let level = 1; level <= 4; level += 1) {
    assert.equal(mistyLevelForEngine('ffq-banqi', `misty-ffq-banqi-level-${level}`), level);
  }
  for (const level of [5, 6, 7]) {
    assert.equal(
      mistyLevelForEngine('ffq-banqi', `misty-ffq-banqi-classical-level-${level}`),
      level,
    );
  }
});

test('the merged Misty identity fronts every house variant', () => {
  const misty = firstPartyBotForId('misty');
  assert.ok(misty);
  assert.equal(misty.displayName, 'Misty');
  assert.equal(firstPartyBotEngineFor('misty', 'dark-chess'), 'python-v2-v1.6');
  assert.equal(firstPartyBotEngineFor('misty', 'dark-xiangqi'), 'python-fdx-v1.4');
  assert.equal(firstPartyBotEngineFor('misty', 'banqi'), 'misty-banqi');
  assert.equal(firstPartyBotEngineFor('misty', 'jungle'), 'misty-jungle-level-2');
  assert.equal(firstPartyBotEngineFor('misty', 'jungle-flip'), 'misty-jungle-flip');
  assert.equal(firstPartyBotEngineFor('misty', 'xiangqi-mahjong'), 'misty-xiangqi-mahjong');
  // A variant Misty does not play resolves to null, never a guess.
  assert.equal(firstPartyBotEngineFor('misty', 'xiangqi'), null);

  // Pre-consolidation bot ids and retired engine versions keep resolving.
  for (const legacyId of ['misty-dark-chess', 'misty-dmx', 'misty-banqi']) {
    assert.equal(firstPartyBotForId(legacyId)?.id, 'misty', legacyId);
  }
  for (const engineId of [
    'python-v2-v1.0',
    'python-dmx-v1.0',
    // Superseded fog-xiangqi builds. Every finished dxq game was played on one
    // of these, so dropping any would strand its record on the bot profile.
    'python-fdx-v1.0',
    'python-fdx-v1.1',
    'python-fdx-v1.2',
    'python-fdx-v1.3',
    'misty-jungle-level-1',
    'misty-jungle-level-3',
  ]) {
    assert.equal(firstPartyBotForEngine(engineId)?.id, 'misty', engineId);
  }
});

test('the merged Pikafish identity fronts xiangqi and jieqi', () => {
  assert.equal(firstPartyBotEngineFor('pikafish', 'xiangqi'), 'pikafish-xiangqi-level-8');
  assert.equal(firstPartyBotEngineFor('pikafish', 'jieqi'), 'pikafish-jieqi-strongest');

  // Every retired Pikafish bot id and engine id lands on the merged identity.
  for (const legacyId of [
    'pika-jieqi',
    'pika-jieqi-amateur',
    'pika-jieqi-strongest',
    'pikafish-xiangqi',
    'pikafish-xiangqi-amateur',
    'pikafish-xiangqi-strongest',
    'pikafish-xiangqi-level-3',
  ]) {
    assert.equal(firstPartyBotForId(legacyId)?.id, 'pikafish', legacyId);
  }
  for (const engineId of [
    'pikafish-jieqi-amateur',
    'pikafish-jieqi-strongest',
    'pikafish-xiangqi-level-1',
    'pikafish-xiangqi-strongest',
  ]) {
    assert.equal(firstPartyBotForEngine(engineId)?.id, 'pikafish', engineId);
  }
});

test('live Jieqi seats keep every ladder label while linking to the bot identity', () => {
  for (const tier of JIEQI_PLAYABLE_ENGINES) {
    const bot = firstPartyBotForEngine(tier.id);
    assert.ok(bot, tier.id);
    for (const pveBotId of [undefined, bot.id, ...(bot.legacyBotIds ?? [])]) {
      assert.equal(
        liveSeatEngineName(tier.id, pveBotId, () => tier.name),
        tier.name,
      );
      assert.deepEqual(liveSeatProfileIdentity(tier.id, null, pveBotId), { botId: bot.id });
    }
  }
});

test('live seat labels preserve other bot brands, historical tiers and unknown engines', () => {
  assert.equal(
    liveSeatEngineName('pikafish-xiangqi-level-8', 'pikafish', () => 'Tier'),
    'Pikafish',
  );
  assert.equal(
    liveSeatEngineName('pikafish-jieqi-amateur', 'pikafish', () => 'Old tier'),
    'Pikafish',
  );
  assert.equal(
    liveSeatEngineName('python-v2-v1.6', 'misty', () => 'Misty 1.6'),
    'Misty',
  );
  assert.equal(
    liveSeatEngineName('unregistered', undefined, () => 'Custom engine'),
    'Custom engine',
  );
});

test('a finished bot seat stored with the bare bot name reads back with its rung', () => {
  // jq_597a12a4-0994-4e09-b2b0-3c3331c1ce0e stored black as "Pikafish" with
  // engine pikafish-jieqi-strongest; the room had shown "Pikafish Level 8".
  const stored = {
    displayName: 'Pikafish',
    subjectType: 'bot',
    subjectId: 'pikafish',
    engineId: 'pikafish-jieqi-strongest',
  };
  assert.equal(persistedSeatDisplayName(stored), 'Pikafish Level 8');
  // A xiangqi seat stored as "Pikafish Level 8" (10-23 to this fix) reads plain.
  assert.equal(
    persistedSeatDisplayName({
      ...stored,
      displayName: 'Pikafish Level 8',
      engineId: 'pikafish-xiangqi-level-8',
    }),
    'Pikafish',
  );
  // A legacy bot id still resolves to the merged profile.
  assert.equal(
    persistedSeatDisplayName({ ...stored, subjectId: 'pika-jieqi-strongest' }),
    'Pikafish Level 8',
  );
  // No rung recorded (pre-migration-148 seat) or no rung label: the stored name.
  assert.equal(persistedSeatDisplayName({ ...stored, engineId: null }), 'Pikafish');
  assert.equal(
    persistedSeatDisplayName({ ...stored, engineId: 'pikafish-jieqi-amateur' }),
    'Pikafish',
  );
  assert.equal(
    persistedSeatDisplayName({
      displayName: 'Misty',
      subjectType: 'bot',
      subjectId: 'misty',
      engineId: 'python-v2-v1.6',
    }),
    'Misty',
  );
  // Only bot seats are renamed: a human called "Pikafish" stays as typed.
  assert.equal(
    persistedSeatDisplayName({ ...stored, subjectType: 'user', subjectId: 'user-1' }),
    'Pikafish',
  );
  assert.equal(
    persistedSeatDisplayName({
      displayName: 'Pikafish',
      subjectType: 'engine-version',
      subjectId: 'pikafish-jieqi-strongest',
    }),
    'Pikafish',
  );
});

test('old Three Kingdoms engine seats read short names without changing their identity', () => {
  const cases = [
    ['misty-three-kingdoms-banqi', 'MistyThreeKingdomsBanqi', 'Misty'],
    ...Array.from({ length: 8 }, (_, index) => {
      const level = index + 1;
      return [
        `misty-three-kingdoms-banqi-level-${level}`,
        `MistyThreeKingdomsBanqi level ${level}`,
        `Misty Level ${level}`,
      ];
    }),
  ];
  for (const [subjectId, displayName, expected] of cases) {
    const stored = { subjectType: 'engine-version', subjectId, displayName };
    const before = { ...stored };
    assert.equal(persistedSeatDisplayName(stored), expected);
    // Recognized engine identity is enough even if its recorded name differs.
    assert.equal(persistedSeatDisplayName({ ...stored, displayName: 'Old build' }), expected);
    // The exact old name also works when its engine id is no longer recognized.
    assert.equal(persistedSeatDisplayName({ ...stored, subjectId: null }), expected);
    assert.deepEqual(stored, before);
    for (const subjectType of ['user', 'guest', 'manual', 'imported', 'bot']) {
      assert.equal(persistedSeatDisplayName({ ...stored, subjectType }), displayName);
    }
  }
  assert.equal(
    persistedSeatDisplayName({
      displayName: 'MistyThreeKingdomsBanqi fan',
      subjectType: 'engine-version',
      subjectId: 'unknown-engine',
    }),
    'MistyThreeKingdomsBanqi fan',
  );
});

test('old Banqi engine and bot seats read the short ladder names', () => {
  const cases = [
    ...Array.from({ length: 8 }, (_, index) => {
      const level = index + 1;
      return [
        level === 7 ? 'misty-banqi' : `misty-banqi-level-${level}`,
        `MistyBanqi Level ${level}`,
        `Misty Level ${level}`,
      ];
    }),
    ...['amateur', 'strong', 'strongest'].map((alias) => [
      `misty-banqi-${alias}`,
      'MistyBanqi Level 7',
      'Misty Level 7',
    ]),
  ];
  for (const [engineId, displayName, expected] of cases) {
    for (const subjectType of ['bot', 'engine-version']) {
      const stored = {
        subjectType,
        subjectId: subjectType === 'bot' ? 'misty' : engineId,
        engineId,
        displayName,
      };
      assert.equal(persistedSeatDisplayName(stored), expected);
      assert.equal(
        persistedSeatDisplayName({ ...stored, subjectId: null, engineId: null }),
        expected,
      );
      assert.equal(
        persistedSeatDisplayName({ ...stored, subjectType: 'user', subjectId: 'human-1' }),
        displayName,
      );
    }
  }
});

test('each Fairy-Stockfish level plays xiangqi, fortress and duck through one identity', () => {
  for (let level = 1; level <= 8; level += 1) {
    const botId = `fairy-stockfish-level-${level}`;
    const bot = firstPartyBotForId(botId);
    assert.ok(bot, botId);
    assert.equal(bot.displayName, `Fairy-Stockfish Level ${level}`);
    assert.equal(
      firstPartyBotEngineFor(botId, 'xiangqi'),
      `fairy-stockfish-xiangqi-level-${level}`,
    );
    assert.equal(
      firstPartyBotEngineFor(botId, 'fortress-xiangqi'),
      `fairy-stockfish-fortress-xiangqi-level-${level}`,
    );
    assert.equal(
      firstPartyBotEngineFor(botId, 'duck-xiangqi'),
      `fairy-stockfish-duck-xiangqi-level-${level}`,
    );
    // The old per-variant bot id keeps resolving.
    assert.equal(firstPartyBotForId(`fairy-stockfish-xiangqi-level-${level}`)?.id, botId);
  }
  // The retired fortress tiers absorbed by ordinal position.
  assert.equal(
    firstPartyBotForId('fairy-stockfish-fortress-xiangqi-amateur')?.id,
    'fairy-stockfish-level-2',
  );
  assert.equal(
    firstPartyBotForId('fairy-stockfish-fortress-xiangqi')?.id,
    'fairy-stockfish-level-5',
  );
  assert.equal(
    firstPartyBotForEngine('fairy-stockfish-fortress-xiangqi-very-strong')?.id,
    'fairy-stockfish-level-8',
  );
});

test('every public xiangqi, fortress and duck engine resolves to a first-party bot', () => {
  for (const tier of XIANGQI_PLAYABLE_ENGINES) {
    const bot = firstPartyBotForEngine(tier.id);
    assert.ok(bot, `${tier.id}: no first-party bot profile claims this engine id`);
  }
  for (const tier of FORTRESS_XIANGQI_PLAYABLE_ENGINES) {
    const bot = firstPartyBotForEngine(tier.id);
    assert.ok(bot, `${tier.id}: no first-party bot profile claims this engine id`);
    assert.equal(firstPartyBotEngineFor(bot.id, 'fortress-xiangqi'), tier.id);
  }
  for (const tier of DUCK_XIANGQI_PLAYABLE_ENGINES) {
    const bot = firstPartyBotForEngine(tier.id);
    assert.ok(bot, `${tier.id}: no first-party bot profile claims this engine id`);
    assert.equal(firstPartyBotEngineFor(bot.id, 'duck-xiangqi'), tier.id);
  }
  for (const tier of CRAZYHOUSE_XIANGQI_PLAYABLE_ENGINES) {
    const bot = firstPartyBotForEngine(tier.id);
    assert.ok(bot, `${tier.id}: no first-party bot profile claims this engine id`);
    assert.equal(firstPartyBotEngineFor(bot.id, 'crazyhouse-xiangqi'), tier.id);
  }
});

test('no engine id is claimed by two profiles with different identities', () => {
  const owners = new Map<string, string>();
  for (const bot of FIRST_PARTY_BOT_PROFILES) {
    for (const engineId of [...Object.values(bot.engines), ...(bot.attributionEngineIds ?? [])]) {
      const existing = owners.get(engineId);
      assert.ok(
        existing === undefined || existing === bot.id,
        `${engineId} claimed by both ${existing} and ${bot.id}`,
      );
      owners.set(engineId, bot.id);
    }
  }
});

test('bot seats without an engine id attribute by (bot, variant) through the current map', () => {
  const rows = botEngineAttributions();
  const lookup = (botId: string, variant: string) =>
    rows.find((row) => row.botId === botId && row.variant === variant)?.engineId ?? null;
  // The case that hid the jieqi bot from /engines: seat says 'pikafish', game says jieqi.
  assert.equal(lookup('pikafish', 'jieqi'), 'pikafish-jieqi-strongest');
  assert.equal(lookup('pikafish', 'xiangqi'), 'pikafish-xiangqi-level-8');
  // One level bot, four variants, four engines.
  assert.equal(lookup('fairy-stockfish-level-8', 'xiangqi'), 'fairy-stockfish-xiangqi-level-8');
  assert.equal(
    lookup('fairy-stockfish-level-8', 'atomic-xiangqi'),
    'fairy-stockfish-atomic-xiangqi-level-8',
  );
  // The chess stack wrote 'fog' before 'dark-chess'; both are Misty's dark-chess engine.
  assert.equal(lookup('misty', 'fog'), lookup('misty', 'dark-chess'));
  assert.notEqual(lookup('misty', 'dark-chess'), null);
  // A pre-consolidation bot id on the seat still resolves.
  assert.equal(lookup('misty-banqi', 'banqi'), 'misty-banqi');
  // No (bot, variant) pair maps to two engines.
  const keys = rows.map((row) => `${row.botId}\u0000${row.variant}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('Misty engines with no bot row still link her page on live seats', () => {
  for (const engineId of [
    'misty-three-kingdoms-banqi-level-1',
    'misty-three-kingdoms-banqi',
    'misty-ffq-banqi-level-4',
  ]) {
    assert.deepEqual(liveSeatProfileIdentity(engineId, null), { botId: 'misty' });
  }
  assert.deepEqual(liveSeatProfileIdentity('some-unknown-engine', null), {});
});

test('liveSeatProfileIdentity carries title and flair only beside a handle (#1083)', () => {
  const decorations = { userTitle: 'xgm', userFlair: 'variant-xiangqi' } as const;
  assert.deepEqual(liveSeatProfileIdentity(null, 'ada', null, decorations), {
    handle: 'ada',
    title: 'xgm',
    flair: 'variant-xiangqi',
  });
  // Undecorated seats keep the exact shape they had.
  assert.deepEqual(liveSeatProfileIdentity(null, 'ada', null, {}), { handle: 'ada' });
  assert.deepEqual(liveSeatProfileIdentity(null, 'ada'), { handle: 'ada' });
  // A guest (no handle) and every engine seat carry neither, even when planted.
  assert.deepEqual(liveSeatProfileIdentity(null, null, null, decorations), {});
  assert.deepEqual(liveSeatProfileIdentity('misty-banqi-level-3', 'ada', null, decorations), {
    botId: 'misty',
  });
  assert.deepEqual(liveSeatProfileIdentity('raw-engine-build', 'ada', null, decorations), {});
});
