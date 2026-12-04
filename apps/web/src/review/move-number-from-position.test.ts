import {
  createInitialXiangqiState,
  getStandardXiangqiLegalMoves,
  parseStandardXiangqiFen,
  type StandardXiangqiGameState,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountVariantAnalysisPage } from '../variant-analysis.js';
import { mountXiangqiAnalysisPage } from '../xiangqi-analysis-page.js';
import { pinXiangqiNotation } from '../xiangqi-notation.js';
import * as ceval from './engine/ceval.js';
import { createGameTree, moveNumberingFromPly, plyBeforeMove, treeRootPly } from './game-tree.js';
import { createMoveTree } from './move-tree.js';
import { xiangqiTreeAdapter } from './xiangqi-tree-adapter.js';

// A board opened from a position numbers its move list and engine lines from
// that position's own move number (#1307): a FEN at move 15 lists "15." first,
// and Black to move there opens "15...". A game from the opening is unchanged.

const START = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR';
const RED_15 = `${START} w - - 0 15`;
const BLACK_15 = `${START} b - - 0 15`;
const PV = ['m1', 'm2', 'm3'];

function stubEngine(): void {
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
        lines: [{ multipv: 1, depth: 12, scoreCp: 20, mate: null, pvUci: PV }],
      };
      request.onUpdate?.(update);
      return update;
    },
    stop: vi.fn(),
    dispose: vi.fn(),
  }));
}

async function firstLine(root: HTMLElement): Promise<string> {
  root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
  let text = '';
  await vi.waitFor(() => {
    text = root.querySelector('.engine-panel__line-pv')?.textContent ?? '';
    expect(text).not.toBe('');
  });
  return text;
}

function rowNumbers(root: ParentNode): string[] {
  return [...root.querySelectorAll('.review-move-list__number')].map((el) => el.textContent ?? '');
}

function xiangqiRoot(fen: string): StandardXiangqiGameState {
  const parsed = parseStandardXiangqiFen(fen);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

function playFirst(n: number, root?: StandardXiangqiGameState) {
  const tree = createGameTree(xiangqiTreeAdapter, [], root);
  let path = tree.first();
  for (let i = 0; i < n; i += 1) {
    const move = getStandardXiangqiLegalMoves(tree.nodeAt(path)!.truth)[0]!;
    path = tree.addMove(path, move)!;
  }
  return tree;
}

beforeEach(() => pinXiangqiNotation('coordinate'));
afterEach(() => {
  pinXiangqiNotation(null);
  window.dispatchEvent(new Event('pagehide'));
  document.body.replaceChildren();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('root ply from the position (#1307)', () => {
  it('counts plies before a fullmove number and side to move', () => {
    expect(plyBeforeMove(1, false)).toBe(0);
    expect(plyBeforeMove(1, true)).toBe(1);
    expect(plyBeforeMove(15, false)).toBe(28);
    expect(plyBeforeMove(15, true)).toBe(29);
    expect(plyBeforeMove(0, false)).toBe(0);
    expect(plyBeforeMove(Number.NaN, true)).toBe(1);
    expect(moveNumberingFromPly(0)).toEqual({ firstMover: 'a', firstNumber: 1 });
    expect(moveNumberingFromPly(29)).toEqual({ firstMover: 'b', firstNumber: 15 });
  });

  it('reads 0 for a variant without the hook and for the xiangqi start', () => {
    // An adapter without the hook (gomoku, three-player banqi) counts from 1.
    expect(treeRootPly({ rootPly: undefined }, xiangqiRoot(RED_15))).toBe(0);
    expect(treeRootPly(xiangqiTreeAdapter, createInitialXiangqiState('t'))).toBe(0);
    expect(treeRootPly(xiangqiTreeAdapter, xiangqiRoot(RED_15))).toBe(28);
    expect(treeRootPly(xiangqiTreeAdapter, xiangqiRoot(BLACK_15))).toBe(29);
  });
});

describe('move tree numbered from the root position', () => {
  it('a red-to-move root at move 15 numbers its first move 15', () => {
    const tree = playFirst(3, xiangqiRoot(RED_15));
    const list = createMoveTree(tree, { onJump: () => {}, plyOffset: 28 });
    expect(rowNumbers(list.el)).toEqual(['15', '16']);
  });

  it('a black-to-move root at move 15 opens "15…" in the black column', () => {
    const tree = playFirst(2, xiangqiRoot(BLACK_15));
    const list = createMoveTree(tree, { onJump: () => {}, plyOffset: 29 });
    expect(rowNumbers(list.el)).toEqual(['15…', '16']);
    const first = list.el.querySelector('.review-move-list__row')!;
    // Empty first-side cell, then Black's move.
    expect(first.children[1]?.classList.contains('review-move-list__move--empty')).toBe(true);
  });

  it('a game from the opening renders byte-for-byte as before', () => {
    const tree = playFirst(4);
    const without = createMoveTree(tree, { onJump: () => {} }).el.innerHTML;
    const zero = createMoveTree(tree, {
      onJump: () => {},
      plyOffset: treeRootPly(xiangqiTreeAdapter, tree.root.truth),
    }).el.innerHTML;
    expect(zero).toBe(without);
    expect(rowNumbers(createMoveTree(tree, { onJump: () => {} }).el)).toEqual(['1', '2']);
  });
});

describe('analysis board: move list and engine lines agree', () => {
  async function xiangqiAt(query: string): Promise<HTMLElement> {
    window.history.replaceState(null, '', `/analysis/xiangqi${query}`);
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiAnalysisPage(root);
    return root;
  }

  it('xiangqi at move 15, red to move: engine line opens "15."', async () => {
    stubEngine();
    const root = await xiangqiAt(`?fen=${encodeURIComponent(RED_15)}`);
    expect(await firstLine(root)).toMatch(/^15\. \S+ \S+ 16\. \S+$/);
  });

  it('xiangqi at move 15, red to move, one move in: list "15", engine "15..."', async () => {
    stubEngine();
    const root = await xiangqiAt(`?fen=${encodeURIComponent(RED_15)}&moves=h3e3`);
    expect(rowNumbers(root)).toEqual(['15']);
    expect(await firstLine(root)).toMatch(/^15\.\.\. \S+ 16\. \S+ \S+$/);
  });

  it('xiangqi at move 15, black to move: engine line opens "15..."', async () => {
    stubEngine();
    const root = await xiangqiAt(`?fen=${encodeURIComponent(BLACK_15)}`);
    expect(await firstLine(root)).toMatch(/^15\.\.\. \S+ 16\. \S+ \S+$/);
  });

  it('jungle at move 15: list "15", engine "15..."', async () => {
    stubEngine();
    const fen = encodeURIComponent('6r/7/7/7/7/7/7/7/E6 r 0 15');
    window.history.replaceState(null, '', `/analysis/jungle?fen=${fen}&moves=a1-a2`);
    const root = document.createElement('div');
    document.body.append(root);
    const picker = document.createElement('div');
    picker.className = 'analysis-variant-picker';
    await mountVariantAnalysisPage(root, 'jungle', picker);
    expect(rowNumbers(root)).toEqual(['15']);
    expect(await firstLine(root)).toMatch(/^15\.\.\. \S+ 16\. \S+ \S+$/);
  });
});
