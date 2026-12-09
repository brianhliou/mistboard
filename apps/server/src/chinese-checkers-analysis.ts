// Whole-game Chinese checkers analysis (#1232): a score and best line for every
// position of a finished game, from the variant's own analysis engine at a fixed
// node budget, so the same game always analyses to the same series. The search
// is synchronous JS, so it runs on its own worker thread (one position per
// message, one sweep at a time through the shared job lane), never on the event
// loop and never on the thread that plays the live bot's moves. The score is
// the one the review panel shows (`analyseChineseCheckersForScore`, shared), put
// into Red's point of view.
import { Worker } from 'node:worker_threads';
import {
  analyseChineseCheckersForScore,
  applyChineseCheckersMove,
  type ChineseCheckersMove,
  type ChineseCheckersPositionAnalysis,
  type ChineseCheckersRules,
  type ChineseCheckersState,
  chineseCheckersEngines,
  createChineseCheckersGame,
  formatChineseCheckersMove,
} from '@mistboard/game';
import {
  type AnalysisProgressStore,
  type GameAnalysisCacheOps,
  liveAnalysisProgressStore,
  resolveCachedComputation,
} from './game-analysis-kernel.js';
import {
  isVacuousAnalysis,
  type SweepPlyEval,
  sweepPlyEvals,
  VacuousAnalysisError,
} from './game-analysis-sweep.js';
import * as persistence from './persistence.js';

/** Nodes per position: the review panel's default (standard) effort, so a
 *  stored score is what the panel reads at its default. On the progress
 *  evaluation (cc-analysis@3) a position takes about half a second on a
 *  laptop, so a 108-ply game about a minute and the 300-ply route cap about
 *  two and a half. */
export const CHINESE_CHECKERS_ANALYSIS_NODES = 400_000;
/** Bump when the scoring, the POV rule or the line format changes. 2: scores
 *  are tempo-neutral (chineseCheckersNeutralScore). 3: scored by the engine
 *  the bots play (cc-alphabeta-progress), on its own win curve; an older
 *  stored analysis misses the cache and is analysed again. */
export const CHINESE_CHECKERS_ANALYSIS_VERSION = 3;
const analysisEngine = chineseCheckersEngines.forAnalysis();
// The cache key carries the scoring version, the analysis engine and its
// version, and the budget: a change to any of them reads as a cache miss.
export const CHINESE_CHECKERS_ANALYSIS_ENGINE_ID = `cc-analysis@${CHINESE_CHECKERS_ANALYSIS_VERSION}+${analysisEngine.id}@${analysisEngine.version}+n${CHINESE_CHECKERS_ANALYSIS_NODES}`;
// The persistence key is (room, engine, depth); the budget lives in the id.
export const CHINESE_CHECKERS_ANALYSIS_DEPTH = 0;
/** A finished position's decisive score, as every other variant stores it. */
const DECISIVE_CP = 30_000;
/** One position at the budget takes well under a second; ten is a hung worker. */
const POSITION_DEADLINE_MS = 10_000;

export type ChineseCheckersAnalysisInputs = {
  rules: ChineseCheckersRules;
  moves: readonly ChineseCheckersMove[];
};

/** The analysis of one position from the side to move, or null when it is over. */
export type ChineseCheckersPositionEvaluate = (
  state: ChineseCheckersState,
  maxNodes: number,
) => Promise<ChineseCheckersPositionAnalysis | null>;

/** A side-to-move score in Red's point of view. Red moves first, so Red's
 *  point of view is the review's first-mover point of view. The side to move is
 *  read from the state, never from the ply's parity: a forced pass can hand a
 *  side two moves running. */
export function chineseCheckersRedPov(
  state: Pick<ChineseCheckersState, 'turn'>,
  score: { cp: number | null; mate: number | null },
): { cp: number | null; mate: number | null } {
  const sign = state.turn === 'red' ? 1 : -1;
  return {
    cp: score.cp === null ? null : score.cp * sign || 0,
    mate: score.mate === null ? null : score.mate * sign,
  };
}

/** Every position of the game, the start included: one more than the moves.
 *  Throws on a move the kernel refuses. */
export function chineseCheckersAnalysisStates(
  inputs: ChineseCheckersAnalysisInputs,
): ChineseCheckersState[] {
  let state = createChineseCheckersGame(inputs.rules);
  const states = [state];
  for (const move of inputs.moves) {
    const result = applyChineseCheckersMove(state, move);
    if (!result.ok) throw new Error(`chinese_checkers_analysis_illegal_move:${result.reason}`);
    state = result.state;
    states.push(state);
  }
  return states;
}

export async function analyzeChineseCheckersPostgame(
  inputs: ChineseCheckersAnalysisInputs,
  options: {
    progress?: AnalysisProgressStore<SweepPlyEval>;
    evaluate?: ChineseCheckersPositionEvaluate;
    maxNodes?: number;
  } = {},
): Promise<{ engineId: string; depth: number; plies: SweepPlyEval[] }> {
  const states = chineseCheckersAnalysisStates(inputs);
  const evaluate = options.evaluate ?? chineseCheckersAnalysisWorker.evaluate;
  const maxNodes = options.maxNodes ?? CHINESE_CHECKERS_ANALYSIS_NODES;
  const spec = inputs.rules;
  const tokens = inputs.moves.map((move) => formatChineseCheckersMove(move, spec));
  const plies = await sweepPlyEvals(
    tokens,
    async (prefix) => {
      const state = states[prefix.length]!;
      if (state.status.type === 'finished') {
        const { winner } = state.status;
        return {
          cp: winner === null ? 0 : winner === 'red' ? DECISIVE_CP : -DECISIVE_CP,
          mate: null,
          best: null,
        };
      }
      const analysis = await evaluate(state, maxNodes);
      if (!analysis) return { cp: null, mate: null, best: null };
      const pv = analysis.line.map((move) => formatChineseCheckersMove(move, spec));
      return {
        ...chineseCheckersRedPov(state, analysis),
        best: formatChineseCheckersMove(analysis.bestMove, spec),
        ...(pv.length > 0 ? { pv } : {}),
      };
    },
    CHINESE_CHECKERS_ANALYSIS_DEPTH,
    options.progress,
  );
  if (isVacuousAnalysis(plies)) throw new VacuousAnalysisError('chinese-checkers');
  return {
    engineId: CHINESE_CHECKERS_ANALYSIS_ENGINE_ID,
    depth: CHINESE_CHECKERS_ANALYSIS_DEPTH,
    plies,
  };
}

