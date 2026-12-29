// Client-side 9x9 Go analysis on KataGo (by David Wu), the engine the server's
// strongest Go levels and stored Go analysis run, compiled to WebAssembly with
// its Eigen CPU backend (public/engine/katago/README.md). It loads the b10c128
// network, about 12 MB, and searches about 150 to 300 visits a second on four
// threads in a desktop browser.
//
// The build is pthreads only (KataGo's search is threaded and its GTP loop
// blocks on stdin), so it needs cross-origin isolation, SharedArrayBuffer and
// WebAssembly SIMD; a browser without them, a position KataGo cannot be given
// (another board size, an odd komi, a set-up start) or a worker that fails
// analyses with MistyGo instead (KatagoWithFallback).
//
// One GTP session in a dedicated worker (public/engine/katago/worker.js). The
// worker blocks on a shared ring buffer for each command line, so a command
// can never interrupt a search in progress: the search runs as short blocking
// `kata-search_analyze` slices on the same position, each continuing the tree
// the one before left, and a stop simply sends no further slice. A search time
// is therefore met directly, slice by slice, rather than through the
// node-budget ladder the playout engines use.
import {
  formatGoMove,
  type GoState,
  goKatagoPositionEligible,
  goKatagoSyncCommands,
  parseGoMove,
  parseGoPosition,
  playGoMove,
} from '@mistboard/game';
import { KATAGO_ENGINE_ASSET_VERSION } from '../../engine-credits.js';
import type {
  CevalEffort,
  CevalEngineLabel,
  CevalHandle,
  CevalLine,
  CevalLoadProgress,
  CevalRequest,
  CevalUpdate,
} from './ceval-types.js';
import { requestEffort, searchMsForEffort } from './ceval-types.js';
import { KATAGO_NET_BYTES, KATAGO_NET_FILE } from './engine-net-bytes.js';
import { GO_ENGINE_NAME, GoCeval } from './go-ceval.js';
import { GO_CEVAL_WIN_K, goCevalState, goWinRateToCevalCp } from './go-ceval-core.js';

export const KATAGO_ENGINE_NAME = 'KataGo';
export { KATAGO_ENGINE_ASSET_VERSION };

export type KatagoBuild = 'fma' | 'simd';

const ENGINE_BASE = '/engine/katago/';
const engineAsset = (file: string): string =>
  `${ENGINE_BASE}${file}?v=${KATAGO_ENGINE_ASSET_VERSION}`;

/** The URLs one build loads: the worker, the emscripten module, the net.
 *  The worker URL names the build: emscripten starts each pthread from the
 *  hosting worker's own script, so worker.js reads `build` to load the
 *  matching module in those pthreads. */
export function katagoAssetUrls(build: KatagoBuild) {
  return {
    worker: `${engineAsset('worker.js')}&build=${build}`,
    js: engineAsset(`katago-${build}.js`),
    wasm: engineAsset(`katago-${build}.wasm`),
    net: engineAsset(KATAGO_NET_FILE),
  };
}

// A module using one v128 instruction (i32x4.splat, i32x4.add).
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15,
  253, 98, 11,
]);
// A module using one relaxed SIMD instruction (i8x16.relaxed_swizzle).
const RELAXED_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15,
  65, 2, 253, 15, 253, 128, 2, 11,
]);

/** What the build choice reads from the browser, so a test can stand in. */
export interface KatagoEnvironment {
  readonly crossOriginIsolated: boolean;
  readonly sharedArrayBuffer: boolean;
  readonly worker: boolean;
  readonly validate: (bytes: Uint8Array) => boolean;
}

export function browserKatagoEnvironment(): KatagoEnvironment {
  const wasm = typeof WebAssembly === 'object' ? WebAssembly : null;
  return {
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
    worker: typeof Worker === 'function',
    validate: (bytes) => {
      try {
        return wasm?.validate(bytes as BufferSource) ?? false;
      } catch {
        return false;
      }
    },
  };
}

/** The build this browser can run, or null for MistyGo: the FMA build needs
 *  relaxed SIMD (Chrome and Firefox; not Safari), the plain one SIMD; both
 *  need threads, so cross-origin isolation and SharedArrayBuffer. */
export function katagoBuildFor(env: KatagoEnvironment): KatagoBuild | null {
  if (!env.worker || !env.crossOriginIsolated || !env.sharedArrayBuffer) return null;
  if (!env.validate(SIMD_PROBE)) return null;
  return env.validate(RELAXED_SIMD_PROBE) ? 'fma' : 'simd';
}

