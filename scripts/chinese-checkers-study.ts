// The Chinese Checkers rules page's companion study (#1232): games between the
// two top bots, Level 7 against Level 6, each graded for both sides by the
// site's own stored game analysis. Same shape as scripts/jungle-flip-study.ts;
// the annotation set (glyphs, verdicts, sidelines, the win-chance graph) is the
// rules-page pipeline's (scripts/study-annotate.ts, rules-page-games/gomoku.ts).
//
//   npx tsx scripts/chinese-checkers-study.ts --play --seeds 1-40 [--shard 0/8] --out tmp/cc.jsonl
//       plays Level 7 against Level 6 on the room's rules, each level on its
//       own node budget through the engine registry (the ladder's players, so
//       a seed repeats exactly). Level 7 is Red on even seeds, Blue on odd.
//   npx tsx scripts/chinese-checkers-study.ts --rank tmp/cc*.jsonl
//       ranks the games that ended with all pieces home for a showcase.
//   npx tsx scripts/chinese-checkers-study.ts --compile tmp/cc*.jsonl --seeds 12,7,30
//       replays the named games (best first), runs the stored analysis on every
//       position (cc-analysis, 400,000 nodes, the review's own score) and writes
//       scripts/data/chinese-checkers-study.json. The data file is the study's
//       source of truth; chinese-checkers-study.test.ts replays it.
//   npx tsx scripts/chinese-checkers-study.ts                    # dry run over the data file
//   npx tsx scripts/chinese-checkers-study.ts --plan out.json    # a study:edit plan, @mistboard, with the graph
//   npx tsx scripts/chinese-checkers-study.ts --create --public --base http://localhost:3130 --dev-login you@example.com
//   npx tsx scripts/chinese-checkers-study.ts --update <studyId> --cookie ~/.mistboard-cookie
//
// The HTTP routes take a chapter's tree and tags but not its win-chance graph
// (scoreSeries), which only study:edit writes. So --plan is the launch route:
// the plan makes the study as @mistboard with every chapter and its graph
// (`npm run prod:db -- npm run -s study:edit -- --plan <file> [--apply]`), and
// --create/--update are for a study owned by a signed-in account; the graph is
// then added with study:edit `series` ops (--series-plan <studyId> <out>).
// The cookie is read from a FILE and used as a header; it is never printed.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  analyseChineseCheckersForScore,
  applyChineseCheckersMove,
  CHINESE_CHECKERS_BOT_LEVELS,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_WIN_PCT_K,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersDistanceToTarget,
  chineseCheckersEngines,
  chineseCheckersMovePath,
  chineseCheckersNeighbors,
  chineseCheckersPiecesHome,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  parseChineseCheckersMove,
  winPercent,
} from '@mistboard/game';
import {
  annotateFromEngine,
  type EngineSideline,
  type JudgedMove,
  judgedMoves,
  type StudyNode,
} from './study-annotate.ts';

const DATA = resolve(import.meta.dirname, 'data/chinese-checkers-study.json');
/** The stored game analysis's budget and id (apps/server/src/chinese-checkers-analysis.ts):
 *  the review page grades a finished game on exactly these scores. */
export const ANALYSIS_NODES = 400_000;
const analysisEngine = chineseCheckersEngines.forAnalysis();
export const ANALYSIS_ENGINE_ID = `cc-analysis@3+${analysisEngine.id}@${analysisEngine.version}+n${ANALYSIS_NODES}`;
const PIECES = CHINESE_CHECKERS_DEFAULT_RULES.piecesPerSide;
/** A filled target's distance sum (chineseCheckersDistanceToTarget). */
const FILLED_DISTANCE = chineseCheckersDistanceToTarget(
  {
    board: (() => {
      const s = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
      // Mirror: Blue's start is Red's target.
      return s.board.map((p) => (p === 'blue' ? 'red' : null));
    })(),
    rules: CHINESE_CHECKERS_DEFAULT_RULES,
  },
  'red',
);
/** Longest sideline the chapter hangs off a graded move, in plies. */
const SIDELINE_PLIES = 6;

export type Level = 6 | 7;
export type PlayedGame = {
  seed: number;
  red: Level;
  blue: Level;
  moves: string[];
  status: ChineseCheckersState['status'];
  passes: number;
};

