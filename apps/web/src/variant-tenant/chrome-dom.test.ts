import { afterEach, describe, expect, it, vi } from 'vitest';
import { shouldFollowLatestMove, syncMoveListScroll } from './chrome-dom.js';

// The phone move strip: the list, then the result block, in one sideways
// scroller (live-review.css). Layout is stubbed: the strip is 390 wide and
// scrolls 1000.
function strip(activeIndex: number) {
  const scroller = document.createElement('div');
  scroller.className = 'game-table-moves';
  const list = document.createElement('ol');
  for (let i = 0; i < 3; i += 1) {
    const row = document.createElement('li');
    const move = document.createElement('button');
    move.textContent = `m${i}`;
    if (i === activeIndex) move.classList.add('active');
    row.append(move);
    list.append(row);
  }
  const result = document.createElement('div');
  result.className = 'game-result';
  scroller.append(list, result);
  document.body.append(scroller);
  Object.defineProperties(scroller, {
    scrollWidth: { value: 1390 },
    clientWidth: { value: 390 },
  });
  const scrollTo = vi.fn();
  scroller.scrollTo = scrollTo;
  return { scroller, list, scrollTo };
}

describe('syncMoveListScroll', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('follows a finished game to the end of the strip, so its result shows (#1334)', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    const { scroller, list, scrollTo } = strip(2);
    syncMoveListScroll(list);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scroller.scrollLeft).toBe(1390);
  });

  it('still centres an earlier move while scrubbing', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    const { list, scrollTo } = strip(0);
    syncMoveListScroll(list);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});

// shouldFollowLatestMove decides whether a live tenant move list jumps to the
// latest move. It mirrors the chess shell's shouldAutoScrollMoveList so every
// variant room follows new moves the same way.
describe('shouldFollowLatestMove', () => {
  it('follows the latest move on the first live render with moves', () => {
    expect(shouldFollowLatestMove({ live: true, plyCount: 3 }, undefined)).toBe(true);
  });

  it('follows when a new ply arrives while already live', () => {
    expect(
      shouldFollowLatestMove({ live: true, plyCount: 4 }, { plyCount: 3, wasLive: true }),
    ).toBe(true);
  });

  it('stays put on an unchanged live render (e.g. a clock tick)', () => {
    expect(
      shouldFollowLatestMove({ live: true, plyCount: 4 }, { plyCount: 4, wasLive: true }),
    ).toBe(false);
  });

  it('does not pull the list while scrubbing an older position', () => {
    expect(
      shouldFollowLatestMove({ live: false, plyCount: 4 }, { plyCount: 4, wasLive: true }),
    ).toBe(false);
  });

  it('follows when returning from a scrubbed position to live', () => {
    expect(
      shouldFollowLatestMove({ live: true, plyCount: 4 }, { plyCount: 4, wasLive: false }),
    ).toBe(true);
  });

  it('does not follow when there are no moves yet', () => {
    expect(shouldFollowLatestMove({ live: true, plyCount: 0 }, undefined)).toBe(false);
  });

  it('follows after a reset when a reused list drops to a smaller ply count', () => {
    // A new game reuses the same list element; the ply count shrinks, which
    // reads as "changed" and re-follows rather than getting stuck.
    expect(
      shouldFollowLatestMove({ live: true, plyCount: 1 }, { plyCount: 9, wasLive: true }),
    ).toBe(true);
  });
});
