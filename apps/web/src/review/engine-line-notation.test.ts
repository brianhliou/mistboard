import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  applyAtomicXiangqiMove,
  createInitialAtomicXiangqiState,
  createInitialStandardXiangqiState,
  formatAtomicXiangqiMoves,
  formatXiangqiMoves,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PuzzleSession } from '../puzzles/adapter.js';
import { xiangqiPuzzleAdapter } from '../puzzles/xiangqi-adapter.js';
import { mountVariantAnalysisPage } from '../variant-analysis.js';
import { pinXiangqiNotation, xiangqiNotationChangedEvent } from '../xiangqi-notation.js';
import { mountChessReview } from './chess-review.js';
import * as ceval from './engine/ceval.js';
import { pvMoveListLabels } from './engine/pv-move-list-labels.js';
import { mountXiangqiReview } from './xiangqi-review.js';

// An engine line is printed beside a move list, so it reads in that move
// list's notation: the reader's xiangqi notation on every xiangqi surface
// (analysis, review, studies, broadcasts, puzzles), SAN for chess. The puzzle
// page once printed `g8-g10 e8-d6` beside a move list in algebraic.

function stubEngine(pv: readonly string[]): void {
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
        lines: [{ multipv: 1, depth: 12, scoreCp: 20, mate: null, pvUci: [...pv] }],
      };
      request.onUpdate?.(update);
      return update;
    },
    stop: vi.fn(),
    dispose: vi.fn(),
  }));
}

const lineText = (root: ParentNode): string =>
  root.querySelector('.engine-panel__line-pv')?.textContent ?? '';

async function switchOnAndRead(root: ParentNode): Promise<string> {
  root.querySelector<HTMLButtonElement>('.engine-panel__switch')!.click();
  let text = '';
  await vi.waitFor(() => {
    text = lineText(root);
    expect(text).not.toBe('');
  });
  return text;
}

const XQ_PV = ['h3e3', 'h10g8', 'h1g3'];
const XQ_MOVES = [
  { from: 'h3', to: 'e3' },
  { from: 'h10', to: 'g8' },
  { from: 'h1', to: 'g3' },
] as const;
const xqLabels = (style: Parameters<typeof formatXiangqiMoves>[1]): string[] =>
  formatXiangqiMoves([...XQ_MOVES], style, createInitialStandardXiangqiState('expected'));

