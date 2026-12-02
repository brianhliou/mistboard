// Shared client-engine (ceval) contract types. Extracted from ceval.ts so both the
// Fairy-Stockfish backend (ceval.ts) and the Misty wasm backend (misty-ceval.ts) can
// depend on the interface without a circular import (ceval.ts value-imports MistyCeval;
// misty-ceval.ts would otherwise type-import back from ceval.ts). ceval.ts re-exports
// everything here, so existing `from './ceval.js'` importers are unaffected.

import type { JieqiAdjudicationRule } from '@mistboard/game';

/** Variants a client engine can evaluate. `xiangqi` uses Pikafish,
 *  `fortressxiangqi`/`atomicxiangqi`/`crazyhousexiangqi`/`chess` use Fairy-Stockfish, `jieqi` uses
 *  PikaJieQi, `gomoku` uses Rapfi, and the remaining variants use Misty. createCeval() dispatches to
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
  | 'banqi'
  | 'jungleflip'
  | 'jungle';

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

/** Rapfi's synchronous worker searches use bounded nodes/time, never infinite. */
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
}

/** How an engine scores a position: a neural net (with its download size when
 *  the client knows it), a classical hand-written evaluation, or search alone
 *  (the Misty engines, which have no net). */
export interface CevalEngineLabel {
  readonly kind: 'nnue' | 'classical' | 'search';
  /** Size of the net the browser loads, in bytes. Absent when the net is
   *  built into the engine binary. */
  readonly netBytes?: number;
}
