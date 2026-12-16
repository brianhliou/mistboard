// "Practice with the computer" opens /practice/position from the shown node.
// A node with nothing left to play (a checkmate) has no practice href, and the
// practice page refuses a finished position, so the row hides there each time
// the menu opens instead of leading to a refusal.
import { describe, expect, it } from 'vitest';
import { mountFortressXiangqiReview } from './fortress-xiangqi-review.js';

function practiceRowAfterOpening(href: string | null): HTMLElement | undefined {
  const root = document.createElement('div');
  document.body.append(root);
  mountFortressXiangqiReview(root, {
    ariaLabel: 'Fortress review',
    title: 'Fortress review',
    summary: '',
    moves: [],
    analysis: null,
    practiceFromHere: () => href,
  });
  root.querySelector<HTMLButtonElement>('[data-move-nav-menu]')?.click();
  const row = [...root.querySelectorAll<HTMLElement>('.move-nav-menu__item')].find(
    (el) => el.textContent?.trim() === 'Practice with the computer',
  );
  root.remove();
  return row;
}

describe('tree review practice row', () => {
  it('shows where the node has a practice href', () => {
    const row = practiceRowAfterOpening('/practice/position?fen=x&goal=win&side=red');
    expect(row).toBeDefined();
    expect(row?.hidden).toBe(false);
  });

  it('hides where the node has nothing left to play', () => {
    const row = practiceRowAfterOpening(null);
    expect(row).toBeDefined();
    expect(row?.hidden).toBe(true);
  });
});
