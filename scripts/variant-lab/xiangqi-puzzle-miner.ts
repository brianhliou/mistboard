import {
  completesXiangqiMateGoal,
  pikafishXiangqiMateOracle,
  proveXiangqiLineMateMove,
  verifyXiangqiSolverTurn,
  verifyXiangqiSolverTurnV4,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
  XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5,
  type XiangqiLineMateProfile,
  type XiangqiLineMateProof,
} from './xiangqi-puzzle-verification.ts';
// Standard-xiangqi (9x10) puzzle miner: lichess-style, mined from REAL games.
//
// Two-phase pipeline over a corpus of historical games (the historical_xiangqi
// DB tables filled by the dpxq importer, or a directory of game files):
//
//   1. SCAN (cheap): walk each game's positions in order, keeping kernel state;
//      MultiPV(2) Pikafish eval at --scan-nodes per position. A candidate
//      moment is a game move that loses >= --swing-cp vs the engine best (mover
//      POV) and leaves the opponent (the solver) winning (>= --win-cp or mate),
//      skipping the opening (--min-ply) and already-decided positions
//      (--decided-cp).
//   2. VERIFY (expensive, candidates only): extend one solver turn at a time.
//      Search at least two MultiPV ranks, expanding past immediate wins.
//      Require a clear win and >35 percentage points of score separation;
//      immediate mates separately check the strongest non-immediate answer;
//      the defender reply is the engine's best (its uniqueness is not required).
//      A later non-unique key rejects the candidate (from 2026-12-03, under a
//      profile with `advantageEndsAtMaterial`, a line with no mating key ends
//      at its last capture instead, if that capture won most of the advantage);
//      accepted lines end at mate or the ply cap, always ending on the solver's move — so puzzles are born clean
//      rather than trusting one PV. The whole line is then kernel-replayed and
//      re-validated with validateStandardXiangqiPuzzle before it is accepted.
//
// All decision logic lives in packages/game/src/puzzles-xiangqi-mining.ts
// (engine-free, unit-tested); the Pikafish subprocess driver, UCI parsing, and
// the per-ply gate application are shared with the uniqueness audit via
// scripts/variant-lab/xiangqi-pikafish-uci.ts (#185: one definition, no
// drift). This driver owns the corpus loading, concurrency, and output.
//
// UCI `score cp` / `score mate` are SIDE-TO-MOVE POV. The scan pass exploits
// that: the value of the move played from position i is minus the best eval of
// position i+1, so one MultiPV scan per position covers both sides of the
// swing (see detectXiangqiBlunderCandidates).
//
// Output (#183: puzzle content lives in the DB + committed seed, not TS
// modules):
//   --emit-seed         rewrites the mined (xq-mined-*) section of the seed
//       asset (default packages/game/seed/puzzles/xiangqi.json), preserving
//       any curated non-mined entries. Committing the refreshed seed is the
//       DEPLOY path today: on push, the server's boot-time sync
//       (apps/server/src/puzzle-store.ts) upserts it into the `puzzles` table
//       with zero manual ops. Update the count/hash pins in
//       packages/game/src/puzzles-seed.test.ts (run test:puzzles:corpus first).
//   --insert-db         upserts this run's puzzles straight into the `puzzles`
//       table at --db-url / DATABASE_URL (source_kind='mined', seq appended).
//       Against the local dev DB this is for testing the serving path; the
//       #182 engine-worker flow will run this against prod, making mined
//       batches live WITHOUT a deploy. Seed-owned rows hit by an id collision
//       keep source_kind='seed' (the next seed sync re-reconciles them).
// A JSONL sidecar records per-puzzle mining metadata. Verified lines rejected
// only by --min-solution-plies are retained there as `verified-short` records,
// including the full kernel-validated puzzle, but never enter seed/DB output.
// The LAST stdout line is always a machine-parseable metrics JSON object (the
// calibration deliverable); verifiedShort counts these retained candidates
// separately from verified (accepted puzzles).
//
// Run (fixture smoke, no DB):
//   node_modules/.bin/tsx scripts/variant-lab/xiangqi-puzzle-miner.ts \
//     --source dir --dir apps/server/fixtures/dpxq --scan-nodes 4000
//
// Run (1k-game calibration from the historical DB; the lead runs this):
//   node_modules/.bin/tsx scripts/variant-lab/xiangqi-puzzle-miner.ts \
//     --source db --limit 1000 --concurrency 4 --emit-seed
//
// DB mode connects to DATABASE_URL (default: the shared local dev Postgres,
// postgres://mistboard:mistboard@localhost:5435/mistboard) and filters to
// ply_count >= --ply-min (default 20).

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  pikafishXiangqiNetPath,
  pikafishXiangqiPath,
} from '../../apps/server/src/xiangqi-pikafish-engine.ts';
import {
  applyStandardXiangqiMove,
  assembleMinedXiangqiPuzzle,
  assertXiangqiPuzzleAdmissionProfile,
  createStandardXiangqiStateFromSetup,
  detectXiangqiBlunderCandidates,
  getStandardXiangqiLegalMoves,
  importXiangqiGame,
  isStandardXiangqiLegalMove,
  isXiangqiQuietKeyMove,
  makeXiangqiPuzzleInitial,
  pikafishUciToXiangqiSquares,
  positionRepetitionKey,
  standardXiangqiEngineFen,
  standardXiangqiPuzzleMoveLabel,
  XIANGQI_PUZZLE_ADMISSION_PROFILE,
  type XiangqiBlunderCandidate,
  type XiangqiGameState,
  type XiangqiMove,
  type XiangqiPuzzle,
  type XiangqiVerifyLine,
  xiangqiMaterialBalance,
  xiangqiMoveToPikafishUci,
  xiangqiPuzzleHasStartingChoice,
  xiangqiUciScoreToCp,
} from '../../packages/game/src/index.ts';
import { trimXiangqiWinningAdvantageMoves } from '../../packages/game/src/puzzles-xiangqi-trim.ts';
import { PikafishEngine, XIANGQI_SOLVER_GATE_DEFAULTS } from './xiangqi-pikafish-uci.ts';

export type XiangqiPuzzleMinerOptions = {
  source: 'db' | 'dir' | 'json' | 'jsonl';
  /** --source jsonl: the classification sidecar joined on id, and the rungs to mine. */
  classificationFile?: string | null;
  rungs?: string | null;
  dir: string | null;
  /** --source json: a file of { games: XiangqiPuzzleMinerGame[] } (the shape
   *  scripts/export-unmined-xiangqi-games.mjs writes). */
  gamesFile?: string | null;
  /** --source dir: the historical_xiangqi_sources slug the files come from,
   *  which selects the source's attribution policy. */
  sourceSlug?: string | null;
  dbUrl: string;
  plyMin: number;
  limit: number;
  offset: number;
  seed: number;
  concurrency: number;
  scanNodes: number;
  verifyNodes: number;
  swingCp: number;
  winCp: number;
  decidedCp: number;
  uniqueGapCp: number;
  verifyDepth: number;
  winHi: number;
  minWinRateGap: number;
  mateInOneMaxWinRate: number;
  winRateK: number;
  minPly: number;
  maxSolutionPlies: number;
  /** v4 builder: a line without a mating key stops here (#1254). */
  maxAdvantageSolutionPlies?: number;
  /** v4 builder, lines without a mating key (decided 2026-12-03): a later
   *  solver turn with more than one good move ends the line at the solver's
   *  last capture instead of rejecting it, when the material won covers
   *  `minMaterialShare` of the root advantage
   *  (`xiangqiAdvantageLineEndAtMaterial`). Unset keeps the reject. */
  advantageEndsAtMaterial?: { minMaterialShare: number };
  minSolutionPlies: number;
  /** #712: refuse a puzzle whose key move captures or checks. */
  quietKey?: boolean;
  /** #712: re-apply minSolutionPlies after the winning-advantage trim. */
  floorAfterTrim?: boolean;
  perGame: number;
  emitSeed: string | null;
  insertDb: boolean;
  jsonl: string;
  binary: string | null;
  net: string | null;
};

export type XiangqiPuzzleMinerGame = {
  id: string;
  // Optional stored rule stamp; old corpus inputs keep their original 60-ply rule.
  progressClockLimit?: number;
  /** --source jsonl: the exporter's record hash; engine results bind to it. */
  contentHash?: string;
  moves: XiangqiMove[];
  // Denormalized attribution (db mode only) — copied onto each puzzle's
  // sourceGame so the "From game" card renders without hosting the game.
  meta?: {
    event?: string | null;
    playedOn?: string | null;
    result?: string | null;
    redName?: string | null;
    blackName?: string | null;
    sourceSlug?: string | null;
    sourceUrl?: string | null;
    sourceGameId?: string | null;
  };
};

export type MinedPuzzleRecord = {
  puzzle: XiangqiPuzzle;
  gameId: string;
  blunderPly: number;
  swingCp: number;
  verifyBestCp: number;
  verifySecondCp: number | null;
};

export type VerifiedShortPuzzleRecord = MinedPuzzleRecord & {
  disposition: 'verified-short';
  minSolutionPlies: number;
};

