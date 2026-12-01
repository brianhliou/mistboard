// Fairy-Stockfish move provider for Duck Xiangqi (9x10 xiangqi + Duck Chess's
// shared, uncapturable blocker).
//
// FSF plays it from a custom variants.ini (duck-xiangqi.ini) on a PATCHED
// binary, and the patch is not optional: stock Fairy-Stockfish compiles
// MAX_MOVES = 1024, while a turn here is a piece move AND a duck placement, so
// the opening array alone generates 2,554 legal turns and random play peaks near
// 4,901. Overflowing that buffer is a stack smash inside MovePicker. The build
// (railpack) is gated on perft(1) = 2554 against this .ini, which is the kernel's
// own count for the opening array, so the gate asserts agreement with the rules
// the server enforces rather than merely that the binary runs. See
// fairy-stockfish-duck-xiangqi.ref for the full rationale.
//
// Structurally this mirrors the Fortress Xiangqi provider (per-tier warm FSF
// session, node+skill tiers, custom variant via VariantPath). Engine ids follow
// the Fairy-Stockfish naming (fairy-stockfish-duck-xiangqi-*); public bot
// identities live in first-party-bots.ts, separate from the executable engine id.
//
// The process lifecycle (spawn/parse/timeout/kill + the concurrency pool) is the
// shared `uci-engine-harness`; this file is just the Duck Xiangqi config + tiers.

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  resolveFsfVariantIniPath,
  splitFairyStockfishCommands,
  UciEnginePool,
  UciEngineSession,
  type UciEval,
  UciWarmSessionCache,
} from './uci-engine-harness.js';

const VARIANT = 'duckxiangqi';
const VARIANT_INI = 'duck-xiangqi.ini';

// Uniformly-random legal mover: the calibration floor / 0-Elo anchor for the
// duck ladder. EvE-only, never in DUCK_XIANGQI_PLAYABLE_ENGINES.
export const DUCK_XIANGQI_RANDOM_ENGINE_ID = 'random-legal-duck-xiangqi';
export const DUCK_XIANGQI_RANDOM_ENGINE_VERSION = 'random-legal-v1';

export const DUCK_XIANGQI_DEFAULT_ENGINE_ID = 'fairy-stockfish-duck-xiangqi-level-4';

// Engine BUILD version recorded per PvE game. Bump on any engine/config change
// (the .ini, the tier table, the pinned ref, or the patch).
// 0.1.0: first live ladder — eight node-anchored classical rungs on the patched
//        duck binary, warm sessions, no EvE entry and no published ratings.
// 0.2.0: D5 changed. The generals may now face, and a general may fly down a
//        clear file and capture the other one. Same ref, new patch: the
//        prohibition went back to upstream's `count<KING>()` guard and the
//        capture is generated in movegen instead. This plays a different game
//        from 0.1.0, so any 0.1.0 result is not comparable.
// 0.3.0: pseudo_legal() accepts the flying capture. The search found it, stored
//        it as the TT move, then rejected that move on the next visit and never
//        searched it again, so from depth 6 up the engine scored leaving the
//        file open as safe and lost won games to it (#468). Same rules as
//        0.2.0, stronger play: 0.2.0 results are comparable as games, not as
//        strength.
// 0.3.1: the .ini sets nMoveRule = 60. FSF's default drew at 100 quiet plies,
//        the kernel at 120, and in between the engine scored every move 0 and
//        could hang its general (#472). Same play before ply 100.
export const DUCK_XIANGQI_FSF_ENGINE_VERSION = '0.3.1';

/**
 * Short form of the Fairy-Stockfish commit prod builds for this provider. MUST
 * be a prefix of the first line of fairy-stockfish-duck-xiangqi.ref (the railpack
 * build step checks that commit out); duck-xiangqi-fsf-engine-ref.test.ts fails
 * the build if the two drift.
 *
 * The ref alone does not identify this engine: the binary is that commit PLUS
 * fairy-stockfish-duck-xiangqi.patch, and a change to either plays a different
 * game. DUCK_XIANGQI_FSF_PATCH_SHA256 pins the other half.
 */
export const DUCK_XIANGQI_FSF_ENGINE_REF = '1b5bdd40';

