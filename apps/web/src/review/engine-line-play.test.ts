import { STANDARD_BANQI_DEAL } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisVariantId } from '../analysis-catalog.js';
import { mountVariantAnalysisPage } from '../variant-analysis.js';
import { mountBanqiReview } from './banqi-review.js';
import { mountChessReview } from './chess-review.js';
import * as ceval from './engine/ceval.js';
import type { SerializedTree } from './tree-serialize.js';

// A click on a move in an engine line plays the line from the position on
// screen through that move (#1279). Moves the rules refuse stay text, and a
// hidden-piece line stops at the move that turns a piece up: past it the
// engine searched on a guess, while the board turns up the real piece.

function stubEngine(pvUci: readonly string[]): void {
  vi.spyOn(ceval, 'cevalSupported').mockReturnValue(true);
  vi.spyOn(ceval, 'createCeval').mockImplementation((variant) => ({
    variant,
    preload: async () => {},
    evaluate: async (request: ceval.CevalRequest) => {
      const update = {
        depth: 12,
        seldepth: 14,
        nodes: 1000,
        nps: 1_000_000,
        lines: [{ multipv: 1, depth: 12, scoreCp: 20, mate: null, pvUci: [...pvUci] }],
      };
      request.onUpdate?.(update);
      return update;
    },
    stop: vi.fn(),
    dispose: vi.fn(),
  }));
}

async function engineOn(root: HTMLElement): Promise<void> {
  root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
  await vi.waitFor(() => {
    expect(root.querySelector('.engine-panel__pv-move')).not.toBeNull();
  });
}

const moveSpans = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLElement>('.engine-panel__line .engine-panel__pv-move'),
];
const playable = (root: HTMLElement) =>
  moveSpans(root).map((span) => span.classList.contains('engine-panel__pv-move--playable'));

/** The tree's main path, as move tokens from the root. */
function mainline(tree: SerializedTree): string[] {
  const out: string[] = [];
  let node = tree.root.children[0];
  while (node) {
    out.push(node.uci ?? '');
    node = node.children[0];
  }
  return out;
}

function mountChess(moves: Parameters<typeof mountChessReview>[1]['moves']) {
  const root = document.createElement('div');
  document.body.append(root);
  const handle = mountChessReview(root, {
    ariaLabel: 'Review',
    title: 'Review',
    summary: '',
    moves,
    analysis: null,
    initialPosition: 'end',
  });
  return { root, handle };
}

async function mountAnalysis(id: Exclude<AnalysisVariantId, 'xiangqi'>, query: string) {
  window.history.replaceState(null, '', `/analysis/${id}${query}`);
  const root = document.createElement('div');
  document.body.append(root);
  const picker = document.createElement('div');
  picker.className = 'analysis-variant-picker';
  await mountVariantAnalysisPage(root, id, picker);
  return root;
}

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  document.body.replaceChildren();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('click a move in an engine line to play the line to it (#1279)', () => {
  it('chess: plays the line through the clicked move and follows it', async () => {
    stubEngine(['e7e5', 'g1f3', 'b8c6']);
    const { root, handle } = mountChess([{ from: 'e2', to: 'e4' }]);
    await engineOn(root);
    expect(root.querySelector('.engine-panel__line-pv')?.textContent).toMatch(
      /^1\.\.\. \S+ 2\. \S+ \S+$/,
    );
    expect(playable(root)).toEqual([true, true, true]);

    moveSpans(root)[1]!.click();

    expect(mainline(handle.serialize())).toEqual(['e2e4', 'e7e5', 'g1f3']);
    expect(root.querySelector('.review-move-list__move--current')?.textContent).toMatch(/f3/);
  });

  it('chess: a move the rules refuse, and every move after it, stays text', async () => {
    stubEngine(['e7e5', 'e1e3', 'b8c6']);
    const { root, handle } = mountChess([{ from: 'e2', to: 'e4' }]);
    await engineOn(root);
    expect(playable(root)).toEqual([true, false, false]);

    moveSpans(root)[2]!.click();

    expect(mainline(handle.serialize())).toEqual(['e2e4']);
  });

  it('banqi: a flip is playable, the moves after it are not, and say why', async () => {
    // Misty's banqi dialect has 0-indexed ranks: a0a0 is the flip on a1.
    stubEngine(['a0a0', 'b0b0', 'c0c0']);
    const root = document.createElement('div');
    document.body.append(root);
    const handle = mountBanqiReview(
      root,
      'line-play-test',
      { deal: STANDARD_BANQI_DEAL, rules: {} },
      {
        reviewSurface: 'analysis',
        ariaLabel: 'Banqi analysis',
        title: 'Banqi',
        summary: '',
        moves: [],
        initialPosition: 'start',
        analysis: null,
      },
    );
    await engineOn(root);
    expect(playable(root)).toEqual([true, false, false]);
    const past = moveSpans(root)[1]!;
    expect(past.classList.contains('engine-panel__pv-move--past-reveal')).toBe(true);
    expect(past.title).not.toBe('');

    past.click();
    expect(handle.serialize().root.children).toHaveLength(0);

    moveSpans(root)[0]!.click();
    expect(mainline(handle.serialize())).toEqual(['a1a1']);
  });

  it('jieqi: plays through a face-down move and no further', async () => {
    // Black to move after Red's a1-a2. Pikafish ranks are 0-indexed: e9e8 is
    // the face-up general's step, b0c2 a face-down horse leaving b1.
    stubEngine(['e9e8', 'b0c2', 'e8e9']);
    const fen =
      'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1 rnbaabnrccpppppPPPPPCCNRABABRN';
    const root = await mountAnalysis('jieqi', `?fen=${encodeURIComponent(fen)}&moves=a1-a2`);
    await engineOn(root);
    expect(playable(root)).toEqual([true, true, false]);
    expect(moveSpans(root)[2]!.classList.contains('engine-panel__pv-move--past-reveal')).toBe(true);
  });
});
