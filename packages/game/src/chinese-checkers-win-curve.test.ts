// The Chinese checkers win-chance curve and the grades it gives (#1232): the
// stored analysis's scores read through CHINESE_CHECKERS_WIN_PCT_K and the
// shared 5/10/15 judgment bars.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyseChineseCheckersForScore,
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_WIN_PCT_K,
  type ChineseCheckersMove,
  type ChineseCheckersState,
  chineseCheckersPiecesHome,
  chineseCheckersTargetHoles,
  chooseChineseCheckersMove,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
  moveJudgment,
  WIN_PCT_K,
  winPercent,
  winPercentK,
} from './index.js';

/** The id the server stores its analysis under (apps/server
 *  chinese-checkers-analysis.ts), at the budget it searches. */
const ANALYSIS_ID = 'cc-analysis@1+cc-alphabeta@1+n400000';
const ANALYSIS_NODES = 400_000;

function play(state: ChineseCheckersState, move: ChineseCheckersMove): ChineseCheckersState {
  const result = applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `illegal move ${move.from}-${move.to}`);
  return result.state;
}

/** Red's win% of a position, scored as the server sweep scores it. */
async function redWinPercent(state: ChineseCheckersState): Promise<number> {
  if (state.status.type === 'finished') {
    const { winner } = state.status;
    return winPercent(winner === null ? 0 : winner === 'red' ? 30_000 : -30_000, null, ANALYSIS_ID);
  }
  const analysis = await analyseChineseCheckersForScore(state, ANALYSIS_NODES);
  assert.ok(analysis);
  const sign = state.turn === 'red' ? 1 : -1;
  return winPercent(
    analysis.cp === null ? null : analysis.cp * sign,
    analysis.mate === null ? null : analysis.mate * sign,
    ANALYSIS_ID,
  );
}

/** The grade of `move` for the side to move, as the review computes it. */
async function gradeOf(state: ChineseCheckersState, move: ChineseCheckersMove) {
  const before = await redWinPercent(state);
  const after = await redWinPercent(play(state, move));
  return state.turn === 'red'
    ? moveJudgment(before, after)
    : moveJudgment(100 - before, 100 - after);
}

describe('Chinese checkers win-chance curve', () => {
  it('is picked by the stored analysis id and leaves every other id as it was', () => {
    assert.equal(winPercentK(ANALYSIS_ID), CHINESE_CHECKERS_WIN_PCT_K);
    assert.equal(winPercentK('cc-analysis@2+cc-alphabeta@2+n800000'), CHINESE_CHECKERS_WIN_PCT_K);
    assert.equal(winPercentK(null), WIN_PCT_K);
    assert.equal(winPercentK('cc-alphabeta@1'), WIN_PCT_K);
    assert.equal(winPercentK('stockfish-17'), WIN_PCT_K);
  });

  it('is monotonic in the score and symmetric between the sides', () => {
    let previous = -1;
    for (let cp = -1500; cp <= 1500; cp += 5) {
      const red = winPercent(cp, null, ANALYSIS_ID);
      assert.ok(red >= previous, `win% fell at ${cp}`);
      // Scores clamp at +-1000, so the curve is strictly rising only inside.
      if (cp > -1000 && cp <= 1000) assert.ok(red > previous, `win% flat at ${cp}`);
      previous = red;
      // Red's chance at s is one minus Blue's at -s.
      assert.ok(Math.abs(red - (100 - winPercent(-cp, null, ANALYSIS_ID))) < 1e-9);
    }
    for (let mate = 1; mate <= 20; mate += 1) {
      const red = winPercent(null, mate, ANALYSIS_ID);
      assert.ok(Math.abs(red - (100 - winPercent(null, -mate, ANALYSIS_ID))) < 1e-9);
      assert.ok(red >= winPercent(1000, null, ANALYSIS_ID) - 1e-9);
    }
    assert.equal(winPercent(0, null, ANALYSIS_ID), 50);
  });

  it('grades a late-race move backward out of the home triangle a mistake or a blunder', async () => {
    // A seeded level-4 game, played until Red is winning a race (a found
    // finish) with most of its pieces home and can step one of them back out
    // of the triangle. A late race is already a found finish either way, so
    // only a step back that hands the race over drops the win chance; seed
    // 1235 reaches one at ply 64 with six pieces home.
    let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    const target = new Set(chineseCheckersTargetHoles('red', 10));
    let planted: { state: ChineseCheckersState; move: ChineseCheckersMove } | null = null;
    while (state.status.type === 'playing' && !planted) {
      if (state.turn === 'red' && chineseCheckersPiecesHome(state, 'red') >= 6) {
        const analysis = await analyseChineseCheckersForScore(state, ANALYSIS_NODES);
        const backward = getChineseCheckersLegalMoves(state).find(
          (move) => target.has(move.from) && !target.has(move.to),
        );
        if (analysis?.mode === 'race' && (analysis.mate ?? 0) > 0 && backward)
          planted = { state, move: backward };
      }
      if (planted) break;
      const result = chooseChineseCheckersMove(state, { level: 4, seed: 1235, maxNodes: 25_000 });
      assert.ok(result);
      state = play(state, result.move);
    }
    assert.ok(planted, 'the game reached no late race with a backward move');
    const grade = await gradeOf(planted.state, planted.move);
    assert.ok(grade === 'mistake' || grade === 'blunder', `graded ${String(grade)}`);
  });

  // Known gap, kept as a todo so it runs and reports: the stored scores swing
  // with the side to move (a best-move game at 400k nodes reads 28 blunders),
  // so this fails until the analysis scores are made tempo-neutral or a move
  // is graded against the best move's score from the same side.
  it('gives no blunder to a game of best moves', {
    todo: 'scores carry a side-to-move swing',
  }, async () => {
    let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    let before = await redWinPercent(state);
    const blunders: number[] = [];
    while (state.status.type === 'playing') {
      const analysis = await analyseChineseCheckersForScore(state, ANALYSIS_NODES);
      assert.ok(analysis);
      const mover = state.turn;
      state = play(state, analysis.bestMove);
      const after = await redWinPercent(state);
      // Every move counted, best-played ones included, which the review
      // leaves ungraded: the scores themselves must not swing.
      const judgment =
        mover === 'red' ? moveJudgment(before, after) : moveJudgment(100 - before, 100 - after);
      if (judgment === 'blunder') blunders.push(state.moves.length);
      before = after;
    }
    assert.deepEqual(blunders, []);
  });
});