export type XiangqiPuzzleMinerMetrics = {
  gamesRequested: number;
  gamesLoaded: number;
  gamesScanned: number;
  gamesFailed: number;
  gamesIllegalReplay: number;
  positionsEvaluated: number;
  verifyEvals: number;
  candidates: number;
  verified: number;
  rejects: Record<string, number>;
  themes: Record<string, number>;
};

export type XiangqiPuzzleMinerCandidate = {
  gameId: string;
  postBlunderPly: number;
  positionKey: string;
  scan: XiangqiBlunderCandidate;
};

export type XiangqiPuzzleMinerJudgment = XiangqiPuzzleMinerCandidate & {
  verdict: 'pass' | 'reject';
  reason: string | null;
  evidence: Record<string, unknown>;
  puzzle: XiangqiPuzzle | null;
};

export type XiangqiPuzzleMinerHooks = {
  candidateScanned?: (candidate: XiangqiPuzzleMinerCandidate) => Promise<void>;
  candidateJudged?: (judgment: XiangqiPuzzleMinerJudgment) => Promise<void>;
  /** Offline retention only; the normal judgment remains a too-short reject. */
  shortCandidateVerified?: (record: VerifiedShortPuzzleRecord) => Promise<void>;
};

const DEFAULT_DB_URL = 'postgres://mistboard:mistboard@localhost:5435/mistboard';
const DEFAULT_SEED_TARGET = 'packages/game/seed/puzzles/xiangqi.json';

function parseCliOptions(): XiangqiPuzzleMinerOptions {
  const { values } = parseArgs({
    allowPositionals: false,
    options: {
      source: { type: 'string', default: 'db' },
      dir: { type: 'string' },
      games: { type: 'string' },
      classification: { type: 'string' },
      rungs: { type: 'string' },
      'source-slug': { type: 'string' },
      'db-url': { type: 'string' },
      'ply-min': { type: 'string', default: '20' },
      limit: { type: 'string', default: '50' },
      offset: { type: 'string', default: '0' },
      seed: { type: 'string', default: '0' },
      concurrency: { type: 'string', default: '4' },
      'scan-nodes': { type: 'string', default: '60000' },
      'verify-nodes': { type: 'string', default: '25000000' },
      'swing-cp': { type: 'string', default: '199' },
      'win-cp': { type: 'string', default: '199' },
      'decided-cp': { type: 'string', default: '635' },
      'unique-gap-cp': { type: 'string', default: '119' },
      'verify-depth': { type: 'string', default: '0' },
      // Separation gate knobs: defaults come from the module shared with the
      // audit tool, so the two CLIs cannot drift apart on what "unique" means.
      'win-rate-k': { type: 'string', default: String(XIANGQI_SOLVER_GATE_DEFAULTS.winRateK) },
      'win-hi': { type: 'string', default: String(XIANGQI_SOLVER_GATE_DEFAULTS.winHi) },
      'min-win-rate-gap': {
        type: 'string',
        default: String(XIANGQI_SOLVER_GATE_DEFAULTS.minWinRateGap),
      },
      'mate-in-one-max-win-rate': {
        type: 'string',
        default: String(XIANGQI_SOLVER_GATE_DEFAULTS.mateInOneMaxWinRate),
      },
      'min-ply': { type: 'string', default: '8' },
      'max-solution-plies': { type: 'string', default: '7' },
      'min-solution-plies': { type: 'string', default: '3' },
      'per-game': { type: 'string', default: '3' },
      // #712 harder puzzles: a quiet key and a floor that survives the trim.
      'quiet-key': { type: 'boolean', default: false },
      'floor-after-trim': { type: 'boolean', default: true },
      'emit-seed': { type: 'boolean', default: false },
      'seed-path': { type: 'string' },
      'insert-db': { type: 'boolean', default: false },
      // Retired by #183 (puzzle content lives in the seed + DB, not a TS
      // module); parsed only to fail loudly with guidance instead of silently
      // resurrecting the deleted module.
      'emit-module': { type: 'string' },
      jsonl: { type: 'string' },
      binary: { type: 'string' },
      net: { type: 'string' },
      help: { type: 'boolean', default: false, short: 'h' },
    },
  });

  if (values.help) {
    printUsage();
    process.exit(0);
  }

  const options: XiangqiPuzzleMinerOptions = {
    source:
      values.source === 'dir'
        ? 'dir'
        : values.source === 'json'
          ? 'json'
          : values.source === 'jsonl'
            ? 'jsonl'
            : 'db',
    dir: values.dir ?? null,
    gamesFile: values.games ?? null,
    classificationFile: values.classification ?? null,
    rungs: values.rungs ?? null,
    sourceSlug: values['source-slug'] ?? null,
    dbUrl: values['db-url'] ?? process.env.DATABASE_URL ?? DEFAULT_DB_URL,
    plyMin: parseNonNegativeInt(values['ply-min'], 20),
    limit: parseNonNegativeInt(values.limit, 50),
    offset: parseNonNegativeInt(values.offset, 0),
    seed: parseNonNegativeInt(values.seed, 0),
    concurrency: parsePositiveInt(values.concurrency, 4),
    scanNodes: parsePositiveInt(values['scan-nodes'], 60_000),
    verifyNodes: parsePositiveInt(values['verify-nodes'], 25_000_000),
    swingCp: parsePositiveInt(values['swing-cp'], 199),
    winCp: parsePositiveInt(values['win-cp'], 199),
    decidedCp: parsePositiveInt(values['decided-cp'], 635),
    uniqueGapCp: parsePositiveInt(values['unique-gap-cp'], 119),
    verifyDepth: parseNonNegativeInt(values['verify-depth'], 0),
    winRateK: Number.parseFloat(
      values['win-rate-k'] ?? String(XIANGQI_SOLVER_GATE_DEFAULTS.winRateK),
    ),
    winHi: Number.parseFloat(values['win-hi'] ?? String(XIANGQI_SOLVER_GATE_DEFAULTS.winHi)),
    minWinRateGap: Number.parseFloat(
      values['min-win-rate-gap'] ?? String(XIANGQI_SOLVER_GATE_DEFAULTS.minWinRateGap),
    ),
    mateInOneMaxWinRate: Number.parseFloat(
      values['mate-in-one-max-win-rate'] ??
        String(XIANGQI_SOLVER_GATE_DEFAULTS.mateInOneMaxWinRate),
    ),
    minPly: parseNonNegativeInt(values['min-ply'], 8),
    maxSolutionPlies: parsePositiveInt(values['max-solution-plies'], 7),
    minSolutionPlies: parsePositiveInt(values['min-solution-plies'], 3),
    quietKey: values['quiet-key'] === true,
    floorAfterTrim: values['floor-after-trim'] === true,
    perGame: parsePositiveInt(values['per-game'], 3),
    emitSeed: values['emit-seed'] === true ? (values['seed-path'] ?? DEFAULT_SEED_TARGET) : null,
    insertDb: values['insert-db'] === true,
    jsonl: values.jsonl ?? resolve('scripts/variant-lab/out/xiangqi-puzzle-mine.jsonl'),
    binary: values.binary ?? null,
    net: values.net ?? null,
  };

  if (options.source === 'dir' && !options.dir) {
    console.error('--source dir requires --dir <path>');
    process.exit(1);
  }
  if (options.source === 'json' && !options.gamesFile) {
    console.error('--source json requires --games <file.json>');
    process.exit(1);
  }
  if (
    options.source === 'jsonl' &&
    (!options.gamesFile || !options.classificationFile || !options.rungs)
  ) {
    console.error(
      '--source jsonl requires --games <local-games.jsonl> --classification <game-classifications.jsonl> --rungs <1-3>',
    );
    process.exit(1);
  }
  if (options.source === 'jsonl' && (options.emitSeed || options.insertDb)) {
    // Reserve games publish as position-only puzzles through the review packet,
    // never as hosted-game puzzles in the seed or the puzzles table.
    console.error('--source jsonl never writes the seed or the database');
    process.exit(1);
  }

  if (values['emit-module'] !== undefined) {
    console.error(
      '--emit-module is retired (#183: the mined TS module was deleted; content lives in the seed + DB).\n' +
        'Use --emit-seed to refresh packages/game/seed/puzzles/xiangqi.json, and/or --insert-db.',
    );
    process.exit(1);
  }
  if (options.verifyNodes !== 25_000_000 || options.verifyDepth !== 0)
    throw new Error(
      'Verification uses the shared 5M/25M/selective-100M profile; custom verify-nodes/depth are retired',
    );
  return options;
}

// ── Corpus loading ───────────────────────────────────────────────────────────

