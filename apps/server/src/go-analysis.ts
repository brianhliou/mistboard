// Whole-game KataGo analysis of a finished Go room (#1231). One KataGo
// analysis process per game, queued behind the shared analysis job lane and a
// one-slot pool of its own, so at most one runs at a time. It reads every
// position in one query: one analysis thread with four search threads and four
// NN threads, so at most four busy cores, and the process runs at the lowest CPU
// priority so the bot's live moves (their own KataGo GTP processes,
// go-katago-engine.ts) always win the cores. Without KataGo configured there is
// no analysis: the route answers 503 and the review page still replays.
//
// Two passes, one process. The sweep reads every position at the same visits,
// and every grade comes from it. The line pass then goes back to the positions a
// judged move was played from and replaces the better move and its line there,
// always together; it never touches a score, and it never names the played move
// as the better one, so it cannot change a grade.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setPriority, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  createGoState,
  formatGoMove,
  GO_ANALYSIS_ENGINE_PREFIX,
  type GoBoardSize,
  type GoMoveRecord,
  goReadJudgment,
  goWinrateToCp,
  replayGoMoves,
} from '@mistboard/game';
import { reportAnalysisJobProgress } from './analysis-job-progress.js';
import {
  type AnalysisProgressStore,
  type GameAnalysisCacheOps,
  liveAnalysisProgressStore,
  resolveCachedComputation,
} from './game-analysis-kernel.js';
import { isVacuousAnalysis, VacuousAnalysisError } from './game-analysis-sweep.js';
import { type GoKatagoConfig, resolveGoKatagoConfig } from './go-katago-engine.js';
import * as persistence from './persistence.js';
import type { StoredPlyEval } from './persistence-game-analysis.js';
import { UciEnginePool } from './uci-engine-harness.js';

/** Visits per position, on the finetuned 9x9 net (kata9x9-b18c384nbt). Against
 *  a 1200-visit read of a 72-move game (Apple Silicon, Eigen build, 4 threads)
 *  it took 1.4 minutes and agreed on the best move 77% of the time with 2 of 72
 *  grades wrong; the b10 net at 100 visits took 1.1 minutes for 59% and 7. */
export const GO_ANALYSIS_VISITS = 25;
/** Search and NN threads; the engine id records the cap. */
export const GO_ANALYSIS_THREADS = 4;
export const GO_ANALYSIS_ENGINE_VERSION = 3;
// Persistence key is (room, engine, depth): the net and every search dial are in
// the engine id, depth is a nominal 0. Bump the version when the config, the
// query or the row mapping changes.
export const GO_ANALYSIS_DEPTH = 0;
/** Owner watchdog for one whole game, independent of the visit budget. */
export const GO_ANALYSIS_TIMEOUT_MS = 10 * 60_000;
/** Visits the line pass may spend on one game, worst moves first. Over five
 *  finished games (44 to 106 moves, same machine and build, other work running
 *  beside it) the lines at judged moves went from 5 moves on average to 11 (8
 *  in the game with 39 judged moves, which shares the budget thinnest), no
 *  grade changed, and the pass added 38 to 59 seconds to a sweep of 59 to 216. */
export const GO_LINE_BUDGET = 800;
/** Most visits for a second search of the position a mistake or a blunder was
 *  played from. A game with many of them shares the budget out, and below twice
 *  the sweep's visits the second search is skipped. */
export const GO_LINE_SEARCH_VISITS = 100;
/** Visits for each search that carries a line on from its last move. */
export const GO_LINE_EXTEND_VISITS = 25;
/** A line is carried on until it has this many moves; none is stored longer
 *  than GO_LINE_MAX_MOVES. */
export const GO_LINE_AIM_MOVES = 10;
export const GO_LINE_MAX_MOVES = 12;
/** No line search starts later than this after the line pass began. */
export const GO_LINE_TIMEOUT_MS = 90_000;

