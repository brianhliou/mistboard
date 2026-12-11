// Stored whole-game Chinese checkers analysis (#1232): a fixed short game
// analyses to the same series every time, one entry per position; every score
// is in Red's point of view whichever side was to move; the cache answers a
// second read without searching again and never stores a scoreless series; and
// the worker thread scores a position exactly as the in-process search does.
//
// Planted failure: a series left in side-to-move point of view (the sign flip
// between the sides) must fail the same point-of-view check the real series
// passes.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyseChineseCheckersForScore,
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  chineseCheckersEngines,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
  parseChineseCheckersMove,
} from '@mistboard/game';
import {
  analyzeChineseCheckersPostgame,
  CHINESE_CHECKERS_ANALYSIS_DEPTH,
  CHINESE_CHECKERS_ANALYSIS_ENGINE_ID,
  ChineseCheckersAnalysisWorker,
  type ChineseCheckersPositionEvaluate,
  chineseCheckersAnalysisStates,
  evaluateChineseCheckersInProcess,
  resolveChineseCheckersAnalysis,
} from './chinese-checkers-analysis.js';
import { type SweepPlyEval, VacuousAnalysisError } from './game-analysis-sweep.js';

const rules = CHINESE_CHECKERS_DEFAULT_RULES;
/** A small budget keeps the test quick; the series is fixed for any budget. */
const NODES = 3_000;

/** Six plies, each side's last legal move: a fixed line, not a bot's. */
function fixedMoves(): ChineseCheckersMove[] {
  let state = createChineseCheckersGame(rules);
  const moves: ChineseCheckersMove[] = [];
  for (let ply = 0; ply < 6; ply++) {
    const legal = getChineseCheckersLegalMoves(state);
    const move = legal[legal.length - 1];
    assert.ok(move);
    const next = applyChineseCheckersMove(state, move);
    assert.ok(next.ok);
    moves.push(move);
    state = next.state;
  }
  return moves;
}

/** Every stored score equals the side-to-move score turned to Red's point of
 *  view: negated where Blue was to move. Throws on the first mismatch. */
function assertRedPov(
  plies: readonly SweepPlyEval[],
  sideToMove: readonly ({ cp: number | null; mate: number | null } | null)[],
  turns: readonly ('red' | 'blue')[],
): void {
  for (const [i, entry] of plies.entries()) {
    const raw = sideToMove[i];
    if (!raw) continue;
    const sign = turns[i] === 'red' ? 1 : -1;
    assert.equal(entry.cp, raw.cp === null ? null : raw.cp * sign || 0, `ply ${i} cp`);
    assert.equal(entry.mate, raw.mate === null ? null : raw.mate * sign, `ply ${i} mate`);
  }
}

test('a fixed game analyses to the same series, one entry per position, with legal best moves', async () => {
  const moves = fixedMoves();
  const options = { evaluate: evaluateChineseCheckersInProcess, maxNodes: NODES };
  const first = await analyzeChineseCheckersPostgame({ rules, moves }, options);
  const second = await analyzeChineseCheckersPostgame({ rules, moves }, options);
  assert.deepEqual(first, second);
  assert.equal(first.engineId, CHINESE_CHECKERS_ANALYSIS_ENGINE_ID);
  assert.equal(first.depth, CHINESE_CHECKERS_ANALYSIS_DEPTH);
  assert.equal(first.plies.length, moves.length + 1);
  assert.deepEqual(
    first.plies.map((entry) => entry.ply),
    [0, 1, 2, 3, 4, 5, 6],
  );
  const states = chineseCheckersAnalysisStates({ rules, moves });
  for (const [i, entry] of first.plies.entries()) {
    assert.ok(entry.cp !== null || entry.mate !== null, `ply ${i} has a score`);
    assert.ok(entry.best, `ply ${i} has a best move`);
    const best = parseChineseCheckersMove(entry.best, rules);
    assert.ok(best, `ply ${i}: ${entry.best} parses`);
    assert.ok(
      getChineseCheckersLegalMoves(states[i]!).some(
        (move) => move.from === best.from && move.to === best.to,
      ),
      `ply ${i}: ${entry.best} is legal there`,
    );
    assert.equal(entry.pv?.[0], entry.best, `ply ${i}: the line starts with the best move`);
  }
});

