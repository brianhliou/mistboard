// One resumable mining job over a local game corpus (#1251, corpus plan § 8).
//
// The DPXQ Reserve set is mined here, never through the DB miner: its games
// are not hosted, so a puzzle from it is position-only with a text credit
// (event, both players, the DPXQ link) and goes out through the position
// packet (scripts/variant-lab/xiangqi-position-packet.ts), not the seed or the
// puzzles table.
//
// The job keeps the engine's work:
//   1. ENGINE RESULTS. One scan record per game, keyed (source, game id, game
//      hash, engine id, budget), shaped like `game_analysis` (Red-POV cp/mate,
//      best and second move per ply). Records are appended to part files under
//      ~/projects/xiangqi-corpus/engine-results/<source>/<engine>/<budget>/,
//      never rewritten: a new engine or budget is a new directory, and a key
//      already stored is refused.
//   2. CANDIDATES. A pure function of a stored record and the frozen profile
//      (`xiangqiCorpusCandidates`), so a threshold change costs no engine time.
//   3. VERIFY. The shared 25M gate (`buildGatedLine`), cached by position,
//      engine and verification policy under verify-cache/.
//   4. RUN. "Every selected game with no result for this engine and budget":
//      the same command is the bulk run and the drip. It runs in shards
//      (--shard i/n, by a hash of the game id) and resumes after a crash, since
//      everything it finished is already in the store.
//
// Outputs (per run directory, all local, nothing published): review.json (the
// position packet's input, every entry publishable:false), setup-games.json
// (the local game moves the packet needs to bind each setup move; never
// published), judgments.jsonl (every candidate's verdict) and metrics.json.
// The last stdout line is the metrics JSON.
//
// Pilot:
//   node_modules/.bin/tsx scripts/variant-lab/xiangqi-corpus-mine.ts \
//     --games ~/projects/xiangqi-corpus/dpxq-local-games-1111/local-games.jsonl \
//     --classification ~/projects/xiangqi-corpus/classification-2026-11-27/game-classifications.jsonl \
//     --rungs 1-3 --limit 20 --concurrency 8 \
//     --binary ~/projects/tools/pikafish-6a59ee2f-cc0/src/pikafish \
//     --net ~/projects/tools/pikafish-6a59ee2f-cc0/src/xiangqi-c07e94a5c7cb.nnue

import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { withXiangqiPositionSetup } from '../../apps/server/src/xiangqi-puzzle-setup-backfill.ts';
import {
  detectXiangqiBlunderCandidates,
  makeXiangqiPuzzleInitial,
  positionRepetitionKey,
  readXiangqiPositionOnlyPuzzle,
  XIANGQI_PUZZLE_ADMISSION_PROFILE,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE,
  XIANGQI_SOLVER_GATE_DEFAULTS,
  XIANGQI_SOLVER_SCORE_PROFILE,
  type XiangqiBlunderCandidate,
  type XiangqiGameState,
  type XiangqiPuzzle,
  type XiangqiUciScore,
  xiangqiUciScoreToCp,
} from '../../packages/game/src/index.ts';
import { PikafishEngine } from './xiangqi-pikafish-uci.ts';
import {
  buildGatedLine,
  type GatedLineResult,
  judgeXiangqiMinerCandidates,
  loadDpxqJsonlGames,
  type MinedPuzzleRecord,
  parseRungs,
  replayXiangqiMinerGame,
  type XiangqiGatedLineBuilder,
  type XiangqiPuzzleMinerGame,
  type XiangqiPuzzleMinerJudgment,
  type XiangqiPuzzleMinerMetrics,
  type XiangqiPuzzleMinerOptions,
} from './xiangqi-puzzle-miner.ts';

/** Bump when candidate selection or puzzle assembly changes meaning. */
export const XIANGQI_CORPUS_MINER_VERSION = 'corpus-miner-v1';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * The frozen profile for mining the DPXQ Reserve set. Never edit it: a run
 * that needs other settings gets a new profile with a new id, so stored
 * results, verify-cache entries and review packets never change meaning under
 * an old id. `xiangqi-corpus-mine.test.ts` pins its hash.
 */
