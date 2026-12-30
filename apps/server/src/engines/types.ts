import type { Color, GameEvent, GameSpecId, GameState, Move, RapfiEngineId } from '@mistboard/game';
import type { LiveEngineReservationHolder } from '../server-live-engine-reservations.js';

export type EngineKind = 'builtin' | 'typescript-bundle' | 'wasm' | 'container';

/**
 * The fixed set of engine ids known to this worker. Every registry entry is
 * keyed by one of these, every id literal (defaults, the prod-playable set,
 * fallback ids) is checked against this union at compile time — so a typo or a
 * dropped entry fails `tsc`, not just a runtime `loadEngine` throw. External
 * ids (DB rows, client requests, env overrides) stay `string` until validated
 * through the registry.
 */
export type EngineId =
  // builtin (in-process TypeScript)
  | 'builtin-capture-seeker'
  | 'builtin-random-legal'
  // python-subprocess (dark chess + variant Misty builds)
  | 'python-tier1-v0.9.5'
  | 'python-tier1-current'
  | 'python-v2-current'
  | 'python-v2-strongest'
  | 'python-v2-faithful'
  | 'python-v2-kingsafe'
  | 'python-v2-adaptive'
  | 'python-v2-nocarry'
  | 'python-v2-v1.0'
  | 'python-v2-v1.1'
  | 'python-v2-v1.2'
  | 'python-v2-v1.3'
  | 'python-v2-v1.4'
  | 'python-v2-v1.5'
  | 'python-v2-v1.6'
  | 'python-fdx-v1.0'
  | 'python-fdx-v1.1'
  | 'python-fdx-v1.2'
  | 'python-fdx-v1.3'
  | 'python-fdx-v1.4'
  | 'python-tier1-v0.9.1'
  | 'python-tier1-v0.8.9'
  | 'python-tier1-v0.7.22'
  | 'python-tier1-v0.7.0'
  | 'python-random-legal'
  // Fairy-Stockfish (standard Xiangqi human-strength profiles)
  | `fairy-stockfish-xiangqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  // Uniformly-random legal-move xiangqi bot (calibration floor / 0-Elo anchor)
  | 'random-legal-xiangqi'
  | 'fairy-stockfish-xiangqi-worst'
  // Fairy-Stockfish (Fortress Xiangqi ladder) + its random floor
  | `fairy-stockfish-fortress-xiangqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'random-legal-fortress-xiangqi'
  // Fairy-Stockfish (Duck Xiangqi ladder) + its random floor
  | `fairy-stockfish-duck-xiangqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'random-legal-duck-xiangqi'
  | 'misty-duck-xiangqi-level-8'
  // Fairy-Stockfish (Atomic Xiangqi ladder) + its random floor
  | `fairy-stockfish-atomic-xiangqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'random-legal-atomic-xiangqi'
  // Fairy-Stockfish (Crazyhouse Xiangqi ladder, stock binary) + its random floor
  | `fairy-stockfish-crazyhouse-xiangqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'random-legal-crazyhouse-xiangqi'
  // Pikafish (Jieqi): the ladder, level 8 (strongest), two retired tiers, the random floor
  | `pikafish-jieqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7}`
  | 'random-legal-jieqi'
  | 'pikafish-jieqi-amateur'
  | 'pikafish-jieqi-strong'
  | 'pikafish-jieqi-strongest'
  // AB-JChess (Jieqi): the top slot above level 8
  | 'ab-jchess-jieqi'
  // jqe (Jieqi): one rung under AB-JChess, held behind MISTBOARD_JQE_ENABLED
  | 'jqe-jieqi'
  // Pikafish (standard Xiangqi)
  | `pikafish-xiangqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'pikafish-xiangqi-amateur'
  | 'pikafish-xiangqi-strong'
  | 'pikafish-xiangqi-strongest'
  // MistyBanqi (Banqi)
  | 'misty-banqi'
  | `misty-banqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 8}`
  | 'random-legal-banqi'
  | 'misty-banqi-amateur'
  | 'misty-banqi-strong'
  | 'misty-banqi-strongest'
  // Hidden FFQ playtest ladder (L1 random). level-5..8 are retired rungs of the
  // eight-level ladder, kept for the games that name them (#1331).
  | `misty-ffq-banqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | `misty-ffq-banqi-classical-level-${5 | 6 | 7}`
  // Three Kingdoms banqi: historical bot and the admin-playtest ladder (L1 random).
  | 'misty-three-kingdoms-banqi'
  | `misty-three-kingdoms-banqi-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  // Fairy-Stockfish (Mini Xiangqi)
  // MistyJungleFlip (Flip Jungle)
  | 'misty-jungle-flip'
  | `misty-jungle-flip-level-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
  | 'random-legal-jungle-flip'
  // MistyJungle Rust tiers (Jungle): level 2 is the one offered bot, 1 and 3 retired
  | `misty-jungle-level-${1 | 2 | 3}`
  | `misty-jungle-classical-level-${1 | 2 | 3 | 4 | 5 | 6}`
  // KataGo-AnimalChess (Jungle): the top seat above Misty (jungle-katago-engine.ts)
  | 'katago-jungle'
  | RapfiEngineId
  | 'random-legal-gomoku';

/**
 * A seat's client id that denotes a registered engine. Superset of `EngineId`
 * with the legacy `'random-engine'` alias the picker still resolves to the
 * default engine. This is the narrowing target of the engine-client-id guards.
 */
export type EngineClientId = EngineId | 'random-engine';

export type EngineMoveContext = {
  baseThinkTimeMs?: number;
  clockRemainingMs?: number;
  /**
   * The room holding this game's engine-service seat. A turn the worker
   * rejects for an unknown seat (it restarted) renews the seat and writes the
   * new id back here (#477).
   */
  engineReservation?: LiveEngineReservationHolder;
  /** False once the game no longer needs its seat; a late renewal is released. */
  engineReservationStillNeeded?: () => boolean;
  events?: GameEvent[];
  state: GameState;
  color: Color;
  incrementMs?: number;
  legalMoves: Move[];
  roomId?: string;
  seed: bigint;
  ply: number;
};

export type EngineMoveScore = {
  move: Move;
  score: number;
  reason: string;
};

export type EngineMoveDecision = {
  move: Move;
  scores: EngineMoveScore[];
  thinkTimeMs?: number;
  // Opaque per-move engine telemetry (e.g. v2 belief size, GT-CFR iters, full
  // move ranking) for the live-engine-decision debug artifact. Optional;
  // non-remote engines don't set it.
  diagnostics?: Record<string, unknown>;
};

export type EngineLivePolicy = {
  timeoutMs?: number;
  fallbackEngineId?: EngineId | null;
};

/**
 * Discriminated union over `config.kind` — the runtime family discriminator
 * (distinct from `EngineDefinition.kind`, which is the deploy shape). Only
 * `.kind` is read in TypeScript (to route the move to the python worker vs the
 * in-process path); the remaining fields are catalog metadata serialized into
 * `engine_versions.config` and kept in sync with the engine-side tiers. Each
 * distinct config shape is a named member so the fields can no longer be
 * silently misspelled or cross-contaminated.
 */
export type EngineConfigKind =
  | 'builtin'
  | 'python-subprocess'
  | 'fairy-stockfish'
  | 'pikafish'
  | 'pikafish-xiangqi'
  | 'banqi-uci'
  | 'three-kingdoms-banqi-uci'
  | 'ffq-banqi-uci'
  | 'jungle-flip-uci'
  | 'misty-duck-uci'
  | 'jungle-uci'
  | 'katago-gtp'
  | 'rapfi-gomocup';

/** In-process TypeScript baseline engines (capture-seeker, random-legal). */
export type BuiltinEngineConfig = {
  kind: 'builtin';
  strategy: string;
  version: number;
};

/**
 * Python-worker engines (dark chess + variant Misty builds). `config` /
 * `config_hash` / `engine_pin` are absent on the bare random-legal baseline;
 * `version` is numeric there and a semver-ish string elsewhere.
 */
export type PythonSubprocessEngineConfig = {
  kind: 'python-subprocess';
  strategy: string;
  version: string | number;
  config?: string;
  config_hash?: string;
  engine_pin?: string;
};

/** Fairy-Stockfish UCI engines (Mini Xiangqi, Xiangqi ladder). */
export type FairyStockfishEngineConfig = {
  kind: 'fairy-stockfish';
  skill: number;
  movetime_ms: number;
  depth?: number;
  nodes?: number;
  hash_mb?: number;
  /** NNUE net file name when the rung runs a net; absent means classical eval. */
  nnue?: string;
};

/** Pikafish jieqi UCI engines. `depth` is uncapped (absent) on the top tier. */
export type PikafishEngineConfig = {
  kind: 'pikafish';
  movetime_ms: number;
  depth?: number;
};

/** Mainline Pikafish standard-Xiangqi tiers, reproducibly limited by nodes. */
export type PikafishXiangqiEngineConfig = {
  kind: 'pikafish-xiangqi';
  nodes: number;
  movetime_ms: number;
  version: string;
};

/**
 * MistyBanqi standalone Rust αβ+TT UCI engine tiers. `nodes` is the strength
 * dial and `movetime_ms` the latency cap, matching `BanqiEngineTier`. `nodes`
 * is absent on the three RETIRED tiers (amateur/strong/strongest), which really
 * were movetime-only searches before the 2026-06-18 collapse to one
 * node-budgeted bot — those entries describe what actually ran and must stay
 * movetime-only.
 */
export type BanqiUciEngineConfig = {
  kind: 'banqi-uci';
  /** Absent on retired historical configurations. */
  evaluation?: 'classical' | 'nnue';
  movetime_ms: number;
  nodes?: number;
  noise?: number;
  noiseDepth?: number;
};

/** MistyJungleFlip standalone Rust αβ+Star1+TT UCI engine. */
export type JungleFlipUciEngineConfig = {
  kind: 'jungle-flip-uci';
  /** Absent on historical classical configurations. */
  evaluation?: 'classical' | 'nnue';
  nodes: number;
  movetime_ms: number;
  noise?: number;
  noiseDepth?: number;
};

/** Misty's Duck Xiangqi engine (duck-xiangqi-misty-engine.ts): always on its net. */
export type MistyDuckUciEngineConfig = {
  kind: 'misty-duck-uci';
  evaluation: 'nnue';
  nodes: number;
  movetime_ms: number;
};

/** TK node-budget ladder. NNUE requires EvalFile; Mix requires advertised ChanceMix. */
export type ThreeKingdomsBanqiUciEngineConfig = {
  kind: 'three-kingdoms-banqi-uci';
  nodes: number;
  movetime_ms: number;
  evaluation: 'classical' | 'nnue';
  chance?: 'mix';
};

/** MistyJungle standalone Rust UCI engine tiers (jungle-engine.ts JUNGLE_RUST_TIER_LIST). */
export type JungleUciEngineConfig = {
  kind: 'jungle-uci';
  nodes: number;
  movetime_ms: number;
  depth?: number;
  noise?: number;
};

/** KataGo-AnimalChess over GTP (jungle-katago-engine.ts KATAGO_JUNGLE_TIER_LIST):
 *  a visit budget per stage of the two-stage move, under a whole-move ceiling. */
export type KatagoGtpEngineConfig = {
  kind: 'katago-gtp';
  visits: number;
  movetime_ms: number;
};

// FFQ provisional classical node-budget ladder (#809).
export type FFQBanqiUciEngineConfig = { kind: 'ffq-banqi-uci'; nodes: number; movetime_ms: number };

/** Native Gomocup serving policy, distinct from the browser WASM build. */
export type RapfiGomocupEngineConfig = {
  kind: 'rapfi-gomocup';
  version: string;
  source_ref: string;
  network: string;
  net_sha256: string;
  threads: 1;
  hash_bytes: number;
  rule: 0;
  process: 'fresh-per-move';
  clock_policy: 'live-bot-move-time-v1';
  movetime_ms: number;
  nodes?: number;
} & (
  | {
      selection: 'native-best';
      candidateCount?: never;
      evalMargin?: never;
      bestRate?: never;
      seed_policy?: never;
    }
  | {
      selection: 'seeded-candidates-v1';
      candidateCount: number;
      evalMargin: number;
      bestRate?: number;
      seed_policy: 'game-absolute-ply-v1';
    }
);

export type EngineConfig =
  | BuiltinEngineConfig
  | PythonSubprocessEngineConfig
  | FairyStockfishEngineConfig
  | PikafishEngineConfig
  | PikafishXiangqiEngineConfig
  | BanqiUciEngineConfig
  | FFQBanqiUciEngineConfig
  | ThreeKingdomsBanqiUciEngineConfig
  | JungleFlipUciEngineConfig
  | MistyDuckUciEngineConfig
  | JungleUciEngineConfig
  | KatagoGtpEngineConfig
  | RapfiGomocupEngineConfig;

export type EngineDefinition = {
  id: EngineId;
  engineId: string;
  engineName: string;
  name: string;
  kind: EngineKind;
  configHash: string;
  playSignature: string;
  config: EngineConfig;
  livePolicy?: EngineLivePolicy;
  notes?: string;
  /**
   * Game variant this engine plays (e.g. 'dark-xiangqi'). Absent ⇒ dark
   * chess (the default). Drives the worker `--game` flag and the request's
   * gameSpecId so the engine interprets the right board geometry + piece set.
   */
  gameSpecId?: GameSpecId;
  chooseMove?: (context: EngineMoveContext) => EngineMoveDecision;
};
