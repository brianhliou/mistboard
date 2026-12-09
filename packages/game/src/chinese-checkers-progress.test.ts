import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHINESE_CHECKERS_PRE_LADDER_LEVELS } from './chinese-checkers-bot.fixtures.js';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersState,
  chineseCheckersProgressWalkForTest,
  chooseChineseCheckersMove,
  createChineseCheckersGame,
  randomChineseCheckersMove,
} from './index.js';

// The progress term (#1232) is scored from hop components shared by every
// piece; these tests hold it equal to the per-piece flood fill it replaced
// (bestGainReference), which stays in the bot as the reference.

function advance(state: ChineseCheckersState, move: { from: number; to: number }) {
  const next = applyChineseCheckersMove(state, move);
  assert.ok(next.ok);
  return next.state;
}

/** The corpus is played without the starting-corner deadline, which would
 * end most of its random and noisy games before the race. */
const CORPUS_RULES = { ...CHINESE_CHECKERS_DEFAULT_RULES, homeDeadlineMove: null };

/** Every position of seeded games: bot games at a few levels and small
 * budgets (they reach the race), and random games (crowded, odd shapes). */
function corpus(): ChineseCheckersState[] {
  const out: ChineseCheckersState[] = [];
  // Nine games a level: under the all-pieces-home rule (2026-12-04) one of
  // the first 48 never reaches the race, and 48 left the race phase short.
  for (let g = 0; g < 54; g += 1) {
    let state = createChineseCheckersGame(CORPUS_RULES);
    const level = (2 + (g % 6)) as 2 | 3 | 4 | 5 | 6 | 7;
    while (state.status.type === 'playing' && state.ply < 160) {
      out.push(state);
      const result = chooseChineseCheckersMove(state, {
        level,
        seed: 7919 * g + state.ply,
        maxNodes: 300,
        // The pre-retune table's noise keeps the corpus varied (#1232).
        config: CHINESE_CHECKERS_PRE_LADDER_LEVELS[level],
        ...(g % 2 === 0 ? { evaluation: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL } : {}),
      });
      if (!result) break;
      state = advance(state, result.move);
    }
  }
  for (let g = 0; g < 24; g += 1) {
    let state = createChineseCheckersGame(CORPUS_RULES);
    while (state.status.type === 'playing' && state.ply < 120) {
      out.push(state);
      const move = randomChineseCheckersMove(state, 104729 * g + state.ply);
      if (!move) break;
      state = advance(state, move);
    }
  }
  return out;
}

const positions = corpus();

describe('Chinese checkers progress term, fast against reference (#1232)', () => {
  it('equals the reference flood fill on 20,000+ boards, every phase, both sides to move', () => {
    let boards = 0;
    let mismatches = 0;
    const phase = { early: 0, middle: 0, race: 0 };
    const toMove = { red: 0, blue: 0 };
    for (const [i, state] of positions.entries()) {
      // The game's board plus a short walk from it: 4 boards a position.
      const r = chineseCheckersProgressWalkForTest(state, { steps: 3, seed: i });
      boards += r.checks / 2;
      mismatches += r.mismatches;
      if (r.race) phase.race += 1;
      else if (state.ply < 30) phase.early += 1;
      else phase.middle += 1;
      toMove[state.turn] += 1;
    }
    assert.equal(mismatches, 0);
    assert.ok(boards >= 20_000, `only ${boards} boards`);
    assert.ok(
      phase.early >= 500 && phase.middle >= 500 && phase.race >= 500,
      JSON.stringify(phase),
    );
    assert.ok(toMove.red >= 1000 && toMove.blue >= 1000, JSON.stringify(toMove));
  });

  it('stays equal along long random walks of make and unmake', () => {
    let checks = 0;
    for (let i = 0; i < 40; i += 1) {
      const start = positions[(i * 211) % positions.length]!;
      const r = chineseCheckersProgressWalkForTest(start, { steps: 400, seed: 1000 + i });
      assert.equal(r.mismatches, 0, `walk ${i}`);
      checks += r.checks;
    }
    assert.ok(checks >= 30_000);
  });

  it('catches the planted mutants: first landings only (no chains), stale labels', () => {
    for (const plantedMutant of ['progress-first-landing-only', 'progress-stale-labels'] as const) {
      let mismatches = 0;
      for (const [i, state] of positions.entries()) {
        if (i % 4 !== 0) continue;
        mismatches += chineseCheckersProgressWalkForTest(state, {
          steps: 3,
          seed: i,
          plantedMutant,
        }).mismatches;
      }
      assert.ok(mismatches > 0, `${plantedMutant} passed the comparison`);
    }
    // The mutants are switched off again afterwards.
    assert.equal(
      chineseCheckersProgressWalkForTest(positions[100]!, { steps: 50, seed: 5 }).mismatches,
      0,
    );
  });

  it('searches identically: same move, score, depth and nodes as the reference term', () => {
    let compared = 0;
    for (let i = 0; i < positions.length; i += Math.floor(positions.length / 24)) {
      const state = positions[i]!;
      const options = {
        level: 8 as const,
        seed: i,
        maxNodes: 4000,
        evaluation: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
      };
      const fast = chooseChineseCheckersMove(state, options);
      const reference = chooseChineseCheckersMove(state, { ...options, progressReference: true });
      assert.ok(fast && reference);
      const { elapsedMs: _fastMs, ...fastInfo } = fast.info;
      const { elapsedMs: _referenceMs, ...referenceInfo } = reference.info;
      assert.deepEqual(fast.move, reference.move, `position ${i}`);
      assert.deepEqual(fastInfo, referenceInfo, `position ${i}`);
      compared += 1;
    }
    assert.ok(compared >= 24);
  });
});