export const DPXQ_RESERVE_MINING_PROFILE = deepFreeze({
  id: 'dpxq-reserve-2026-11-v1',
  minerVersion: XIANGQI_CORPUS_MINER_VERSION,
  source: 'dpxq',
  set: 'reserve',
  output: 'position-only-review',
  networkSha256: XIANGQI_SOLVER_SCORE_PROFILE.networkSha256,
  // Every playing position from ply 0, searched with its game history (as the
  // DB miner does), so a later min-ply change needs no new scan.
  scan: { nodes: 60_000, multipv: 2, fromPly: 0, hashMb: 64, threads: 1 },
  candidate: { minPly: 8, swingCp: 199, winCp: 199, decidedCp: 635, perGame: 3 },
  solution: { maxSolutionPlies: 7, minSolutionPlies: 3, quietKey: false, floorAfterTrim: true },
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE,
  admission: XIANGQI_PUZZLE_ADMISSION_PROFILE,
});

export type XiangqiCorpusMiningProfile = typeof DPXQ_RESERVE_MINING_PROFILE;

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/** Carried on a standard-xiangqi state; the 60-move rule when absent. */
const progressLimit = (state: XiangqiGameState) =>
  (state as XiangqiGameState & { progressClockLimit?: number }).progressClockLimit ?? 60;

export function xiangqiCorpusProfileHash(profile: XiangqiCorpusMiningProfile): string {
  return sha256(stableJson(profile));
}

/** Engine identity: the binary and network actually run, by content. */
export function xiangqiCorpusEngineId(binarySha256: string, netSha256: string): string {
  return `pikafish-${binarySha256.slice(0, 12)}-${netSha256.slice(0, 12)}`;
}

export function xiangqiCorpusScanBudget(profile: XiangqiCorpusMiningProfile): string {
  return `scan-${profile.scan.nodes}n-mpv${profile.scan.multipv}-h${profile.scan.hashMb}`;
}

/** The verification policy a cached gate verdict was reached under. */
export function xiangqiCorpusVerifyPolicyHash(profile: XiangqiCorpusMiningProfile): string {
  return sha256(
    stableJson({
      minerVersion: profile.minerVersion,
      solution: profile.solution,
      verification: profile.verification,
      admission: profile.admission,
    }),
  ).slice(0, 16);
}

/** Full miner options for a frozen profile; nothing comes from the CLI. */
export function xiangqiCorpusMinerOptions(
  profile: XiangqiCorpusMiningProfile,
): XiangqiPuzzleMinerOptions {
  return {
    source: 'jsonl',
    dir: null,
    dbUrl: '',
    plyMin: 20,
    limit: 0,
    offset: 0,
    seed: 0,
    concurrency: 1,
    scanNodes: profile.scan.nodes,
    verifyNodes: 25_000_000,
    verifyDepth: 0,
    swingCp: profile.candidate.swingCp,
    winCp: profile.candidate.winCp,
    decidedCp: profile.candidate.decidedCp,
    uniqueGapCp: 119,
    winHi: XIANGQI_SOLVER_GATE_DEFAULTS.winHi,
    minWinRateGap: XIANGQI_SOLVER_GATE_DEFAULTS.minWinRateGap,
    mateInOneMaxWinRate: XIANGQI_SOLVER_GATE_DEFAULTS.mateInOneMaxWinRate,
    winRateK: XIANGQI_SOLVER_GATE_DEFAULTS.winRateK,
    minPly: profile.candidate.minPly,
    maxSolutionPlies: profile.solution.maxSolutionPlies,
    minSolutionPlies: profile.solution.minSolutionPlies,
    quietKey: profile.solution.quietKey,
    floorAfterTrim: profile.solution.floorAfterTrim,
    perGame: profile.candidate.perGame,
    emitSeed: null,
    insertDb: false,
    jsonl: '',
    binary: null,
    net: null,
  };
}

// ── 1. Engine results ───────────────────────────────────────────────────────

/** One scanned position, Red's point of view (as `game_analysis.plies`). */
export type XiangqiCorpusScanPly = {
  ply: number;
  cp: number | null;
  mate: number | null;
  best: string | null;
  second: { move: string; cp: number | null; mate: number | null } | null;
};

