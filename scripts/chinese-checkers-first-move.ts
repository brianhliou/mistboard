/** First-move advantage in two-player Chinese checkers (#1232), measured by
 * seat. Red moves first; every game here records which seat won, so a mirror
 * match (one engine and level on both seats) reads the first move's worth
 * directly, and a cross match (different levels) reads how many levels of
 * strength it is worth. Measures only: no kernel, bot or level change.
 *
 * Per game it records the result, the plies, and the loser's margin at the
 * end: the loser's pieces in its target, its distance excess (the kernel's
 * chineseCheckersDistanceToTarget minus the filled value, 0 when done), whether
 * the loser had a move that gets all ten of its own pieces home on the final board with the
 * winner's pieces frozen (a game decided by exactly one tempo; for a Red win it
 * is also the draw the "equal turns" rule would give), and the loser's solo
 * moves to finish: the same engine and level playing the loser alone on the
 * final board with the winner's pieces removed (the bot's own race search).
 *
 * Seeds follow scripts/chinese-checkers-engine-match.ts (the same mix, Red salt
 * 0x51, Blue salt 0xa3, a per-ply seed), on node budgets only, so a run
 * repeats exactly.
 *
 * Usage: node --import tsx scripts/chinese-checkers-first-move.ts
 *   --red <id[:level]|level> --blue <id[:level]|level> [--games 20] [--start 0]
 *   [--seed 1232] [--nodes M] [--random-opening K] [--red-first step]
 *   [--out records.json]
 *   ... --solo <red|blue> --level L --games N   (moves to fill, alone, from the start)
 *   ... --summarize a.json b.json ...           (merge record files and print the tally)
 *
 * `--random-opening K` plays K seeded random non-retreating plies for each
 * side before the engines take over. `--red-first step` restricts Red's first
 * move to a single step, chosen by the engine's noise-free evaluation of each
 * step at the level's node budget.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CHINESE_CHECKERS_BOT_LEVELS } from '../packages/game/src/chinese-checkers-bot.js';
import type { ChineseCheckersEngine } from '../packages/game/src/chinese-checkers-engine.js';
import {
  type ChineseCheckersEngineRegistry,
  chineseCheckersEngines,
} from '../packages/game/src/chinese-checkers-engine-registry.js';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersMove,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersDistanceToTarget,
  chineseCheckersNeighbors,
  chineseCheckersOpponent,
  chineseCheckersPiecesHome,
  chineseCheckersTargetHoles,
  createChineseCheckersGame,
  getChineseCheckersLegalMoves,
} from '../packages/game/src/variants-chinese-checkers.js';
import { type MatchSide, matchSideLabel, parseMatchSide } from './chinese-checkers-engine-match.js';
import { wilsonInterval } from './chinese-checkers-level-ladder.js';

const FILLED_DISTANCE = 20;

export function mix(seed: number, salt: number, game: number): number {
  return (Math.imul(seed ^ salt, 0x9e3779b1) + Math.imul(game + 1, 0x85ebca6b)) >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const isStep = (move: ChineseCheckersMove) => chineseCheckersNeighbors(move.from).includes(move.to);

function apply(state: ChineseCheckersState, move: ChineseCheckersMove): ChineseCheckersState {
  const result = applyChineseCheckersMove(state, move);
  if (!result.ok) throw new Error(`Illegal move ${move.from}-${move.to}: ${result.reason}`);
  return result.state;
}

/** A side's distance after a move, through the kernel's distance measure. */
function distanceAfter(
  state: ChineseCheckersState,
  move: ChineseCheckersMove,
  side: ChineseCheckersSide,
): number {
  const board = [...state.board];
  board[move.to] = board[move.from]!;
  board[move.from] = null;
  return chineseCheckersDistanceToTarget({ board, rules: state.rules }, side);
}

/** True when every piece of the side stands in its target: the default
 * all-pieces-home win (decided 2026-12-04; this read the filled-target rule
 * until then). */
export function fillsTarget(
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
): boolean {
  const target = new Set(
    chineseCheckersTargetHoles(side, CHINESE_CHECKERS_DEFAULT_RULES.piecesPerSide),
  );
  let own = 0;
  for (const [id, piece] of board.entries()) {
    if (piece !== side) continue;
    if (!target.has(id)) return false;
    own += 1;
  }
  return own > 0;
}

