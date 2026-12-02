/** Two Chinese checkers engines matched against each other (#1232), seeded,
 * seats alternating per game, on the room's rules (CHINESE_CHECKERS_DEFAULT_RULES).
 * Prints each side's wins, losses and draws as Red and as Blue, the total, the
 * score with its Wilson 95% interval and the Elo gap that interval implies.
 * Measures only; it changes no level. Same conventions as
 * scripts/chinese-checkers-level-ladder.ts (seed mixing, salts, A plays Red in
 * even games), so a run repeats exactly for fixed arguments.
 *
 * Sides: `<engine id>:<level>` (`cc-alphabeta:8`), `<engine id>` (level 8), or a
 * bare level `1`-`8`, which plays the engine the level table names for it, as the
 * site does. Every move gets a node budget: `--nodes M` for both sides, or each
 * side's level budget from CHINESE_CHECKERS_BOT_LEVELS when it is left out. No
 * wall clock is used, so an engine that honours `maxNodes` repeats exactly.
 *
 * Usage: node --import tsx scripts/chinese-checkers-engine-match.ts
 *   --a <id[:level]> --b <id[:level]> [--games 20] [--nodes M | --time-ms T] [--seed 1232]
 *
 * `--time-ms T` plays each move on a T ms wall clock instead (the level's node
 * budget stays the cap): equal time, for engines whose nodes cost differently.
 * It does not repeat exactly.
 */
import { pathToFileURL } from 'node:url';
import {
  CHINESE_CHECKERS_BOT_LEVELS,
  type ChineseCheckersBotLevel,
} from '../packages/game/src/chinese-checkers-bot.js';
import {
  type ChineseCheckersEnginePlayer,
  playChineseCheckersEngineGame,
} from '../packages/game/src/chinese-checkers-engine.js';
import {
  type ChineseCheckersEngineRegistry,
  chineseCheckersEngines,
} from '../packages/game/src/chinese-checkers-engine-registry.js';
import {
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersSide,
  createChineseCheckersGame,
} from '../packages/game/src/variants-chinese-checkers.js';
import { eloGap, wilsonInterval } from './chinese-checkers-level-ladder.js';

export type MatchSide = { readonly engineId: string; readonly level: ChineseCheckersBotLevel };

function parseLevel(text: string, token: string): ChineseCheckersBotLevel {
  const level = Number(text);
  if (!Number.isInteger(level) || level < 1 || level > 8)
    throw new Error(`Level is 1-8 in side ${token}`);
  return level as ChineseCheckersBotLevel;
}

/** `id:level`, `id` (level 8) or a bare level (the table's engine for it); an
 * unknown engine id throws. */
export function parseMatchSide(token: string, registry: ChineseCheckersEngineRegistry): MatchSide {
  const text = token.trim();
  if (/^\d+$/.test(text)) {
    const level = parseLevel(text, token);
    return { engineId: registry.forLevel(level).id, level };
  }
  const [id, levelText, extra] = text.split(':');
  if (!id || extra !== undefined) throw new Error(`Side is <engine id>[:<level>]: ${token}`);
  registry.engine(id);
  return { engineId: id, level: levelText === undefined ? 8 : parseLevel(levelText, token) };
}

export const matchSideLabel = (side: MatchSide) => `${side.engineId}:${side.level}`;

function mix(seed: number, salt: number, game: number): number {
  return (Math.imul(seed ^ salt, 0x9e3779b1) + Math.imul(game + 1, 0x85ebca6b)) >>> 0;
}

