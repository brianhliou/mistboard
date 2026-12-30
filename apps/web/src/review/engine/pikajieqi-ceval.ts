// Client-side Jieqi analysis powered by Pikafish jieqi NNUE + ChanceMix
// with an embedded MIT net trained on jqe labels. A persistent UCI session in a
// dedicated worker streams iterative-deepening MultiPV updates.
import { JIEQI_ADJUDICATION_RULE, jieqiEngineRuleOption } from '@mistboard/game';
import type {
  CevalEngineLabel,
  CevalHandle,
  CevalLine,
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
import { EngineWorkerGuard, RESTART_RESOURCES } from './engine-worker-guard.js';
import { createMultiPvBurstCollector, createThrottledEmitter } from './multipv-burst.js';
import { parseInfo } from './uci-info.js';

const ENGINE_BASE = '/engine/pikafish-jieqi/';
const ENGINE_ASSET_VERSION = 'bc398e6e-emsdk3174-nnue1';
const engineAsset = (file: string): string => `${ENGINE_BASE}${file}?v=${ENGINE_ASSET_VERSION}`;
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
  | { type: 'line'; line: string }
  | { type: 'stderr'; line: string }
  | { type: 'error'; error?: string };

/** True only for the Jieqi backend. */
export function isPikaJieqiCevalVariant(variant: CevalVariant): boolean {
  return variant === 'jieqi';
}

export function pikaJieqiEngineName(variant: CevalVariant): string | null {
  return isPikaJieqiCevalVariant(variant) ? 'PikaJieQi' : null;
}

const PIKAJIEQI_DEFAULT_HASH_MB = 32;

/** Persistent, streaming UCI client for the PikaJieQi worker. */
export class PikaJieQiCeval implements CevalHandle {
  // The net is compiled into the wasm, so there is no separate download to size.
  readonly engineLabel: CevalEngineLabel = { kind: 'nnue' };
  // Hash only: Threads stays at the build's one (see spawn).
  settings: CevalEngineSettings = {
    hashMb: { options: hashOptions(256), default: PIKAJIEQI_DEFAULT_HASH_MB },
  };
  private resources: EngineResourceState = { hashMb: PIKAJIEQI_DEFAULT_HASH_MB };
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;
  private ready = false;
  private listeners = new Set<(line: string) => void>();
  private searching = false;
  private token = 0;
  private readonly guard = new EngineWorkerGuard('pikajieqi-ceval', () => this.onCrash());

  constructor(readonly variant: CevalVariant) {
    if (!isPikaJieqiCevalVariant(variant)) {
      throw new Error(`pikajieqi-ceval: no config for variant ${variant}`);
    }
  }

  preload(): Promise<void> {
    if (!this.readyPromise) this.readyPromise = this.guard.start(() => this.spawn());
    return this.readyPromise;
  }

  private async spawn(): Promise<void> {
    const worker = new Worker(engineAsset('worker.js'));
    this.worker = worker;
    this.guard.watch(worker);
    worker.onmessage = (event: MessageEvent<EngineMessage>) => {
      const message = event.data;
      if (message.type === 'line') {
        if (message.line.startsWith('bestmove')) this.searching = false;
        for (const listener of [...this.listeners]) listener(message.line);
      } else if (message.type === 'error' && this.ready) {
        this.guard.crash(message.error ?? 'worker failed');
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
          reject(new Error(message.error ?? 'pikajieqi-ceval: worker init failed'));
        }
      };
      worker.addEventListener('message', onMessage);
      worker.postMessage({
        type: 'init',
        jsUrl: engineAsset('pikajieqi.js'),
        wasmUrl: engineAsset('pikajieqi.wasm'),
      });
    });
    await this.guard.untilCrash(initialized);

    const uciOk = this.waitFor((line) => line === 'uciok');
    this.send('uci');
    await this.guard.untilCrash(uciOk);

    // Keep the branch default of one search thread. Changing Threads from
    // inside the dedicated worker blocks while Emscripten provisions another
    // pthread, so it can deadlock before `readyok`.
    this.send(`setoption name Hash value ${this.resources.hashMb}`);
    // ChanceMix defaults on. This build has no UCI_AnalyseMode option.
    const ready = this.waitFor((line) => line === 'readyok');
    this.send('isready');
    await this.guard.untilCrash(
      withEngineTimeout(
        ready,
        ENGINE_READY_TIMEOUT_MS,
        engineTimeoutMessage('pikajieqi-ceval', 'readyok'),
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
    if (!this.worker) throw new Error('pikajieqi-ceval: worker not ready');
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

    const fen = req.initialFen;
    if (!fen) {
      throw new Error('pikajieqi-ceval: initialFen required');
    }
    const multiPv = req.multiPv ?? 1;
    applyResourceOptions(this.resources, req, this.settings, (cmd) => this.send(cmd));
    // A warm worker can serve another game next. Select its public rule on
    // every evaluation, after stopping the old search and before the position.
    this.send(
      `setoption name Jieqi Rule value ${jieqiEngineRuleOption(req.jieqiRule ?? JIEQI_ADJUDICATION_RULE)}`,
    );
    this.send(`setoption name MultiPV value ${multiPv}`);
    this.send(
      req.movesUci.length
        ? `position fen ${fen} moves ${req.movesUci.join(' ')}`
        : `position fen ${fen}`,
    );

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
    this.searching = false;
  }
}
