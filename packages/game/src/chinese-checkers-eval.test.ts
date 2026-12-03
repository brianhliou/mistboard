import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHINESE_CHECKERS_PRE_LADDER_LEVELS } from './chinese-checkers-bot.fixtures.js';
import {
  analyseChineseCheckersPosition,
  applyChineseCheckersMove,
  CC_ALPHABETA_CHAIN_ENGINE_ID,
  CC_ALPHABETA_ENGINE_ID,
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
 * became a parameter of the search (#1232). Any change here changes the bot. */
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

  it('every level runs cc-alphabeta-progress, analysis runs cc-alphabeta, none the chain engine', () => {
    for (const level of LEVELS) {
      assert.equal(CHINESE_CHECKERS_ENGINE_TABLE.levels[level], CC_ALPHABETA_PROGRESS_ENGINE_ID);
      assert.equal(chineseCheckersEngines.versionForLevel(level), 'cc-alphabeta-progress@1');
    }
    assert.equal(CHINESE_CHECKERS_ENGINE_TABLE.analysis, CC_ALPHABETA_ENGINE_ID);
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
  '24-18 search d1 n51 s36',
  '24-18 search d1 n51 s36',
  '44-37 search d1 n51 s51',
  '44-37 search d1 n51 s51',
  '26-20 search d1 n51 s9',
  '26-20 search d1 n51 s9',
  '17-8 search d1 n51 s19',
  '17-8 search d1 n51 s19',
  '17-8 search d2 n352 s-99',
  '17-8 search d2 n352 s-99',
  '44-37 search d2 n279 s-95',
  '44-37 search d2 n279 s-95',
  '17-8 search d2 n220 s-49',
  '17-8 search d2 n220 s-49',
  '17-6 search d2 n186 s-49',
  '17-6 search d2 n186 s-49',
  '26-20 search d3 n1509 s75',
  '26-20 search d3 n1509 s75',
  '17-8 search d3 n1897 s65',
  '17-8 search d3 n1897 s65',
  '44-37 search d4 n2940 s-44',
  '44-37 search d4 n2940 s-44',
  '44-40 search d3 n3000 s-46',
  '44-40 search d4 n3425 s-46',
  '44-40 search d4 n3000 s-36',
  '44-40 search d5 n25000 s-37',
  '26-25 search d4 n3000 s-34',
  '44-37 search d5 n25000 s-31',
  '44-40 search d3 n3000 s-31',
  '44-40 search d4 n3000 s-34',
  'eval 24-23 search d5 n20000 s-36 24-23,13-18,17-6,15-40,23-3',
  '16-23 search d1 n57 s29',
  '16-23 search d1 n57 s29',
  '41-42 search d1 n57 s31',
  '41-42 search d1 n57 s31',
  '30-36 search d1 n57 s10',
  '30-36 search d1 n57 s10',
  '16-22 search d1 n57 s13',
  '16-22 search d1 n57 s13',
  '30-36 search d2 n250 s-53',
  '30-36 search d2 n250 s-53',
  '30-35 search d2 n316 s-78',
  '30-35 search d2 n316 s-78',
  '30-35 search d2 n229 s-33',
  '30-35 search d2 n229 s-33',
  '19-26 search d2 n285 s-39',
  '19-26 search d2 n285 s-39',
  '30-35 search d3 n1818 s86',
  '30-35 search d3 n1818 s86',
  '16-22 search d3 n1904 s87',
  '16-22 search d3 n1904 s87',
  '19-26 search d3 n3000 s-27',
  '19-26 search d4 n3082 s-27',
  '19-26 search d3 n3000 s-39',
  '19-26 search d4 n3966 s-39',
  '19-26 search d3 n3000 s-30',
  '19-26 search d5 n25000 s-23',
  '19-26 search d4 n3000 s-24',
  '19-26 search d5 n25000 s-23',
  '19-26 search d3 n3000 s-30',
  '19-26 search d3 n3000 s-31',
  'eval 19-26 search d5 n20000 s-20 19-26,37-31,27-45,31-8,26-44',
  '17-12 search d1 n44 s52',
  '17-12 search d1 n44 s52',
  '28-21 search d1 n44 s56',
  '28-21 search d1 n44 s56',
  '17-11 search d1 n44 s29',
  '17-11 search d1 n44 s29',
  '17-11 search d1 n44 s25',
  '17-11 search d1 n44 s25',
  '18-13 search d2 n259 s-55',
  '18-13 search d2 n259 s-55',
  '17-12 search d2 n228 s-59',
  '17-12 search d2 n228 s-59',
  '9-2 search d2 n196 s-37',
  '9-2 search d2 n196 s-37',
  '19-13 search d2 n204 s-40',
  '19-13 search d2 n204 s-40',
  '9-2 search d3 n1949 s75',
  '9-2 search d3 n1949 s75',
  '9-2 search d3 n1512 s88',
  '9-2 search d3 n1512 s88',
  '9-2 search d4 n2698 s-26',
  '9-2 search d4 n2698 s-26',
  '9-2 search d4 n2433 s-25',
  '9-2 search d4 n2433 s-25',
  '9-2 search d4 n3000 s11',
  '28-21 search d6 n25000 s-11',
  '9-2 search d4 n3000 s8',
  '28-21 search d6 n25000 s-8',
  '9-2 search d4 n3000 s9',
  '9-2 search d4 n3000 s8',
  'eval 28-21 search d5 n20000 s-6 28-21,27-26,9-2',
  '30-35 race d1 n34 s-164',
  '30-35 race d1 n34 s-164',
  '39-43 race d1 n34 s-160',
  '39-43 race d1 n34 s-160',
  '30-36 race d1 n34 s-187',
  '30-36 race d1 n34 s-187',
  '37-41 race d1 n34 s-178',
  '37-41 race d1 n34 s-178',
  '45-41 race d2 n476 s-122',
  '45-41 race d2 n476 s-122',
  '39-40 race d2 n476 s-124',
  '39-40 race d2 n476 s-124',
  '30-35 race d2 n476 s-162',
  '30-35 race d2 n476 s-162',
  '39-40 race d2 n476 s-176',
  '39-40 race d2 n476 s-176',
  '37-41 race d2 n3000 s-78',
  '37-41 race d3 n4038 s-78',
  '30-36 race d2 n3000 s-75',
  '30-36 race d3 n4050 s-75',
  '37-41 race d2 n3000 s-163',
  '30-36 race d4 n20462 s999996',
  '30-35 race d2 n3000 s-166',
  '30-35 race d4 n20462 s999996',
  '30-35 race d2 n3000 s-162',
  '30-35 race d4 n20486 s999996',
  '30-35 race d2 n3000 s-172',
  '30-35 race d4 n20450 s999996',
  '30-35 race d2 n3000 s-172',
  '30-35 race d2 n3000 s-176',
  'eval 30-35 race d3 n20000 s999996 30-35,38-43,35-40',
];
