/** Chinese checkers bot ladder evidence (#1232): levels against each other and
 * against two baselines, seeded, sides alternating per game, on the room's
 * rules (CHINESE_CHECKERS_DEFAULT_RULES). Prints wins, losses, draws, the score
 * with its Wilson 95% interval, the Elo gap that score implies, and each side's
 * median and slowest single move. Measures only; it changes no level.
 *
 * Every level plays on its own node budget (passed as maxNodes), so a run
 * repeats exactly; live play spends the same budget, with a wall-clock backstop
 * this script turns off. Level sides play through the engine registry
 * (chineseCheckersEngines), so a level switched to another engine is measured
 * as the site plays it; the budgets are cc-alphabeta's level table, and the
 * greedy and trial sides are cc-alphabeta tuning settings, played on it
 * directly. To match two engines, use scripts/chinese-checkers-engine-match.ts.
 *
 * Sides: 1-8 a level; `g` the greedy anchor (one move ahead on the bot's own
 * evaluation, no noise, one move in ten random); `r` a uniform random legal mover;
 * `x:<nodes>:<depth>:<noise>:<share>[:<eval>]` a trial setting for tuning
 * runs, on cc-alphabeta's evaluation (`classic`) unless the last field names
 * another engine's: `chain` (cc-alphabeta-chain) or `progress`
 * (cc-alphabeta-progress). Short names, since `-` separates the two sides.
 *
 * Usage: node --import tsx scripts/chinese-checkers-level-ladder.ts
 *   [--matchups 2-1,3-2,1-g] [--games 20] [--seed 1232] [--shard 0/4]
 *   [--out run.jsonl]
 *   node --import tsx scripts/chinese-checkers-level-ladder.ts --merge a.jsonl b.jsonl
 * --shard i/n plays only the games whose index is i modulo n, so one matchup
 * can be split over processes; --merge reads the --out lines of the shards and
 * prints each matchup once, combined. With --out each finished matchup is
 * appended as one JSON line (with every move time), so a long run can be read
 * while it goes.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  CHINESE_CHECKERS_BOT_LEVELS,
  CHINESE_CHECKERS_CLASSIC_EVAL,
  type ChineseCheckersBotLevel,
  type ChineseCheckersBotLevelConfig,
  type ChineseCheckersEvalWeights,
  chooseChineseCheckersMove,
  randomChineseCheckersMove,
} from '../packages/game/src/chinese-checkers-bot.js';
import {
  type ChineseCheckersEnginePlayer,
  playChineseCheckersEngineGame,
} from '../packages/game/src/chinese-checkers-engine.js';
import {
  CHINESE_CHECKERS_CHAIN_EVAL,
  CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
  chineseCheckersEngines,
} from '../packages/game/src/chinese-checkers-engine-registry.js';
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersSide,
  createChineseCheckersGame,
} from '../packages/game/src/variants-chinese-checkers.js';

export type LadderSide =
  | ChineseCheckersBotLevel
  | 'random'
  | 'greedy'
  | {
      readonly trial: ChineseCheckersBotLevelConfig;
      /** classic, chain or progress; classic when left out. */
      readonly engine?: string;
    };
export type LadderMatchup = { readonly a: LadderSide; readonly b: LadderSide };

/** The evaluation of each search engine, by the short name a trial side gives:
 * classic is cc-alphabeta's, chain cc-alphabeta-chain's, progress
 * cc-alphabeta-progress's. */
const TRIAL_EVALUATIONS: Readonly<Record<string, ChineseCheckersEvalWeights>> = {
  classic: CHINESE_CHECKERS_CLASSIC_EVAL,
  chain: CHINESE_CHECKERS_CHAIN_EVAL,
  progress: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
};

/** The bottom anchor: one move ahead on the bot's evaluation with no noise,
 * and one move in ten a random non-retreating move (pure greedy repeats itself
 * into threefold-repetition draws). */
