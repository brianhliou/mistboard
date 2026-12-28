// With the local engine OFF, the board follows lichess: the position a judged move was
// played FROM shows the better move the stored analysis named (so "?? h3-e3 was best."
// is an arrow where h3-e3 could have been played), and the judged move's own position
// shows only its glyph badge. A quiet move gets the eval track's single best move; a
// jieqi reveal gets its ranked alternatives (never a line past the reveal). Positions
// whose next move was fine draw no arrows.
import {
  applyJieqiMove,
  banqiRulesFromView,
  CHINESE_CHECKERS_DEFAULT_RULES,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  createInitialBanqiState,
  createInitialJieqiState,
  type DuckXiangqiTurn,
  formatChineseCheckersMove,
  getBanqiLegalMoves,
  getBanqiPlayerView,
  getChineseCheckersLegalMoves,
  getJieqiLegalMoves,
  type JieqiMove,
  STANDARD_BANQI_DEAL,
  STANDARD_JIEQI_DEAL,
  type XiangqiMove,
} from '@mistboard/game';
import { afterEach, describe, expect, it } from 'vitest';
import type { DecisionOverlay } from './analysis-marks.js';
import { mountBanqiReview } from './banqi-review.js';
import { mountChessReview } from './chess-review.js';
import { mountChineseCheckersReview } from './chinese-checkers-review.js';
import { mountDarkChessReview } from './dark-chess-review.js';
import { mountDuckXiangqiReview } from './duck-xiangqi-review.js';
import { computeGameAnalysis, type GameAnalysis } from './game-analysis.js';
import { mountJieqiReview } from './jieqi-review.js';
import { mountXiangqiReview } from './xiangqi-review.js';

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

