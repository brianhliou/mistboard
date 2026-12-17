/** Go 9x9 KataGo ladder evidence (#1231): the KataGo levels against
 * each other, the TypeScript levels and a uniform random mover, through the
 * same kernel, arbiter and level table the server serves (go-katago.ts).
 * The sibling of go-level-ladder.ts, async because KataGo is a GTP process.
 *
 * Usage: MISTBOARD_KATAGO_PATH=… MISTBOARD_KATAGO_NET_SMALL=… MISTBOARD_KATAGO_NET_LARGE=…
 *   MISTBOARD_KATAGO_NET_HUMAN=… node --import tsx scripts/go-katago-ladder.ts
 *   [--matchups k4-t3,k5-k4,k4-r] [--games 20] [--seed 1231] [--out run.jsonl]
 *   [--trace game.jsonl] [--try 7:large:32:0.4[:temperature[:early[:prune]]]]
 *   [--human 4:preaz_18k[:temperature[:early[:onlyBelowProb]]],5:preaz_12k]
 *   [--time-ms 5000]
 * `kN` is KataGo level N, `tN` the TypeScript level N, `r` the random mover.
 * `--human` plays a level as the Human SL model at that rank (one visit, the
 * table's human temperatures unless given), to scan profiles without editing
 * the table, at any level 1 to 8; it needs MISTBOARD_KATAGO_NET_HUMAN. A
 * level whose net is not set cannot be played (`No KataGo level N`).
 * Level 8 plays the 9x9 net, MISTBOARD_KATAGO_NET_ANALYSIS, and stops on time:
 * `--time-ms` is the search budget the server would hand it (2000 at blitz,
 * up to 6000 in a long game, goBotSearchCapMs), of which KataGo gets 0.75.
 * `--try 8:large:400` rebuilds level 8 as served before 2026-12-17.
 * KataGo's searchRandSeed is fixed per run; with two search threads a search
 * is still not bit-reproducible, so reruns agree in distribution, not move for move.
 * A KataGo move that fails forfeits the game for that side, as the server
 * fails closed (decided 2026-12-13), and is counted. Move times are KataGo
 * engine moves only.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  type GoKatagoConfig,
  GoKatagoProvider,
  resolveGoKatagoConfig,
} from '../apps/server/src/go-katago-engine.js';
import type { GoBotLevel } from '../packages/game/src/go-bot.js';
import { estimateGoDeadStones, goBotSeed } from '../packages/game/src/go-bot.js';
import {
  type GoMatchPlayer,
  goBotPlayer,
  goRandomPlayer,
  wilsonInterval,
} from '../packages/game/src/go-bot-match.js';
import {
  type GoKatagoLevelSpec,
  type GoKatagoNet,
  goKatagoHumanSpec,
  goKatagoLooseSpec,
  goKatagoServedSpec,
  isGoKatagoHumanProfile,
  goKatagoLevelSpec as tableSpec,
} from '../packages/game/src/go-katago.js';
import {
  createGoState,
  formatGoMove,
  GO_DEFAULT_KOMI,
  type GoMove,
  type GoState,
  playGoMove,
  scoreGo,
} from '../packages/game/src/variants-go.js';
import { eloGap } from './go-level-ladder.js';

/** Trial specs from `--try 7:large:32:0.4` (level:net:visits:random share, then
 * optionally :temperature:early temperature:prune, each defaulting to the
 * table's value for that level), so candidate tunings and retired ones run
 * side by side without editing the table. */
const trials = new Map<GoBotLevel, GoKatagoLevelSpec>();

/** The small-net temperatures levels 4 to 6 played on a server without their
 * own net until 2026-12-13, for `--try N:small` to rebuild. */
const RETIRED_LOOSE_TEMPERATURE: Readonly<Record<number, number>> = { 4: 4, 5: 3, 6: 2.5 };

