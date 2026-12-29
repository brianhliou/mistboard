// "Learn from your mistakes" on the mounted Go, Gomoku, Crazyhouse Xiangqi and
// Jungle reviews: the side is called by the colour it plays, a mistake with no
// origin (a stone, a drop) is ringed on its point, the engine's first move wins
// outright from a one-move line, and a free try is graded on what that game's
// browser engine reports.
import type { CrazyhouseXiangqiMove } from '@mistboard/game';
import { crazyhouseXiangqiMoveFromUci } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountCrazyhouseXiangqiReview } from './crazyhouse-xiangqi-review.js';
import type { CevalLine } from './engine/ceval.js';
import type { EnginePanel, EnginePanelOptions } from './engine/engine-panel.js';
import { computeGameAnalysis, type GameAnalysis } from './game-analysis.js';
import { mountGoReview } from './go-review.js';
import { mountGomokuReview } from './gomoku-review.js';
import { mountJungleReview } from './jungle-review.js';

const { panels, setOn } = vi.hoisted(() => ({
  panels: [] as EnginePanelOptions[],
  setOn: vi.fn(),
}));

vi.mock('./engine/engine-panel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./engine/engine-panel.js')>()),
  createEnginePanel: (opts: EnginePanelOptions) => {
    panels.push(opts);
    return {
      el: document.createElement('section'),
      supported: true,
      setPosition: vi.fn<EnginePanel['setPosition']>(),
      setShowArrows: vi.fn(),
      setOn,
      dispose: vi.fn(),
    };
  },
}));

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  panels.length = 0;
  setOn.mockClear();
  document.body.replaceChildren();
});

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

type Base = {
  ariaLabel: string;
  title: string;
  summary: string;
  retroBothSides: true;
  analysis: {
    requestLabel: string;
    fetchCached: () => Promise<GameAnalysis>;
    run: () => Promise<GameAnalysis>;
  };
};

/** Mount one finished game and press Learn. */
async function learn(
  mount: (root: HTMLElement, base: Base) => unknown,
  analysis: GameAnalysis,
): Promise<{ root: HTMLElement; button: string; panel: EnginePanelOptions }> {
  const root = document.createElement('div');
  document.body.append(root);
  mount(root, {
    ariaLabel: 'Review',
    title: 'Review',
    summary: '',
    retroBothSides: true,
    analysis: {
      requestLabel: 'Analyse',
      fetchCached: async () => analysis,
      run: async () => analysis,
    },
  });
  await settle();
  const button = root.querySelector<HTMLButtonElement>('.analysis-summary__learn');
  if (!button) throw new Error('no Learn button');
  const label = button.textContent ?? '';
  button.click();
  return { root, button: label, panel: panels.at(-1)! };
}

const text = (root: HTMLElement): string => root.querySelector('.retro-box')?.textContent ?? '';
const feedback = (root: HTMLElement): string =>
  root.querySelector('.retro-box__feedback')?.className.replace(/.*--/, '') ?? '';
const tap = (root: HTMLElement, selector: string): void => {
  const target = root.querySelector(selector);
  if (!target) throw new Error(`no ${selector}`);
  target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};
const line = (over: Partial<CevalLine>): CevalLine[] => [
  { multipv: 1, depth: 3, scoreCp: 0, mate: null, pvUci: ['x'], ...over },
];
const search = (nodes: number, final = false) => ({ threat: false, nodes, final });

