import assert from 'node:assert/strict';
import { test } from 'node:test';
import { xiangqiEndgamePracticeSets } from '@mistboard/game';
import {
  chapterChanges,
  matchStoredChapters,
  type StoredChapter,
} from './seed-xiangqi-endgame-practice.js';
import { practiceChapterBody } from './seed-xiangqi-practice-study.js';

const set = xiangqiEndgamePracticeSets()[2]!;
const stored = (index: number, patch: Partial<StoredChapter> = {}): StoredChapter => {
  const chapter = set.chapters[index]!;
  const body = practiceChapterBody(chapter);
  return {
    id: `stored-${index}`,
    name: body.name,
    i18n: body.i18n,
    orientation: body.orientation,
    version: 1,
    practice: true,
    practiceGoal: chapter.goal,
    root: body.root,
    ...patch,
  };
};

test('a renamed exercise keeps its chapter, and the rename is a change', () => {
  const old = stored(0, { name: 'A bare horse vs A bare elephant' });
  const matched = matchStoredChapters(set, [stored(1), old]);
  assert.equal(matched.get(set.chapters[0]!.id), old);
  assert.equal(chapterChanges(old, set.chapters[0]!).content, true);
  assert.deepEqual(chapterChanges(stored(0), set.chapters[0]!), {
    content: false,
    orientation: false,
    practice: false,
  });
});

test('an exercise whose position was corrected is still found by its name', () => {
  const moved = stored(0, { root: { rootFen: '4k4/9/9/9/9/9/9/9/9/4K4 r - - 0 1' } });
  assert.equal(matchStoredChapters(set, [moved]).get(set.chapters[0]!.id), moved);
});

test('a hand-made copy of an exercise is left over, and a missing one unmatched', () => {
  const copy = stored(0, { id: 'copy' });
  const matched = matchStoredChapters(set, [stored(0), copy]);
  assert.equal(matched.get(set.chapters[0]!.id)?.id, 'stored-0');
  assert.equal([...matched.values()].includes(copy), false);
  assert.equal(matched.has(set.chapters[1]!.id), false);
});
