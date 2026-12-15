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
//   3. VERIFY. The line builder the profile names, cached by position, engine
//      and verification policy under verify-cache/: v2 profiles (#1254) run
//      `buildDefenceProvedLine`, which admits mates to mate in 15; v3 (the
//      default from 2026-12-03, #1310) is v2 with every kernel mate proof
//      bounded by nodes, not the clock; v4 (2026-12-03) is v3 with a line
//      that has no mating key ended once its material is won, at the last
//      capture before a turn with more than one good move, under a material
//      guard (`xiangqiAdvantageLineEndAtMaterial`); `--profile v1` keeps the
//      25M gate (`buildGatedLine`).
//      Under the verdicts, every verification search is kept in an evidence
//      store (evidence/<engine>/h<hash>-t1/, #1310), keyed by the position and
//      request the engine was given, never by policy: a verdict under a new
//      policy re-runs the gate over stored searches and calls the engine only
//      for searches it has not made before.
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
//     --binary ~/projects/tools/pikafish-<pin>-cc0/src/pikafish \
//     --net ~/projects/tools/pikafish-<pin>-cc0/src/xiangqi-c07e94a5c7cb.nnue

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
  fsfUciToXiangqiSquares,
  makeXiangqiPuzzleInitial,
  positionRepetitionKey,
  readXiangqiPositionOnlyPuzzle,
  XIANGQI_PUZZLE_ADMISSION_PROFILE,
  XIANGQI_PUZZLE_ADMISSION_PROFILE_V2,
  XIANGQI_PUZZLE_MAX_ADVANTAGE_SOLUTION_PLIES,
  XIANGQI_PUZZLE_MAX_MATE_SOLUTION_PLIES,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5,
  XIANGQI_SOLVER_GATE_DEFAULTS,
  XIANGQI_SOLVER_SCORE_PROFILE,
  type XiangqiBlunderCandidate,
  type XiangqiGameState,
  type XiangqiMove,
  type XiangqiPuzzle,
  type XiangqiUciScore,
  xiangqiMoveToPikafishUci,
  xiangqiPuzzleCreditYear,
  xiangqiUciScoreToCp,
} from '../../packages/game/src/index.ts';
import { goCommand, PikafishEngine, type XiangqiScoredLine } from './xiangqi-pikafish-uci.ts';
import {
  buildDefenceProvedLine,
  buildGatedLine,
  buildNodeBoundedDefenceProvedLine,
  buildV5DefenceProvedLine,
  type GatedLineResult,
  judgeXiangqiMinerCandidates,
  loadDpxqJsonlGames,
  type MinedPuzzleRecord,
  parseRungs,
  replayXiangqiMinerGame,
  XIANGQI_TRIMMED_ADVANTAGE_MIN_MATERIAL_SHARE,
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

/** Solution and gate for the v2 profiles (#1254, set 2026-11-29): mates to
 * mate in 15 (29 plies), each proved against every defence and unique by the
 * engine at every solver ply; a winning-advantage line keeps seven plies. */
const LONG_MATE_SOLUTION = {
  maxSolutionPlies: XIANGQI_PUZZLE_MAX_MATE_SOLUTION_PLIES,
  maxAdvantageSolutionPlies: XIANGQI_PUZZLE_MAX_ADVANTAGE_SOLUTION_PLIES,
  minSolutionPlies: 3,
  quietKey: false,
  floorAfterTrim: true,
};

/** The Reserve profile with long mates (#1254). Never edit it; the test pins
 * its hash. Its scan settings are v1's, so a v1 scan store is reusable. */
export const DPXQ_RESERVE_MINING_PROFILE_V2 = deepFreeze({
  ...DPXQ_RESERVE_MINING_PROFILE,
  id: 'dpxq-reserve-2026-11-v2',
  solution: LONG_MATE_SOLUTION,
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
  admission: XIANGQI_PUZZLE_ADMISSION_PROFILE_V2,
});

/** The Reserve v2 profile with every kernel mate proof bounded by nodes
 * alone (#1310, `XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED`), so a
 * verdict does not depend on the machine that reached it. Everything else is
 * v2's, so v2's scans and stored engine searches are reusable. Never edit it;
 * the test pins its hash. */
export const DPXQ_RESERVE_MINING_PROFILE_V3 = deepFreeze({
  ...DPXQ_RESERVE_MINING_PROFILE_V2,
  id: 'dpxq-reserve-2026-11-v3',
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
});

/** Solution for the v4 profiles (decided 2026-12-03): v3's, and a line with
 * no mating key ends once its material is won. A later solver turn with more
 * than one good move ends the line at the solver's last capture instead of
 * rejecting it, when that capture won at least
 * `XIANGQI_TRIMMED_ADVANTAGE_MIN_MATERIAL_SHARE` of the root advantage
 * (`xiangqiAdvantageLineEndAtMaterial`). Mating lines are unchanged. */
const MATERIAL_END_SOLUTION = {
  ...LONG_MATE_SOLUTION,
  advantageEndsAtMaterial: { minMaterialShare: XIANGQI_TRIMMED_ADVANTAGE_MIN_MATERIAL_SHARE },
};

/** The Reserve v3 profile with advantage lines ended at their material
 * (2026-12-03). Scan, candidate and verification are v3's, so v3's scans and
 * stored engine searches are reusable (`--from-store`). Never edit it; the
 * test pins its hash. */
export const DPXQ_RESERVE_MINING_PROFILE_V4 = deepFreeze({
  ...DPXQ_RESERVE_MINING_PROFILE_V3,
  id: 'dpxq-reserve-2026-11-v4',
  solution: MATERIAL_END_SOLUTION,
});

/** The Reserve v4 profile without the automatic 100M search on a mating key
 * (decided 2026-12-04, `XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5`). Scan,
 * candidate, solution and admission are v4's, so v4's scans and stored
 * engine searches are reusable (`--from-store`). Never edit it; the test pins
 * its hash. */
export const DPXQ_RESERVE_MINING_PROFILE_V5 = deepFreeze({
  ...DPXQ_RESERVE_MINING_PROFILE_V4,
  id: 'dpxq-reserve-2026-11-v5',
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5,
});

/** A profile whose plies come from its own scan (`scanXiangqiCorpusGame`). */
export type XiangqiCorpusScanProfile =
  | typeof DPXQ_RESERVE_MINING_PROFILE
  | typeof DPXQ_RESERVE_MINING_PROFILE_V2
  | typeof DPXQ_RESERVE_MINING_PROFILE_V3
  | typeof DPXQ_RESERVE_MINING_PROFILE_V4
  | typeof DPXQ_RESERVE_MINING_PROFILE_V5;

/** The site's whole-game analysis (`game_analysis`, apps/server/src/xiangqi-analysis.ts). */
export const XIANGQI_SITE_ANALYSIS = deepFreeze({
  // XIANGQI_ANALYSIS_ENGINE_ID and XIANGQI_ANALYSIS_REQUEST_DEPTH; the sweep
  // runs XIANGQI_ANALYSIS_NODES with XIANGQI_ANALYSIS_MULTI_PV
  // (apps/server/src/xiangqi-pikafish-engine.ts), from the start position
  // with the game's history, Pikafish's default hash.
  engineId: 'pikafish-xiangqi-analysis@6',
  depth: 12,
  nodes: 1_000_000,
  multipv: 2,
});

/**
 * The frozen profile for mining DPXQ games from the analysis the site already
 * stored for their broadcast boards (#1253): no scan of its own. A game whose
 * board has no stored analysis, or whose moves differ from the board's, is
 * skipped and counted, never scanned at another budget, so one run's
 * candidates all come from one grade of analysis. Candidate, solution,
 * verification and admission are the Reserve profile's, so the verify policy
 * hash (and the verify cache) is shared. The local verification engine runs
 * the Reserve scan's hash and thread settings. Never edit it; the test pins
 * its hash.
 */
export const DPXQ_SITE_ANALYSIS_MINING_PROFILE = deepFreeze({
  id: 'dpxq-site-analysis-2026-11-v1',
  minerVersion: XIANGQI_CORPUS_MINER_VERSION,
  source: 'dpxq',
  set: 'reserve',
  output: 'position-only-review',
  networkSha256: XIANGQI_SOLVER_SCORE_PROFILE.networkSha256,
  analysis: { from: 'game_analysis-broadcast-export', ...XIANGQI_SITE_ANALYSIS },
  verifyEngine: { hashMb: 64, threads: 1 },
  candidate: { minPly: 8, swingCp: 199, winCp: 199, decidedCp: 635, perGame: 3 },
  solution: { maxSolutionPlies: 7, minSolutionPlies: 3, quietKey: false, floorAfterTrim: true },
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE,
  admission: XIANGQI_PUZZLE_ADMISSION_PROFILE,
});

/** The site-analysis profile with long mates (#1254); shares the Reserve v2
 * verify policy hash. Never edit it; the test pins its hash. */
export const DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2 = deepFreeze({
  ...DPXQ_SITE_ANALYSIS_MINING_PROFILE,
  id: 'dpxq-site-analysis-2026-11-v2',
  solution: LONG_MATE_SOLUTION,
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
  admission: XIANGQI_PUZZLE_ADMISSION_PROFILE_V2,
});

/** The site-analysis v2 profile, node-bounded (#1310); shares the Reserve v3
 * verify policy hash. Never edit it; the test pins its hash. */
export const DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3 = deepFreeze({
  ...DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2,
  id: 'dpxq-site-analysis-2026-11-v3',
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
});

/** The site-analysis v3 profile with advantage lines ended at their material
 * (2026-12-03); shares the Reserve v4 verify policy hash. Never edit it; the
 * test pins its hash. */
export const DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4 = deepFreeze({
  ...DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3,
  id: 'dpxq-site-analysis-2026-11-v4',
  solution: MATERIAL_END_SOLUTION,
});

/** The site-analysis v4 profile without the automatic 100M search on a
 * mating key (2026-12-04); shares the Reserve v5 verify policy hash. Never
 * edit it; the test pins its hash. */
export const DPXQ_SITE_ANALYSIS_MINING_PROFILE_V5 = deepFreeze({
  ...DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4,
  id: 'dpxq-site-analysis-2026-11-v5',
  verification: XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5,
});

/** A profile whose plies come from stored site analysis, never a scan. */
export type XiangqiCorpusSiteProfile =
  | typeof DPXQ_SITE_ANALYSIS_MINING_PROFILE
  | typeof DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2
  | typeof DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3
  | typeof DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4
  | typeof DPXQ_SITE_ANALYSIS_MINING_PROFILE_V5;

export type XiangqiCorpusMiningProfile = XiangqiCorpusScanProfile | XiangqiCorpusSiteProfile;

export function isXiangqiCorpusScanProfile(
  profile: XiangqiCorpusMiningProfile,
): profile is XiangqiCorpusScanProfile {
  return 'scan' in profile;
}

/** The line builder a profile's verification names. */
export function xiangqiCorpusGatedLine(
  profile: XiangqiCorpusMiningProfile,
): XiangqiGatedLineBuilder {
  const version = profile.verification.version;
  if (version === XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5.version) return buildV5DefenceProvedLine;
  if (version === XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED.version)
    return buildNodeBoundedDefenceProvedLine;
  return version === XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4.version
    ? buildDefenceProvedLine
    : buildGatedLine;
}

/** `--profile v1|v2|v3|v4|v5` with or without `--analysis-export`. */
export function xiangqiCorpusProfileFor(
  version: string,
  siteAnalysis: boolean,
): XiangqiCorpusMiningProfile {
  if (version === 'v1')
    return siteAnalysis ? DPXQ_SITE_ANALYSIS_MINING_PROFILE : DPXQ_RESERVE_MINING_PROFILE;
  if (version === 'v2')
    return siteAnalysis ? DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2 : DPXQ_RESERVE_MINING_PROFILE_V2;
  if (version === 'v3')
    return siteAnalysis ? DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3 : DPXQ_RESERVE_MINING_PROFILE_V3;
  if (version === 'v4')
    return siteAnalysis ? DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4 : DPXQ_RESERVE_MINING_PROFILE_V4;
  if (version === 'v5')
    return siteAnalysis ? DPXQ_SITE_ANALYSIS_MINING_PROFILE_V5 : DPXQ_RESERVE_MINING_PROFILE_V5;
  throw new Error(`Unknown profile version ${version}; use v1, v2, v3, v4 or v5`);
}

const ALL_PROFILES: readonly XiangqiCorpusMiningProfile[] = [
  DPXQ_RESERVE_MINING_PROFILE,
  DPXQ_RESERVE_MINING_PROFILE_V2,
  DPXQ_RESERVE_MINING_PROFILE_V3,
  DPXQ_RESERVE_MINING_PROFILE_V4,
  DPXQ_RESERVE_MINING_PROFILE_V5,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V5,
];

/**
 * Whether a run under `profile` may re-derive its verdicts from a prior run's
 * store (`--from-store`) made under `priorProfileId`: the same profile, or one
 * whose candidates come from the same plies (same source, network, scan or
 * site analysis and candidate rule). Only the gate may differ, and the gate is
 * re-run over the stored searches; a search the prior run never made fails
 * the candidate as `evidence missing`, never a fresh engine call. This is how
 * v2's verdicts are re-judged under v3 without an engine (#1310).
 */
export function xiangqiCorpusRederivableFrom(
  priorProfileId: string,
  profile: XiangqiCorpusMiningProfile,
): boolean {
  if (priorProfileId === profile.id) return true;
  const prior = ALL_PROFILES.find((p) => p.id === priorProfileId);
  if (!prior) return false;
  const plies = (p: XiangqiCorpusMiningProfile) =>
    stableJson({
      minerVersion: p.minerVersion,
      source: p.source,
      set: p.set,
      output: p.output,
      networkSha256: p.networkSha256,
      plies: isXiangqiCorpusScanProfile(p) ? { scan: p.scan } : { analysis: p.analysis },
      verifyEngine: isXiangqiCorpusScanProfile(p) ? null : p.verifyEngine,
      candidate: p.candidate,
    });
  return plies(prior) === plies(profile);
}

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

export function xiangqiCorpusScanBudget(profile: XiangqiCorpusScanProfile): string {
  return `scan-${profile.scan.nodes}n-mpv${profile.scan.multipv}-h${profile.scan.hashMb}`;
}

/** The budget a profile's plies were searched at: its scan, or the site's analysis. */
export function xiangqiCorpusAnalysisBudget(profile: XiangqiCorpusMiningProfile): string {
  if (isXiangqiCorpusScanProfile(profile)) return xiangqiCorpusScanBudget(profile);
  const { nodes, multipv, depth } = profile.analysis;
  return `site-${nodes}n-mpv${multipv}-d${depth}`;
}

/** Hash for the local engine that verifies (and, in a scan profile, scans). */
export function xiangqiCorpusEngineHashMb(profile: XiangqiCorpusMiningProfile): number {
  return isXiangqiCorpusScanProfile(profile) ? profile.scan.hashMb : profile.verifyEngine.hashMb;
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
    scanNodes: isXiangqiCorpusScanProfile(profile) ? profile.scan.nodes : profile.analysis.nodes,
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
    ...('maxAdvantageSolutionPlies' in profile.solution
      ? { maxAdvantageSolutionPlies: profile.solution.maxAdvantageSolutionPlies }
      : {}),
    minSolutionPlies: profile.solution.minSolutionPlies,
    quietKey: profile.solution.quietKey,
    floorAfterTrim: profile.solution.floorAfterTrim,
    ...('advantageEndsAtMaterial' in profile.solution
      ? { advantageEndsAtMaterial: { ...profile.solution.advantageEndsAtMaterial } }
      : {}),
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

/** What the candidate pass reads for one game, wherever it was searched. */
export type XiangqiCorpusAnalysis = Pick<
  XiangqiCorpusScanRecord,
  'gameId' | 'engineId' | 'budget' | 'positions' | 'plies'
>;

/**
 * Where a run gets a game's plies without scanning it. Every source names the
 * one engine and budget it answers for, and a run refuses a source that does
 * not match its profile, so analysis grades never mix within a run.
 */
export interface XiangqiCorpusAnalysisSource {
  readonly name: string;
  readonly engineId: string;
  readonly budget: string;
  analysisFor(game: XiangqiPuzzleMinerGame): XiangqiCorpusAnalysis | null;
  /** Why `analysisFor` returned null for this game (a short code), when known. */
  whyNot?(game: XiangqiPuzzleMinerGame): string | null;
}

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
  profile: XiangqiCorpusScanProfile,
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
export class XiangqiCorpusResultStore implements XiangqiCorpusAnalysisSource {
  readonly name = 'engine-results';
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

  analysisFor(game: XiangqiPuzzleMinerGame): XiangqiCorpusScanRecord | null {
    return this.get(game.id, game.contentHash ?? '') ?? null;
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

// ── 1b. Site analysis (game_analysis, exported) ─────────────────────────────

/** One ply of a stored site analysis (`StoredPlyEval`, persistence-game-analysis.ts). */
export type XiangqiSiteAnalysisPly = {
  ply: number;
  cp: number | null;
  mate: number | null;
  best: string | null;
  second?: { move: string; cp: number | null; mate: number | null };
  pv?: string[];
  offerLine?: { capture: string; pv: string[] };
  rule?: string;
  unstable?: boolean;
};

/** One line of the broadcast analysis export (scripts/export-broadcast-analysis.mjs). */
export type XiangqiBroadcastAnalysisExport = {
  v: 1;
  boardId: string;
  engineId: string;
  depth: number;
  /** The board's own archive link, as stored on the board. */
  sourceUrl: string | null;
  /** The board's moves, the ones its analysis ran on. */
  moves: XiangqiMove[];
  plies: XiangqiSiteAnalysisPly[];
  analysedAt: string | null;
};

/** Content hash of a move list, by squares only. */
export function xiangqiMovesHash(moves: readonly Pick<XiangqiMove, 'from' | 'to'>[]): string {
  return sha256(moves.map((m) => `${m.from}${m.to}`).join(' '));
}

/** The archive page a DPXQ game's credit links (`view_m_<n>`), or null. */
export function dpxqArchiveUrl(game: Pick<XiangqiPuzzleMinerGame, 'meta'>): string | null {
  const viewId = /^view_m_(\d+)$/.exec(game.meta?.sourceGameId ?? '')?.[1];
  return viewId ? `http://www.dpxq.com/hldcg/search/view_m_${viewId}.html` : null;
}

/** Site moves are our squares (`h3e3`, `h10g8`); the miner stores Pikafish UCI (`h2e2`). */
function siteMoveToPikafishUci(move: string | null | undefined): string | null {
  const squares = move ? fsfUciToXiangqiSquares(move) : null;
  return squares ? xiangqiMoveToPikafishUci(squares) : null;
}

const isScore = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));

export type XiangqiSiteAnalysisConversion =
  | { ok: true; analysis: XiangqiCorpusAnalysis }
  | { ok: false; reason: string; detail: string };

/**
 * A board's stored site analysis as the plies a scan would have stored, for a
 * game that replays to `states`. The conversion, explicitly:
 *   - Ply index: both formats mean "the position after `ply` moves", from ply
 *     0. The site sweeps every recorded move (ply 0..moves.length, terminal
 *     positions included); the miner keeps only playing positions of the legal
 *     prefix, so plies at or past the replay's end, and at a finished
 *     position, are dropped.
 *   - Point of view: both are Red's. The site signs by ply parity (even is Red
 *     to move), the miner by the replayed side to move; a ply where the two
 *     disagree refuses the game. The site writes mate 0 as cp +-30000, which
 *     only a finished position has, and those are dropped.
 *   - Moves: the site stores `best` and `second.move` in our squares (ranks
 *     1-10); the miner's are Pikafish UCI (ranks 0-9). A move that does not
 *     parse becomes null (best) or drops `second`, as the site does.
 *   - Dropped: `pv`, `offerLine`, `rule` (a perpetual-check verdict keeps its
 *     mate score, as a scan's would), `unstable`.
 * Fails closed: the game's moves must hash to the board's, and the plies must
 * be exactly 0..moves.length.
 */
export function xiangqiCorpusAnalysisFromSite(
  record: XiangqiBroadcastAnalysisExport,
  game: XiangqiPuzzleMinerGame,
  states: readonly XiangqiGameState[],
  identity: { engineId: string; budget: string },
): XiangqiSiteAnalysisConversion {
  const refuse = (reason: string, detail: string): XiangqiSiteAnalysisConversion => ({
    ok: false,
    reason,
    detail,
  });
  if (xiangqiMovesHash(game.moves) !== xiangqiMovesHash(record.moves))
    return refuse(
      'moves-differ',
      `${game.id} has ${game.moves.length} moves, board ${record.boardId} ${record.moves.length}, not the same`,
    );
  const plies = record.plies;
  if (!Array.isArray(plies) || plies.length !== record.moves.length + 1)
    return refuse(
      'ply-range',
      `board ${record.boardId} has ${Array.isArray(plies) ? plies.length : 'no'} plies for ${record.moves.length} moves`,
    );
  const out: XiangqiCorpusScanPly[] = [];
  for (const [i, p] of plies.entries()) {
    if (p?.ply !== i) return refuse('ply-range', `board ${record.boardId} ply ${i} is ${p?.ply}`);
    if (!isScore(p.cp) || !isScore(p.mate))
      return refuse('malformed', `board ${record.boardId} ply ${i} score`);
    if (i >= states.length) continue;
    const turn = sideToMove(states[i] as XiangqiGameState);
    if (!turn) continue;
    if (turn !== (i % 2 === 0 ? 'red' : 'black'))
      return refuse(
        'pov',
        `${game.id} ply ${i}: ${turn} to move on an ${i % 2 ? 'odd' : 'even'} ply`,
      );
    const secondMove = siteMoveToPikafishUci(p.second?.move);
    out.push({
      ply: i,
      cp: p.cp,
      mate: p.mate,
      best: siteMoveToPikafishUci(p.best),
      second:
        p.second && secondMove
          ? { move: secondMove, cp: p.second.cp ?? null, mate: p.second.mate ?? null }
          : null,
    });
  }
  return {
    ok: true,
    analysis: {
      gameId: game.id,
      engineId: identity.engineId,
      budget: identity.budget,
      positions: states.length,
      plies: out,
    },
  };
}

/** Read the export's JSONL; a line that does not parse fails the load. */
export function readXiangqiBroadcastAnalysisExport(file: string): XiangqiBroadcastAnalysisExport[] {
  const rows: XiangqiBroadcastAnalysisExport[] = [];
  for (const [n, line] of readFileSync(file, 'utf8').split('\n').entries()) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as XiangqiBroadcastAnalysisExport;
    if (row?.v !== 1 || typeof row.boardId !== 'string' || !Array.isArray(row.moves))
      throw new Error(`${file}:${n + 1} is not a broadcast analysis export line`);
    rows.push(row);
  }
  return rows;
}

/**
 * Site analysis for DPXQ games, by way of their broadcast boards: the game's
 * archive link -> board id (`xiangqiBroadcastBoardIndex`) -> that board's
 * exported analysis. The export's own link for the board must be the same
 * archive page, and the game's moves the board's.
 */
export class XiangqiSiteAnalysisSource implements XiangqiCorpusAnalysisSource {
  readonly name = 'site-analysis';
  readonly engineId: string;
  readonly budget: string;
  readonly #byBoard = new Map<string, XiangqiBroadcastAnalysisExport>();

  constructor(
    records: readonly XiangqiBroadcastAnalysisExport[],
    readonly boards: ReadonlyMap<string, string>,
    profile: XiangqiCorpusSiteProfile = DPXQ_SITE_ANALYSIS_MINING_PROFILE,
  ) {
    this.engineId = profile.analysis.engineId;
    this.budget = xiangqiCorpusAnalysisBudget(profile);
    for (const record of records) {
      if (record.engineId !== profile.analysis.engineId || record.depth !== profile.analysis.depth)
        throw new Error(
          `Board ${record.boardId} analysis is ${record.engineId} depth ${record.depth}; ${profile.id} reads ${profile.analysis.engineId} depth ${profile.analysis.depth}`,
        );
      if (this.#byBoard.has(record.boardId))
        throw new Error(`Board ${record.boardId} is in the export twice`);
      this.#byBoard.set(record.boardId, record);
    }
  }

  get size(): number {
    return this.#byBoard.size;
  }

  explain(game: XiangqiPuzzleMinerGame): XiangqiSiteAnalysisConversion {
    const url = dpxqArchiveUrl(game);
    if (!url) return { ok: false, reason: 'no-archive-link', detail: game.id };
    const boardId = this.boards.get(url);
    if (!boardId) return { ok: false, reason: 'no-broadcast-board', detail: url };
    const record = this.#byBoard.get(boardId);
    if (!record) return { ok: false, reason: 'no-site-analysis', detail: boardId };
    if (record.sourceUrl !== url)
      return {
        ok: false,
        reason: 'board-link-differs',
        detail: `${boardId} links ${record.sourceUrl}, game is ${url}`,
      };
    const { states } = replayXiangqiMinerGame(game);
    return xiangqiCorpusAnalysisFromSite(record, game, states, this);
  }

  analysisFor(game: XiangqiPuzzleMinerGame): XiangqiCorpusAnalysis | null {
    const result = this.explain(game);
    return result.ok ? result.analysis : null;
  }

  whyNot(game: XiangqiPuzzleMinerGame): string | null {
    const result = this.explain(game);
    return result.ok ? null : result.reason;
  }
}

// ── 2. Candidates (pure) ────────────────────────────────────────────────────

/**
 * Blunder candidates from a stored scan: no engine. The stored Red-POV score
 * goes back to the side to move and through the same normalisation the live
 * scan uses, so this returns exactly what the DB miner would have found.
 */
export function xiangqiCorpusCandidates(
  record: Pick<XiangqiCorpusAnalysis, 'gameId' | 'positions' | 'plies'>,
  states: readonly XiangqiGameState[],
  profile: Pick<XiangqiCorpusMiningProfile, 'candidate'>,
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

/** Errors from the engine process are not a verdict on the position, and
 * neither is a defence proof cut off by the clock or the run's shared budget. */
export function cacheableVerdict(result: GatedLineResult): boolean {
  return (
    result.ok ||
    !/timed out|error|EPIPE|killed|exited|evidence missing|^defence-(time-cap|run-budget)$/i.test(
      result.reason,
    )
  );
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
  wrap(
    gate: XiangqiGatedLineBuilder = buildGatedLine,
    { write = true }: { write?: boolean } = {},
  ): XiangqiGatedLineBuilder {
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
      if (write && cacheableVerdict(result)) {
        mkdirSync(this.dir, { recursive: true });
        appendFileSync(this.#part, `${JSON.stringify({ key, result })}\n`);
        this.#entries.set(key, result);
      }
      return result;
    };
  }
}

// ── 3b. Verify evidence (#1310) ─────────────────────────────────────────────
//
// The verdict cache above is keyed by policy, so any change to a threshold
// starts it empty and every search runs again. The evidence store keeps the
// searches themselves: one record per engine search, keyed by what the engine
// was given and never by the policy that asked. A verdict is then a function
// of evidence and policy: the gate runs as before against `evidence.engine()`,
// which answers a search it has stored and sends only the missing ones to the
// engine. The verdict cache stays as a memo on top.

/** Everything a cleared-hash search's answer depends on, besides the engine. */
export type XiangqiCorpusEvidenceRequest = {
  /** The exact UCI `position` command: board, side to move, no-progress
   * clock, move number and any move list. It is the whole history the
   * engine sees. */
  position: string;
  /** The exact `go` command: nodes, movetime, depth. */
  go: string;
  multipv: number;
};

export type XiangqiCorpusEvidenceRecord = {
  v: 1;
  key: string;
  engineId: string;
  hashMb: number;
  threads: 1;
  request: XiangqiCorpusEvidenceRequest;
  result: {
    /** Parsed MultiPV lines (score, PV, depth, nodes), as `analyzeFen` returned them. */
    lines: XiangqiScoredLine[];
    bestmove: string | null;
    /** The transcript fields the ladders read (their time-cap check); null
     * when the engine kept no transcript. */
    nodes: number | null;
    elapsedMs: number | null;
  };
  /** Provenance only, never part of the key: the game whose verification first
   * asked for this search, so a shard can upload the evidence for its games. */
  gameId?: string;
};

/** The id of one search: engine (binary and net by content), hash size,
 * threads, a cleared hash, the position with its history, and the request
 * (nodes, movetime, MultiPV). A retry at another budget is another request. */
export function xiangqiCorpusEvidenceKey(
  engineId: string,
  hashMb: number,
  request: XiangqiCorpusEvidenceRequest,
): string {
  return sha256(
    stableJson({
      engineId,
      hashMb,
      threads: 1,
      clearHash: true,
      position: request.position,
      go: request.go,
      multipv: request.multipv,
    }),
  );
}

/** What the verification ladders call, plus the transcript fields they read. */
export type XiangqiCorpusVerifyEngine = Pick<PikafishEngine, 'newGame' | 'analyzeFen'> &
  Partial<Pick<PikafishEngine, 'hashMb' | 'lastSearch'>>;

/** The message for a search a read-only store does not hold; never a verdict
 * (`cacheableVerdict` refuses it). */
export const XIANGQI_CORPUS_EVIDENCE_MISSING = 'evidence missing';

/**
 * The same request with the FEN's move number dropped, or null when the
 * position carries a move list. Pikafish reads the move number only to budget
 * a clock (`TimeManagement::init` returns before it when no side has time
 * left, as with every node and movetime search here), so a search of one board
 * and no-progress clock answers it at any move number. The verdict cache
 * already keys on the history-free board; this lets the evidence agree, so a
 * board that repeats at another move number needs no second search.
 */
export function xiangqiCorpusBoardEvidenceKey(
  engineId: string,
  hashMb: number,
  request: XiangqiCorpusEvidenceRequest,
): string | null {
  const board = /^position fen (\S+ [wb] \S+ \S+ \d+) \d+$/.exec(request.position)?.[1];
  return board
    ? xiangqiCorpusEvidenceKey(engineId, hashMb, { ...request, position: `board ${board}` })
    : null;
}

function maxNodes(rawInfo: readonly string[]): number {
  return Math.max(0, ...rawInfo.map((line) => Number(/\bnodes (\d+)/.exec(line)?.[1] ?? 0)));
}

/**
 * Append-only store of verification searches for one engine and hash size,
 * under evidence/<engineId>/h<hashMb>-t1/. The first record for a key wins and
 * nothing is overwritten. A row is refused on load unless its engine, hash,
 * threads and key all match what this store would write for its request, so
 * a row from another engine, or for another position or history, is never
 * answered.
 */
export class XiangqiCorpusEvidenceStore {
  readonly dir: string;
  readonly #records = new Map<string, XiangqiCorpusEvidenceRecord>();
  /** The first record for each board, any move number (`xiangqiCorpusBoardEvidenceKey`). */
  readonly #byBoard = new Map<string, XiangqiCorpusEvidenceRecord>();
  readonly #part: string;
  readonly malformedLines: number;
  readonly refusedRows: number;
  /** Searches answered from the store, at any move number. */
  hits = 0;
  /** Of those, searches answered by a record of the same board at another move number. */
  moveNumberHits = 0;
  /** Searches sent to the engine and recorded. */
  searchesRun = 0;
  /** Searches a read-only store could not answer. */
  missing = 0;
  /** Searches made without a cleared hash: they depend on what ran before,
   * so they go to the engine unrecorded. */
  passthrough = 0;

  constructor(
    root: string,
    readonly engineId: string,
    readonly hashMb: number,
    worker = `${process.pid}`,
  ) {
    this.dir = join(root, 'evidence', engineId, `h${hashMb}-t1`);
    let refused = 0;
    const { rows, bad } = readParts(this.dir, (value) => {
      const r = value as XiangqiCorpusEvidenceRecord;
      if (
        r?.v !== 1 ||
        typeof r.key !== 'string' ||
        typeof r.request?.position !== 'string' ||
        typeof r.request.go !== 'string' ||
        typeof r.request.multipv !== 'number' ||
        !Array.isArray(r.result?.lines)
      )
        return null;
      const own =
        r.engineId === engineId &&
        r.hashMb === hashMb &&
        r.threads === 1 &&
        r.key === xiangqiCorpusEvidenceKey(engineId, hashMb, r.request);
      if (!own) refused += 1;
      return { own, row: r };
    });
    for (const { own, row } of rows) {
      if (own && !this.#records.has(row.key)) this.#index(row);
    }
    this.malformedLines = bad;
    this.refusedRows = refused;
    this.#part = join(
      this.dir,
      `part-${new Date().toISOString().replace(/[:.]/g, '-')}-${worker}.jsonl`,
    );
  }

  get size(): number {
    return this.#records.size;
  }

  get(request: XiangqiCorpusEvidenceRequest): XiangqiCorpusEvidenceRecord | undefined {
    return this.#records.get(xiangqiCorpusEvidenceKey(this.engineId, this.hashMb, request));
  }

  #index(record: XiangqiCorpusEvidenceRecord): void {
    this.#records.set(record.key, record);
    const board = xiangqiCorpusBoardEvidenceKey(this.engineId, this.hashMb, record.request);
    if (board && !this.#byBoard.has(board)) this.#byBoard.set(board, record);
  }

  /** The record for this exact request, else one for the same board at another move number. */
  #lookup(
    request: XiangqiCorpusEvidenceRequest,
  ): { record: XiangqiCorpusEvidenceRecord; exact: boolean } | undefined {
    const exact = this.#records.get(xiangqiCorpusEvidenceKey(this.engineId, this.hashMb, request));
    if (exact) return { record: exact, exact: true };
    const board = xiangqiCorpusBoardEvidenceKey(this.engineId, this.hashMb, request);
    const sibling = board ? this.#byBoard.get(board) : undefined;
    return sibling ? { record: sibling, exact: false } : undefined;
  }

  #put(record: XiangqiCorpusEvidenceRecord): void {
    if (this.#records.has(record.key)) return;
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.#part, `${JSON.stringify(record)}\n`);
    this.#index(record);
  }

  /**
   * The engine a gate searches through. A stored search is answered here; a
   * missing one goes to `inner`, after its hash is cleared, and is recorded.
   * `readOnly` refuses a missing search instead. The gate keeps its own call
   * order, so a verdict reached through this is the verdict the engine alone
   * would give for the same answers.
   */
  engine(
    inner: XiangqiCorpusVerifyEngine,
    options: { readOnly?: boolean; gameId?: string } = {},
  ): XiangqiCorpusVerifyEngine & { hashMb: number } {
    if (inner.hashMb !== undefined && inner.hashMb !== this.hashMb)
      throw new Error(
        `Evidence for a ${this.hashMb} MB hash cannot come from a ${inner.hashMb} MB engine`,
      );
    let cleared = false;
    const wrapper: XiangqiCorpusVerifyEngine & { hashMb: number } = {
      hashMb: this.hashMb,
      lastSearch: undefined,
      // Deferred: a search answered from the store needs no engine.
      newGame: async () => {
        cleared = true;
      },
      analyzeFen: async (fen, limits, multipv) => {
        wrapper.lastSearch = undefined;
        if (!cleared) {
          this.passthrough += 1;
          if (options.readOnly)
            throw new Error(`${XIANGQI_CORPUS_EVIDENCE_MISSING}: a search without a cleared hash`);
          const lines = await inner.analyzeFen(fen, limits, multipv);
          wrapper.lastSearch = inner.lastSearch;
          return lines;
        }
        cleared = false;
        const request = { position: `position fen ${fen}`, go: goCommand(limits), multipv };
        const key = xiangqiCorpusEvidenceKey(this.engineId, this.hashMb, request);
        const found = this.#lookup(request);
        if (found) {
          const stored = found.record;
          this.hits += 1;
          if (!found.exact) this.moveNumberHits += 1;
          const { nodes, elapsedMs, bestmove } = stored.result;
          if (nodes !== null && elapsedMs !== null)
            wrapper.lastSearch = {
              limits: { ...limits },
              multipv,
              elapsedMs,
              rawInfo: [`info nodes ${nodes}`, `bestmove ${bestmove ?? '(none)'}`],
            };
          return structuredClone(stored.result.lines);
        }
        if (options.readOnly) {
          this.missing += 1;
          throw new Error(`${XIANGQI_CORPUS_EVIDENCE_MISSING}: ${request.position} ${request.go}`);
        }
        await inner.newGame();
        const lines = await inner.analyzeFen(fen, limits, multipv);
        const transcript = inner.lastSearch;
        wrapper.lastSearch = transcript;
        this.searchesRun += 1;
        this.#put({
          v: 1,
          key,
          engineId: this.engineId,
          hashMb: this.hashMb,
          threads: 1,
          request,
          result: {
            lines: structuredClone(lines),
            bestmove:
              transcript?.rawInfo.find((l) => l.startsWith('bestmove'))?.split(/\s+/)[1] ?? null,
            nodes: transcript ? maxNodes(transcript.rawInfo) : null,
            elapsedMs: transcript ? transcript.elapsedMs : null,
          },
          ...(options.gameId ? { gameId: options.gameId } : {}),
        });
        return lines;
      },
    };
    return wrapper;
  }
}

