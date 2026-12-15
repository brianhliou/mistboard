// The Chinese checkers win-chance curve and the grades it gives (#1232): the
// stored analysis's scores read through CHINESE_CHECKERS_WIN_PCT_K and the
// shared 5/10/15 judgment bars.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyseChineseCheckersForScore,
  applyChineseCheckersMove,
  CHINESE_CHECKERS_BOT_WIN_SCORE,
  CHINESE_CHECKERS_CLASSIC_WIN_PCT_K,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_WIN_PCT_K,
  type ChineseCheckersMove,
  type ChineseCheckersPositionAnalysis,
  type ChineseCheckersState,
  chineseCheckersNeutralScore,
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
const ANALYSIS_ID = 'cc-analysis@3+cc-alphabeta-progress@1+n400000';
const ANALYSIS_NODES = 400_000;

function play(state: ChineseCheckersState, move: ChineseCheckersMove): ChineseCheckersState {
  const result = applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `illegal move ${move.from}-${move.to}`);
  return result.state;
}

/** Red's win% of a position, scored as the server sweep scores it (from
 *  `analysis` when the caller already has it). */
async function redWinPercent(
  state: ChineseCheckersState,
  known?: ChineseCheckersPositionAnalysis,
): Promise<number> {
  if (state.status.type === 'finished') {
    const { winner } = state.status;
    return winPercent(winner === null ? 0 : winner === 'red' ? 30_000 : -30_000, null, ANALYSIS_ID);
  }
  const analysis = known ?? (await analyseChineseCheckersForScore(state, ANALYSIS_NODES));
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
    // Analyses by the classic engine (cc-analysis@1, @2) keep the curve their
    // scores were made on; @3 on are the progress engine's.
    assert.equal(
      winPercentK('cc-analysis@1+cc-alphabeta@1+n400000'),
      CHINESE_CHECKERS_CLASSIC_WIN_PCT_K,
    );
    assert.equal(
      winPercentK('cc-analysis@2+cc-alphabeta@1+n400000'),
      CHINESE_CHECKERS_CLASSIC_WIN_PCT_K,
    );
    assert.notEqual(CHINESE_CHECKERS_WIN_PCT_K, CHINESE_CHECKERS_CLASSIC_WIN_PCT_K);
    assert.equal(
      winPercentK('cc-analysis@12+cc-alphabeta-progress@2+n800000'),
      CHINESE_CHECKERS_WIN_PCT_K,
    );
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
    // A seeded 25,000-node game, played until Red is winning a race (a found
    // finish) with most of its pieces home and can step one of them back out
    // of the triangle. A late race is already a found finish either way, so
    // only a step back that hands the race over drops the win chance; seed
    // 1239 reaches one at ply 64 with six pieces home. (Seed 1235 did until
    // the home-exit guard changed the game: it now reaches a race at ply 72
    // whose first backward move keeps the win.)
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
      // Settings pinned here, not read from the level table, so a retuned
      // ladder leaves this game as it is.
      const result = chooseChineseCheckersMove(state, {
        level: 4,
        seed: 1239,
        maxNodes: 25_000,
        config: { nodes: 25_000, maxDepth: 64, noise: 5, randomShare: 0 },
      });
      assert.ok(result);
      state = play(state, result.move);
    }
    assert.ok(planted, 'the game reached no late race with a backward move');
    const grade = await gradeOf(planted.state, planted.move);
    assert.ok(grade === 'mistake' || grade === 'blunder', `graded ${String(grade)}`);
  });

  it('scores a position by its last two iterations, so the side to move gains no tempo', () => {
    const WIN = CHINESE_CHECKERS_BOT_WIN_SCORE;
    // Planted: a search whose iterations alternate one move of progress for
    // the mover. Its own score (the last iteration, odd depth) reads 40 units
    // above the iteration before; the neutral score sits between them.
    assert.deepEqual(
      chineseCheckersNeutralScore({
        score: 50,
        iterationScores: [40, 0, 45, 5, 50],
        partialScore: null,
      }),
      { cp: 28, mate: null },
    );
    // A cut-short iteration whose best move was kept counts as the last one.
    assert.deepEqual(
      chineseCheckersNeutralScore({
        score: -12,
        iterationScores: [30, -10, 34],
        partialScore: -12,
      }),
      { cp: 11, mate: null },
    );
    // A found finish keeps its mate, and a search with one iteration its score.
    assert.deepEqual(
      chineseCheckersNeutralScore({
        score: WIN - 3,
        iterationScores: [40, WIN - 3],
        partialScore: null,
      }),
      { cp: null, mate: 2 },
    );
    assert.deepEqual(
      chineseCheckersNeutralScore({ score: 7, iterationScores: [7], partialScore: null }),
      { cp: 7, mate: null },
    );
    assert.deepEqual(chineseCheckersNeutralScore({ score: -0 }), { cp: 0, mate: null });
  });

  // Every move counted, best-played ones included, which the review leaves
  // ungraded: the scores themselves must not swing. On the classic engine
  // (cc-analysis@2) the search's own score read 28 blunders at 400k nodes and
  // the neutral score none. Known blind spots, kept separate and pinned:
  // - A race scored before either side's own search reaches a finish is a
  //   progress difference, and the last moves home gain little progress, so
  //   a race already lost by a move can read close. The best move into the
  //   found finish then reads as a blunder.
  // - On the progress engine (cc-analysis@3) this game's search finds Red's
  //   endgame lost two moves late: Red's best move at ply 70 reads 47% to 10%
  //   (-4 to -75) and at ply 72 23% to 7% (-40 to -87). No win curve grades a
  //   drop of seven rows as less than a blunder; a deeper search would.
  it('gives a game of best moves no blunder but the two pinned late reads', async () => {
    let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    let analysis = await analyseChineseCheckersForScore(state, ANALYSIS_NODES);
    let before = await redWinPercent(state, analysis ?? undefined);
    const blunders: number[] = [];
    const unresolvedRaceBlunders: number[] = [];
    while (state.status.type === 'playing') {
      assert.ok(analysis);
      const mover = state.turn;
      const unresolvedRace = analysis.mode === 'race' && analysis.mate === null;
      state = play(state, analysis.bestMove);
      analysis =
        state.status.type === 'playing'
          ? await analyseChineseCheckersForScore(state, ANALYSIS_NODES)
          : null;
      const after = await redWinPercent(state, analysis ?? undefined);
      const judgment =
        mover === 'red' ? moveJudgment(before, after) : moveJudgment(100 - before, 100 - after);
      if (judgment === 'blunder')
        (unresolvedRace ? unresolvedRaceBlunders : blunders).push(state.moves.length);
      before = after;
    }
    assert.deepEqual(blunders, [71, 73]);
    assert.ok(unresolvedRaceBlunders.length <= 1, `race blunders at ${unresolvedRaceBlunders}`);
  });
});
