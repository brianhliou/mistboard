/** Chinese checkers win-chance curve (#1232): the evidence behind
 * CHINESE_CHECKERS_WIN_PCT_K in packages/game/src/analysis.ts, and the grade
 * rate it gives. Four modes:
 *
 *   --generate  plays seeded self-play games between mixed levels (the shipped
 *               table and, for variety, the frozen pre-ladder table), scores
 *               positions with the stored analysis's own scoring
 *               (analyseChineseCheckersForScore, Red's point of view) and writes
 *               one JSON line per game with its result.
 *   --rescore   scores the positions of games already generated again, with the
 *               scoring as it stands now, and writes them in the same format:
 *               a scoring change is refitted without playing new games.
 *   --fit       fits p(Red wins) = 1 / (1 + exp(-K * cp)) by equal-game-weight
 *               logistic cross-entropy (a draw counts as half), with a by-game
 *               bootstrap interval, and prints the calibration table and the
 *               side-to-move swing (Red's mean score with Red to move against
 *               Blue to move, plies 0-39).
 *   --grades    grades every move of the fully scored games (--every 1) on a
 *               curve and prints inaccuracies, mistakes and blunders per game by
 *               level, the way the review grades them: a move that was the
 *               engine's own best move is never graded. It also grades those
 *               best moves on their own, which a sound scoring leaves nearly
 *               all ungraded.
 *
 * Usage: node --import tsx scripts/chinese-checkers-win-curve.ts --generate
 *   [--games 100] [--seed 1232] [--shard 0/3] [--every 1] [--nodes 400000]
 *   [--out tmp/cc-win/run.jsonl]
 *   node --import tsx scripts/chinese-checkers-win-curve.ts --rescore [--shard 0/3]
 *   [--nodes 400000] --out tmp/cc-win/rescored.jsonl a.jsonl b.jsonl
 *   node --import tsx scripts/chinese-checkers-win-curve.ts --fit a.jsonl b.jsonl
 *   node --import tsx scripts/chinese-checkers-win-curve.ts --grades [--k 0.01] a.jsonl
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { moveJudgment, winPercent } from '../packages/game/src/analysis.js';
import { analyseChineseCheckersForScore } from '../packages/game/src/chinese-checkers-analysis.js';
import { CHINESE_CHECKERS_PRE_LADDER_LEVELS } from '../packages/game/src/chinese-checkers-bot.fixtures.js';
import {
  CHINESE_CHECKERS_BOT_LEVELS,
  type ChineseCheckersBotLevel,
  type ChineseCheckersBotLevelConfig,
  chooseChineseCheckersMove,
} from '../packages/game/src/chinese-checkers-bot.js';
import { chineseCheckersEngines } from '../packages/game/src/chinese-checkers-engine-registry.js';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersState,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  parseChineseCheckersMove,
} from '../packages/game/src/variants-chinese-checkers.js';

/** A level of the shipped table (`7`) or of the frozen pre-ladder one (`p7`). */
export type CurveSide = {
  readonly table: 'shipped' | 'pre';
  readonly level: ChineseCheckersBotLevel;
};

export const sideName = (side: CurveSide): string =>
  `${side.table === 'pre' ? 'p' : ''}${side.level}`;

export function parseCurveSide(token: string): CurveSide {
  const pre = token.startsWith('p');
  const level = Number(pre ? token.slice(1) : token);
  if (!Number.isInteger(level) || level < 1 || level > 7)
    throw new Error(`Side is a level 1-7, or p1-p7 for the pre-ladder table: ${token}`);
  return { table: pre ? 'pre' : 'shipped', level: level as ChineseCheckersBotLevel };
}

/** Mixed levels, mostly near each other so a level gap does not decide the
 * result before the first move; the pre-ladder sides bring noise and random
 * moves, so the corpus has lost races as well as clean ones. */
export const CURVE_MATCHUPS: readonly (readonly [string, string])[] = [
  ['1', '1'],
  ['1', '2'],
  ['2', '3'],
  ['3', '4'],
  ['4', '5'],
  ['5', '6'],
  ['6', '7'],
  ['7', '7'],
  ['2', '4'],
  ['4', '6'],
  ['3', '5'],
  ['5', '7'],
  ['p1', 'p2'],
  ['p2', 'p3'],
  ['p3', 'p4'],
  ['p4', 'p5'],
  ['p5', 'p6'],
  ['p6', 'p7'],
  ['p7', '3'],
  ['p4', '1'],
];