// ── Position-only review packet ─────────────────────────────────────────────

/** What `xiangqiBroadcastBoardIndex` reads from one importer plan. */
export type XiangqiBroadcastBoardPlan =
  | {
      ok: true;
      boards: readonly { id: string; sourceUrl?: string; recordWithheld?: boolean }[];
    }
  | { ok: false };

/**
 * Archive game page -> broadcast board id, for the events imported as
 * broadcasts. The plans come from the importer's own `planDpxqArchiveEvent`,
 * so the ids are the ones it writes, and each board's `sourceUrl` is the same
 * archive link a credit carries. A plan the importer refuses links nothing,
 * and neither does a board it publishes without a record.
 */
export function xiangqiBroadcastBoardIndex(
  plans: readonly XiangqiBroadcastBoardPlan[],
): Map<string, string> {
  const index = new Map<string, string>();
  for (const plan of plans) {
    if (!plan.ok) continue;
    for (const board of plan.boards) {
      if (!board.sourceUrl || board.recordWithheld) continue;
      if (index.has(board.sourceUrl) && index.get(board.sourceUrl) !== board.id)
        throw new Error(`${board.sourceUrl} is on two broadcast boards`);
      index.set(board.sourceUrl, board.id);
    }
  }
  return index;
}

/**
 * A mined puzzle as the Reserve set publishes it: no hosted game, no history,
 * a text credit. The credit always links the archive's page for the game; when
 * the game's event is a broadcast here (`boards`, from
 * `xiangqiBroadcastBoardIndex`) it also names the board. Fails closed through
 * the same readers the packet and the publication gate use, so a game without
 * its event or players never reaches review.
 */