/** A playing state on the default board with `side` to move, rebuilt from a
 * board (fresh history). `pass` hands the turn back when the other side has no
 * move, so a side can play alone. */
function freshState(
  board: readonly (ChineseCheckersSide | null)[],
  turn: ChineseCheckersSide,
  pass = false,
): ChineseCheckersState {
  const rules = pass
    ? Object.freeze({
        ...CHINESE_CHECKERS_DEFAULT_RULES,
        noMoveRule: 'pass' as const,
        maxPlies: 2000,
      })
    : CHINESE_CHECKERS_DEFAULT_RULES;
  return {
    rules,
    board: [...board],
    turn,
    status: { type: 'playing' },
    ply: 0,
    moves: [],
    repetitions: {},
  };
}

/** Does `side` have a move that gets all ten of its own pieces home on this board (the other side frozen)? */
export function hasFillingMove(
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
): boolean {
  const state = freshState(board, side);
  for (const move of getChineseCheckersLegalMoves(state)) {
    const next = [...board];
    next[move.to] = side;
    next[move.from] = null;
    if (fillsTarget(next, side)) return true;
  }
  return false;
}

/** Moves `side` needs to fill its target playing alone from `board` (the other
 * side's pieces removed), by the engine at `level`; null if it fails in `cap` moves. */
export async function soloMoves(
  engine: ChineseCheckersEngine,
  level: MatchSide['level'],
  board: readonly (ChineseCheckersSide | null)[],
  side: ChineseCheckersSide,
  seed: number,
  nodes: number,
  cap = 200,
): Promise<number | null> {
  let state = freshState(
    board.map((p) => (p === side ? side : null)),
    side,
    true,
  );
  for (let moves = 0; moves < cap; ) {
    if (state.status.type === 'finished') return state.status.winner === side ? moves : null;
    if (state.turn !== side) throw new Error('Solo play handed the turn to the empty side');
    const result = await engine.chooseMove(state, {
      level,
      seed: (seed ^ Math.imul(moves + 1, 0x27d4eb2f)) >>> 0,
      maxNodes: nodes,
    });
    if (!result) return null;
    state = apply(state, result.move);
    moves += 1;
  }
  return null;
}

export type GameRecord = {
  readonly game: number;
  readonly red: string;
  readonly blue: string;
  readonly winner: ChineseCheckersSide | null;
  readonly reason: string;
  readonly plies: number;
  readonly redMoves: number;
  readonly blueMoves: number;
  /** Red's first move was a hop (else a step). */
  readonly firstMoveHop: boolean;
  readonly loserHome: number | null;
  readonly loserDistanceExcess: number | null;
  /** The loser could have filled its target with one more move (winner frozen). */
  readonly loserOneMove: boolean | null;
  readonly loserSolo: number | null;
  /** Winner's pieces left standing in the loser's target. */
  readonly winnerInLoserTarget: number | null;
  readonly sequence: string;
};

export type FirstMoveOptions = {
  readonly registry?: ChineseCheckersEngineRegistry;
  readonly red: MatchSide;
  readonly blue: MatchSide;
  readonly games: number;
  readonly start?: number;
  readonly seed: number;
  readonly nodes?: number;
  readonly randomOpening?: number;
  readonly redFirst?: 'any' | 'step';
  /** Skip the loser's solo continuation (faster). */
  readonly noSolo?: boolean;
};