export type XiangqiCorpusScanRecord = {
  v: 1;
  source: string;
  gameId: string;
  gameHash: string;
  engineId: string;
  budget: string;
  /** Positions replayed (legal prefix plus the start). */
  positions: number;
  plies: XiangqiCorpusScanPly[];
  createdAt: string;
};

const redPov = (score: XiangqiUciScore, turn: 'red' | 'black') =>
  turn === 'red'
    ? { cp: score.cp, mate: score.mate }
    : {
        cp: score.cp === null ? null : 0 - score.cp,
        mate: score.mate === null ? null : 0 - score.mate,
      };

function sideToMove(state: XiangqiGameState): 'red' | 'black' | null {
  return state.status.type === 'playing' ? state.status.turn : null;
}

export type XiangqiScanEngine = Pick<PikafishEngine, 'newGame' | 'analyzeMoves'>;

/** Scan every playing position of a game with its history (phase 1). */
export async function scanXiangqiCorpusGame(
  engine: XiangqiScanEngine,
  game: XiangqiPuzzleMinerGame,
  profile: XiangqiCorpusMiningProfile,
  identity: { source: string; engineId: string; budget: string },
): Promise<XiangqiCorpusScanRecord> {
  if (!game.contentHash) throw new Error(`${game.id} has no content hash`);
  await engine.newGame();
  const { states, uciMoves } = replayXiangqiMinerGame(game);
  const plies: XiangqiCorpusScanPly[] = [];
  for (let i = profile.scan.fromPly; i < states.length; i += 1) {
    const turn = sideToMove(states[i] as XiangqiGameState);
    if (!turn) continue;
    const lines = await engine.analyzeMoves(
      uciMoves.slice(0, i),
      { nodes: profile.scan.nodes },
      profile.scan.multipv,
    );
    const [first, second] = lines;
    plies.push({
      ply: i,
      ...(first ? redPov(first.score, turn) : { cp: null, mate: null }),
      best: first?.pvUci[0] ?? null,
      second: second?.pvUci[0] ? { move: second.pvUci[0], ...redPov(second.score, turn) } : null,
    });
  }
  return {
    v: 1,
    ...identity,
    gameId: game.id,
    gameHash: game.contentHash,
    positions: states.length,
    plies,
    createdAt: new Date().toISOString(),
  };
}

const storeKey = (gameId: string, gameHash: string) => `${gameId}\u0000${gameHash}`;

function readParts<T>(
  dir: string,
  accept: (value: unknown) => T | null,
): { rows: T[]; bad: number } {
  const rows: T[] = [];
  let bad = 0;
  if (!existsSync(dir)) return { rows, bad };
  for (const name of readdirSync(dir).sort()) {
    if (!/^part-.+\.jsonl$/.test(name)) continue;
    for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = accept(JSON.parse(line));
        if (row) rows.push(row);
        else bad += 1;
      } catch {
        // A crash mid-append leaves a partial last line; that game is rescanned.
        bad += 1;
      }
    }
  }
  return { rows, bad };
}

/**
 * Append-only store of scan records for one (source, engine, budget). The
 * first record for a key wins; `put` refuses a key already stored, so nothing
 * is ever overwritten.
 */
export class XiangqiCorpusResultStore {
  readonly dir: string;
  readonly #records = new Map<string, XiangqiCorpusScanRecord>();
  readonly #part: string;
  readonly malformedLines: number;

  constructor(
    root: string,
    readonly source: string,
    readonly engineId: string,
    readonly budget: string,
    worker = `${process.pid}`,
  ) {
    this.dir = join(root, 'engine-results', source, engineId, budget);
    const { rows, bad } = readParts(this.dir, (value) => {
      const r = value as XiangqiCorpusScanRecord;
      return r?.v === 1 &&
        r.source === source &&
        r.engineId === engineId &&
        r.budget === budget &&
        typeof r.gameId === 'string' &&
        typeof r.gameHash === 'string' &&
        Array.isArray(r.plies)
        ? r
        : null;
    });
    for (const row of rows) {
      const key = storeKey(row.gameId, row.gameHash);
      if (!this.#records.has(key)) this.#records.set(key, row);
    }
    this.malformedLines = bad;
    this.#part = join(
      this.dir,
      `part-${new Date().toISOString().replace(/[:.]/g, '-')}-${worker}.jsonl`,
    );
  }

