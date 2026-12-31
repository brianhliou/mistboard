import { deriveXiangqiPuzzleDifficulty } from '@mistboard/game';
import { loadSeedPuzzleRegistry } from '@mistboard/game/puzzle-seed';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { puzzleServingRating } from '../../../server/src/puzzle-rating.js';
import type { PuzzleSummary } from './adapter.js';
import {
  clearGuestPuzzles,
  dismissRatingPrompt,
  isRatingPromptDismissed,
  loadGuestPuzzles,
  loadPuzzleDifficulty,
  loadSeenPuzzles,
  parsePuzzleDifficulty,
  puzzleDifficultyAvailability,
  recordGuestPuzzle,
  rotatePuzzleOrder,
  savePuzzleDifficulty,
  saveSeenPuzzles,
} from './storage.js';

// This test environment has no localStorage of its own.
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

function puzzle(id: string, rating: number, theme: string): PuzzleSummary {
  return {
    id,
    variant: 'xiangqi',
    title: id,
    sideToMove: 'red',
    goal: { type: 'winning-advantage', winner: 'red' },
    themes: [theme],
    motifs: [],
    solutionPlyCount: 3,
    rating,
    ratingProvisional: false,
  };
}

describe('adaptive puzzle rotation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('starts near the player rating, explores, then appends oldest seen puzzles', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const puzzles = [
      puzzle('far', 2100, 'mate'),
      puzzle('near', 1510, 'fork'),
      puzzle('nearer', 1495, 'pin'),
      puzzle('mid', 1650, 'capture'),
      puzzle('explore', 2300, 'quiet'),
      puzzle('seen-new', 1500, 'fork'),
      puzzle('seen-old', 1500, 'fork'),
    ];
    const ordered = rotatePuzzleOrder(
      puzzles,
      new Map([
        ['seen-new', 20],
        ['seen-old', 10],
      ]),
      new Map([['xiangqi', 1500]]),
    );

    // The two unseen puzzles within 100 of the target come first, in either
    // order; seen puzzles stay last, oldest first.
    expect(new Set(ordered.slice(0, 2).map(({ id }) => id))).toEqual(new Set(['near', 'nearer']));
    expect(ordered[2]?.id).toBe('mid');
    expect(ordered.slice(0, 5).map(({ id }) => id)).toContain('explore');
    expect(ordered.slice(-2).map(({ id }) => id)).toEqual(['seen-old', 'seen-new']);
  });

  // A corpus shaped like prod's around 1500: a few dozen puzzles per 100 points.
  const corpus = Array.from({ length: 300 }, (_, i) =>
    puzzle(`p-${i}`, 1200 + ((i * 37) % 600), ['mate', 'fork', 'pin', 'capture'][i % 4]!),
  );
  it('opens fresh visits on different first five puzzles', () => {
    // Puzzles 45 points apart, more than the old 0-30 jitter, and only five
    // within the explore window: nearest-first served this exact first five on
    // every visit with nothing seen. A band draw varies it.
    const sparse = [
      ...[1500, 1545, 1590, 1635, 1680].map((rating, i) => puzzle(`s-${i}`, rating, `t${i}`)),
      ...Array.from({ length: 20 }, (_, i) => puzzle(`far-${i}`, 2400 + i, `f${i}`)),
    ];
    const visit = (): string =>
      rotatePuzzleOrder(sparse, new Map(), new Map([['xiangqi', 1500]]))
        .slice(0, 5)
        .map(({ id }) => id)
        .join(',');
    const firstFives = new Set(Array.from({ length: 10 }, visit));
    expect(firstFives.size).toBeGreaterThan(1);
  });

  it('opens on any puzzle in the near band, not only the nearest few', () => {
    const openers = new Set(
      Array.from(
        { length: 40 },
        () => rotatePuzzleOrder(corpus, new Map(), new Map([['xiangqi', 1500]]))[0]!.id,
      ),
    );
    expect(openers.size).toBeGreaterThan(20);
  });

  it('draws the matched picks inside the band around the target', () => {
    for (let visit = 0; visit < 20; visit += 1) {
      const ordered = rotatePuzzleOrder(corpus, new Map(), new Map([['xiangqi', 1500]]));
      for (const [index, { rating }] of ordered.slice(0, 20).entries()) {
        // Every fifth pick explores within 300; the rest stay within 100.
        expect(Math.abs(rating - 1500)).toBeLessThanOrEqual(index % 5 === 4 ? 300 : 100);
      }
    }
  });

  it('widens outward once the near band is used up', () => {
    const ordered = rotatePuzzleOrder(corpus, new Map(), new Map([['xiangqi', 1500]]));
    const meanDistance = (slice: readonly PuzzleSummary[]) =>
      slice.reduce((sum, { rating }) => sum + Math.abs(rating - 1500), 0) / slice.length;
    expect(meanDistance(ordered.slice(0, 50))).toBeLessThan(meanDistance(ordered.slice(-50)));
  });
});