export async function playRecordedGame(
  options: FirstMoveOptions,
  game: number,
): Promise<GameRecord> {
  const registry = options.registry ?? chineseCheckersEngines;
  const sides = { red: options.red, blue: options.blue };
  const salts = { red: 0x51, blue: 0xa3 } as const;
  const budget = (side: ChineseCheckersSide) =>
    options.nodes ?? CHINESE_CHECKERS_BOT_LEVELS[sides[side].level].nodes;
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const openingRng = mulberry32(mix(options.seed, 0x77, game));
  const opening = 2 * (options.randomOpening ?? 0);
  let firstMoveHop = false;
  while (state.status.type === 'playing') {
    const side = state.turn;
    const engine = registry.engine(sides[side].engineId);
    let move: ChineseCheckersMove | null = null;
    if (state.ply < opening) {
      const legal = getChineseCheckersLegalMoves(state);
      const now = chineseCheckersDistanceToTarget(state, side);
      const pool = legal.filter((m) => distanceAfter(state, m, side) <= now);
      const from = pool.length > 0 ? pool : legal;
      move = from[openingRng() % from.length]!;
    } else {
      const result = await engine.chooseMove(state, {
        level: sides[side].level,
        seed: (mix(options.seed, salts[side], game) ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0,
        maxNodes: budget(side),
      });
      move = result?.move ?? null;
      if (move && state.ply === 0 && options.redFirst === 'step' && !isStep(move)) {
        // The engine wanted a hop: each single step instead, scored by the
        // engine's noise-free evaluation of the position after it (from Blue's
        // side, so Red takes the lowest).
        let best = Number.POSITIVE_INFINITY;
        for (const candidate of getChineseCheckersLegalMoves(state).filter(isStep)) {
          const evaluation = await engine.evaluate?.(apply(state, candidate), {
            maxNodes: budget('red'),
          });
          const score = evaluation?.score ?? 0;
          if (score < best) {
            best = score;
            move = candidate;
          }
        }
      }
    }
    if (!move) throw new Error('A playing state had no move');
    if (state.ply === 0) firstMoveHop = !isStep(move);
    state = apply(state, move);
  }
  if (state.status.type !== 'finished') throw new Error('unreachable');
  const winner = state.status.winner;
  const redMoves = state.moves.filter((m) => m.side === 'red' && !('pass' in m)).length;
  const blueMoves = state.moves.filter((m) => m.side === 'blue' && !('pass' in m)).length;
  const sequence = state.moves.map((m) => ('pass' in m ? 'p' : `${m.from}-${m.to}`)).join(' ');
  let margin: Pick<
    GameRecord,
    'loserHome' | 'loserDistanceExcess' | 'loserOneMove' | 'loserSolo' | 'winnerInLoserTarget'
  > = {
    loserHome: null,
    loserDistanceExcess: null,
    loserOneMove: null,
    loserSolo: null,
    winnerInLoserTarget: null,
  };
  if (winner !== null) {
    const loser = chineseCheckersOpponent(winner);
    const loserTarget = chineseCheckersTargetHoles(loser, 10);
    margin = {
      loserHome: chineseCheckersPiecesHome(state, loser),
      loserDistanceExcess: chineseCheckersDistanceToTarget(state, loser) - FILLED_DISTANCE,
      loserOneMove: hasFillingMove(state.board, loser),
      loserSolo: options.noSolo
        ? null
        : await soloMoves(
            registry.engine(sides[loser].engineId),
            sides[loser].level,
            state.board,
            loser,
            mix(options.seed, 0x3c, game),
            budget(loser),
          ),
      winnerInLoserTarget: loserTarget.filter((id) => state.board[id] === winner).length,
    };
  }
  return {
    game,
    red: matchSideLabel(sides.red),
    blue: matchSideLabel(sides.blue),
    winner,
    reason: state.status.reason,
    plies: state.ply,
    redMoves,
    blueMoves,
    firstMoveHop,
    ...margin,
    sequence,
  };
}

export async function runFirstMoveMatch(options: FirstMoveOptions): Promise<GameRecord[]> {
  const records: GameRecord[] = [];
  const start = options.start ?? 0;
  for (let game = start; game < start + options.games; game += 1)
    records.push(await playRecordedGame(options, game));
  return records;
}

export type SeatTally = { readonly red: number; readonly blue: number; readonly draws: number };

export function tallyBySeat(records: readonly Pick<GameRecord, 'winner'>[]): SeatTally {
  let red = 0;
  let blue = 0;
  let draws = 0;
  for (const record of records) {
    if (record.winner === 'red') red += 1;
    else if (record.winner === 'blue') blue += 1;
    else draws += 1;
  }
  return { red, blue, draws };
}

/** Null when the tally agrees with each record's winning seat, else what disagrees. */
export function checkTally(
  records: readonly Pick<GameRecord, 'winner'>[],
  tally: SeatTally,
): string | null {
  const truth = tallyBySeat(records);
  for (const key of ['red', 'blue', 'draws'] as const)
    if (truth[key] !== tally[key]) return `${key}: tally ${tally[key]}, records ${truth[key]}`;
  return null;
}

const mean = (values: readonly number[]) =>
  values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;

export type FirstMoveSummary = {
  readonly label: string;
  readonly games: number;
  readonly tally: SeatTally;
  /** Red's (the first mover's) score, a draw half. */
  readonly redScore: number;
  readonly interval: readonly [number, number];
  readonly meanPlies: number;
  readonly distinct: number;
  readonly firstMoveHopShare: number;
  readonly meanLoserHome: number | null;
  readonly meanLoserDistanceExcess: number | null;
  readonly meanLoserSolo: number | null;
  readonly loserSoloFailures: number;
  /** Decided games whose loser was one move from filling its target. */
  readonly oneTempo: number;
  readonly oneTempoRedWins: number;
  readonly oneTempoBlueWins: number;
  /** Red wins an "equal turns" rule turns into draws (Blue fills on its extra move). */
  readonly equalTurnsDraws: number;
  readonly winnerInLoserTarget: number;
  readonly reasons: Readonly<Record<string, number>>;
};

export function summarize(records: readonly GameRecord[], label = ''): FirstMoveSummary {
  const tally = tallyBySeat(records);
  const error = checkTally(records, tally);
  if (error) throw new Error(`Seat tally disagrees with the records: ${error}`);
  const games = records.length;
  const points = tally.red + tally.draws / 2;
  const decided = records.filter((r) => r.winner !== null);
  const solos = decided.map((r) => r.loserSolo).filter((v): v is number => v !== null);
  const reasons: Record<string, number> = {};
  for (const r of records) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
  return {
    label,
    games,
    tally,
    redScore: games > 0 ? points / games : 0.5,
    interval: wilsonInterval(points, games),
    meanPlies: mean(records.map((r) => r.plies)) ?? 0,
    distinct: new Set(records.map((r) => r.sequence)).size,
    firstMoveHopShare: games > 0 ? records.filter((r) => r.firstMoveHop).length / games : 0,
    meanLoserHome: mean(decided.map((r) => r.loserHome!)),
    meanLoserDistanceExcess: mean(decided.map((r) => r.loserDistanceExcess!)),
    meanLoserSolo: mean(solos),
    loserSoloFailures: decided.filter((r) => r.loserSolo === null).length,
    oneTempo: decided.filter((r) => r.loserOneMove).length,
    oneTempoRedWins: decided.filter((r) => r.winner === 'red' && r.loserOneMove).length,
    oneTempoBlueWins: decided.filter((r) => r.winner === 'blue' && r.loserOneMove).length,
    equalTurnsDraws: decided.filter(
      (r) => r.winner === 'red' && r.redMoves > r.blueMoves && r.loserOneMove,
    ).length,
    winnerInLoserTarget: decided.filter((r) => (r.winnerInLoserTarget ?? 0) > 0).length,
    reasons,
  };
}

export function formatSummary(s: FirstMoveSummary): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const f = (v: number | null) => (v === null ? '-' : v.toFixed(2));
  const decided = s.tally.red + s.tally.blue;
  return [
    `${s.label} ${s.games} games: Red ${s.tally.red}, Blue ${s.tally.blue}, draws ${s.tally.draws};`,
    `Red score ${pct(s.redScore)} [95% ${pct(s.interval[0])}-${pct(s.interval[1])}],`,
    `mean plies ${s.meanPlies.toFixed(1)}, distinct ${s.distinct}/${s.games}, Red opens with a hop ${pct(s.firstMoveHopShare)};`,
    `loser home ${f(s.meanLoserHome)}, loser distance excess ${f(s.meanLoserDistanceExcess)},`,
    `loser solo moves ${f(s.meanLoserSolo)} (${s.loserSoloFailures} unfinished);`,
    `one tempo ${s.oneTempo}/${decided} (Red wins ${s.oneTempoRedWins}, Blue wins ${s.oneTempoBlueWins}),`,
    `equal-turns draws ${s.equalTurnsDraws}/${s.tally.red} Red wins, winner left in loser target ${s.winnerInLoserTarget},`,
    `reasons ${JSON.stringify(s.reasons)}`,
  ].join(' ');
}

