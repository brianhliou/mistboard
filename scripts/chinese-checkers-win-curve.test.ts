import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type CurveSample,
  calibrationTable,
  curveSamples,
  fitWinCurveK,
  gradeBestMoves,
  gradeCurveGame,
  parseCurveMatchups,
  parseCurveSide,
  sideToMoveSwing,
} from './chinese-checkers-win-curve.js';

/** Deterministic outcomes drawn from a known curve: the fit must find its K. */
function syntheticSamples(k: number, games: number): CurveSample[] {
  // mulberry32: consecutive draws of a plain LCG are correlated.
  let state = 1232;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
  const samples: CurveSample[] = [];
  for (let game = 0; game < games; game += 1) {
    const cp = Math.round((rand() - 0.5) * 600);
    const y = rand() < 1 / (1 + Math.exp(-k * cp)) ? 1 : 0;
    samples.push({ game, cp, y });
  }
  return samples;
}

test('the fit recovers the K the outcomes were drawn from, and its table is calibrated', () => {
  const samples = syntheticSamples(0.02, 20_000);
  const k = fitWinCurveK(samples);
  assert.ok(Math.abs(k - 0.02) < 0.002, `fitted ${k}`);
  for (const row of calibrationTable(samples, k)) {
    if (row.n < 500) continue;
    assert.ok(Math.abs(row.predicted - row.actual) < 5, `band ${row.from}: ${JSON.stringify(row)}`);
  }
  // Planted: a curve twice as steep is visibly off in the outer bands.
  const steep = calibrationTable(samples, 0.04).filter((row) => row.n >= 500);
  assert.ok(steep.some((row) => Math.abs(row.predicted - row.actual) > 8));
});

test('samples skip mates, missing scores and the final position, and clamp at 1000', () => {
  const samples = curveSamples([
    {
      game: 3,
      red: '1',
      blue: '2',
      redScore: 1,
      reason: 'home',
      moves: ['a', 'b'],
      every: 1,
      ms: 0,
      positions: [
        { ply: 0, cp: 2500, mate: null, best: 'a' },
        { ply: 1, cp: null, mate: 4, best: 'b' },
        { ply: 2, cp: 30_000, mate: null, best: null },
      ],
    },
  ]);
  assert.deepEqual(samples, [{ game: 3, cp: 1000, y: 1 }]);
});

test('grades skip a move that was the best move and judge the mover on its own side', () => {
  const positions = [
    { ply: 0, cp: 0, mate: null, best: 'x' },
    // Red played the best move: never graded, however the score moved.
    { ply: 1, cp: -300, mate: null, best: 'y' },
    // Blue gave the whole edge back: from Blue's side 300 ahead to level.
    { ply: 2, cp: 0, mate: null, best: 'z' },
    { ply: 3, cp: 0, mate: null, best: null },
  ];
  const grades = gradeCurveGame({ moves: ['x', 'q', 'r'], positions, every: 1 }, 0.02);
  assert.deepEqual(grades.red, { inaccuracy: 0, mistake: 0, blunder: 0 });
  assert.deepEqual(grades.blue, { inaccuracy: 0, mistake: 0, blunder: 1 });
  assert.throws(() => gradeCurveGame({ moves: ['x'], positions, every: 2 }, 0.02), /every 1/);
});

test('sides and matchups parse the shipped and pre-ladder tables and refuse the rest', () => {
  assert.deepEqual(parseCurveSide('7'), { table: 'shipped', level: 7 });
  assert.deepEqual(parseCurveSide('p3'), { table: 'pre', level: 3 });
  assert.throws(() => parseCurveSide('8'), /level 1-7/);
  assert.throws(() => parseCurveSide('q1'), /level 1-7/);
  assert.deepEqual(parseCurveMatchups('1-2,p3-4'), [
    ['1', '2'],
    ['p3', '4'],
  ]);
  assert.throws(() => parseCurveMatchups('1-2-3'), /A-B/);
});

/** A game whose scores alternate by `tempo` with the side to move, each move
 * the best move: what a scoring that favours the side to move reads. */
function tempoGame(tempo: number, plies: number) {
  const moves = Array.from({ length: plies }, (_, ply) => `m${ply}`);
  const positions = Array.from({ length: plies + 1 }, (_, ply) => ({
    ply,
    cp: ply % 2 === 0 ? tempo : -tempo,
    mate: null,
    best: ply < plies ? `m${ply}` : null,
  }));
  return {
    game: 0,
    red: '1',
    blue: '1',
    redScore: 0.5,
    reason: '',
    moves,
    every: 1,
    ms: 0,
    positions,
  };
}

test('the side-to-move swing reads a neutral scoring as level and a tempo as twice its size', () => {
  const level = sideToMoveSwing([tempoGame(0, 50)]);
  assert.equal(level.redToMove - level.blueToMove, 0);
  // Planted: a 20-point tempo for the mover reads 40 apart.
  const tempo = sideToMoveSwing([tempoGame(20, 50)]);
  assert.equal(tempo.redToMove - tempo.blueToMove, 40);
  // Only plies below the cap and positions still in play count.
  assert.equal(tempo.n, 40);
  assert.equal(sideToMoveSwing([tempoGame(20, 10)]).n, 10);
});

test("best-move grades read a neutral scoring's own best moves as clean and a tempo as blunders", () => {
  assert.deepEqual(gradeBestMoves([tempoGame(0, 20)], 0.03), {
    moves: 20,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  });
  // Planted: 60 points of tempo moves the mover's win% from 86 to 14 each move.
  const tempo = gradeBestMoves([tempoGame(60, 20)], 0.03);
  assert.equal(tempo.moves, 20);
  assert.equal(tempo.blunder, 20);
  // A move other than the best is not counted here.
  const game = tempoGame(60, 20);
  assert.equal(gradeBestMoves([{ ...game, moves: game.moves.map(() => 'other') }], 0.03).moves, 0);
});