async function loadDbGames(opts: XiangqiPuzzleMinerOptions): Promise<XiangqiPuzzleMinerGame[]> {
  const { init, close } = await import('../../apps/server/src/persistence-db.ts');
  const { getHistoricalXiangqiGame, getHistoricalXiangqiSource, queryHistoricalXiangqiGames } =
    await import('../../apps/server/src/persistence-historical-xiangqi.ts');
  init(opts.dbUrl);
  try {
    const ids: string[] = [];
    let offset = 0;
    let total = Number.POSITIVE_INFINITY;
    while (offset < total) {
      const page = await queryHistoricalXiangqiGames({ plyMin: opts.plyMin, limit: 200, offset });
      total = page.total;
      if (page.games.length === 0) break;
      ids.push(...page.games.map((game) => game.id));
      offset += page.games.length;
    }
    // The query orders by played_on, which shifts as the importer adds games;
    // sort by id for a stable base order, then optionally seed-shuffle.
    ids.sort();
    const ordered = opts.seed > 0 ? seededShuffle(ids, opts.seed) : ids;
    const window = ordered.slice(
      opts.offset,
      opts.limit > 0 ? opts.offset + opts.limit : undefined,
    );
    const games: XiangqiPuzzleMinerGame[] = [];
    const slugBySource = new Map<string, string | null>();
    for (const id of window) {
      const row = await getHistoricalXiangqiGame(id);
      if (row && row.moves.length >= opts.plyMin) {
        if (!slugBySource.has(row.sourceId)) {
          slugBySource.set(
            row.sourceId,
            (await getHistoricalXiangqiSource(row.sourceId))?.slug ?? null,
          );
        }
        games.push({
          id: row.id,
          moves: row.moves,
          meta: {
            event: row.eventName ?? null,
            playedOn: row.playedOn ?? null,
            result: row.result ?? null,
            redName: row.redNameRaw ?? null,
            blackName: row.blackNameRaw ?? null,
            sourceSlug: slugBySource.get(row.sourceId) ?? null,
            sourceUrl: row.sourceUrl ?? null,
            sourceGameId: row.sourceGameId ?? null,
          },
        });
      }
    }
    return games;
  } finally {
    await close();
  }
}

function loadDirGames(opts: XiangqiPuzzleMinerOptions): XiangqiPuzzleMinerGame[] {
  const dir = resolve(opts.dir as string);
  const entries = readdirSync(dir)
    .filter((name) => {
      try {
        return statSync(resolve(dir, name)).isFile();
      } catch {
        return false;
      }
    })
    .sort();
  const games: XiangqiPuzzleMinerGame[] = [];
  for (const name of entries) {
    const raw = readFileSync(resolve(dir, name), 'utf8');
    const imported = importXiangqiGame(extractGameText(raw));
    if (imported.error || imported.moves.length < opts.plyMin) {
      console.error(`skip ${name}: ${imported.error ?? `only ${imported.moves.length} plies`}`);
      continue;
    }
    const id = gameIdForFile(name);
    games.push({ id, moves: imported.moves, meta: dhtmlxqMeta(raw, id, opts.sourceSlug ?? null) });
  }
  const ordered = opts.seed > 0 ? seededShuffle(games, opts.seed) : games;
  return ordered.slice(opts.offset, opts.limit > 0 ? opts.offset + opts.limit : undefined);
}

// --source json: games exported with their real ids and attribution (e.g. the
// unmined ElephantChess games, scripts/export-unmined-xiangqi-games.mjs).
export function loadJsonGames(
  opts: Pick<XiangqiPuzzleMinerOptions, 'gamesFile' | 'plyMin' | 'seed' | 'offset' | 'limit'>,
): XiangqiPuzzleMinerGame[] {
  const parsed = JSON.parse(readFileSync(resolve(opts.gamesFile as string), 'utf8')) as {
    games?: XiangqiPuzzleMinerGame[];
  };
  const games = (parsed.games ?? []).filter(
    (game) =>
      typeof game.id === 'string' && Array.isArray(game.moves) && game.moves.length >= opts.plyMin,
  );
  const ordered = opts.seed > 0 ? seededShuffle(games, opts.seed) : games;
  return ordered.slice(opts.offset, opts.limit > 0 ? opts.offset + opts.limit : undefined);
}

// --source jsonl (#1251): the private DPXQ exporter's local game records, one
// JSON object per line ({scope:'local-only', moveFormat:'dhtmlxq', id, start,
// moves, event, red, black, date, result, sourceUrl, contentHash}). A
// classification sidecar, joined on id, decides which games may be mined:
// only games whose uses allow local mining AND a puzzle position, in the
// requested rungs. A game with no classification line is never mined.
export type DpxqJsonlSelection = {
  gamesFile: string;
  classificationFile: string;
  rungs: ReadonlySet<number>;
};

export type DpxqJsonlLoad = {
  games: XiangqiPuzzleMinerGame[];
  skipped: Record<string, number>;
};

export function readDpxqLocalGame(value: unknown): XiangqiPuzzleMinerGame | { skip: string } {
  const record = value as Record<string, unknown> | null;
  if (
    !record ||
    record.scope !== 'local-only' ||
    record.source !== 'dpxq' ||
    record.moveFormat !== 'dhtmlxq' ||
    !Number.isSafeInteger(record.id) ||
    typeof record.moves !== 'string' ||
    typeof record.contentHash !== 'string'
  )
    return { skip: 'malformed-record' };
  // The miner replays from the standard array; a custom start would need its
  // own setup in every downstream check, so it is counted, not mined.
  if (record.start !== 'standard') return { skip: 'custom-start' };
  let imported: ReturnType<typeof importXiangqiGame>;
  try {
    imported = importXiangqiGame(record.moves, { format: 'dhtmlxq' });
  } catch {
    // The rules library throws on a position it calls impossible (both
    // generals in check after a recorded move); the game is unreadable.
    return { skip: 'impossible-position' };
  }
  if (imported.error || imported.moves.length === 0) return { skip: 'unreadable-moves' };
  const id = record.id as number;
  const textOrNull = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const date = textOrNull(record.date);
  return {
    id: `dpxq-${id}`,
    contentHash: record.contentHash,
    moves: imported.moves,
    meta: {
      event: textOrNull(record.event),
      playedOn: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
      // Every one of the 70,769 exported records says 红胜 (checked 2026-11-28),
      // so the field is not trusted; a position-only puzzle never shows it.
      result: null,
      redName: textOrNull(record.red),
      blackName: textOrNull(record.black),
      sourceSlug: 'dpxq',
      sourceUrl: textOrNull(record.sourceUrl),
      sourceGameId: `view_m_${id}`,
    },
  };
}

export function loadDpxqJsonlGames(
  selection: DpxqJsonlSelection,
  opts: Pick<XiangqiPuzzleMinerOptions, 'plyMin' | 'seed' | 'offset' | 'limit'>,
): DpxqJsonlLoad {
  const allowed = new Map<number, number>();
  for (const line of readFileSync(resolve(selection.classificationFile), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as {
      source?: string;
      id?: number;
      rung?: number;
      uses?: { localMining?: boolean; puzzlePosition?: boolean };
    };
    if (
      row.source === 'dpxq' &&
      typeof row.id === 'number' &&
      typeof row.rung === 'number' &&
      row.uses?.localMining === true &&
      row.uses.puzzlePosition === true
    )
      allowed.set(row.id, row.rung);
  }
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  const games: XiangqiPuzzleMinerGame[] = [];
  const seen = new Set<string>();
  for (const line of readFileSync(resolve(selection.gamesFile), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      skip('malformed-record');
      continue;
    }
    const id = (value as { id?: unknown } | null)?.id;
    const rung = typeof id === 'number' ? allowed.get(id) : undefined;
    if (rung === undefined) {
      skip('not-cleared-for-puzzles');
      continue;
    }
    if (!selection.rungs.has(rung)) {
      skip('outside-rungs');
      continue;
    }
    const game = readDpxqLocalGame(value);
    if ('skip' in game) {
      skip(game.skip);
      continue;
    }
    if (seen.has(game.id)) {
      skip('duplicate-id');
      continue;
    }
    if (game.moves.length < opts.plyMin) {
      skip('too-few-plies');
      continue;
    }
    seen.add(game.id);
    games.push(game);
  }
  // Exporter order is the archive's; sort by numeric id so a run is stable.
  games.sort((a, b) => Number(a.id.slice(5)) - Number(b.id.slice(5)));
  const ordered = opts.seed > 0 ? seededShuffle(games, opts.seed) : games;
  return {
    games: ordered.slice(opts.offset, opts.limit > 0 ? opts.offset + opts.limit : undefined),
    skipped,
  };
}

export function parseRungs(value: string): Set<number> {
  const rungs = new Set<number>();
  for (const part of value.split(',')) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!range) throw new Error(`Invalid rung list: ${value}`);
    const lo = Number(range[1]);
    const hi = Number(range[2] ?? range[1]);
    if (hi < lo) throw new Error(`Invalid rung range: ${part}`);
    for (let r = lo; r <= hi; r += 1) rungs.add(r);
  }
  return rungs;
}