export function parseTrySpec(token: string): [GoBotLevel, GoKatagoLevelSpec] {
  const [level, net, visits, random, temperature, early, prune] = token.split(':');
  // Defaults come from the level's spec on that net: for 4 to 6 on the small
  // net, the retired loose levels (never served since 2026-12-13), not the
  // human level.
  const loose = net === 'small' ? RETIRED_LOOSE_TEMPERATURE[Number(level)] : undefined;
  const base =
    loose === undefined ? tableSpec(Number(level) as GoBotLevel) : goKatagoLooseSpec(loose);
  if (!base || (net !== 'small' && net !== 'large' && net !== 'kata9x9'))
    throw new Error(`Bad --try ${token}`);
  const or = (value: string | undefined, fallback: number) => (value ? Number(value) : fallback);
  return [
    Number(level) as GoBotLevel,
    {
      net,
      params: {
        maxVisits: Number(visits),
        chosenMoveTemperature: or(temperature, base.params.chosenMoveTemperature),
        chosenMoveTemperatureEarly: or(early, base.params.chosenMoveTemperatureEarly),
        chosenMovePrune: or(prune, base.params.chosenMovePrune),
        chosenMoveTemperatureOnlyBelowProb: base.params.chosenMoveTemperatureOnlyBelowProb,
      },
      randomMove: Number(random),
    },
  ];
}

/** A human trial from `--human 4:preaz_18k[:temperature[:early[:onlyBelowProb]]]`. */
export function parseHumanSpec(token: string): [GoBotLevel, GoKatagoLevelSpec] {
  const [level, profile, temperature, early, onlyBelow] = token.split(':');
  const n = Number(level);
  if (!Number.isInteger(n) || n < 1 || n > 8 || !profile || !isGoKatagoHumanProfile(profile))
    throw new Error(`Bad --human ${token}`);
  const spec = goKatagoHumanSpec(profile);
  const or = (value: string | undefined, fallback: number) => (value ? Number(value) : fallback);
  return [
    n as GoBotLevel,
    {
      ...spec,
      params: {
        ...spec.params,
        chosenMoveTemperature: or(temperature, spec.params.chosenMoveTemperature),
        chosenMoveTemperatureEarly: or(early, spec.params.chosenMoveTemperatureEarly),
        chosenMoveTemperatureOnlyBelowProb: or(
          onlyBelow,
          spec.params.chosenMoveTemperatureOnlyBelowProb,
        ),
      },
    },
  ];
}

/** A trial, else what a server with this run's nets would serve. */
let servedNets: ReadonlySet<GoKatagoNet> = new Set<GoKatagoNet>([
  'small',
  'large',
  'kata9x9',
  'human',
]);
/** The search budget each KataGo move is handed (`--time-ms`). */
let moveTimeMs = 5_000;
const goKatagoLevelSpec = (level: GoBotLevel) =>
  trials.get(level) ?? goKatagoServedSpec(level, servedNets);

export type KatagoLadderSide =
  | { readonly kind: 'katago'; readonly level: GoBotLevel }
  | { readonly kind: 'ts'; readonly level: GoBotLevel }
  | { readonly kind: 'random' };

export function parseKatagoSide(token: string): KatagoLadderSide {
  if (token === 'r') return { kind: 'random' };
  const match = /^([kt])([1-8])$/.exec(token);
  if (!match) throw new Error(`Unknown side: ${token}`);
  const level = Number(match[2]) as GoBotLevel;
  if (match[1] === 'k' && !goKatagoLevelSpec(level)) throw new Error(`No KataGo level ${level}`);
  return { kind: match[1] === 'k' ? 'katago' : 'ts', level };
}

/** The spec a KataGo side played, for the run record. */
const specOf = (side: KatagoLadderSide) =>
  side.kind === 'katago' ? goKatagoLevelSpec(side.level) : null;

const label = (side: KatagoLadderSide) =>
  side.kind === 'random' ? 'random' : `${side.kind === 'katago' ? 'K' : 'T'}${side.level}`;

type AsyncPlayer = (state: GoState, ply: number, gameSeed: number) => Promise<GoMove | 'resign'>;

type Stats = { moveMs: number[]; visits: number[]; forfeits: number; errors: string[] };

