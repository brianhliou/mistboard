// Client-side standard-xiangqi analysis on patched Pikafish, built to
// WebAssembly with the CC0 NNUE net (apps/web/public/engine/pikafish). The engine
// runs as a persistent UCI session in a dedicated worker and streams
// iterative-deepening MultiPV updates, the same shape as the PikaJieQi backend.
//
// Two things are specific to this backend. The net is about 11 MB and is fetched by
// the worker on the first preload (byte progress reaches the caller through
// `preload(onProgress)`; later visits read it from Cache Storage with no
// progress, see worker.js), and Pikafish speaks a0-i9 coordinates while every
// caller on this side speaks Fairy-Stockfish's a1-i10, so moves are shifted
// down one rank on the way in and PV moves shifted back up on the way out.
import type {
  CevalEngineLabel,
  CevalHandle,
  CevalLine,
  CevalLoadProgress,
  CevalRequest,
  CevalUpdate,
  CevalVariant,
} from './ceval-types.js';
import {
  applyResourceOptions,
  type CevalEngineSettings,
  ENGINE_READY_TIMEOUT_MS,
  type EngineResourceState,
  engineTimeoutMessage,
  hashOptions,
  uciGoCommand,
  withEngineTimeout,
} from './ceval-types.js';
import { PIKAFISH_NNUE_BYTES } from './engine-net-bytes.js';
import { EngineWorkerGuard, RESTART_RESOURCES } from './engine-worker-guard.js';
import { createMultiPvBurstCollector, createThrottledEmitter } from './multipv-burst.js';
import { parseInfo } from './uci-info.js';

const ENGINE_BASE = '/engine/pikafish/';
// Bump on any vendored-asset change; the CDN keys on the query string (see the
// note above ENGINE_ASSET_VERSION in ceval.ts). Names the engine commit, the
// patched CC0 net, and the toolchain.
export const PIKAFISH_ASSET_VERSION = '6a59ee2-cc0-c07e94a5c7cb-emsdk3174';
export const PIKAFISH_NNUE_NET = 'xiangqi-c07e94a5c7cb.nnue';
export const pikafishEngineAsset = (file: string): string =>
  `${ENGINE_BASE}${file}?v=${PIKAFISH_ASSET_VERSION}`;
const EMIT_THROTTLE_MS = 80;
const EMPTY_UPDATE: CevalUpdate = {
  depth: 0,
  seldepth: 0,
  nodes: 0,
  nps: 0,
  lines: [],
};

type EngineMessage =
  | { type: 'ready' }
  | { type: 'net-progress'; loaded: number; total: number }
  | { type: 'net-written'; bytes: number; source?: 'cache' | 'network' }
  | { type: 'line'; line: string }
  | { type: 'stderr'; line: string }
  | { type: 'error'; error?: string };

/** True only for standard xiangqi. The xiangqi variants (fortress, atomic,
 *  duck) stay on Fairy-Stockfish, which is where their rules live. */
export function isPikafishCevalVariant(variant: CevalVariant): boolean {
  return variant === 'xiangqi';
}

export function pikafishEngineName(variant: CevalVariant): string | null {
  return isPikafishCevalVariant(variant) ? 'Pikafish' : null;
}

/** The project's home page: the analysis board names Pikafish with a link to
 *  it wherever it analyses on the Pikafish net (credit, as /source does). */
export const PIKAFISH_HOME_URL = 'https://pikafish.com/';

export function pikafishEngineUrl(variant: CevalVariant): string | null {
  return isPikafishCevalVariant(variant) ? PIKAFISH_HOME_URL : null;
}

/** Fairy-Stockfish a1-i10 → Pikafish a0-i9. Anything that is not a plain
 *  board move is passed through untouched. */
export function fsfUciToPikafishUci(uci: string): string {
  const match = uci.match(/^([a-i])(10|[1-9])([a-i])(10|[1-9])$/);
  if (!match) return uci;
  return `${match[1]}${Number(match[2]) - 1}${match[3]}${Number(match[4]) - 1}`;
}

/** Pikafish a0-i9 → Fairy-Stockfish a1-i10. */
export function pikafishUciToFsfUci(uci: string): string {
  const match = uci.match(/^([a-i])(\d)([a-i])(\d)$/);
  if (!match) return uci;
  return `${match[1]}${Number(match[2]) + 1}${match[3]}${Number(match[4]) + 1}`;
}