function glyphLayer(root: HTMLElement): string {
  return root.querySelector('.xq-live-glyphs, .jieqi-board-markers')?.innerHTML ?? '';
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('stored best-move arrows on the review board (engine off)', () => {
  // Red's b3-e3 collapses the eval; the engine wanted h3-e3. Black's reply is fine.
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

  function mount(): HTMLElement {
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: PLAYED,
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => ANALYSIS,
        run: async () => ANALYSIS,
      },
    });
    return root;
  }

  it('draws the better move on the position before the judged move, the badge on it', async () => {
    const root = mount();
    await settle();
    // Mount lands on the tip (ply 2, Black's fine reply): no arrow, no badge.
    expect(arrowLayer(root)).not.toContain('xq-arrow--best');
    expect(glyphLayer(root)).not.toContain('>??<');
    key('ArrowLeft'); // ply 1: the blunder b3-e3 itself
    expect(root.textContent).toContain('Blunder. h3-e3 was best.');
    expect(arrowLayer(root)).not.toContain('xq-arrow--best');
    expect(glyphLayer(root)).toContain('>??</text>');
    expect(glyphLayer(root)).toContain('xq-marker--blunder');
    key('ArrowLeft'); // the start position, where h3-e3 was available
    const html = arrowLayer(root);
    expect(html.match(/xq-arrow--best/g)).toHaveLength(1);
    expect(html.match(/xq-arrow--played-blunder/g)).toHaveLength(1);
    // Played poor-move arrow paints underneath (before) the best-move arrow.
    expect(html.indexOf('xq-arrow--played-blunder')).toBeLessThan(html.indexOf('xq-arrow--best'));
    expect(glyphLayer(root)).not.toContain('>??<');
  });

  it('the board menu row turns both best-move and played poor-move arrows off and on (#1285)', async () => {
    const root = mount();
    await settle();
    key('ArrowLeft');
    key('ArrowLeft');
    expect(arrowLayer(root)).toContain('xq-arrow--best');
    expect(arrowLayer(root)).toContain('xq-arrow--played-blunder');
    const row = root.querySelector<HTMLElement>('[data-review-menu="engine-arrows"]');
    expect(row?.textContent).toContain('Hide best move arrows');
    expect(root.querySelector('.engine-panel input[type="checkbox"]')).toBeNull();
    row?.click();
    expect(arrowLayer(root)).not.toContain('xq-arrow--best');
    expect(arrowLayer(root)).not.toContain('xq-arrow--played-blunder');
    key('a');
    expect(arrowLayer(root)).toContain('xq-arrow--best');
    expect(arrowLayer(root)).toContain('xq-arrow--played-blunder');
  });

  it('styles inaccuracy, mistake, and blunder played arrows under their best-move arrows', async () => {
    const moves: XiangqiMove[] = [
      { from: 'b3', to: 'e3' },
      { from: 'b8', to: 'e8' },
      { from: 'b1', to: 'c3' },
    ];
    const analysis: GameAnalysis = {
      engineId: 'test',
      depth: 12,
      evals: [
        { ply: 0, cp: 0, mate: null, best: 'h3e3', pv: ['h3e3'] },
        { ply: 1, cp: -90, mate: null, best: 'h8e8', pv: ['h8e8'] },
        { ply: 2, cp: 100, mate: null, best: 'h1g3', pv: ['h1g3'] },
        { ply: 3, cp: -300, mate: null, best: 'h8e8', pv: ['h8e8'] },
      ],
      moves: [
        { ply: 1, mover: 'red', judgment: 'inaccuracy', accuracy: 80 },
        { ply: 2, mover: 'black', judgment: 'mistake', accuracy: 60 },
        { ply: 3, mover: 'red', judgment: 'blunder', accuracy: 20 },
      ],
      chancePlies: [],
      unstablePlies: [],
      bestPlayedPlies: [],
      red: { accuracy: 50, inaccuracies: 1, mistakes: 0, blunders: 1, acpl: 150 },
      black: { accuracy: 60, inaccuracies: 0, mistakes: 1, blunders: 0, acpl: 100 },
    };
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves,
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => analysis,
        run: async () => analysis,
      },
    });
    await settle();
    key('ArrowLeft'); // ply 2 (before ply 3 blunder)
    expect(arrowLayer(root)).toContain('xq-arrow--played-blunder');
    expect(arrowLayer(root).indexOf('xq-arrow--played-blunder')).toBeLessThan(
      arrowLayer(root).indexOf('xq-arrow--best'),
    );
    key('ArrowLeft'); // ply 1 (before ply 2 mistake)
    expect(arrowLayer(root)).toContain('xq-arrow--played-mistake');
    expect(arrowLayer(root).indexOf('xq-arrow--played-mistake')).toBeLessThan(
      arrowLayer(root).indexOf('xq-arrow--best'),
    );
    key('ArrowLeft'); // ply 0 (before ply 1 inaccuracy)
    expect(arrowLayer(root)).toContain('xq-arrow--played-inaccuracy');
    expect(arrowLayer(root).indexOf('xq-arrow--played-inaccuracy')).toBeLessThan(
      arrowLayer(root).indexOf('xq-arrow--best'),
    );
  });

  it('suppresses the played poor-move arrow while retro mode hides the ply', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      reviewSurface: 'analysis',
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: PLAYED,
      players: { red: 'Alice', black: 'Bob' },
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => ANALYSIS,
        run: async () => ANALYSIS,
      },
    });
    await settle();
    const learn = root.querySelector<HTMLButtonElement>('.analysis-summary__learn');
    expect(learn).not.toBeNull();
    learn!.click();
    await settle();
    // Retro sits on ply 0 and draws its own red mistake arrow, suppressing engine + poor arrows.
    expect(arrowLayer(root)).toContain('xq-arrow--draw xq-shape--red');
    expect(arrowLayer(root)).not.toContain('xq-arrow--played-blunder');
    expect(arrowLayer(root)).not.toContain('xq-arrow--best');
    // Closing retro restores both played poor-move and best-move arrows.
    root.querySelector<HTMLButtonElement>('.retro-box__close')?.click();
    await settle();
    expect(arrowLayer(root)).toContain('xq-arrow--played-blunder');
    expect(arrowLayer(root)).toContain('xq-arrow--best');
  });

  /** The same game as a study tree, with one green arrow drawn on the start position. */
  const drawnOn = (orig: string, dest: string) => ({
    version: 1 as const,
    root: {
      annotations: { shapes: [{ kind: 'arrow' as const, brush: 'green', orig, dest }] },
      children: [{ uci: 'b3e3', children: [{ uci: 'h8e8', children: [] }] }],
    },
  });

  it('a study arrow on the better move replaces the best-move arrow, not stacks on it', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: PLAYED,
      initialTree: drawnOn('h3', 'e3'),
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => ANALYSIS,
        run: async () => ANALYSIS,
      },
    });
    await settle();
    key('Home');
    expect(arrowLayer(root)).toContain('xq-arrow--draw');
    expect(arrowLayer(root)).not.toContain('xq-arrow--best');
  });

  it('a study arrow on another move leaves the best-move arrow beside it', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: PLAYED,
      initialTree: drawnOn('b3', 'b7'),
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => ANALYSIS,
        run: async () => ANALYSIS,
      },
    });
    await settle();
    key('Home');
    expect(arrowLayer(root)).toContain('xq-arrow--draw');
    expect(arrowLayer(root)).toContain('xq-arrow--best');
  });

  it("the played move takes the colour of the author's mark, not of the grade it replaced", async () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: PLAYED,
      initialTree: {
        version: 1,
        root: {
          children: [
            {
              uci: 'b3e3',
              annotations: { glyphs: [6] },
              children: [{ uci: 'h8e8', children: [] }],
            },
          ],
        },
      },
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => ANALYSIS,
        run: async () => ANALYSIS,
      },
    });
    await settle();
    key('Home');
    expect(arrowLayer(root)).toContain('xq-arrow--played-inaccuracy');
    expect(arrowLayer(root)).not.toContain('xq-arrow--played-blunder');
  });
});

