// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { type PuzzleSummary, puzzleSolvePrompt } from './adapter.js';
import { puzzlePhoneMenuHead } from './phone-menu.js';
import { goalLabel, sourceGameLines, withSelectedSource } from './queue-panel.js';

const credit = {
  name: 'DPXQ',
  event: 'World Championship',
  red: 'Red Player',
  black: 'Black Player',
  url: 'http://www.dpxq.com/hldcg/search/view_m_1.html',
};
const puzzle: PuzzleSummary = {
  id: 'position-only',
  variant: 'xiangqi',
  title: 'Black mate in 3',
  sideToMove: 'black',
  goal: { type: 'checkmate', winner: 'black' },
  themes: [],
  motifs: [],
  solutionPlyCount: 5,
  rating: 1600,
  ratingProvisional: true,
  credit,
};
afterEach(() => {
  window.history.replaceState(null, '', '/');
});

it('the unsolved prompt states the mate bound without relying on the title', () => {
  expect(puzzleSolvePrompt(puzzle)).toBe('Mate in 3 | Black to move');
  expect(goalLabel(puzzle)).toBe('Mate in 3');
  expect(puzzleSolvePrompt({ ...puzzle, goal: { type: 'winning-advantage' } })).toBe(
    'Black to move',
  );
});

it('position-only source credit has players and archive link, with no hosted-game link', () => {
  const host = document.createElement('div');
  host.append(...sourceGameLines(puzzle, true));
  expect(host.firstElementChild?.textContent).toBe('From game');
  expect(host.children[1]?.className).toBe('puzzle-source-event');
  expect(host.children[1]?.textContent).toBe(credit.event);
  expect(host.querySelector<HTMLElement>('.puzzle-source-event')?.title).toBe(credit.event);
  expect(host.textContent).toContain('World Championship');
  expect(host.textContent).toContain('Red Player');
  expect(host.textContent).toContain('Black Player');
  expect(host.querySelectorAll('a')).toHaveLength(1);
  expect(host.querySelector('a')?.getAttribute('href')).toBe(credit.url);
  expect(host.innerHTML).not.toContain('/historical-xiangqi/');
});

it('a Reserve credit names the year after the event, unless the event already says it', () => {
  const dated = document.createElement('div');
  dated.append(...sourceGameLines({ ...puzzle, credit: { ...credit, year: 1998 } }, true));
  expect(dated.querySelector('.puzzle-source-event')?.textContent).toBe(
    'World Championship (1998)',
  );
  expect(dated.textContent).toContain('Red Player');
  expect(dated.textContent).toContain('Black Player');
  expect(dated.querySelector('a')?.getAttribute('href')).toBe(credit.url);
  const named = document.createElement('div');
  named.append(
    ...sourceGameLines(
      { ...puzzle, credit: { ...credit, event: '1998 World Championship', year: 1998 } },
      true,
    ),
  );
  expect(named.querySelector('.puzzle-source-event')?.textContent).toBe('1998 World Championship');
});