describe('seen-set capacity', () => {
  afterEach(() => vi.restoreAllMocks());

  it('remembers more puzzles than the served corpus so rotation does not recycle', () => {
    // The cap bounds localStorage, but if it falls below the corpus then
    // eviction re-serves puzzles the visitor has already seen while genuinely
    // unseen ones wait. At 200 against a 1,605-puzzle corpus that happened
    // after 200 puzzles with ~1,400 untouched.
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    });

    const CORPUS = 1_605;
    const seen = new Map<string, number>();
    for (let index = 0; index < CORPUS; index += 1) seen.set(`puzzle-${index}`, index);
    saveSeenPuzzles(seen);

    const reloaded = loadSeenPuzzles();
    expect(reloaded.size).toBe(CORPUS);
    // The oldest entry must survive: it is the one eviction drops first, and
    // dropping it is what makes an already-seen puzzle look unseen.
    expect(reloaded.has('puzzle-0')).toBe(true);
    expect(reloaded.has(`puzzle-${CORPUS - 1}`)).toBe(true);
  });

  // #1460: the live set passed the old 5,000 cap on 2026-12-21 (5,828) and
  // will pass 7,000. Ids are shaped like the mined ones (about 40 characters)
  // so the stored size is the one a phone pays.
  it.each([5_828, 7_500])(
    'keeps all %i seen puzzles and serves only unseen ones first',
    (seenCount) => {
      const store = new Map<string, string>();
      vi.stubGlobal('window', {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => void store.set(key, value),
        },
      });
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const id = (index: number) =>
        `xq-mined-hxq_${index.toString(16).padStart(24, '0')}-${index % 100}`;
      const UNSEEN = 40;
      const corpus = Array.from({ length: seenCount + UNSEEN }, (_, index) =>
        puzzle(id(index), 1500, 'fork'),
      );
      const seen = new Map<string, number>();
      for (let index = 0; index < seenCount; index += 1) {
        seen.set(id(index), 1_766_300_000_000 + index);
      }
      saveSeenPuzzles(seen);

      const reloaded = loadSeenPuzzles();
      expect(reloaded.size).toBe(seenCount);
      expect(reloaded.has(id(0))).toBe(true);
      const firstServed = rotatePuzzleOrder(corpus, reloaded).slice(0, UNSEEN);
      expect(firstServed.filter((entry) => reloaded.has(entry.id))).toEqual([]);
      // About 57 bytes an entry.
      expect(store.get('mistboard:puzzles:seen')!.length).toBeLessThan(seenCount * 60);
    },
  );

  it('bounds the stored list at 20,000 entries, about 1.2MB', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    });
    const seen = new Map<string, number>();
    for (let index = 0; index < 20_500; index += 1) {
      seen.set(`xq-mined-hxq_${index.toString(16).padStart(24, '0')}-${index % 100}`, index);
    }
    saveSeenPuzzles(seen);
    const reloaded = loadSeenPuzzles();
    expect(reloaded.size).toBe(20_000);
    // The oldest entries go first.
    expect(Math.min(...reloaded.values())).toBe(500);
    expect(store.get('mistboard:puzzles:seen')!.length).toBeLessThan(1_200_000);
  });
});