/** Search threads for the worker. The build pre-allocates eight pthreads
 *  (PTHREAD_POOL_SIZE=8); asking for more would block the worker on a thread
 *  that can only be created once it yields, so the cap is the pool. */
export function pikafishThreads(hardwareConcurrency: number | undefined): number {
  const cores = hardwareConcurrency ?? 2;
  return Math.max(1, Math.min(8, cores - 1));
}

const PIKAFISH_DEFAULT_HASH_MB = 64;

/** Persistent, streaming UCI client for the Pikafish worker. */
export class PikafishCeval implements CevalHandle {
  readonly engineLabel: CevalEngineLabel = { kind: 'nnue', netBytes: PIKAFISH_NNUE_BYTES };
  settings: CevalEngineSettings;
  private resources: EngineResourceState;
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;
  private ready = false;
  private listeners = new Set<(line: string) => void>();
  private progressListeners = new Set<(progress: CevalLoadProgress) => void>();
  private searching = false;
  private token = 0;
  private readonly guard = new EngineWorkerGuard('pikafish-ceval', () => this.onCrash());

  constructor(readonly variant: CevalVariant) {
    if (!isPikafishCevalVariant(variant)) {
      throw new Error(`pikafish-ceval: no config for variant ${variant}`);
    }
    const threads = pikafishThreads(
      typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined,
    );
    // Threads only go down from the start value (the pthread pool is sized for
    // it). The wasm memory tops out at 1 GB, beside an 11 MB net.
    this.settings = {
      threads: { max: threads, default: threads },
      hashMb: { options: hashOptions(256), default: PIKAFISH_DEFAULT_HASH_MB },
    };
    this.resources = { threads, hashMb: PIKAFISH_DEFAULT_HASH_MB };
  }

  preload(onProgress?: (progress: CevalLoadProgress) => void): Promise<void> {
    if (onProgress) this.progressListeners.add(onProgress);
    if (!this.readyPromise) this.readyPromise = this.guard.start(() => this.spawn());
    return this.readyPromise.finally(() => {
      if (onProgress) this.progressListeners.delete(onProgress);
    });
  }

  private async spawn(): Promise<void> {
    const worker = new Worker(pikafishEngineAsset('worker.js'));
    this.worker = worker;
    this.guard.watch(worker);
    worker.onmessage = (event: MessageEvent<EngineMessage>) => {
      const message = event.data;
      if (message.type === 'line') {
        if (message.line.startsWith('bestmove')) this.searching = false;
        for (const listener of [...this.listeners]) listener(message.line);
      } else if (message.type === 'error' && this.ready) {
        this.guard.crash(message.error ?? 'worker failed');
      } else if (message.type === 'net-progress') {
        for (const listener of [...this.progressListeners]) {
          listener({ loaded: message.loaded, total: message.total });
        }
      }
    };

    const initialized = new Promise<void>((resolve, reject) => {
      const onMessage = (event: MessageEvent<EngineMessage>) => {
        const message = event.data;
        if (message.type === 'ready') {
          worker.removeEventListener('message', onMessage);
          resolve();
        } else if (message.type === 'error') {
          worker.removeEventListener('message', onMessage);
          reject(new Error(message.error ?? 'pikafish-ceval: worker init failed'));
        }
      };
      worker.addEventListener('message', onMessage);
      worker.postMessage({
        type: 'init',
        jsUrl: pikafishEngineAsset('pikafish.js'),
        wasmUrl: pikafishEngineAsset('pikafish.wasm'),
        netUrl: pikafishEngineAsset(PIKAFISH_NNUE_NET),
      });
    });
    await this.guard.untilCrash(initialized);

    const uciOk = this.waitFor((line) => line === 'uciok');
    this.send('uci');
    await this.guard.untilCrash(uciOk);

    this.send(`setoption name Threads value ${this.resources.threads}`);
    this.send(`setoption name Hash value ${this.resources.hashMb}`);
    const ready = this.waitFor((line) => line === 'readyok');
    this.send('isready');
    await this.guard.untilCrash(
      withEngineTimeout(
        ready,
        ENGINE_READY_TIMEOUT_MS,
        engineTimeoutMessage('pikafish-ceval', 'readyok'),
      ),
    );
    this.ready = true;
  }

