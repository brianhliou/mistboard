// Shared client-engine (ceval) contract types. Extracted from ceval.ts so both the
// Fairy-Stockfish backend (ceval.ts) and the Misty wasm backend (misty-ceval.ts) can
// depend on the interface without a circular import (ceval.ts value-imports MistyCeval;
// misty-ceval.ts would otherwise type-import back from ceval.ts). ceval.ts re-exports
// everything here, so existing `from './ceval.js'` importers are unaffected.

import type { JieqiAdjudicationRule } from '@mistboard/game';

/** Variants a client engine can evaluate. `xiangqi` uses Pikafish,
 *  `fortressxiangqi`/`atomicxiangqi`/`crazyhousexiangqi`/`chess` use Fairy-Stockfish, `jieqi` uses
 *  PikaJieQi, `gomoku` uses Rapfi, `duckxiangqi` uses MistyDuck, and the remaining variants use Misty. createCeval() dispatches to
 *  the appropriate backend. */
export type CevalVariant =
  | 'xiangqi'
  | 'fortressxiangqi'
  | 'atomicxiangqi'
  | 'crazyhousexiangqi'
  // Standard chess on Fairy-Stockfish's built-in variant, classical eval (no
  // net shipped): the study-only chess spec's review panel.
  | 'chess'
  | 'jieqi'
  | 'gomoku'
  // Duck Xiangqi on MistyDuck, its own search and net, in a Web Worker.
  | 'duckxiangqi'
  // Chinese checkers on MistyChineseCheckers, its alpha-beta search, in a Web Worker (#1232).
  | 'chinesecheckers'
  // Go on MistyGo, the site's Monte Carlo search, in a Web Worker.
  | 'go'
  | 'banqi'
  | 'jungleflip'
  | 'jungle'
  // Fanfanqi (FFQ banqi) on MistyFFQ, from the public FEN only.
  | 'ffq-banqi'
  // Three Kingdoms Banqi on MistyThreeKingdomsBanqi, from the public engine FEN only.
  | 'three-kingdoms-banqi';

/** Product-level analysis effort. Backends translate this into their native
 * control: UCI depth, a Misty node budget, or incremental continuous search. */
export type CevalEffort = 'quick' | 'standard' | 'deep' | 'max' | 'infinite';

const DEPTH_BY_EFFORT: Record<Exclude<CevalEffort, 'infinite'>, number> = {
  quick: 14,
  standard: 18,
  deep: 22,
  max: 26,
};

export function depthForEffort(effort: CevalEffort | undefined): number {
  if (!effort || effort === 'infinite') return DEPTH_BY_EFFORT.standard;
  return DEPTH_BY_EFFORT[effort];
}

/** The effort band a search time falls in, for backends that budget by depth
 *  or nodes rather than the clock (Misty, Rapfi, AB-JChess). The bands meet
 *  where searchMsForEffort puts each effort: 2, 5, 12 and 30 seconds. */
export function effortForSearchMs(searchMs: number): Exclude<CevalEffort, 'infinite'> {
  if (searchMs <= 2_000) return 'quick';
  if (searchMs <= 5_000) return 'standard';
  if (searchMs <= 12_000) return 'deep';
  return 'max';
}

/** The search time an effort became when search time replaced it (#1285).
 *  `null` is unlimited. */
export function searchMsForEffort(effort: CevalEffort): number | null {
  switch (effort) {
    case 'quick':
      return 2_000;
    case 'standard':
      return 5_000;
    case 'deep':
      return 12_000;
    case 'max':
      return 30_000;
    case 'infinite':
      return null;
  }
}

/** The effort a request stands for: its own, else its search time's band. */
export function requestEffort(req: Pick<CevalRequest, 'effort' | 'searchMs'>): CevalEffort {
  if (req.effort === 'infinite') return 'infinite';
  if (req.searchMs !== undefined && Number.isFinite(req.searchMs) && req.searchMs > 0)
    return effortForSearchMs(req.searchMs);
  return req.effort ?? 'standard';
}

/** The UCI `go` for a request: an explicit depth, then unlimited, then the
 *  search time as `movetime`, then the effort's depth. */
export function uciGoCommand(req: Pick<CevalRequest, 'maxDepth' | 'effort' | 'searchMs'>): string {
  if (req.maxDepth !== undefined) return `go depth ${req.maxDepth}`;
  if (req.effort === 'infinite') return 'go infinite';
  if (req.searchMs !== undefined && Number.isFinite(req.searchMs) && req.searchMs > 0)
    return `go movetime ${Math.round(req.searchMs)}`;
  return `go depth ${depthForEffort(req.effort)}`;
}

