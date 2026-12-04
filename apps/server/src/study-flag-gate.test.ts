import assert from 'node:assert/strict';
import test from 'node:test';
import { adminOnlyStudyFilter } from './persistence-studies.js';
import {
  gatedOffStudyVariants,
  studyHasGatedOffChapter,
  studyHiddenFromCrawlers,
  studyVariantGatedOff,
} from './study-admin-only.js';

// Flag-gated study variants (#1232), without a database: the list filter and
// the per-study checks follow MISTBOARD_CHINESE_CHECKERS_ENABLED, fail closed
// when no access is named, and crawler surfaces never serve the variant.

function withFlag(t: { after(fn: () => void): void }, value: string | undefined) {
  const saved = process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
  t.after(() => {
    if (saved === undefined) delete process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
    else process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = saved;
  });
  if (value === undefined) delete process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
  else process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = value;
}

const cc = { chapters: [{ variant: 'chinese-checkers' }] };
const gomoku = { chapters: [{ variant: 'gomoku' }] };

test('the list filter hides Chinese checkers unless the caller switches it on', () => {
  assert.match(adminOnlyStudyFilter(undefined), /'chinese-checkers'/);
  assert.match(adminOnlyStudyFilter({ includeAdminOnly: true }), /'chinese-checkers'/);
  assert.match(
    adminOnlyStudyFilter({ includeAdminOnly: true, includeFlagGated: [] }),
    /'chinese-checkers'/,
  );
  assert.doesNotMatch(
    adminOnlyStudyFilter({ includeAdminOnly: false, includeFlagGated: ['chinese-checkers'] }),
    /'chinese-checkers'/,
  );
  // Admin and switched on: nothing left to hide, so no clause at all.
  assert.equal(
    adminOnlyStudyFilter({ includeAdminOnly: true, includeFlagGated: ['chinese-checkers'] }),
    '',
  );
});

test('flag off: a Chinese checkers study is gated off; other variants are not', (t) => {
  withFlag(t, undefined);
  assert.equal(studyVariantGatedOff('chinese-checkers'), true);
  assert.deepEqual(gatedOffStudyVariants(), ['chinese-checkers']);
  assert.equal(studyHasGatedOffChapter(cc), true);
  assert.equal(studyVariantGatedOff('gomoku'), false);
  assert.equal(studyHasGatedOffChapter(gomoku), false);
  assert.equal(studyHasGatedOffChapter(null), false);
});

test('flag on: open to readers, still hidden from crawlers', (t) => {
  withFlag(t, 'true');
  assert.equal(studyVariantGatedOff('chinese-checkers'), false);
  assert.deepEqual(gatedOffStudyVariants(), []);
  assert.equal(studyHasGatedOffChapter(cc), false);
  assert.equal(studyHiddenFromCrawlers(cc), true);
  assert.equal(studyHiddenFromCrawlers(gomoku), false);
});
