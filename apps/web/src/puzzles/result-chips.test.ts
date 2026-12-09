import { expect, it, vi } from 'vitest';
import { puzzleResultChips } from './result-chips.js';

const results = [
  { id: 'xq-a', outcome: 'solved' as const },
  { id: 'xq-b', outcome: 'recovered' as const },
  { id: 'xq-c', outcome: 'failed' as const },
  { id: 'xq-d', outcome: 'skipped' as const },
];

function items(nav: HTMLElement) {
  return [...nav.querySelectorAll<HTMLElement>('.puzzle-streak-chip')];
}

it('marks each outcome with its own shape and label, not colour alone', () => {
  const nav = puzzleResultChips(results, 'xq-e', { label: 'Session', text: 'mark' });
  expect(items(nav).map((chip) => [chip.dataset.outcome ?? 'current', chip.textContent])).toEqual([
    ['solved', '✓'],
    ['recovered', '✓'],
    ['failed', '✗'],
    ['skipped', '–'],
    ['current', ''],
  ]);
  const labels = items(nav).map((chip) => chip.getAttribute('aria-label'));
  expect(labels[0]).toContain('solved');
  expect(labels[1]).toContain('solved after a mistake');
  expect(new Set(labels).size).toBe(labels.length);
});

it('shows the puzzle in play as a pending slot that tracks a mistake and a failure', () => {
  for (const [state, label] of [
    [undefined, 'Current puzzle'],
    ['mistake', 'Current puzzle, a mistake made'],
    ['failed', 'Current puzzle, solution shown'],
  ] as const) {
    const nav = puzzleResultChips([], 'xq-a', {
      label: 'Session',
      text: 'mark',
      ...(state ? { currentState: state } : {}),
    });
    const slot = nav.querySelector<HTMLElement>('.puzzle-streak-chip--current');
    expect(slot?.tagName).toBe('SPAN');
    expect(slot?.dataset.currentState).toBe(state ?? 'pending');
    expect(slot?.getAttribute('aria-current')).toBe('step');
    expect(slot?.getAttribute('aria-label')).toBe(label);
    expect(slot?.textContent).toBe('');
  }
});

it('leaves the pending slot empty in an index row too', () => {
  const nav = puzzleResultChips(results, 'xq-z', { label: 'Run', text: 'index' });
  const slot = nav.querySelector<HTMLElement>('.puzzle-streak-chip--current');
  expect(slot?.textContent).toBe('');
  expect(slot?.getAttribute('aria-label')).toBe('Current puzzle');
  expect(items(nav)[0]?.textContent).toBe('1');
});

it('rings the practised chip and offers Back to current', () => {
  const onCurrent = vi.fn();
  const onPick = vi.fn();
  const nav = puzzleResultChips(results, 'xq-e', {
    label: 'Session',
    text: 'mark',
    selectedId: 'xq-b',
    onCurrent,
    onPick,
  });
  const chips = items(nav);
  expect(chips[1]?.getAttribute('aria-current')).toBe('step');
  expect(chips[1]?.classList.contains('puzzle-streak-chip--selected')).toBe(true);
  expect(nav.querySelectorAll('[aria-current]')).toHaveLength(1);
  const slot = chips.at(-1)!;
  expect(slot.tagName).toBe('BUTTON');
  expect(slot.hasAttribute('aria-current')).toBe(false);

  const back = nav.querySelector<HTMLButtonElement>('[data-puzzle-back-to-current]');
  expect(nav.firstElementChild).toBe(back);
  expect(back?.textContent).toBe('Back to current');
  back?.click();
  slot.click();
  expect(onCurrent).toHaveBeenCalledTimes(2);

  chips[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  expect(onPick).toHaveBeenCalledWith('xq-a');
});

it('has no Back to current while the puzzle in play is on the board', () => {
  const nav = puzzleResultChips(results, 'xq-e', {
    label: 'Session',
    text: 'mark',
    selectedId: 'xq-e',
    onCurrent: () => {},
  });
  expect(nav.querySelector('[data-puzzle-back-to-current]')).toBeNull();
  expect(nav.querySelector('.puzzle-streak-chip--selected')).toBeNull();
});