export type ChineseCheckersAnalysisCache = GameAnalysisCacheOps<SweepPlyEval[]>;

const liveCache: ChineseCheckersAnalysisCache = {
  get: persistence.getGameAnalysis,
  save: persistence.saveGameAnalysis,
};

/** The stored analysis of a finished game, computed on a miss when
 *  `computeIfMissing`; null on a miss otherwise. */
export async function resolveChineseCheckersAnalysis(
  roomId: string,
  inputs: ChineseCheckersAnalysisInputs,
  cache: ChineseCheckersAnalysisCache = liveCache,
  analyze?: typeof analyzeChineseCheckersPostgame,
  computeIfMissing = true,
): Promise<{ engineId: string; depth: number; plies: SweepPlyEval[] } | null> {
  const engineId = CHINESE_CHECKERS_ANALYSIS_ENGINE_ID;
  const depth = CHINESE_CHECKERS_ANALYSIS_DEPTH;
  // Checkpoints only for the live sweep: an injected test sweep keeps none.
  const progress = analyze
    ? null
    : liveAnalysisProgressStore<SweepPlyEval>(roomId, engineId, depth);
  const plies = await resolveCachedComputation({
    roomId,
    engineId,
    depth,
    cache,
    computeIfMissing,
    compute: async () => {
      try {
        return (
          await (analyze ?? analyzeChineseCheckersPostgame)(inputs, {
            progress: progress ?? undefined,
          })
        ).plies;
      } catch (error) {
        if (error instanceof VacuousAnalysisError) await progress?.clear();
        throw error;
      }
    },
    validate: (series) => {
      if (isVacuousAnalysis(series)) throw new VacuousAnalysisError('chinese-checkers');
    },
    afterSave: progress ? () => progress.clear() : undefined,
  });
  return plies ? { engineId, depth, plies } : null;
}

// Plain JS deliberately imports the built game package, in both tsx dev and
// production (the bot worker's pattern, chinese-checkers-bot-worker.ts).
const ANALYSIS_SOURCE = `
const { parentPort } = require('node:worker_threads');
import(${JSON.stringify(import.meta.resolve('@mistboard/game'))}).then(({ analyseChineseCheckersForScore }) => {
  parentPort.on('message', async ({ id, state, maxNodes }) => {
    try {
      parentPort.postMessage({ id, analysis: await analyseChineseCheckersForScore(state, maxNodes) });
    } catch {
      parentPort.postMessage({ id, failed: true });
    }
  });
});
`;

type Pending = {
  resolve(analysis: ChineseCheckersPositionAnalysis | null): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

/** The analysis thread. Its own, so a sweep never queues ahead of a live bot
 *  move; the sweep asks for one position at a time. Exported for tests. */
export class ChineseCheckersAnalysisWorker {
  private worker: Worker | null = null;
  private nextId = 0;
  private pending = new Map<number, Pending>();

  readonly evaluate: ChineseCheckersPositionEvaluate = (state, maxNodes) => {
    const worker = this.worker ?? this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(worker, new Error('Chinese checkers analysis deadline')),
        POSITION_DEADLINE_MS,
      );
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      worker.ref();
      try {
        worker.postMessage({ id, state, maxNodes });
      } catch {
        this.fail(worker, new Error('Chinese checkers analysis request failed'));
      }
    });
  };

  close(): void {
    if (this.worker) this.fail(this.worker, new Error('Chinese checkers analysis stopped'));
  }

  private start(): Worker {
    const worker = new Worker(ANALYSIS_SOURCE, { eval: true });
    this.worker = worker;
    worker.on(
      'message',
      (message: {
        id: number;
        analysis?: ChineseCheckersPositionAnalysis | null;
        failed?: boolean;
      }) => {
        const job = this.pending.get(message.id);
        if (!job) return;
        this.pending.delete(message.id);
        clearTimeout(job.timer);
        if (message.failed) job.reject(new Error('Chinese checkers analysis failed'));
        else job.resolve(message.analysis ?? null);
        if (this.pending.size === 0) worker.unref();
      },
    );
    worker.on('error', () =>
      this.fail(worker, new Error('Chinese checkers analysis worker failed')),
    );
    worker.on('exit', () =>
      this.fail(worker, new Error('Chinese checkers analysis worker exited')),
    );
    worker.unref();
    return worker;
  }

  private fail(worker: Worker, error: Error): void {
    if (this.worker !== worker) return;
    this.worker = null;
    for (const job of this.pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    this.pending.clear();
    void worker.terminate();
  }
}

export const chineseCheckersAnalysisWorker = new ChineseCheckersAnalysisWorker();

/** In-process evaluation, for tests and scripts that need no thread. */
export const evaluateChineseCheckersInProcess: ChineseCheckersPositionEvaluate =
  analyseChineseCheckersForScore;
