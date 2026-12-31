// The versions /bots shows come from pins, never from a hand table that can drift.
// Each value is checked against the file or constant that decides what prod runs.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHINESE_CHECKERS_ENGINE_IDS } from '@mistboard/game';
import {
  botEngineVersion,
  FAIRY_STOCKFISH_RELEASE_VERSION,
  PIKAFISH_XIANGQI_VERSION,
} from './bot-engine-versions.js';
import { FIRST_PARTY_BOT_PROFILES } from './first-party-bots.js';
import {
  THREE_KINGDOMS_BANQI_ALL_ENGINE_TIERS,
  threeKingdomsBanqiEngineVersion,
} from './three-kingdoms-banqi-engine.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string): string => readFileSync(resolve(repoRoot, path), 'utf8');
const pinnedSha = (refFile: string): string => read(refFile).split('\n')[0]!.trim();

test('Pikafish identifies its upstream pin, applied patch and CC0 network', () => {
  const sha = pinnedSha('pikafish.ref').slice(0, 8);
  const patch = createHash('sha256')
    .update(read('pikafish-cc0-net.patch'))
    .digest('hex')
    .slice(0, 12);
  const net = /\nPIKAFISH_NET=(.+)\.nnue\n/.exec(read('scripts/engine-assets.sh'))?.[1];
  assert.equal(net, 'xiangqi-c07e94a5c7cb');
  const version = `${sha} · cc0-${patch} · ${net}`;
  assert.equal(PIKAFISH_XIANGQI_VERSION, version);
  for (const suffix of [
    ...Array.from({ length: 8 }, (_, i) => `level-${i + 1}`),
    'amateur',
    'strong',
    'strongest',
  ]) {
    assert.equal(botEngineVersion(`pikafish-xiangqi-${suffix}`), version);
  }
});

test('pinned source builds show the short sha of their .ref', () => {
  const cases: [engineId: string, refFile: string][] = [
    ['rapfi-level-1', 'rapfi.ref'],
    ['rapfi-strongest', 'rapfi.ref'],
    ['pikafish-jieqi-level-3', 'pikafish-jieqi.ref'],
    ['pikafish-jieqi-strongest', 'pikafish-jieqi.ref'],
    ['fairy-stockfish-xiangqi-level-5', 'fairy-stockfish-xiangqi.ref'],
    ['fairy-stockfish-xiangqi-worst', 'fairy-stockfish-xiangqi.ref'],
    ['fairy-stockfish-duck-xiangqi-level-2', 'fairy-stockfish-duck-xiangqi.ref'],
    ['fairy-stockfish-atomic-xiangqi-level-7', 'fairy-stockfish-atomic-xiangqi.ref'],
  ];
  for (const [engineId, refFile] of cases) {
    assert.equal(botEngineVersion(engineId), pinnedSha(refFile).slice(0, 8), engineId);
  }
});

test('only Rapfi Level 8 bumps its provenance for the strongest policy promotion', () => {
  const ref = pinnedSha('rapfi.ref').slice(0, 8);
  assert.equal(botEngineVersion('rapfi-level-8'), `${ref} · strongest-20261117`);
  for (let level = 1; level <= 7; level++)
    assert.equal(botEngineVersion(`rapfi-level-${level}`), ref);
  assert.equal(botEngineVersion('rapfi-strongest'), ref);
});

test('the stock Fairy-Stockfish rungs show the release the build downloads', () => {
  assert.ok(
    read('scripts/fetch-fairy-stockfish-largeboard.sh').includes(
      `/releases/download/fairy_sf_${FAIRY_STOCKFISH_RELEASE_VERSION}/`,
    ),
  );
  assert.equal(botEngineVersion('fairy-stockfish-fortress-xiangqi-level-1'), '14');
  assert.equal(botEngineVersion('fairy-stockfish-crazyhouse-xiangqi-level-8'), '14');
});

test('AB-JChess, jqe and KataGo show the build their version constant names', () => {
  assert.equal(botEngineVersion('ab-jchess-jieqi'), 'AB-JChess-20261031 (net 20261030)');
  const jqeSha = pinnedSha('jqe.ref').slice(0, 8);
  assert.equal(botEngineVersion('jqe-jieqi'), `${jqeSha} · it014`);
  const katagoSha = pinnedSha('katago-jungle.ref').slice(0, 8);
  assert.equal(botEngineVersion('katago-jungle'), `${katagoSha} · b10c384`);
});