// DhtmlXQ files (the DPXQ archive) carry their own metadata as
// [DhtmlXQ_<tag>]value[/DhtmlXQ_<tag>] pairs, including the game's page in
// the archive, which the source's attribution policy needs.
export function dhtmlxqMeta(
  raw: string,
  sourceGameId: string,
  sourceSlug: string | null,
): NonNullable<XiangqiPuzzleMinerGame['meta']> {
  const tag = (name: string): string | null => {
    const match = new RegExp(`\\[DhtmlXQ_${name}\\]([^\\[]*)\\[/DhtmlXQ_${name}\\]`, 'i').exec(raw);
    const value = match?.[1]?.trim();
    return value ? value : null;
  };
  const rawDate = tag('date');
  const date = rawDate ? /^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})/.exec(rawDate) : null;
  const rawResult = tag('result') ?? '';
  const result = /红胜|1-0/.test(rawResult)
    ? '1-0'
    : /黑胜|0-1/.test(rawResult)
      ? '0-1'
      : /和|1\/2/.test(rawResult)
        ? '1/2-1/2'
        : null;
  return {
    event: tag('event') ?? tag('title'),
    playedOn: date
      ? `${date[1]}-${(date[2] as string).padStart(2, '0')}-${(date[3] as string).padStart(2, '0')}`
      : null,
    result,
    redName: tag('red'),
    blackName: tag('black'),
    sourceSlug,
    sourceUrl: tag('source_url'),
    sourceGameId,
  };
}

// dpxq HTML pages carry the record as `[DhtmlXQ_movelist]<digits>` inside a JS
// var (often preceded by an EMPTY [DhtmlXQ_movelist][/...] template tag that
// would win a naive first-match). Prefer the longest digit run; fall back to
// the raw text (plain movelist files import as-is via the codec sniffer).
export function extractGameText(raw: string): string {
  const runs = [...raw.matchAll(/\[DhtmlXQ_movelist\](\d+)/gi)].map((match) => match[1] as string);
  if (runs.length === 0) return raw;
  return runs.reduce((longest, run) => (run.length > longest.length ? run : longest), '');
}

export function gameIdForFile(name: string): string {
  return basename(name)
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '-');
}

function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const rng = createRng(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

// ── Mining ───────────────────────────────────────────────────────────────────

export async function mineXiangqiPuzzleGame(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen' | 'analyzeMoves'>,
  game: XiangqiPuzzleMinerGame,
  opts: XiangqiPuzzleMinerOptions,
  metrics: XiangqiPuzzleMinerMetrics,
  seenPositions: Set<string>,
  hooks: XiangqiPuzzleMinerHooks = {},
): Promise<MinedPuzzleRecord[]> {
  await engine.newGame();
  const { states, uciMoves, illegal } = replayXiangqiMinerGame(game);
  if (illegal) metrics.gamesIllegalReplay += 1;
  const moveCount = states.length - 1;

  // Phase 1: one cheap MultiPV(2) scan per position from --min-ply on.
  const scans: (number | null)[] = [];
  for (let i = 0; i <= moveCount; i += 1) {
    const positionState = states[i] as XiangqiGameState;
    if (i < opts.minPly || positionState.status.type !== 'playing') {
      scans.push(null);
      continue;
    }
    const lines = await engine.analyzeMoves(uciMoves.slice(0, i), { nodes: opts.scanNodes }, 2);
    metrics.positionsEvaluated += 1;
    const best = lines[0] ? xiangqiUciScoreToCp(lines[0].score) : null;
    scans.push(best);
  }

  const candidates = detectXiangqiBlunderCandidates(scans, moveCount, opts);
  metrics.candidates += candidates.length;
  return judgeXiangqiMinerCandidates(
    engine,
    game,
    states,
    candidates,
    opts,
    metrics,
    seenPositions,
    hooks,
  );
}

/**
 * Replay a game on the live kernel. Stop at the kernel's ending, including
 * adjudicated draws: the puzzle solver uses that same kernel and must not
 * inherit an already drawn history. An illegal recorded move truncates the
 * walk (the legal prefix still mines). Pure: the corpus runner replays a game
 * against its stored scan without touching the engine.
 */
export function replayXiangqiMinerGame(game: XiangqiPuzzleMinerGame): {
  states: XiangqiGameState[];
  uciMoves: string[];
  illegal: boolean;
} {
  let state = createStandardXiangqiStateFromSetup(game.id, game);
  const states: XiangqiGameState[] = [state];
  const uciMoves: string[] = [];
  let illegal = false;
  for (const move of game.moves) {
    if (state.status.type !== 'playing') break;
    if (!isStandardXiangqiLegalMove(state, move)) {
      illegal = true;
      break;
    }
    uciMoves.push(xiangqiMoveToPikafishUci(move));
    state = applyStandardXiangqiMove(state, move);
    states.push(state);
  }
  return { states, uciMoves, illegal };
}

export type XiangqiGatedLineBuilder = (
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'>,
  postBlunderState: XiangqiGameState,
  opts: XiangqiPuzzleMinerOptions,
) => Promise<GatedLineResult>;

/**
 * Phase 2: shared bounded verification of scan candidates; ambiguous later
 * keys reject the candidate. `gatedLine` defaults to the engine gate; the
 * corpus runner passes a cached wrapper of the same function (#1251).
 */
export async function judgeXiangqiMinerCandidates(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'>,
  game: XiangqiPuzzleMinerGame,
  states: readonly XiangqiGameState[],
  candidates: readonly XiangqiBlunderCandidate[],
  opts: XiangqiPuzzleMinerOptions,
  metrics: XiangqiPuzzleMinerMetrics,
  seenPositions: Set<string>,
  hooks: XiangqiPuzzleMinerHooks = {},
  gatedLine: XiangqiGatedLineBuilder = buildGatedLine,
): Promise<MinedPuzzleRecord[]> {
  const records: MinedPuzzleRecord[] = [];
  for (const candidate of candidates) {
    if (records.length >= opts.perGame) break;
    const postBlunderState = states[candidate.ply + 1] as XiangqiGameState;
    const candidateIdentity: XiangqiPuzzleMinerCandidate = {
      gameId: game.id,
      postBlunderPly: candidate.ply + 1,
      positionKey: positionRepetitionKey(postBlunderState),
      scan: candidate,
    };
    await hooks.candidateScanned?.(candidateIdentity);
    const built = await gatedLine(engine, postBlunderState, opts);
    metrics.verifyEvals += built.evals;
    if (!built.ok) {
      bumpReject(metrics, built.reason);
      await hooks.candidateJudged?.({
        ...candidateIdentity,
        verdict: 'reject',
        reason: built.reason,
        evidence: {
          phase: 'gated-line',
          evals: built.evals,
          ...(built.proofs ? { proofs: summarizeXiangqiLineMateProofs(built.proofs) } : {}),
        },
        puzzle: null,
      });
      continue;
    }
    const assemblyInput = {
      gameId: game.id,
      blunderPly: candidate.ply,
      postBlunderState,
      pv: built.pv,
      verifyScore: built.verifyScore,
      swingCp: candidate.swingCp,
      sourceMeta: game.meta,
    };
    const result = assembleMinedXiangqiPuzzle(assemblyInput, {
      maxSolutionPlies: opts.maxSolutionPlies,
      minSolutionPlies: opts.minSolutionPlies,
      quietKey: opts.quietKey === true,
      floorAfterTrim: opts.floorAfterTrim === true,
    });
    if (!result.ok) {
      bumpReject(metrics, result.reason);
      await hooks.candidateJudged?.({
        ...candidateIdentity,
        verdict: 'reject',
        reason: result.reason,
        evidence: {
          phase: 'assembly',
          evals: built.evals,
          verifyBestCp: built.verifyScore.scoreCp,
          verifySecondCp: built.secondScoreCp,
        },
        puzzle: null,
      });
      if (result.reason === 'too-short' && hooks.shortCandidateVerified) {
        // Relax only the length floor, after every retained solver move has
        // passed the shared uniqueness gate. Assembly still kernel-replays,
        // requires an expected mate to finish and validates the whole puzzle.
        const short = assembleMinedXiangqiPuzzle(assemblyInput, {
          maxSolutionPlies: opts.maxSolutionPlies,
          minSolutionPlies: 1,
          quietKey: opts.quietKey === true,
        });
        if (short.ok) {
          await hooks.shortCandidateVerified({
            disposition: 'verified-short',
            minSolutionPlies: opts.minSolutionPlies,
            puzzle: short.puzzle,
            gameId: game.id,
            blunderPly: candidate.ply,
            swingCp: candidate.swingCp,
            verifyBestCp: built.verifyScore.scoreCp,
            verifySecondCp: built.secondScoreCp,
          });
        }
      }
      continue;
    }
    await hooks.candidateJudged?.({
      ...candidateIdentity,
      verdict: 'pass',
      reason: null,
      evidence: {
        phase: 'verify',
        evals: built.evals,
        verifyBestCp: built.verifyScore.scoreCp,
        verifySecondCp: built.secondScoreCp,
        solutionPlies: result.puzzle.solution.length,
        ...(built.proofs ? { proofs: summarizeXiangqiLineMateProofs(built.proofs) } : {}),
      },
      puzzle: result.puzzle,
    });
    const positionKey = positionRepetitionKey(result.puzzle.initial);
    if (seenPositions.has(positionKey)) {
      bumpReject(metrics, 'duplicate-position');
      continue;
    }
    seenPositions.add(positionKey);
    metrics.verified += 1;
    for (const theme of result.puzzle.themes) {
      metrics.themes[theme] = (metrics.themes[theme] ?? 0) + 1;
    }
    records.push({
      puzzle: result.puzzle,
      gameId: game.id,
      blunderPly: candidate.ply,
      swingCp: candidate.swingCp,
      verifyBestCp: built.verifyScore.scoreCp,
      verifySecondCp: built.secondScoreCp,
    });
  }
  return records;
}

export type GatedLineResult =
  | {
      ok: true;
      pv: XiangqiMove[];
      verifyScore: XiangqiVerifyLine;
      secondScoreCp: number | null;
      evals: number;
      /** v4: the board proof of each mating solver move. */
      proofs?: XiangqiLineMateProof[];
      /** An advantage line ended at its material (`advantageEndsAtMaterial`). */
      materialEnd?: XiangqiAdvantageMaterialEnd;
    }
  | { ok: false; reason: string; evals: number; proofs?: XiangqiLineMateProof[] };

/** What a judgment record keeps of each proof: enough to audit the cost and
 * the outcome without the whole receipt. */
export function summarizeXiangqiLineMateProofs(proofs: readonly XiangqiLineMateProof[]) {
  return proofs.map((p) => ({
    move: p.move,
    mateIn: p.mateIn,
    method: p.method,
    verdict: p.verdict,
    reason: p.reason,
    ...(p.defences
      ? {
          oracleCalls: p.defences.oracleCalls,
          defenderNodes: p.defences.defenderNodes,
          elapsedMs: Math.round(p.defences.elapsedMs),
          failedAt: p.defences.failedAt,
        }
      : {}),
  }));
}

// Extend a solution line from the post-blunder position, verifying uniqueness at
// EVERY solver ply instead of trusting one PV. Each ply is judged by the shared
// verifyXiangqiSolverTurn (history-free FEN, adaptive MultiPV and the
// shared separation gate) — the SAME call the audit tool makes, so audit verdicts
// are definitionally consistent with what this gate enforced (#185). The
// defender reply is the engine's best (its uniqueness is not required). The
// candidate rejects at a non-unique solver key; accepted lines end at mate or the ply cap,
// and always ends on the solver's move.
export async function buildGatedLine(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'>,
  postBlunderState: XiangqiGameState,
  opts: XiangqiPuzzleMinerOptions,
): Promise<GatedLineResult> {
  if (!xiangqiPuzzleHasStartingChoice(postBlunderState))
    return { ok: false, reason: 'no-choice-at-root', evals: 0 };
  const gate = {
    winHi: opts.winHi,
    winRateK: opts.winRateK,
    minWinRateGap: opts.minWinRateGap,
    mateInOneMaxWinRate: opts.mateInOneMaxWinRate,
  };
  if (opts.verifyNodes !== 25_000_000 || opts.verifyDepth !== 0)
    return { ok: false, reason: 'verification-profile-mismatch', evals: 0 };
  const limits = { nodes: 25_000_000, movetimeMs: 90_000 };
  const pv: XiangqiMove[] = [];
  // Verify exactly the fresh puzzle the solver receives, not the source
  // game's repetition or no-progress history. Subsequent plies accumulate
  // only this solution's own history, just as in the trainer.
  let cur: XiangqiGameState = makeXiangqiPuzzleInitial(postBlunderState, postBlunderState.id);
  let firstScore: XiangqiVerifyLine | null = null;
  let firstSecondCp: number | null = null;
  let evals = 0;
  while (pv.length < opts.maxSolutionPlies) {
    if (cur.status.type !== 'playing') break;
    const firstSolverPly = pv.length === 0;
    const mateGoal =
      firstScore?.mate && firstScore.mate > 0 ? { type: 'checkmate' as const } : undefined;
    // After a unique mating key, an actual board mate completes the exercise;
    // already winning material alternatives do not invalidate its final move.
    const mateMove = mateGoal
      ? getStandardXiangqiLegalMoves(cur).find((move) =>
          completesXiangqiMateGoal(cur, move, pv.length, mateGoal),
        )
      : undefined;
    if (mateMove) {
      pv.push(mateMove);
      cur = applyStandardXiangqiMove(cur, mateMove);
      break;
    }
    let verified: Awaited<ReturnType<typeof verifyXiangqiSolverTurn>>;
    try {
      verified = await verifyXiangqiSolverTurn(
        engine,
        cur,
        pv.length,
        undefined,
        mateGoal,
        gate,
        mateGoal && firstScore?.mate ? firstScore.mate - pv.length / 2 : undefined,
      );
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'search-error', evals };
    }
    evals += verified.searches.length;
    const ply = verified.searches.at(-1);
    if (!ply && !verified.mateGoalEvidence) return { ok: false, reason: 'missing-best', evals };
    if (firstSolverPly) {
      firstScore = ply?.best ?? null;
      firstSecondCp = ply?.second?.scoreCp ?? null;
    }
    if (verified.judgment.verdict === 'unresolved')
      return { ok: false, reason: verified.judgment.reason, evals };
    if (verified.judgment.verdict !== 'pass') {
      if (firstSolverPly)
        return {
          ok: false,
          reason: ply?.reason === 'insufficient-separation' ? 'near-tie' : verified.judgment.reason,
          evals,
        };
      // Never publish an earlier preparation capture as if it were the full
      // payoff. A later ambiguous key requires review, not automatic cropping.
      return { ok: false, reason: 'followup-not-unique', evals };
    }
    const solverTok = ply?.lines[0]?.pvUci[0];
    const sq =
      verified.mateGoalEvidence?.winningMoves[0] ??
      (solverTok ? pikafishUciToXiangqiSquares(solverTok) : null);
    if (!sq) return { ok: false, reason: 'pv-parse', evals };
    const solverMove: XiangqiMove = { from: sq.from, to: sq.to };
    if (!isStandardXiangqiLegalMove(cur, solverMove))
      return { ok: false, reason: 'pv-illegal', evals };
    // A loud key fails assembly anyway; stop before spending the line's evals.
    if (firstSolverPly && opts.quietKey && !isXiangqiQuietKeyMove(cur, solverMove)) {
      return { ok: false, reason: 'loud-key', evals };
    }
    pv.push(solverMove);
    cur = applyStandardXiangqiMove(cur, solverMove);
    if (cur.status.type !== 'playing') break; // mate: line ends on the solver move
    if (pv.length >= opts.maxSolutionPlies) break;
    // Defender reply: the engine's best defense (uniqueness not required of it).
    await engine.newGame();
    const replyLines = await engine.analyzeFen(standardXiangqiEngineFen(cur), limits, 1);
    evals += 1;
    const replyTok = replyLines[0]?.pvUci[0];
    const rsq = replyTok ? pikafishUciToXiangqiSquares(replyTok) : null;
    if (!rsq || !replyTok) break;
    const replyMove: XiangqiMove = { from: rsq.from, to: rsq.to };
    if (!isStandardXiangqiLegalMove(cur, replyMove)) break;
    pv.push(replyMove);
    cur = applyStandardXiangqiMove(cur, replyMove);
    if (cur.status.type !== 'playing') {
      pv.pop(); // a defender move that ends the game is not a puzzle ply
      break;
    }
  }
  if (pv.length % 2 === 0) pv.pop(); // guarantee the line ends on the solver's move
  if (pv.length < 1 || !firstScore) return { ok: false, reason: 'too-short', evals };
  // A cooperative defence may shorten the displayed PV. Never publish that
  // shorter title using a proof that only established the original larger N.
  if (firstScore.mate !== null && firstScore.mate > 0 && pv.length !== 2 * firstScore.mate - 1)
    return { ok: false, reason: 'mate-goal-length-mismatch', evals };
  return { ok: true, pv, verifyScore: firstScore, secondScoreCp: firstSecondCp, evals };
}

