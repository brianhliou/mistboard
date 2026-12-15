import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitUserSearch } from './user-search.js';

test('user: names an author and leaves the rest as text', () => {
  assert.deepEqual(splitUserSearch(undefined), { handle: null, text: '' });
  assert.deepEqual(splitUserSearch(' cannon  opening '), { handle: null, text: 'cannon opening' });
  assert.deepEqual(splitUserSearch('user:river_chariot'), { handle: 'river_chariot', text: '' });
  assert.deepEqual(splitUserSearch('cannon USER:@Ann-2 opening'), {
    handle: 'Ann-2',
    text: 'cannon opening',
  });
});

test('text that only looks like an author stays text', () => {
  assert.deepEqual(splitUserSearch('superuser:bob'), { handle: null, text: 'superuser:bob' });
  assert.deepEqual(splitUserSearch('user: bob'), { handle: null, text: 'user: bob' });
  assert.deepEqual(splitUserSearch("user:bob'--"), { handle: null, text: "user:bob'--" });
});
