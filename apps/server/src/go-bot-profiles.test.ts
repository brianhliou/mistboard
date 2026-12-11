// Go bot profiles (#1231, migration 229): every level is a first-party bot, so its
// games attribute to a /bot page. While the spec is hidden no bot response offers
// Go, and /api/bots drops the bots (no playable option). Both surfaces are set
// here, so the test reads the same before and after launch, and a roster that
// never lists them fails the public half.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  GO_BOT_LEVELS,
  GO_SPEC_ID,
  gameSpecForId,
  goBotDisplayName,
  goBotEngineId,
} from '@mistboard/game';
import { firstPartyBotForEngine } from './first-party-bots.js';
import { botPlayOptions } from './routes/bots.js';
import './variant-tenant/register-tenants.js';

test('every Go level has a bot profile, offered only while the spec is public', () => {
  const bots = GO_BOT_LEVELS.map((level) => firstPartyBotForEngine(goBotEngineId(level)));
  assert.deepEqual(
    bots.map((bot) => [bot?.id, bot?.displayName]),
    GO_BOT_LEVELS.map((level) => [goBotEngineId(level), goBotDisplayName(level)]),
  );
  assert.equal(firstPartyBotForEngine('go-bot-level-9'), null);
  const rows = bots.map((bot) => ({
    id: bot!.id,
    activeEngineId: bot!.engines[GO_SPEC_ID]!,
    defaultGameSpecId: GO_SPEC_ID,
    supportedGameSpecIds: [GO_SPEC_ID],
  }));
  const spec = gameSpecForId(GO_SPEC_ID) as { publicSurface: string };
  const surface = spec.publicSurface;
  const flag = process.env.MISTBOARD_GO_ENABLED;
  const playable = () => rows.flatMap(botPlayOptions).map((option) => option.playable);
  try {
    process.env.MISTBOARD_GO_ENABLED = 'true';
    spec.publicSurface = 'hidden';
    assert.deepEqual(rows.flatMap(botPlayOptions), [], 'hidden: no play option on any level');
    spec.publicSurface = 'casual';
    assert.deepEqual(
      rows.flatMap(botPlayOptions).map((option) => [option.engineId, option.playable]),
      GO_BOT_LEVELS.map((level) => [goBotEngineId(level), true]),
    );
    // The flag stays the kill switch once the spec is public.
    process.env.MISTBOARD_GO_ENABLED = 'false';
    assert.deepEqual(
      playable(),
      GO_BOT_LEVELS.map(() => false),
    );
  } finally {
    spec.publicSurface = surface;
    if (flag === undefined) delete process.env.MISTBOARD_GO_ENABLED;
    else process.env.MISTBOARD_GO_ENABLED = flag;
  }
});

test('the migration writes the ids and names the code uses', () => {
  const sql = readFileSync(
    new URL('../migrations/229_go_bot_profiles.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /'go-bot-level-' \|\| level,\n {2}'Go Bot Level ' \|\| level,/);
  assert.match(sql, /generate_series\(1, 8\)/);
  assert.equal(goBotEngineId(8), 'go-bot-level-8');
  assert.equal(goBotDisplayName(8), 'Go Bot Level 8');
});
