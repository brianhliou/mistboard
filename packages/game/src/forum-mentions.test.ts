import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forumMentionedHandles, forumTextParts } from './forum-mentions.js';

test('reads each tagged handle once, lower-cased, in reading order', () => {
  assert.deepEqual(forumMentionedHandles('@Bob and (@carol-2), then @bob again.\n@dave_x!'), [
    'bob',
    'carol-2',
    'dave_x',
  ]);
  assert.deepEqual(forumMentionedHandles('no tags here'), []);
});

test('emails, paths, URLs and over-long names are not tags', () => {
  for (const text of [
    'write to me@example.com',
    'mistboard.com/@/bob',
    'https://mistboard.com/@/bob',
    'https://example.com/?to=@bob&x=(@carol)',
    'see (https://example.com/@bob).',
    `@${'a'.repeat(41)}`,
    '@@bob',
  ]) {
    assert.deepEqual(forumMentionedHandles(text), [], text);
  }
  assert.deepEqual(forumMentionedHandles('https://example.com/@bob @carol'), ['carol']);
});

test('a tag inside quoted text is not a tag, one below the quote is', () => {
  assert.deepEqual(
    forumMentionedHandles('> Alice wrote:\n> ask @bob\r\n>@carol\n\n@dave what do you think?'),
    ['dave'],
  );
});

test('text parts put back together are the text', () => {
  const text = 'a https://x.test/1, b <http://y.test> @c';
  assert.equal(
    forumTextParts(text)
      .map((part) => part.text)
      .join(''),
    text,
  );
});
