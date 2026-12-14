import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRegistry, parseSpecs } from './variant-status.mjs';

// Runs the parsers against the real source files, so a reshuffle of the
// registry or game-specs fails here instead of in `npm run variants` (#1420).

test('parseRegistry reads every tenant from the real web registry', () => {
  const { tenants } = parseRegistry();
  const specs = parseSpecs();
  for (const id of ['xiangqi', 'jieqi', 'banqi', 'dark-xiangqi', 'go', 'chinese-checkers']) {
    assert.ok(tenants.has(id), `expected a registered tenant for ${id}`);
  }
  for (const id of tenants) {
    assert.ok(specs.has(id), `tenant ${id} is not a spec in GAME_SPECS`);
  }
});

test('parseRegistry resolves const and literal spec ids and ignores import shape', () => {
  const text = `
import { CHINESE_CHECKERS_PLAYABLE_ENGINE_LEVELS } from '@mistboard/game/chinese-checkers-levels';
import { XIANGQI_SPEC_ID } from '@mistboard/game/game-specs';
const TENANTS = [
  { gameSpecId: XIANGQI_SPEC_ID, roomIdPrefix: 'xq_' },
  { gameSpecId: 'jieqi', roomIdPrefix: 'jq_' },
];`;
  const { tenants } = parseRegistry(text);
  assert.deepEqual([...tenants].sort(), ['jieqi', 'xiangqi']);
});

test('parseRegistry fails loud when a tenant block is dropped or a const is unknown', () => {
  assert.throws(
    () => parseRegistry(`[{ gameSpecId: 'jieqi', roomIdPrefix: 'jq_' }, { roomIdPrefix: 'x_' }]`),
    /roomIdPrefix/,
  );
  assert.throws(
    () => parseRegistry(`[{ gameSpecId: NOT_A_REAL_SPEC_ID, roomIdPrefix: 'x_' }]`),
    /unknown const NOT_A_REAL_SPEC_ID/,
  );
  assert.throws(() => parseRegistry('export const nothing = 1;'), /no tenant gameSpecId/);
});
