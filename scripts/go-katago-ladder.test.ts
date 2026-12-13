import assert from 'node:assert/strict';
import test from 'node:test';
import { goKatagoHumanSpec, goKatagoLooseSpec } from '../packages/game/src/go-katago.js';
import { parseHumanSpec, parseTrySpec } from './go-katago-ladder.js';

test('--human plays a level as a human rank without editing the table', () => {
  // Levels 1 to 3 too: the ladder that measures a Human SL rank for them.
  assert.equal(parseHumanSpec('1:preaz_20k')[0], 1);
  const [level, spec] = parseHumanSpec('5:preaz_9k');
  assert.equal(level, 5);
  assert.equal(spec.net, 'human');
  assert.deepEqual(spec.human, { profile: 'preaz_9k' });
  assert.deepEqual(spec.params, goKatagoHumanSpec('preaz_9k').params, 'the human temperatures');
  const [, warm] = parseHumanSpec('6:preaz_3k:1:1:1');
  assert.equal(warm.params.chosenMoveTemperature, 1);
  assert.equal(warm.params.chosenMoveTemperatureEarly, 1);
  assert.equal(warm.params.chosenMoveTemperatureOnlyBelowProb, 1);
  for (const bad of ['0:preaz_9k', '9:preaz_9k', '5:rank_9k', '5:preaz_30k', '5'])
    assert.throws(() => parseHumanSpec(bad), /Bad --human/, bad);
});

test('--try on the small net rebuilds the retired loose levels, not the human ones', () => {
  const [, spec] = parseTrySpec('4:small:1:0');
  assert.deepEqual(spec, goKatagoLooseSpec(4));
  assert.deepEqual(parseTrySpec('6:small:1:0')[1], goKatagoLooseSpec(2.5));
  const [, large] = parseTrySpec('7:large:64:0');
  assert.equal(large.params.maxVisits, 64);
  assert.equal(large.params.chosenMoveTemperatureOnlyBelowProb, 1);
  assert.throws(() => parseTrySpec('4:human:1:0'), /Bad --try/);
});