describe('a reveal blunder: ranked alternatives before it, the badge on it (jieqi, engine off)', () => {
  function firstMoves(count: number): JieqiMove[] {
    let state = createInitialJieqiState('t', STANDARD_JIEQI_DEAL);
    const moves: JieqiMove[] = [];
    for (let i = 0; i < count; i += 1) {
      const move = getJieqiLegalMoves(state)[0]!;
      moves.push(move);
      state = applyJieqiMove(state, move);
    }
    return moves;
  }

  it('one arrow per alternative before the reveal, the played reveal excluded, best on top', async () => {
    const moves = firstMoves(2);
    const analysis = computeGameAnalysis({
      engineId: 'test',
      depth: 10,
      plies: [0, 1, 2].map((ply) => ({ ply, cp: 0, mate: null, best: null })),
      chancePlies: [1],
    });
    const overlay: DecisionOverlay = {
      byPly: new Map([
        [
          1,
          {
            judgment: 'blunder',
            accuracy: 30,
            luck: -10,
            playedRank: 4,
            candidates: [
              { label: 'b3-b10', win: 70, uci: 'b2b9' },
              { label: 'h3-h10', win: 68, uci: 'h2h9' },
              { label: 'b3-e3', win: 66, uci: 'b2e2' },
              { label: 'played', win: 35, uci: 'a3a4', played: true },
            ],
          },
        ],
      ]),
      red: { reveals: 1, decisionAccuracy: 30 },
      black: { reveals: 0, decisionAccuracy: 100 },
    };
    const root = document.createElement('div');
    document.body.append(root);
    mountJieqiReview(root, 'room-arrows', STANDARD_JIEQI_DEAL, {
      ariaLabel: 'test',
      title: 'Jieqi',
      summary: 'test',
      moves,
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => analysis,
        run: async () => analysis,
      },
      decisions: { fetchCached: async () => overlay, canRun: true, run: async () => overlay },
    });
    await settle();
    key('ArrowLeft'); // ply 1, the reveal itself: its badge, no alternatives
    expect(root.textContent).toContain('Blunder. b3-b10 was best.');
    expect(arrowLayer(root)).not.toContain('xq-arrow');
    expect(glyphLayer(root)).toContain('>??</text>');
    key('ArrowLeft'); // the start position the reveal was chosen from
    const html = arrowLayer(root);
    expect(html.match(/xq-arrow--played-blunder/g)).toHaveLength(1);
    expect(html.match(/xq-arrow--alt/g)).toHaveLength(2);
    expect(html.match(/xq-arrow--best/g)).toHaveLength(1);
    // Played blunder paints first, then alternates, then best on top.
    expect(html.indexOf('xq-arrow--played-blunder')).toBeLessThan(html.indexOf('xq-arrow--alt'));
    expect(html.lastIndexOf('xq-arrow--best')).toBeGreaterThan(html.lastIndexOf('xq-arrow--alt'));
    // The move the advice names is a clickable one-move branch, never a line past it.
    const variations = [...root.querySelectorAll('.move-tree__variation')];
    expect(variations).toHaveLength(1);
    expect(variations[0]?.textContent).toContain('b3-b10');
    expect(variations[0]?.textContent).not.toContain('h3-h10');
    expect(variations[0]?.querySelectorAll('.move-tree__move')).toHaveLength(1);
  });
});

