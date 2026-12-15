import assert from 'node:assert/strict';
import test from 'node:test';
import { PRODUCT_GAME_SPEC_IDS, PRODUCT_SERVER_FLAGS } from './product-profile.mjs';

test('product profile contains exactly the intended live game specs', () => {
  assert.deepEqual(PRODUCT_GAME_SPEC_IDS, [
    'xiangqi',
    'fortress-xiangqi',
    'duck-xiangqi',
    'atomic-xiangqi',
    'crazyhouse-xiangqi',
    'ffq-banqi',
    'banqi',
    'three-kingdoms-banqi',
    'jungle',
    'jungle-flip',
    'jieqi',
    'dark-xiangqi',
    'dark-chess',
    'xiangqi-mahjong',
    'gomoku',
    'chinese-checkers',
    'go',
  ]);
});

test('product flags cover every launched spec plus the correspondence surface', () => {
  assert.ok(PRODUCT_SERVER_FLAGS.includes('MISTBOARD_CORRESPONDENCE_ENABLED'));
  assert.ok(PRODUCT_SERVER_FLAGS.includes('MISTBOARD_DARK_XIANGQI_ENABLED'));
  assert.ok(PRODUCT_SERVER_FLAGS.includes('MISTBOARD_XIANGQI_MAHJONG_ENABLED'));
  assert.ok(PRODUCT_SERVER_FLAGS.includes('MISTBOARD_GOMOKU_ENABLED'));
  assert.ok(PRODUCT_SERVER_FLAGS.includes('MISTBOARD_GO_ENABLED'));
  assert.equal(new Set(PRODUCT_SERVER_FLAGS).size, PRODUCT_SERVER_FLAGS.length);
});