/** Search threads: one core left for the page, at most four (more gave the
 *  b10c128 net no more visits in the browser). */
export function katagoThreads(hardwareConcurrency: number | undefined): number {
  return Math.max(1, Math.min(4, (hardwareConcurrency ?? 2) - 1));
}

/** Most visits one position searches, in any mode: an unlimited search stops
 *  here (a few minutes), which holds the tree and the net cache to a few
 *  hundred MB. */
export const KATAGO_MAX_VISITS = 50_000;

/** The GTP config. Every key KataGo's gtp command reads without a default is
 *  here (a missing one ends the program). No resignation, friendly pass or
 *  cleanup, so a search never rewrites the position; win rates are the side
 *  to move's. Fixed 9x9 buffers. */
export function katagoGtpConfig(threads: number): string {
  const entries: Record<string, string | number | boolean> = {
    logDir: '/tmp/gtplogs',
    logSearchInfo: false,
    logToStderr: false,
    logAllGTPCommunication: false,
    rules: 'chinese',
    allowResignation: false,
    resignThreshold: -0.9,
    resignConsecTurns: 3,
    friendlyPass: false,
    cleanupBeforePass: false,
    reportAnalysisWinratesAs: 'SIDETOMOVE',
    ponderingEnabled: false,
    maxVisits: KATAGO_MAX_VISITS,
    maxTime: 0.5,
    numSearchThreads: threads,
    numEigenThreadsPerModel: threads,
    nnMaxBatchSize: threads,
    maxBoardXSizeForNNBuffer: 9,
    maxBoardYSizeForNNBuffer: 9,
    requireMaxBoardSize: true,
    nnCacheSizePowerOfTwo: 16,
    nnMutexPoolSizePowerOfTwo: 12,
    searchFactorAfterOnePass: 1.0,
    searchFactorAfterTwoPass: 1.0,
  };
  return `${Object.entries(entries)
    .map(([key, value]) => `${key} = ${value}`)
    .join('\n')}\n`;
}

/** The commands that turn the engine's position into `target`, given the
 *  commands that set its current one (null: unknown, start over). A target
 *  that extends the current one sends only the new moves, so the search tree
 *  carries over; anything else starts from `clear_board`. */
export function katagoSyncSuffix(current: readonly string[] | null, target: readonly string[]) {
  if (current && current.length <= target.length && current.every((c, i) => c === target[i]))
    return target.slice(current.length);
  return [...target];
}

/** The GTP commands that put `state` on KataGo's board, or null when KataGo
 *  cannot be given it (another size, a komi it cannot take). A game from the
 *  empty board replays its moves; a set-up root (the analysis board sends each
 *  node as a position) is placed with `set_position`, which carries no move
 *  history and so no ko ban, the same as the position text itself, then any
 *  moves since are played. */
export function katagoBoardCommands(state: GoState): string[] | null {
  if (goKatagoPositionEligible(state)) return goKatagoSyncCommands(state);
  if (state.size !== 9) return null;
  if (!Number.isFinite(state.rules.komi) || !Number.isInteger(state.rules.komi * 2)) return null;
  const root = parseGoPosition(state.root);
  if (!root.ok) return null;
  const stones: string[] = [];
  root.state.board.forEach((stone, point) => {
    if (stone)
      stones.push(
        `${stone === 'black' ? 'B' : 'W'} ${formatGoMove({ type: 'place', point }, state.size)}`,
      );
  });
  const commands = ['clear_board', `komi ${state.rules.komi}`];
  if (stones.length > 0) commands.push(`set_position ${stones.join(' ')}`);
  for (const move of state.moves)
    commands.push(`play ${move.color === 'black' ? 'B' : 'W'} ${formatGoMove(move, state.size)}`);
  return commands;
}

/** One candidate move in a `kata-search_analyze` report. */
export interface KatagoMoveInfo {
  readonly move: string;
  readonly winrate: number;
  /** Score lead in points, in the same point of view as `winrate`. */
  readonly scoreLead?: number;
  readonly pv: readonly string[];
  /** The move this one mirrors in a symmetric position (KataGo's
   *  `isSymmetryOf`): the same idea, searched once. */
  readonly symmetryOf?: string;
}

