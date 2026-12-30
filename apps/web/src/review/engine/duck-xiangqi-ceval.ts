// The Duck Xiangqi analysis engine for the review panel: MistyDuck, the
// variant's own alpha-beta search, vendored as wasm in
// public/engine/misty-duck-xiangqi/ and run in a Web Worker. Single-threaded, so
// it needs no cross-origin isolation. It plays on its hand evaluation; see
// DUCK_NET_URL.
//
// Unlike the FEN-per-position Misty engines (misty-ceval.ts) it takes the root
// position plus the turns played from it, because a position repeated three
// times is a draw, and it has a clock, so the panel's search time is the time it
// searches. A turn is spelled as the review tree's own key: `b3e3@h9`, or
// `e2e9` for a general capture, which places no duck.

import { MISTY_DUCK_HAND_EVAL_WIN_PCT_K, MISTY_DUCK_NET_WIN_PCT_K } from '@mistboard/game';
import type {
  CevalEngineLabel,
  CevalHandle,
  CevalLine,
  CevalRequest,
  CevalUpdate,
} from './ceval-types.js';
import { depthForEffort } from './ceval-types.js';

export const DUCK_ENGINE_NAME = 'MistyDuck';

const DUCK_ENGINE_BASE = '/engine/misty-duck-xiangqi/';
const DUCK_ENGINE_MODULE = 'duck_xiangqi_wasm';
/** Cache-busts the worker script, the JS glue and the wasm together: bump it on
 *  any change to the vendored files. */
const DUCK_ASSET_VERSION = '0.1.0-63b05967';

/** A net file for the engine to load at run time, or null for its hand
 *  evaluation. Null because no Duck Xiangqi net is published, and anything
 *  served to a browser can be downloaded. */
const DUCK_NET_URL: string | null = null;

/** One table for the life of the worker. Small enough for a phone tab, and a
 *  five-second search in the browser does not fill it. */
const DUCK_HASH_MB = 16;

/** The win curve of MistyDuck's centipawns: a score of `cp` is a win rate of
 *  1 / (1 + exp(-cp * k)). The hand evaluation's k was fitted to the results of
 *  its own games; a net is trained to a scale of its own, the one the server's
 *  analysis stores. */
export const DUCK_WIN_PCT_K = DUCK_NET_URL
  ? MISTY_DUCK_NET_WIN_PCT_K
  : MISTY_DUCK_HAND_EVAL_WIN_PCT_K;

/** The slice of a Worker this handle drives, so a test can stand in for one. */
export type DuckCevalWorker = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

type WorkerMessage =
  | { type: 'ready' }
  | { type: 'update' | 'result'; id: number; json: string }
  | { type: 'error'; id?: number; error: string };

function defaultWorker(): DuckCevalWorker {
  return new Worker(`${DUCK_ENGINE_BASE}worker.js?v=${DUCK_ASSET_VERSION}`, { type: 'module' });
}

/** The limits a request asks for: an explicit depth (within the search time, if
 *  one is given too), then no limit at all, then the search time, then the
 *  effort's depth. 0 is no limit. */
export function duckSearchLimits(req: Pick<CevalRequest, 'maxDepth' | 'effort' | 'searchMs'>): {
  movetimeMs: number;
  maxDepth: number;
} {
  const movetimeMs =
    req.searchMs !== undefined && Number.isFinite(req.searchMs) && req.searchMs > 0
      ? Math.round(req.searchMs)
      : 0;
  if (req.maxDepth !== undefined) return { movetimeMs, maxDepth: req.maxDepth };
  if (req.effort === 'infinite') return { movetimeMs: 0, maxDepth: 0 };
  if (movetimeMs > 0) return { movetimeMs, maxDepth: 0 };
  return { movetimeMs: 0, maxDepth: depthForEffort(req.effort) };
}

/** One engine report as a panel update. A finished game, and a search cut off
 *  before its first depth, have no score and so no line. */