  get size(): number {
    return this.#records.size;
  }

  get(gameId: string, gameHash: string): XiangqiCorpusScanRecord | undefined {
    return this.#records.get(storeKey(gameId, gameHash));
  }

  put(record: XiangqiCorpusScanRecord): void {
    if (
      record.source !== this.source ||
      record.engineId !== this.engineId ||
      record.budget !== this.budget
    )
      throw new Error(`Scan record for ${record.gameId} belongs to another store`);
    const key = storeKey(record.gameId, record.gameHash);
    if (this.#records.has(key))
      throw new Error(
        `Scan record for ${record.gameId} is already stored; results are never overwritten`,
      );
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.#part, `${JSON.stringify(record)}\n`);
    this.#records.set(key, record);
  }
}

// ── 2. Candidates (pure) ────────────────────────────────────────────────────

/**
 * Blunder candidates from a stored scan: no engine. The stored Red-POV score
 * goes back to the side to move and through the same normalisation the live
 * scan uses, so this returns exactly what the DB miner would have found.
 */
export function xiangqiCorpusCandidates(
  record: XiangqiCorpusScanRecord,
  states: readonly XiangqiGameState[],
  profile: XiangqiCorpusMiningProfile,
): XiangqiBlunderCandidate[] {
  if (record.positions !== states.length)
    throw new Error(
      `${record.gameId} replays to ${states.length} positions, stored ${record.positions}`,
    );
  const byPly = new Map(record.plies.map((p) => [p.ply, p]));
  const scans: (number | null)[] = states.map((state, i) => {
    const turn = sideToMove(state);
    const stored = byPly.get(i);
    if (i < profile.candidate.minPly || !turn || !stored) return null;
    if (stored.cp === null && stored.mate === null) return null;
    const flip = (v: number | null) => (v === null ? null : turn === 'red' ? v : 0 - v);
    return xiangqiUciScoreToCp({ cp: flip(stored.cp), mate: flip(stored.mate) } as XiangqiUciScore);
  });
  return detectXiangqiBlunderCandidates(scans, states.length - 1, profile.candidate);
}

// ── 3. Verify cache ─────────────────────────────────────────────────────────

/** Errors from the engine process are not a verdict on the position. */
function cacheableVerdict(result: GatedLineResult): boolean {
  return result.ok || !/timed out|error|EPIPE|killed|exited/i.test(result.reason);
}

export class XiangqiCorpusVerifyCache {
  readonly dir: string;
  readonly #entries = new Map<string, GatedLineResult>();
  readonly #part: string;
  hits = 0;
  misses = 0;

  constructor(
    root: string,
    readonly engineId: string,
    readonly policyHash: string,
    worker = `${process.pid}`,
  ) {
    this.dir = join(root, 'verify-cache', engineId, policyHash);
    const { rows } = readParts(this.dir, (value) => {
      const row = value as { key?: unknown; result?: GatedLineResult };
      return typeof row?.key === 'string' && row.result && typeof row.result.ok === 'boolean'
        ? (row as { key: string; result: GatedLineResult })
        : null;
    });
    for (const row of rows) if (!this.#entries.has(row.key)) this.#entries.set(row.key, row.result);
    this.#part = join(
      this.dir,
      `part-${new Date().toISOString().replace(/[:.]/g, '-')}-${worker}.jsonl`,
    );
  }

  /** The gate judges the history-free puzzle initial, so that is the key. */
  static key(state: XiangqiGameState): string {
    const initial = makeXiangqiPuzzleInitial(state, 'key');
    return sha256(`${positionRepetitionKey(initial)}|${progressLimit(initial)}`);
  }

  get size(): number {
    return this.#entries.size;
  }

