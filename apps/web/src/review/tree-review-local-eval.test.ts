// The move list shows the browser engine's deepest eval for each position the
// reader has had the engine on (#1281): written from the panel's stream, kept
// across a remount, never replaced by a shallower search, and never shown
// beside the root (it has no move).

import {
  type JieqiColor,
  type JieqiGameState,
  type JieqiMove,
  type JieqiPlayerView,
  jieqiStateToPikafishFen,
  STANDARD_JIEQI_DEAL,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnginePanel, EnginePanelEval, EnginePanelOptions } from './engine/engine-panel.js';
import { formatScore } from './engine/engine-panel.js';
import { sharedLocalEvalStore } from './engine/local-eval-store.js';
import { computeGameAnalysis, type GameAnalysis } from './game-analysis.js';
import { makeJieqiTreeAdapter } from './jieqi-tree-adapter.js';
import { mountTreeReview, type TreePresentation } from './tree-review.js';

const { panels, setPosition } = vi.hoisted(() => ({
  panels: [] as EnginePanelOptions[],
  setPosition: vi.fn<EnginePanel['setPosition']>(),
}));
vi.mock('./engine/engine-panel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./engine/engine-panel.js')>()),
  createEnginePanel: (opts: EnginePanelOptions) => {
    panels.push(opts);
    return {
      el: document.createElement('section'),
      supported: true,
      setPosition,
      setShowArrows: vi.fn(),
      setOn: vi.fn(),
      dispose: vi.fn(),
    };
  },
}));

afterEach(() => {
  setPosition.mockClear();
  panels.length = 0;
  document.body.replaceChildren();
});

function presentation(): TreePresentation<
  JieqiMove,
  JieqiGameState,
  JieqiPlayerView,
  JieqiColor,
  unknown,
  unknown
> {
  return {
    adapter: makeJieqiTreeAdapter('local-eval-test', STANDARD_JIEQI_DEAL),
    engine: {
      panelVariant: 'jieqi',
      positionMode: 'fen',
      fen: (truth) => jieqiStateToPikafishFen(truth, { public: true }),
      jieqiRule: () => 'legacy',
      formatPvMove: (uci) => uci,
    },
    boardHostClassName: 'test-board',
    boardWrapClassName: 'test-wrap',
    defaultBoardAriaLabel: 'Jieqi board',
    boardAspect: 1,
    boardCols: 9,
    perspective: (flipped) => (flipped ? 'black' : 'red'),
    seatFor: () => null,
    createBoard: () => ({ render: vi.fn(), setArrows: vi.fn(), setMarkers: vi.fn() }),
    animateMove: vi.fn(),
    shapeToArrow: (shape) => shape,
    shapeToMarker: (shape) => shape,
  };
}

function mount(analysis: GameAnalysis | null = null) {
  const root = document.createElement('div');
  document.body.append(root);
  const handle = mountTreeReview(root, presentation(), {
    ariaLabel: 'Jieqi review',
    title: 'Local evals',
    summary: '',
    moves: [{ from: 'a4', to: 'a5' }],
    initialPosition: 'start',
    analysis: analysis
      ? {
          requestLabel: 'Analyse',
          fetchCached: async () => analysis,
          run: async () => analysis,
        }
      : null,
  });
  const panel = panels.at(-1)!;
  const cellEval = () =>
    root.querySelector('.review-move-list__move .review-move-list__eval') as HTMLElement | null;
  /** The panel's stream for the position it was last sent. */
  const emit = (depth: number, cp: number | null, mate: number | null = null) => {
    const [movesUci, initialFen, , noProgressLimit, jieqiRule] = setPosition.mock.lastCall!;
    const result: EnginePanelEval = {
      depth,
      cp,
      mate,
      input: {
        movesUci,
        ...(initialFen !== undefined ? { initialFen } : {}),
        ...(noProgressLimit !== undefined ? { noProgressLimit } : {}),
        ...(jieqiRule !== undefined ? { jieqiRule } : {}),
      },
    };
    panel.onEval?.(result);
  };
  const step = (key: 'ArrowRight' | 'ArrowLeft') =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  return { handle, cellEval, emit, step };
}

describe('move list local engine evals', () => {
  it('shows the deepest local eval beside the move and keeps it across a remount', () => {
    const first = mount();
    try {
      expect(first.cellEval()?.textContent).toBe('');
      // The root has no move cell: its eval goes nowhere in the list.
      first.emit(18, 500);
      expect(first.cellEval()?.textContent).toBe('');

      first.step('ArrowRight');
      first.emit(6, 40);
      expect(first.cellEval()?.textContent).toBe(formatScore('jieqi', 40, null));
      expect(first.cellEval()?.title).toBe('Depth 6');
      first.emit(12, 25);
      expect(first.cellEval()?.textContent).toBe(formatScore('jieqi', 25, null));
      // A shallower search (the engine restarted on this position) does not replace it.
      first.emit(4, 300);
      expect(first.cellEval()?.textContent).toBe(formatScore('jieqi', 25, null));
      expect(first.cellEval()?.title).toBe('Depth 12');
    } finally {
      first.handle.destroy();
    }
    sharedLocalEvalStore().flush();

    // A fresh mount of the same game, engine off: the eval is there already.
    const again = mount();
    try {
      expect(again.cellEval()?.textContent).toBe(formatScore('jieqi', 25, null));
      expect(again.cellEval()?.classList.contains('review-move-list__eval--local')).toBe(true);
    } finally {
      again.handle.destroy();
    }
  });

  it('keeps a whole-game analysis eval until a strictly deeper local search', async () => {
    // The test above left a depth-12 local eval on this move: shallower, so the
    // analysis (depth 16) keeps the slot.
    const analysis = computeGameAnalysis({
      engineId: 'pikafish-jieqi',
      depth: 16,
      plies: [
        { ply: 0, cp: 20, mate: null, best: null, pv: [] },
        { ply: 1, cp: 150, mate: null, best: null, pv: [] },
      ],
    });
    const view = mount(analysis);
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const server = view.cellEval()?.textContent;
      expect(server).toBeTruthy();
      expect(view.cellEval()?.classList.contains('review-move-list__eval--local')).toBe(false);

      view.step('ArrowRight');
      // Equal depth is not deeper: the analysis stays.
      view.emit(16, -75);
      expect(view.cellEval()?.textContent).toBe(server);

      view.emit(22, -75);
      expect(view.cellEval()?.textContent).toBe(formatScore('jieqi', -75, null));
      expect(view.cellEval()?.title).toBe('Depth 22');
      expect(view.cellEval()?.classList.contains('review-move-list__eval--local')).toBe(true);
    } finally {
      view.handle.destroy();
    }
  });
});
