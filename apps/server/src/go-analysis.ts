// Whole-game KataGo analysis of a finished Go room (#1231). One KataGo
// analysis process per game, queued behind the shared analysis job lane and a
// one-slot pool of its own, so at most one runs at a time. It reads every
// position in one query: one analysis thread with four search threads and four
// NN threads, so at most four busy cores, and the process runs at the lowest CPU
// priority so the bot's live moves (their own KataGo GTP processes,
// go-katago-engine.ts) always win the cores. Without KataGo configured there is
// no analysis: the route answers 503 and the review page still replays.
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
  goWinrateToCp,
  replayGoMoves,
} from '@mistboard/game';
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
export const GO_ANALYSIS_ENGINE_VERSION = 2;
// Persistence key is (room, engine, depth): the net and every search dial are in
// the engine id, depth is a nominal 0. Bump the version when the config, the
// query or the row mapping changes.
export const GO_ANALYSIS_DEPTH = 0;
/** Owner watchdog for one whole game, independent of the visit budget. */
export const GO_ANALYSIS_TIMEOUT_MS = 10 * 60_000;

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
  return `${GO_ANALYSIS_ENGINE_PREFIX}-analysis@${GO_ANALYSIS_ENGINE_VERSION}+${net}+v${visits}+threads${GO_ANALYSIS_THREADS}`;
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
  const pv = (top?.pv ?? []).slice(0, 12).map(katagoMove);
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
  if (rows.length < total) {
    const release = await analysisPool.acquire();
    try {
      await runKatago(config.binary, net, inputs, rows, total, visits, options);
    } finally {
      release();
    }
  }
  const plies = rows as GoAnalysisRow[];
  if (isVacuousAnalysis(plies)) throw new VacuousAnalysisError('go');
  return { engineId, depth: GO_ANALYSIS_DEPTH, plies };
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
  const args = ['analysis', '-model', net, '-config', analysisConfigFile()];
  const child =
    options.spawnProcess?.(binary, args) ??
    (spawn(binary, args, { stdio: ['pipe', 'pipe', 'ignore'] }) as unknown as GoAnalysisProcess);
  // Lowest priority: the live bot's KataGo processes take the cores first.
  try {
    if (child.pid) setPriority(child.pid, 19);
  } catch {
    // Not fatal: the thread caps still bound the cost.
  }
  const query = {
    id: 'mistboard-go-review',
    moves: inputs.moves.map((move) => [
      move.color === 'black' ? 'B' : 'W',
      formatGoMove(move, inputs.size),
    ]),
    rules: 'chinese-ogs',
    komi: inputs.komi,
    boardXSize: inputs.size,
    boardYSize: inputs.size,
    analyzeTurns: Array.from({ length: total - rows.length }, (_, i) => rows.length + i),
    maxVisits: visits,
  };
  const pending = new Map<number, GoAnalysisRow>();
  let exited = false;
  await new Promise<void>((done, fail) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reader.close();
      if (error) {
        if (!exited) child.kill('SIGKILL');
        fail(error);
        return;
      }
      child.stdin.end();
      done();
    };
    const timer = setTimeout(
      () => finish(new Error('KataGo analysis timed out')),
      options.timeoutMs ?? GO_ANALYSIS_TIMEOUT_MS,
    );
    timer.unref?.();
    const reader = createInterface({ input: child.stdout });
    let saving = Promise.resolve();
    reader.on('line', (line) => {
      if (settled || !line.trim()) return;
      let reply: KatagoReply;
      try {
        reply = JSON.parse(line) as KatagoReply;
      } catch {
        finish(new Error('KataGo analysis printed a line that is not JSON'));
        return;
      }
      if (reply.error) {
        finish(new Error(`KataGo analysis error: ${reply.error}`));
        return;
      }
      if (reply.warning || reply.id !== query.id) return;
      const row = goAnalysisRow(reply);
      if (!row || row.ply < rows.length || row.ply >= total) return;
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
      if (rows.length === total) void saving.then(() => finish(), finish);
    });
    child.once('error', (error) =>
      finish(error instanceof Error ? error : new Error(String(error))),
    );
    child.once('exit', (code, signal) => {
      exited = true;
      if (rows.length < total) finish(new Error(`KataGo analysis exited: ${code ?? signal}`));
    });
    child.stdin.write(`${JSON.stringify(query)}\n`);
  });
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
  if (!engineId) return null;
  const depth = GO_ANALYSIS_DEPTH;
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
