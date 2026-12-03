import {
  type CrazyhouseXiangqiMove,
  crazyhouseXiangqiMoveFromUci,
  STANDARD_BANQI_DEAL,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisVariantId } from '../analysis-catalog.js';
import { mountVariantAnalysisPage } from '../variant-analysis.js';
import { mountBanqiReview } from './banqi-review.js';
import { mountChessReview } from './chess-review.js';
import { mountCrazyhouseXiangqiReview } from './crazyhouse-xiangqi-review.js';
import * as ceval from './engine/ceval.js';

// A mouse resting on a move in an engine line shows a small board with the
// line played through that move (#1286). It shows only moves a click could
// play (#1279): a hidden-piece line is never shown past the move that turns a
// piece up, since past it the engine searched on a guess at the piece.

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

function hover(el: Element, pointerType = 'mouse'): void {
  el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType }));
}
function leave(root: HTMLElement): void {
  root
    .querySelector('.engine-panel__lines')!
    .dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
}

const preview = (root: HTMLElement) => root.querySelector<HTMLElement>('.review-line-preview');
const previewShown = (root: HTMLElement) => {
  const el = preview(root);
  return el !== null && !el.hidden;
};
// The board's markup with its per-render clip-path ids taken out, so two
// drawings of one position compare equal.
const markup = (el: Element | null | undefined) =>
  (el?.innerHTML ?? '').replace(/dark-chess-live-\d+-clip/g, 'clip');
const previewBoard = (root: HTMLElement) =>
  markup(preview(root)?.querySelector('.review-line-preview__board'));
const mainBoard = (root: HTMLElement) =>
  markup(
    [...root.querySelectorAll('.dxq-postgame__board')].find(
      (el) => !el.closest('.review-line-preview'),
    ),
  );

function mountChess() {
  const root = document.createElement('div');
  document.body.append(root);
  mountChessReview(root, {
    ariaLabel: 'Review',
    title: 'Review',
    summary: '',
    moves: [{ from: 'e2', to: 'e4' }],
    analysis: null,
    initialPosition: 'end',
  });
  return root;
}

