// The Go analysis engine for the review panel: MistyGo, the site's own Monte
// Carlo tree search (`chooseGoMove`), in a Web Worker, so the page stays
// responsive while it searches. The worker is
// inlined as a blob, which needs no engine asset route or cross-origin header
// of its own. KataGo answers first where the browser runs it (katago-ceval.ts);
// this is the fallback for every other browser and position.

import type { CevalHandle, CevalRequest, CevalUpdate } from './ceval-types.js';
import type { GoWorkerMessage, GoWorkerRequest } from './go-ceval.worker.js';
import { GO_CEVAL_WIN_K, goCevalLadder, goCevalPlan } from './go-ceval-core.js';

export const GO_ENGINE_NAME = 'MistyGo';

/** The slice of a Worker this handle drives, so a test can stand in for one. */
export type GoCevalWorker = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

async function defaultWorker(): Promise<GoCevalWorker> {
  const { default: EngineWorker } = await import('./go-ceval.worker.ts?worker&inline');
  return new EngineWorker();
}

/** One worker per handle. A new position while a search runs, a stop or a
 *  dispose terminates it (the search is synchronous inside the worker, so
 *  nothing else stops it) and the next evaluate starts a fresh worker. */
export class GoCeval implements CevalHandle {
  readonly variant = 'go';
  readonly maxMultiPv = 1;
  /** The eval bar reads the linear win-rate score on its own curve, not the
   *  chess default. */
  readonly winK = GO_CEVAL_WIN_K;
  private worker: GoCevalWorker | null = null;
  private starting: Promise<GoCevalWorker> | null = null;
  private generation = 0;
  private rejectSearch: ((error: Error) => void) | null = null;

  constructor(
    private readonly createWorker: () => GoCevalWorker | Promise<GoCevalWorker> = defaultWorker,
  ) {}

  async preload(): Promise<void> {
    await this.ensureWorker();
  }

  private ensureWorker(): Promise<GoCevalWorker> {
    if (this.worker) return Promise.resolve(this.worker);
    if (!this.starting) {
      const generation = this.generation;
      const starting = Promise.resolve(this.createWorker()).then((worker) => {
        if (generation !== this.generation) {
          worker.terminate();
          throw new DOMException('Go engine stopped', 'AbortError');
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
    const plan = goCevalPlan(req);
    const onUpdate = req.onUpdate;
    const message: GoWorkerRequest = {
      type: 'analyse',
      id: generation,
      movesUci: [...req.movesUci],
      ...(plan ? { plan } : { ladder: goCevalLadder(req) }),
      ...(req.initialFen ? { initialFen: req.initialFen } : {}),
    };
    return new Promise<CevalUpdate>((resolve, reject) => {
      this.rejectSearch = reject;
      this.ensureWorker()
        .then((worker) => {
          if (generation !== this.generation) return;
          worker.onmessage = ({ data }: MessageEvent<GoWorkerMessage>) => {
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