export type GameFacts = {
  plies: number;
  winner: ChineseCheckersSide | null;
  reason: string;
  /** The loser's pieces in its target when the game ended. */
  loserHome: number | null;
  /** The loser's distance to a filled target, in steps (0 = finished). */
  loserStepsLeft: number | null;
  longestChain: { hops: number; ply: number; move: string; side: ChineseCheckersSide };
  /** Plies in the longest run where the mover gained no ground. */
  longestStall: number;
};

const sideName = (side: ChineseCheckersSide): string => (side === 'red' ? 'Red' : 'Blue');
const other = (side: ChineseCheckersSide): ChineseCheckersSide => (side === 'red' ? 'blue' : 'red');
/** The mover's own move number for a 1-based ply (Red moves first). */
export const ownMoveNumber = (ply: number): number => Math.ceil(ply / 2);

/** Replays the tokens through the kernel; throws on any move it refuses. */
export function replay(moves: readonly string[]): ChineseCheckersState[] {
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const states = [state];
  for (const [i, token] of moves.entries()) {
    if (state.status.type !== 'playing')
      throw new Error(`ply ${i + 1} ${token}: the game was already over`);
    const move = parseChineseCheckersMove(token);
    if (!move) throw new Error(`ply ${i + 1} ${token}: not a move`);
    const result = applyChineseCheckersMove(state, move);
    if (!result.ok) throw new Error(`ply ${i + 1} ${token}: illegal (${result.reason})`);
    // A forced pass would put two moves by one side next to each other in the
    // chapter, which the study's alternating move numbers cannot show.
    if (result.state.ply !== state.ply + 1)
      throw new Error(`ply ${i + 1} ${token}: a pass follows`);
    state = result.state;
    states.push(state);
  }
  return states;
}

export function hopsOf(state: ChineseCheckersState, token: string): number {
  const move = parseChineseCheckersMove(token)!;
  if (chineseCheckersNeighbors(move.from).includes(move.to)) return 0;
  const path = chineseCheckersMovePath(state, move);
  if (!path) throw new Error(`${token} is not legal here`);
  return path.length - 1;
}

export function factsOf(moves: readonly string[]): GameFacts {
  const states = replay(moves);
  const end = states.at(-1)!;
  let longestChain: GameFacts['longestChain'] = { hops: 0, ply: 0, move: '', side: 'red' };
  let stall = 0;
  let longestStall = 0;
  for (const [i, token] of moves.entries()) {
    const before = states[i]!;
    const side = before.turn;
    const hops = hopsOf(before, token);
    if (hops > longestChain.hops) longestChain = { hops, ply: i + 1, move: token, side };
    const gained =
      chineseCheckersDistanceToTarget(before, side) -
      chineseCheckersDistanceToTarget(states[i + 1]!, side);
    stall = gained > 0 ? 0 : stall + 1;
    longestStall = Math.max(longestStall, stall);
  }
  const winner = end.status.type === 'finished' ? end.status.winner : null;
  const loser = winner ? other(winner) : null;
  return {
    plies: moves.length,
    winner,
    reason: end.status.type === 'finished' ? end.status.reason : 'unfinished',
    loserHome: loser ? chineseCheckersPiecesHome(end, loser) : null,
    loserStepsLeft: loser ? chineseCheckersDistanceToTarget(end, loser) - FILLED_DISTANCE : null,
    longestChain,
    longestStall,
  };
}

/** True for a game the showcase may use: won by getting all pieces home. */
export function isHomeFinish(facts: GameFacts, moves: readonly string[]): boolean {
  if (facts.reason !== 'home' || !facts.winner) return false;
  const end = replay(moves).at(-1)!;
  return chineseCheckersPiecesHome(end, facts.winner) === PIECES;
}

// ------------------------------------------------------------------ play

function mix(seed: number, salt: number): number {
  return (Math.imul(seed ^ salt, 0x9e3779b1) + 0x85ebca6b) >>> 0;
}