function mountBanqi() {
  const root = document.createElement('div');
  document.body.append(root);
  mountBanqiReview(
    root,
    'line-preview-test',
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
  return root;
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

describe('hover a move in an engine line to see the line on a small board (#1286)', () => {
  it('chess: shows the position after the hovered move and follows the pointer', async () => {
    stubEngine(['e7e5', 'g1f3', 'b8c6']);
    const root = mountChess();
    await engineOn(root);
    expect(preview(root)).toBeNull();

    const spans = moveSpans(root);
    hover(spans[0]!);
    expect(previewShown(root)).toBe(true);
    expect(preview(root)!.getAttribute('aria-hidden')).toBe('true');
    expect(spans[0]!.classList.contains('engine-panel__pv-move--hovered')).toBe(true);
    const afterFirst = previewBoard(root);
    expect(afterFirst).not.toBe('');
    expect(afterFirst).not.toBe(mainBoard(root));

    hover(moveSpans(root)[1]!);
    expect(previewShown(root)).toBe(true);
    expect(previewBoard(root)).not.toBe(afterFirst);
    expect(moveSpans(root)[0]!.classList.contains('engine-panel__pv-move--hovered')).toBe(false);
    expect(moveSpans(root)[1]!.classList.contains('engine-panel__pv-move--hovered')).toBe(true);

    hover(moveSpans(root)[0]!);
    expect(previewBoard(root)).toBe(afterFirst);

    leave(root);
    expect(previewShown(root)).toBe(false);
    expect(root.querySelector('.engine-panel__pv-move--hovered')).toBeNull();
  });

  it('chess: a move the rules refuse shows nothing, and the score chip clears it', async () => {
    stubEngine(['e7e5', 'e1e3', 'b8c6']);
    const root = mountChess();
    await engineOn(root);

    hover(moveSpans(root)[0]!);
    expect(previewShown(root)).toBe(true);
    hover(moveSpans(root)[1]!);
    expect(previewShown(root)).toBe(false);

    hover(moveSpans(root)[0]!);
    expect(previewShown(root)).toBe(true);
    hover(root.querySelector('.engine-panel__line-eval')!);
    expect(previewShown(root)).toBe(false);
  });

  it('touch and pen pointers show nothing', async () => {
    stubEngine(['e7e5', 'g1f3', 'b8c6']);
    const root = mountChess();
    await engineOn(root);

    hover(moveSpans(root)[1]!, 'touch');
    hover(moveSpans(root)[1]!, 'pen');
    expect(previewShown(root)).toBe(false);
    expect(root.querySelector('.engine-panel__pv-move--hovered')).toBeNull();
  });

  it('moving to another position takes the preview down', async () => {
    stubEngine(['e7e5', 'g1f3', 'b8c6']);
    const root = mountChess();
    await engineOn(root);

    hover(moveSpans(root)[1]!);
    expect(previewShown(root)).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-review-nav="prev"], .review-nav__prev')?.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await vi.waitFor(() => expect(previewShown(root)).toBe(false));
  });

  it('banqi: the flip is shown, nothing past it ever is', async () => {
    // Misty's banqi dialect has 0-indexed ranks: a0a0 is the flip on a1.
    stubEngine(['a0a0', 'b0b0', 'c0c0']);
    const root = mountBanqi();
    await engineOn(root);
    const spans = moveSpans(root);
    expect(spans[1]!.classList.contains('engine-panel__pv-move--past-reveal')).toBe(true);

    hover(spans[1]!);
    hover(spans[2]!);
    expect(previewShown(root)).toBe(false);

    hover(moveSpans(root)[0]!);
    expect(previewShown(root)).toBe(true);
    // From the flip straight onto a move past it: the board goes away rather
    // than keep or extend the line.
    hover(moveSpans(root)[1]!);
    expect(previewShown(root)).toBe(false);
    expect(root.querySelector('.engine-panel__pv-move--hovered')).toBeNull();
  });

  it('jieqi: a line through a face-down move is shown up to that move and no further', async () => {
    // Black to move after Red's a1-a2. Pikafish ranks are 0-indexed: e9e8 is
    // the face-up general's step, b0c2 a face-down horse leaving b1.
    stubEngine(['e9e8', 'b0c2', 'e8e9']);
    const fen =
      'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1 rnbaabnrccpppppPPPPPCCNRABABRN';
    const root = await mountAnalysis('jieqi', `?fen=${encodeURIComponent(fen)}&moves=a1-a2`);
    await engineOn(root);

    hover(moveSpans(root)[1]!);
    expect(previewShown(root)).toBe(true);
    hover(moveSpans(root)[2]!);
    expect(previewShown(root)).toBe(false);
  });

  it('crazyhouse: the preview board is its own, and the main board still drops', async () => {
    // The chariot takes the horse, the chariot takes back: Red to move with a
    // horse in hand. The line opens with that drop.
    stubEngine(['N@e5', 'i10i9']);
    const moves = ['b3b10', 'a10b10'].map((uci) => crazyhouseXiangqiMoveFromUci(uci)!);
    const root = document.createElement('div');
    document.body.append(root);
    const lines: CrazyhouseXiangqiMove[][] = [];
    mountCrazyhouseXiangqiReview(root, {
      ariaLabel: 'Crazyhouse Xiangqi analysis',
      title: 'Crazyhouse Xiangqi analysis',
      summary: '',
      moves,
      analysis: null,
      onLineChange: (line) => lines.push(line),
    });
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    await engineOn(root);

    hover(moveSpans(root)[0]!);
    expect(previewShown(root)).toBe(true);
    const shown = preview(root)!;
    expect(shown.querySelector('[data-hand]')).toBeNull();
    leave(root);

    const main = (sq: string) =>
      [...root.querySelectorAll(`[data-square="${sq}"]`)].find(
        (el) => !el.closest('.review-line-preview'),
      )!;
    root.querySelector<HTMLElement>('[data-hand="red"] [data-role="horse"]')!.click();
    main('e5').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(lines.at(-1)?.at(-1)).toMatchObject({ drop: 'horse', to: 'e5' });
  });
});
