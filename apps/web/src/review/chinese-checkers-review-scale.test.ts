// Chinese checkers scores are tenths of a row on their own win curve (#1232),
// not chess centipawns. Mounts the real review with a stored analysis whose
// grafted best line closes on +70 (seven rows ahead, a near-certain Red win on
// the fitted curve): on the chess bands it read "=" and printed "+0.7".
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_WIN_PCT_K,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  winPercent,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mountChineseCheckersReview } from './chinese-checkers-review.js';
import {
  CHINESE_CHECKERS_ADVANTAGE_BANDS,
  chineseCheckersAdvantageSymbol,
  formatChineseCheckersEval,
} from './engine/eval-format.js';
import type { GameAnalysis } from './game-analysis.js';

const start = chineseCheckersKernelState(
  createChineseCheckersRoomState('t', CHINESE_CHECKERS_DEFAULT_RULES),
);
const [played, best] = getChineseCheckersLegalMoves(start);
if (!played || !best) throw new Error('no opening moves');
const afterBest = applyChineseCheckersMove(start, best);
if (!afterBest.ok) throw new Error('illegal best move');
const [reply] = getChineseCheckersLegalMoves(afterBest.state);
if (!reply) throw new Error('no reply');

const ANALYSIS: GameAnalysis = {
  engineId: 'cc-analysis@3+cc-alphabeta-progress@1+n400000',
  depth: 0,
  evals: [
    {
      ply: 0,
      cp: 70,
      mate: null,
      best: formatChineseCheckersMove(best),
      pv: [formatChineseCheckersMove(best), formatChineseCheckersMove(reply)],
    },
    { ply: 1, cp: 70, mate: null, best: null },
  ],
  moves: [{ ply: 1, mover: 'red', judgment: 'blunder', accuracy: 20 }],
  chancePlies: [],
  unstablePlies: [],
  bestPlayedPlies: [],
  red: { accuracy: 20, inaccuracies: 0, mistakes: 0, blunders: 1, acpl: 0 },
  black: { accuracy: 100, inaccuracies: 0, mistakes: 0, blunders: 0, acpl: 0 },
};

beforeEach(() => {
  Object.assign(Element.prototype, {
    animate: () => ({ addEventListener() {}, finished: Promise.resolve() }),
    getAnimations: () => [],
  });
});
afterEach(() => {
  delete (Element.prototype as { animate?: unknown }).animate;
  delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
  document.body.replaceChildren();
});

async function mount(): Promise<HTMLElement> {
  const root = document.createElement('div');
  document.body.append(root);
  mountChineseCheckersReview(root, {
    ariaLabel: 'test',
    title: 'Chinese Checkers',
    summary: 'test',
    moves: [played!],
    analysis: {
      requestLabel: 'Analyse',
      fetchCached: async () => ANALYSIS,
      run: async () => ANALYSIS,
    },
    rules: CHINESE_CHECKERS_DEFAULT_RULES,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return root;
}

describe('Chinese checkers review score scale', () => {
  it('closes a +70 best line with a winning glyph, not "="', async () => {
    const root = await mount();
    const assessments = [...root.querySelectorAll('.review-move-list__assessment')]
      .map((el) => el.textContent)
      .filter(Boolean);
    expect(assessments).toEqual(['+−']);
  });

  it('writes the move list score in rows', async () => {
    const root = await mount();
    const evals = [...root.querySelectorAll('.review-move-list__eval')].map((el) =>
      el.textContent?.trim(),
    );
    expect(evals).toContain('+7.0');
    expect(evals).not.toContain('+0.7');
  });
});

describe('Chinese checkers advantage bands', () => {
  // Each edge sits at the win chance the chess edge (60/180/450 cp) has on the
  // chess curve: about 55.5%, 66.0% and 84.0% for Red.
  it('puts each band edge at the chess edge odds on the fitted curve', () => {
    const odds = (cp: number) => winPercent(cp, null);
    const bands = CHINESE_CHECKERS_ADVANTAGE_BANDS;
    for (const [edge, chess] of [
      [bands.slight, 60],
      [bands.clear, 180],
      [bands.winning, 450],
    ] as const)
      expect(winPercent(edge, null, CHINESE_CHECKERS_WIN_PCT_K)).toBeCloseTo(odds(chess), 9);
  });

  it('reads each band on both sides, edges included', () => {
    const { slight, clear, winning } = CHINESE_CHECKERS_ADVANTAGE_BANDS;
    const symbol = (cp: number) => chineseCheckersAdvantageSymbol(cp, null);
    expect(symbol(0)).toBe('=');
    expect(symbol(Math.ceil(slight) - 1)).toBe('=');
    expect(symbol(Math.ceil(slight))).toBe('⩲');
    expect(symbol(-Math.ceil(slight))).toBe('⩱');
    expect(symbol(Math.ceil(clear))).toBe('±');
    expect(symbol(-Math.ceil(clear))).toBe('∓');
    expect(symbol(Math.ceil(winning))).toBe('+−');
    expect(symbol(-Math.ceil(winning))).toBe('−+');
    expect(chineseCheckersAdvantageSymbol(null, 3)).toBe('+−');
    expect(chineseCheckersAdvantageSymbol(30000, null)).toBe('+−');
  });

  it('formats rows with one decimal, zero unsigned, finishes as the shared "#n"', () => {
    expect(formatChineseCheckersEval(61, null)).toBe('+6.1');
    expect(formatChineseCheckersEval(-7, null)).toBe('-0.7');
    expect(formatChineseCheckersEval(0, null)).toBe('0.0');
    expect(formatChineseCheckersEval(-0, null)).toBe('0.0');
    expect(formatChineseCheckersEval(null, 4)).toBe('#4');
    expect(formatChineseCheckersEval(null, -2)).toBe('-#2');
    expect(formatChineseCheckersEval(null, null)).toBe('–');
    expect(formatChineseCheckersEval(-30000, null)).toBe('-#');
  });
});