describe('Go', () => {
  // Black's first stone in the corner gives away the win and six points.
  const ANALYSIS = computeGameAnalysis({
    engineId: 'katago-go-analysis@3+test',
    depth: 1,
    plies: [
      { ply: 0, cp: 0, mate: null, best: 'E5', scoreLead: 0 },
      { ply: 1, cp: -600, mate: null, best: 'E5', scoreLead: -6 },
    ],
  });
  const open = () =>
    learn(
      (root, base) => mountGoReview(root, { ...base, localAnalysis: true, moves: [corner] }),
      ANALYSIS,
    );
  const corner = { type: 'place' as const, point: 0 };

  it('asks Black, rings the stone that was played, and gives nothing else away', async () => {
    const { root, button } = await open();
    expect(button).toBe("Review Black's mistakes");
    expect(text(root)).toContain('Find a better move for Black');
    expect(root.querySelector('.go-ring--played')?.getAttribute('data-go-ring')).toBe('0');
    expect(root.querySelector('.go-ring--best')).toBeNull();
    expect(text(root)).not.toContain('E5');
  });

  it("wins on the engine's first move from a one-move line", async () => {
    const { root } = await open();
    tap(root, '[data-go-point="40"]');
    expect(feedback(root)).toBe('win');
    expect(setOn).not.toHaveBeenCalled();
  });

  it('waits for visits, not for the length of the line', async () => {
    const { root, panel } = await open();
    tap(root, '[data-go-point="41"]');
    expect(feedback(root)).toBe('eval');
    expect(setOn).toHaveBeenCalledWith(true);
    // Twenty moves long, and only ten visits behind it.
    panel.onLines?.(line({ depth: 20, scoreCp: 900, scoreLead: 9 }), search(10));
    expect(feedback(root)).toBe('eval');
    panel.onLines?.(line({ depth: 3, scoreCp: 20, scoreLead: 0.3 }), search(400));
    expect(feedback(root)).toBe('win');
  });

  it('grades a short search once it is over instead of waiting for good', async () => {
    const { root, panel } = await open();
    tap(root, '[data-go-point="41"]');
    panel.onLines?.(line({ scoreCp: 0, scoreLead: 0 }), search(12, true));
    expect(feedback(root)).toBe('win');
  });

  it('fails a stone that keeps the win rate and gives away points', async () => {
    const { root, panel } = await open();
    tap(root, '[data-go-point="41"]');
    panel.onLines?.(line({ scoreCp: 20, scoreLead: 4 }), search(400));
    expect(feedback(root)).toBe('fail');
  });

  it('says it cannot grade on the stand-in engine, or when the engine fails', async () => {
    const { root, panel } = await open();
    tap(root, '[data-go-point="41"]');
    panel.onLines?.(line({ scoreCp: 0 }), search(5000, true));
    expect(text(root)).toContain('cannot grade this move');
    tap(root, '.retro-box__close');
    tap(root, '.analysis-summary__learn');
    tap(root, '[data-go-point="42"]');
    panel.onFailed?.();
    expect(text(root)).toContain('cannot grade this move');
  });

  it("moves on to White's mistakes without turning the board", async () => {
    const { root } = await open();
    [...root.querySelectorAll<HTMLButtonElement>('.retro-box__choice')][1]!.click();
    expect(text(root)).toContain("Done reviewing Black's mistakes");
    const other = [...root.querySelectorAll<HTMLButtonElement>('.retro-box__choice')].at(-1)!;
    expect(other.textContent).toBe("Review White's mistakes");
    other.click();
    expect(text(root)).toContain('No mistakes found for White');
  });
});

describe('Gomoku', () => {
  const ANALYSIS = computeGameAnalysis({
    engineId: 'rapfi-gomoku-analysis@1+test',
    depth: 0,
    plies: [
      { ply: 0, cp: 900, mate: null, best: 'h8' },
      { ply: 1, cp: 0, mate: null, best: 'h8' },
    ],
  });
  const open = () =>
    learn((root, base) => mountGomokuReview(root, { ...base, moves: [{ to: 'a1' }] }), ANALYSIS);

  it('asks Black and rings the stone; the best stone wins', async () => {
    const { root, button } = await open();
    expect(button).toBe("Review Black's mistakes");
    expect(text(root)).toContain('Find a better move for Black');
    expect(root.querySelector('.gomoku-played')?.getAttribute('data-square')).toBe('a1');
    tap(root, '[data-square="h8"] .gomoku-hit');
    expect(feedback(root)).toBe('win');
  });

  it('grades the finished search, and reads a 99% win as one', async () => {
    const { root, panel } = await open();
    tap(root, '[data-square="g7"] .gomoku-hit');
    // White to move and losing: Rapfi's 99% is a score of 1470, past the cut
    // the shared curve makes at 1000.
    const winning = line({ depth: 14, scoreCp: -1470 });
    panel.onLines?.(winning, search(20_000));
    expect(feedback(root)).toBe('eval');
    panel.onLines?.(winning, search(20_000, true));
    expect(feedback(root)).toBe('win');
  });
});