/** One parsed `info` report of kata-search_analyze (maxmoves N, rootInfo). */
export interface KatagoInfo {
  /** The candidate moves, best first, as KataGo orders them. */
  readonly moves: readonly KatagoMoveInfo[];
  /** Visits of the whole tree, the reused part included. */
  readonly rootVisits: number;
}

/** Most lines the panel can ask KataGo for (its "Multiple lines" slider). */
export const KATAGO_MAX_MULTIPV = 5;

/** Moves to ask KataGo for so `lines` distinct lines can survive: in a
 *  symmetric position KataGo lists each mirror image of a move (up to eight)
 *  as its own entry, and those are dropped. At most every point and a pass. */
export function katagoMaxMoves(lines: number): number {
  return lines <= 1 ? 1 : Math.min(82, lines * 8);
}

/** The keys that end a move's `pv` list. */
const PV_END_KEYS = new Set([
  'info',
  'rootInfo',
  'ownership',
  'ownershipStdev',
  'movesOwnership',
  'pvVisits',
  'pvEdgeVisits',
]);
const SKIPPED_LISTS = new Set([
  'ownership',
  'ownershipStdev',
  'movesOwnership',
  'pvVisits',
  'pvEdgeVisits',
]);

/** Every candidate move in one analysis line, best first, or null for
 *  anything else. With maxmoves above 1 the line carries one `info` entry per
 *  move, all from the same search tree; runner-up moves have fewer visits. A
 *  segment without a move or a win rate is left out. */
export function parseKatagoInfoLine(line: string): KatagoInfo | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== 'info') return null;
  const segments: { fields: Record<string, string>; pv: string[] }[] = [];
  const root: Record<string, string> = {};
  let section: 'move' | 'root' | 'skip' = 'move';
  let current: { fields: Record<string, string>; pv: string[] } | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const key = tokens[i] as string;
    if (key === 'info') {
      current = { fields: {}, pv: [] };
      segments.push(current);
      section = 'move';
      continue;
    }
    if (key === 'rootInfo') {
      section = 'root';
      continue;
    }
    if (SKIPPED_LISTS.has(key)) {
      section = 'skip';
      continue;
    }
    if (section === 'skip') continue;
    if (key === 'pv' && section === 'move' && current) {
      let end = i + 1;
      while (end < tokens.length && !PV_END_KEYS.has(tokens[end] as string)) end++;
      current.pv = tokens.slice(i + 1, end);
      i = end - 1;
      section = 'skip';
      continue;
    }
    const value = tokens[i + 1];
    if (value === undefined) break;
    if (section === 'move' && current) current.fields[key] = value;
    else if (section === 'root') root[key] = value;
    i++;
  }
  const moves: KatagoMoveInfo[] = [];
  for (const { fields, pv } of segments) {
    const winrate = Number(fields.winrate);
    if (!fields.move || !Number.isFinite(winrate)) continue;
    moves.push({
      move: fields.move,
      winrate,
      ...(Number.isFinite(Number(fields.scoreLead ?? Number.NaN))
        ? { scoreLead: Number(fields.scoreLead) }
        : {}),
      pv: pv.length ? pv : [fields.move],
      ...(fields.isSymmetryOf ? { symmetryOf: fields.isSymmetryOf } : {}),
    });
  }
  const best = segments.find((segment) => segment.fields.move === moves[0]?.move);
  const rootVisits = Number(root.visits ?? best?.fields.visits);
  if (moves.length === 0 || !Number.isFinite(rootVisits)) return null;
  return { moves, rootVisits };
}

/** A principal variation in the kernel's move strings, cut at the first move
 *  the kernel does not take in that position. */
export function katagoPvForState(state: GoState, pv: readonly string[]): string[] {
  const out: string[] = [];
  let current = state;
  for (const vertex of pv) {
    const move = parseGoMove(vertex.toLowerCase() === 'pass' ? 'pass' : vertex, current.size);
    if (!move) break;
    const played = playGoMove(current, move);
    if (!played.ok) break;
    out.push(formatGoMove(move, current.size));
    current = played.state;
  }
  return out;
}

/** The panel update for one report: one line per candidate move, up to
 *  `maxLines`, numbered from 1 in KataGo's order. A mirror image of a move
 *  already listed is left out, as is a move whose line the kernel refuses from
 *  its first move; depth, seldepth and nodes come from the best line and the
 *  root. */
