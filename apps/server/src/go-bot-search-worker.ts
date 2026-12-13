/** One shared search thread for the Go bot, so a search never blocks the event loop. */
import { Worker } from 'node:worker_threads';
import type { GoBotDecision, GoBotLevel, GoState } from '@mistboard/game';

// Plain JS deliberately imports the built game package, in both tsx dev and
// production (the xiangqi mahjong worker's pattern). GoState's history Map
// survives the structured clone.
const SEARCH_SOURCE = `
const { parentPort } = require('node:worker_threads');
import(${JSON.stringify(import.meta.resolve('@mistboard/game'))}).then(({ chooseGoMove }) => {
  parentPort.on('message', ({ id, state, options }) => {
    try {
      parentPort.postMessage({ id, decision: chooseGoMove(state, options) });
    } catch {
      parentPort.postMessage({ id, failed: true });
    }
  });
});
`;
const MAX_PENDING = 64;
const DEADLINE_MS = 10_000;

export type GoSearchOptions = {
  level: GoBotLevel;
  seed: number;
  /** The search's own time: KataGo's maxTime is SEARCH_TIME_SHARE of it. */
  timeMs?: number;
  /** KataGo only: the hard deadline for the whole move, a retry included.
   * Defaults to timeMs. The TypeScript search ignores it. */
  limitMs?: number;
};

type Pending = {
  resolve(decision: GoBotDecision): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

export class GoBotSearchWorker {
  private worker: Worker | null = null;
  private nextId = 0;
  private pending = new Map<number, Pending>();

  search(state: GoState, options: GoSearchOptions): Promise<GoBotDecision> {
    if (this.pending.size >= MAX_PENDING) {
      return Promise.reject(new Error('Go search queue full'));
    }
    const worker = this.worker ?? this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail(worker, new Error('Go search deadline')),
        DEADLINE_MS,
      );
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      worker.ref();
      try {
        worker.postMessage({ id, state, options });
      } catch {
        this.fail(worker, new Error('Go search request failed'));
      }
    });
  }

  close(): void {
    if (this.worker) this.fail(this.worker, new Error('Go search stopped'));
  }

  private start(): Worker {
    const worker = new Worker(SEARCH_SOURCE, { eval: true });
    this.worker = worker;
    worker.on('message', (message: { id: number; decision?: GoBotDecision; failed?: boolean }) => {
      const job = this.pending.get(message.id);
      if (!job) return;
      this.pending.delete(message.id);
      clearTimeout(job.timer);
      if (message.failed || !message.decision) job.reject(new Error('Go search failed'));
      else job.resolve(message.decision);
      if (this.pending.size === 0) worker.unref();
    });
    worker.on('error', () => this.fail(worker, new Error('Go search worker failed')));
    worker.on('exit', () => this.fail(worker, new Error('Go search worker exited')));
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

export const goBotSearchWorker = new GoBotSearchWorker();