  /** `buildGatedLine` behind the cache, for `judgeXiangqiMinerCandidates`. */
  wrap(gate: XiangqiGatedLineBuilder = buildGatedLine): XiangqiGatedLineBuilder {
    return async (engine, state, opts) => {
      const key = XiangqiCorpusVerifyCache.key(state);
      const cached = this.#entries.get(key);
      if (cached) {
        this.hits += 1;
        // Cached work cost no engine evals this run.
        return { ...cached, evals: 0 };
      }
      this.misses += 1;
      const result = await gate(engine, state, opts);
      if (cacheableVerdict(result)) {
        mkdirSync(this.dir, { recursive: true });
        appendFileSync(this.#part, `${JSON.stringify({ key, result })}\n`);
        this.#entries.set(key, result);
      }
      return result;
    };
  }
}

// ── Position-only review packet ─────────────────────────────────────────────

/**
 * A mined puzzle as the Reserve set publishes it: no game link, no history,
 * a text credit. Fails closed through the same readers the packet and the
 * publication gate use, so a game without its event or players never reaches
 * review.
 */
export function toXiangqiPositionOnlyPuzzle(
  record: MinedPuzzleRecord,
  game: Pick<XiangqiPuzzleMinerGame, 'id' | 'moves' | 'meta'>,
): XiangqiPuzzle {
  const { puzzle } = record;
  const meta = game.meta ?? {};
  const { status } = puzzle.initial;
  const initial = {
    board: puzzle.initial.board,
    status,
    progressClockLimit: progressLimit(puzzle.initial),
  };
  const sourceGameId = meta.sourceGameId ?? '';
  const viewId = /^view_m_(\d+)$/.exec(sourceGameId)?.[1];
  const candidate = {
    id: puzzle.id,
    variant: 'xiangqi',
    title: puzzle.title,
    initial: { ...initial, id: puzzle.id, moveNumber: 1, progressClock: 0, positionCounts: {} },
    solution: puzzle.solution,
    goal: puzzle.goal,
    themes: puzzle.themes,
    credit: {
      name: 'DPXQ',
      event: meta.event ?? '',
      red: meta.redName ?? '',
      black: meta.blackName ?? '',
      url: viewId ? `http://www.dpxq.com/hldcg/search/view_m_${viewId}.html` : '',
    },
  };
  return withXiangqiPositionSetup(readXiangqiPositionOnlyPuzzle(candidate), [
    { id: game.id, moves: game.moves },
  ]);
}

/** One line of credit, as the plan words it: "<event>, <Red> vs <Black>, via DPXQ". */
export function xiangqiReserveCreditLine(credit: NonNullable<XiangqiPuzzle['credit']>): string {
  return `${credit.event}, ${credit.red} vs ${credit.black}, via DPXQ`;
}

// ── 4. Run ──────────────────────────────────────────────────────────────────

export function xiangqiCorpusShard(gameId: string, total: number): number {
  return Number.parseInt(sha256(gameId).slice(0, 8), 16) % total;
}

export type XiangqiCorpusRunMetrics = XiangqiPuzzleMinerMetrics & {
  profileId: string;
  engineId: string;
  budget: string;
  shard: string;
  gamesSkippedAtLoad: Record<string, number>;
  scansStoredBefore: number;
  scansRun: number;
  scansReused: number;
  verifyCacheHits: number;
  verifyCacheMisses: number;
  positionOnlyRefused: number;
  reviewPackets: number;
  wallMs: number;
};

export type XiangqiCorpusEngine = Pick<PikafishEngine, 'newGame' | 'analyzeMoves' | 'analyzeFen'>;

export type XiangqiCorpusRunInput = {
  games: readonly XiangqiPuzzleMinerGame[];
  profile: XiangqiCorpusMiningProfile;
  store: XiangqiCorpusResultStore;
  cache: XiangqiCorpusVerifyCache;
  concurrency: number;
  createEngine: () => Promise<
    XiangqiCorpusEngine & { quit?: () => void | Promise<void>; kill?: () => void }
  >;
  onJudgment?: (judgment: XiangqiPuzzleMinerJudgment) => void;
  onGame?: (gameId: string, phase: 'scanned' | 'reused' | 'failed', error?: string) => void;
};

export type XiangqiCorpusRunResult = {
  metrics: Omit<
    XiangqiCorpusRunMetrics,
    'profileId' | 'engineId' | 'budget' | 'shard' | 'gamesSkippedAtLoad' | 'wallMs'
  >;
  puzzles: { puzzle: XiangqiPuzzle; record: MinedPuzzleRecord }[];
  sourceGames: XiangqiPuzzleMinerGame[];
};

/** Scan what is missing, then judge every game from its stored scan. */
export async function runXiangqiCorpusMining(
  input: XiangqiCorpusRunInput,
): Promise<XiangqiCorpusRunResult> {
  const { profile, store, cache } = input;
  const opts = xiangqiCorpusMinerOptions(profile);
  const metrics: XiangqiCorpusRunResult['metrics'] = {
    gamesRequested: input.games.length,
    gamesLoaded: input.games.length,
    gamesScanned: 0,
    gamesFailed: 0,
    gamesIllegalReplay: 0,
    positionsEvaluated: 0,
    verifyEvals: 0,
    candidates: 0,
    verified: 0,
    rejects: {},
    themes: {},
    scansStoredBefore: input.games.filter((g) => store.get(g.id, g.contentHash ?? '')).length,
    scansRun: 0,
    scansReused: 0,
    verifyCacheHits: 0,
    verifyCacheMisses: 0,
    positionOnlyRefused: 0,
    reviewPackets: 0,
  };
  const byGame = new Map<string, MinedPuzzleRecord[]>();
  const seenPositions = new Set<string>();
  const gate = cache.wrap();
  const queue = [...input.games];
  const worker = async () => {
    let engine = await input.createEngine();
    try {
      for (let game = queue.shift(); game; game = queue.shift()) {
        try {
          const { states, illegal } = replayXiangqiMinerGame(game);
          if (illegal) metrics.gamesIllegalReplay += 1;
          let record = store.get(game.id, game.contentHash ?? '');
          if (record) {
            metrics.scansReused += 1;
            input.onGame?.(game.id, 'reused');
          } else {
            record = await scanXiangqiCorpusGame(engine, game, profile, {
              source: store.source,
              engineId: store.engineId,
              budget: store.budget,
            });
            store.put(record);
            metrics.scansRun += 1;
            metrics.positionsEvaluated += record.plies.length;
            input.onGame?.(game.id, 'scanned');
          }
          const candidates = xiangqiCorpusCandidates(record, states, profile);
          metrics.candidates += candidates.length;
          const records = await judgeXiangqiMinerCandidates(
            engine,
            game,
            states,
            candidates,
            opts,
            metrics,
            seenPositions,
            { candidateJudged: async (j) => input.onJudgment?.(j) },
            gate,
          );
          byGame.set(game.id, records);
          metrics.gamesScanned += 1;
        } catch (error) {
          metrics.gamesFailed += 1;
          input.onGame?.(game.id, 'failed', error instanceof Error ? error.message : String(error));
          // A timed-out search leaves the process mid-reply; start a clean one.
          engine.kill?.();
          engine = await input.createEngine();
        }
      }
    } finally {
      await engine.quit?.();
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(input.concurrency, input.games.length)) }, worker),
  );
  metrics.verifyCacheHits = cache.hits;
  metrics.verifyCacheMisses = cache.misses;