function asyncPlayer(
  side: KatagoLadderSide,
  salt: number,
  provider: GoKatagoProvider,
  stats: Stats,
): AsyncPlayer {
  if (side.kind !== 'katago') {
    const sync: GoMatchPlayer =
      side.kind === 'random' ? goRandomPlayer() : goBotPlayer(side.level, { salt });
    // A TypeScript resign ends the game as a loss, as in runGoMatch.
    return async (state, ply, seed) => sync(state, ply, seed);
  }
  const spec = goKatagoLevelSpec(side.level);
  if (!spec) throw new Error(`No KataGo level ${side.level}`);
  return async (state, ply, seed) => {
    // The hard limit the server gives a move (goBotMoveBudget): twice the
    // search, or a second over it (ten for level 8, whose pass after a pass runs
    // work past its time cap), so an overrun is not a forfeit.
    const options = {
      level: side.level,
      seed: goBotSeed(seed ^ salt, ply),
      timeMs: moveTimeMs,
      limitMs: Math.max(2 * moveTimeMs, moveTimeMs + (side.level === 8 ? 10_000 : 1_000)),
    };
    try {
      const decision = await provider.decide(state, spec, options);
      if (decision.info.reason === 'search') {
        stats.moveMs.push(decision.info.elapsedMs);
        stats.visits.push(decision.info.playouts);
      }
      return decision.move;
    } catch (error) {
      // Fail closed, as the server does: the side that could not move loses.
      stats.forfeits += 1;
      if (stats.errors.length < 5) stats.errors.push((error as Error).message);
      return 'resign';
    }
  };
}

type GameRecord = {
  winner: 'black' | 'white' | null;
  resigned: boolean;
  plies: number;
  capped: boolean;
};

async function playGame(
  black: AsyncPlayer,
  white: AsyncPlayer,
  seed: number,
  provider: GoKatagoProvider,
  trace?: string,
): Promise<GameRecord> {
  let state = createGoState({ size: 9, komi: GO_DEFAULT_KOMI });
  const cap = 4 * 81;
  let plies = 0;
  const moves: string[] = [];
  while (state.phase === 'play' && plies < cap) {
    const move = await (state.turn === 'black' ? black : white)(state, plies, seed);
    if (move === 'resign') {
      const winner = state.turn === 'black' ? 'white' : 'black';
      if (trace)
        appendFileSync(trace, `${JSON.stringify({ seed, moves, resigned: state.turn })}\n`);
      return { winner, plies, capped: false, resigned: true };
    }
    const played = playGoMove(state, move);
    if (!played.ok) throw new Error(`Illegal Go move at ply ${plies}: ${played.reason}`);
    moves.push(formatGoMove(move, 9));
    state = played.state;
    plies += 1;
  }
  // The server's own dead-stone read. The playout estimate this used until
  // 2026-12-10 left plainly dead groups on the board and gave a game to the
  // wrong side. A capped game was not closed by two passes, so KataGo has no
  // read for it.
  const dead =
    state.phase === 'scoring'
      ? await provider.deadStones(state, 20_000)
      : estimateGoDeadStones(state, { seed: goBotSeed(seed, 0x7fff), playouts: 1000 });
  const scored = scoreGo(state, dead);
  if (!scored.ok) throw new Error('scoring failed');
  if (trace) appendFileSync(trace, `${JSON.stringify({ seed, moves, score: scored.score })}\n`);
  return {
    winner: scored.score.winner,
    plies,
    capped: state.phase === 'play',
    resigned: false,
  };
}

const quantile = (values: readonly number[], q: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
};

