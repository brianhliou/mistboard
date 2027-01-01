// Played poor-move arrows while the local engine is ON: layered underneath live
// MultiPV arrows and fallback stored best-move arrows, suppressed on duplicates
// with PV1, suppressed in Threat mode, and hidden together with engine arrows
// when arrows are toggled off (`a`).
import type { XiangqiMove } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CevalLine } from './engine/ceval.js';
import type { EnginePanel, EnginePanelOptions } from './engine/engine-panel.js';
import { computeGameAnalysis, type GameAnalysis } from './game-analysis.js';
import { mountXiangqiReview } from './xiangqi-review.js';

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
      setShowArrows: vi.fn((on: boolean) => opts.onShowArrowsChange?.(on)),
      setOn: vi.fn(),
      dispose: vi.fn(),
    };
  },
}));

function line(multipv: number, pvUci: string[], scoreCp = 40): CevalLine {
  return { multipv, depth: 16, scoreCp, mate: null, pvUci };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function key(name: string): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
  );
}

function arrowLayer(root: HTMLElement): string {
  return root.querySelector('.xq-live-arrows')?.innerHTML ?? '';
}

const PLAYED: XiangqiMove[] = [
  { from: 'b3', to: 'e3' },
  { from: 'h8', to: 'e8' },
];

const ANALYSIS: GameAnalysis = computeGameAnalysis({
  engineId: 'test',
  depth: 12,
  plies: [
    { ply: 0, cp: 250, mate: null, best: 'h3e3' },
    { ply: 1, cp: -300, mate: null, best: 'h8e8' },
    { ply: 2, cp: -300, mate: null, best: 'h3e3' },
  ],
});

afterEach(() => {
  panels.length = 0;
  setPosition.mockClear();
  document.body.replaceChildren();
});

async function mountAtPly0(analysis: GameAnalysis = ANALYSIS): Promise<{
  root: HTMLElement;
  panel: EnginePanelOptions;
}> {
  const root = document.createElement('div');
  document.body.append(root);
  mountXiangqiReview(root, {
    ariaLabel: 'Review',
    title: 'Review',
    summary: '',
    moves: PLAYED,
    analysis: {
      requestLabel: 'Analyse',
      fetchCached: async () => analysis,
      run: async () => analysis,
    },
  });
  await settle();
  key('ArrowLeft');
  key('ArrowLeft');
  const panel = panels.at(-1);
  if (!panel) throw new Error('expected engine panel to mount');
  return { root, panel };
}

describe('played poor-move arrows with local engine ON', () => {
  it('draws the played blunder underneath fallback stored best and live MultiPV arrows', async () => {
    const { root, panel } = await mountAtPly0();
    panel.onToggle?.(true);
    // Before live lines arrive: fallback stored best-move arrow + played blunder underneath.
    const fallback = arrowLayer(root);
    expect(fallback).toContain('xq-arrow--played-blunder');
    expect(fallback).toContain('xq-arrow--best');
    expect(fallback.indexOf('xq-arrow--played-blunder')).toBeLessThan(
      fallback.indexOf('xq-arrow--best'),
    );

    // Live MultiPV lines arrive: played blunder underneath alt and pv1.
    panel.onLines?.([line(1, ['h3e3'], 250), line(2, ['b1c3'], 230)]);
    const live = arrowLayer(root);
    expect(live).toContain('xq-arrow--played-blunder');
    expect(live).toContain('xq-arrow--alt');
    expect(live).toContain('xq-arrow--pv1');
    expect(live.indexOf('xq-arrow--played-blunder')).toBeLessThan(live.indexOf('xq-arrow--alt'));
    expect(live.indexOf('xq-arrow--alt')).toBeLessThan(live.indexOf('xq-arrow--pv1'));

    // Stepping to ply 1 (whose next move was fine): only live MultiPV arrows, no poor arrow.
    // Click ply 1 directly because ply 0 has a grafted best-move fork.
    root.querySelector<HTMLButtonElement>('.move-tree__move')?.click();
    panel.onLines?.([line(1, ['h8e8'], 300)]);
    expect(arrowLayer(root)).toContain('xq-arrow--pv1');
    expect(arrowLayer(root)).not.toContain('xq-arrow--played-');
  });

  it('suppresses duplicate when live PV1 equals played move, and drops colliding alt for played inaccuracy', async () => {
    const { root, panel } = await mountAtPly0();
    panel.onToggle?.(true);
    // Live engine thinks the played move b3-e3 IS PV1: no duplicate poor-move arrow.
    panel.onLines?.([line(1, ['b3e3'], 20)]);
    expect(arrowLayer(root)).toContain('xq-arrow--pv1');
    expect(arrowLayer(root)).not.toContain('xq-arrow--played-blunder');

    // Live engine ranks played move b3-e3 as PV2 (alt): keeps poor-move arrow, drops colliding grey alt.
    panel.onLines?.([line(1, ['h3e3'], 40), line(2, ['b3e3'], 10)]);
    const html = arrowLayer(root);
    expect(html.match(/xq-arrow--played-blunder/g)).toHaveLength(1);
    expect(html.match(/xq-arrow--pv1/g)).toHaveLength(1);
    expect(html).not.toContain('xq-arrow--alt');
    expect(html.indexOf('xq-arrow--played-blunder')).toBeLessThan(html.indexOf('xq-arrow--pv1'));
  });

  it('suppresses the played poor-move arrow in Threat mode and when arrows are toggled off', async () => {
    const { root, panel } = await mountAtPly0();
    panel.onToggle?.(true);
    panel.onLines?.([line(1, ['h3e3'], 250)]);
    expect(arrowLayer(root)).toContain('xq-arrow--played-blunder');

    // Threat mode active (searching, then lines arrived): never draws played poor-move arrow.
    panel.onLines?.(null, { threat: true, nodes: 0, final: false });
    expect(arrowLayer(root)).toBe('');
    panel.onLines?.([line(1, ['h8e8'], 200)], { threat: true, nodes: 0, final: false });
    expect(arrowLayer(root)).toContain('xq-arrow--threat');
    expect(arrowLayer(root)).not.toContain('xq-arrow--played-blunder');

    // Leaving Threat mode restores live PV1 + played poor-move arrow.
    panel.onLines?.([line(1, ['h3e3'], 250)], { threat: false, nodes: 0, final: false });
    expect(arrowLayer(root)).toContain('xq-arrow--pv1');
    expect(arrowLayer(root)).toContain('xq-arrow--played-blunder');

    // `a` key toggles both off and back on.
    key('a');
    expect(arrowLayer(root)).toBe('');
    key('a');
    expect(arrowLayer(root)).toContain('xq-arrow--pv1');
    expect(arrowLayer(root)).toContain('xq-arrow--played-blunder');
  });
});
