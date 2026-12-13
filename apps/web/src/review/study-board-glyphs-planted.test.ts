// The planted failure for study-board-glyphs-conformance.test.ts: put back the
// Chinese checkers bug (a review board whose setMarkers draws nothing) and show
// that the conformance check's condition holds, the list marking '??' while the
// board has no badge. If this test ever fails, the conformance check has
// stopped being able to see a board that drops its glyphs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountStudyReview, type StudyReviewConfig } from './study-review.js';
import type { TreeReviewHandle } from './tree-review.js';

vi.mock('./chinese-checkers-review-board.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./chinese-checkers-review-board.js')>();
  return {
    ...real,
    createChineseCheckersReviewBoard: (
      ...args: Parameters<typeof real.createChineseCheckersReviewBoard>
    ) => ({ ...real.createChineseCheckersReviewBoard(...args), setMarkers() {} }),
  };
});

let handle: TreeReviewHandle | null = null;
beforeEach(() => {
  vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
});
afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.replaceChildren();
  vi.unstubAllEnvs();
});

it('a Chinese checkers board that ignores its markers is what the conformance check flags', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  handle = await mountStudyReview('chinese-checkers', root, {
    title: 'Study',
    summary: '',
    ariaLabel: 'Study board',
    reviewSurface: 'study',
    initialTree: {
      version: 1,
      root: { children: [{ uci: 'e4-d5', annotations: { glyphs: [4] }, children: [] }] },
    },
    initialPosition: 'end',
  } as StudyReviewConfig);
  const listed = [...root.querySelectorAll('.review-move-list__suffix')].map((el) =>
    el.textContent?.trim(),
  );
  expect(listed).toContain('??');
  expect(root.querySelectorAll('.xq-marker--glyph')).toHaveLength(0);
});
