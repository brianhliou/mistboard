/** One shared search thread for the Chinese checkers bot (#1232), so a level 8
 *  search (about 0.7 s a move, up to its 2 s backstop) never blocks the event loop. The board is
 *  perfect information; the plain kernel state crosses the boundary. */
import { Worker } from 'node:worker_threads';
import type {
  ChineseCheckersEngineMoveInfo,
  ChineseCheckersMove,
  ChineseCheckersState,
} from '@mistboard/game';

// Plain JS deliberately imports the built game package, in both tsx dev and
// production (same pattern as xiangqi-mahjong-bot-search-worker.ts).
const SEARCH_SOURCE = `
const { parentPort } = require('node:worker_threads');
// Every level goes through the engine registry (chinese-checkers-engine-registry.ts),
// so the engine its table names for the level is the one that plays.
import(${JSON.stringify(import.meta.resolve('@mistboard/game'))}).then(({ chineseCheckersEngines }) => {
  parentPort.on('message', async ({ id, state, level, seed, timeMs }) => {
    try {
      const result = await chineseCheckersEngines.chooseMove(state, { level, seed, timeMs });
      parentPort.postMessage({ id, move: result ? result.move : null, info: result ? result.info : null });
    } catch {
      parentPort.postMessage({ id, failed: true });
    }
  });
});
`;
const MAX_PENDING = 64;
const DEADLINE_MS = 10_000;

export type ChineseCheckersSearchResult = {
  move: ChineseCheckersMove | null;
  info: Pick<
    ChineseCheckersEngineMoveInfo,
    'engineId' | 'engineVersion' | 'depth' | 'nodes' | 'score' | 'elapsedMs'
  > | null;
};

type Pending = {
  resolve(result: ChineseCheckersSearchResult): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

export class ChineseCheckersBotSearchWorker {
  private worker: Worker | null = null;
  private nextId = 0;
  private pending = new Map<number, Pending>();

  /** `timeMs` caps the search; left out, the level's own 2 s backstop does. */
  search(
    state: ChineseCheckersState,
    level: number,
    seed: number,
    timeMs?: number,
  ): Promise<ChineseCheckersSearchResult> {
    if (this.pending.size >= MAX_PENDING) {
      return Promise.reject(new Error('Chinese checkers search queue full'));
    }
    const worker = this.worker ?? this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(worker, new Error('Chinese checkers search deadline')),
        DEADLINE_MS,
      );
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      worker.ref();
      try {
        worker.postMessage({ id, state, level, seed, timeMs });
      } catch {
        this.fail(worker, new Error('Chinese checkers search request failed'));
      }
    });
  }

  close(): void {
    if (this.worker) this.fail(this.worker, new Error('Chinese checkers search stopped'));
  }

  private start(): Worker {
    const worker = new Worker(SEARCH_SOURCE, { eval: true });
    this.worker = worker;
    worker.on(
      'message',
      (message: {
        id: number;
        move?: ChineseCheckersMove | null;
        info?: ChineseCheckersSearchResult['info'];
        failed?: boolean;
      }) => {
        const job = this.pending.get(message.id);
        if (!job) return;
        this.pending.delete(message.id);
        clearTimeout(job.timer);
        if (message.failed) job.reject(new Error('Chinese checkers search failed'));
        else job.resolve({ move: message.move ?? null, info: message.info ?? null });
        if (this.pending.size === 0) worker.unref();
      },
    );
    worker.on('error', () => this.fail(worker, new Error('Chinese checkers search worker failed')));
    worker.on('exit', () => this.fail(worker, new Error('Chinese checkers search worker exited')));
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

export const chineseCheckersBotSearchWorker = new ChineseCheckersBotSearchWorker();
