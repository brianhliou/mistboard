/** Go 9x9 bot ladder evidence (#1231): each level against the one below and
 * against a uniform random legal mover, seeded, colours alternating per game.
 * Prints wins, losses, draws, the score with its Wilson 95% interval and the
 * Elo gap that score implies. Measures only; it changes no level.
 *
 * Usage: node --import tsx scripts/go-level-ladder.ts
 *   [--matchups 2-1,3-2,1-r,2-r] [--games 20] [--seed 1231] [--out run.jsonl]
 * `r` is the random mover. With --out each finished matchup is appended as
 * one JSON line, so a long run can be read while it goes.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { GoBotLevel } from '../packages/game/src/go-bot.js';
import {
  type GoMatchPlayer,
  goBotPlayer,
  goRandomPlayer,
  runGoMatch,
  wilsonInterval,
} from '../packages/game/src/go-bot-match.js';

export type LadderSide = GoBotLevel | 'random';
export type LadderMatchup = { readonly a: LadderSide; readonly b: LadderSide };

function parseSide(token: string): LadderSide {
  if (token === 'r') return 'random';
  const level = Number(token);
  if (!Number.isInteger(level) || level < 1 || level > 8) throw new Error(`Unknown side: ${token}`);
  return level as GoBotLevel;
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

function player(side: LadderSide, salt: number): GoMatchPlayer {
  return side === 'random' ? goRandomPlayer() : goBotPlayer(side, { salt });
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
  readonly resigns: number;
  readonly plyCaps: number;
  readonly seconds: number;
};

export function runLadderMatchup(
  matchup: LadderMatchup,
  options: { games: number; seed: number },
): LadderRow {
  const started = Date.now();
  // Distinct salts so two copies of one level do not mirror each other.
  const result = runGoMatch(player(matchup.a, 0x51), player(matchup.b, 0xa3), {
    size: 9,
    games: options.games,
    seed: options.seed,
  });
  const score = result.aScore / result.games;
  const interval = wilsonInterval(result.aScore, result.games);
  return {
    matchup: `${label(matchup.a)} vs ${label(matchup.b)}`,
    games: result.games,
    wins: result.aWins,
    losses: result.bWins,
    draws: result.draws,
    score,
    interval,
    elo: eloGap(score),
    eloInterval: [eloGap(interval[0]), eloGap(interval[1])],
    resigns: result.resigns,
    plyCaps: result.plyCaps,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

export function formatLadderRow(row: LadderRow): string {
  const pct = (value: number) => `${(value * 100).toFixed(0)}%`;
  return `${row.matchup}: ${row.wins}-${row.losses}-${row.draws} (W-L-D) of ${row.games}, score ${pct(
    row.score,
  )} [95% ${pct(row.interval[0])}-${pct(row.interval[1])}], Elo ${elo(row.elo)} [${elo(
    row.eloInterval[0],
  )}, ${elo(row.eloInterval[1])}], resigns ${row.resigns}, ply caps ${row.plyCaps}, ${row.seconds}s`;
}

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

export function main(argv: readonly string[]): void {
  const matchups = parseMatchups(arg(argv, '--matchups') ?? '2-1,3-2,4-3,5-4,6-5,1-r,2-r,3-r');
  const games = Number(arg(argv, '--games') ?? 20);
  const seed = Number(arg(argv, '--seed') ?? 1231);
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
