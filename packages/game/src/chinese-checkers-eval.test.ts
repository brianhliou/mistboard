import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHINESE_CHECKERS_PRE_LADDER_LEVELS } from './chinese-checkers-bot.fixtures.js';
import {
  analyseChineseCheckersPosition,
  applyChineseCheckersMove,
  CC_ALPHABETA_CHAIN_ENGINE_ID,
  CC_ALPHABETA_PROGRESS_ENGINE_ID,
  CHINESE_CHECKERS_CHAIN_EVAL,
  CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
  CHINESE_CHECKERS_CLASSIC_EVAL,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_ENGINE_TABLE,
  type ChineseCheckersBotLevel,
  type ChineseCheckersMove,
  type ChineseCheckersState,
  ccAlphaBetaChainEngine,
  chineseCheckersEngines,
  chooseChineseCheckersMove,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
  randomChineseCheckersMove,
} from './index.js';

const LEVELS: readonly ChineseCheckersBotLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];
/** The level table the golden rows were captured on, frozen so a retune of the
 * ladder (#1232) leaves the search itself pinned. */
const GOLDEN_LEVEL_CONFIGS = CHINESE_CHECKERS_PRE_LADDER_LEVELS;
const key = (m: ChineseCheckersMove) => `${m.from}-${m.to}`;

function play(state: ChineseCheckersState, move: ChineseCheckersMove): ChineseCheckersState {
  const result = applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `illegal move ${key(move)}`);
  return result.state;
}

/** Positions at fixed plies of a seeded level-5 (Red) vs level-4 (Blue) game. */
function goldenPositions(): ChineseCheckersState[] {
  const keep = new Set(GOLDEN_PLIES);
  const out: ChineseCheckersState[] = [];
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  while (state.status.type === 'playing' && state.ply <= 70) {
    if (keep.has(state.ply)) out.push(state);
    const level = state.turn === 'red' ? 5 : 4;
    const result = chooseChineseCheckersMove(state, {
      level,
      seed: state.ply,
      maxNodes: 4_000,
      config: GOLDEN_LEVEL_CONFIGS[level],
    });
    assert.ok(result);
    state = play(state, result.move);
  }
  return out;
}

/** cc-alphabeta's move, mode, depth, nodes and score on every golden position,
 * level, seed and budget, then its analysis, captured before the evaluation
 * became a parameter of the search (#1232). Any change here changes the bot.
 * Recaptured when the home-exit guard went in: it moves Blue's 16th move (ply
 * 31) of the game the positions come from, so the play rows from ply 31 on and
 * every row of plies 44, 57 and 70 moved; plies 0 to 20 are as first captured.
 * Recaptured again for the last-marble charge (2026-12-09): ply 70 is the one
 * position with at most two pieces of a side outside its target, so its 31
 * rows moved (both the old and the new moves win in two) and the rest held. */
function goldenRows(evaluation?: typeof CHINESE_CHECKERS_CLASSIC_EVAL): string[] {
  const rows: string[] = [];
  const extra = evaluation === undefined ? {} : { evaluation };
  for (const state of goldenPositions()) {
    for (const level of LEVELS) {
      for (const seed of [1, 1232]) {
        const budgets = [3_000];
        const config = GOLDEN_LEVEL_CONFIGS[level];
        if (level <= 7) budgets.push(config.nodes);
        for (const maxNodes of budgets) {
          const r = chooseChineseCheckersMove(state, { level, seed, maxNodes, config, ...extra });
          rows.push(
            r
              ? `${key(r.move)} ${r.info.mode} d${r.info.depth} n${r.info.nodes} s${r.info.score}`
              : 'null',
          );
        }
      }
    }
    const a = analyseChineseCheckersPosition(state, { maxNodes: 20_000, ...extra });
    rows.push(
      a
        ? `eval ${key(a.bestMove)} ${a.mode} d${a.depth} n${a.nodes} s${a.score} ${a.line.map(key).join(',')}`
        : 'null',
    );
  }
  return rows;
}