/** Rapfi's worker search uses bounded node budgets, never infinite. Chinese
 *  checkers and Go keep doubling their budget until stopped (budget-ladder.ts). */
export function cevalSupportsInfinite(variant: CevalVariant): boolean {
  return variant !== 'gomoku';
}

export interface CevalLine {
  /** 1-based rank within MultiPV (1 = best). */
  multipv: number;
  depth: number;
  /** Integer score, side-to-move POV; centipawns for chess-family engines.
   *  Misty transports its normalized value as value * 1000. Rapfi maps its
   *  winrate onto the panel's logistic cp scale. Null when `mate` is set. */
  scoreCp: number | null;
  /** Signed moves-to-mate (forced five for Gomoku), side-to-move POV; null otherwise. */
  mate: number | null;
  /** KataGo only: the score lead in points this line leads to, side-to-move POV. */
  scoreLead?: number;
  /** Principal variation, engine UCI (canonical a1-o15 placements for Gomoku). */
  pvUci: string[];
}

export interface CevalUpdate {
  depth: number;
  seldepth: number;
  nodes: number;
  nps: number;
  /** Lines sorted ascending by multipv. Scores are from the side-to-move POV. */
  lines: CevalLine[];
}

export interface CevalRequest {
  /** Move history from the base position, in engine UCI. */
  movesUci: string[];
  /** Base position as an engine FEN. Omit to analyse from the standard start
   *  position (the review board's whole-game replay); set it to analyse a
   *  mid-game position that has no start-position move list, e.g. a mined puzzle
   *  that begins partway through a game. `movesUci` are then applied on top.
   *  Gomoku uses JSON.stringify(RapfiPosition), with raw x/y and Black=1, White=2. */
  initialFen?: string;
  /** Number of ranked lines to return (default 1). */
  multiPv?: number;
  /** Cap search depth; the engine streams shallower updates first (default 18).
   *  Node-based backends translate depth bands into bounded effort instead. */
  maxDepth?: number;
  /** User-selected effort. `maxDepth` remains available for fixed-depth
   * programmatic sweeps and takes precedence when supplied. */
  effort?: CevalEffort;
  /** Search time in milliseconds (#1285), the panel's setting. A clock-driven
   *  UCI engine searches for this long (`go movetime`); a depth- or node-budgeted
   *  one maps it onto its own budgets (effortForSearchMs). `maxDepth` and an
   *  `infinite` effort take precedence. */
  searchMs?: number;
  /** Search threads, for an engine whose `settings.threads` offers them. */
  threads?: number;
  /** Hash table size in MB, for an engine whose `settings.hashMb` offers it. */
  hashMb?: number;
  /** Plies without a capture or flip that draw the game, for engines whose search
   *  scores that draw (MistyBanqi). A rule, so public. Omit for the engine's default. */
  noProgressLimit?: number;
  /** Public Jieqi adjudication rule. Old games must pass `legacy` explicitly;
   *  standalone analysis without a game defaults to the current jqe rule. */
  jieqiRule?: JieqiAdjudicationRule | 'legacy';
  /** Progressive callback fired as depth increases (throttled). */
  onUpdate?: (update: CevalUpdate) => void;
}

/** Bytes of a large engine asset fetched so far (Pikafish's CC0 net (about 11 MB)).
 *  `total` is 0 when the response carried no Content-Length. */
export interface CevalLoadProgress {
  loaded: number;
  total: number;
}

export interface CevalHandle {
  readonly variant: CevalVariant;
  /** Warm the engine ahead of the first evaluate (load + init). Idempotent.
   *  A backend with a large download reports it through `onProgress` until the
   *  promise settles; the others never call it. */
  preload(onProgress?: (progress: CevalLoadProgress) => void): Promise<void>;
  /** Evaluate a position; resolves with the deepest update reached. */
  evaluate(req: CevalRequest): Promise<CevalUpdate>;
  /** Halt the current search (the pending evaluate never resolves). */
  stop(): void;
  dispose(): void;
  /** The engine answering, when the handle decides it at run time (a flagged
   *  engine with a fallback). Absent: the panel's static cevalEngineName. */
  readonly engineName?: string;
  /** Logistic win-curve constant of this engine's centipawns (winPercentK), for
   *  the eval bar. Absent: the bar's default curve. */
  readonly winK?: number;
  /** Most lines the engine can report. Absent: no limit below the panel's. */
  readonly maxMultiPv?: number;
  /** What the engine evaluates with, for the panel header ("Pikafish · NNUE
   *  11 MB"). Absent: the header shows the name alone. */
  readonly engineLabel?: CevalEngineLabel;
  /** The resource settings this engine honours. Absent: neither control shows. */
  readonly settings?: CevalEngineSettings;
}