it('a credit whose event is a broadcast here has one Review game link and no archive credit (#1251)', () => {
  const boardId = 'world-championship-2019-world-championship-2019-r01-r01t02';
  const host = document.createElement('div');
  host.append(...sourceGameLines({ ...puzzle, credit: { ...credit, boardId } }, true));
  const links = [...host.querySelectorAll('a')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual([`/broadcast/xiangqi/board/${boardId}`]);
  expect(links[0]?.textContent).toBe('Review game');
  expect(links[0]?.closest('.puzzle-source-review')).not.toBeNull();
  expect(host.firstElementChild?.textContent).toBe('From game');
  expect(host.querySelector('.puzzle-source-event')?.textContent).toBe(credit.event);
  expect(host.querySelector('.puzzle-source-credit')).toBeNull();
  expect(host.innerHTML).not.toContain('/historical-xiangqi/');
});

it('a credit with no game page here makes the whole archive credit line one off-site link', () => {
  const host = document.createElement('div');
  host.append(...sourceGameLines(puzzle, true));
  const link = host.querySelector<HTMLAnchorElement>('.puzzle-source-credit a');
  expect(link?.textContent).toBe(`Game courtesy of ${credit.name}`);
  expect(link?.target).toBe('_blank');
  expect(host.querySelector('.puzzle-source-review')).toBeNull();
});

it('a credit player shows without its archive team, which stays in the tooltip (#1251)', () => {
  const host = document.createElement('div');
  host.append(
    ...sourceGameLines(
      {
        ...puzzle,
        credit: { ...credit, red: '印尼 简蕊蕊', black: '湖南 孙浩宇 (大师)' },
      },
      true,
    ),
  );
  const names = [...host.querySelectorAll<HTMLElement>('.puzzle-source-player-name')];
  expect(names.map((n) => n.textContent)).toEqual(['简蕊蕊', '孙浩宇']);
  expect(names.map((n) => n.title)).toEqual(['印尼 简蕊蕊', '湖南 孙浩宇 (大师)']);
});

it('detail credit reaches the selected queue summary and never another puzzle', () => {
  const summary = { ...puzzle, credit: undefined };
  expect(withSelectedSource(summary, puzzle)?.credit).toEqual(credit);
  expect(withSelectedSource({ ...summary, id: 'other' }, puzzle)?.credit).toBeUndefined();
});

it('the phone summary states the unsolved mate objective and source credit, linked once solved', () => {
  const props = {
    queue: [puzzle],
    selectedId: puzzle.id,
    selectedSource: puzzle,
    solvedIds: new Set<string>(),
    variantFilter: 'xiangqi' as const,
    variantFilters: ['xiangqi' as const],
    autoNext: false,
    ratedEnabled: false,
    userRating: null,
    ratingDelta: null,
    onVariantChange: async () => {},
    onAutoNextChange: () => {},
    onRatedChange: () => {},
  };
  const summary = puzzlePhoneMenuHead(props);
  expect(summary?.textContent).toContain('Mate in 3');
  expect(summary?.textContent).toContain('DPXQ');
  expect(summary?.querySelector('a')).toBeNull();
  expect(summary?.querySelector('.puzzle-pm-head__source--position-only')).not.toBeNull();
  // Solved, the credit links out.
  const solved = puzzlePhoneMenuHead({ ...props, solvedIds: new Set([puzzle.id]) });
  expect(solved?.querySelector('a')?.getAttribute('href')).toBe(credit.url);
});

it('before the puzzle is over no credit line links out, and Review game says when it opens', () => {
  const boardId = 'world-championship-2019-world-championship-2019-r01-r01t02';
  const showcase = document.createElement('div');
  showcase.append(...sourceGameLines({ ...puzzle, credit: { ...credit, boardId } }, false));
  expect(showcase.querySelectorAll('a')).toHaveLength(0);
  expect(showcase.querySelector('.puzzle-source-action--locked')?.textContent).toBe(
    'Review game after solving',
  );
  const reserve = document.createElement('div');
  reserve.append(...sourceGameLines(puzzle, false));
  expect(reserve.querySelectorAll('a')).toHaveLength(0);
  expect(reserve.querySelector('.puzzle-source-credit')?.textContent).toBe(
    `Game courtesy of ${credit.name}`,
  );
});

it('a hosted source game is not linked before the puzzle is over', () => {
  const host = document.createElement('div');
  host.append(
    ...sourceGameLines(
      {
        variant: puzzle.variant,
        sourceGame: { gameId: 'g1', ply: 12, hosted: true, event: 'Final' },
      },
      false,
    ),
  );
  expect(host.querySelectorAll('a')).toHaveLength(0);
  host.replaceChildren(
    ...sourceGameLines(
      {
        variant: puzzle.variant,
        sourceGame: { gameId: 'g1', ply: 12, hosted: true, event: 'Final' },
      },
      true,
    ),
  );
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/historical-xiangqi/game/g1?ply=12');
});
