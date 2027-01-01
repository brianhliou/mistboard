import { PRACTICE_SECTIONS } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mountPracticeIndex,
  type PracticeCardDto,
  type PracticeExerciseDto,
  practiceSetProgress,
} from './practice-index.js';
import { saveSolvedExercise } from './practice-solved-storage.js';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  window.history.replaceState({}, '', '/');
});

/** `wins` wins then `holds` draws, the first `solved` of them solved. */
function exercises(prefix: string, wins: number, holds: number, solved = 0): PracticeExerciseDto[] {
  return Array.from({ length: wins + holds }, (_, i) => ({
    id: `${prefix}${i + 1}`,
    hold: i >= wins,
    solved: i < solved,
  }));
}

const CARDS = PRACTICE_SECTIONS.flatMap((section) => section.cards);

function card(slug: string, patch: Partial<PracticeCardDto> = {}): PracticeCardDto {
  const entry = CARDS.find((candidate) => candidate.slug === slug);
  if (!entry) throw new Error(`no card ${slug}`);
  return { ...entry, studyId: `id-${slug}`, exercises: exercises(slug, 2, 1), ...patch };
}

async function mount(cards: PracticeCardDto[]): Promise<HTMLElement> {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ sections: [{ id: 'endgames', title: 'Basic endgames', cards }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    ),
  );
  const root = document.createElement('div');
  document.body.append(root);
  mountPracticeIndex(root);
  await vi.waitFor(() => expect(root.querySelector('.practice-index')).not.toBeNull());
  return root;
}

const text = (root: HTMLElement, selector: string) => root.querySelector(selector)?.textContent;
const href = (root: HTMLElement, selector: string) =>
  root.querySelector(selector)?.getAttribute('href');

describe('practice page', () => {
  it('states the question, the totals and where to start', async () => {
    const root = await mount([card('endgames-soldier'), card('endgames-chariot')]);
    expect(text(root, 'h1')).toBe('Basic endgames');
    expect(text(root, '.practice-index__lead')).toBe(
      'Few pieces are left. Is it a win or a draw? Learn 6 standard positions by playing them out against the computer: 4 to win, 2 to hold.',
    );
    expect(text(root, '.practice-index__start')).toBe('Start with the soldier');
    expect(href(root, '.practice-index__start')).toBe('/study/id-endgames-soldier');
    expect(text(root, '.practice-index__progress')).toBe('0 of 6 solved');
  });

  it('groups the sets by level and gives each a board and its win and draw counts', async () => {
    const root = await mount(CARDS.map((entry) => card(entry.slug)));
    const levels = [...root.querySelectorAll('.practice-index__level')].map((level) => [
      level.querySelector('h2')?.textContent,
      ...[...level.querySelectorAll('h3')].map((title) => title.textContent),
    ]);
    expect(levels).toEqual([
      ['Start here', 'Soldier endgames', 'Chariot endgames'],
      ['Harder', 'Horse endgames', 'Cannon endgames'],
    ]);
    for (const set of root.querySelectorAll('.practice-index__set')) {
      expect(set.querySelector('.practice-index__board svg')).not.toBeNull();
      expect(set.querySelector('.practice-index__counts')?.textContent).toBe('2 to win, 1 to hold');
    }
    expect(root.textContent).not.toContain('Not enough to win');
  });

  it("names a set after its study, in the reader's locale", async () => {
    window.history.replaceState({}, '', '/zh-hans/practice');
    const root = await mount([
      card('endgames-horse', {
        name: 'Horse endgames',
        i18n: { 'zh-Hans': { name: '马类残局' } },
      }),
    ]);
    expect(text(root, '.practice-index__set h3')).toBe('马类残局');
    expect(text(root, '.practice-index__counts')).toBe('2 个取胜，1 个守和');
  });

  it('opens the lead position, and links the full table and the editor', async () => {
    const root = await mount([card('endgames-chariot')]);
    expect(href(root, '.practice-index__caption a')).toBe(
      '/practice/endgames-chariot/chariot-vs-full-defence',
    );
    const links = [...root.querySelectorAll('.practice-index__foot a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/blog/xiangqi-endgames',
      '/editor/xiangqi',
    ]);
    // Without the chariot set the lead position has nothing to open.
    const without = await mount([card('endgames-horse')]);
    expect(without.querySelector('.practice-index__figure')).toBeNull();
  });

  it('continues at the first unsolved exercise, skipping finished sets', async () => {
    const root = await mount([
      card('endgames-soldier', { exercises: exercises('s', 2, 1, 3) }),
      card('endgames-chariot', { exercises: exercises('c', 2, 1, 1) }),
    ]);
    expect(text(root, '.practice-index__start')).toBe('Continue: Chariot endgames');
    expect(href(root, '.practice-index__start')).toBe('/study/id-endgames-chariot/c2');
    const solved = [...root.querySelectorAll('.practice-index__solved')].map((p) => p.textContent);
    expect(solved).toEqual(['✓ 3 of 3 solved', '1 of 3 solved']);
  });

  it("counts a guest's solves kept in this browser", async () => {
    saveSolvedExercise('s1');
    saveSolvedExercise('s1');
    const root = await mount([card('endgames-soldier', { exercises: exercises('s', 2, 1) })]);
    expect(text(root, '.practice-index__progress')).toBe('1 of 3 solved');
    expect(href(root, '.practice-index__set')).toBe('/study/id-endgames-soldier/s2');
  });

  it('offers no start button once everything is solved', async () => {
    const root = await mount([card('endgames-soldier', { exercises: exercises('s', 2, 1, 3) })]);
    expect(root.querySelector('.practice-index__start')).toBeNull();
    expect(text(root, '.practice-index__progress')).toBe('3 of 3 solved');
  });

  it('says so when no set resolves', async () => {
    const root = await mount([]);
    expect(text(root, '.practice-index__notice')).toBe('No practice sets are published yet.');
  });
});

describe('practiceSetProgress', () => {
  it('does not count an exercise solved both here and on the account twice', () => {
    const set = card('endgames-soldier', { exercises: exercises('s', 2, 1, 1) });
    expect(practiceSetProgress(set, new Set(['s1', 's3', 'elsewhere']))).toMatchObject({
      win: 2,
      hold: 1,
      solved: 2,
      next: 's2',
    });
  });
});