async function playGame(seed: number): Promise<PlayedGame> {
  const red: Level = seed % 2 === 0 ? 7 : 6;
  const blue: Level = red === 7 ? 6 : 7;
  const seeds = { 7: mix(seed, 0x51), 6: mix(seed, 0xa3) } as const;
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  const moves: string[] = [];
  let passes = 0;
  while (state.status.type === 'playing') {
    const level = state.turn === 'red' ? red : blue;
    const chosen = await chineseCheckersEngines.chooseMove(state, {
      level,
      seed: (seeds[level] ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0,
      maxNodes: CHINESE_CHECKERS_BOT_LEVELS[level].nodes,
    });
    if (!chosen) throw new Error(`seed ${seed}: no move at ply ${state.ply}`);
    const result = applyChineseCheckersMove(state, chosen.move);
    if (!result.ok) throw new Error(`seed ${seed}: illegal bot move ${result.reason}`);
    if (result.state.ply !== state.ply + 1) passes += 1;
    moves.push(formatChineseCheckersMove(chosen.move));
    state = result.state;
  }
  return { seed, red, blue, moves, status: state.status, passes };
}

function parseSeeds(text: string): number[] {
  return text.split(',').flatMap((part) => {
    const [a, b] = part.split('-').map(Number);
    if (b === undefined) return [a!];
    return Array.from({ length: b - a! + 1 }, (_, i) => a! + i);
  });
}

function readGames(files: readonly string[]): PlayedGame[] {
  return files.flatMap((file) =>
    readFileSync(resolve(file), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as PlayedGame),
  );
}

export type Ranked = { game: PlayedGame; facts: GameFacts; score: number };

/** Showcase order: a close finish first, then a long chain, then no stall,
 *  then a normal length. Higher is better. */
export function showcaseScore(facts: GameFacts): number {
  const close = -(facts.loserStepsLeft ?? 99) * 3;
  const chain = Math.min(facts.longestChain.hops, 6) * 4;
  const stall = -Math.max(0, facts.longestStall - 6) * 2;
  // A normal length: the Level 7 against Level 6 batch's middle is about 74.
  const length = -Math.abs(facts.plies - 74) / 5;
  return close + chain + stall + length;
}

export function rank(games: readonly PlayedGame[]): Ranked[] {
  return games
    .filter((g) => g.passes === 0)
    .map((game) => ({ game, facts: factsOf(game.moves) }))
    .filter(({ game, facts }) => isHomeFinish(facts, game.moves))
    .map((r) => ({ ...r, score: showcaseScore(r.facts) }))
    .sort((a, b) => b.score - a.score);
}

// --------------------------------------------------------------- compile

export type PlyAnalysis = {
  /** Red's win chance at the position before the move, the review's curve. */
  redScore: number;
  best: string | null;
  line: string[];
};

export type StudyGame = {
  name: string;
  seed: number;
  red: string;
  blue: string;
  result: '1-0' | '0-1';
  moves: string[];
  note: string;
  facts: GameFacts;
  analysis: {
    engineId: string;
    nodes: number;
    plies: PlyAnalysis[];
    /** Red's win chance at the final position (the result). */
    final: number;
  };
};

export type StudyData = { name: string; description: string; games: StudyGame[] };

const levelName = (level: Level): string => `Level ${level}`;

/** The chapter's note, from what the replay shows: nothing an evaluation says. */
export function noteFor(game: Pick<StudyGame, 'red' | 'blue'>, facts: GameFacts): string {
  if (!facts.winner || facts.loserHome === null) throw new Error('a showcase game has a winner');
  const winner = facts.winner;
  const loser = other(winner);
  const winnerName = winner === 'red' ? game.red : game.blue;
  const chain = facts.longestChain;
  return [
    `${game.red} (Red) against ${game.blue} (Blue), each bot at the settings the site plays it at.`,
    `${sideName(winner)} (${winnerName}) got all ${PIECES} pieces home on its move ${ownMoveNumber(facts.plies)}, ${facts.plies} moves in all.`,
    `${sideName(loser)} had ${facts.loserHome} of its ${PIECES} home and was ${facts.loserStepsLeft} ${facts.loserStepsLeft === 1 ? 'step' : 'steps'} from finishing.`,
    `The longest hop chain was ${chain.hops} hops, ${sideName(chain.side)}'s move ${ownMoveNumber(chain.ply)} (${chain.move}).`,
    'Grades and the graph come from the same analysis as a finished game’s review.',
  ].join(' ');
}

export function chapterName(game: Pick<StudyGame, 'red' | 'blue'>, facts: GameFacts): string {
  const winner = facts.winner === 'red' ? game.red : game.blue;
  return `${winner} wins on move ${ownMoveNumber(facts.plies)}`;
}

async function analyse(moves: readonly string[]): Promise<StudyGame['analysis']> {
  const states = replay(moves);
  const plies: PlyAnalysis[] = [];
  for (const [i, state] of states.slice(0, -1).entries()) {
    const a = await analyseChineseCheckersForScore(state, ANALYSIS_NODES);
    if (!a) throw new Error(`no analysis at ply ${i}`);
    const sign = state.turn === 'red' ? 1 : -1;
    const cp = a.cp === null ? null : a.cp * sign || 0;
    const mate = a.mate === null ? null : a.mate * sign;
    plies.push({
      redScore: Math.round(winPercent(cp, mate, CHINESE_CHECKERS_WIN_PCT_K) * 100) / 10000,
      best: formatChineseCheckersMove(a.bestMove),
      line: a.line.map((m) => formatChineseCheckersMove(m)),
    });
    if (i % 20 === 0) process.stdout.write(`  ply ${i}/${moves.length}\n`);
  }
  const end = states.at(-1)!.status;
  const final = end.type === 'finished' && end.winner === 'red' ? 1 : 0;
  return { engineId: ANALYSIS_ENGINE_ID, nodes: ANALYSIS_NODES, plies, final };
}

export function studyMeta(games: readonly StudyGame[]): Pick<StudyData, 'name' | 'description'> {
  return {
    name: 'Chinese Checkers: Level 7 against Level 6',
    description: `${games.length} Chinese Checkers games between the Level 7 and Level 6 bots, each won by getting all ten pieces home. Moves are graded for both sides by the same analysis as a finished game's review, and the graph shows Red's chances. Rules: /rules/chinese-checkers`,
  };
}

async function compile(files: readonly string[], seeds: readonly number[]): Promise<void> {
  const all = readGames(files);
  const games: StudyGame[] = [];
  for (const seed of seeds) {
    const played = all.find((g) => g.seed === seed);
    if (!played) throw new Error(`no game with seed ${seed}`);
    const facts = factsOf(played.moves);
    if (!isHomeFinish(facts, played.moves)) throw new Error(`seed ${seed} is not a home finish`);
    const names = { red: levelName(played.red), blue: levelName(played.blue) };
    console.log(`seed ${seed}: analysing ${played.moves.length} positions`);
    games.push({
      name: chapterName(names, facts),
      seed,
      ...names,
      result: facts.winner === 'red' ? '1-0' : '0-1',
      moves: played.moves,
      note: noteFor(names, facts),
      facts,
      analysis: await analyse(played.moves),
    });
  }
  const out: StudyData = { ...studyMeta(games), games };
  writeFileSync(DATA, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`wrote ${DATA}: ${games.length} games`);
}

// ------------------------------------------------------------ validation

/** Replays a chapter and checks every claim the data file makes about it: the
 *  moves, the result, the facts and note, and the analysis's shape and moves.
 *  Throws on the first disagreement. */
export function validateGame(game: StudyGame): void {
  const facts = factsOf(game.moves);
  if (!isHomeFinish(facts, game.moves))
    throw new Error(`${game.name}: not won with all pieces home`);
  const result = facts.winner === 'red' ? '1-0' : '0-1';
  if (game.result !== result)
    throw new Error(`${game.name}: result ${game.result}, replay ${result}`);
  if (JSON.stringify(game.facts) !== JSON.stringify(facts))
    throw new Error(`${game.name}: facts disagree with the replay`);
  if (game.note !== noteFor(game, facts))
    throw new Error(`${game.name}: note disagrees with the replay`);
  if (game.name !== chapterName(game, facts)) throw new Error(`${game.name}: name disagrees`);
  const { plies, final } = game.analysis;
  if (plies.length !== game.moves.length)
    throw new Error(
      `${game.name}: ${plies.length} analysed positions for ${game.moves.length} moves`,
    );
  if (final !== (facts.winner === 'red' ? 1 : 0)) throw new Error(`${game.name}: final score`);
  const states = replay(game.moves);
  for (const [i, p] of plies.entries()) {
    if (!(p.redScore >= 0 && p.redScore <= 1)) throw new Error(`${game.name}: score at ${i}`);
    let s = states[i]!;
    for (const token of p.best ? [p.best, ...p.line.slice(1)] : []) {
      const move = parseChineseCheckersMove(token);
      const next = move && applyChineseCheckersMove(s, move);
      if (!next?.ok)
        throw new Error(`${game.name}: analysis line at ply ${i} has illegal ${token}`);
      s = next.state;
      if (s.status.type !== 'playing') break;
    }
  }
}

// ----------------------------------------------------------- the chapter

/** The engine's line from the position before the move, kernel-checked, at
 *  most SIDELINE_PLIES long. A race line is the best move alone. */
function sidelineMoves(state: ChineseCheckersState, line: readonly string[]): string[] {
  const out: string[] = [];
  let s = state;
  for (const token of line) {
    if (out.length >= SIDELINE_PLIES || s.status.type !== 'playing') break;
    const move = parseChineseCheckersMove(token);
    const next = move && applyChineseCheckersMove(s, move);
    if (!next?.ok || next.state.ply !== s.ply + 1) break;
    out.push(token);
    s = next.state;
  }
  return out;
}

export function annotationInput(game: StudyGame) {
  const states = replay(game.moves);
  const redScore = [...game.analysis.plies.map((p) => p.redScore), game.analysis.final];
  const best = game.analysis.plies.map((p) => p.best);
  const base = { rootFen: '', moves: game.moves, redScore, best };
  const sidelines: EngineSideline[] = [];
  for (const mark of judgedMoves(base)) {
    const i = mark.ply - 1;
    const moves = sidelineMoves(states[i]!, game.analysis.plies[i]!.line);
    // The line's verdict is the analysis's score for the position it leaves from.
    if (moves.length) sidelines.push({ ply: i, moves, redScoreEnd: redScore[i]! });
  }
  return { ...base, sidelines, redScore };
}

export function judgedMovesFor(game: StudyGame): JudgedMove[] {
  return judgedMoves(annotationInput(game));
}

const pct = (score: number): string => `${Math.round(score * 100)}%`;

/** The comment on a graded move: the mover's chances before and after, and
 *  the analysis's choice, which the sideline beside the move plays out. */
export function judgedComment(mark: JudgedMove): string {
  const side = mark.mover === 'red' ? 'Red' : 'Blue';
  const best = mark.best ? ` The analysis preferred ${mark.best}, the line beside this move.` : '';
  return `${mark.glyph} This move takes ${side}'s chances from ${pct(mark.before)} to ${pct(mark.after)}.${best}`;
}

export function chapterTree(game: StudyGame): { version: 1; root: StudyNode } {
  const input = annotationInput(game);
  const tree = annotateFromEngine({
    ...input,
    judgedComment,
    intro: `${game.note} Marks use the review's cutoffs (?! 5 points of win chance, ? 10, ?? 15), for both sides; the symbol at the end of each line is the position there (=, ⩲, ±, +− for Red; ⩱, ∓, −+ for Blue).`,
    // Moves are spelled "g4-e8", so the arrow's two holes split on the dash.
    sidelineShape: (move, brush) => {
      const [orig, dest] = move.split('-');
      return { kind: 'arrow', brush, orig: orig!, dest: dest! };
    },
  });
  // A chapter from the starting position carries no root position.
  return { version: tree.version, root: tree.root };
}

export function chapterFor(game: StudyGame) {
  return {
    name: game.name,
    variant: 'chinese-checkers',
    orientation: 'red' as const,
    root: chapterTree(game),
    tags: {
      red: game.red,
      black: game.blue,
      result: game.result,
      event: 'Chinese Checkers, Level 7 against Level 6',
      date: '2026-12-05',
    },
  };
}

export function scoreSeriesFor(game: StudyGame) {
  return {
    side: 'red',
    series: [
      {
        name: 'MistyChineseCheckers (400k nodes)',
        color: 'a',
        values: [...game.analysis.plies.map((p) => p.redScore), game.analysis.final],
      },
    ],
  };
}

/** A study:edit plan: the study made as @mistboard with every chapter and its graph. */
export function studyEditPlan(data: StudyData) {
  const [first, ...rest] = data.games;
  if (!first) throw new Error('no games');
  const chapter = (game: StudyGame) => {
    const c = chapterFor(game);
    return {
      name: c.name,
      variant: c.variant,
      orientation: c.orientation,
      tree: c.root,
      tags: c.tags,
      scoreSeries: scoreSeriesFor(game),
    };
  };
  return {
    create: {
      owner: 'mistboard',
      name: data.name,
      description: data.description,
      visibility: 'public',
      chapter: chapter(first),
    },
    ops: rest.map((game, i) => ({ op: 'add', ref: `g${i + 2}`, ...chapter(game) })),
  };
}

// ------------------------------------------------------------------ HTTP

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name: string): boolean => args.includes(`--${name}`);
const BASE = flag('base') ?? 'https://mistboard.com';