export const GREEDY_ANCHOR: ChineseCheckersBotLevelConfig = Object.freeze({
  nodes: 100_000,
  maxDepth: 1,
  noise: 0,
  randomShare: 0.1,
});

function parseSide(token: string): LadderSide {
  if (token === 'r') return 'random';
  if (token === 'g') return 'greedy';
  if (token.startsWith('x:')) {
    const fields = token.slice(2).split(':');
    const engine = fields.length === 5 ? fields.pop()! : undefined;
    const parts = fields.map(Number);
    const [nodes, maxDepth, noise, randomShare] = parts;
    if (engine !== undefined && !(engine in TRIAL_EVALUATIONS))
      throw new Error(
        `Trial evaluation is one of ${Object.keys(TRIAL_EVALUATIONS).join(', ')}: ${token}`,
      );
    if (
      parts.length !== 4 ||
      parts.some((n) => !Number.isFinite(n)) ||
      nodes! < 1 ||
      maxDepth! < 1 ||
      randomShare! < 0 ||
      randomShare! > 1
    )
      throw new Error(`Trial side is x:<nodes>:<depth>:<noise>:<share>[:<eval>]: ${token}`);
    const trial = { nodes: nodes!, maxDepth: maxDepth!, noise: noise!, randomShare: randomShare! };
    return engine === undefined ? { trial } : { trial, engine };
  }
  const level = Number(token);
  if (!Number.isInteger(level) || level < 1 || level > 8) throw new Error(`Unknown side: ${token}`);
  return level as ChineseCheckersBotLevel;
}

export function parseMatchups(text: string): LadderMatchup[] {
  return text
    .split(',')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const [a, b, extra] = pair.split('-');
      if (!a || !b || extra !== undefined) throw new Error(`Matchup is "A-B": ${pair}`);
      return { a: parseSide(a), b: parseSide(b) };
    });
}

export function parseShard(text: string | undefined): { index: number; count: number } {
  if (text === undefined) return { index: 0, count: 1 };
  const [index, count] = text.split('/').map(Number);
  if (
    !Number.isInteger(index) ||
    !Number.isInteger(count) ||
    count! < 1 ||
    index! < 0 ||
    index! >= count!
  )
    throw new Error(`--shard is i/n with 0 <= i < n: ${text}`);
  return { index: index!, count: count! };
}

/** Elo difference a score fraction implies; infinite at 0 or 1. */
export function eloGap(score: number): number {
  if (score <= 0) return Number.NEGATIVE_INFINITY;
  if (score >= 1) return Number.POSITIVE_INFINITY;
  return 400 * Math.log10(score / (1 - score));
}

/** Wilson 95% interval for a score of `points` out of `games` (a draw is half). */
export function wilsonInterval(points: number, games: number): [number, number] {
  if (games <= 0) return [0, 1];
  const z = 1.96;
  const p = points / games;
  const denom = 1 + (z * z) / games;
  const centre = p + (z * z) / (2 * games);
  const half = z * Math.sqrt((p * (1 - p)) / games + (z * z) / (4 * games * games));
  return [Math.max(0, (centre - half) / denom), Math.min(1, (centre + half) / denom)];
}

function mix(seed: number, salt: number, game: number): number {
  return (Math.imul(seed ^ salt, 0x9e3779b1) + Math.imul(game + 1, 0x85ebca6b)) >>> 0;
}