export function toXiangqiPositionOnlyPuzzle(
  record: MinedPuzzleRecord,
  game: Pick<XiangqiPuzzleMinerGame, 'id' | 'moves' | 'meta'>,
  boards: ReadonlyMap<string, string> = new Map(),
): XiangqiPuzzle {
  const { puzzle } = record;
  const meta = game.meta ?? {};
  const { status } = puzzle.initial;
  const initial = {
    board: puzzle.initial.board,
    status,
    progressClockLimit: progressLimit(puzzle.initial),
  };
  const url = dpxqArchiveUrl(game) ?? '';
  const boardId = url ? boards.get(url) : undefined;
  // The year only: the archive's date is often just a year or a month, and the
  // credit names the game, it does not date it to the day.
  const year = Number(/^(\d{4})(?:-|$)/.exec(meta.playedOn ?? '')?.[1]);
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
      url,
      ...(boardId ? { boardId } : {}),
      ...(xiangqiPuzzleCreditYear(year) ? { year } : {}),
    },
  };
  return withXiangqiPositionSetup(readXiangqiPositionOnlyPuzzle(candidate), [
    { id: game.id, moves: game.moves },
  ]);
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
  /** Games whose plies came from an analysis source, by source name. */
  analysisSourced: Record<string, number>;
  /** Games skipped for want of analysis (a profile that never scans), by reason. */
  analysisMissing: Record<string, number>;
  verifyCacheHits: number;
  verifyCacheMisses: number;
  /** Verification searches answered from the evidence store (#1310). */
  evidenceHits: number;
  /** Of those, answered by the same board searched at another move number. */
  evidenceMoveNumberHits: number;
  /** Verification searches sent to the engine and recorded. */
  evidenceSearchesRun: number;
  /** Searches a from-store run could not answer from evidence. */
  evidenceMissing: number;
  /** Searches made without a cleared hash, run unrecorded. */
  evidencePassthrough: number;
  positionOnlyRefused: number;
  reviewPackets: number;
  wallMs: number;
};