  /** The worker died and is torn down. What starts next, if anything does,
   *  runs on the least memory and threads and offers no way to raise them. */
  private onCrash(): void {
    this.worker = null;
    this.searching = false;
    this.listeners.clear();
    this.resources = { ...RESTART_RESOURCES };
    this.settings = {};
    // A crash on the way up is start()'s to retry; keep its promise.
    if (this.ready) this.readyPromise = null;
    this.ready = false;
  }

  private send(command: string): void {
    if (!this.worker) throw new Error('pikafish-ceval: worker not ready');
    this.worker.postMessage({ type: 'command', command });
  }

  private onLine(listener: (line: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private waitFor(predicate: (line: string) => boolean): Promise<string> {
    return new Promise((resolve) => {
      const off = this.onLine((line) => {
        if (!predicate(line)) return;
        off();
        resolve(line);
      });
    });
  }

  private async stopAndWait(): Promise<void> {
    if (!this.searching) return;
    const stopped = this.waitFor((line) => line.startsWith('bestmove'));
    this.send('stop');
    await this.guard.untilCrash(stopped);
    this.searching = false;
  }

  evaluate(req: CevalRequest): Promise<CevalUpdate> {
    const myToken = ++this.token;
    return this.guard.resume(
      () => this.search(req, myToken),
      () => this.token === myToken,
      EMPTY_UPDATE,
    );
  }

  private async search(req: CevalRequest, myToken: number): Promise<CevalUpdate> {
    await this.preload();
    if (this.token !== myToken) return EMPTY_UPDATE;
    await this.stopAndWait();
    if (this.token !== myToken) return EMPTY_UPDATE;

    const multiPv = req.multiPv ?? 1;
    applyResourceOptions(this.resources, req, this.settings, (cmd) => this.send(cmd));
    this.send(`setoption name MultiPV value ${multiPv}`);
    const base = req.initialFen ? `fen ${req.initialFen}` : 'startpos';
    const moves = req.movesUci.map(fsfUciToPikafishUci);
    this.send(moves.length ? `position ${base} moves ${moves.join(' ')}` : `position ${base}`);

    // Complete bursts only, same as the Fairy-Stockfish backend (multipv-burst.ts).
    const bursts = createMultiPvBurstCollector(multiPv);
    let lines: CevalLine[] = [];
    let seldepth = 0;
    let nodes = 0;
    let nps = 0;
    const snapshot = (): CevalUpdate => ({
      depth: lines[0]?.depth ?? 0,
      seldepth,
      nodes,
      nps,
      lines,
    });
    const emitter = createThrottledEmitter(EMIT_THROTTLE_MS, () => {
      if (this.token === myToken) req.onUpdate?.(snapshot());
    });

    const finished = new Promise<CevalUpdate>((resolve) => {
      const off = this.onLine((line) => {
        if (line.startsWith('info ') && this.token === myToken) {
          const info = parseInfo(line);
          if (!info) return;
          info.pvUci = info.pvUci.map(pikafishUciToFsfUci);
          if (info.seldepth) seldepth = info.seldepth;
          if (info.nodes) nodes = info.nodes;
          if (info.nps) nps = info.nps;
          const burst = bursts.push(info);
          if (burst) {
            lines = burst;
            if (req.onUpdate) emitter.schedule();
          }
          return;
        }
        if (!line.startsWith('bestmove')) return;
        off();
        this.searching = false;
        emitter.cancel();
        if (this.token !== myToken) {
          resolve(EMPTY_UPDATE);
          return;
        }
        const tail = bursts.flush();
        if (tail) lines = tail;
        const update = snapshot();
        req.onUpdate?.(update);
        resolve(update);
      });
      this.searching = true;
      this.send(uciGoCommand(req));
    });
    try {
      return await this.guard.untilCrash(finished);
    } finally {
      emitter.cancel();
    }
  }

  stop(): void {
    this.token++;
    if (this.searching && this.worker) this.send('stop');
  }

  dispose(): void {
    this.stop();
    this.guard.release();
    this.worker = null;
    this.readyPromise = null;
    this.ready = false;
    this.listeners.clear();
    this.progressListeners.clear();
    this.searching = false;
  }
}