function player(side: LadderSide, seed: number, times: number[]): ChineseCheckersEnginePlayer {
  if (side === 'random') return (state) => randomChineseCheckersMove(state, seed);
  if (typeof side === 'number') {
    const maxNodes = CHINESE_CHECKERS_BOT_LEVELS[side].nodes;
    return async (state) => {
      const started = performance.now();
      const result = await chineseCheckersEngines.chooseMove(state, {
        level: side,
        seed: (seed ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0,
        maxNodes,
      });
      times.push(Math.round((performance.now() - started) * 10) / 10);
      return result?.move ?? null;
    };
  }
  const config = side === 'greedy' ? GREEDY_ANCHOR : side.trial;
  const evaluation =
    side !== 'greedy' && side.engine !== undefined
      ? TRIAL_EVALUATIONS[side.engine]
      : CHINESE_CHECKERS_CLASSIC_EVAL;
  return (state) => {
    const started = performance.now();
    const move =
      chooseChineseCheckersMove(state, {
        level: 1,
        seed: (seed ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0,
        maxNodes: config.nodes,
        config,
        evaluation,
      })?.move ?? null;
    times.push(Math.round((performance.now() - started) * 10) / 10);
    return move;
  };
}

export const sideLabel = (side: LadderSide) =>
  side === 'random'
    ? 'random'
    : side === 'greedy'
      ? 'greedy'
      : typeof side === 'object'
        ? `x:${side.trial.nodes}:${side.trial.maxDepth}:${side.trial.noise}:${side.trial.randomShare}${side.engine === undefined ? '' : `:${side.engine}`}`
        : `L${side}`;
const elo = (value: number) =>
  Number.isFinite(value)
    ? `${value >= 0 ? '+' : ''}${Math.round(value)}`
    : value > 0
      ? '+inf'
      : '-inf';

export type LadderRow = {
  readonly matchup: string;
  readonly games: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly score: number;
  readonly interval: readonly [number, number];
  readonly elo: number;
  readonly eloInterval: readonly [number, number];
  /** Drawn games that ended on the ply cap. */
  readonly plyCaps: number;
  readonly totalPlies: number;
  readonly meanPlies: number;
  readonly seconds: number;
  /** Every move time in ms, side A then side B. */
  readonly moveMs: { readonly a: readonly number[]; readonly b: readonly number[] };
};

type Tally = Pick<
  LadderRow,
  | 'matchup'
  | 'games'
  | 'wins'
  | 'losses'
  | 'draws'
  | 'plyCaps'
  | 'totalPlies'
  | 'seconds'
  | 'moveMs'
>;

function finishRow(t: Tally): LadderRow {
  const score = t.games > 0 ? (t.wins + t.draws / 2) / t.games : 0.5;
  const interval = wilsonInterval(t.wins + t.draws / 2, t.games);
  return {
    ...t,
    score,
    interval,
    elo: eloGap(score),
    eloInterval: [eloGap(interval[0]), eloGap(interval[1])],
    meanPlies: t.games > 0 ? Math.round(t.totalPlies / t.games) : 0,
  };
}

export async function runLadderMatchup(
  matchup: LadderMatchup,
  options: { games: number; seed: number; shard?: { index: number; count: number } },
): Promise<LadderRow> {
  const started = Date.now();
  const shard = options.shard ?? { index: 0, count: 1 };
  let games = 0;
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let plyCaps = 0;
  let plies = 0;
  const aMs: number[] = [];
  const bMs: number[] = [];
  for (let game = shard.index; game < options.games; game += shard.count) {
    // A plays Red (moves first) in even games and Blue in odd ones. Distinct
    // salts so two copies of one level do not mirror each other.
    const aSide: ChineseCheckersSide = game % 2 === 0 ? 'red' : 'blue';
    const a = player(matchup.a, mix(options.seed, 0x51, game), aMs);
    const b = player(matchup.b, mix(options.seed, 0xa3, game), bMs);
    const end = await playChineseCheckersEngineGame(
      createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES),
      aSide === 'red' ? { red: a, blue: b } : { red: b, blue: a },
    );
    games += 1;
    plies += end.ply;
    if (end.status.type !== 'finished') throw new Error('A ladder game ended unfinished');
    if (end.status.winner === null) {
      draws += 1;
      if (end.status.reason === 'ply-cap') plyCaps += 1;
    } else if (end.status.winner === aSide) wins += 1;
    else losses += 1;
  }
  return finishRow({
    matchup: `${sideLabel(matchup.a)} vs ${sideLabel(matchup.b)}`,
    games,
    wins,
    losses,
    draws,
    plyCaps,
    totalPlies: plies,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    moveMs: { a: aMs, b: bMs },
  });
}

/** Combines rows of one matchup (shards of a run) into one. */
export function mergeLadderRows(rows: readonly LadderRow[]): LadderRow[] {
  const byMatchup = new Map<string, Tally>();
  for (const row of rows) {
    const t = byMatchup.get(row.matchup);
    if (!t) {
      byMatchup.set(row.matchup, {
        matchup: row.matchup,
        games: row.games,
        wins: row.wins,
        losses: row.losses,
        draws: row.draws,
        plyCaps: row.plyCaps,
        totalPlies: row.totalPlies,
        seconds: row.seconds,
        moveMs: { a: [...row.moveMs.a], b: [...row.moveMs.b] },
      });
      continue;
    }
    byMatchup.set(row.matchup, {
      ...t,
      games: t.games + row.games,
      wins: t.wins + row.wins,
      losses: t.losses + row.losses,
      draws: t.draws + row.draws,
      plyCaps: t.plyCaps + row.plyCaps,
      totalPlies: t.totalPlies + row.totalPlies,
      seconds: Math.max(t.seconds, row.seconds),
      moveMs: { a: [...t.moveMs.a, ...row.moveMs.a], b: [...t.moveMs.b, ...row.moveMs.b] },
    });
  }
  return [...byMatchup.values()].map(finishRow);
}

export function moveTimeSummary(times: readonly number[]): { median: number; max: number } {
  if (times.length === 0) return { median: 0, max: 0 };
  const sorted = [...times].sort((x, y) => x - y);
  return { median: sorted[Math.floor((sorted.length - 1) / 2)]!, max: sorted[sorted.length - 1]! };
}

export function formatLadderRow(row: LadderRow): string {
  const pct = (value: number) => `${(value * 100).toFixed(0)}%`;
  const ms = (times: readonly number[]) => {
    const { median, max } = moveTimeSummary(times);
    return `${median.toFixed(1)}/${max.toFixed(0)}ms`;
  };
  return `${row.matchup}: ${row.wins}-${row.losses}-${row.draws} (W-L-D) of ${row.games}, score ${pct(
    row.score,
  )} [95% ${pct(row.interval[0])}-${pct(row.interval[1])}], Elo ${elo(row.elo)} [${elo(
    row.eloInterval[0],
  )}, ${elo(row.eloInterval[1])}], ply caps ${row.plyCaps}, mean plies ${row.meanPlies}, move median/max A ${ms(
    row.moveMs.a,
  )} B ${ms(row.moveMs.b)}, ${row.seconds}s`;
}

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

export async function main(argv: readonly string[]): Promise<void> {
  const mergeAt = argv.indexOf('--merge');
  if (mergeAt >= 0) {
    const rows = argv
      .slice(mergeAt + 1)
      .flatMap((file) => readFileSync(file, 'utf8').split('\n').filter(Boolean))
      .map((line) => JSON.parse(line) as LadderRow);
    for (const row of mergeLadderRows(rows)) console.log(formatLadderRow(row));
    return;
  }
  const matchups = parseMatchups(
    arg(argv, '--matchups') ?? '2-1,3-2,4-3,5-4,6-5,7-6,8-7,1-g,2-g,1-r',
  );
  const games = Number(arg(argv, '--games') ?? 20);
  const seed = Number(arg(argv, '--seed') ?? 1232);
  const shard = parseShard(arg(argv, '--shard'));
  const out = arg(argv, '--out');
  if (!Number.isInteger(games) || games < 1) throw new Error('--games is a positive integer');
  for (const matchup of matchups) {
    const row = await runLadderMatchup(matchup, { games, seed, shard });
    console.log(formatLadderRow(row));
    if (out)
      appendFileSync(
        out,
        `${JSON.stringify({ ...row, seed, shard: `${shard.index}/${shard.count}`, at: new Date().toISOString() })}\n`,
      );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  await main(process.argv.slice(2));