/**
 * sha256 of fairy-stockfish-duck-xiangqi.patch, the second half of this engine's
 * build identity. The patch raises MAX_MOVES to 8192, lowers MAX_PLY to 100, and
 * generates the flying general as a CAPTURE when the general is non-royal
 * (walling forbids a royal king, and upstream only knows the rule as a
 * prohibition, which needs check to make sense). Editing it without moving this
 * digest would let a rated identity silently change how it plays; the ref test
 * is what catches that.
 */
export const DUCK_XIANGQI_FSF_PATCH_SHA256 =
  'f563b5aa155fb0443fa40ff711324e6909617a7a1dcd69c72a9cf5a615df2223';

export type DuckXiangqiEngineTier = {
  id: string;
  name: string;
  /** Stockfish `Skill Level` (-20..20); 20 is full strength. */
  skill: number;
  /** Node budget: the CPU-independent strength anchor for this rung. */
  nodes: number;
  /**
   * Latency ceiling handed to the clock-aware allocator (budgetForMove), NOT a
   * fixed think. It only needs to be generous enough that the node budget binds
   * on the slow prod vCPU.
   */
  movetimeMs: number;
};

// Eight rungs, the same skill ladder the xiangqi and fortress FSF bots use, with
// a NODE budget as the strength anchor so a rung plays the same game on a laptop
// and on prod's slower vCPU. A movetime-only limit would make each rung's
// strength whatever the deploy box happened to deliver that day.
//
// The node budgets are LOWER than fortress's at the same level, and that is
// measured rather than cautious. Duck Xiangqi's root branching factor is ~2,554
// against fortress's few dozen, and the classical search on this binary managed
// ~150k nps deep (~300k shallow) on an M-series laptop, 2026-09-09:
//
//     3k nodes -> depth 2 (~10 ms)      100k -> depth 7 (~660 ms)
//    25k nodes -> depth 4 (~80 ms)      300k -> depth 9 (~2.1 s)
//     1M nodes -> depth 10 (~5.4 s)
//
// A 1M-node top rung (xiangqi Level 8's budget) would therefore cost ~13 s on a
// vCPU 2.5x slower than the laptop, which no offered pace can pay. In live
// self-play on a warm session (where the hash carries over between plies) the
// 300k rung actually reached its budget in 1.1-1.6 s at depth 8-10, so ~4 s on
// prod: the node budget stays the binding limit and the 6 s ceiling stays a
// latency guard.
//
// NO NNUE anywhere on this ladder: the only xiangqi net we ship is a
// standard-xiangqi net and it does not describe this variant, so every rung runs
// the classical eval, forced explicitly so a binary that gains a default net
// cannot silently substitute it.
const DUCK_XIANGQI_ENGINE_TIERS = [
  {
    id: 'fairy-stockfish-duck-xiangqi-level-1',
    name: 'Fairy-Stockfish Level 1',
    skill: -9,
    // One full depth-1 pass over the ~2,554 root turns costs ~2,745 nodes, so a
    // smaller budget would cut the root scan itself in half and make the rung's
    // move an artifact of move ordering rather than of its skill setting.
    nodes: 3_000,
    movetimeMs: 300,
  },
  {
    id: 'fairy-stockfish-duck-xiangqi-level-2',
    name: 'Fairy-Stockfish Level 2',
    skill: -5,
    nodes: 6_000,
    movetimeMs: 300,
  },
  {
    id: 'fairy-stockfish-duck-xiangqi-level-3',
    name: 'Fairy-Stockfish Level 3',
    skill: -1,
    nodes: 12_000,
    movetimeMs: 400,
  },
  {
    id: DUCK_XIANGQI_DEFAULT_ENGINE_ID,
    name: 'Fairy-Stockfish Level 4',
    skill: 3,
    nodes: 25_000,
    movetimeMs: 600,
  },
  {
    id: 'fairy-stockfish-duck-xiangqi-level-5',
    name: 'Fairy-Stockfish Level 5',
    skill: 8,
    nodes: 50_000,
    movetimeMs: 900,
  },
  {
    id: 'fairy-stockfish-duck-xiangqi-level-6',
    name: 'Fairy-Stockfish Level 6',
    skill: 12,
    nodes: 100_000,
    movetimeMs: 2_000,
  },
  {
    id: 'fairy-stockfish-duck-xiangqi-level-7',
    name: 'Fairy-Stockfish Level 7',
    skill: 16,
    nodes: 175_000,
    movetimeMs: 3_500,
  },
  {
    id: 'fairy-stockfish-duck-xiangqi-level-8',
    name: 'Fairy-Stockfish Level 8',
    skill: 20,
    nodes: 300_000,
    // Ceiling, not fixed think: ~2.1 s on a laptop, an estimated ~5 s on prod's
    // shared vCPU, so the node budget stays the binding limit on every offered
    // pace except severe time pressure, where the allocator shrinks the movetime
    // and the rung plays weaker but solvent.
    movetimeMs: 6_000,
  },
] as const satisfies readonly DuckXiangqiEngineTier[];