/** `--matchups 1-2,p3-4`, or the default list. */
export function parseCurveMatchups(text: string | undefined): (readonly [string, string])[] {
  if (text === undefined) return [...CURVE_MATCHUPS];
  return text.split(',').map((pair) => {
    const [a, b, extra] = pair.trim().split('-');
    if (!a || !b || extra !== undefined) throw new Error(`Matchup is "A-B": ${pair}`);
    parseCurveSide(a);
    parseCurveSide(b);
    return [a, b] as const;
  });
}

export type ScoredPosition = {
  readonly ply: number;
  readonly cp: number | null;
  readonly mate: number | null;
  readonly best: string | null;
};

export type CurveGame = {
  readonly game: number;
  readonly red: string;
  readonly blue: string;
  /** Red's result: 1 win, 0 loss, 0.5 draw. */
  readonly redScore: number;
  readonly reason: string;
  readonly moves: readonly string[];
  /** Every `every`th position, the start included; all of them at every 1. */
  readonly every: number;
  readonly positions: readonly ScoredPosition[];
  readonly ms: number;
};

function mix(seed: number, game: number): number {
  return (Math.imul(seed ^ 0x1232, 0x9e3779b1) + Math.imul(game + 1, 0x85ebca6b)) >>> 0;
}

function configFor(side: CurveSide): ChineseCheckersBotLevelConfig {
  return side.table === 'pre'
    ? CHINESE_CHECKERS_PRE_LADDER_LEVELS[side.level]
    : CHINESE_CHECKERS_BOT_LEVELS[side.level];
}

