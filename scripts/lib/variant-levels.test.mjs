import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pveLabel, rosterLevelsBySpec } from './variant-levels.mjs';

// The shape prod returned on 2026-12-01, cut to ids.
const ids = (prefix) => Array.from({ length: 8 }, (_, i) => ({ id: `${prefix}-level-${i + 1}` }));
const PROD_SHAPE = {
  engines: [{ id: 'python-v2-v1.6' }],
  banqiEngines: ids('misty-banqi'),
  ffqBanqiEngines: ids('misty-ffq-banqi'),
  jungleEngines: ids('misty-jungle'),
  jungleFlipEngines: ids('misty-jungle-flip'),
  threeKingdomsBanqiEngines: ids('misty-three-kingdoms-banqi'),
};

test('a levelled bot reports its level count, not one bot', () => {
  const { levels, unknownKeys } = rosterLevelsBySpec(PROD_SHAPE);
  assert.equal(levels.get('three-kingdoms-banqi'), 8);
  assert.deepEqual(unknownKeys, []);
  // The 2026-12-01 misread: /api/bots gave one Misty option, read as "level 4 only".
  assert.equal(pveLabel(['Misty'], levels.get('three-kingdoms-banqi')), 'pve: Misty, 8 levels');
  assert.equal(pveLabel(['KataGo', 'Misty'], levels.get('jungle')), 'pve: KataGo/Misty, 8 levels');
});

test('a variant with no roster says nothing about levels', () => {
  const { levels } = rosterLevelsBySpec(PROD_SHAPE);
  assert.equal(levels.has('dark-xiangqi'), false);
  assert.equal(pveLabel(['Misty'], levels.get('dark-xiangqi')), 'pve: Misty');
  assert.equal(pveLabel(['a', 'b', 'c'], undefined), 'pve: 3 bots');
  assert.equal(pveLabel([], 8), '—');
});

test('a roster key with no spec mapping is reported, never dropped', () => {
  const { levels, unknownKeys } = rosterLevelsBySpec({ ...PROD_SHAPE, goEngines: ids('go') });
  assert.deepEqual(unknownKeys, ['goEngines']);
  assert.equal(levels.size, 5);
});

test('the legacy engines list is not a level roster', () => {
  const { levels, unknownKeys } = rosterLevelsBySpec({ engines: ids('x') });
  assert.equal(levels.size, 0);
  assert.deepEqual(unknownKeys, []);
});

// Blind spot, named: a variant whose levels are separate bots (xiangqi's
// Fairy-Stockfish 1-8) has no roster here and prints "8 bots", which is right
// but is a different source. A server that renames a roster key shows up as an
// unknown key, not as a wrong count.