/** Separation verdicts that do not apply to a mating turn under #1039. */
const MATE_GOAL_WAIVED_REASONS = new Set([
  'mate-not-unique',
  'insufficient-separation',
  'runner-up-mates',
]);

/** The share of the root advantage an advantage line cut at an ambiguous
 * turn must have won in material to be kept (decided 2026-12-03). "Most of"
 * the advantage: above half, with room for the positional part of the eval
 * and for the coarse cp-per-unit conversion below. */
export const XIANGQI_TRIMMED_ADVANTAGE_MIN_MATERIAL_SHARE = 0.6;

/** Centipawns per `XIANGQI_EXCHANGE_VALUE` unit (soldier 1, chariot 9). The
 * repo's other material table (`MATERIAL_CP` in puzzles-xiangqi-difficulty.ts)
 * prices a soldier at 100 and a chariot at 900, the same scale. Pikafish's cp
 * is normalised to win chances rather than to a soldier, so the comparison
 * with the engine score is approximate; the share above leaves room for it. */
export const XIANGQI_CP_PER_EXCHANGE_UNIT = 100;

/** Advantage lines whose later turn is ambiguous in the sense of "more than one
 * good move": the runner-up is too close, or also mates. A turn that fails for
 * another reason (the best move no longer wins, missing evidence) still
 * rejects the line. */
const ADVANTAGE_AMBIGUITY_REASONS = new Set([
  'insufficient-separation',
  'runner-up-mates',
  'mate-not-unique',
]);

