import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pruneDictionaryEntries } from '../apps/web/scripts/prune-dictionary.mjs';

const SOURCE = `const ZH_HANS: Record<string, string> = {
  // A section
  Old: '旧',
  'It\\'s old':
    '旧的',
  "Players' old": '旧',
  Kept: '留',
};
const OTHER = {
  Old: 'untouched',
};
`;

test('drops orphaned entries, one line or two, whatever the key quoting', () => {
  const { source, removed } = pruneDictionaryEntries(
    SOURCE,
    new Set(['Old', "It's old", "Players' old"]),
    ['ZH_HANS'],
  );
  assert.deepEqual(removed, ['Old', "It's old", "Players' old"]);
  assert.equal(
    source,
    `const ZH_HANS: Record<string, string> = {
  // A section
  Kept: '留',
};
const OTHER = {
  Old: 'untouched',
};
`,
  );
});

test('reports nothing removed for a key that is not in the dictionary', () => {
  const { source, removed } = pruneDictionaryEntries(SOURCE, new Set(['Missing']), ['ZH_HANS']);
  assert.deepEqual(removed, []);
  assert.equal(source, SOURCE);
});