describe('bounded explore', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the explore pick near the viewer rating instead of anywhere in the pool', () => {
    // The explore pick ignores rating scoring on purpose. Drawing it uniformly
    // was harmless while every puzzle shared one of four depth-derived
    // ratings; once a real difficulty prior spread them across 1255-2600 it
    // started handing a 1300-rated viewer a 2600 puzzle.
    const near = Array.from({ length: 20 }, (_, i) => puzzle(`near-${i}`, 1300 + i, 'fork'));
    const wild = Array.from({ length: 20 }, (_, i) => puzzle(`wild-${i}`, 2400 + i, 'mate'));

    // Sweep the random draw across its whole range so the assertion does not
    // depend on one lucky value.
    const picked = new Set<string>();
    for (let r = 0; r < 1; r += 0.05) {
      vi.spyOn(Math, 'random').mockReturnValue(r);
      for (const p of rotatePuzzleOrder(
        [...near, ...wild],
        new Map(),
        new Map([['xiangqi', 1300]]),
      )) {
        picked.add(p.id);
      }
      vi.restoreAllMocks();
    }
    // Everything still appears -- this bounds WHERE the explore pick draws
    // from, it does not remove puzzles from the queue.
    expect(picked.size).toBe(40);

    // With a 1300 target, the first several picks must all come from the near
    // band: the four scored picks by rating, and the 5th by the explore window.
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const ordered = rotatePuzzleOrder([...near, ...wild], new Map(), new Map([['xiangqi', 1300]]));
    const firstTen = ordered.slice(0, 10);
    expect(firstTen.every(({ id }) => id.startsWith('near-'))).toBe(true);
  });

  it('widens the window when nothing sits near the target', () => {
    // A viewer far outside the corpus still gets variety, from the closest
    // band available rather than nothing.
    const only = Array.from({ length: 10 }, (_, i) => puzzle(`only-${i}`, 2400 + i, 'mate'));
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const ordered = rotatePuzzleOrder(only, new Map(), new Map([['xiangqi', 1000]]));
    expect(ordered).toHaveLength(10);
    expect(new Set(ordered.map(({ id }) => id)).size).toBe(10);
  });
});

describe('#712 serving order and new-player start', () => {
  afterEach(() => vi.restoreAllMocks());

  it('matches on the serving rating, not the displayed prior', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    // Both show 1800, but players reveal 'revealed-often' far more than its
    // prior says; its serving rating is 2400. A 1800 player gets the other.
    const ordered = rotatePuzzleOrder(
      [
        { ...puzzle('revealed-often', 1800, 'mate'), servingRating: 2400 },
        { ...puzzle('as-rated', 1700, 'fork'), servingRating: 1800 },
      ],
      new Map(),
      new Map([['xiangqi', 1800]]),
    );
    expect(ordered[0]?.id).toBe('as-rated');
  });

  it('starts a player with no rating at 1800', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const ordered = rotatePuzzleOrder(
      [puzzle('easy', 1500, 'fork'), puzzle('harder', 1800, 'mate')],
      new Map(),
    );
    expect(ordered[0]?.id).toBe('harder');
  });
});

describe('#717 difficulty levels', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['easiest', 1200],
    ['easier', 1500],
    ['normal', 1800],
    ['harder', 2100],
    ['hardest', 2400],
  ] as const)('matches and explores around the %s target', (level, target) => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const pool = [1200, 1500, 1800, 2100, 2400].flatMap((rating) =>
      Array.from({ length: 25 }, (_, index) => ({
        ...puzzle(`${rating}-${index}`, 1500, 'mate'),
        servingRating: rating,
      })),
    );
    const ordered = rotatePuzzleOrder(pool, new Map(), new Map([['xiangqi', 1800]]), level);
    expect(ordered.slice(0, 4).map(({ servingRating }) => servingRating)).toEqual(
      Array(4).fill(target),
    );
    expect(Math.abs(ordered[4]!.servingRating! - target)).toBeLessThanOrEqual(300);
  });

  it('shifts all five levels measurably on the committed seed pool', () => {
    const pool = loadSeedPuzzleRegistry('xiangqi').map((entry) => {
      if (entry.variant !== 'xiangqi') throw new Error('Unexpected puzzle variant');
      const prior = deriveXiangqiPuzzleDifficulty(entry).score;
      return {
        ...puzzle(entry.id, prior, entry.themes[0] ?? ''),
        solutionPlyCount: entry.solution.length,
        servingRating: puzzleServingRating({ prior, solutionPlyCount: entry.solution.length }),
      };
    });
    const means = (['easiest', 'easier', 'normal', 'harder', 'hardest'] as const).map((level) => {
      const ratings: number[] = [];
      for (const draw of [0.1, 0.5, 0.9]) {
        vi.spyOn(Math, 'random').mockReturnValue(draw);
        ratings.push(
          ...rotatePuzzleOrder(pool, new Map(), new Map([['xiangqi', 1800]]), level)
            // The offline seed is 38 puzzles; longer samples exhaust its
            // sparse ends. Live mined rows need a separate production read.
            .slice(0, 5)
            .map((entry) => entry.servingRating!),
        );
      }
      return ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length;
    });
    for (let index = 1; index < means.length; index += 1) {
      expect(means[index]! - means[index - 1]!, JSON.stringify(means)).toBeGreaterThan(100);
    }
  }, 120_000);

  it('widens a sparse band through unseen puzzles before recycling old ones', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const pool = [
      puzzle('old-easy', 1200, 'mate'),
      puzzle('new-normal', 1800, 'fork'),
      puzzle('new-easy', 1200, 'mate'),
      puzzle('new-nearby', 1400, 'pin'),
    ];
    const ordered = rotatePuzzleOrder(
      pool,
      new Map([['old-easy', 1]]),
      new Map([['xiangqi', 1800]]),
      'easiest',
    );
    expect(ordered.map(({ id }) => id)).toEqual([
      'new-easy',
      'new-nearby',
      'new-normal',
      'old-easy',
    ]);
    expect(new Set(ordered.map(({ id }) => id)).size).toBe(pool.length);
  });

  it('counts only unseen puzzles in the active selection against serving ratings', () => {
    const pool = [
      { ...puzzle('seen', 1800, 'mate'), servingRating: 2400 },
      { ...puzzle('near', 1800, 'fork'), servingRating: 2400 },
      puzzle('far', 1800, 'pin'),
    ];
    expect(puzzleDifficultyAvailability(pool, new Map([['seen', 1]]), 1800, 'hardest')).toEqual({
      nearby: 1,
      unseen: 2,
    });
    expect(
      puzzleDifficultyAvailability(pool, new Map(pool.map(({ id }) => [id, 1])), 1800, 'hardest'),
    ).toEqual({
      nearby: 0,
      unseen: 0,
    });
  });
});