export function katagoUpdate(
  state: GoState,
  info: KatagoInfo,
  nps: number,
  maxLines = 1,
): CevalUpdate | null {
  const lines: CevalLine[] = [];
  for (const move of info.moves) {
    if (lines.length >= maxLines) break;
    if (move.symmetryOf) continue;
    const pvUci = katagoPvForState(state, move.pv);
    if (pvUci.length === 0) continue;
    lines.push({
      multipv: lines.length + 1,
      depth: pvUci.length,
      scoreCp: goWinRateToCevalCp(move.winrate),
      mate: null,
      ...(move.scoreLead !== undefined ? { scoreLead: move.scoreLead } : {}),
      pvUci,
    });
  }
  const best = lines[0];
  if (!best) return null;
  return { depth: best.depth, seldepth: best.depth, nodes: info.rootVisits, nps, lines };
}

/** Lines one request asks for, within what the panel offers. */
export function katagoMultiPv(req: Pick<CevalRequest, 'multiPv'>): number {
  return Math.min(KATAGO_MAX_MULTIPV, Math.max(1, Math.trunc(req.multiPv ?? 1) || 1));
}

/** How long one request searches, in ms; null searches until stopped (or
 *  KATAGO_MAX_VISITS). A search time is met as given; a fixed depth takes its
 *  effort band's time, as the playout engines map it onto their bands. */
export function katagoSearchMs(
  req: Pick<CevalRequest, 'maxDepth' | 'effort' | 'searchMs'>,
): number | null {
  if (req.maxDepth !== undefined) {
    const d = req.maxDepth;
    const effort: CevalEffort = d <= 14 ? 'quick' : d <= 18 ? 'standard' : d <= 22 ? 'deep' : 'max';
    return searchMsForEffort(effort);
  }
  if (req.effort === 'infinite') return null;
  if (req.searchMs !== undefined && Number.isFinite(req.searchMs) && req.searchMs > 0)
    return req.searchMs;
  return searchMsForEffort(requestEffort(req));
}

/** Longest blocking slice: the most a stop or a new position waits. */
export const KATAGO_SLICE_MS = 500;
const MIN_SLICE_MS = 100;
/** Reports per second while a slice runs (kata-search_analyze interval, cs). */
const REPORT_INTERVAL_CS = 10;
const INIT_TIMEOUT_MS = 60_000;
const STDIN_RING_BYTES = 64 * 1024;

const EMPTY: CevalUpdate = { depth: 0, seldepth: 0, nodes: 0, nps: 0, lines: [] };

export class KatagoCrashError extends Error {}
/** The position cannot be given to KataGo (rules, size, start, a rejected move). */
export class KatagoPositionError extends Error {}

/** One GTP reply: `=` or `?`, and its lines (the first is the header's text). */
export interface GtpReply {
  readonly ok: boolean;
  readonly lines: string[];
}

/** The worker, as the session drives it. */
export interface KatagoTransport {
  send(line: string): void;
  terminate(): void;
}

export interface KatagoTransportEvents {
  line(line: string): void;
  fail(error: Error): void;
  progress(progress: CevalLoadProgress): void;
}

export type KatagoTransportFactory = (events: KatagoTransportEvents) => Promise<KatagoTransport>;