afterEach(() => {
  pinXiangqiNotation(null);
  window.dispatchEvent(new Event('pagehide'));
  document.body.replaceChildren();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('pvMoveListLabels', () => {
  const hooks = {
    decode: (uci: string) => (uci.startsWith('?') ? null : uci),
    isLegal: (_truth: number, move: string) => move !== 'bad',
    applyMove: (truth: number) => truth + 1,
    moveLabel: (move: string, truth: number) => `${move.toUpperCase()}@${truth}`,
    fallback: (uci: string) => `raw:${uci}`,
  };

  it('labels each move from the position it is played in', () => {
    expect(pvMoveListLabels(['a', 'b', 'c'], 0, hooks)).toEqual(['A@0', 'B@1', 'C@2']);
  });

  it('falls back for the rest of the line from an unreadable or illegal move', () => {
    expect(pvMoveListLabels(['a', '?x', 'c'], 0, hooks)).toEqual(['A@0', 'raw:?x', 'raw:c']);
    expect(pvMoveListLabels(['a', 'bad', 'c'], 0, hooks)).toEqual(['A@0', 'raw:bad', 'raw:c']);
  });

  it('falls back when the label or the rules throw', () => {
    const throwing = {
      ...hooks,
      moveLabel: (move: string, truth: number) => {
        if (move === 'b') throw new Error('outside the replay');
        return `${move}@${truth}`;
      },
    };
    expect(pvMoveListLabels(['a', 'b', 'c'], 0, throwing)).toEqual(['a@0', 'raw:b', 'raw:c']);
  });
});

describe('engine lines read in the move list notation', () => {
  it('puzzle: the lines follow the reader notation, algebraic by default', async () => {
    stubEngine(XQ_PV);
    const analysis = xiangqiPuzzleAdapter.createAnalysis!();
    const root = document.createElement('div');
    root.append(analysis.engineEl);
    document.body.append(root);
    const start = createInitialStandardXiangqiState('puzzle');
    const session = {
      puzzle: { sideToMove: 'red', initial: start },
      playedMoves: [],
    } as unknown as PuzzleSession;
    try {
      analysis.refresh(session, start, document.createElement('div'));
      // Unnumbered: the puzzle's move list numbers its rows its own way.
      const text = await switchOnAndRead(root);
      expect(text).toBe(xqLabels('algebraic').join(' '));
      expect(text).not.toContain('h3-e3');
      pinXiangqiNotation('wxf');
      window.dispatchEvent(new Event(xiangqiNotationChangedEvent));
      expect(lineText(root)).toBe(xqLabels('wxf').join(' '));
    } finally {
      analysis.dispose();
    }
  });

  it('xiangqi review: the lines follow the reader notation and its changes', async () => {
    stubEngine(XQ_PV);
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: [],
      analysis: null,
    });
    const [m1, m2, m3] = xqLabels('algebraic');
    expect(await switchOnAndRead(root)).toBe(`1. ${m1} ${m2} 2. ${m3}`);
    pinXiangqiNotation('wxf');
    window.dispatchEvent(new Event(xiangqiNotationChangedEvent));
    const [w1, w2, w3] = xqLabels('wxf');
    expect(lineText(root)).toBe(`1. ${w1} ${w2} 2. ${w3}`);
  });

  it('atomic xiangqi analysis: the lines follow the reader notation', async () => {
    const pv = ['h10g8', 'h1g3'];
    stubEngine(pv);
    window.history.replaceState(null, '', '/analysis/atomic-xiangqi?moves=h3-e3');
    const root = document.createElement('div');
    document.body.append(root);
    const picker = document.createElement('div');
    picker.className = 'analysis-variant-picker';
    await mountVariantAnalysisPage(root, 'atomic-xiangqi', picker);
    const afterOne = applyAtomicXiangqiMove(createInitialAtomicXiangqiState('expected'), {
      from: 'h3',
      to: 'e3',
    });
    const [b1, r2] = formatAtomicXiangqiMoves(
      [
        { from: 'h10', to: 'g8' },
        { from: 'h1', to: 'g3' },
      ],
      'algebraic',
      afterOne,
    );
    expect(await switchOnAndRead(root)).toBe(`1... ${b1} 2. ${r2}`);
    expect(b1).not.toBe('h10-g8');
  });

  it('chess review: the lines read in SAN like its move list', async () => {
    stubEngine(['e7e5', 'g1f3']);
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
    expect(await switchOnAndRead(root)).toBe('1... e5 2. Nf3');
  });
});

// Every browser engine panel spells its lines through one of two shared paths:
// a tree review's move list (tree-review.ts, pvMoveListLabels), or a shared
// per-variant bundle (`*_ENGINE_PV_FORMAT`) for a panel outside a tree review.
// A new mount that hand-rolls a per-move formatter fails here.
describe('every engine panel mount goes through a shared PV formatter', () => {
  const SRC = join(__dirname, '..');
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
    });

  it('mounts outside the tree review spread a shared bundle', () => {
    const mounts = sources(SRC).filter((path) =>
      readFileSync(path, 'utf8').includes('createEnginePanel('),
    );
    const rel = mounts.map((path) => relative(SRC, path)).sort();
    expect(rel).toContain('review/tree-review.ts');
    for (const path of mounts) {
      const text = readFileSync(path, 'utf8');
      if (relative(SRC, path) === 'review/engine/engine-panel.ts') continue;
      if (relative(SRC, path) === 'review/tree-review.ts') {
        expect(text).toMatch(
          /formatPvLine: presentation\.engine\.pvStopsAfter \? undefined : formatPvLineAsMoveList/,
        );
        continue;
      }
      expect(text, relative(SRC, path)).toMatch(/\.\.\.[A-Z_]+_ENGINE_PV_FORMAT/);
    }
  });

  it('no tree presentation overrides the move list spelling', () => {
    for (const path of sources(join(SRC, 'review'))) {
      if (!/-review\.ts$/.test(path) || path.endsWith('tree-review.ts')) continue;
      expect(readFileSync(path, 'utf8'), relative(SRC, path)).not.toMatch(/\bformatPvLine:/);
    }
  });
});