describe('Crazyhouse Xiangqi', () => {
  const move = (uci: string): CrazyhouseXiangqiMove => {
    const parsed = crazyhouseXiangqiMoveFromUci(uci);
    if (!parsed) throw new Error(`bad uci ${uci}`);
    return parsed;
  };
  // Red takes the horse, Black takes back, and Red's horse drop is the mistake.
  const MOVES = ['b3b10', 'a10b10', 'N@e5'].map(move);
  const ANALYSIS = computeGameAnalysis({
    engineId: 'fairy-stockfish-crazyhouse-xiangqi-analysis@test',
    depth: 12,
    plies: [
      { ply: 0, cp: 0, mate: null, best: 'b3b10' },
      { ply: 1, cp: 0, mate: null, best: 'a10b10' },
      { ply: 2, cp: 0, mate: null, best: 'h3e3' },
      { ply: 3, cp: -500, mate: null, best: 'e7e6' },
    ],
  });
  const open = () =>
    learn((root, base) => mountCrazyhouseXiangqiReview(root, { ...base, moves: MOVES }), ANALYSIS);

  it('rings a dropped piece on its point, with no arrow', async () => {
    const { root, button } = await open();
    expect(button).toBe("Review Red's mistakes");
    expect(text(root)).toContain('Find a better move for Red');
    expect(root.innerHTML).toContain('engine-marker--played-blunder');
    expect(root.querySelector('.xq-live-arrows')?.innerHTML ?? '').not.toContain('xq-arrow');
  });

  it('grades a different drop at depth 12, on the shared win curve', async () => {
    const { root, panel } = await open();
    tap(root, '[data-hand="red"] [data-role="horse"]');
    tap(root, '[data-square="c5"]');
    expect(feedback(root)).toBe('eval');
    panel.onLines?.(line({ depth: 11, scoreCp: 0 }), search(1));
    expect(feedback(root)).toBe('eval');
    panel.onLines?.(line({ depth: 12, scoreCp: 0 }), search(1));
    expect(feedback(root)).toBe('win');
  });
});

describe('Jungle', () => {
  const ANALYSIS = computeGameAnalysis({
    engineId: 'misty-jungle-analysis@test',
    depth: 1,
    plies: [
      { ply: 0, cp: 0, mate: null, best: 'a3a4' },
      { ply: 1, cp: 0, mate: null, best: 'g7g6' },
      { ply: 2, cp: 600, mate: null, best: 'a4a5' },
    ],
  });
  const MOVES = [
    { from: 'a3', to: 'a4' },
    { from: 'a7', to: 'a6' },
  ] as const;

  it('calls the second side Blue and draws its move as an arrow', async () => {
    const { root } = await learn(
      (host, base) => mountJungleReview(host, { ...base, retroSide: 'black', moves: [...MOVES] }),
      ANALYSIS,
    );
    expect(text(root)).toContain('Find a better move for Blue');
    expect(text(root)).not.toContain('Black');
    expect(root.innerHTML).toContain('xq-shape--red');
  });

  it("grades MistyJungle's one report when the search ends, whatever its depth", async () => {
    const { root, panel } = await learn(
      (host, base) => mountJungleReview(host, { ...base, retroSide: 'black', moves: [...MOVES] }),
      ANALYSIS,
    );
    tap(root, '[data-square="g7"]');
    tap(root, '[data-square="f7"]');
    expect(feedback(root)).toBe('eval');
    panel.onLines?.(line({ depth: 7, scoreCp: 10 }), search(360_000, true));
    expect(feedback(root)).toBe('win');
  });
});
