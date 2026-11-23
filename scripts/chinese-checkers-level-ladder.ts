/** Chinese checkers bot ladder evidence (#1232): each level against the one
 * below and against a uniform random legal mover, seeded, sides alternating per
 * game, on the room's rules (CHINESE_CHECKERS_DEFAULT_RULES). Prints wins,
 * losses, draws, the score with its Wilson 95% interval and the Elo gap that
 * score implies. Measures only; it changes no level.
 *
 * Level 8 plays on a one-second clock live; here it gets its node budget
 * instead, so a run repeats exactly. Levels 1 to 7 play as they do live.
 *
 * Usage: node --import tsx scripts/chinese-checkers-level-ladder.ts
 *   [--matchups 2-1,3-2,1-r,2-r] [--games 20] [--seed 1232] [--out run.jsonl]
 * `r` is the random mover. With --out each finished matchup is appended as
 * one JSON line, so a long run can be read while it goes.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  CHINESE_CHECKERS_BOT_LEVELS,
  type ChineseCheckersBotLevel,
  type ChineseCheckersBotPlayer,
  chooseChineseCheckersMove,
  playChineseCheckersBotGame,
  randomChineseCheckersMove,
} from '../packages/game/src/chinese-checkers-bot.js';
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersSide,
  createChineseCheckersGame,
} from '../packages/game/src/variants-chinese-checkers.js';

export type LadderSide = ChineseCheckersBotLevel | 'random';
export type LadderMatchup = { readonly a: LadderSide; readonly b: LadderSide };

function parseSide(token: string): LadderSide {
  if (token === 'r') return 'random';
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

function player(side: LadderSide, seed: number): ChineseCheckersBotPlayer {
  if (side === 'random') return (state) => randomChineseCheckersMove(state, seed);
  const maxNodes = side === 8 ? CHINESE_CHECKERS_BOT_LEVELS[8].nodes : undefined;
  return (state) =>
    chooseChineseCheckersMove(state, {
      level: side,
      seed: (seed ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0,
      ...(maxNodes ? { maxNodes } : {}),
    })?.move ?? null;
}

const label = (side: LadderSide) => (side === 'random' ? 'random' : `L${side}`);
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
  readonly meanPlies: number;
  readonly seconds: number;
};

export function runLadderMatchup(
  matchup: LadderMatchup,
  options: { games: number; seed: number },
): LadderRow {
  const started = Date.now();
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let plyCaps = 0;
  let plies = 0;
  for (let game = 0; game < options.games; game += 1) {
    // A plays Red (moves first) in even games and Blue in odd ones. Distinct
    // salts so two copies of one level do not mirror each other.
    const aSide: ChineseCheckersSide = game % 2 === 0 ? 'red' : 'blue';
    const a = player(matchup.a, mix(options.seed, 0x51, game));
    const b = player(matchup.b, mix(options.seed, 0xa3, game));
    const end = playChineseCheckersBotGame(
      createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES),
      aSide === 'red' ? { red: a, blue: b } : { red: b, blue: a },
    );
    plies += end.ply;
    if (end.status.type !== 'finished') throw new Error('A ladder game ended unfinished');
    if (end.status.winner === null) {
      draws += 1;
      if (end.status.reason === 'ply-cap') plyCaps += 1;
    } else if (end.status.winner === aSide) wins += 1;
    else losses += 1;
  }
  const games = options.games;
  const score = (wins + draws / 2) / games;
  const interval = wilsonInterval(wins + draws / 2, games);
  return {
    matchup: `${label(matchup.a)} vs ${label(matchup.b)}`,
    games,
    wins,
    losses,
    draws,
    score,
    interval,
    elo: eloGap(score),
    eloInterval: [eloGap(interval[0]), eloGap(interval[1])],
    plyCaps,
    meanPlies: Math.round(plies / games),
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

export function formatLadderRow(row: LadderRow): string {
  const pct = (value: number) => `${(value * 100).toFixed(0)}%`;
  return `${row.matchup}: ${row.wins}-${row.losses}-${row.draws} (W-L-D) of ${row.games}, score ${pct(
    row.score,
  )} [95% ${pct(row.interval[0])}-${pct(row.interval[1])}], Elo ${elo(row.elo)} [${elo(
    row.eloInterval[0],
  )}, ${elo(row.eloInterval[1])}], ply caps ${row.plyCaps}, mean plies ${row.meanPlies}, ${row.seconds}s`;
}

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

export function main(argv: readonly string[]): void {
  const matchups = parseMatchups(
    arg(argv, '--matchups') ?? '2-1,3-2,4-3,5-4,6-5,7-6,8-7,1-r,2-r,3-r,4-r',
  );
  const games = Number(arg(argv, '--games') ?? 20);
  const seed = Number(arg(argv, '--seed') ?? 1232);
  const out = arg(argv, '--out');
  if (!Number.isInteger(games) || games < 1) throw new Error('--games is a positive integer');
  for (const matchup of matchups) {
    const row = runLadderMatchup(matchup, { games, seed });
    console.log(formatLadderRow(row));
    if (out)
      appendFileSync(out, `${JSON.stringify({ ...row, seed, at: new Date().toISOString() })}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