export type GoAnalysisRow = StoredPlyEval & { scoreLead: number };
export type GoGameAnalysis = { engineId: string; depth: number; plies: GoAnalysisRow[] };
export type GoAnalysisInputs = {
  size: GoBoardSize;
  komi: number;
  moves: readonly GoMoveRecord[];
};
export type GoAnalysisCache = GameAnalysisCacheOps<StoredPlyEval[]>;

export type GoAnalysisProcess = Pick<ChildProcess, 'pid' | 'kill' | 'once'> & {
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
};
export type GoAnalysisOptions = {
  config?: GoKatagoConfig | null;
  visits?: number;
  /** Visits for the line pass; 0 skips it. */
  lineBudget?: number;
  timeoutMs?: number;
  progress?: AnalysisProgressStore<StoredPlyEval>;
  /** Process double for tests; no native binary is needed. */
  spawnProcess?: (binary: string, args: string[]) => GoAnalysisProcess;
};

const analysisPool = new UciEnginePool({
  name: 'katago-go-analysis',
  maxProcessesEnvVar: 'KATAGO_ANALYSIS_MAX_PROCESSES',
  queueTimeoutEnvVar: 'KATAGO_ANALYSIS_QUEUE_TIMEOUT_MS',
  defaultMaxProcesses: 1,
  defaultQueueTimeoutMs: 30_000,
  queueTimeoutMessage: 'KataGo analysis pool timed out',
});

// One analysis thread, four search threads and four NN threads: at most four
// busy cores. nnRandomize off and forDeterministicTesting fix the symmetry and
// the noise; with several search threads a re-read can still differ slightly.
export const GO_ANALYSIS_CONFIG_LINES = [
  'logToStderr = false',
  'logSearchInfo = false',
  'reportAnalysisWinratesAs = BLACK',
  'numAnalysisThreads = 1',
  `numSearchThreadsPerAnalysisThread = ${GO_ANALYSIS_THREADS}`,
  `numEigenThreadsPerModel = ${GO_ANALYSIS_THREADS}`,
  'nnMaxBatchSize = 8',
  'nnCacheSizePowerOfTwo = 18',
  'nnMutexPoolSizePowerOfTwo = 14',
  'nnRandomize = false',
  'forDeterministicTesting = true',
] as const;

/** The analysis net: the review net when configured, else the bot's large net,
 *  else its small one. */
export function goAnalysisNet(config: GoKatagoConfig): string | null {
  return config.analysisNet ?? config.nets.large ?? config.nets.small ?? null;
}

/** Engine id for a net and visit budget; starts with GO_ANALYSIS_ENGINE_PREFIX,
 *  which the web reads to grade moves in points. */
export function goAnalysisEngineId(netPath: string, visits = GO_ANALYSIS_VISITS): string {
  const net = basename(netPath).replace(/\.(bin|txt)\.gz$|\.gz$/, '');
  return `${GO_ANALYSIS_ENGINE_PREFIX}-analysis@${GO_ANALYSIS_ENGINE_VERSION}+${net}+v${visits}+lines${GO_LINE_BUDGET}+threads${GO_ANALYSIS_THREADS}`;
}

/** The ids a read may serve for a net, the current one first. A game analysed
 *  before the line pass (@2, 2026-12-09 to 2026-12-29) keeps that analysis under
 *  its own id: the grades are the same sweep's, only the lines are shorter. */
export function goAnalysisStoredIds(netPath: string): string[] {
  const net = basename(netPath).replace(/\.(bin|txt)\.gz$|\.gz$/, '');
  return [
    goAnalysisEngineId(netPath),
    `${GO_ANALYSIS_ENGINE_PREFIX}-analysis@2+${net}+v25+threads4`,
  ];
}

/** The engine id this server would write, or null without KataGo. */
export function currentGoAnalysisEngineId(
  config: GoKatagoConfig | null = resolveGoKatagoConfig(),
): string | null {
  const net = config ? goAnalysisNet(config) : null;
  return net ? goAnalysisEngineId(net) : null;
}