export type XiangqiAdvantageMaterialEnd = {
  /** The solver ply that had more than one good move, and why. */
  ambiguousPly: number;
  ambiguousReason: string;
  /** Material the solver netted over the kept line and the defender's reply
   * to its last move, in cp. */
  netCp: number;
  /** What it had to reach: the share of (root score minus the solver's
   * starting material lead). */
  neededCp: number;
};

/**
 * End an advantage line once its material is won (decided 2026-12-03, the
 * lichess rule): `line` is the line as built up to a later solver turn that
 * had more than one good move. Keep it up to the solver's last capture
 * (`trimXiangqiWinningAdvantageMoves`). It must still be `minPlies` long,
 * else it rejects as before (`followup-not-unique`). The kept line must also
 * net, counting the defender's reply to its last move (so an immediate
 * recapture counts against it), at least `minMaterialShare` of the advantage
 * the root score claims beyond the solver's starting material lead; else
 * `trimmed-material-short`. That guard stops a small early grab from standing
 * in for a payoff that came later in the engine's line.
 */
export function xiangqiAdvantageLineEndAtMaterial(
  initial: XiangqiGameState,
  line: readonly XiangqiMove[],
  rootCp: number,
  minPlies: number,
  minMaterialShare: number,
):
  | { ok: true; pv: XiangqiMove[]; netCp: number; neededCp: number }
  | { ok: false; reason: string; netCp?: number; neededCp?: number } {
  if (initial.status.type !== 'playing') return { ok: false, reason: 'not-playing' };
  const solver = initial.status.turn;
  const solverLine = line.length % 2 === 0 ? line.slice(0, -1) : line.slice();
  const kept = trimXiangqiWinningAdvantageMoves(initial, solverLine);
  if (kept.length < minPlies) return { ok: false, reason: 'followup-not-unique' };
  let end = initial;
  for (const move of line.slice(0, kept.length + 1)) end = applyStandardXiangqiMove(end, move);
  const startLead = xiangqiMaterialBalance(initial.board, solver);
  const netCp = Math.round(
    (xiangqiMaterialBalance(end.board, solver) - startLead) * XIANGQI_CP_PER_EXCHANGE_UNIT,
  );
  const neededCp = Math.round(
    minMaterialShare * Math.max(0, rootCp - startLead * XIANGQI_CP_PER_EXCHANGE_UNIT),
  );
  if (netCp <= 0 || netCp < neededCp)
    return { ok: false, reason: 'trimmed-material-short', netCp, neededCp };
  return { ok: true, pv: kept, netCp, neededCp };
}

/**
 * The v4 line (#1254, `XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4`). A turn with
 * no mate is judged by the engine under the strict separation rule. A mating
 * turn follows #1039's goal rule: its move must be the only one that mates
 * within the moves left, and slower mates elsewhere are allowed. Every mating
 * solver move is then proved on the board against every defence
 * (kernel to mate in 3, else the engine-witness proof). The shown line is the
 * engine's moves with its best defence, and must run the full 2N-1 plies and
 * end in the solver's board mate. A line with no mating key stops at
 * `maxAdvantageSolutionPlies`, as before. With `advantageEndsAtMaterial` set
 * (decided 2026-12-03), a line with no mating key whose later solver turn has
 * more than one good move ends before that turn, at the solver's last capture,
 * under the material guard of `xiangqiAdvantageLineEndAtMaterial`; without it,
 * or on a mating line, that turn rejects the line (`followup-not-unique`).
 */
export async function buildDefenceProvedLine(
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'>,
  postBlunderState: XiangqiGameState,
  opts: XiangqiPuzzleMinerOptions,
  profile: XiangqiLineMateProfile = XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4,
): Promise<GatedLineResult> {
  if (!xiangqiPuzzleHasStartingChoice(postBlunderState))
    return { ok: false, reason: 'no-choice-at-root', evals: 0 };
  const gate = {
    winHi: opts.winHi,
    winRateK: opts.winRateK,
    minWinRateGap: opts.minWinRateGap,
    mateInOneMaxWinRate: opts.mateInOneMaxWinRate,
  };
  if (opts.verifyNodes !== 25_000_000 || opts.verifyDepth !== 0)
    return { ok: false, reason: 'verification-profile-mismatch', evals: 0 };
  const replyLimits = {
    nodes: profile.defenderReply.nodes,
    movetimeMs: profile.defenderReply.movetimeMs,
  };
  const oracle = pikafishXiangqiMateOracle(engine, standardXiangqiEngineFen);
  const advantageCap = Math.min(
    opts.maxSolutionPlies,
    opts.maxAdvantageSolutionPlies ?? opts.maxSolutionPlies,
  );
  const pv: XiangqiMove[] = [];
  const proofs: XiangqiLineMateProof[] = [];
  let cur: XiangqiGameState = makeXiangqiPuzzleInitial(postBlunderState, postBlunderState.id);
  let firstScore: XiangqiVerifyLine | null = null;
  let firstSecondCp: number | null = null;
  let mateIn: number | null = null;
  let ambiguous: { ply: number; reason: string } | null = null;
  let searches = 0;
  const evals = () => searches + oracle.calls();
  const reject = (reason: string): GatedLineResult => ({
    ok: false,
    reason,
    evals: evals(),
    ...(proofs.length ? { proofs } : {}),
  });
  const cap = () => (mateIn === null ? advantageCap : opts.maxSolutionPlies);
  while (pv.length < cap()) {
    if (cur.status.type !== 'playing') break;
    const firstSolverPly = pv.length === 0;
    const mateGoal = mateIn === null ? undefined : { type: 'checkmate' as const };
    // A move that mates at once ends the line; company is allowed there.
    const mateMove = mateGoal
      ? getStandardXiangqiLegalMoves(cur).find((move) =>
          completesXiangqiMateGoal(cur, move, pv.length, mateGoal),
        )
      : undefined;
    if (mateMove) {
      pv.push(mateMove);
      cur = applyStandardXiangqiMove(cur, mateMove);
      break;
    }
    let turn: Awaited<ReturnType<typeof verifyXiangqiSolverTurnV4>>;
    try {
      turn = await verifyXiangqiSolverTurnV4(engine, cur, pv.length, gate, profile);
    } catch (error) {
      return reject(error instanceof Error ? error.message : 'search-error');
    }
    searches += turn.searches.length;
    const ply = turn.searches.at(-1);
    if (!ply) return reject('missing-best');
    if (firstSolverPly) {
      firstScore = ply.best ?? null;
      firstSecondCp = ply.second?.scoreCp ?? null;
      mateIn = turn.mateIn;
      if (mateIn !== null && mateIn > profile.defenceProof.maxMateIn)
        return reject('mate-goal-beyond-cap');
    }
    // #1039's goal rule: a mating turn needs the only move that mates within
    // the moves left. A runner-up that mates slower, or wins material, does
    // not count against it, so the separation verdict is waived here and
    // uniqueness is judged within N below (engine runner-up, then the kernel).
    const goalOnly =
      mateIn !== null &&
      (turn.judgment.verdict === 'fail'
        ? MATE_GOAL_WAIVED_REASONS.has(turn.judgment.reason)
        : turn.judgment.verdict === 'unresolved' && turn.judgment.reason === 'separation-unstable');
    if (turn.judgment.verdict === 'unresolved' && !goalOnly) return reject(turn.judgment.reason);
    if (turn.judgment.verdict !== 'pass' && !goalOnly) {
      if (firstSolverPly)
        return reject(ply.reason === 'insufficient-separation' ? 'near-tie' : turn.judgment.reason);
      // Decided 2026-12-03: an advantage puzzle ends once the material is won,
      // so a later turn with more than one good move ends the line before it
      // (settled after the loop). A mating line still needs every move unique.
      if (
        mateIn === null &&
        opts.advantageEndsAtMaterial &&
        ADVANTAGE_AMBIGUITY_REASONS.has(turn.judgment.reason)
      ) {
        ambiguous = { ply: pv.length, reason: turn.judgment.reason };
        break;
      }
      return reject('followup-not-unique');
    }
    const solverMove = turn.answer;
    if (!solverMove) return reject('pv-parse');
    if (!isStandardXiangqiLegalMove(cur, solverMove)) return reject('pv-illegal');
    if (firstSolverPly && opts.quietKey && !isXiangqiQuietKeyMove(cur, solverMove))
      return reject('loud-key');
    if (mateIn !== null) {
      const left = mateIn - pv.length / 2;
      if (left < 1) return reject('mate-goal-length-mismatch');
      // A mate in one may have company (the grader takes any mate). Past
      // that, an engine runner-up that mates within the moves left is a
      // second answer; the kernel re-checks every move up to mate in 3.
      const runnerUp = ply.second?.mate ?? null;
      if (left > 1 && runnerUp !== null && runnerUp > 0 && runnerUp <= left)
        return reject(firstSolverPly ? 'mate-not-unique' : 'followup-not-unique');
      const proof = await proveXiangqiLineMateMove(
        cur,
        solverMove,
        left,
        oracle,
        undefined,
        profile,
      );
      proofs.push(proof);
      if (proof.verdict !== 'pass') return reject(proof.reason);
    }
    pv.push(solverMove);
    cur = applyStandardXiangqiMove(cur, solverMove);
    if (cur.status.type !== 'playing') break;
    if (pv.length >= cap()) break;
    await engine.newGame();
    const replyLines = await engine.analyzeFen(standardXiangqiEngineFen(cur), replyLimits, 1);
    searches += 1;
    const replyTok = replyLines[0]?.pvUci[0];
    const rsq = replyTok ? pikafishUciToXiangqiSquares(replyTok) : null;
    if (!rsq) break;
    const replyMove: XiangqiMove = { from: rsq.from, to: rsq.to };
    if (!isStandardXiangqiLegalMove(cur, replyMove)) break;
    pv.push(replyMove);
    cur = applyStandardXiangqiMove(cur, replyMove);
    if (cur.status.type !== 'playing') {
      pv.pop();
      break;
    }
  }
  if (ambiguous && opts.advantageEndsAtMaterial && firstScore) {
    const ended = xiangqiAdvantageLineEndAtMaterial(
      makeXiangqiPuzzleInitial(postBlunderState, postBlunderState.id),
      pv,
      firstScore.scoreCp,
      opts.minSolutionPlies,
      opts.advantageEndsAtMaterial.minMaterialShare,
    );
    if (!ended.ok) return reject(ended.reason);
    return {
      ok: true,
      pv: ended.pv,
      verifyScore: firstScore,
      secondScoreCp: firstSecondCp,
      evals: evals(),
      materialEnd: {
        ambiguousPly: ambiguous.ply,
        ambiguousReason: ambiguous.reason,
        netCp: ended.netCp,
        neededCp: ended.neededCp,
      },
    };
  }
  if (pv.length % 2 === 0) pv.pop();
  if (pv.length < 1 || !firstScore) return reject('too-short');
  if (mateIn !== null) {
    if (pv.length !== 2 * mateIn - 1) return reject('mate-goal-length-mismatch');
    let end = makeXiangqiPuzzleInitial(postBlunderState, postBlunderState.id);
    for (const move of pv) end = applyStandardXiangqiMove(end, move);
    const solver = postBlunderState.status.type === 'playing' ? postBlunderState.status.turn : null;
    if (
      end.status.type !== 'finished' ||
      end.status.winner !== solver ||
      (end.status.reason !== 'checkmate' && end.status.reason !== 'stalemate')
    )
      return reject('mate-line-not-mate');
  }
  return {
    ok: true,
    pv,
    verifyScore: firstScore,
    secondScoreCp: firstSecondCp,
    evals: evals(),
    ...(proofs.length ? { proofs } : {}),
  };
}

