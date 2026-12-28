// A browser engine's worker can die long after it started: a wasm trap in a
// search thread reaches the page only as an `error` event on the Worker, and
// the promise the panel waits on never settles. This guard turns that event
// into a rejection, once per worker, and allows one restart. A second death is
// final: `dead` stays set and nothing is started again.

import type { EngineResourceState } from './ceval-types.js';

/** What an engine restarts on after a crash: the least memory and threads. */
export const RESTART_RESOURCES: Required<EngineResourceState> = { threads: 1, hashMb: 16 };

export class EngineCrashError extends Error {
  override name = 'EngineCrashError';
}

export class EngineWorkerGuard {
  private worker: Worker | null = null;
  private crashes = 0;
  private lastCrash: Error | null = null;
  private listeners = new Set<(error: Error) => void>();

  constructor(
    /** Names the engine in the error, which the panel reports as its source. */
    private readonly source: string,
    /** The worker is gone: drop everything that belonged to it. */
    private readonly onCrash: () => void,
  ) {}

  /** The crash that ended the engine for good, after its one restart. */
  get dead(): Error | null {
    return this.crashes > 1 ? this.lastCrash : null;
  }

  watch(worker: Worker): void {
    this.worker = worker;
    const died = (event: Event, detail: string) => {
      // Every search thread reports the same trap, so a dead worker can still
      // have events queued. The first one stays visible to error tracking.
      if (this.worker !== worker) event.preventDefault();
      else this.crash(detail);
    };
    worker.onerror = (event) => died(event, event.message || 'worker failed');
    worker.onmessageerror = (event) => died(event, 'unreadable message');
  }

  /** Tear the worker down and reject everything waiting on it. */
  crash(detail: string): void {
    if (!this.worker) return;
    const error = new EngineCrashError(`${this.source}: worker error: ${detail}`);
    this.crashes += 1;
    this.lastCrash = error;
    this.worker.terminate();
    this.worker = null;
    this.onCrash();
    const waiting = [...this.listeners];
    this.listeners.clear();
    for (const reject of waiting) reject(error);
  }

  /** `promise`, or a rejection when the worker dies first. */
  untilCrash<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.listeners.add(reject);
      promise.then(resolve, reject).finally(() => this.listeners.delete(reject));
    });
  }

  /** Start the engine, once more if the first worker dies on the way up. */
  async start(spawn: () => Promise<void>): Promise<void> {
    if (this.dead) throw this.dead;
    try {
      await spawn();
    } catch (error) {
      if (!(error instanceof EngineCrashError) || this.dead) throw error;
      await spawn();
    }
  }

  /** Run a search, and run it again on the restarted engine if the worker dies
   *  under it. `current` says whether anyone still wants the answer. */
  async resume<T>(search: () => Promise<T>, current: () => boolean, stale: T): Promise<T> {
    for (;;) {
      try {
        return await search();
      } catch (error) {
        if (!(error instanceof EngineCrashError)) throw error;
        if (!current()) return stale;
        if (this.dead) throw error;
      }
    }
  }

  /** Let go of the worker without calling it a crash. */
  release(): void {
    this.worker?.terminate();
    this.worker = null;
    this.listeners.clear();
  }
}