describe('Chinese checkers evaluation parameter (#1232)', () => {
  it('golden: cc-alphabeta plays exactly as before the evaluation became a parameter', () => {
    assert.deepEqual(goldenRows(), GOLDEN_ROWS);
    assert.deepEqual(goldenRows(CHINESE_CHECKERS_CLASSIC_EVAL), GOLDEN_ROWS);
  });

  it('the golden test catches a changed evaluation (planted)', () => {
    // The width term is dead on the diamond (|q - s| never passes 6), so
    // dropping it changes nothing; one ladder point changes the play.
    assert.deepEqual(goldenRows({ ...CHINESE_CHECKERS_CLASSIC_EVAL, width: 0 }), GOLDEN_ROWS);
    assert.notDeepEqual(goldenRows({ ...CHINESE_CHECKERS_CLASSIC_EVAL, ladder: 1 }), GOLDEN_ROWS);
  });

  it('every level and the analysis run cc-alphabeta-progress, none the chain engine', () => {
    for (const level of LEVELS) {
      assert.equal(CHINESE_CHECKERS_ENGINE_TABLE.levels[level], CC_ALPHABETA_PROGRESS_ENGINE_ID);
      assert.equal(chineseCheckersEngines.versionForLevel(level), 'cc-alphabeta-progress@1');
    }
    assert.equal(CHINESE_CHECKERS_ENGINE_TABLE.analysis, CC_ALPHABETA_PROGRESS_ENGINE_ID);
    assert.deepEqual(Object.keys(CHINESE_CHECKERS_ENGINE_TABLE.levels).sort(), LEVELS.map(String));
    // Registered, so matches can name it, and played by no level.
    assert.equal(
      chineseCheckersEngines.engine(CC_ALPHABETA_CHAIN_ENGINE_ID),
      ccAlphaBetaChainEngine,
    );
    assert.ok(
      !Object.values(CHINESE_CHECKERS_ENGINE_TABLE.levels).includes(CC_ALPHABETA_CHAIN_ENGINE_ID),
    );
  });

  it('cc-alphabeta-chain returns only kernel-legal moves over 300 random positions', async () => {
    let checked = 0;
    for (let game = 0; checked < 300; game += 1) {
      let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
      while (state.status.type === 'playing' && state.ply < 200 && checked < 300) {
        if (state.ply % 4 === game % 4) {
          const level = LEVELS[(game + state.ply) % 8]!;
          const seed = 977 * game + state.ply;
          const result = await ccAlphaBetaChainEngine.chooseMove(state, {
            level,
            seed,
            maxNodes: 1_500,
          });
          assert.ok(result, `game ${game} ply ${state.ply}`);
          const legal = new Set(getChineseCheckersLegalMoves(state).map(key));
          assert.ok(legal.has(key(result.move)), `game ${game} ply ${state.ply} L${level}`);
          assert.equal(result.info.engineId, CC_ALPHABETA_CHAIN_ENGINE_ID);
          checked += 1;
        }
        const move = randomChineseCheckersMove(state, 31 * game + state.ply);
        assert.ok(move);
        state = play(state, move);
      }
    }
    assert.equal(checked, 300);
  });

  it('the progress evaluation (hop flood fill at the leaf) returns only kernel-legal moves', () => {
    let checked = 0;
    for (let game = 0; checked < 120; game += 1) {
      let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
      while (state.status.type === 'playing' && state.ply < 200 && checked < 120) {
        if (state.ply % 5 === game % 5) {
          const result = chooseChineseCheckersMove(state, {
            level: 8,
            seed: 409 * game + state.ply,
            maxNodes: 1_500,
            evaluation: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
          });
          assert.ok(result, `game ${game} ply ${state.ply}`);
          const legal = new Set(getChineseCheckersLegalMoves(state).map(key));
          assert.ok(legal.has(key(result.move)), `game ${game} ply ${state.ply}`);
          checked += 1;
        }
        const move = randomChineseCheckersMove(state, 53 * game + state.ply);
        assert.ok(move);
        state = play(state, move);
      }
    }
    assert.equal(checked, 120);
  });

  it('the chain evaluation differs from the classic one and changes the play', () => {
    assert.notDeepEqual(CHINESE_CHECKERS_CHAIN_EVAL, CHINESE_CHECKERS_CLASSIC_EVAL);
    const chain = goldenRows(CHINESE_CHECKERS_CHAIN_EVAL);
    const moved = chain.filter((row, i) => row.split(' ')[0] !== GOLDEN_ROWS[i]!.split(' ')[0]);
    assert.ok(moved.length > 0, 'the chain evaluation picked the same move everywhere');
  });

  it('refuses a non-integer weight (the transposition table stores integer scores)', () => {
    const state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
    assert.throws(
      () =>
        chooseChineseCheckersMove(state, {
          level: 8,
          seed: 1,
          maxNodes: 500,
          evaluation: { ...CHINESE_CHECKERS_CLASSIC_EVAL, progress: 0.5 },
        }),
      /integer/,
    );
  });
});

const GOLDEN_PLIES: readonly number[] = [0, 9, 20, 31, 44, 57, 70];