/** The real worker: the build's module plus the net, a shared stdin ring. */
export function katagoWorkerTransport(build: KatagoBuild, threads: number): KatagoTransportFactory {
  return (events) =>
    new Promise<KatagoTransport>((resolve, reject) => {
      const urls = katagoAssetUrls(build);
      const worker = new Worker(urls.worker);
      const shared = new SharedArrayBuffer(8 + STDIN_RING_BYTES);
      const counters = new Int32Array(shared, 0, 2);
      const ring = new Uint8Array(shared, 8);
      const encoder = new TextEncoder();
      let ready = false;
      const transport: KatagoTransport = {
        send(line) {
          const bytes = encoder.encode(`${line}\n`);
          const written = Atomics.load(counters, 0);
          if (written + bytes.length - Atomics.load(counters, 1) > ring.length)
            throw new KatagoCrashError('katago-ceval: command buffer full');
          for (let i = 0; i < bytes.length; i++)
            ring[(written + i) % ring.length] = bytes[i] as number;
          Atomics.store(counters, 0, written + bytes.length);
          Atomics.notify(counters, 0);
        },
        terminate: () => worker.terminate(),
      };
      const fail = (error: Error) => {
        if (!ready) {
          worker.terminate();
          reject(error);
        } else events.fail(error);
      };
      worker.onmessage = ({ data }: MessageEvent) => {
        if (data?.type === 'line') events.line(String(data.line));
        else if (data?.type === 'progress')
          events.progress({ loaded: Number(data.loaded), total: Number(data.total) });
        else if (data?.type === 'ready') {
          ready = true;
          resolve(transport);
        } else if (data?.type === 'error')
          fail(new KatagoCrashError(`katago-ceval: ${data.error ?? 'worker failed'}`));
        else if (data?.type === 'exit')
          fail(new KatagoCrashError(`katago-ceval: KataGo exited (${data.code})`));
      };
      worker.onerror = (event) =>
        fail(new KatagoCrashError(`katago-ceval: worker error: ${event.message || 'load failed'}`));
      worker.postMessage({
        type: 'init',
        jsUrl: new URL(urls.js, location.href).href,
        wasmUrl: new URL(urls.wasm, location.href).href,
        netUrl: new URL(urls.net, location.href).href,
        netFile: `/${KATAGO_NET_FILE}`,
        netBytes: KATAGO_NET_BYTES,
        config: katagoGtpConfig(threads),
        stdin: shared,
      });
    });
}

interface Pending {
  readonly id: number;
  readonly resolve: (reply: GtpReply) => void;
  readonly reject: (error: Error) => void;
  readonly onLine?: (line: string) => void;
}

/** GTP over the transport: numbered commands, replies matched in order. */
export class KatagoGtpSession {
  private nextId = 1;
  private pending: Pending[] = [];
  private reply: { id: number; ok: boolean; lines: string[] } | null = null;
  private failed: Error | null = null;

  constructor(private readonly transport: KatagoTransport) {}