test('scores are in Red point of view; a side-to-move series is the planted failure', async () => {
  const moves = fixedMoves();
  const states = chineseCheckersAnalysisStates({ rules, moves });
  const turns = states.map((state) => state.turn);
  assert.ok(turns.includes('blue') && turns.includes('red'));

  // A stub that says "the side to move is 50 ahead" makes the sign plain: the
  // series must alternate +50 / -50 with the turn, not stay +50.
  const stub: ChineseCheckersPositionEvaluate = async (state) => {
    const [bestMove] = getChineseCheckersLegalMoves(state);
    assert.ok(bestMove);
    return { cp: 50, mate: null, bestMove, line: [bestMove], depth: 1, nodes: 1, mode: 'contact' };
  };
  const stubbed = await analyzeChineseCheckersPostgame({ rules, moves }, { evaluate: stub });
  assert.deepEqual(
    stubbed.plies.map((entry) => entry.cp),
    turns.map((turn) => (turn === 'red' ? 50 : -50)),
  );
  const mateStub: ChineseCheckersPositionEvaluate = async (state) => ({
    ...(await stub(state, 0))!,
    cp: null,
    mate: 3,
  });
  const mated = await analyzeChineseCheckersPostgame({ rules, moves }, { evaluate: mateStub });
  assert.deepEqual(
    mated.plies.map((entry) => entry.mate),
    turns.map((turn) => (turn === 'red' ? 3 : -3)),
  );

  // The real engine's series against its own side-to-move scores.
  const raw = await Promise.all(
    states.map((state) => analyseChineseCheckersForScore(state, NODES)),
  );
  const real = await analyzeChineseCheckersPostgame(
    { rules, moves },
    { evaluate: evaluateChineseCheckersInProcess, maxNodes: NODES },
  );
  assertRedPov(real.plies, raw, turns);

  // Planted: the same series left unflipped fails the check, so the check can
  // see a sign flip between the sides (it needs one nonzero Blue-to-move score).
  const blueScored = raw.some((score, i) => turns[i] === 'blue' && (score?.cp || score?.mate));
  assert.ok(blueScored, 'the fixture has a nonzero score with Blue to move');
  const unflipped = real.plies.map((entry, i) => ({
    ...entry,
    cp: raw[i]?.cp ?? null,
    mate: raw[i]?.mate ?? null,
  }));
  assert.throws(() => assertRedPov(unflipped, raw, turns), assert.AssertionError);
});

test('a game played to its finish ends on its result, and only unfinished positions are searched', async () => {
  // Two quick bots play to the end; a fixed seed keeps the game fixed.
  let state = createChineseCheckersGame(rules);
  const moves: ChineseCheckersMove[] = [];
  while (state.status.type === 'playing' && moves.length < 300) {
    const picked = await chineseCheckersEngines.chooseMove(state, {
      level: 2,
      seed: moves.length + 1,
      maxNodes: 2_000,
    });
    assert.ok(picked);
    const next = applyChineseCheckersMove(state, picked.move);
    assert.ok(next.ok);
    moves.push(picked.move);
    state = next.state;
  }
  assert.equal(state.status.type, 'finished');
  const winner = state.status.type === 'finished' ? state.status.winner : null;
  assert.ok(winner, 'the fixture game has a winner');
  let calls = 0;
  const counting: ChineseCheckersPositionEvaluate = async (position) => {
    calls++;
    assert.equal(position.status.type, 'playing', 'a finished position is never searched');
    const [bestMove] = getChineseCheckersLegalMoves(position);
    assert.ok(bestMove);
    return { cp: 1, mate: null, bestMove, line: [bestMove], depth: 1, nodes: 1, mode: 'contact' };
  };
  const result = await analyzeChineseCheckersPostgame({ rules, moves }, { evaluate: counting });
  assert.equal(result.plies.length, moves.length + 1);
  assert.equal(calls, moves.length, 'every position but the last is searched once');
  const last = result.plies.at(-1)!;
  assert.deepEqual(
    { cp: last.cp, mate: last.mate, best: last.best },
    { cp: winner === 'red' ? 30_000 : -30_000, mate: null, best: null },
  );
});