export type XiangqiCorpusEngine = Pick<PikafishEngine, 'newGame' | 'analyzeMoves' | 'analyzeFen'>;

export type XiangqiCorpusRunInput = {
  games: readonly XiangqiPuzzleMinerGame[];
  profile: XiangqiCorpusMiningProfile;
  /** Scan store: read after `sources`, written by a scan. A scan profile needs one; a site profile takes none. */
  store?: XiangqiCorpusResultStore;
  /**
   * Read before the store, in order; a game one answers is not scanned. Each
   * must answer for the profile's engine and budget (the store's, for a scan
   * profile). Under a profile that never scans, a game none answers is skipped.
   */
  sources?: readonly XiangqiCorpusAnalysisSource[];
  cache: XiangqiCorpusVerifyCache;
  /**
   * Verification searches (#1310). The gate searches through it: a stored
   * search costs no engine call and a new one is recorded. In a from-store
   * run it is read-only, so a verdict the cache lacks is derived from it.
   */
  evidence?: XiangqiCorpusEvidenceStore;
  /** The gate, when not the profile's own: a policy under test. */
  gatedLine?: XiangqiGatedLineBuilder;
  concurrency: number;
  createEngine: () => Promise<
    XiangqiCorpusEngine & { quit?: () => void | Promise<void>; kill?: () => void }
  >;
  onJudgment?: (judgment: XiangqiPuzzleMinerJudgment) => void;
  onGame?: (
    gameId: string,
    phase: 'scanned' | 'reused' | 'sourced' | 'skipped' | 'failed',
    error?: string,
  ) => void;
  /** Archive link -> broadcast board id (`xiangqiBroadcastBoardIndex`). */
  broadcastBoards?: ReadonlyMap<string, string>;
  /**
   * Re-derive from what is stored, with no engine: a game with no stored scan
   * or a candidate with no cached verdict fails the run instead of reaching
   * the engine, and nothing is written to the store or the cache.
   */
  fromStore?: boolean;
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
  const sources = input.sources ?? [];
  const scanning = isXiangqiCorpusScanProfile(profile) ? profile : null;
  if (scanning && !store)
    throw new Error(`Profile ${profile.id} scans, so it needs a result store`);
  if (!scanning && store)
    throw new Error(`Profile ${profile.id} never scans; a scan store would mix analysis grades`);
  const expected = isXiangqiCorpusScanProfile(profile)
    ? { engineId: store?.engineId, budget: store?.budget }
    : { engineId: profile.analysis.engineId, budget: xiangqiCorpusAnalysisBudget(profile) };
  for (const source of sources) {
    if (source.engineId !== expected.engineId || source.budget !== expected.budget)
      throw new Error(
        `Analysis source ${source.name} answers ${source.engineId} ${source.budget}; ${profile.id} reads ${expected.engineId} ${expected.budget}`,
      );
  }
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
    scansStoredBefore: store
      ? input.games.filter((g) => store.get(g.id, g.contentHash ?? '')).length
      : 0,
    scansRun: 0,
    scansReused: 0,
    analysisSourced: {},
    analysisMissing: {},
    verifyCacheHits: 0,
    verifyCacheMisses: 0,
    evidenceHits: 0,
    evidenceMoveNumberHits: 0,
    evidenceSearchesRun: 0,
    evidenceMissing: 0,
    evidencePassthrough: 0,
    positionOnlyRefused: 0,
    reviewPackets: 0,
  };
  const byGame = new Map<string, MinedPuzzleRecord[]>();
  const seenPositions = new Set<string>();
  const { evidence } = input;
  const policyGate = input.gatedLine ?? xiangqiCorpusGatedLine(profile);
  // A from-store run writes nothing. With evidence it derives a verdict the
  // cache lacks from stored searches alone; without, it needs the cached verdict.
  const gate = !input.fromStore
    ? cache.wrap(policyGate)
    : evidence
      ? cache.wrap(policyGate, { write: false })
      : cache.wrap(async () => {
          throw new Error('no cached verdict (from-store run)');
        });
  const queue = [...input.games];
  const worker = async () => {
    let engine = await input.createEngine();
    try {
      for (let game = queue.shift(); game; game = queue.shift()) {
        try {
          const { states, illegal } = replayXiangqiMinerGame(game);
          if (illegal) metrics.gamesIllegalReplay += 1;
          let record: XiangqiCorpusAnalysis | null = null;
          for (const source of sources) {
            record = source.analysisFor(game);
            if (record) {
              metrics.analysisSourced[source.name] =
                (metrics.analysisSourced[source.name] ?? 0) + 1;
              input.onGame?.(game.id, 'sourced', source.name);
              break;
            }
          }
          if (!record && store) {
            record = store.analysisFor(game);
            if (record) {
              metrics.scansReused += 1;
              input.onGame?.(game.id, 'reused');
            }
          }
          if (!record && !scanning) {
            // A profile that never scans skips the game, in a from-store run too.
            const reason =
              sources.map((source) => source.whyNot?.(game)).find(Boolean) ?? 'no-analysis';
            metrics.analysisMissing[reason] = (metrics.analysisMissing[reason] ?? 0) + 1;
            input.onGame?.(game.id, 'skipped', reason);
            continue;
          }
          if (!record && input.fromStore) throw new Error('no stored scan (from-store run)');
          if (!record && scanning && store) {
            const scanned = await scanXiangqiCorpusGame(engine, game, scanning, {
              source: store.source,
              engineId: store.engineId,
              budget: store.budget,
            });
            store.put(scanned);
            metrics.scansRun += 1;
            metrics.positionsEvaluated += scanned.plies.length;
            input.onGame?.(game.id, 'scanned');
            record = scanned;
          }
          if (!record) throw new Error('no analysis');
          const candidates = xiangqiCorpusCandidates(record, states, profile);
          metrics.candidates += candidates.length;
          const verifyEngine = evidence
            ? evidence.engine(engine, { readOnly: input.fromStore === true, gameId: game.id })
            : engine;
          const records = await judgeXiangqiMinerCandidates(
            verifyEngine,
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
  if (evidence) {
    metrics.evidenceHits = evidence.hits;
    metrics.evidenceMoveNumberHits = evidence.moveNumberHits;
    metrics.evidenceSearchesRun = evidence.searchesRun;
    metrics.evidenceMissing = evidence.missing;
    metrics.evidencePassthrough = evidence.passthrough;
  }
  if (input.fromStore) {
    const unanswered = evidence ? evidence.missing + evidence.passthrough : cache.misses;
    if (metrics.gamesFailed > 0 || unanswered > 0)
      throw new Error(
        `from-store run is incomplete: ${metrics.gamesFailed} games failed, ${
          evidence ? `${unanswered} searches not in evidence` : `${unanswered} verdicts not cached`
        }`,
      );
  }

  const puzzles: XiangqiCorpusRunResult['puzzles'] = [];
  const sourceGames: XiangqiPuzzleMinerGame[] = [];
  for (const game of input.games) {
    const { kept: records, dropped } = longestMatePerLine(byGame.get(game.id) ?? []);
    if (dropped.length)
      metrics.rejects['same-mate-line'] = (metrics.rejects['same-mate-line'] ?? 0) + dropped.length;
    let kept = false;
    for (const record of records) {
      try {
        puzzles.push({
          puzzle: toXiangqiPositionOnlyPuzzle(record, game, input.broadcastBoards),
          record,
        });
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

/** One mate puzzle per forced line (#1254). Within a game, mate puzzles whose
 * solution spans overlap (a later start before the earlier line's last ply)
 * are one line: the same mate entered later, or repeated after the attacker
 * slipped. Keep the longest mate of each group, the earliest on a tie.
 * Non-mate puzzles are untouched; `perGame` already bounds them. */
export function longestMatePerLine(records: readonly MinedPuzzleRecord[]): {
  kept: MinedPuzzleRecord[];
  dropped: MinedPuzzleRecord[];
} {
  const isMate = (r: MinedPuzzleRecord) => r.puzzle.goal.type === 'checkmate';
  const mates = records.filter(isMate).sort((a, b) => a.blunderPly - b.blunderPly);
  const dropped = new Set<MinedPuzzleRecord>();
  let group: MinedPuzzleRecord[] = [];
  let groupEnd = -1;
  const close = () => {
    if (group.length < 2) return;
    const best = group.reduce((a, b) =>
      b.puzzle.solution.length > a.puzzle.solution.length ? b : a,
    );
    for (const r of group) if (r !== best) dropped.add(r);
  };
  for (const r of mates) {
    if (r.blunderPly >= groupEnd) {
      close();
      group = [];
    }
    group.push(r);
    groupEnd = Math.max(groupEnd, r.blunderPly + r.puzzle.solution.length);
  }
  close();
  return {
    kept: records.filter((r) => !dropped.has(r)),
    dropped: records.filter((r) => dropped.has(r)),
  };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

const refuseEngine = async (): Promise<never> => {
  throw new Error('no engine in a from-store run');
};
/** The engine a from-store run hands the judge: any call fails the game. */
const noEngine: XiangqiCorpusEngine = {
  newGame: refuseEngine,
  analyzeMoves: refuseEngine,
  analyzeFen: refuseEngine,
};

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
      // File scans and verdicts under another build's engine id. Only for a
      // build whose bench signature matches it (same search, different
      // compile: the Modal Linux binary reading the Mac build's store).
      'engine-id-as': { type: 'string' },
      // Re-derive a finished run with no engine: its review.json names the
      // engine whose stored scans and cached verdicts are read.
      'from-store': { type: 'string' },
      // The broadcast import list: games of these events link their board.
      'broadcast-list': { type: 'string' },
      archive: { type: 'string' },
      // Mine from the site's stored broadcast analysis (#1253) under the site
      // profile, scanning nothing: the file is scripts/export-broadcast-analysis.mjs
      // output. Needs --broadcast-list to tie archive games to their boards.
      'analysis-export': { type: 'string' },
      profile: { type: 'string' },
    },
  });
  const fromStore = values['from-store'] ? resolve(values['from-store']) : null;
  if (
    !values.games ||
    !values.classification ||
    !values.rungs ||
    (!fromStore && (!values.binary || !values.net)) ||
    (values['analysis-export'] && !values['broadcast-list'])
  ) {
    console.error(
      'usage: xiangqi-corpus-mine.ts --games local-games.jsonl --classification game-classifications.jsonl --rungs 1-3 (--binary PIKAFISH --net CC0.nnue [--engine-id-as ID] | --from-store PRIOR_RUN_DIR) [--broadcast-list import-list.tsv [--archive DIR]] [--analysis-export broadcast-analysis.jsonl (needs --broadcast-list)] [--profile v3|v4|v5|v2|v1 (v3: long mates, node-bounded board proofs, the default; v4: v3 with advantage lines ended at their material; v5: v4 without the automatic 100M search on a mating key)] [--shard i/n] [--limit N] [--offset N] [--concurrency N] [--root DIR] [--out DIR]',
    );
    process.exit(1);
  }
  const started = Date.now();
  const analysisExport = values['analysis-export'] ? resolve(values['analysis-export']) : null;
  // v2 (long mates, #1254) from 2026-11-29; v1 reads runs made before it.
  const profile = xiangqiCorpusProfileFor(values.profile ?? 'v3', analysisExport !== null);
  let engineId: string;
  let binarySha: string;
  let engineFiles: { binary: string; net: string } | null = null;
  let buildEngineId: string | null = null;
  if (fromStore && values['engine-id-as'])
    throw new Error('--engine-id-as needs --binary, not --from-store');
  if (fromStore) {
    const prior = JSON.parse(readFileSync(join(fromStore, 'review.json'), 'utf-8')) as {
      profileId?: string;
      engineId?: string;
      binarySha256?: string;
    };
    if (
      !prior.profileId ||
      !xiangqiCorpusRederivableFrom(prior.profileId, profile) ||
      !prior.engineId ||
      !prior.binarySha256
    )
      throw new Error(`${fromStore}/review.json is not a run ${profile.id} can be re-derived from`);
    engineId = prior.engineId;
    binarySha = prior.binarySha256;
  } else {
    const binary = resolve(values.binary as string);
    const net = resolve(values.net as string);
    binarySha = sha256(readFileSync(binary));
    const netSha = sha256(readFileSync(net));
    if (netSha !== profile.networkSha256)
      throw new Error(`Profile ${profile.id} requires network ${profile.networkSha256}`);
    engineId = xiangqiCorpusEngineId(binarySha, netSha);
    engineFiles = { binary, net };
    const alias = values['engine-id-as'];
    if (alias) {
      if (!alias.endsWith(`-${netSha.slice(0, 12)}`))
        throw new Error(
          `--engine-id-as ${alias} names another network than ${netSha.slice(0, 12)}`,
        );
      buildEngineId = engineId;
      engineId = alias;
    }
  }
  const budget = xiangqiCorpusAnalysisBudget(profile);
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
  const store = isXiangqiCorpusScanProfile(profile)
    ? new XiangqiCorpusResultStore(root, profile.source, engineId, budget, worker)
    : undefined;
  const cache = new XiangqiCorpusVerifyCache(
    root,
    engineId,
    xiangqiCorpusVerifyPolicyHash(profile),
    worker,
  );
  const evidence = new XiangqiCorpusEvidenceStore(
    root,
    engineId,
    xiangqiCorpusEngineHashMb(profile),
    worker,
  );
  if (evidence.refusedRows > 0)
    console.error(
      `[corpus-mine] ${evidence.refusedRows} evidence rows refused (another engine, hash or key) in ${evidence.dir}`,
    );
  const out = resolve(
    values.out ??
      join(root, 'mining-runs', profile.id, new Date().toISOString().replace(/[:.]/g, '-')),
  );
  if (fromStore && existsSync(join(out, 'review.json')))
    throw new Error(`${out} already holds a run; a re-derivation writes a new directory`);
  mkdirSync(out, { recursive: true });
  let broadcastBoards: Map<string, string> | undefined;
  if (values['broadcast-list']) {
    // Loaded only here: the importer pulls in the server's persistence module.
    const importer = await import('../../apps/server/src/import-dpxq-archive.ts');
    const events = importer.parseDpxqArchiveEventList(
      readFileSync(resolve(values['broadcast-list']), 'utf-8'),
    );
    const reader = importer.fileDpxqArchiveReader(
      values.archive ? resolve(values.archive) : undefined,
    );
    const plans = events.map((event) => importer.planDpxqArchiveEvent(event, reader));
    for (const plan of plans) {
      if (!plan.ok)
        console.error(`[corpus-mine] broadcast ${plan.event.slug} refused: ${plan.problems[0]}`);
    }
    broadcastBoards = xiangqiBroadcastBoardIndex(plans);
    console.error(
      `[corpus-mine] ${plans.filter((p) => p.ok).length}/${plans.length} broadcast events plan, ${broadcastBoards.size} boards linkable`,
    );
  }
  const sources: XiangqiCorpusAnalysisSource[] = [];
  if (analysisExport && broadcastBoards) {
    const site = new XiangqiSiteAnalysisSource(
      readXiangqiBroadcastAnalysisExport(analysisExport),
      broadcastBoards,
    );
    console.error(`[corpus-mine] ${site.size} boards with site analysis in ${analysisExport}`);
    sources.push(site);
  }
  const judgments = join(out, 'judgments.jsonl');
  console.error(
    `[corpus-mine] ${profile.id} engine ${engineId} budget ${budget} shard ${values.shard}: ${games.length} games (${store ? `${store.size} scans stored` : 'no scans'}, ${cache.size} verdicts cached, ${evidence.size} searches in evidence) -> ${out}`,
  );
  const result = await runXiangqiCorpusMining({
    games,
    profile,
    ...(store ? { store } : {}),
    sources,
    cache,
    evidence,
    // One worker in a re-derivation: duplicate positions resolve in game order.
    concurrency: fromStore ? 1 : Math.max(1, Number(values.concurrency) || 1),
    createEngine: async () => {
      if (!engineFiles) return noEngine;
      const engine = new PikafishEngine(
        engineFiles.binary,
        engineFiles.net,
        xiangqiCorpusEngineHashMb(profile),
      );
      await engine.init();
      return engine;
    },
    fromStore: fromStore !== null,
    ...(broadcastBoards ? { broadcastBoards } : {}),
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
        ...(buildEngineId ? { buildEngineId } : {}),
        // Where the candidate plies came from, when not this engine's scan.
        ...(isXiangqiCorpusScanProfile(profile)
          ? {}
          : { analysisEngineId: profile.analysis.engineId, analysisBudget: budget }),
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