const GOLDEN_ROWS: readonly string[] = [
  '5-14 search d1 n14 s71',
  '5-14 search d1 n14 s71',
  '3-10 search d1 n14 s61',
  '3-10 search d1 n14 s61',
  '6-10 search d1 n14 s37',
  '6-10 search d1 n14 s37',
  '3-12 search d1 n14 s51',
  '3-12 search d1 n14 s51',
  '5-14 search d2 n99 s-43',
  '5-14 search d2 n99 s-43',
  '3-12 search d2 n107 s-50',
  '3-12 search d2 n107 s-50',
  '5-14 search d2 n80 s-15',
  '5-14 search d2 n80 s-15',
  '3-12 search d2 n94 s-17',
  '3-12 search d2 n94 s-17',
  '8-12 search d3 n946 s106',
  '8-12 search d3 n946 s106',
  '3-12 search d3 n871 s99',
  '3-12 search d3 n871 s99',
  '3-12 search d4 n1590 s-12',
  '3-12 search d4 n1590 s-12',
  '3-12 search d4 n1048 s-2',
  '3-12 search d4 n1048 s-2',
  '5-12 search d4 n3000 s32',
  '6-11 search d6 n25000 s42',
  '9-13 search d4 n3000 s31',
  '3-10 search d6 n25000 s32',
  '5-12 search d4 n3000 s25',
  '4-11 search d4 n3000 s25',
  'eval 7-11 search d6 n20000 s40 7-11,42-37,2-16,47-31,3-23,43-25',
  '40-42 search d1 n49 s109',
  '40-42 search d1 n49 s109',
  '46-43 search d1 n49 s113',
  '46-43 search d1 n49 s113',
  '46-43 search d1 n49 s86',
  '46-43 search d1 n49 s86',
  '31-19 search d1 n49 s98',
  '31-19 search d1 n49 s98',
  '45-43 search d2 n274 s-20',
  '45-43 search d2 n274 s-20',
  '44-47 search d2 n223 s-7',
  '44-47 search d2 n223 s-7',
  '39-28 search d2 n188 s19',
  '39-28 search d2 n188 s19',
  '45-36 search d2 n200 s20',
  '45-36 search d2 n200 s20',
  '25-24 search d3 n1584 s135',
  '25-24 search d3 n1584 s135',
  '31-19 search d3 n1779 s149',
  '31-19 search d3 n1779 s149',
  '37-24 search d4 n2551 s22',
  '37-24 search d4 n2551 s22',
  '31-19 search d4 n2533 s13',
  '31-19 search d4 n2533 s13',
  '31-19 search d4 n3000 s26',
  '31-19 search d6 n25000 s27',
  '31-19 search d4 n3000 s67',
  '31-19 search d6 n25000 s26',
  '31-19 search d4 n3000 s63',
  '31-19 search d4 n3000 s63',
  'eval 31-19 search d5 n20000 s34 31-19,0-14,37-13,1-17,44-26',
  '9-41 search d1 n58 s12',
  '9-41 search d1 n58 s12',
  '32-41 search d1 n58 s3',
  '32-41 search d1 n58 s3',
  '11-22 search d1 n58 s-32',
  '11-22 search d1 n58 s-32',
  '4-13 search d1 n58 s-29',
  '4-13 search d1 n58 s-29',
  '9-41 search d2 n243 s-100',
  '9-41 search d2 n243 s-100',
  '16-41 search d2 n245 s-95',
  '16-41 search d2 n245 s-95',
  '9-41 search d2 n197 s-54',
  '9-41 search d2 n197 s-54',
  '9-41 search d2 n188 s-56',
  '9-41 search d2 n188 s-56',
  '10-23 search d3 n1885 s52',
  '10-23 search d3 n1885 s52',
  '32-41 search d3 n1856 s56',
  '32-41 search d3 n1856 s56',
  '9-41 search d4 n2863 s-50',
  '9-41 search d4 n2863 s-50',
  '9-41 search d4 n2820 s-48',
  '9-41 search d4 n2820 s-48',
  '9-41 search d4 n3000 s-44',
  '9-41 search d5 n25000 s-46',
  '9-41 search d4 n3000 s-43',
  '9-41 search d5 n25000 s-43',
  '9-41 search d4 n3000 s-37',
  '9-41 search d4 n3000 s-39',
  'eval 9-41 search d5 n20000 s-44 9-41,36-30,10-36,30-7,4-13',
  '44-35 search d1 n51 s36',
  '44-35 search d1 n51 s36',
  '44-37 search d1 n51 s51',
  '44-37 search d1 n51 s51',
  '44-35 search d1 n51 s9',
  '44-35 search d1 n51 s9',
  '44-35 search d1 n51 s19',
  '44-35 search d1 n51 s19',
  '44-35 search d2 n352 s-99',
  '44-35 search d2 n352 s-99',
  '44-37 search d2 n279 s-95',
  '44-37 search d2 n279 s-95',
  '44-37 search d2 n220 s-49',
  '44-37 search d2 n220 s-49',
  '44-37 search d2 n186 s-49',
  '44-37 search d2 n186 s-49',
  '44-35 search d3 n1509 s75',
  '44-35 search d3 n1509 s75',
  '45-42 search d3 n1897 s65',
  '45-42 search d3 n1897 s65',
  '44-37 search d4 n2940 s-44',
  '44-37 search d4 n2940 s-44',
  '44-40 search d3 n3000 s-46',
  '44-40 search d4 n3425 s-46',
  '44-40 search d4 n3000 s-36',
  '44-40 search d5 n25000 s-37',
  '44-40 search d4 n3000 s-34',
  '44-37 search d5 n25000 s-31',
  '44-40 search d3 n3000 s-31',
  '44-40 search d4 n3000 s-34',
  'eval 24-23 search d5 n20000 s-36 24-23,13-18,17-6,15-40,23-3',
  '32-37 search d1 n41 s74',
  '32-37 search d1 n41 s74',
  '15-22 search d1 n41 s72',
  '15-22 search d1 n41 s72',
  '32-38 search d1 n41 s43',
  '32-38 search d1 n41 s43',
  '43-44 search d1 n41 s39',
  '43-44 search d1 n41 s39',
  '43-44 search d2 n263 s-39',
  '43-44 search d2 n263 s-39',
  '40-36 search d2 n249 s-27',
  '40-36 search d2 n249 s-27',
  '17-23 search d2 n199 s-13',
  '17-23 search d2 n199 s-13',
  '32-38 search d2 n177 s-13',
  '32-38 search d2 n177 s-13',
  '17-31 search d3 n1803 s103',
  '17-31 search d3 n1803 s103',
  '40-36 search d3 n2045 s91',
  '40-36 search d3 n2045 s91',
  '17-31 search d3 n3000 s-18',
  '17-31 search d4 n3677 s-18',
  '17-31 search d3 n3000 s-20',
  '17-31 search d4 n3952 s-20',
  '13-14 search d4 n3000 s-7',
  '17-31 search d5 n25000 s-4',
  '17-31 search d4 n3000 s-8',
  '17-31 search d5 n25000 s-4',
  '17-33 search d4 n3000 s-6',
  '17-31 search d4 n3000 s-5',
  'eval 17-31 search d5 n20000 s0 17-31,8-4',
  '13-12 search d1 n43 s73',
  '13-12 search d1 n43 s73',
  '13-8 search d1 n43 s83',
  '13-8 search d1 n43 s83',
  '29-23 search d1 n43 s50',
  '29-23 search d1 n43 s50',
  '9-5 search d1 n43 s53',
  '9-5 search d1 n43 s53',
  '29-23 search d2 n243 s-26',
  '29-23 search d2 n243 s-26',
  '13-14 search d2 n227 s-39',
  '13-14 search d2 n227 s-39',
  '29-23 search d2 n182 s-4',
  '29-23 search d2 n182 s-4',
  '29-23 search d2 n173 s-4',
  '29-23 search d2 n173 s-4',
  '9-5 search d3 n1841 s99',
  '9-5 search d3 n1841 s99',
  '22-16 search d3 n1490 s112',
  '22-16 search d3 n1490 s112',
  '19-8 search d3 n3000 s-7',
  '19-8 search d4 n3877 s-7',
  '19-8 search d3 n3000 s-8',
  '19-8 search d4 n3211 s-8',
  '19-8 search d4 n3000 s-4',
  '22-23 search d6 n25000 s27',
  '19-8 search d4 n3000 s1',
  '22-23 search d6 n25000 s27',
  '19-8 search d4 n3000 s1',
  '22-23 search d4 n3000 s1',
  'eval 22-23 search d5 n20000 s30 22-23,18-24,23-5,35-40,29-23',
  '39-40 race d1 n34 s-135',
  '39-40 race d1 n34 s-135',
  '39-40 race d1 n34 s-153',
  '39-40 race d1 n34 s-153',
  '35-40 race d1 n34 s-149',
  '35-40 race d1 n34 s-149',
  '37-44 race d1 n34 s-142',
  '37-44 race d1 n34 s-142',
  '35-40 race d2 n474 s999998',
  '35-40 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '35-40 race d2 n474 s999998',
  '35-40 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '35-40 race d2 n474 s999998',
  '35-40 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  '37-44 race d2 n474 s999998',
  'eval 37-44 race d2 n474 s999998 37-44,35-40',
];