test('an illegal move refuses the game instead of scoring a wrong board', async () => {
  const [first] = fixedMoves();
  assert.ok(first);
  await assert.rejects(
    analyzeChineseCheckersPostgame(
      { rules, moves: [first, first] },
      { evaluate: evaluateChineseCheckersInProcess, maxNodes: NODES },
    ),
    /illegal_move/,
  );
});

test('a scoreless series is vacuous and never stored', async () => {
  const moves = fixedMoves();
  const empty: ChineseCheckersPositionEvaluate = async () => null;
  await assert.rejects(
    analyzeChineseCheckersPostgame({ rules, moves }, { evaluate: empty }),
    VacuousAnalysisError,
  );
});

test('the cache answers a second read without searching, keyed on engine, version and budget', async () => {
  const entries = new Map<string, SweepPlyEval[]>();
  const keys: string[] = [];
  const cache = {
    async get(room: string, engine: string, depth: number) {
      return entries.get(`${room}/${engine}/${depth}`) ?? null;
    },
    async save(room: string, engine: string, depth: number, plies: SweepPlyEval[]) {
      const key = `${room}/${engine}/${depth}`;
      keys.push(key);
      entries.set(key, plies);
    },
  };
  let searched = 0;
  const analyze = async () => {
    searched++;
    await new Promise((resolve) => setImmediate(resolve));
    return {
      engineId: CHINESE_CHECKERS_ANALYSIS_ENGINE_ID,
      depth: CHINESE_CHECKERS_ANALYSIS_DEPTH,
      plies: [{ ply: 0, cp: 12, mate: null, best: 'a1-b2' }],
    };
  };
  const inputs = { rules, moves: [] };
  // A read-only miss computes nothing.
  assert.equal(await resolveChineseCheckersAnalysis('r', inputs, cache, analyze, false), null);
  assert.equal(searched, 0);
  // Two concurrent misses share one search.
  const [a, b] = await Promise.all(
    [0, 1].map(() => resolveChineseCheckersAnalysis('r', inputs, cache, analyze)),
  );
  assert.deepEqual(a, b);
  assert.equal(searched, 1);
  assert.equal(keys.length, 1);
  assert.match(keys[0]!, /^r\/cc-analysis@3\+cc-alphabeta-progress@1\+n400000\/0$/);
  // The hit, on both the compute and the read-only path: no search.
  assert.deepEqual(await resolveChineseCheckersAnalysis('r', inputs, cache, analyze), a);
  assert.deepEqual(await resolveChineseCheckersAnalysis('r', inputs, cache, analyze, false), a);
  assert.equal(searched, 1);
  // A scoreless series is refused before the write.
  const bad = async () => ({
    ...(await analyze()),
    plies: [{ ply: 0, cp: null, mate: null, best: null }],
  });
  await assert.rejects(
    resolveChineseCheckersAnalysis('bad', inputs, cache, bad),
    VacuousAnalysisError,
  );
  assert.equal(keys.length, 1);
});

test('an analysis stored by the classic engine (cc-analysis@2) is never served, and the game is analysed again', async () => {
  // Its scores sit on the classic evaluation's win curve; served beside new
  // ones, or read on the new curve, they would grade on the wrong scale.
  const OLD = 'cc-analysis@2+cc-alphabeta@1+n400000';
  assert.notEqual(CHINESE_CHECKERS_ANALYSIS_ENGINE_ID, OLD);
  const entries = new Map<string, SweepPlyEval[]>([
    [`r/${OLD}/0`, [{ ply: 0, cp: 99, mate: null, best: 'a1-b2' }]],
  ]);
  const cache = {
    async get(room: string, engine: string, depth: number) {
      return entries.get(`${room}/${engine}/${depth}`) ?? null;
    },
    async save(room: string, engine: string, depth: number, plies: SweepPlyEval[]) {
      entries.set(`${room}/${engine}/${depth}`, plies);
    },
  };
  let searched = 0;
  const analyze = async () => {
    searched++;
    return {
      engineId: CHINESE_CHECKERS_ANALYSIS_ENGINE_ID,
      depth: CHINESE_CHECKERS_ANALYSIS_DEPTH,
      plies: [{ ply: 0, cp: 12, mate: null, best: 'a1-b2' }],
    };
  };
  const inputs = { rules, moves: [] };
  assert.equal(await resolveChineseCheckersAnalysis('r', inputs, cache, analyze, false), null);
  const fresh = await resolveChineseCheckersAnalysis('r', inputs, cache, analyze);
  assert.equal(searched, 1);
  assert.equal(fresh?.engineId, CHINESE_CHECKERS_ANALYSIS_ENGINE_ID);
  assert.equal(fresh?.plies[0]?.cp, 12);
});