export const DUCK_XIANGQI_PLAYABLE_ENGINES: readonly DuckXiangqiEngineTier[] =
  DUCK_XIANGQI_ENGINE_TIERS;

const DUCK_XIANGQI_ENGINE_BY_ID: ReadonlyMap<string, DuckXiangqiEngineTier> = new Map(
  DUCK_XIANGQI_ENGINE_TIERS.map((engine) => [engine.id, engine]),
);

// Small FSF slot pool, separate from the other variants. Promote to a shared
// pool only under real concurrent load.
const fsfPool = new UciEnginePool({
  name: 'duck-xiangqi-fsf',
  maxProcessesEnvVar: 'MISTBOARD_DUCK_XIANGQI_FSF_MAX_PROCESSES',
  queueTimeoutEnvVar: 'MISTBOARD_DUCK_XIANGQI_FSF_QUEUE_TIMEOUT_MS',
  queueTimeoutMessage: 'duck-xiangqi fsf concurrency queue timed out',
});

// Dedicated ANALYSIS pool (the xiangqi #168 pattern, as fortress has it): a
// whole-game sweep holds one persistent engine process for its full duration,
// which on the live pool would pin a bot-move slot for minutes. One slot by
// default (analysis is a batch workload) and a generous queue timeout so queued
// sweep jobs wait instead of shedding.
const analysisPool = new UciEnginePool({
  name: 'duck-xiangqi-fsf-analysis',
  maxProcessesEnvVar: 'MISTBOARD_DUCK_XIANGQI_FSF_ANALYSIS_MAX_PROCESSES',
  queueTimeoutEnvVar: 'MISTBOARD_DUCK_XIANGQI_FSF_ANALYSIS_QUEUE_TIMEOUT_MS',
  defaultMaxProcesses: 1,
  defaultQueueTimeoutMs: 30_000,
  queueTimeoutMessage: 'duck-xiangqi analysis queue timed out',
});

// Parked engine processes between moves; the pool above still caps how many
// searches run at once, so live sessions never exceed its slots.
const warmSessions = new UciWarmSessionCache({ name: 'duck-xiangqi-fsf' });

/** Point-in-time warm-session counters (spawned/reused/idle) for diagnostics. */
export function duckXiangqiFsfWarmSessionStats() {
  return warmSessions.stats();
}

export function duckXiangqiEngineTierFor(
  engineId: string | undefined,
): DuckXiangqiEngineTier | null {
  if (!engineId) return null;
  return DUCK_XIANGQI_ENGINE_BY_ID.get(engineId) ?? null;
}

export function duckXiangqiEngineDisplayName(engineId: string): string {
  return duckXiangqiEngineTierFor(engineId)?.name ?? engineId;
}

export function isDuckXiangqiEngineClientId(clientId: string | undefined): boolean {
  return duckXiangqiEngineTierFor(clientId) !== null;
}

export function duckXiangqiEngineVersion(clientId: string | undefined): string | null {
  return isDuckXiangqiEngineClientId(clientId) ? DUCK_XIANGQI_FSF_ENGINE_VERSION : null;
}

// duck-xiangqi.ini lives in src/; tsc does not copy it to dist/, so look in both
// the tsx-dev (src) and built (dist -> ../src) locations.
export function duckXiangqiVariantIniPath(): string {
  return resolveFsfVariantIniPath(VARIANT_INI);
}