test('every Go level asks KataGo and shows its release and net', () => {
  // The pin's comment names the tag its commit is.
  const tag = /It is tag (v[\d.]+)/.exec(read('katago-go.ref'))?.[1];
  assert.ok(tag, 'katago-go.ref names its tag');
  for (const level of [1, 2, 3, 4, 5])
    assert.equal(botEngineVersion(`go-bot-level-${level}`), `${tag} · b18c384nbt-humanv0`);
  for (const level of [6, 7])
    assert.equal(botEngineVersion(`go-bot-level-${level}`), `${tag} · b10c128`);
  assert.equal(botEngineVersion('go-bot-level-8'), `${tag} · kata9x9-b18c384nbt`);
  // The names are the nets the image fetches.
  const nets = read('scripts/fetch-katago-go-nets.sh');
  assert.match(nets, /^human_url=.*\/b18c384nbt-humanv0\.bin\.gz$/m);
  assert.match(nets, /^large_url=.*\/kata1-b10c128-/m);
  assert.match(nets, /^analysis_url=.*\/kata9x9-b18c384nbt-/m);
  assert.equal(botEngineVersion('go-bot-level-9'), null);
});

test('Misty shows each engine build she plays', () => {
  assert.equal(botEngineVersion('python-v2-v1.6'), '1.6');
  assert.equal(botEngineVersion('python-fdx-v1.2'), '1.2');
  assert.equal(botEngineVersion('python-fdx-v1.3'), '1.3');
  assert.equal(botEngineVersion('python-fdx-v1.4'), '1.4');
  assert.equal(botEngineVersion('misty-banqi'), '0.3.0');
  for (const level of [1, 2, 3, 4, 5, 6, 8]) {
    assert.equal(botEngineVersion(`misty-banqi-level-${level}`), '0.3.0');
  }
  for (const level of [1, 2, 3]) {
    assert.equal(botEngineVersion(`misty-jungle-level-${level}`), '0.0.7');
  }
  for (const level of [1, 2, 3, 4, 5, 6]) {
    assert.equal(botEngineVersion(`misty-jungle-classical-level-${level}`), '0.0.7');
  }
  assert.equal(botEngineVersion('misty-jungle-flip'), '0.6.0');
  for (const level of [1, 2, 3, 4, 5, 6, 8]) {
    assert.equal(botEngineVersion(`misty-jungle-flip-level-${level}`), '0.6.0');
  }
  assert.equal(botEngineVersion('misty-jungle-flip-level-7'), '0.5.1');
});

test('an engine with no recorded version shows nothing rather than a guess', () => {
  for (const id of [
    'misty-jungle-classical-level-7',
    'misty-jungle-classical-level-01',
    'misty-jungle-level-9',
    'rapfi-level-0',
    'rapfi-level-9',
    'rapfi-level-01',
    'rapfi-level-1\n',
    'rapfi-strongest\n',
    'rapfi-strongest-extra',
    'misty-three-kingdoms-banqi-level-0',
    'misty-three-kingdoms-banqi-level-9',
    'misty-three-kingdoms-banqi-level-01',
  ])
    assert.equal(botEngineVersion(id), null, id);
  assert.equal(botEngineVersion('misty-xiangqi-mahjong'), null);
  assert.equal(botEngineVersion('python-no-such-build'), null);
  assert.equal(botEngineVersion('made-up-engine'), null);
});

test('Three Kingdoms bot versions preserve each current and historical engine build', () => {
  for (const tier of THREE_KINGDOMS_BANQI_ALL_ENGINE_TIERS) {
    const version = threeKingdomsBanqiEngineVersion(tier.id);
    assert.ok(version, tier.id);
    assert.equal(botEngineVersion(tier.id), version, tier.id);
  }
});

test('every first-party engine except the named exceptions has a version', () => {
  // A new engine added to a bot without a version source fails here, so the
  // page's silence for it is a decision, not an oversight.
  // The in-process tile bot, Chinese checkers search and Go levels 1-3 ship
  // with the site build and record no version of their own.
  const unversioned = new Set<string>([
    'misty-xiangqi-mahjong',
    ...CHINESE_CHECKERS_ENGINE_IDS,
    'go-bot-level-1',
    'go-bot-level-2',
    'go-bot-level-3',
  ]);
  for (const bot of FIRST_PARTY_BOT_PROFILES) {
    for (const engineId of Object.values(bot.engines)) {
      if (unversioned.has(engineId)) continue;
      assert.ok(botEngineVersion(engineId), `${bot.id}: ${engineId} has no version`);
    }
  }
});
