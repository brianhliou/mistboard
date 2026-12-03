import {
  type CrazyhouseXiangqiMove,
  crazyhouseXiangqiMoveFromUci,
  STANDARD_BANQI_DEAL,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisVariantId } from '../analysis-catalog.js';
import { DISPLAY_PREFERENCES_CHANGE_EVENT } from '../display-preferences.js';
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
  stubEngineLines([pvUci]);
}

function stubEngineLines(pvs: ReadonlyArray<readonly string[]>): void {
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
        lines: pvs.map((pvUci, i) => ({
          multipv: i + 1,
          depth: 12,
          scoreCp: 20 - i,
          mate: null,
          pvUci: [...pvUci],
        })),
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

// happy-dom has no layout and no Web Animations: a piece's box is placed from
// its square (a1 bottom left), and animate() records who was asked to move.
const SQUARE_PX = 40;
const animatedEls: Element[] = [];
const animatedFrames: Keyframe[][] = [];
let animateStubbed = false;

function stubBoardMotion(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const square = /^([a-z])(\d+)$/.exec(this.getAttribute('data-piece-square') ?? '');
    const x = square ? (square[1]!.charCodeAt(0) - 97) * SQUARE_PX : 0;
    const y = square ? (12 - Number(square[2])) * SQUARE_PX : 0;
    const size = square ? SQUARE_PX : 0;
    return {
      left: x,
      top: y,
      right: x + size,
      bottom: y + size,
      width: size,
      height: size,
      x,
      y,
      toJSON: () => ({}),
    } as DOMRect;
  });
  animateStubbed = true;
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(this: Element, keyframes: Keyframe[]) {
      animatedEls.push(this);
      animatedFrames.push(keyframes);
      const animation = new EventTarget() as EventTarget & { cancel: () => void };
      animation.cancel = () => animation.dispatchEvent(new Event('cancel'));
      queueMicrotask(() => animation.dispatchEvent(new Event('finish')));
      return animation;
    },
  });
}

function stubReducedMotion(): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query.includes('reduce'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
  // The glide speed is cached until the display settings say they changed.
  window.dispatchEvent(new Event(DISPLAY_PREFERENCES_CHANGE_EVENT));
}

/** Squares of the preview's pieces asked to glide since the last call. */
function previewGlides(): string[] {
  const squares = animatedEls
    .filter((el) => el.closest('.review-line-preview'))
    .map((el) => el.getAttribute('data-piece-square') ?? '?')
    .sort();
  animatedEls.length = 0;
  return squares;
}

const lineMoves = (root: HTMLElement, multipv: number) => [
  ...root.querySelectorAll<HTMLElement>(
    `.engine-panel__line[data-multipv="${multipv}"] .engine-panel__pv-move`,
  ),
];

afterEach(() => {
  if (animateStubbed) {
    delete (Element.prototype as { animate?: unknown }).animate;
    animateStubbed = false;
  }
  animatedEls.length = 0;
  animatedFrames.length = 0;
  window.dispatchEvent(new Event(DISPLAY_PREFERENCES_CHANGE_EVENT));
});

