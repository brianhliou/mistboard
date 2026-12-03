/**
 * Every variant that offers PvE in production must have a prod smoke that asks
 * its engine for a move.
 *
 * This exists because the list was silently incomplete. On 2026-09-02 the jieqi
 * live engine stopped answering and resigned six real games in four minutes;
 * the release gate had smoked fog chess, fortress, DXQ and DMX, and had never
 * once asked the jieqi bot for a move. The gap was invisible because nothing
 * compared the smoke roster against the bot roster.
 *
 * `first-party-bots.ts` is the source of truth for which specs have an engine
 * behind them, so a new PvE variant fails this test until it either gets a
 * smoke or is written into EXEMPT with a reason.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { FIRST_PARTY_BOT_PROFILES } from '../apps/server/src/first-party-bots.js';
import { VARIANT_SMOKE_CONFIGS } from './lib/variant-smoke-configs.mjs';

/** Specs with a first-party engine but deliberately no variant smoke. */
const EXEMPT: Readonly<Record<string, string>> = {
  // Covered by prod:smoke:engines, which plays the fog-chess engine directly.
  'dark-chess': 'prod:smoke:engines',
  // Retired 2026-10-11: every create path answers 410, so there is no PvE to
  // smoke. Their config rows and prod:smoke:<name> scripts are dead until deleted.
  'fortress-xiangqi': 'retired',
  'atomic-xiangqi': 'retired',
  // The bot is a pure function run in the web process (packages/game
  // xiangqi-mahjong-bot.ts): no engine service that can stop answering, and the
  // server suite plays two bots through a whole match
  // (xiangqi-mahjong-tenant.test.ts).
  'xiangqi-mahjong': 'in-process bot, covered by the server suite',
  // Same shape (#1232): the search is packages/game code run on a worker thread
  // in the web process (chinese-checkers-bot-worker.ts), with no engine service
  // to stop answering; the server suite plays the bot (chinese-checkers-engine.test.ts).
  // Prod also keeps MISTBOARD_CHINESE_CHECKERS_ENABLED off until launch, so a
  // release smoke could not create the room before then.
  'chinese-checkers': 'in-process bot, covered by the server suite; flag off in prod',
};

function pveGameSpecIds(): string[] {
  const specs = new Set<string>();
  for (const bot of FIRST_PARTY_BOT_PROFILES) {
    for (const spec of Object.keys(bot.engines)) specs.add(spec);
  }
  return [...specs].sort();
}

function smokedGameSpecIds(): Set<string> {
  return new Set(Object.values(VARIANT_SMOKE_CONFIGS).map((config) => config.gameSpecId));
}

test('Three Kingdoms Banqi executable engine has a prod smoke without an exemption', () => {
  assert.ok(smokedGameSpecIds().has('three-kingdoms-banqi'));
  assert.ok(!('three-kingdoms-banqi' in EXEMPT));
});

test('the bot roster is readable and non-trivial', () => {
  // Guards the assertion below: an import that silently yielded nothing would
  // make the coverage test pass by measuring an empty set.
  const specs = pveGameSpecIds();
  assert.ok(specs.length >= 9, `expected the PvE roster, got ${specs.length}: ${specs.join(', ')}`);
  assert.ok(specs.includes('jieqi'), 'jieqi should be in the PvE roster');
  assert.ok(smokedGameSpecIds().size >= 5, 'expected the variant smoke configs to load');
});

test('every PvE variant has a prod smoke, or a written reason it does not', () => {
  const smoked = smokedGameSpecIds();
  const uncovered = pveGameSpecIds().filter((spec) => !smoked.has(spec) && !(spec in EXEMPT));
  assert.deepEqual(
    uncovered,
    [],
    `PvE variants with no prod smoke: ${uncovered.join(', ')}. Add a config row to ` +
      'scripts/lib/variant-smoke-configs.mjs and a row to the release smoke list in ' +
      'scripts/release-prod.mjs, or add it to EXEMPT here with the reason.',
  );
});

// An engine family is one binary behind one variant: the rungs of a ladder
// (`-level-3`, `-strongest`) are the same engine at a different budget.
function engineFamily(engineId: string): string {
  return engineId.replace(/-level-\d+$/, '').replace(/-(amateur|strong|strongest)$/, '');
}

