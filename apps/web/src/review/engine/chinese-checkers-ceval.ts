// The Chinese checkers analysis engine for the review panel (#1232):
// MistyChineseCheckers, the variant's own alpha-beta search (`chineseCheckersEngines.evaluate`, the same
// code the bot plays with, noise off) in a Web Worker, so the page stays
// responsive while it searches. The worker is inlined as a blob, which needs
// no engine asset route or cross-origin header of its own.

import { CHINESE_CHECKERS_WIN_PCT_K } from '@mistboard/game';
import type { CevalHandle, CevalRequest, CevalUpdate } from './ceval-types.js';
import type {
  ChineseCheckersWorkerMessage,
  ChineseCheckersWorkerRequest,
} from './chinese-checkers-ceval.worker.js';
import {
  chineseCheckersCevalLadder,
  chineseCheckersCevalPlan,
} from './chinese-checkers-ceval-core.js';

export const CHINESE_CHECKERS_ENGINE_NAME = 'MistyChineseCheckers';

/** The slice of a Worker this handle drives, so a test can stand in for one. */
export type ChineseCheckersCevalWorker = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

async function defaultWorker(): Promise<ChineseCheckersCevalWorker> {
  const { default: EngineWorker } = await import(
    './chinese-checkers-ceval.worker.ts?worker&inline'
  );
  return new EngineWorker();
}

/** One worker per handle. A new position while a search runs, a stop or a
 *  dispose terminates it (the search is synchronous inside the worker, so
 *  nothing else stops it) and the next evaluate starts a fresh worker. */
export class ChineseCheckersCeval implements CevalHandle {
  readonly variant = 'chinesecheckers';
  readonly maxMultiPv = 1;
  /** The eval bar reads the score on this game's own win curve, as the stored
   *  analysis does, not the chess default. */
  readonly winK = CHINESE_CHECKERS_WIN_PCT_K;
  private worker: ChineseCheckersCevalWorker | null = null;
  private starting: Promise<ChineseCheckersCevalWorker> | null = null;
  private generation = 0;
  private rejectSearch: ((error: Error) => void) | null = null;

  constructor(
    private readonly createWorker: () =>
      | ChineseCheckersCevalWorker
      | Promise<ChineseCheckersCevalWorker> = defaultWorker,
  ) {}

  async preload(): Promise<void> {
    await this.ensureWorker();
  }

  private ensureWorker(): Promise<ChineseCheckersCevalWorker> {
    if (this.worker) return Promise.resolve(this.worker);
    if (!this.starting) {
      const generation = this.generation;
      const starting = Promise.resolve(this.createWorker()).then((worker) => {
        if (generation !== this.generation) {
          worker.terminate();
          throw new DOMException('Chinese checkers engine stopped', 'AbortError');
        }
        this.worker = worker;
        if (this.starting === starting) this.starting = null;
        return worker;
      });
      starting.catch(() => {
        if (this.starting === starting) this.starting = null;
      });
      this.starting = starting;
    }
    return this.starting;
  }

  async evaluate(req: CevalRequest): Promise<CevalUpdate> {
    // A search still running is cut off; an idle (preloaded) worker is reused.
    if (this.rejectSearch) this.stop();
    const generation = ++this.generation;
    const plan = chineseCheckersCevalPlan(req);
    const onUpdate = req.onUpdate;
    const message: ChineseCheckersWorkerRequest = {
      type: 'analyse',
      id: generation,
      movesUci: [...req.movesUci],
      ...(plan ? { plan } : { ladder: chineseCheckersCevalLadder(req) }),
      ...(req.initialFen ? { initialFen: req.initialFen } : {}),
    };
    return new Promise<CevalUpdate>((resolve, reject) => {
      this.rejectSearch = reject;
      this.ensureWorker()
        .then((worker) => {
          if (generation !== this.generation) return;
          worker.onmessage = ({ data }: MessageEvent<ChineseCheckersWorkerMessage>) => {
            if (generation !== this.generation || !data || data.id !== generation) return;
            if (data.type === 'error') {
              this.fail(new Error(data.error));
              return;
            }
            const update = data.update as CevalUpdate;
            onUpdate?.(update);
            if (data.type === 'done') {
              this.rejectSearch = null;
              resolve(update);
            }
          };
          worker.onerror = (event) => {
            if (generation === this.generation) this.fail(new Error(event.message));
          };
          worker.postMessage(message);
        })
        .catch((error: unknown) => {
          if (generation === this.generation)
            this.fail(error instanceof Error ? error : new Error(String(error)));
        });
    });
  }

  private fail(error: Error): void {
    const reject = this.rejectSearch;
    this.stop();
    reject?.(error);
  }

  /** Halt the search: the pending evaluate never resolves (the panel's contract). */
  stop(): void {
    ++this.generation;
    this.rejectSearch = null;
    this.starting = null;
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = null;
  }

  dispose(): void {
    this.stop();
  }
}
