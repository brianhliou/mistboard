// Misty move provider for Duck Xiangqi: our own engine (Rust, split-ply
// alpha-beta with a small neural evaluation), driven over UCI as a subprocess
// like the other Misty boards.
//
// It is a SECOND family beside the Fairy-Stockfish ladder, not a replacement
// (duck-xiangqi-fsf-engine.ts, duck-xiangqi-engines.ts), and today it has one
// level, 8. Nothing here assumes levels below it exist.
//
// THE NET. The binary boots with a hand-written evaluation and keeps it when a
// net fails to load: `setoption name Eval value net:<file>` answers
// `info string Eval net:<file>` on success and `info string bad Eval: ...`
// otherwise, and either way the engine goes on to answer `readyok` and play.
// That fallback is a different, unmeasured bot under this level's name, so a
// session counts as ready only once it has printed the success line for exactly
// the file configured (requiredInitLines, uci-engine-harness.ts). There is no
// hand-evaluation tier and no retry on one.
//
// THE FILES. MISTBOARD_MISTY_DUCK_ENGINE_PATH names the binary, else
// bin/duck-xiangqi-engine or /app/bin/duck-xiangqi-engine.
// MISTBOARD_MISTY_DUCK_NET names the net and has no default. Missing either one
// the level is not offered anywhere, and the Fairy-Stockfish ladder is untouched.