let configFile: string | null = null;
function analysisConfigFile(): string {
  if (configFile) return configFile;
  const dir = join(tmpdir(), 'mistboard-katago-go-analysis');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `analysis-v${GO_ANALYSIS_ENGINE_VERSION}.cfg`);
  writeFileSync(file, `${GO_ANALYSIS_CONFIG_LINES.join('\n')}\n`);
  configFile = file;
  return file;
}

type KatagoReply = {
  id?: string;
  error?: string;
  warning?: string;
  field?: string;
  turnNumber?: number;
  rootInfo?: { winrate?: number; scoreLead?: number };
  moveInfos?: { move: string; order: number; pv?: string[] }[];
};

function katagoMove(text: string): string {
  return text.toLowerCase() === 'pass' ? 'pass' : text.toUpperCase();
}

/** One KataGo reply line as the stored row, or null when it carries no read. */
export function goAnalysisRow(reply: KatagoReply): GoAnalysisRow | null {
  const ply = reply.turnNumber;
  const winrate = reply.rootInfo?.winrate;
  const lead = reply.rootInfo?.scoreLead;
  if (!Number.isInteger(ply) || typeof winrate !== 'number' || typeof lead !== 'number')
    return null;
  const top = [...(reply.moveInfos ?? [])].sort((a, b) => a.order - b.order)[0];
  const pv = (top?.pv ?? []).slice(0, GO_LINE_MAX_MOVES).map(katagoMove);
  return {
    ply: ply as number,
    cp: goWinrateToCp(winrate),
    mate: null,
    best: top ? katagoMove(top.move) : null,
    ...(pv.length ? { pv } : {}),
    scoreLead: Math.round(lead * 100) / 100,
  };
}

/** Analyse every position of a finished Go game: row `ply` is the position
 *  after `ply` moves, first-seat (Black) POV, as every variant stores it. */
export async function analyzeGoPostgame(
  inputs: GoAnalysisInputs,
  options: GoAnalysisOptions = {},
): Promise<GoGameAnalysis> {
  // Validate the whole record before taking a pool slot or starting KataGo.
  const replayed = replayGoMoves(
    createGoState({ size: inputs.size, komi: inputs.komi }),
    inputs.moves,
  );
  if (!replayed.ok) throw new Error(`Illegal Go analysis move at ply ${replayed.ply}`);
  const config = options.config === undefined ? resolveGoKatagoConfig() : options.config;
  const net = config ? goAnalysisNet(config) : null;
  if (!config || !net) throw new Error('go_analysis_unconfigured');
  const visits = options.visits ?? GO_ANALYSIS_VISITS;
  const engineId = goAnalysisEngineId(net, visits);
  const total = inputs.moves.length + 1;

  const resumed = options.progress ? await options.progress.load() : null;
  const rows: StoredPlyEval[] = resumed ? resumed.items.slice(0, total) : [];
  const release = await analysisPool.acquire();
  try {
    await runKatago(config.binary, net, inputs, rows, total, visits, options);
  } finally {
    release();
  }
  const plies = rows as GoAnalysisRow[];
  if (isVacuousAnalysis(plies)) throw new VacuousAnalysisError('go');
  return { engineId, depth: GO_ANALYSIS_DEPTH, plies };
}

type KatagoQuery = {
  id: string;
  moves: [string, string][];
  analyzeTurns: number[];
  maxVisits: number;
};

/** One KataGo analysis process, asked one query at a time. The watchdog covers
 *  its whole life; any failure kills it and fails the query in hand and every
 *  later one. */
class KatagoSession {
  private readonly child: GoAnalysisProcess;
  private readonly timer: NodeJS.Timeout;
  private readonly reader: ReturnType<typeof createInterface>;
  private exited = false;
  private closed = false;
  private failure: Error | null = null;
  private current: {
    id: string;
    onReply: (reply: KatagoReply) => boolean;
    done: () => void;
    fail: (error: Error) => void;
  } | null = null;