/** Solo-from-start moves for `side` at `level`, one per seed. */
export async function soloFromStart(
  registry: ChineseCheckersEngineRegistry,
  side: ChineseCheckersSide,
  sideSpec: MatchSide,
  games: number,
  seed: number,
  nodes?: number,
): Promise<(number | null)[]> {
  const board = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES).board;
  const out: (number | null)[] = [];
  for (let game = 0; game < games; game += 1) {
    out.push(
      await soloMoves(
        registry.engine(sideSpec.engineId),
        sideSpec.level,
        board,
        side,
        mix(seed, side === 'red' ? 0x51 : 0xa3, game),
        nodes ?? CHINESE_CHECKERS_BOT_LEVELS[sideSpec.level].nodes,
      ),
    );
  }
  return out;
}

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

const int = (text: string | undefined, fallback: number, name: string): number => {
  const value = text === undefined ? fallback : Number(text);
  if (!Number.isInteger(value)) throw new Error(`${name} is an integer`);
  return value;
};

export async function main(
  argv: readonly string[],
  registry: ChineseCheckersEngineRegistry = chineseCheckersEngines,
): Promise<FirstMoveSummary | (number | null)[]> {
  const at = argv.indexOf('--summarize');
  if (at >= 0) {
    const label = argv.indexOf('--label');
    const records = argv
      .slice(at + 1)
      .filter((file, i) => !file.startsWith('--') && (label < 0 || at + 1 + i !== label + 1))
      .flatMap((file) => JSON.parse(readFileSync(file, 'utf8')) as GameRecord[]);
    const summary = summarize(records, arg(argv, '--label') ?? '');
    console.log(formatSummary(summary));
    return summary;
  }
  const games = int(arg(argv, '--games'), 20, '--games');
  const seed = int(arg(argv, '--seed'), 1232, '--seed');
  const nodesText = arg(argv, '--nodes');
  const nodes = nodesText === undefined ? undefined : int(nodesText, 0, '--nodes');
  const solo = arg(argv, '--solo');
  if (solo !== undefined) {
    if (solo !== 'red' && solo !== 'blue') throw new Error('--solo is red or blue');
    const side = parseMatchSide(arg(argv, '--level') ?? '8', registry);
    const counts = await soloFromStart(registry, solo, side, games, seed, nodes);
    const done = counts.filter((v): v is number => v !== null);
    const histogram: Record<number, number> = {};
    for (const v of done) histogram[v] = (histogram[v] ?? 0) + 1;
    console.log(
      `solo ${solo} ${matchSideLabel(side)} ${games} runs: mean ${(mean(done) ?? 0).toFixed(2)}, min ${Math.min(...done)}, max ${Math.max(...done)}, unfinished ${counts.length - done.length}, histogram ${JSON.stringify(histogram)}`,
    );
    const out = arg(argv, '--out');
    if (out) writeFileSync(out, JSON.stringify(counts));
    return counts;
  }
  const redText = arg(argv, '--red');
  const blueText = arg(argv, '--blue');
  if (!redText || !blueText) throw new Error('--red and --blue are required');
  const redFirst = arg(argv, '--red-first');
  if (redFirst !== undefined && redFirst !== 'step') throw new Error('--red-first is step');
  const records = await runFirstMoveMatch({
    registry,
    red: parseMatchSide(redText, registry),
    blue: parseMatchSide(blueText, registry),
    games,
    start: int(arg(argv, '--start'), 0, '--start'),
    seed,
    randomOpening: int(arg(argv, '--random-opening'), 0, '--random-opening'),
    redFirst: redFirst === 'step' ? 'step' : 'any',
    noSolo: argv.includes('--no-solo'),
    ...(nodes === undefined ? {} : { nodes }),
  });
  const out = arg(argv, '--out');
  if (out) writeFileSync(out, JSON.stringify(records));
  const summary = summarize(records, `${redText} (Red) vs ${blueText} (Blue)`);
  console.log(formatSummary(summary));
  return summary;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  await main(process.argv.slice(2));