test('each stored best move reads back as the move the search named', async () => {
  // The review grades moves and draws the better move from `best`, so a stored
  // and re-read series must name the same hole pair the search picked. A stub
  // picks the middle legal move, never the played one (each side's last).
  const moves = fixedMoves();
  const named: ChineseCheckersMove[] = [];
  const middle: ChineseCheckersPositionEvaluate = async (state) => {
    const legal = getChineseCheckersLegalMoves(state);
    const bestMove = legal[Math.floor(legal.length / 2)];
    assert.ok(bestMove);
    named.push(bestMove);
    return { cp: 7, mate: null, bestMove, line: [bestMove], depth: 1, nodes: 1, mode: 'contact' };
  };
  // A cache that stores as the database does: through JSON.
  const rows = new Map<string, string>();
  const cache = {
    async get(room: string, engine: string, depth: number) {
      const row = rows.get(`${room}/${engine}/${depth}`);
      return row ? (JSON.parse(row) as SweepPlyEval[]) : null;
    },
    async save(room: string, engine: string, depth: number, plies: SweepPlyEval[]) {
      rows.set(`${room}/${engine}/${depth}`, JSON.stringify(plies));
    },
  };
  const inputs = { rules, moves };
  await resolveChineseCheckersAnalysis('rt', inputs, cache, () =>
    analyzeChineseCheckersPostgame(inputs, { evaluate: middle }),
  );
  const read = await resolveChineseCheckersAnalysis('rt', inputs, cache, async () => {
    throw new Error('a stored series is never searched again');
  });
  assert.ok(read);
  // Every position is searched, the one after the last move included.
  assert.equal(named.length, moves.length + 1);
  assert.equal(read.plies.length, named.length);
  for (const [ply, move] of named.entries()) {
    const best = parseChineseCheckersMove(read.plies[ply]?.best ?? '', rules);
    assert.deepEqual(best, move, `ply ${ply}`);
    if (ply < moves.length)
      assert.notDeepEqual(
        best,
        moves[ply],
        `ply ${ply}: the fixture's best is not the move played`,
      );
  }
});

test('the worker thread scores a position exactly as the in-process search', async () => {
  const worker = new ChineseCheckersAnalysisWorker();
  try {
    const moves = fixedMoves();
    const states = chineseCheckersAnalysisStates({ rules, moves });
    for (const state of [states[0]!, states[3]!]) {
      const threaded = await worker.evaluate(state, NODES);
      const local = await analyseChineseCheckersForScore(state, NODES);
      assert.deepEqual(threaded, local);
    }
    const viaWorker = await analyzeChineseCheckersPostgame(
      { rules, moves },
      { evaluate: worker.evaluate, maxNodes: NODES },
    );
    const inProcess = await analyzeChineseCheckersPostgame(
      { rules, moves },
      { evaluate: evaluateChineseCheckersInProcess, maxNodes: NODES },
    );
    assert.deepEqual(viaWorker, inProcess);
  } finally {
    worker.close();
  }
  // A closed worker restarts on the next request.
  const again = new ChineseCheckersAnalysisWorker();
  try {
    assert.ok(await again.evaluate(createChineseCheckersGame(rules), NODES));
  } finally {
    again.close();
  }
});