export async function runKatagoMatchup(
  a: KatagoLadderSide,
  b: KatagoLadderSide,
  options: { games: number; seed: number; config: GoKatagoConfig; trace?: string },
) {
  const started = Date.now();
  const provider = GoKatagoProvider.fromConfig({
    ...options.config,
    overrides: `searchRandSeed=mistboard-${options.seed}`,
  });
  const statsA: Stats = { moveMs: [], visits: [], forfeits: 0, errors: [] };
  const statsB: Stats = { moveMs: [], visits: [], forfeits: 0, errors: [] };
  const pa = asyncPlayer(a, 0x51, provider, statsA);
  const pb = asyncPlayer(b, 0xa3, provider, statsB);
  let aWins = 0;
  let bWins = 0;
  let draws = 0;
  let caps = 0;
  let resigns = 0;
  const plies: number[] = [];
  try {
    for (let g = 0; g < options.games; g += 1) {
      const aBlack = g % 2 === 0;
      const record = await playGame(
        aBlack ? pa : pb,
        aBlack ? pb : pa,
        goBotSeed(options.seed, g),
        provider,
        options.trace,
      );
      plies.push(record.plies);
      if (record.capped) caps += 1;
      if (record.resigned) resigns += 1;
      if (record.winner === null) draws += 1;
      else if ((record.winner === 'black') === aBlack) aWins += 1;
      else bWins += 1;
    }
  } finally {
    provider.close();
  }
  const score = (aWins + draws / 2) / options.games;
  const interval = wilsonInterval(aWins + draws / 2, options.games);
  const times = (stats: Stats) => ({
    engineMoves: stats.moveMs.length,
    medianMs: quantile(stats.moveMs, 0.5),
    maxMs: stats.moveMs.length ? Math.max(...stats.moveMs) : 0,
    medianVisits: quantile(stats.visits, 0.5),
    forfeits: stats.forfeits,
    errors: stats.errors,
  });
  return {
    matchup: `${label(a)} vs ${label(b)}`,
    games: options.games,
    wins: aWins,
    losses: bWins,
    draws,
    score,
    interval,
    elo: eloGap(score),
    eloInterval: [eloGap(interval[0]), eloGap(interval[1])] as const,
    plyCaps: caps,
    resigns,
    medianPlies: quantile(plies, 0.5),
    a: times(statsA),
    b: times(statsB),
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

export async function main(argv: readonly string[]): Promise<void> {
  const config = resolveGoKatagoConfig();
  if (!config) throw new Error('Set MISTBOARD_KATAGO_PATH and the net paths');
  servedNets = new Set(Object.keys(config.nets) as GoKatagoNet[]);
  moveTimeMs = Number(arg(argv, '--time-ms') ?? 5_000);
  for (const token of (arg(argv, '--try') ?? '').split(',').filter(Boolean)) {
    const [level, spec] = parseTrySpec(token);
    trials.set(level, spec);
  }
  for (const token of (arg(argv, '--human') ?? '').split(',').filter(Boolean)) {
    const [level, spec] = parseHumanSpec(token);
    trials.set(level, spec);
  }
  const matchups = (arg(argv, '--matchups') ?? 'k4-t3,k5-k4,k6-k5,k7-k6,k8-k7,k4-r')
    .split(',')
    .map((pair) => pair.trim().split('-'))
    .map(([a, b]) => [parseKatagoSide(a ?? ''), parseKatagoSide(b ?? '')] as const);
  const games = Number(arg(argv, '--games') ?? 20);
  const seed = Number(arg(argv, '--seed') ?? 1231);
  const out = arg(argv, '--out');
  const trace = arg(argv, '--trace');
  for (const [a, b] of matchups) {
    const row = await runKatagoMatchup(a, b, { games, seed, config, trace });
    const fmt = (value: number) =>
      Number.isFinite(value)
        ? `${value >= 0 ? '+' : ''}${Math.round(value)}`
        : value > 0
          ? '+inf'
          : '-inf';
    console.log(
      `${row.matchup}: ${row.wins}-${row.losses}-${row.draws} of ${row.games}, Elo ${fmt(row.elo)} [${fmt(
        row.eloInterval[0],
      )}, ${fmt(row.eloInterval[1])}], a ${row.a.medianMs}/${row.a.maxMs} ms ${row.a.medianVisits}v, b ${row.b.medianMs}/${row.b.maxMs} ms ${row.b.medianVisits}v, forfeits ${row.a.forfeits}+${row.b.forfeits}, ${row.seconds}s`,
    );
    if (out)
      appendFileSync(
        out,
        `${JSON.stringify({ ...row, specs: [specOf(a), specOf(b)], seed, at: new Date().toISOString() })}\n`,
      );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