/** Resource controls an engine can honour (#1285). Each is absent when the
 *  engine cannot change it at run time. */
export interface CevalEngineSettings {
  /** Search threads, 1 to `max`. */
  readonly threads?: { readonly max: number; readonly default: number };
  /** Hash sizes in MB the engine accepts, ascending. */
  readonly hashMb?: { readonly options: readonly number[]; readonly default: number };
}

/** Hash sizes offered, capped per engine by what its wasm memory can hold. */
export function hashOptions(maxMb: number): number[] {
  return [16, 32, 64, 128, 256, 512].filter((mb) => mb <= maxMb);
}

/** A requested thread count within what the engine offers; undefined when the
 *  engine offers none or the request names none. */
export function clampThreads(
  requested: number | undefined,
  settings: CevalEngineSettings | undefined,
): number | undefined {
  const offer = settings?.threads;
  if (!offer || requested === undefined || !Number.isFinite(requested)) return undefined;
  return Math.max(1, Math.min(offer.max, Math.round(requested)));
}

/** A requested hash size the engine accepts (the largest offered size not
 *  above it); undefined when the engine offers none or the request names none. */
export function pickHash(
  requested: number | undefined,
  settings: CevalEngineSettings | undefined,
): number | undefined {
  const offer = settings?.hashMb;
  if (!offer || requested === undefined || !Number.isFinite(requested)) return undefined;
  const fits = offer.options.filter((mb) => mb <= requested);
  return fits.length ? fits[fits.length - 1] : offer.options[0];
}

/** The Threads and Hash an engine was last told. */
export interface EngineResourceState {
  threads?: number;
  hashMb?: number;
}

/** Send Threads and Hash when a request asks for values other than the ones
 *  the engine holds, within what it offers (a Hash change clears the table, so
 *  nothing is re-sent unchanged). Call after `stop` and before `position`. */
export function applyResourceOptions(
  state: EngineResourceState,
  req: Pick<CevalRequest, 'threads' | 'hashMb'>,
  settings: CevalEngineSettings,
  send: (command: string) => void,
): void {
  const threads = clampThreads(req.threads, settings);
  if (threads !== undefined && threads !== state.threads) {
    state.threads = threads;
    send(`setoption name Threads value ${threads}`);
  }
  const hash = pickHash(req.hashMb, settings);
  if (hash !== undefined && hash !== state.hashMb) {
    state.hashMb = hash;
    send(`setoption name Hash value ${hash}`);
  }
}

/** Search threads a threaded engine may use: one core is left for the page,
 *  and at most eight (Pikafish's pthread pool; the same cap for FSF). */
export function defaultEngineThreads(hardwareConcurrency: number | undefined): number {
  const cores = hardwareConcurrency ?? 2;
  return Math.max(1, Math.min(8, cores - 1));
}

/** How an engine scores a position: an NNUE (with its download size when
 *  the client knows it), another neural net (KataGo's), a classical
 *  hand-written evaluation, or search alone (the Misty engines, which have no
 *  net). */
export interface CevalEngineLabel {
  readonly kind: 'nnue' | 'net' | 'classical' | 'search';
  /** Size of the net the browser loads, in bytes. Absent when the net is
   *  built into the engine binary. */
  readonly netBytes?: number;
}

/** How long a browser engine may take to answer `isready` (#1418). Past it the
 *  wait rejects, so the panel shows its error text instead of "loading" for
 *  good. Generous: the first `readyok` can follow a Hash allocation. */
export const ENGINE_READY_TIMEOUT_MS = 30_000;

/** The message an engine wait rejects with when it runs out of time. */
export function engineTimeoutMessage(engine: string, waitingFor: string): string {
  return `${engine}: timed out waiting for ${waitingFor}`;
}

/** `promise`, or a rejection with `message` once `ms` passes first. */
export function withEngineTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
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