export function parseDuckUpdate(json: string): CevalUpdate {
  const report = JSON.parse(json) as {
    depth: number;
    nodes: number;
    ms: number;
    cp: number | null;
    mate: number | null;
    pv: string[];
  };
  const scored = report.cp !== null || report.mate !== null;
  const lines: CevalLine[] =
    scored && report.pv.length > 0
      ? [
          {
            multipv: 1,
            depth: report.depth,
            scoreCp: report.cp,
            mate: report.mate,
            pvUci: report.pv,
          },
        ]
      : [];
  return {
    depth: report.depth,
    seldepth: report.depth,
    nodes: report.nodes,
    nps: report.ms > 0 ? Math.round((report.nodes * 1000) / report.ms) : 0,
    lines,
  };
}

/** One worker per handle. The search holds the worker's thread, so a new
 *  position while it runs, a stop or a dispose terminates it, and the next
 *  evaluate starts a fresh one (tens of milliseconds). An idle worker is kept,
 *  with its hash table. */
export class DuckXiangqiCeval implements CevalHandle {
  readonly variant = 'duckxiangqi';
  readonly maxMultiPv = 1;
  readonly winK = DUCK_WIN_PCT_K;
  readonly engineLabel: CevalEngineLabel = { kind: DUCK_NET_URL ? 'nnue' : 'classical' };
  private worker: DuckCevalWorker | null = null;
  private starting: Promise<DuckCevalWorker> | null = null;
  private generation = 0;
  private searching = false;

  constructor(private readonly createWorker: () => DuckCevalWorker = defaultWorker) {}

  async preload(): Promise<void> {
    await this.ready();
  }

  /** The worker with its engine loaded. */
  private ready(): Promise<DuckCevalWorker> {
    if (this.starting) return this.starting;
    const worker = this.createWorker();
    this.worker = worker;
    const starting = new Promise<DuckCevalWorker>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
        if (data.type === 'ready') resolve(worker);
        else if (data.type === 'error') reject(new Error(data.error));
      };
      worker.onerror = (event) => reject(new Error(event.message || 'worker failed to load'));
      const v = `?v=${DUCK_ASSET_VERSION}`;
      worker.postMessage({
        type: 'init',
        jsUrl: `${DUCK_ENGINE_BASE}${DUCK_ENGINE_MODULE}.js${v}`,
        wasmUrl: `${DUCK_ENGINE_BASE}${DUCK_ENGINE_MODULE}_bg.wasm${v}`,
        netUrl: DUCK_NET_URL,
        hashMb: DUCK_HASH_MB,
      });
    });
    // A failed load is not kept: the next evaluate tries again.
    starting.catch(() => {
      if (this.starting === starting) this.endWorker();
    });
    this.starting = starting;
    return starting;
  }

  async evaluate(req: CevalRequest): Promise<CevalUpdate> {
    if (this.searching) this.stop();
    const id = ++this.generation;
    const worker = await this.ready();
    // Superseded while the engine loaded: like a stopped search, never resolves.
    if (id !== this.generation) return new Promise<CevalUpdate>(() => {});
    this.searching = true;
    return new Promise<CevalUpdate>((resolve, reject) => {
      const fail = (error: Error): void => {
        this.endWorker();
        reject(error);
      };
      worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
        if (id !== this.generation || !('id' in data) || data.id !== id) return;
        if (data.type === 'error') {
          fail(new Error(data.error));
          return;
        }
        const update = parseDuckUpdate(data.json);
        if (data.type === 'update') {
          req.onUpdate?.(update);
          return;
        }
        this.searching = false;
        resolve(update);
      };
      worker.onerror = (event) => {
        if (id === this.generation) fail(new Error(event.message || 'worker failed'));
      };
      worker.postMessage({
        type: 'analyze',
        id,
        fen: req.initialFen ?? '',
        moves: req.movesUci.join(' '),
        ...duckSearchLimits(req),
      });
    });
  }

  /** Halt the search: the pending evaluate never resolves (the panel's
   *  contract). An idle worker, or one still loading, is left alone. */
  stop(): void {
    ++this.generation;
    if (this.searching) this.endWorker();
  }

  private endWorker(): void {
    this.searching = false;
    this.starting = null;
    if (!this.worker) return;
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    this.worker = null;
  }

  dispose(): void {
    ++this.generation;
    this.endWorker();
  }
}