test('every engine family of a PvE variant is smoked, not just the default one', () => {
  // The variant test above passed on 2026-10-03 while Pikafish Level 8 resigned
  // every xiangqi game at move 1: the xiangqi smoke played the default
  // Fairy-Stockfish rung, and nothing asked the second family for a move. The
  // default smoke reaches one family per variant; every other family needs a
  // row that names its engineId.
  const families = new Map<string, Set<string>>();
  for (const bot of FIRST_PARTY_BOT_PROFILES) {
    for (const [spec, engineId] of Object.entries(bot.engines)) {
      if (spec in EXEMPT) continue;
      if (!families.has(spec)) families.set(spec, new Set());
      families.get(spec)?.add(engineFamily(engineId));
    }
  }
  const pinned = new Set(
    Object.values(VARIANT_SMOKE_CONFIGS)
      .map((config) => (config as { engineId?: string }).engineId)
      .filter((engineId): engineId is string => typeof engineId === 'string')
      .map(engineFamily),
  );
  // Fairy-Stockfish ladder, Pikafish Level 8, and General Blunder (the
  // worst-move bot, 2026-10-17).
  assert.ok(families.get('xiangqi')?.size === 3, 'expected three xiangqi engine families');
  const unsmoked: string[] = [];
  for (const [spec, specFamilies] of families) {
    const unpinned = [...specFamilies].filter((family) => !pinned.has(family));
    if (unpinned.length > 1) unsmoked.push(`${spec}: ${unpinned.join(', ')}`);
  }
  assert.deepEqual(
    unsmoked,
    [],
    `variants with more than one engine family the default smoke cannot reach: ${unsmoked.join('; ')}. ` +
      'Add a row with engineId to scripts/lib/variant-smoke-configs.mjs for all but the default family.',
  );
});

test('every smoked variant is wired into the release gate', async () => {
  const { readFile } = await import('node:fs/promises');
  const releaseSource = await readFile(new URL('./release-prod.mjs', import.meta.url), 'utf8');
  // A config row that no release row invokes is coverage that never runs — the
  // exact shape of the original gap, one level down.
  for (const config of Object.values(VARIANT_SMOKE_CONFIGS)) {
    if (EXEMPT[config.gameSpecId] === 'retired') {
      assert.ok(
        !releaseSource.includes(`'prod:smoke:${config.name}'`),
        `prod:smoke:${config.name} smokes a retired variant, whose games the server refuses`,
      );
      continue;
    }
    assert.ok(
      releaseSource.includes(`'prod:smoke:${config.name}'`),
      `prod:smoke:${config.name} is configured but not run by the release smoke tier`,
    );
  }
});

test('every smoke the release tier runs by name is a package.json script', async () => {
  // The release invokes `npm run prod:smoke:<name>`, so a config row and a
  // release row with no script behind them die on `Missing script` after a
  // green deploy, the way prod:smoke:practice did on 2026-09-06.
  const { readFile } = await import('node:fs/promises');
  const releaseSource = await readFile(new URL('./release-prod.mjs', import.meta.url), 'utf8');
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const invoked = [...releaseSource.matchAll(/npmCommand\('(prod:smoke:[^']+)'/g)].map(
    (match) => match[1],
  );
  const configured = Object.values(VARIANT_SMOKE_CONFIGS).map(
    (config) => `prod:smoke:${config.name}`,
  );
  assert.ok(invoked.length >= 5, `expected the release smoke rows, found ${invoked.length}`);
  const missing = [...new Set([...invoked, ...configured])].filter(
    (script) => !(script in pkg.scripts),
  );
  assert.deepEqual(
    missing,
    [],
    missing
      .map(
        (script) =>
          `${script} is run by scripts/release-prod.mjs but is not in package.json: ` +
          `add "${script}": "node scripts/prod-<variant>-smoke.mjs" to its scripts`,
      )
      .join('\n'),
  );
});

test('EXEMPT does not drift: every exemption still names a real PvE spec', () => {
  const specs = new Set(pveGameSpecIds());
  const stale = Object.keys(EXEMPT).filter((spec) => !specs.has(spec));
  assert.deepEqual(
    stale,
    [],
    `EXEMPT lists specs that no longer have an engine: ${stale.join(', ')}`,
  );
});