import { accessSync, constants, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { type DuckXiangqiPositionEval, duckXiangqiRedPovEval } from './duck-xiangqi-fsf-engine.js';
import {
  UciEnginePool,
  UciEngineSession,
  type UciEval,
  UciWarmSessionCache,
} from './uci-engine-harness.js';

/**
 * The engine build recorded per game and in the registry's configHash: the
 * crate version its `id name` line carries, and the source commit. Bump it with
 * the asset pin (scripts/fetch-private-net.sh, duck-xiangqi-engine).
 */
export const MISTY_DUCK_ENGINE_VERSION = '0.1.0-c35c469';
/** The net this level plays on: the first 8 of its sha256 (scripts/fetch-private-net.sh). */
export const MISTY_DUCK_NET_VERSION = '1ffb88d8';

export type MistyDuckEngineTier = {
  id: 'misty-duck-xiangqi-level-8';
  name: string;
  level: number;
  /** Node budget: the CPU-independent strength anchor. */
  nodes: number;
  /** Latency ceiling handed to the clock-aware allocator, not a fixed think. */
  movetimeMs: number;
  evaluation: 'nnue';
};

// 1.5M nodes took 0.55 to 0.75 s a move over a 40-ply self-play line on an
// M-series Mac (2.0M to 2.6M nodes a second, depth 9 with its duck placements,
// 2026-12-30), so about 1.4 to 1.9 s on a prod CPU 2.5 times slower. The 4 s
// ceiling is a latency guard: it stays clear of that budget on a healthy clock,
// and the shared allocator shrinks it when the clock is short.
export const MISTY_DUCK_PLAYABLE_ENGINES: readonly MistyDuckEngineTier[] = [
  {
    id: 'misty-duck-xiangqi-level-8',
    name: 'Misty Level 8',
    level: 8,
    nodes: 1_500_000,
    movetimeMs: 4_000,
    evaluation: 'nnue',
  },
];

// The hash table fills to under 10% in one search at this budget, so the
// engine's own default size is ample; stated so a changed default cannot move it.
const HASH_MB = 64;

export function mistyDuckEngineTierFor(engineId: string | undefined): MistyDuckEngineTier | null {
  return MISTY_DUCK_PLAYABLE_ENGINES.find((tier) => tier.id === engineId) ?? null;
}

function usableFile(path: string, mode: number): string | null {
  const resolved = resolve(path);
  try {
    accessSync(resolved, mode);
    const stat = statSync(resolved);
    return stat.isFile() && stat.size > 0 ? resolved : null;
  } catch {
    return null;
  }
}

/** The engine binary; throws when it is not installed. */
export function mistyDuckEnginePath(): string {
  const explicit = process.env.MISTBOARD_MISTY_DUCK_ENGINE_PATH;
  const candidates = explicit
    ? [explicit]
    : [resolve(process.cwd(), 'bin', 'duck-xiangqi-engine'), '/app/bin/duck-xiangqi-engine'];
  for (const candidate of candidates) {
    const found = usableFile(candidate, constants.X_OK);
    if (found) return found;
  }
  throw new Error(
    `Misty Duck Xiangqi engine not found (looked for ${candidates.join(', ')}). ` +
      'Set MISTBOARD_MISTY_DUCK_ENGINE_PATH.',
  );
}

/** The net; throws when it is not configured, readable, or nameable. */
export function mistyDuckNetPath(): string {
  const configured = process.env.MISTBOARD_MISTY_DUCK_NET;
  if (!configured) throw new Error('MISTBOARD_MISTY_DUCK_NET is not set');
  const found = usableFile(configured, constants.R_OK);
  if (!found) {
    throw new Error(
      `MISTBOARD_MISTY_DUCK_NET points at ${configured}, which is not a readable net`,
    );
  }
  // The engine reads the Eval value as one word, so it would open the wrong file.
  if (/\s/.test(found)) throw new Error('MISTBOARD_MISTY_DUCK_NET must not contain whitespace');
  return found;
}

/** Whether this box can seat the level: the binary and its net are both here. */
export function mistyDuckEngineAvailable(engineId: string | undefined): boolean {
  return mistyDuckEngineTierFor(engineId) !== null && mistyDuckInstalled();
}

/** Whether her binary and net are both on this box. */
export function mistyDuckInstalled(): boolean {
  try {
    mistyDuckEnginePath();
    mistyDuckNetPath();
    return true;
  } catch {
    return false;
  }
}

/** Whether an operator meant this box to have the level (engine-boot-check.ts). */
export function mistyDuckEngineConfigured(): boolean {
  return Boolean(
    process.env.MISTBOARD_MISTY_DUCK_ENGINE_PATH || process.env.MISTBOARD_MISTY_DUCK_NET,
  );
}

const pool = new UciEnginePool({
  name: 'duck-xiangqi-misty',
  maxProcessesEnvVar: 'MISTBOARD_MISTY_DUCK_MAX_PROCESSES',
  queueTimeoutEnvVar: 'MISTBOARD_MISTY_DUCK_QUEUE_TIMEOUT_MS',
  queueTimeoutMessage: 'misty duck-xiangqi concurrency queue timed out',
});

const warmSessions = new UciWarmSessionCache({ name: 'duck-xiangqi-misty' });

/** Point-in-time warm-session counters (spawned/reused/idle) for diagnostics. */
export function mistyDuckWarmSessionStats() {
  return warmSessions.stats();
}

/** The commands one session starts with, and the line that proves its net loaded. */
export function mistyDuckInit(netPath: string): {
  initCommands: string[];
  requiredInitLines: string[];
} {
  return {
    initCommands: [
      'uci',
      `setoption name Hash value ${HASH_MB}`,
      `setoption name Eval value net:${netPath}`,
      'ucinewgame',
      'isready',
    ],
    requiredInitLines: [`info string Eval net:${netPath}`],
  };
}

/**
 * Ask Misty for a move, given the turns from the start position in the shared
 * duck encoding (`b3e3,e3g8`, see server-duck-xiangqi-engine.ts). The reply is
 * unchecked here; the caller matches it against the kernel's legal turns.
 */
export async function mistyDuckLiveEngineMove(
  engineId: string,
  moves: string[],
  opts: { movetimeMs?: number } = {},
): Promise<UciEval> {
  const tier = mistyDuckEngineTierFor(engineId);
  if (!tier) throw new Error(`unknown Misty Duck Xiangqi engine: ${engineId}`);
  const release = await pool.acquire();
  try {
    const bin = mistyDuckEnginePath();
    const movetimeMs = Math.max(1, Math.round(opts.movetimeMs ?? tier.movetimeMs));
    return await warmSessions.withSession(
      {
        bin,
        ...mistyDuckInit(mistyDuckNetPath()),
        // Levels share an init block and differ per move, so each keeps its own
        // process and hash table.
        sessionKey: tier.id,
        name: tier.id,
      },
      (session) =>
        session.evalPosition({
          positionCommand: `position startpos${moves.length > 0 ? ` moves ${moves.join(' ')}` : ''}`,
          goCommand: `go nodes ${tier.nodes} movetime ${movetimeMs}`,
          timeoutMs: movetimeMs + 4_000,
          timeoutMessage: 'misty duck-xiangqi move timed out',
        }),
    );
  } finally {
    release();
  }
}

// ── Whole-game analysis of a finished game ───────────────────────────────────

/** The node budget behind each position of a finished game's analysis, the same
 *  one Level 8 thinks with. Ten finished games (387 positions) took 0.55 s a
 *  position on a laptop, 33 s for a 60-turn game, against 0.60 s and 37 s for the
 *  Fairy-Stockfish pass on the same machine (2026-12-30). */
export const MISTY_DUCK_ANALYSIS_NODES = 1_500_000;

/** Only the cache key's third part, which has to stay put: the real dial is the
 *  node budget, and that is in the engine id. */
export const MISTY_DUCK_ANALYSIS_DEPTH = 8;

/**
 * The cache engine_id of her analysis. A new build, net or budget is a new id, so
 * a game stored under an older one is analysed again when next asked for. The
 * prefix picks the win curve its scores are read on (winPercentK), which was
 * fitted to THIS net: a new net needs its own fit before it is served.
 */
export const MISTY_DUCK_ANALYSIS_ENGINE_ID = `misty-duck-xiangqi-analysis@${MISTY_DUCK_ENGINE_VERSION}+net-${MISTY_DUCK_NET_VERSION}+nodes-${MISTY_DUCK_ANALYSIS_NODES}`;

// Its own pool, one process: a sweep holds its engine for the whole game, which
// on the live pool would keep a bot waiting for its move.
const analysisPool = new UciEnginePool({
  name: 'duck-xiangqi-misty-analysis',
  maxProcessesEnvVar: 'MISTBOARD_MISTY_DUCK_ANALYSIS_MAX_PROCESSES',
  queueTimeoutEnvVar: 'MISTBOARD_MISTY_DUCK_ANALYSIS_QUEUE_TIMEOUT_MS',
  defaultMaxProcesses: 1,
  defaultQueueTimeoutMs: 30_000,
  queueTimeoutMessage: 'misty duck-xiangqi analysis queue timed out',
});

/**
 * Run `fn` with a position evaluator backed by one process, spawned and given its
 * net once for the whole game. Like a live seat it is ready only once the engine
 * has named the net it loaded, so a broken net fails the analysis instead of
 * storing the hand evaluation's scores under the net's id. `moves` are the shared
 * duck tokens; the scores come back from Red's side.
 */
export async function withMistyDuckAnalysisSession<T>(
  fn: (evaluate: (moves: string[]) => Promise<DuckXiangqiPositionEval>) => Promise<T>,
): Promise<T> {
  const release = await analysisPool.acquire();
  try {
    const session = new UciEngineSession({
      bin: mistyDuckEnginePath(),
      name: 'duck-xiangqi-misty-analysis',
      ...mistyDuckInit(mistyDuckNetPath()),
    });
    try {
      await session.ready();
      return await fn(async (moves) => {
        const evaluation = await session.evalPosition({
          positionCommand: `position startpos${moves.length > 0 ? ` moves ${moves.join(' ')}` : ''}`,
          goCommand: `go nodes ${MISTY_DUCK_ANALYSIS_NODES}`,
          timeoutMs: 30_000,
          timeoutMessage: 'misty duck-xiangqi analysis eval timed out',
        });
        // The budget can end part way through a deeper pass whose first turn has
        // already changed. The score and the line are the last finished pass's,
        // so the better turn shown is that line's own first turn.
        const best = evaluation.pv?.[0] ?? evaluation.best;
        return duckXiangqiRedPovEval({ ...evaluation, best }, moves.length);
      });
    } finally {
      session.close();
    }
  } finally {
    release();
  }
}