  command(text: string, onLine?: (line: string) => void): Promise<GtpReply> {
    if (this.failed) return Promise.reject(this.failed);
    const id = this.nextId++;
    return new Promise<GtpReply>((resolve, reject) => {
      this.pending.push({ id, resolve, reject, onLine });
      try {
        this.transport.send(`${id} ${text}`);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** One stdout line from the engine. */
  line(line: string): void {
    if (this.reply) {
      if (line === '') {
        const done = this.reply;
        this.reply = null;
        const index = this.pending.findIndex((p) => p.id === done.id);
        if (index === -1) return;
        const [pending] = this.pending.splice(index, 1);
        pending?.resolve({ ok: done.ok, lines: done.lines });
        return;
      }
      this.reply.lines.push(line);
      this.pending.find((p) => p.id === this.reply?.id)?.onLine?.(line);
      return;
    }
    const header = /^([=?])(\d+)(?:\s(.*))?$/.exec(line);
    if (!header) return;
    this.reply = { id: Number(header[2]), ok: header[1] === '=', lines: [header[3] ?? ''] };
  }

  fail(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    for (const pending of this.pending.splice(0)) pending.reject(error);
  }
}

/** KataGo for the analysis panel. Construct it only when katagoBuildFor
 *  returns a build; KatagoWithFallback does. */
export class KataGoCeval implements CevalHandle {
  readonly variant = 'go';
  readonly engineName = KATAGO_ENGINE_NAME;
  readonly maxMultiPv = KATAGO_MAX_MULTIPV;
  readonly winK = GO_CEVAL_WIN_K;
  readonly engineLabel: CevalEngineLabel = { kind: 'net', netBytes: KATAGO_NET_BYTES };
  private session: KatagoGtpSession | null = null;
  private transport: KatagoTransport | null = null;
  private readyPromise: Promise<KatagoGtpSession> | null = null;
  private progressListeners = new Set<(progress: CevalLoadProgress) => void>();
  /** The commands that set the engine's position, or null when unknown. */
  private board: string[] | null = null;
  private maxTimeMs: number | null = null;
  private generation = 0;
  /** Each evaluation runs after the one before has drained its commands. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly createTransport: KatagoTransportFactory,
    private readonly now: () => number = () => performance.now(),
  ) {}

  preload(onProgress?: (progress: CevalLoadProgress) => void): Promise<void> {
    if (onProgress) this.progressListeners.add(onProgress);
    return this.ready().then(
      () => {
        if (onProgress) this.progressListeners.delete(onProgress);
      },
      (error: unknown) => {
        if (onProgress) this.progressListeners.delete(onProgress);
        throw error;
      },
    );
  }

  private ready(): Promise<KatagoGtpSession> {
    if (!this.readyPromise) this.readyPromise = this.spawn();
    return this.readyPromise;
  }

  private async spawn(): Promise<KatagoGtpSession> {
    let session: KatagoGtpSession | null = null;
    const early: string[] = [];
    let earlyFailure: Error | null = null;
    const started = this.createTransport({
      line: (line) => (session ? session.line(line) : early.push(line)),
      fail: (error) => {
        if (session) session.fail(error);
        else earlyFailure = error;
      },
      progress: (progress) => {
        for (const listener of [...this.progressListeners]) listener(progress);
      },
    });
    const transport = await withTimeout(started, INIT_TIMEOUT_MS, 'KataGo did not load');
    this.transport = transport;
    session = new KatagoGtpSession(transport);
    for (const line of early) session.line(line);
    if (earlyFailure) session.fail(earlyFailure);
    this.session = session;
    for (const command of ['boardsize 9', 'kata-set-rules chinese-ogs']) {
      const reply = await withTimeout(
        session.command(command),
        INIT_TIMEOUT_MS,
        'KataGo did not answer',
      );
      if (!reply.ok) throw new KatagoCrashError(`katago-ceval: ${command}: ${reply.lines[0]}`);
    }
    return session;
  }

  evaluate(req: CevalRequest): Promise<CevalUpdate> {
    const generation = ++this.generation;
    return new Promise<CevalUpdate>((resolve, reject) => {
      const run = this.queue.then(() =>
        this.run(generation, req).then(
          (update) => {
            if (generation === this.generation && update) resolve(update);
          },
          (error: unknown) => {
            if (generation === this.generation)
              reject(error instanceof Error ? error : new Error(String(error)));
          },
        ),
      );
      this.queue = run.catch(() => undefined);
    });
  }

  /** The search for one request; null once a newer request or a stop has
   *  replaced it. */
  private async run(generation: number, req: CevalRequest): Promise<CevalUpdate | null> {
    const session = await this.ready().catch((error: unknown) => {
      throw error instanceof KatagoCrashError
        ? error
        : new KatagoCrashError(`katago-ceval: ${error instanceof Error ? error.message : error}`);
    });
    if (generation !== this.generation) return null;
    const state = goCevalState(req);
    const target = katagoBoardCommands(state);
    if (!target) throw new KatagoPositionError('katago-ceval: position KataGo cannot be given');
    if (state.phase !== 'play') return EMPTY;

    const commands = katagoSyncSuffix(this.board, target);
    this.board = null;
    for (const command of commands) {
      const reply = await session.command(command);
      if (!reply.ok) throw new KatagoPositionError(`katago-ceval: ${command}: ${reply.lines[0]}`);
    }
    this.board = target;
    if (generation !== this.generation) return null;

    const color = state.turn === 'black' ? 'b' : 'w';
    const budgetMs = katagoSearchMs(req);
    const multiPv = katagoMultiPv(req);
    const started = this.now();
    let firstVisits: number | null = null;
    let latest: CevalUpdate | null = null;
    let lastVisits = -1;
    for (;;) {
      const elapsed = this.now() - started;
      let sliceMs = KATAGO_SLICE_MS;
      if (budgetMs !== null) {
        const remaining = budgetMs - elapsed;
        if (remaining < MIN_SLICE_MS && latest) break;
        sliceMs = Math.max(MIN_SLICE_MS, Math.min(KATAGO_SLICE_MS, Math.round(remaining)));
      }
      if (sliceMs !== this.maxTimeMs) {
        const reply = await session.command(`kata-set-param maxTime ${sliceMs / 1000}`);
        if (!reply.ok) throw new KatagoCrashError(`katago-ceval: maxTime: ${reply.lines[0]}`);
        this.maxTimeMs = sliceMs;
      }
      const reply = await session.command(
        `kata-search_analyze ${color} interval ${REPORT_INTERVAL_CS} maxmoves ${katagoMaxMoves(multiPv)} rootInfo true`,
        (line) => {
          if (generation !== this.generation) return;
          const info = parseKatagoInfoLine(line);
          if (!info) return;
          if (firstVisits === null) firstVisits = info.rootVisits;
          const seconds = Math.max(0.001, (this.now() - started) / 1000);
          const nps = Math.max(0, Math.round((info.rootVisits - firstVisits) / seconds));
          const update = katagoUpdate(state, info, nps, multiPv);
          if (!update) return;
          latest = update;
          req.onUpdate?.(update);
        },
      );
      if (generation !== this.generation) return null;
      if (!reply.ok) throw new KatagoCrashError(`katago-ceval: search: ${reply.lines[0]}`);
      const visits = (latest as CevalUpdate | null)?.nodes ?? 0;
      // The visit cap: the tree no longer grows, so the search is over.
      if (visits <= lastVisits || visits >= KATAGO_MAX_VISITS) break;
      lastVisits = visits;
    }
    return latest ?? EMPTY;
  }

  /** Halt the search: the pending evaluate never resolves (the panel's
   *  contract). The slice in progress runs out (at most KATAGO_SLICE_MS). */
  stop(): void {
    ++this.generation;
  }

  dispose(): void {
    this.stop();
    this.session?.fail(new KatagoCrashError('katago-ceval: disposed'));
    this.transport?.terminate();
    this.transport = null;
    this.session = null;
    this.readyPromise = null;
    this.board = null;
    this.maxTimeMs = null;
    this.progressListeners.clear();
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new KatagoCrashError(`katago-ceval: ${message}`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The Go panel's handle: KataGo where the browser runs it, MistyGo otherwise.
 * MistyGo also answers a position KataGo cannot be given, and takes over for
 * good when KataGo fails to load or its worker dies. `engineName` follows
 * whichever engine answered last.
 */
export class KatagoWithFallback implements CevalHandle {
  readonly variant = 'go';
  readonly winK = GO_CEVAL_WIN_K;
  private katago: CevalHandle | null;
  private misty: CevalHandle | null = null;
  private answeredByMisty: boolean;

  constructor(
    build: KatagoBuild | null = katagoBuildFor(browserKatagoEnvironment()),
    createKatago: (build: KatagoBuild) => CevalHandle = (b) =>
      new KataGoCeval(
        katagoWorkerTransport(b, katagoThreads(globalThis.navigator?.hardwareConcurrency)),
      ),
    private readonly createMisty: () => CevalHandle = () => new GoCeval(),
  ) {
    this.katago = build ? createKatago(build) : null;
    this.answeredByMisty = this.katago === null;
  }

  get engineName(): string {
    return this.answeredByMisty ? GO_ENGINE_NAME : KATAGO_ENGINE_NAME;
  }

  /** KataGo reports several lines, MistyGo one; follows the engine answering. */
  get maxMultiPv(): number {
    return this.answeredByMisty ? 1 : (this.katago?.maxMultiPv ?? 1);
  }

  get engineLabel(): CevalEngineLabel | undefined {
    return this.answeredByMisty ? undefined : this.katago?.engineLabel;
  }

  /** True once MistyGo answers every request. */
  get usingFallback(): boolean {
    return this.katago === null;
  }

  private mistyGo(): CevalHandle {
    if (!this.misty) this.misty = this.createMisty();
    return this.misty;
  }

  private fallBack(error: unknown): void {
    if (!this.katago) return;
    console.warn('KataGo unavailable, analysing Go with MistyGo instead', error);
    this.katago.dispose();
    this.katago = null;
    this.answeredByMisty = true;
  }

  async preload(onProgress?: (progress: CevalLoadProgress) => void): Promise<void> {
    if (this.katago) {
      try {
        await this.katago.preload(onProgress);
        return;
      } catch (error) {
        this.fallBack(error);
      }
    }
    await this.mistyGo().preload(onProgress);
  }

  async evaluate(req: CevalRequest): Promise<CevalUpdate> {
    const katago = this.katago;
    if (katago) {
      this.misty?.stop();
      try {
        const update = await katago.evaluate(req);
        this.answeredByMisty = false;
        return update;
      } catch (error) {
        if (error instanceof KatagoPositionError) {
          this.answeredByMisty = true;
          return this.mistyGo().evaluate(req);
        }
        // A bad request (an illegal move) is not KataGo's failure.
        if (!(error instanceof KatagoCrashError)) throw error;
        this.fallBack(error);
      }
    }
    this.answeredByMisty = true;
    return this.mistyGo().evaluate(req);
  }

  stop(): void {
    this.katago?.stop();
    this.misty?.stop();
  }

  dispose(): void {
    this.katago?.dispose();
    this.misty?.dispose();
    this.misty = null;
  }
}