describe('the hover board glides between any two lines it shows (#1286)', () => {
  it('first showing is instant', async () => {
    stubEngine(['e7e5', 'g1f3', 'b8c6']);
    stubBoardMotion();
    const root = mountChess();
    await engineOn(root);

    hover(moveSpans(root)[2]!);
    expect(previewShown(root)).toBe(true);
    expect(previewGlides()).toEqual([]);
    leave(root);
    hover(moveSpans(root)[1]!);
    expect(previewShown(root)).toBe(true);
    expect(previewGlides()).toEqual([]);
  });

  it('one line to another keeps the board up and glides only the pieces that differ', async () => {
    stubEngineLines([
      ['e7e5', 'g1f3', 'b8c6'],
      ['c7c5', 'g1f3', 'd7d6'],
    ]);
    stubBoardMotion();
    const root = mountChess();
    await engineOn(root);

    hover(lineMoves(root, 1)[1]!);
    const shownRoot = preview(root)!;
    const host = shownRoot.querySelector('.review-line-preview__board');
    previewGlides();

    hover(lineMoves(root, 2)[1]!);
    expect(preview(root)).toBe(shownRoot);
    expect(shownRoot.querySelector('.review-line-preview__board')).toBe(host);
    expect(previewShown(root)).toBe(true);
    // e5 back to e7 and c7 up to c5 (or the other way round: two black
    // pawns look alike); the knight on f3 and everything else stay put.
    expect(previewGlides()).toEqual(['c5', 'e7']);
  });

  it('a jump of several moves along one line glides every piece that moved', async () => {
    stubEngine(['e7e5', 'g1f3', 'b8c6']);
    stubBoardMotion();
    const root = mountChess();
    await engineOn(root);

    hover(moveSpans(root)[0]!);
    previewGlides();
    hover(moveSpans(root)[2]!);
    expect(previewShown(root)).toBe(true);
    expect(previewGlides()).toEqual(['c6', 'f3']);
    expect(animatedFrames.at(-1)?.at(-1)).toEqual({ transform: 'none' });

    hover(moveSpans(root)[0]!);
    expect(previewGlides()).toEqual(['b8', 'g1']);
  });

  it('reduced motion redraws without a glide', async () => {
    stubEngine(['e7e5', 'g1f3', 'b8c6']);
    stubBoardMotion();
    stubReducedMotion();
    const root = mountChess();
    await engineOn(root);

    hover(moveSpans(root)[0]!);
    hover(moveSpans(root)[2]!);
    expect(previewShown(root)).toBe(true);
    expect(previewGlides()).toEqual([]);
  });

  it('crossing the gap from one row to the next keeps the board up', async () => {
    stubEngineLines([
      ['e7e5', 'g1f3', 'b8c6'],
      ['c7c5', 'g1f3', 'd7d6'],
    ]);
    const root = mountChess();
    await engineOn(root);

    hover(lineMoves(root, 1)[1]!);
    expect(previewShown(root)).toBe(true);
    // The row padding and the list's own padding between two rows.
    hover(root.querySelector('.engine-panel__line[data-multipv="2"]')!);
    expect(previewShown(root)).toBe(true);
    hover(root.querySelector('.engine-panel__lines')!);
    expect(previewShown(root)).toBe(true);
    expect(lineMoves(root, 1)[1]!.classList.contains('engine-panel__pv-move--hovered')).toBe(true);

    hover(lineMoves(root, 2)[1]!);
    expect(previewShown(root)).toBe(true);
    // The score chip still drops it.
    hover(root.querySelector('.engine-panel__line-eval')!);
    expect(previewShown(root)).toBe(false);
  });

  it('banqi: two flips trade nothing, and the glide leaves the board as a fresh drawing', async () => {
    stubEngineLines([['a0a0'], ['b0b0']]);
    stubBoardMotion();
    const root = mountBanqi();
    await engineOn(root);

    hover(lineMoves(root, 1)[0]!);
    previewGlides();
    hover(lineMoves(root, 2)[0]!);
    expect(previewShown(root)).toBe(true);
    // a1 turns back down and b1 turns up: no tile slides between them.
    expect(previewGlides()).toEqual([]);
    const glided = previewBoard(root);

    leave(root);
    hover(lineMoves(root, 2)[0]!);
    expect(previewBoard(root)).toBe(glided);
  });

  it('jieqi: a glide between two face-down previews adds nothing to the drawing', async () => {
    // Black's general steps, then Red's face-down horse leaves b1 (line 1) or
    // h1 (line 2). Every other tile on both boards is face down.
    stubEngineLines([
      ['e9e8', 'b0c2'],
      ['e9e8', 'h0g2'],
    ]);
    stubBoardMotion();
    const fen =
      'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1 rnbaabnrccpppppPPPPPCCNRABABRN';
    const root = await mountAnalysis('jieqi', `?fen=${encodeURIComponent(fen)}&moves=a1-a2`);
    await engineOn(root);

    hover(lineMoves(root, 1)[1]!);
    expect(previewShown(root)).toBe(true);
    previewGlides();
    hover(lineMoves(root, 2)[1]!);
    expect(previewShown(root)).toBe(true);
    const glides = previewGlides();
    expect(glides.length).toBeGreaterThan(0);
    // The only thing written is a transform keyframe pair.
    for (const frames of animatedFrames) {
      expect(frames.map((frame) => Object.keys(frame))).toEqual([['transform'], ['transform']]);
    }
    const glided = previewBoard(root);

    leave(root);
    hover(lineMoves(root, 2)[1]!);
    expect(previewBoard(root)).toBe(glided);
  });
});