it('tree review keeps the stored @6 curve when mounting the review chart', async () => {
  const lastY = async (version: number) => {
    const root = document.createElement('div');
    document.body.append(root);
    const analysis = computeGameAnalysis({
      engineId: `pikafish-xiangqi-analysis@${version}`,
      depth: 12,
      plies: [
        { ply: 0, cp: 0, mate: null, best: null },
        { ply: 1, cp: 200, mate: null, best: null },
      ],
    });
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: [{ from: 'b3', to: 'e3' }],
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => analysis,
        run: async () => analysis,
      },
    });
    await settle();
    const points = root.querySelector('.advantage-chart__line')!.getAttribute('points')!;
    return Number(points.split(' ')[1]!.split(',')[1]);
  };
  expect(await lastY(6)).toBeCloseTo(4 + 92 / (1 + Math.exp(0.00465696 * 200)), 1);
  expect(await lastY(5)).toBeCloseTo(4 + 92 / (1 + Math.exp(0.00368208 * 200)), 1);
});

describe('multi-variant played poor-move overlays (engine off)', () => {
  it('Duck Xiangqi: draws played blunder arrow under best, and suppresses duplicate when piece move matches', async () => {
    const turns: DuckXiangqiTurn[] = [{ from: 'b3', to: 'e3', duckTo: 'e6' }];
    const diffPieceAnalysis: GameAnalysis = {
      engineId: 'test',
      depth: 12,
      evals: [
        { ply: 0, cp: 200, mate: null, best: 'h3e3@h9', pv: ['h3e3@h9'] },
        { ply: 1, cp: -200, mate: null, best: null, pv: [] },
      ],
      moves: [{ ply: 1, mover: 'red', judgment: 'blunder', accuracy: 20 }],
      chancePlies: [],
      unstablePlies: [],
      bestPlayedPlies: [],
      red: { accuracy: 20, inaccuracies: 0, mistakes: 0, blunders: 1, acpl: 400 },
      black: { accuracy: 100, inaccuracies: 0, mistakes: 0, blunders: 0, acpl: 0 },
    };
    const root1 = document.createElement('div');
    document.body.append(root1);
    mountDuckXiangqiReview(root1, {
      ariaLabel: 'Duck',
      title: 'Duck',
      summary: '',
      moves: turns,
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => diffPieceAnalysis,
        run: async () => diffPieceAnalysis,
      },
    });
    await settle();
    key('ArrowLeft');
    const html1 = arrowLayer(root1);
    expect(html1.match(/xq-arrow--played-blunder/g)).toHaveLength(1);
    expect(html1.match(/xq-arrow--best/g)).toHaveLength(1);
    expect(html1.indexOf('xq-arrow--played-blunder')).toBeLessThan(html1.indexOf('xq-arrow--best'));
    document.body.replaceChildren();

    // Same piece move b3->e3, only duck placement differs: no duplicate arrow.
    const samePieceAnalysis: GameAnalysis = {
      ...diffPieceAnalysis,
      evals: [
        { ply: 0, cp: 200, mate: null, best: 'b3e3@h9', pv: ['b3e3@h9'] },
        { ply: 1, cp: -200, mate: null, best: null, pv: [] },
      ],
    };
    const root2 = document.createElement('div');
    document.body.append(root2);
    mountDuckXiangqiReview(root2, {
      ariaLabel: 'Duck',
      title: 'Duck',
      summary: '',
      moves: turns,
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => samePieceAnalysis,
        run: async () => samePieceAnalysis,
      },
    });
    await settle();
    key('ArrowLeft');
    const html2 = arrowLayer(root2);
    expect(html2.match(/xq-arrow--best/g)).toHaveLength(1);
    expect(html2).not.toContain('xq-arrow--played-blunder');
  });

  it('Banqi: renders a poor-move circle marker when a flip is judged poor alongside a travel best move', async () => {
    const startState = createInitialBanqiState('banqi-test', STANDARD_BANQI_DEAL);
    const firstFlip = getBanqiLegalMoves(startState)[0]!;
    const analysis: GameAnalysis = {
      engineId: 'test',
      depth: 10,
      evals: [
        { ply: 0, cp: 100, mate: null, best: 'a1b1', pv: ['a1b1'] },
        { ply: 1, cp: -200, mate: null, best: null, pv: [] },
      ],
      moves: [{ ply: 1, mover: 'red', judgment: 'mistake', accuracy: 50 }],
      chancePlies: [],
      unstablePlies: [],
      bestPlayedPlies: [],
      red: { accuracy: 50, inaccuracies: 0, mistakes: 1, blunders: 0, acpl: 300 },
      black: { accuracy: 100, inaccuracies: 0, mistakes: 0, blunders: 0, acpl: 0 },
    };
    const root = document.createElement('div');
    document.body.append(root);
    mountBanqiReview(
      root,
      'banqi-test',
      {
        deal: STANDARD_BANQI_DEAL,
        rules: banqiRulesFromView(getBanqiPlayerView(startState, 'red')),
      },
      {
        ariaLabel: 'Banqi',
        title: 'Banqi',
        summary: '',
        moves: [firstFlip],
        analysis: {
          requestLabel: 'Analyse',
          fetchCached: async () => analysis,
          run: async () => analysis,
        },
      },
    );
    await settle();
    key('ArrowLeft');
    expect(root.querySelector('.banqi-board-arrows')?.innerHTML ?? '').toContain('xq-arrow--best');
    expect(root.querySelector('.banqi-board-markers')?.innerHTML ?? '').toContain(
      'engine-marker--played-mistake',
    );
  });

  it('Chess: draws played blunder arrow underneath best-move arrow', async () => {
    const analysis: GameAnalysis = {
      engineId: 'test',
      depth: 12,
      evals: [
        { ply: 0, cp: 30, mate: null, best: 'e2e4', pv: ['e2e4'] },
        { ply: 1, cp: -250, mate: null, best: null, pv: [] },
      ],
      moves: [{ ply: 1, mover: 'red', judgment: 'blunder', accuracy: 25 }],
      chancePlies: [],
      unstablePlies: [],
      bestPlayedPlies: [],
      red: { accuracy: 25, inaccuracies: 0, mistakes: 0, blunders: 1, acpl: 280 },
      black: { accuracy: 100, inaccuracies: 0, mistakes: 0, blunders: 0, acpl: 0 },
    };
    const root = document.createElement('div');
    document.body.append(root);
    mountChessReview(root, {
      ariaLabel: 'Chess',
      title: 'Chess',
      summary: '',
      moves: [{ from: 'f2', to: 'f3' }],
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => analysis,
        run: async () => analysis,
      },
    });
    await settle();
    key('ArrowLeft');
    const html = arrowLayer(root);
    expect(html).toContain('xq-arrow--played-blunder');
    expect(html).toContain('xq-arrow--best');
    expect(html.indexOf('xq-arrow--played-blunder')).toBeLessThan(html.indexOf('xq-arrow--best'));
  });

  it('Chinese Checkers: draws played blunder arrow underneath stored best arrow', async () => {
    const room = createChineseCheckersRoomState('cc-test', CHINESE_CHECKERS_DEFAULT_RULES);
    const legal = getChineseCheckersLegalMoves(chineseCheckersKernelState(room));
    const moves = [legal[0]!];
    const bestMove = legal[1]!;
    const bestUci = formatChineseCheckersMove(bestMove);
    const analysis: GameAnalysis = {
      engineId: 'test',
      depth: 6,
      evals: [
        { ply: 0, cp: 100, mate: null, best: bestUci, pv: [bestUci] },
        { ply: 1, cp: -300, mate: null, best: null, pv: [] },
      ],
      moves: [{ ply: 1, mover: 'red', judgment: 'blunder', accuracy: 30 }],
      chancePlies: [],
      unstablePlies: [],
      bestPlayedPlies: [],
      red: { accuracy: 30, inaccuracies: 0, mistakes: 0, blunders: 1, acpl: 400 },
      black: { accuracy: 100, inaccuracies: 0, mistakes: 0, blunders: 0, acpl: 0 },
    };
    const root = document.createElement('div');
    document.body.append(root);
    mountChineseCheckersReview(root, {
      ariaLabel: 'Chinese Checkers',
      title: 'Chinese Checkers',
      summary: '',
      rules: room.rules,
      moves,
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => analysis,
        run: async () => analysis,
      },
    });
    await settle();
    key('ArrowLeft');
    const html = root.querySelector('.cc-arrows')?.innerHTML ?? '';
    expect(html).toContain('xq-arrow--played-blunder');
    expect(html).toContain('xq-arrow--best');
    expect(html.indexOf('xq-arrow--played-blunder')).toBeLessThan(html.indexOf('xq-arrow--best'));
  });

  it('Fog Chess (quoteEvalBestMove: false): never draws hindsight best or played poor-move arrows', async () => {
    const analysis: GameAnalysis = {
      engineId: 'test',
      depth: 12,
      evals: [
        { ply: 0, cp: 200, mate: null, best: 'e2e4', pv: ['e2e4'] },
        { ply: 1, cp: -200, mate: null, best: null, pv: [] },
      ],
      moves: [{ ply: 1, mover: 'red', judgment: 'blunder', accuracy: 20 }],
      chancePlies: [],
      unstablePlies: [],
      bestPlayedPlies: [],
      red: { accuracy: 20, inaccuracies: 0, mistakes: 0, blunders: 1, acpl: 400 },
      black: { accuracy: 100, inaccuracies: 0, mistakes: 0, blunders: 0, acpl: 0 },
    };
    const root = document.createElement('div');
    document.body.append(root);
    mountDarkChessReview(root, {
      ariaLabel: 'Fog Chess',
      title: 'Fog Chess',
      summary: '',
      moves: [{ from: 'f2', to: 'f3' }],
      analysis: {
        requestLabel: 'Analyse',
        fetchCached: async () => analysis,
        run: async () => analysis,
      },
    });
    await settle();
    key('ArrowLeft');
    expect(root.innerHTML).not.toContain('xq-arrow--played-blunder');
    expect(root.innerHTML).not.toContain('xq-arrow--best');
  });
});