/** The v4 line with every kernel proof bounded by nodes alone (#1310,
 * `XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED`): the same judgment on
 * any machine. */
export const buildNodeBoundedDefenceProvedLine = (
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'>,
  postBlunderState: XiangqiGameState,
  opts: XiangqiPuzzleMinerOptions,
): Promise<GatedLineResult> =>
  buildDefenceProvedLine(
    engine,
    postBlunderState,
    opts,
    XIANGQI_PUZZLE_VERIFICATION_PROFILE_V4_NODE_BOUNDED,
  );

/** The node-bounded line with no automatic 100M search on a mating key
 * (`XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5`, 2026-12-04). */
export const buildV5DefenceProvedLine = (
  engine: Pick<PikafishEngine, 'newGame' | 'analyzeFen'>,
  postBlunderState: XiangqiGameState,
  opts: XiangqiPuzzleMinerOptions,
): Promise<GatedLineResult> =>
  buildDefenceProvedLine(engine, postBlunderState, opts, XIANGQI_PUZZLE_VERIFICATION_PROFILE_V5);

function bumpReject(metrics: XiangqiPuzzleMinerMetrics, reason: string): void {
  metrics.rejects[reason] = (metrics.rejects[reason] ?? 0) + 1;
}

// ── Output ───────────────────────────────────────────────────────────────────

// One puzzle per line: compact but diffable/mergeable. Must stay format-
// compatible with the loader in packages/game/src/puzzle-seed.ts.
export function renderXiangqiSeedFile(puzzles: readonly XiangqiPuzzle[]): string {
  const lines = puzzles.map((puzzle) => `    ${JSON.stringify(puzzle)}`);
  return `{\n  "format": "mistboard-puzzle-seed-v1",\n  "registry": "xiangqi",\n  "puzzles": [\n${lines.join(
    ',\n',
  )}\n  ]\n}\n`;
}

// Rewrite the seed's mined (xq-mined-*) section wholesale with this run's
// output — the same replace-the-corpus semantics the old --emit-module had —
// while preserving curated (non-mined-id) entries in their existing order.
function emitSeed(target: string, mined: readonly XiangqiPuzzle[]): void {
  let curated: XiangqiPuzzle[] = [];
  if (existsSync(target)) {
    const existing = JSON.parse(readFileSync(target, 'utf-8')) as { puzzles?: XiangqiPuzzle[] };
    curated = (existing.puzzles ?? []).filter((puzzle) => !puzzle.id.startsWith('xq-mined-'));
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, renderXiangqiSeedFile([...curated, ...mined]));
}

