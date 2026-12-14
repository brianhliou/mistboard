import assert from 'node:assert/strict';
import test from 'node:test';
import { displayPreferencesFromJson, isPieceNotationPreference } from './persistence-accounts.js';

test('display preferences JSON keeps piece notation beside piece animation (#1425)', () => {
  assert.deepEqual(
    displayPreferencesFromJson({ pieceAnimation: 'fast', pieceNotation: 'symbols' }),
    {
      pieceAnimation: 'fast',
      pieceNotation: 'symbols',
    },
  );
  assert.deepEqual(displayPreferencesFromJson({ pieceNotation: 'letters' }), {
    pieceNotation: 'letters',
  });
});

test('display preferences JSON drops unknown keys and values', () => {
  assert.deepEqual(
    displayPreferencesFromJson({
      pieceNotation: 'figurines',
      pieceAnimation: 'instant',
      zen: true,
    }),
    {},
  );
  assert.deepEqual(displayPreferencesFromJson(null), {});
  assert.deepEqual(displayPreferencesFromJson(['symbols']), {});
  assert.equal(isPieceNotationPreference('symbols'), true);
  assert.equal(isPieceNotationPreference('Symbols'), false);
});
