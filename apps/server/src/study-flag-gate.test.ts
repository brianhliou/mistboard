import assert from 'node:assert/strict';
import test from 'node:test';
import { FLAG_GATED_STUDY_SPEC_IDS, type GameSpecId } from '@mistboard/game';
import { adminOnlyStudyFilter } from './persistence-studies.js';
import {
  gatedOffStudyVariants,
  studyHasGatedOffChapter,
  studyHiddenFromCrawlers,
  studyVariantGatedOff,
} from './study-admin-only.js';

// Flag-gated study variants (#1232), without a database. Chinese checkers left
// FLAG_GATED_STUDY_SPEC_IDS at its launch, so its studies follow no flag and
// crawler surfaces serve them like any other. The gate itself still works for
// an id put back on the list: the planted case below re-gates Chinese checkers
// and expects the old behaviour, so an emptied gate cannot pass by accident.

function withFlag(t: { after(fn: () => void): void }, value: string | undefined) {
  const saved = process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
  t.after(() => {
    if (saved === undefined) delete process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
    else process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = saved;
  });
  if (value === undefined) delete process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
  else process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = value;
}

/** Puts Chinese checkers back on the gated list for one test. */
function regate(t: { after(fn: () => void): void }) {
  const list = FLAG_GATED_STUDY_SPEC_IDS as GameSpecId[];
  list.push('chinese-checkers');
  t.after(() => {
    list.splice(list.indexOf('chinese-checkers'), 1);
  });
}

const cc = { chapters: [{ variant: 'chinese-checkers' }] };
const gomoku = { chapters: [{ variant: 'gomoku' }] };

test('launched: no study variant is flag-gated, so the list filter hides only Go', () => {
  assert.deepEqual(FLAG_GATED_STUDY_SPEC_IDS, []);
  // Go is admin-only until its launch (#1231), the one clause left.
  assert.match(adminOnlyStudyFilter(undefined), /admin_only\.variant IN \('go'\)/);
  assert.equal(adminOnlyStudyFilter({ includeAdminOnly: true, includeFlagGated: [] }), '');
});

test('launched: a Chinese checkers study is open with the flag off, and to crawlers', (t) => {
  withFlag(t, undefined);
  assert.equal(studyVariantGatedOff('chinese-checkers'), false);
  assert.deepEqual(gatedOffStudyVariants(), []);
  assert.equal(studyHasGatedOffChapter(cc), false);
  assert.equal(studyHiddenFromCrawlers(cc), false);
  assert.equal(studyHiddenFromCrawlers(gomoku), false);
  assert.equal(studyHasGatedOffChapter(null), false);
});

test('planted: a re-gated variant is hidden with its flag off and from crawlers', (t) => {
  regate(t);
  withFlag(t, undefined);
  assert.equal(studyVariantGatedOff('chinese-checkers'), true);
  assert.deepEqual(gatedOffStudyVariants(), ['chinese-checkers']);
  assert.equal(studyHasGatedOffChapter(cc), true);
  assert.equal(studyHasGatedOffChapter(gomoku), false);
  assert.equal(studyHiddenFromCrawlers(cc), true);
  assert.match(adminOnlyStudyFilter(undefined), /'chinese-checkers'/);
  assert.equal(
    adminOnlyStudyFilter({ includeAdminOnly: true, includeFlagGated: ['chinese-checkers'] }),
    '',
  );
  process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = 'true';
  assert.equal(studyVariantGatedOff('chinese-checkers'), false);
  assert.equal(studyHiddenFromCrawlers(cc), true);
});
