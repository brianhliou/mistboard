// Planted failures for scripts/check-article-study-release.mjs: scheduled
// articles whose studies are out of step with them, through the same extractor
// and judge the script uses. If the check passes a planted one, this test fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectStudyIds,
  FAILING_RELEASE_VERDICTS,
  judgeStudyReleases,
} from './lib/article-study-release.mjs';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const LIVE_AT = '2026-12-16T16:00:00.000Z';

const article = (slug, liveAt, body) => ({ slug, liveAt, studyIds: collectStudyIds(body) });
const embedding = (id) => ({
  sections: [{ blocks: [{ kind: 'embed', path: `/embed/study/${id}/chap0001?ply=4` }] }],
});
const stored = (over = {}) => ({
  owner: 'mistboard',
  name: 'Prepared study',
  visibility: 'unlisted',
  releaseAt: new Date(LIVE_AT),
  createdAt: new Date('2026-12-09T03:00:00Z'),
  ...over,
});
const judge = (over, liveAt = LIVE_AT) =>
  judgeStudyReleases(
    [article('scheduled', liveAt, embedding('AAAAaaa1'))],
    { AAAAaaa1: stored(over) },
    NOW,
  )[0];

test('finds studies embedded, linked in text and linked by URL, once each', () => {
  assert.deepEqual(
    collectStudyIds({
      intro: [
        'See [the games](/study/BBBBbbb2) and https://mistboard.com/study/CCCCccc3/chap0001.',
      ],
      blocks: [embedding('AAAAaaa1'), { text: '/study/BBBBbbb2' }],
      unrelated: ['/study', '/study/short', '/study/longerThanEight'],
    }).sort(),
    ['AAAAaaa1', 'BBBBbbb2', 'CCCCccc3'],
  );
});

test('a study released at its article moment passes', () => {
  const verdict = judge({});
  assert.equal(verdict.verdict, 'ok');
  assert.equal(FAILING_RELEASE_VERDICTS.has(verdict.verdict), false);
});

for (const [planted, over] of [
  ['public-early', { visibility: 'public', releaseAt: null }],
  ['no-release', { releaseAt: null }],
  ['wrong-release', { releaseAt: new Date('2026-12-16T09:00:00Z') }],
  ['private', { visibility: 'private' }],
]) {
  test(`planted ${planted} fails the check`, () => {
    const verdict = judge(over);
    assert.equal(verdict.verdict, planted);
    assert.ok(FAILING_RELEASE_VERDICTS.has(verdict.verdict));
  });
}

test('an article moved to another day leaves its study out of step', () => {
  assert.equal(judge({}, '2026-12-18T16:00:00.000Z').verdict, 'wrong-release');
});

test('a study the database does not hold fails, so a wrong database cannot pass', () => {
  const [verdict] = judgeStudyReleases(
    [article('scheduled', LIVE_AT, embedding('AAAAaaa1'))],
    {},
    NOW,
  );
  assert.equal(verdict.verdict, 'missing');
  assert.ok(FAILING_RELEASE_VERDICTS.has('missing'));
});

test('old studies and other owners are out of scope', () => {
  const open = { visibility: 'public', releaseAt: null };
  assert.equal(
    judge({ ...open, createdAt: new Date('2026-09-01T00:00:00Z') }).verdict,
    'out-of-scope',
  );
  assert.equal(judge({ ...open, owner: 'someone' }).verdict, 'out-of-scope');
});

test('live articles are not judged, nor the studies they already show', () => {
  const open = { AAAAaaa1: stored({ visibility: 'public', releaseAt: null }) };
  const live = article('live', '2026-12-09T16:00:00.000Z', embedding('AAAAaaa1'));
  const undated = article('undated', null, embedding('AAAAaaa1'));
  const next = article('scheduled', LIVE_AT, embedding('AAAAaaa1'));
  assert.deepEqual(judgeStudyReleases([live], open, NOW), []);
  assert.deepEqual(judgeStudyReleases([next, live], open, NOW), []);
  assert.deepEqual(judgeStudyReleases([undated, next], open, NOW), []);
});

test('a study two scheduled articles share follows the earlier one', () => {
  const later = article('later', '2026-12-18T16:00:00.000Z', embedding('AAAAaaa1'));
  const earlier = article('earlier', LIVE_AT, embedding('AAAAaaa1'));
  const verdicts = judgeStudyReleases([later, earlier], { AAAAaaa1: stored() }, NOW);
  assert.deepEqual(
    verdicts.map((v) => [v.slug, v.verdict]),
    [['earlier', 'ok']],
  );
});