  constructor(
    binary: string,
    net: string,
    private readonly inputs: GoAnalysisInputs,
    options: GoAnalysisOptions,
  ) {
    const args = ['analysis', '-model', net, '-config', analysisConfigFile()];
    this.child =
      options.spawnProcess?.(binary, args) ??
      (spawn(binary, args, { stdio: ['pipe', 'pipe', 'ignore'] }) as unknown as GoAnalysisProcess);
    // Lowest priority: the live bot's KataGo processes take the cores first.
    try {
      if (this.child.pid) setPriority(this.child.pid, 19);
    } catch {
      // Not fatal: the thread caps still bound the cost.
    }
    this.timer = setTimeout(
      () => this.fail(new Error('KataGo analysis timed out')),
      options.timeoutMs ?? GO_ANALYSIS_TIMEOUT_MS,
    );
    this.timer.unref?.();
    this.reader = createInterface({ input: this.child.stdout });
    this.reader.on('line', (line) => this.onLine(line));
    this.child.once('error', (error) =>
      this.fail(error instanceof Error ? error : new Error(String(error))),
    );
    this.child.once('exit', (code, signal) => {
      this.exited = true;
      this.fail(new Error(`KataGo analysis exited: ${code ?? signal}`));
    });
  }

  /** Send a query; `onReply` gets each reply to it and returns true on the last. */
  ask(query: KatagoQuery, onReply: (reply: KatagoReply) => boolean): Promise<void> {
    return new Promise((done, fail) => {
      if (this.failure) {
        fail(this.failure);
        return;
      }
      this.current = { id: query.id, onReply, done, fail };
      this.child.stdin.write(
        `${JSON.stringify({
          rules: 'chinese-ogs',
          komi: this.inputs.komi,
          boardXSize: this.inputs.size,
          boardYSize: this.inputs.size,
          ...query,
        })}\n`,
      );
    });
  }