function player(
  registry: ChineseCheckersEngineRegistry,
  side: MatchSide,
  seed: number,
  nodes: number | undefined,
  timeMs: number | undefined,
): ChineseCheckersEnginePlayer {
  const engine = registry.engine(side.engineId);
  const maxNodes = nodes ?? CHINESE_CHECKERS_BOT_LEVELS[side.level].nodes;
  // A time budget replaces the node budget: the level's own node budget stays
  // the cap and the clock usually stops the search first.
  const budget = timeMs === undefined ? { maxNodes } : { timeMs };
  return async (state) => {
    const result = await engine.chooseMove(state, {
      level: side.level,
      seed: (seed ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0,
      ...budget,
    });
    return result?.move ?? null;
  };
}

/** Wins, losses and draws of side A in one seat. */
export type SeatTally = { readonly wins: number; readonly losses: number; readonly draws: number };

export type EngineMatchResult = {
  readonly a: string;
  readonly b: string;
  readonly games: number;
  readonly nodes: number | null;
  /** Wall-clock budget per move when the match runs on time, else null. */
  readonly timeMs: number | null;
  readonly seed: number;
  /** Side A's results with A as Red, and with A as Blue. */
  readonly seats: { readonly red: SeatTally; readonly blue: SeatTally };
  readonly total: SeatTally;
  /** Side A's score. */
  readonly score: number;
  readonly interval: readonly [number, number];
  readonly elo: number;
  readonly eloInterval: readonly [number, number];
  readonly plyCaps: number;
  readonly repetitions: number;
  /** Games whose final position and length no other game shared: a check that seeded games differ. */
  readonly distinctGames: number;
  readonly meanPlies: number;
  readonly seconds: number;
};

export async function runEngineMatch(options: {
  readonly registry?: ChineseCheckersEngineRegistry;
  readonly a: MatchSide;
  readonly b: MatchSide;
  readonly games: number;
  readonly nodes?: number;
  /** Plays on a wall clock per move instead of nodes; the result no longer repeats exactly. */
  readonly timeMs?: number;
  readonly seed: number;
}): Promise<EngineMatchResult> {
  const registry = options.registry ?? chineseCheckersEngines;
  const started = Date.now();
  const seats = {
    red: { wins: 0, losses: 0, draws: 0 },
    blue: { wins: 0, losses: 0, draws: 0 },
  };
  let plyCaps = 0;
  let repetitions = 0;
  let plies = 0;
  const endings = new Map<string, number>();
  for (let game = 0; game < options.games; game += 1) {
    // A plays Red (moves first) in even games and Blue in odd ones. Distinct
    // salts so two copies of one engine do not mirror each other.
    const aSide: ChineseCheckersSide = game % 2 === 0 ? 'red' : 'blue';
    const a = player(
      registry,
      options.a,
      mix(options.seed, 0x51, game),
      options.nodes,
      options.timeMs,
    );
    const b = player(
      registry,
      options.b,
      mix(options.seed, 0xa3, game),
      options.nodes,
      options.timeMs,
    );
    const end = await playChineseCheckersEngineGame(
      createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES),
      aSide === 'red' ? { red: a, blue: b } : { red: b, blue: a },
    );
    if (end.status.type !== 'finished') throw new Error('A match game ended unfinished');
    plies += end.ply;
    const ending = `${end.ply} ${end.board.map((p) => (p === null ? '.' : p[0])).join('')}`;
    endings.set(ending, (endings.get(ending) ?? 0) + 1);
    const seat = seats[aSide];
    if (end.status.reason === 'ply-cap') plyCaps += 1;
    if (end.status.reason === 'repetition') repetitions += 1;
    if (end.status.winner === null) {
      seat.draws += 1;
    } else if (end.status.winner === aSide) seat.wins += 1;
    else seat.losses += 1;
  }
  const total = {
    wins: seats.red.wins + seats.blue.wins,
    losses: seats.red.losses + seats.blue.losses,
    draws: seats.red.draws + seats.blue.draws,
  };
  const points = total.wins + total.draws / 2;
  const score = options.games > 0 ? points / options.games : 0.5;
  const interval = wilsonInterval(points, options.games);
  return {
    a: matchSideLabel(options.a),
    b: matchSideLabel(options.b),
    games: options.games,
    nodes: options.timeMs === undefined ? (options.nodes ?? null) : null,
    timeMs: options.timeMs ?? null,
    seed: options.seed,
    seats,
    total,
    score,
    interval,
    elo: eloGap(score),
    eloInterval: [eloGap(interval[0]), eloGap(interval[1])],
    plyCaps,
    repetitions,
    distinctGames: [...endings.values()].filter((n) => n === 1).length,
    meanPlies: options.games > 0 ? Math.round(plies / options.games) : 0,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

const elo = (value: number) =>
  Number.isFinite(value)
    ? `${value >= 0 ? '+' : ''}${Math.round(value)}`
    : value > 0
      ? '+inf'
      : '-inf';
const wld = (t: SeatTally) => `${t.wins}-${t.losses}-${t.draws}`;

export function formatEngineMatch(result: EngineMatchResult): string {
  const pct = (value: number) => `${(value * 100).toFixed(0)}%`;
  const budget =
    result.timeMs === null
      ? `nodes ${result.nodes ?? 'level budgets'}`
      : `${result.timeMs} ms a move`;
  return `${result.a} vs ${result.b}, ${result.games} games, ${budget}, seed ${result.seed}: A as Red ${wld(result.seats.red)}, A as Blue ${wld(
    result.seats.blue,
  )}, total ${wld(result.total)} (W-L-D), score ${pct(result.score)} [95% ${pct(
    result.interval[0],
  )}-${pct(result.interval[1])}], Elo ${elo(result.elo)} [${elo(result.eloInterval[0])}, ${elo(
    result.eloInterval[1],
  )}], ply caps ${result.plyCaps}, repetitions ${result.repetitions}, distinct ${
    result.distinctGames
  }/${result.games}, mean plies ${result.meanPlies}, ${result.seconds}s`;
}

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

export async function main(
  argv: readonly string[],
  registry: ChineseCheckersEngineRegistry = chineseCheckersEngines,
): Promise<EngineMatchResult> {
  const aText = arg(argv, '--a');
  const bText = arg(argv, '--b');
  if (!aText || !bText) throw new Error('--a and --b are required: <engine id>[:<level>]');
  const games = Number(arg(argv, '--games') ?? 20);
  const seed = Number(arg(argv, '--seed') ?? 1232);
  const nodesText = arg(argv, '--nodes');
  const nodes = nodesText === undefined ? undefined : Number(nodesText);
  const timeText = arg(argv, '--time-ms');
  const timeMs = timeText === undefined ? undefined : Number(timeText);
  if (timeMs !== undefined && (!Number.isInteger(timeMs) || timeMs < 1))
    throw new Error('--time-ms is a positive integer');
  if (timeMs !== undefined && nodes !== undefined)
    throw new Error('--time-ms and --nodes are exclusive');
  if (!Number.isInteger(games) || games < 1) throw new Error('--games is a positive integer');
  if (!Number.isInteger(seed)) throw new Error('--seed is an integer');
  if (nodes !== undefined && (!Number.isInteger(nodes) || nodes < 1))
    throw new Error('--nodes is a positive integer');
  const result = await runEngineMatch({
    registry,
    a: parseMatchSide(aText, registry),
    b: parseMatchSide(bText, registry),
    games,
    seed,
    ...(nodes === undefined ? {} : { nodes }),
    ...(timeMs === undefined ? {} : { timeMs }),
  });
  console.log(formatEngineMatch(result));
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  await main(process.argv.slice(2));