async function chooseMove(
  side: CurveSide,
  state: ChineseCheckersState,
  seed: number,
): Promise<ChineseCheckersMove | null> {
  const moveSeed = (seed ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0;
  if (side.table === 'shipped') {
    // As the site plays it: through the registry at the level's own budget.
    const result = await chineseCheckersEngines.chooseMove(state, {
      level: side.level,
      seed: moveSeed,
      maxNodes: CHINESE_CHECKERS_BOT_LEVELS[side.level].nodes,
    });
    return result?.move ?? null;
  }
  const config = configFor(side);
  return (
    chooseChineseCheckersMove(state, {
      level: side.level,
      seed: moveSeed,
      maxNodes: config.nodes,
      config,
    })?.move ?? null
  );
}

/** One side-to-move analysis in Red's point of view (the server sweep's rule). */
async function scorePosition(state: ChineseCheckersState, nodes: number): Promise<ScoredPosition> {
  if (state.status.type === 'finished') {
    const { winner } = state.status;
    return {
      ply: state.moves.length,
      cp: winner === null ? 0 : winner === 'red' ? 30_000 : -30_000,
      mate: null,
      best: null,
    };
  }
  const analysis = await analyseChineseCheckersForScore(state, nodes);
  if (!analysis) return { ply: state.moves.length, cp: null, mate: null, best: null };
  const sign = state.turn === 'red' ? 1 : -1;
  return {
    ply: state.moves.length,
    cp: analysis.cp === null ? null : analysis.cp * sign || 0,
    mate: analysis.mate === null ? null : analysis.mate * sign,
    best: formatChineseCheckersMove(analysis.bestMove),
  };
}

export async function playCurveGame(
  game: number,
  red: CurveSide,
  blue: CurveSide,
  options: { seed: number; every: number; nodes: number },
): Promise<CurveGame> {
  const started = performance.now();
  const seed = mix(options.seed, game);
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const states = [state];
  const moves: string[] = [];
  while (state.status.type === 'playing') {
    const side = state.turn === 'red' ? red : blue;
    const move = await chooseMove(side, state, state.turn === 'red' ? seed : seed ^ 0x5bd1e995);
    if (!move) throw new Error('A playing Chinese checkers state had no move');
    const result = applyChineseCheckersMove(state, move);
    if (!result.ok) throw new Error(`Illegal move: ${result.reason}`);
    moves.push(formatChineseCheckersMove(move));
    state = result.state;
    states.push(state);
  }
  const positions: ScoredPosition[] = [];
  for (let index = 0; index < states.length; index += 1) {
    // The final position is always scored: it is the result itself.
    if (index % options.every !== 0 && index !== states.length - 1) continue;
    positions.push(await scorePosition(states[index]!, options.nodes));
  }
  const status = state.status;
  if (status.type !== 'finished') throw new Error('unreachable');
  return {
    game,
    red: sideName(red),
    blue: sideName(blue),
    redScore: status.winner === null ? 0.5 : status.winner === 'red' ? 1 : 0,
    reason: status.reason,
    moves,
    every: options.every,
    positions,
    ms: Math.round(performance.now() - started),
  };
}

/** `game` again with every position scored by the current scoring; the moves
 * and the result are the record's own. */
export async function rescoreCurveGame(game: CurveGame, nodes: number): Promise<CurveGame> {
  const started = performance.now();
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const positions: ScoredPosition[] = [await scorePosition(state, nodes)];
  for (const notation of game.moves) {
    const move = parseChineseCheckersMove(notation);
    if (!move) throw new Error(`Game ${game.game}: unreadable move ${notation}`);
    const result = applyChineseCheckersMove(state, move);
    if (!result.ok) throw new Error(`Game ${game.game}: illegal move ${notation}`);
    state = result.state;
    positions.push(await scorePosition(state, nodes));
  }
  return { ...game, every: 1, positions, ms: Math.round(performance.now() - started) };
}

// ---------------------------------------------------------------------- fit

export type CurveSample = { readonly game: number; readonly cp: number; readonly y: number };

/** The positions a curve is fitted on: a numeric score of a position still in
 * play, clamped to +-1000 as winPercent reads it. Mates and the final position
 * are left out: they are certain, and winPercent maps a mate on its own ladder. */
export function curveSamples(games: readonly CurveGame[]): CurveSample[] {
  const samples: CurveSample[] = [];
  for (const game of games) {
    for (const position of game.positions) {
      if (position.cp === null || position.mate !== null) continue;
      if (position.ply >= game.moves.length) continue;
      samples.push({
        game: game.game,
        cp: Math.max(-1000, Math.min(1000, position.cp)),
        y: game.redScore,
      });
    }
  }
  return samples;
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

/** The zero-intercept logistic K that minimizes the weighted cross-entropy of
 * y against sigmoid(K * cp). Each game weighs the same in total when
 * `perGame`, so a long game does not count more than a short one. Newton's
 * method on a convex one-parameter loss. */
export function fitWinCurveK(samples: readonly CurveSample[], perGame = true): number {
  const counts = new Map<number, number>();
  for (const sample of samples) counts.set(sample.game, (counts.get(sample.game) ?? 0) + 1);
  const weight = (sample: CurveSample) => (perGame ? 1 / counts.get(sample.game)! : 1);
  let k = 0.005;
  for (let iteration = 0; iteration < 100; iteration += 1) {
    let gradient = 0;
    let hessian = 0;
    for (const sample of samples) {
      const p = sigmoid(k * sample.cp);
      const w = weight(sample);
      gradient += w * (p - sample.y) * sample.cp;
      hessian += w * p * (1 - p) * sample.cp * sample.cp;
    }
    if (hessian <= 0) break;
    const step = gradient / hessian;
    k -= step;
    if (Math.abs(step) < 1e-10) break;
  }
  return k;
}

/** A by-game bootstrap 95% interval for K: resample whole games. */
export function bootstrapK(
  samples: readonly CurveSample[],
  replicates: number,
  seed: number,
): [number, number] {
  const byGame = new Map<number, CurveSample[]>();
  for (const sample of samples) {
    const list = byGame.get(sample.game) ?? [];
    list.push(sample);
    byGame.set(sample.game, list);
  }
  const games = [...byGame.values()];
  let state = seed >>> 0;
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const ks: number[] = [];
  for (let r = 0; r < replicates; r += 1) {
    const drawn: CurveSample[] = [];
    for (let g = 0; g < games.length; g += 1) {
      const pick = games[Math.floor(rand() * games.length)]!;
      // A replicate game id, so the per-game weight counts a repeated game twice.
      for (const sample of pick) drawn.push({ ...sample, game: g });
    }
    ks.push(fitWinCurveK(drawn));
  }
  ks.sort((a, b) => a - b);
  return [ks[Math.floor(replicates * 0.025)]!, ks[Math.floor(replicates * 0.975)]!];
}

export type CalibrationRow = {
  readonly from: number;
  readonly to: number;
  readonly n: number;
  readonly predicted: number;
  readonly actual: number;
};

/** Positions bucketed by predicted Red win% in ten-point bands: mean predicted
 * against the share of points Red actually scored. */
export function calibrationTable(samples: readonly CurveSample[], k: number): CalibrationRow[] {
  const rows: CalibrationRow[] = [];
  for (let from = 0; from < 100; from += 10) {
    const inBand = samples.filter((sample) => {
      const p = winPercent(sample.cp, null, k);
      return p >= from && (from === 90 ? p <= 100 : p < from + 10);
    });
    if (inBand.length === 0) {
      rows.push({ from, to: from + 10, n: 0, predicted: Number.NaN, actual: Number.NaN });
      continue;
    }
    const predicted =
      inBand.reduce((sum, sample) => sum + winPercent(sample.cp, null, k), 0) / inBand.length;
    const actual = (100 * inBand.reduce((sum, sample) => sum + sample.y, 0)) / inBand.length;
    rows.push({ from, to: from + 10, n: inBand.length, predicted, actual });
  }
  return rows;
}

export type SideToMoveSwing = {
  readonly redToMove: number;
  readonly blueToMove: number;
  readonly n: number;
};

/** Red's mean numeric score with Red to move against with Blue to move, over
 * plies below `maxPly` of positions still in play. Adjacent positions are
 * close in value, so a sound scoring reads about the same on both; a scoring
 * that favours the side to move reads apart by twice its tempo. Seats
 * alternate (no pass is ever played), so Red is to move on even plies. */
export function sideToMoveSwing(games: readonly CurveGame[], maxPly = 40): SideToMoveSwing {
  const sums = [0, 0];
  const counts = [0, 0];
  for (const game of games) {
    for (const position of game.positions) {
      if (position.cp === null || position.mate !== null) continue;
      if (position.ply >= maxPly || position.ply >= game.moves.length) continue;
      sums[position.ply % 2]! += position.cp;
      counts[position.ply % 2]! += 1;
    }
  }
  return {
    redToMove: sums[0]! / counts[0]!,
    blueToMove: sums[1]! / counts[1]!,
    n: counts[0]! + counts[1]!,
  };
}

// ------------------------------------------------------------------- grades

export type GradeCounts = { inaccuracy: number; mistake: number; blunder: number };

/** Every move of a fully scored game graded as the review grades it: the
 * mover's win% before against after on curve `k`, and no grade on a move that
 * was the engine's own best move for the position before it. Grades keyed by
 * the mover's seat. */
export function gradeCurveGame(
  game: Pick<CurveGame, 'moves' | 'positions' | 'every'>,
  k: number,
): { red: GradeCounts; blue: GradeCounts } {
  if (game.every !== 1 || game.positions.length !== game.moves.length + 1)
    throw new Error('Grades need every position scored (--every 1)');
  const out = {
    red: { inaccuracy: 0, mistake: 0, blunder: 0 },
    blue: { inaccuracy: 0, mistake: 0, blunder: 0 },
  };
  for (let ply = 1; ply <= game.moves.length; ply += 1) {
    const before = game.positions[ply - 1]!;
    const after = game.positions[ply]!;
    if (before.best === game.moves[ply - 1]) continue;
    // The canonical rules end a game with no legal move as a loss, so no pass
    // is ever played and the seats alternate: Red moves on odd plies.
    const mover = ply % 2 === 1 ? 'red' : 'blue';
    const redBefore = winPercent(before.cp, before.mate, k);
    const redAfter = winPercent(after.cp, after.mate, k);
    const judgment =
      mover === 'red'
        ? moveJudgment(redBefore, redAfter)
        : moveJudgment(100 - redBefore, 100 - redAfter);
    if (judgment) out[mover][judgment] += 1;
  }
  return out;
}

/** The moves of fully scored games that were the engine's own best move,
 * graded as if the review graded them. A scoring without a side-to-move swing
 * leaves nearly every one ungraded: the score after the best move is the
 * score before it. */
export function gradeBestMoves(
  games: readonly Pick<CurveGame, 'moves' | 'positions' | 'every'>[],
  k: number,
): { moves: number } & GradeCounts {
  const out = { moves: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
  for (const game of games) {
    if (game.every !== 1 || game.positions.length !== game.moves.length + 1)
      throw new Error('Grades need every position scored (--every 1)');
    for (let ply = 1; ply <= game.moves.length; ply += 1) {
      const before = game.positions[ply - 1]!;
      const after = game.positions[ply]!;
      if (before.best !== game.moves[ply - 1]) continue;
      out.moves += 1;
      const redBefore = winPercent(before.cp, before.mate, k);
      const redAfter = winPercent(after.cp, after.mate, k);
      const judgment =
        ply % 2 === 1
          ? moveJudgment(redBefore, redAfter)
          : moveJudgment(100 - redBefore, 100 - redAfter);
      if (judgment) out[judgment] += 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------- cli

function readGames(paths: readonly string[]): CurveGame[] {
  return paths.flatMap((path) =>
    readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as CurveGame),
  );
}

function arg(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

async function main(argv: readonly string[]): Promise<void> {
  if (argv.includes('--generate')) {
    const games = Number(arg(argv, '--games') ?? 100);
    const seed = Number(arg(argv, '--seed') ?? 1232);
    const every = Number(arg(argv, '--every') ?? 1);
    const nodes = Number(arg(argv, '--nodes') ?? 400_000);
    const out = arg(argv, '--out');
    const matchups = parseCurveMatchups(arg(argv, '--matchups'));
    const [index, count] = (arg(argv, '--shard') ?? '0/1').split('/').map(Number) as [
      number,
      number,
    ];
    for (let game = 0; game < games; game += 1) {
      if (game % count !== index) continue;
      const pair = matchups[game % matchups.length]!;
      // Sides alternate per pass through the matchup list.
      const flip = Math.floor(game / matchups.length) % 2 === 1;
      const red = parseCurveSide(flip ? pair[1] : pair[0]);
      const blue = parseCurveSide(flip ? pair[0] : pair[1]);
      const record = await playCurveGame(game, red, blue, { seed, every, nodes });
      const line = JSON.stringify(record);
      if (out) appendFileSync(out, `${line}\n`);
      else console.log(line);
    }
    return;
  }
  const paths = argv.filter((token) => token.endsWith('.jsonl') && token !== arg(argv, '--out'));
  const games = readGames(paths);
  if (argv.includes('--rescore')) {
    const nodes = Number(arg(argv, '--nodes') ?? 400_000);
    const out = arg(argv, '--out');
    const [index, count] = (arg(argv, '--shard') ?? '0/1').split('/').map(Number) as [
      number,
      number,
    ];
    for (const game of games) {
      if (game.game % count !== index) continue;
      const line = JSON.stringify(await rescoreCurveGame(game, nodes));
      if (out) appendFileSync(out, `${line}\n`);
      else console.log(line);
    }
    return;
  }
  if (argv.includes('--fit')) {
    const samples = curveSamples(games);
    const k = fitWinCurveK(samples);
    const kFlat = fitWinCurveK(samples, false);
    const [lo, hi] = bootstrapK(samples, 1000, 20261203);
    console.log(`games ${new Set(samples.map((s) => s.game)).size}, positions ${samples.length}`);
    console.log(
      `K (equal game weight) ${k.toFixed(6)}  95% by-game bootstrap [${lo.toFixed(6)}, ${hi.toFixed(6)}]`,
    );
    console.log(`K (equal position weight) ${kFlat.toFixed(6)}`);
    console.log('band     n      predicted  actual');
    for (const row of calibrationTable(samples, k)) {
      console.log(
        `${String(row.from).padStart(2)}-${String(row.to).padEnd(3)}  ${String(row.n).padStart(5)}  ${row.predicted.toFixed(1).padStart(9)}  ${row.actual.toFixed(1).padStart(6)}`,
      );
    }
    const swing = sideToMoveSwing(games);
    console.log(
      `side-to-move swing, plies 0-39 (${swing.n} positions): Red's mean score ${swing.redToMove.toFixed(1)} with Red to move, ${swing.blueToMove.toFixed(1)} with Blue to move, difference ${(swing.redToMove - swing.blueToMove).toFixed(1)}`,
    );
    return;
  }
  if (argv.includes('--grades')) {
    const k = Number(arg(argv, '--k'));
    if (!Number.isFinite(k) || k <= 0) throw new Error('--grades needs --k');
    const byLevel = new Map<string, { games: number } & GradeCounts>();
    for (const game of games.filter((g) => g.every === 1)) {
      const grades = gradeCurveGame(game, k);
      for (const [seat, level] of [
        ['red', game.red],
        ['blue', game.blue],
      ] as const) {
        const row = byLevel.get(level) ?? { games: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
        row.games += 1;
        row.inaccuracy += grades[seat].inaccuracy;
        row.mistake += grades[seat].mistake;
        row.blunder += grades[seat].blunder;
        byLevel.set(level, row);
      }
    }
    console.log('level  games  inacc/g  mistake/g  blunder/g');
    for (const [level, row] of [...byLevel].sort(([a], [b]) => a.localeCompare(b))) {
      const per = (n: number) => (n / row.games).toFixed(2).padStart(9);
      console.log(
        `${level.padEnd(5)}  ${String(row.games).padStart(5)}  ${per(row.inaccuracy)}  ${per(row.mistake)}  ${per(row.blunder)}`,
      );
    }
    const best = gradeBestMoves(
      games.filter((g) => g.every === 1),
      k,
    );
    const share = (n: number) => `${((100 * n) / best.moves).toFixed(1)}%`;
    console.log(
      `engine's own best moves graded: ${best.moves} moves, inaccuracies ${share(best.inaccuracy)}, mistakes ${share(best.mistake)}, blunders ${share(best.blunder)}`,
    );
    return;
  }
  throw new Error('Pass --generate, --rescore, --fit or --grades');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
