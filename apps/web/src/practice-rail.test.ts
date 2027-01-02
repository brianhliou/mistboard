import { PRACTICE_HARD_BOARDS } from '@mistboard/game';
import { expect, it } from 'vitest';
import {
  type PracticeRailChapter,
  practiceChapterNote,
  practiceGroupHeadings,
  practiceRail,
} from './practice-rail.js';
import { buildStudyRail } from './study-controls.js';

const win = (id: string): PracticeRailChapter => ({ id, practice: true, practiceGoal: 'mate' });
const hold = (id: string): PracticeRailChapter => ({
  id,
  practice: true,
  practiceGoal: 'draw in 15',
});

it('heads the wins and the draws, each where its run starts', () => {
  expect([...practiceGroupHeadings([win('a'), win('b'), hold('c')])]).toEqual([
    ['a', 'Win: 2'],
    ['c', 'Hold the draw: 1'],
  ]);
  expect([...practiceGroupHeadings([hold('c')])]).toEqual([['c', 'Hold the draw: 1']]);
});

it('heads nothing when there is no run to head', () => {
  expect(practiceGroupHeadings([win('a'), hold('b'), win('c')]).size).toBe(0);
  expect(practiceGroupHeadings([win('a'), { id: 'b' }]).size).toBe(0);
  expect(practiceGroupHeadings([]).size).toBe(0);
});

it('marks only the hard positions', () => {
  const rootFen = PRACTICE_HARD_BOARDS[0]!;
  expect(practiceChapterNote({ ...win('a'), root: { rootFen } })).toBe('Hard');
  expect(practiceChapterNote(win('a'))).toBeNull();
  expect(practiceChapterNote({ id: 'a', root: { rootFen } })).toBeNull();
});

it('counts what is solved and ticks an exercise solved on the page', () => {
  const chapters = [{ ...win('a'), solved: true }, win('b'), hold('c')].map((chapter) => ({
    ...chapter,
    name: chapter.id,
    gamebook: false,
    orientation: 'red',
  }));
  const headings = practiceGroupHeadings(chapters);
  const list = buildStudyRail(
    {
      id: 's',
      name: 'Horse endgames',
      description: '',
      visibility: 'public',
      isOwner: false,
      featuredAt: null,
      canFeature: false,
    },
    chapters,
    'b',
    document.createElement('span'),
    {
      onSwitch: () => {},
      onAdd: () => {},
      chapterHref: (id) => `/study/s/${id}`,
      onReorder: async () => null,
      onToggleFeatured: async () => null,
      onOpenStudySettings: () => {},
      onOpenChapterSettings: () => {},
      groupHeading: ({ id }) => headings.get(id) ?? null,
      chapterNote: ({ id }) => (id === 'b' ? 'Hard' : null),
    },
  );
  const rail = practiceRail({ name: 'Horse endgames', slug: 'endgames-horse' }, chapters, list);
  const progress = () => rail.card.querySelector('.practice__rail-sub')?.textContent;
  const rows = () =>
    [...rail.card.querySelectorAll('.study-chapters__row')].map((row) => row.textContent);
  expect(rail.practiceHref).toBe('/practice');
  expect(progress()).toBe('1 of 3 solved');
  expect(rows()).toEqual(['✓a', '2bHard', '3c']);
  rail.markSolved('b');
  rail.markSolved('b');
  expect(progress()).toBe('2 of 3 solved');
  expect(rows()).toEqual(['✓a', '✓bHard', '3c']);
});