  const puzzles: XiangqiCorpusRunResult['puzzles'] = [];
  const sourceGames: XiangqiPuzzleMinerGame[] = [];
  for (const game of input.games) {
    const records = byGame.get(game.id) ?? [];
    let kept = false;
    for (const record of records) {
      try {
        puzzles.push({ puzzle: toXiangqiPositionOnlyPuzzle(record, game), record });
        kept = true;
      } catch (error) {
        metrics.positionOnlyRefused += 1;
        const reason = `position-only-refused: ${error instanceof Error ? error.message : error}`;
        metrics.rejects[reason] = (metrics.rejects[reason] ?? 0) + 1;
      }
    }
    if (kept) sourceGames.push(game);
  }
  metrics.reviewPackets = puzzles.length;
  return { metrics, puzzles, sourceGames };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

const DEFAULT_ROOT = join(homedir(), 'projects', 'xiangqi-corpus');

function parseShard(value: string): { index: number; total: number } {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || total < 1 || index >= total) throw new Error(`Invalid --shard ${value} (want i/n)`);
  return { index, total };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      games: { type: 'string' },
      classification: { type: 'string' },
      rungs: { type: 'string' },
      shard: { type: 'string', default: '0/1' },
      limit: { type: 'string', default: '0' },
      offset: { type: 'string', default: '0' },
      concurrency: { type: 'string', default: '4' },
      root: { type: 'string', default: DEFAULT_ROOT },
      out: { type: 'string' },
      binary: { type: 'string' },
      net: { type: 'string' },
    },
  });
  if (!values.games || !values.classification || !values.rungs || !values.binary || !values.net) {
    console.error(
      'usage: xiangqi-corpus-mine.ts --games local-games.jsonl --classification game-classifications.jsonl --rungs 1-3 --binary PIKAFISH --net CC0.nnue [--shard i/n] [--limit N] [--offset N] [--concurrency N] [--root DIR] [--out DIR]',
    );
    process.exit(1);
  }
  const started = Date.now();
  const profile = DPXQ_RESERVE_MINING_PROFILE;
  const binary = resolve(values.binary);
  const net = resolve(values.net);
  const binarySha = sha256(readFileSync(binary));
  const netSha = sha256(readFileSync(net));
  if (netSha !== profile.networkSha256)
    throw new Error(`Profile ${profile.id} requires network ${profile.networkSha256}`);
  const engineId = xiangqiCorpusEngineId(binarySha, netSha);
  const budget = xiangqiCorpusScanBudget(profile);
  const shard = parseShard(values.shard);
  const limit = Number(values.limit);
  const offset = Number(values.offset);

  const load = loadDpxqJsonlGames(
    {
      gamesFile: values.games,
      classificationFile: values.classification,
      rungs: parseRungs(values.rungs),
    },
    { plyMin: 20, seed: 0, offset: 0, limit: 0 },
  );
  const sharded = load.games.filter((g) => xiangqiCorpusShard(g.id, shard.total) === shard.index);
  const games = sharded.slice(offset, limit > 0 ? offset + limit : undefined);

  const root = resolve(values.root);
  const worker = `${process.pid}-s${shard.index}of${shard.total}`;
  const store = new XiangqiCorpusResultStore(root, profile.source, engineId, budget, worker);
  const cache = new XiangqiCorpusVerifyCache(
    root,
    engineId,
    xiangqiCorpusVerifyPolicyHash(profile),
    worker,
  );
  const out = resolve(
    values.out ??
      join(root, 'mining-runs', profile.id, new Date().toISOString().replace(/[:.]/g, '-')),
  );
  mkdirSync(out, { recursive: true });
  const judgments = join(out, 'judgments.jsonl');
  console.error(
    `[corpus-mine] ${profile.id} engine ${engineId} budget ${budget} shard ${values.shard}: ${games.length} games (${store.size} scans stored, ${cache.size} verdicts cached) -> ${out}`,
  );
  const result = await runXiangqiCorpusMining({
    games,
    profile,
    store,
    cache,
    concurrency: Math.max(1, Number(values.concurrency) || 1),
    createEngine: async () => {
      const engine = new PikafishEngine(binary, net, profile.scan.hashMb);
      await engine.init();
      return engine;
    },
    onJudgment: (j) =>
      appendFileSync(
        judgments,
        `${JSON.stringify({ gameId: j.gameId, postBlunderPly: j.postBlunderPly, verdict: j.verdict, reason: j.reason, evidence: j.evidence, scan: j.scan })}\n`,
      ),
    onGame: (id, phase, error) =>
      console.error(`[corpus-mine] ${id} ${phase}${error ? `: ${error}` : ''}`),
  });
  writeFileSync(
    join(out, 'review.json'),
    `${JSON.stringify(
      {
        profileId: profile.id,
        profileHash: xiangqiCorpusProfileHash(profile),
        engineId,
        binarySha256: binarySha,
        packets: result.puzzles.map(({ puzzle }) => ({
          kind: 'puzzle-review',
          publishable: false,
          policyVersion: profile.id,
          ...puzzle,
        })),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(out, 'setup-games.json'),
    `${JSON.stringify({ games: result.sourceGames.map((g) => ({ id: g.id, moves: g.moves })) })}\n`,
  );
  const metrics: XiangqiCorpusRunMetrics = {
    ...result.metrics,
    profileId: profile.id,
    engineId,
    budget,
    shard: values.shard,
    gamesSkippedAtLoad: load.skipped,
    wallMs: Date.now() - started,
  };
  writeFileSync(join(out, 'metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  console.log(JSON.stringify(metrics));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