/**
 * Resolve the Duck Xiangqi FSF binary: explicit env override, else the
 * railpack-built `/app/bin/fairy-stockfish-duck-xiangqi` (or its cwd-relative dev
 * twin). Throws when none of them exist.
 *
 * Deliberately NO fallback to the shared `fairyStockfishPath()`, unlike the
 * xiangqi provider. A stock FSF build compiles MAX_MOVES = 1024 against this
 * variant's 4,901-turn peak, so the fallback would not be a weaker engine, it
 * would be a stack smash in MovePicker (SIGSEGV, corrupted backtrace) or, if it
 * survived, a legal-move set that is not this game. Failing here surfaces a
 * missing binary as a missing binary — which is also what engine-boot-check.ts
 * probes for at startup.
 */
export function duckXiangqiFsfPath(): string {
  const explicit = process.env.MISTBOARD_FSF_DUCK_XIANGQI_PATH;
  if (explicit) {
    const resolved = resolve(explicit);
    if (!existsSync(resolved)) {
      throw new Error(
        `MISTBOARD_FSF_DUCK_XIANGQI_PATH points at ${resolved} but the binary does not exist`,
      );
    }
    return resolved;
  }
  for (const candidate of [
    resolve(process.cwd(), 'bin', 'fairy-stockfish-duck-xiangqi'),
    '/app/bin/fairy-stockfish-duck-xiangqi',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    'Duck Xiangqi Fairy-Stockfish binary not found (looked for bin/fairy-stockfish-duck-xiangqi ' +
      'and /app/bin/fairy-stockfish-duck-xiangqi). Set MISTBOARD_FSF_DUCK_XIANGQI_PATH. The ' +
      'shared Fairy-Stockfish build is NOT a substitute: it cannot play this variant.',
  );
}

/**
 * Resolve the engine tier, take a concurrency slot, and ask FSF for a move given
 * the turn history from the start position in FSF's own encoding (one comma-joined
 * token per turn — see server-duck-xiangqi-engine.ts for the spelling). Returns the
 * whole search summary so the per-move decision artifact can record what the search
 * actually consumed against the rung's node budget.
 */
export async function duckXiangqiLiveEngineMove(
  engineId: string,
  moves: string[],
  opts: { movetimeMs?: number } = {},
): Promise<UciEval> {
  const tier = duckXiangqiEngineTierFor(engineId);
  if (!tier) throw new Error(`unknown Duck Xiangqi engine: ${engineId}`);
  const release = await fsfPool.acquire();
  try {
    const bin = duckXiangqiFsfPath();
    const movetimeMs = opts.movetimeMs ?? tier.movetimeMs;
    const { init, position, go } = splitFairyStockfishCommands({
      moves,
      variant: VARIANT,
      iniPath: duckXiangqiVariantIniPath(),
      skill: tier.skill,
      nodes: tier.nodes,
      // Explicit, not inherited: this build is compiled with nnue=yes and the
      // only net in the image is a standard-xiangqi net. Forcing classical is the
      // output gate that stops a silent substitution.
      eval: 'classical',
      movetimeMs,
    });
    // Warm session per tier. This is a from-source binary and the sibling xiangqi
    // build takes ~4.3 s just to start in the prod container, which a
    // spawn-per-move loop charges to the bot's clock on every ply. `init` is the
    // cache key, so tiers never share a process (different Skill Level).
    //
    // `splitFairyStockfishCommands` is also what makes the two ordering hazards
    // of this variant unreachable: it emits VariantPath BEFORE UCI_Variant, and
    // it always emits an explicit `position …`. Without the latter the engine
    // keeps the chess position it booted with — perft reads 20 instead of 2554 —
    // while still reporting the variant as loaded.
    return await warmSessions.withSession(
      { bin, initCommands: init, name: `duck-xiangqi-fsf:${tier.id}` },
      (session) =>
        session.evalPosition({
          positionCommand: position,
          goCommand: go,
          timeoutMs: movetimeMs + 4000,
          timeoutMessage: 'duck-xiangqi fsf move timed out',
        }),
    );
  } finally {
    release();
  }
}

// ── Whole-game analysis (fixed-depth eval, NOT the playable tier) ─────────────

/**
 * Fixed-depth analysis eval. Lower than the other Fairy-Stockfish variants' 12
 * on purpose: a duck turn is a piece move AND a duck placement, so the root has
 * ~2,500 turns where xiangqi has ~44 and each ply of depth costs far more.
 * Measured 2026-11-28 on a 70-turn engine-played line (Apple silicon, classical
 * eval, one persistent process): depth 8 analyses the 71 positions in 35.8 s
 * (median 437 ms, max 1.6 s), depth 10 in 133 s. Crazyhouse Xiangqi at its
 * depth 12 takes 36.3 s on the same kind of line and Fortress 9.0 s, so depth 8
 * keeps a duck game inside the range the site already serves.
 */
export const DUCK_XIANGQI_ANALYSIS_DEPTH = 8;

// The cache engine_id for the analysis sweep. Deliberately NOT a playable tier id
// (those key on strength, irrelevant to a fixed-depth eval); version-suffixed so
// an engine/.ini change invalidates the cached evals.
export const DUCK_XIANGQI_ANALYSIS_ENGINE_ID = `fairy-stockfish-duck-xiangqi-analysis@${DUCK_XIANGQI_FSF_ENGINE_VERSION}`;

export type DuckXiangqiPositionEval = {
  /** Centipawns from RED's POV (positive = Red better); null when mate is set. */
  cp: number | null;
  /** Signed moves-to-mate from RED's POV; null otherwise. */
  mate: number | null;
  /** Best turn in FSF's own token (`b3e3,e3h9`); the route converts it to a review key. */
  best: string | null;
  /** Principal variation in FSF tokens, converted by the route like `best`. */
  pv?: string[];
  depth: number;
};

// Normalize a side-to-move UCI eval to RED's POV. Red moves first, so Black is to
// move after an odd number of plies; flip the sign then. `mate 0` (side to move
// has lost: its general was captured, or it has no turn) can't carry a sign, so
// encode it as a decisive cp for the other side.
function redPovEval(evaluation: UciEval, plyCount: number): DuckXiangqiPositionEval {
  const sign = plyCount % 2 === 0 ? 1 : -1;
  const pv = evaluation.pv?.length ? { pv: evaluation.pv } : {};
  if (evaluation.mate === 0) {
    return { cp: sign * -30000, mate: null, best: evaluation.best, depth: evaluation.depth };
  }
  return {
    cp: evaluation.cp == null ? null : evaluation.cp * sign,
    mate: evaluation.mate == null ? null : evaluation.mate * sign,
    best: evaluation.best,
    ...pv,
    depth: evaluation.depth,
  };
}

/**
 * Run `fn` with a position evaluator backed by ONE persistent Fairy-Stockfish
 * process: the binary spawn and variant setup happen once for the whole sweep,
 * then each position is a `position startpos moves …` + `go depth N` round-trip.
 * `moves` are FSF tokens (duckXiangqiAnalysisFsfMoves, which spells a general
 * capture the way FSF accepts it). Classical eval is forced for the same reason
 * the live provider forces it: the image's only net is a standard-xiangqi one.
 * Holds one DEDICATED analysis-pool slot, so a sweep never competes with live
 * bot moves; the session is always killed on the way out.
 */
export async function withDuckXiangqiAnalysisSession<T>(
  fn: (evaluate: (moves: string[]) => Promise<DuckXiangqiPositionEval>) => Promise<T>,
  opts: { depth?: number } = {},
): Promise<T> {
  const depth = Math.max(1, Math.floor(opts.depth ?? DUCK_XIANGQI_ANALYSIS_DEPTH));
  const release = await analysisPool.acquire();
  try {
    const { init } = splitFairyStockfishCommands({
      moves: [],
      variant: VARIANT,
      iniPath: duckXiangqiVariantIniPath(),
      eval: 'classical',
      movetimeMs: 0,
    });
    const session = new UciEngineSession({
      bin: duckXiangqiFsfPath(),
      name: 'duck-xiangqi-fsf-analysis',
      initCommands: init,
    });
    try {
      await session.ready();
      return await fn(async (moves) => {
        const evaluation = await session.evalPosition({
          positionCommand:
            moves.length > 0 ? `position startpos moves ${moves.join(' ')}` : 'position startpos',
          goCommand: `go depth ${depth}`,
          // Depth 8 peaked at 1.6 s here; a slower vCPU gets ample headroom.
          timeoutMs: 30_000,
          timeoutMessage: 'duck-xiangqi analysis eval timed out',
        });
        return redPovEval(evaluation, moves.length);
      });
    } finally {
      session.close();
    }
  } finally {
    release();
  }
}