  /** Done with the process: it exits when its input ends. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.reader.close();
    if (!this.failure) this.child.stdin.end();
  }

  private onLine(line: string): void {
    if (this.closed || this.failure || !line.trim()) return;
    let reply: KatagoReply;
    try {
      reply = JSON.parse(line) as KatagoReply;
    } catch {
      this.fail(new Error('KataGo analysis printed a line that is not JSON'));
      return;
    }
    if (reply.error) {
      this.fail(new Error(`KataGo analysis error: ${reply.error}`));
      return;
    }
    const current = this.current;
    if (reply.warning || !current || reply.id !== current.id) return;
    if (!current.onReply(reply)) return;
    this.current = null;
    current.done();
  }

  private fail(error: Error): void {
    if (this.closed || this.failure) return;
    this.failure = error;
    clearTimeout(this.timer);
    this.reader.close();
    if (!this.exited) this.child.kill('SIGKILL');
    const current = this.current;
    this.current = null;
    current?.fail(error);
  }
}

async function runKatago(
  binary: string,
  net: string,
  inputs: GoAnalysisInputs,
  rows: StoredPlyEval[],
  total: number,
  visits: number,
  options: GoAnalysisOptions,
): Promise<void> {
  const lineBudget = options.lineBudget ?? GO_LINE_BUDGET;
  // A resumed game can have every read already and nothing left to look into.
  if (rows.length === total && (lineBudget <= 0 || judgedPositions(inputs, rows).length === 0)) {
    return;
  }
  const session = new KatagoSession(binary, net, inputs, options);
  try {
    if (rows.length < total) await sweepGame(session, inputs, rows, total, visits, options);
    if (lineBudget <= 0) return;
    try {
      await deepenLines(session, inputs, rows, visits, lineBudget);
    } catch (error) {
      // The sweep is a whole analysis: a line search that failed costs the
      // longer lines it had not reached, never the grades.
      console.warn(
        `[go-analysis] line pass stopped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } finally {
    session.close();
  }
}

function recordMoves(inputs: GoAnalysisInputs): [string, string][] {
  return inputs.moves.map((move) => [
    move.color === 'black' ? 'B' : 'W',
    formatGoMove(move, inputs.size),
  ]);
}

/** Read every position after the last checkpointed one, in one query. */
async function sweepGame(
  session: KatagoSession,
  inputs: GoAnalysisInputs,
  rows: StoredPlyEval[],
  total: number,
  visits: number,
  options: GoAnalysisOptions,
): Promise<void> {
  const pending = new Map<number, GoAnalysisRow>();
  let saving = Promise.resolve();
  await session.ask(
    {
      id: 'mistboard-go-review',
      moves: recordMoves(inputs),
      analyzeTurns: Array.from({ length: total - rows.length }, (_, i) => rows.length + i),
      maxVisits: visits,
    },
    (reply) => {
      const row = goAnalysisRow(reply);
      if (!row || row.ply < rows.length || row.ply >= total) return false;
      pending.set(row.ply, row);
      // Keep the rows contiguous: a checkpoint is a prefix the next run resumes after.
      let grew = false;
      for (let next = pending.get(rows.length); next; next = pending.get(rows.length)) {
        pending.delete(next.ply);
        rows.push(next);
        grew = true;
      }
      if (grew && options.progress) {
        const snapshot = { nextIndex: rows.length, items: [...rows] };
        saving = saving.then(() => options.progress?.save(snapshot));
      }
      return rows.length === total;
    },
  );
  await saving;
}

type JudgedPosition = {
  /** The position a judged move was played from: its index in the rows. */
  ply: number;
  played: string;
  serious: boolean;
};

const JUDGMENT_ORDER = { blunder: 0, mistake: 1, inaccuracy: 2 } as const;

/** The positions a judged move was played from, worst grade first and in game
 *  order within a grade. A move that is the sweep's own best move is never
 *  judged (computeGameAnalysis in the web), so its position is left alone. */
function judgedPositions(
  inputs: GoAnalysisInputs,
  rows: readonly StoredPlyEval[],
): JudgedPosition[] {
  const judged: (JudgedPosition & { order: number })[] = [];
  inputs.moves.forEach((move, ply) => {
    const before = rows[ply];
    const after = rows[ply + 1];
    if (!before?.best || !after) return;
    const played = katagoMove(formatGoMove(move, inputs.size));
    if (played === before.best) return;
    const judgment = goReadJudgment(before, after, move.color === 'black');
    if (!judgment) return;
    judged.push({
      ply,
      played,
      serious: judgment !== 'inaccuracy',
      order: JUDGMENT_ORDER[judgment],
    });
  });
  return judged.sort((a, b) => a.order - b.order || a.ply - b.ply);
}

/**
 * Longer lines where a reader studies them. At the sweep's visits a line is 2 to
 * 6 moves, and more visits alone lengthen it slowly (100 gave 5 to 7 moves and
 * 400 gave 7 to 9 on the same three mistakes), so most of the length comes from
 * searching on from the line's last position.
 *
 * A mistake's or a blunder's position is searched again first, for a better best
 * move than the sweep's. That move and its line replace the stored ones
 * together, unless the second search prefers the move that was played: the sweep
 * graded it a mistake, and naming it as the better move would take the grade
 * back, so the sweep's own move and line stay. An inaccuracy keeps the sweep's
 * move and only has its line carried on, with what is left of the budget.
 */
async function deepenLines(
  session: KatagoSession,
  inputs: GoAnalysisInputs,
  rows: StoredPlyEval[],
  sweepVisits: number,
  lineBudget: number,
): Promise<void> {
  const judged = judgedPositions(inputs, rows);
  if (judged.length === 0) return;
  const record = recordMoves(inputs);
  const deadline = Date.now() + GO_LINE_TIMEOUT_MS;
  const serious = judged.filter((entry) => entry.serious).length;
  // Each line's share, less two searches to carry it on.
  const share = Math.floor(lineBudget / Math.max(1, serious)) - 2 * GO_LINE_EXTEND_VISITS;
  const searchVisits = Math.min(GO_LINE_SEARCH_VISITS, share);
  let left = lineBudget;
  let asked = 0;
  const hasBudget = () => left > 0 && Date.now() < deadline;
  const search = async (
    moves: [string, string][],
    maxVisits: number,
  ): Promise<GoAnalysisRow | null> => {
    left -= maxVisits;
    asked += 1;
    let row: GoAnalysisRow | null = null;
    await session.ask(
      { id: `mistboard-go-line-${asked}`, moves, analyzeTurns: [moves.length], maxVisits },
      (reply) => {
        row = goAnalysisRow(reply);
        return true;
      },
    );
    return row;
  };
  for (const [index, { ply, played, serious: again }] of judged.entries()) {
    if (!hasBudget()) return;
    const row = rows[ply]!;
    const before = record.slice(0, ply);
    let best = row.best!;
    let line = row.pv?.length ? row.pv : [best];
    if (again && searchVisits >= 2 * sweepVisits) {
      const deeper = await search(before, searchVisits);
      if (deeper?.best && deeper.best !== played && deeper.pv?.length) {
        best = deeper.best;
        line = deeper.pv;
      }
    }
    const mover = inputs.moves[ply]!.color;
    while (line.length < GO_LINE_AIM_MOVES && !line.includes('pass') && hasBudget()) {
      const lineMoves: [string, string][] = line.map((move, i) => [
        (mover === 'black') === (i % 2 === 0) ? 'B' : 'W',
        move,
      ]);
      const next = await search([...before, ...lineMoves], GO_LINE_EXTEND_VISITS);
      if (!next?.pv?.length) break;
      line = [...line, ...next.pv].slice(0, GO_LINE_MAX_MOVES);
    }
    rows[ply] = { ...row, best, pv: line };
    reportAnalysisJobProgress({
      completed: rows.length + index + 1,
      total: rows.length + judged.length,
    });
  }
}

const liveCache: GoAnalysisCache = {
  get: (roomId, engineId, depth) => persistence.getGameAnalysis(roomId, engineId, depth),
  save: (roomId, engineId, depth, plies) =>
    persistence.saveGameAnalysis(roomId, engineId, depth, plies),
};

/** Cached analysis for a finished Go room, computed once on request
 *  (computeIfMissing). Null without KataGo or on a cache-only miss. */
export async function resolveGoAnalysis(
  roomId: string,
  inputs: GoAnalysisInputs,
  cache: GoAnalysisCache = liveCache,
  analyze?: typeof analyzeGoPostgame,
  computeIfMissing = true,
  config: GoKatagoConfig | null = resolveGoKatagoConfig(),
): Promise<GoGameAnalysis | null> {
  const engineId = currentGoAnalysisEngineId(config);
  const net = config ? goAnalysisNet(config) : null;
  if (!engineId || !net) return null;
  const depth = GO_ANALYSIS_DEPTH;
  // An analysis stored under an earlier id is served as it is, never recomputed.
  for (const storedId of goAnalysisStoredIds(net)) {
    const stored = await cache.get(roomId, storedId, depth);
    if (stored) return { engineId: storedId, depth, plies: stored as GoAnalysisRow[] };
  }
  const progress = analyze
    ? null
    : liveAnalysisProgressStore<StoredPlyEval>(roomId, engineId, depth);
  const plies = await resolveCachedComputation({
    roomId,
    engineId,
    depth,
    cache,
    computeIfMissing,
    compute: async () => {
      try {
        return (
          await (analyze ?? analyzeGoPostgame)(inputs, {
            config,
            progress: progress ?? undefined,
          })
        ).plies;
      } catch (error) {
        if (error instanceof VacuousAnalysisError) await progress?.clear();
        throw error;
      }
    },
    validate: (series) => {
      if (isVacuousAnalysis(series)) throw new VacuousAnalysisError('go');
    },
    afterSave: progress ? () => progress.clear() : undefined,
  });
  return plies ? { engineId, depth, plies: plies as GoAnalysisRow[] } : null;
}
