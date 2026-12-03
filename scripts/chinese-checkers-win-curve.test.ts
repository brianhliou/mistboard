import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type CurveSample,
  calibrationTable,
  curveSamples,
  fitWinCurveK,
  gradeCurveGame,
  parseCurveMatchups,
  parseCurveSide,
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