async function send(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 160)}`);
  return { json: text ? JSON.parse(text) : null, headers: res.headers };
}

/** Local persistent pair only: the dev auth flow hands the code back. */
async function devLogin(email: string): Promise<string> {
  const start = await send('POST', '/api/auth/email/start', { email });
  const { loginId, devCode } = start.json;
  if (!devCode) throw new Error('no devCode in the start response: not a dev server');
  const confirm = await send('POST', '/api/auth/email/confirm', { loginId, code: devCode });
  const setCookie = confirm.headers.get('set-cookie') ?? '';
  const cookie = setCookie
    .split(/,(?=[^;]+=)/)
    .map((c) => c.split(';')[0]!.trim())
    .filter(Boolean)
    .join('; ');
  if (!cookie) throw new Error('dev login returned no session cookie');
  return cookie;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

async function main(): Promise<void> {
  if (has('play')) {
    const out = flag('out');
    if (!out) throw new Error('--out <file.jsonl>');
    const [index, count] = (flag('shard') ?? '0/1').split('/').map(Number);
    const seeds = parseSeeds(flag('seeds') ?? '1-40').filter((_, i) => i % count! === index);
    for (const seed of seeds) {
      const started = Date.now();
      const game = await playGame(seed);
      appendFileSync(out, `${JSON.stringify(game)}\n`);
      const s = game.status;
      console.log(
        `seed ${seed} L${game.red}/L${game.blue} ${game.moves.length} plies ${s.type === 'finished' ? `${s.winner ?? 'draw'} ${s.reason}` : ''} ${Math.round((Date.now() - started) / 1000)}s`,
      );
    }
    return;
  }
  if (has('rank')) {
    const files = args.slice(args.indexOf('--rank') + 1).filter((a) => !a.startsWith('--'));
    const games = readGames(files);
    const ranked = rank(games);
    console.log(`${games.length} games, ${ranked.length} won with all pieces home`);
    for (const { game, facts, score } of ranked) {
      const winnerLevel = facts.winner === 'red' ? game.red : game.blue;
      console.log(
        [
          `seed ${String(game.seed).padStart(3)}`,
          `L${game.red} red`,
          `${String(facts.plies).padStart(3)} plies`,
          `L${winnerLevel} ${facts.winner} wins`,
          `loser ${facts.loserHome}/10 home, ${facts.loserStepsLeft} steps left`,
          `chain ${facts.longestChain.hops} (ply ${facts.longestChain.ply})`,
          `stall ${facts.longestStall}`,
          `score ${score.toFixed(1)}`,
        ].join(' | '),
      );
    }
    return;
  }
  if (has('compile')) {
    const files = args.slice(args.indexOf('--compile') + 1).filter((a) => !a.startsWith('--'));
    const seedsText = flag('seeds');
    if (!seedsText) throw new Error('--seeds a,b,c (best first)');
    await compile(
      files.filter((f) => f !== seedsText),
      parseSeeds(seedsText),
    );
    return;
  }
  const data = JSON.parse(readFileSync(DATA, 'utf8')) as StudyData;
  for (const game of data.games) {
    validateGame(game);
    const marks = judgedMoves(annotationInput(game));
    const by = (side: 'red' | 'black') => marks.filter((m) => m.mover === side).length;
    console.log(
      `${game.name.padEnd(34)} ${String(game.moves.length).padStart(3)} plies, ${game.result}, graded Red ${by('red')} Blue ${by('black')}`,
    );
  }
  const planOut = flag('plan');
  if (planOut) {
    writeFileSync(resolve(planOut), `${JSON.stringify(studyEditPlan(data), null, 2)}\n`);
    console.log(`wrote study:edit plan ${planOut}`);
    return;
  }
  const seriesPlan = flag('series-plan');
  if (seriesPlan) {
    // --series-plan <studyId> <out>: the graph for each chapter of a study made
    // over HTTP, matched by name, as study:edit `series` ops.
    const out = args[args.indexOf('--series-plan') + 2];
    if (!out) throw new Error('--series-plan <studyId> <out.json>');
    const current = (await send('GET', `/api/studies/${seriesPlan}`)).json;
    const byName = new Map<string, string>(
      current.chapters.map((c: { name: string; id: string }) => [c.name, c.id]),
    );
    const ops = data.games.map((game) => {
      const chapter = byName.get(game.name);
      if (!chapter) throw new Error(`no chapter named ${game.name}`);
      return { op: 'series', chapter, scoreSeries: scoreSeriesFor(game) };
    });
    writeFileSync(resolve(out), `${JSON.stringify({ study: seriesPlan, ops }, null, 2)}\n`);
    console.log(`wrote study:edit series plan ${out}`);
    return;
  }
  const create = has('create');
  const update = flag('update');
  if (!create && !update) {
    console.log(
      `\ndry run: ${data.games.length} chapters. --plan <out> writes a study:edit plan, --create writes a new study, --update <id> syncs one.`,
    );
    return;
  }
  const devEmail = flag('dev-login');
  const cookie = devEmail
    ? await devLogin(devEmail)
    : readFileSync(flag('cookie') ?? join(homedir(), '.mistboard-cookie'), 'utf8').trim();
  if (update) {
    const current = (await send('GET', `/api/studies/${update}`)).json;
    const byName = new Map<string, { id: string; version: number; root: unknown; tags?: unknown }>(
      current.chapters.map((c: { name: string; id: string; version: number; root: unknown }) => [
        c.name,
        c,
      ]),
    );
    for (const game of data.games) {
      const chapter = byName.get(game.name);
      const payload = chapterFor(game);
      if (!chapter) {
        await send('POST', `/api/studies/${update}/chapters`, payload, cookie);
        console.log(`  + ${game.name}`);
        continue;
      }
      const treeStale = stable(chapter.root) !== stable(payload.root);
      const tagsStale = stable(chapter.tags ?? {}) !== stable(payload.tags);
      if (!treeStale && !tagsStale) continue;
      await send(
        'PATCH',
        `/api/studies/${update}/chapters/${chapter.id}`,
        {
          ...(treeStale ? { root: payload.root, baseVersion: chapter.version } : {}),
          ...(tagsStale ? { tags: payload.tags } : {}),
        },
        cookie,
      );
      console.log(`  ~ ${game.name}`);
    }
    await send(
      'PATCH',
      `/api/studies/${update}`,
      { name: data.name, description: data.description },
      cookie,
    );
    console.log(`${BASE}/study/${update}`);
    return;
  }
  const [first, ...rest] = data.games;
  const created = (
    await send(
      'POST',
      '/api/studies',
      {
        name: data.name,
        description: data.description,
        visibility: has('public') ? 'public' : 'unlisted',
        chapter: chapterFor(first!),
      },
      cookie,
    )
  ).json;
  const studyId = created.study?.id ?? created.id;
  console.log(`\ncreated study ${studyId}`);
  for (const game of rest) {
    await send('POST', `/api/studies/${studyId}/chapters`, chapterFor(game), cookie);
    console.log(`  + ${game.name}`);
  }
  console.log(`\n${BASE}/study/${studyId}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(String(err));
    process.exit(1);
  });
}