// Upsert this run's puzzles into the `puzzles` table (migration 105) as
// miner-owned rows: source_kind='mined' so the seed sync never reconciles them
// away, seq appended after the current max so serving order stays stable. An
// id that already exists keeps its seq (and, if seed-owned, its source_kind).
async function insertDbPuzzles(dbUrl: string, puzzles: readonly XiangqiPuzzle[]): Promise<void> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ next: string }>(
      'SELECT COALESCE(max(seq) + 1, 0)::text AS next FROM puzzles',
    );
    let seq = Number.parseInt(rows[0]?.next ?? '0', 10);
    for (const puzzle of puzzles) {
      await client.query(
        `INSERT INTO puzzles (id, variant, title, seq, goal_type, themes, solution_plies, data, source_kind, mined_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'mined', now())
         ON CONFLICT (id) DO UPDATE SET
           variant = EXCLUDED.variant,
           title = EXCLUDED.title,
           goal_type = EXCLUDED.goal_type,
           themes = EXCLUDED.themes,
           solution_plies = EXCLUDED.solution_plies,
           data = EXCLUDED.data,
           mined_at = now()`,
        [
          puzzle.id,
          puzzle.variant,
          puzzle.title,
          seq,
          puzzle.goal.type,
          [...puzzle.themes],
          puzzle.solution.length,
          JSON.stringify(puzzle),
        ],
      );
      seq += 1;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

function jsonlLine(record: MinedPuzzleRecord | VerifiedShortPuzzleRecord): string {
  const { puzzle } = record;
  const key = puzzle.solution[0];
  return JSON.stringify({
    id: puzzle.id,
    gameId: record.gameId,
    // The start position and whether the key move is quiet (no capture, no
    // check) ride on every record, so a run mined without --quiet-key can be
    // cut to its quiet subset afterwards without re-mining (#712).
    fen: standardXiangqiEngineFen(puzzle.initial),
    quietKey: key ? isXiangqiQuietKeyMove(puzzle.initial, key) : false,
    sourceUrl: puzzle.sourceGame?.attribution?.url ?? null,
    ply: record.blunderPly + 1,
    solver: puzzle.goal.winner ?? null,
    goal: puzzle.goal.type,
    centipawns: puzzle.goal.type === 'winning-advantage' ? (puzzle.goal.centipawns ?? null) : null,
    swingCp: record.swingCp,
    verifyBestCp: record.verifyBestCp,
    verifySecondCp: record.verifySecondCp,
    themes: puzzle.themes,
    solutionPlyCount: puzzle.solution.length,
    solution: puzzle.solution.map(standardXiangqiPuzzleMoveLabel),
    title: puzzle.title,
    ...('disposition' in record
      ? {
          disposition: record.disposition,
          minSolutionPlies: record.minSolutionPlies,
          puzzle,
        }
      : {}),
  });
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main(options: XiangqiPuzzleMinerOptions): Promise<void> {
  if (options.emitSeed || options.insertDb) {
    assertXiangqiPuzzleAdmissionProfile({
      ...XIANGQI_PUZZLE_ADMISSION_PROFILE,
      winHi: options.winHi,
      minWinRateGap: options.minWinRateGap,
      mateInOneMaxWinRate: options.mateInOneMaxWinRate,
      winRateK: options.winRateK,
    });
  }

  const startedAt = Date.now();
  const binary = options.binary ? resolve(options.binary) : pikafishXiangqiPath();
  const net = options.net ? resolve(options.net) : pikafishXiangqiNetPath(binary);

  const games =
    options.source === 'db'
      ? await loadDbGames(options)
      : options.source === 'json'
        ? loadJsonGames(options)
        : options.source === 'jsonl'
          ? loadDpxqJsonlGames(
              {
                gamesFile: options.gamesFile as string,
                classificationFile: options.classificationFile as string,
                rungs: parseRungs(options.rungs as string),
              },
              options,
            ).games
          : loadDirGames(options);
  const metrics: XiangqiPuzzleMinerMetrics = {
    gamesRequested: options.limit,
    gamesLoaded: games.length,
    gamesScanned: 0,
    gamesFailed: 0,
    gamesIllegalReplay: 0,
    positionsEvaluated: 0,
    verifyEvals: 0,
    candidates: 0,
    verified: 0,
    rejects: {},
    themes: {},
  };
  const seenPositions = new Set<string>();
  const records: MinedPuzzleRecord[] = [];
  const shortRecords: VerifiedShortPuzzleRecord[] = [];

  let cursor = 0;
  const workerCount = Math.max(1, Math.min(options.concurrency, Math.max(games.length, 1)));
  const workers = Array.from({ length: workerCount }, async () => {
    let engine = new PikafishEngine(binary, net, XIANGQI_PUZZLE_VERIFICATION_PROFILE.hashMb);
    await engine.init();
    try {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= games.length) break;
        const game = games[index] as XiangqiPuzzleMinerGame;
        try {
          const mined = await mineXiangqiPuzzleGame(engine, game, options, metrics, seenPositions, {
            shortCandidateVerified: async (record) => {
              shortRecords.push(record);
            },
          });
          records.push(...mined);
          metrics.gamesScanned += 1;
        } catch (err) {
          metrics.gamesFailed += 1;
          console.error(`game ${game.id} failed: ${(err as Error).message}`);
          engine.kill();
          engine = new PikafishEngine(binary, net, XIANGQI_PUZZLE_VERIFICATION_PROFILE.hashMb);
          await engine.init();
        }
        if ((index + 1) % 10 === 0 || index + 1 === games.length) {
          console.error(
            `progress: ${index + 1}/${games.length} games, ${metrics.verified} puzzles`,
          );
        }
      }
    } finally {
      engine.quit();
    }
  });
  await Promise.all(workers);

  // Deterministic output order regardless of worker interleaving.
  records.sort((a, b) => a.puzzle.id.localeCompare(b.puzzle.id));

  // Assembly already applied the shared endpoint and final length floor.
  const servedPuzzles = records.map((record) => record.puzzle);

  if (options.emitSeed) {
    const target = resolve(options.emitSeed);
    emitSeed(target, servedPuzzles);
    console.error(
      `wrote ${servedPuzzles.length} mined puzzles to ${target} — update the pins in packages/game/src/puzzles-seed.test.ts`,
    );
  }
  if (options.insertDb) {
    await insertDbPuzzles(options.dbUrl, servedPuzzles);
    console.error(
      `upserted ${servedPuzzles.length} mined puzzles into ${options.dbUrl.replace(/\/\/.*@/, '//<redacted>@')}`,
    );
  }
  mkdirSync(dirname(resolve(options.jsonl)), { recursive: true });
  const offlineRecords = [...records, ...shortRecords].sort((a, b) =>
    a.puzzle.id.localeCompare(b.puzzle.id),
  );
  writeFileSync(resolve(options.jsonl), offlineRecords.map((r) => `${jsonlLine(r)}\n`).join(''));
  console.error(`wrote sidecar ${resolve(options.jsonl)} (${offlineRecords.length} lines)`);

  const wallClockMs = Date.now() - startedAt;
  const summary = {
    kind: 'xiangqi-puzzle-mine-metrics',
    verificationProfile: XIANGQI_PUZZLE_VERIFICATION_PROFILE,
    admissionProfile: {
      ...XIANGQI_PUZZLE_ADMISSION_PROFILE,
      winHi: options.winHi,
      minWinRateGap: options.minWinRateGap,
      mateInOneMaxWinRate: options.mateInOneMaxWinRate,
      winRateK: options.winRateK,
    },
    source: options.source,
    games: {
      requested: metrics.gamesRequested,
      loaded: metrics.gamesLoaded,
      scanned: metrics.gamesScanned,
      failed: metrics.gamesFailed,
      illegalReplayTruncated: metrics.gamesIllegalReplay,
    },
    positionsEvaluated: metrics.positionsEvaluated,
    verifyEvals: metrics.verifyEvals,
    candidates: metrics.candidates,
    verified: metrics.verified,
    verifiedShort: shortRecords.length,
    yieldPuzzlesPerGamePct:
      metrics.gamesScanned > 0
        ? Math.round((metrics.verified / metrics.gamesScanned) * 10000) / 100
        : 0,
    yieldVerifiedPerCandidatePct:
      metrics.candidates > 0
        ? Math.round((metrics.verified / metrics.candidates) * 10000) / 100
        : 0,
    rejects: metrics.rejects,
    themes: metrics.themes,
    wallClockMs,
    secPerGame:
      metrics.gamesScanned > 0 ? Math.round(wallClockMs / metrics.gamesScanned / 10) / 100 : null,
    budgets: { scanNodes: options.scanNodes, verifyNodes: options.verifyNodes },
    thresholds: {
      swingCp: options.swingCp,
      winCp: options.winCp,
      decidedCp: options.decidedCp,
      uniqueGapCp: options.uniqueGapCp,
      winHi: options.winHi,
      winRateK: options.winRateK,
      minWinRateGap: options.minWinRateGap,
      mateInOneMaxWinRate: options.mateInOneMaxWinRate,
      minPly: options.minPly,
      maxSolutionPlies: options.maxSolutionPlies,
      minSolutionPlies: options.minSolutionPlies,
      quietKey: options.quietKey === true,
      floorAfterTrim: true,
      perGame: options.perGame,
    },
    concurrency: workerCount,
    seed: options.seed,
    offset: options.offset,
  };
  // The LAST stdout line is the machine-parseable metrics object.
  console.log(JSON.stringify(summary));
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function printUsage(): void {
  console.log(`usage: node_modules/.bin/tsx scripts/variant-lab/xiangqi-puzzle-miner.ts [options]

Mines lichess-style standard-xiangqi puzzles from real games with Pikafish.

Corpus:
  --source db|dir|json|jsonl
                          db = historical_xiangqi_games via DATABASE_URL; dir = game files;
                          jsonl = the private DPXQ exporter's local-games.jsonl. Default: db.
  --classification FILE   jsonl: game-classifications.jsonl joined on id; only uses.localMining
                          and uses.puzzlePosition games in --rungs are mined.
  --rungs LIST            jsonl: rungs to mine, e.g. 1-3 or 1,2,5.
                          The resumable corpus run is scripts/variant-lab/xiangqi-corpus-mine.ts.
  --dir PATH              Directory of game files (dir mode). dpxq HTML or any importXiangqiGame notation.
  --db-url URL            Postgres URL. Default: $DATABASE_URL or the local dev database.
  --ply-min N             Minimum game plies. Default: 20.
  --limit N               Games to mine (0 = all). Default: 50.
  --offset N              Skip the first N games of the ordered corpus. Default: 0.
  --seed N                Deterministic corpus shuffle before offset/limit (0 = no shuffle). Default: 0.

Engine:
  --concurrency N         Parallel engine workers (per-game granularity). Default: 4.
  --scan-nodes N          Phase-1 node budget per position (MultiPV 2). Default: 60000.
  --verify-nodes N        Shared verification budget; fixed at 25000000 (with 5M check and selective 100M).
  --verify-depth N        Retired depth target; must be 0 (node budgets, completed depth checked).
  --binary PATH           Pikafish binary override (default: pikafishXiangqiPath()).
  --net PATH              NNUE net override (default: pikafish.nnue beside the binary).

Detection:
  --swing-cp N            Min eval the game move lost vs the engine best. Default: 199.
  --win-cp N              Min post-blunder eval for the solver (or mate). Default: 199.
  --decided-cp N          Skip positions already at |eval| >= N pre-blunder. Default: 635.
  --unique-gap-cp N       (legacy) Min best-vs-second gap; the per-ply gate below supersedes it. Default: 119.
  --win-hi F              Per-ply gate: min win prob for the best solver line. Default: 0.80.
  --min-win-rate-gap F    Required best-vs-runner-up chance gap. Default: 0.35.
  --mate-in-one-max-win-rate F  Largest allowed non-immediate winning chance. Default: 0.80.
  --win-rate-k F          Producing network's score curve. Default: 0.00465696.
  --min-ply N             Skip game plies before N (opening filter). Default: 8.
  --max-solution-plies N  Solution-line cap (normalized to odd). Default: 7.
  --min-solution-plies N  Minimum solution plies for seed/DB output. Default: 3.
  --per-game N            Max puzzles mined per game. Default: 3.

Output:
  --emit-seed             Rewrite the mined section of the committed seed asset
                          (packages/game/seed/puzzles/xiangqi.json; override with --seed-path).
                          Curated (non-mined-id) entries are kept.
  --seed-path PATH        Seed asset target for --emit-seed.
  --insert-db             Upsert this run's puzzles into the puzzles table at --db-url
                          (source_kind='mined'; the boot-time seed sync never touches them).
  --jsonl PATH            Sidecar path. Default: scripts/variant-lab/out/xiangqi-puzzle-mine.jsonl.
                          Also retains verified-short candidates with full puzzle data;
                          these remain rejected for seed/DB output and live workers.

The last stdout line is always a metrics JSON object (kind=xiangqi-puzzle-mine-metrics).`);
}

// Only run when invoked directly (tsx scripts/.../xiangqi-puzzle-miner.ts), not
// when imported for its exports (e.g. renderXiangqiSeedFile in a backfill script).
if (import.meta.url === `file://${process.argv[1]}`) {
  await main(parseCliOptions());
}