describe('difficulty preference', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('defaults invalid or absent preferences to normal and saves all five levels', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    });
    expect(loadPuzzleDifficulty()).toBe('normal');
    for (const value of ['toString', '__proto__', 'HARDER', '']) {
      store.set('mistboard:puzzles:difficulty', value);
      expect(loadPuzzleDifficulty()).toBe('normal');
    }
    for (const level of ['easiest', 'easier', 'normal', 'harder', 'hardest'] as const) {
      savePuzzleDifficulty(level);
      expect(loadPuzzleDifficulty()).toBe(level);
      expect(parsePuzzleDifficulty(level)).toBe(level);
    }
  });

  it('keeps training usable when local storage is blocked', () => {
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('blocked');
      },
    });
    expect(loadPuzzleDifficulty()).toBe('normal');
    expect(() => savePuzzleDifficulty('harder')).not.toThrow();
  });
});

describe('signed-out puzzles kept for the rating card', () => {
  const HOUR = 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('forgets a puzzle after 24 hours', () => {
    recordGuestPuzzle({ id: 'old', rating: 1900, solved: true }, NOW - 24 * HOUR);
    recordGuestPuzzle({ id: 'new', rating: 1500, solved: true }, NOW - 23 * HOUR);
    expect(loadGuestPuzzles(NOW).map((entry) => entry.id)).toEqual(['new']);
    // The next write drops it from storage too.
    recordGuestPuzzle({ id: 'now', rating: 1500, solved: false }, NOW);
    expect(window.localStorage.getItem('mistboard:puzzles:guest-recent')).not.toContain('old');
  });

  it('keeps the first outcome of a puzzle', () => {
    recordGuestPuzzle({ id: 'a', rating: 1500, solved: false }, NOW);
    recordGuestPuzzle({ id: 'a', rating: 1500, solved: true }, NOW + 1);
    expect(loadGuestPuzzles(NOW + 2)).toEqual([{ id: 'a', rating: 1500, solved: false, at: NOW }]);
    clearGuestPuzzles();
    expect(loadGuestPuzzles(NOW + 2)).toEqual([]);
  });

  it('snoozes the card for 30 days', () => {
    expect(isRatingPromptDismissed(NOW)).toBe(false);
    dismissRatingPrompt(NOW);
    expect(isRatingPromptDismissed(NOW + 30 * 24 * HOUR - 1)).toBe(true);
    expect(isRatingPromptDismissed(NOW + 30 * 24 * HOUR)).toBe(false);
  });

  it('survives storage that is broken or holds something else', () => {
    window.localStorage.setItem('mistboard:puzzles:guest-recent', '[null,{"id":3},"x"]');
    expect(loadGuestPuzzles(NOW)).toEqual([]);
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    expect(loadGuestPuzzles(NOW)).toEqual([]);
    expect(isRatingPromptDismissed(NOW)).toBe(false);
    expect(() => {
      recordGuestPuzzle({ id: 'a', rating: 1500, solved: true }, NOW);
      dismissRatingPrompt(NOW);
    }).not.toThrow();
  });
});
