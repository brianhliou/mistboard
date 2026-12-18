// Server-side source of the SERVED puzzle corpus (#183).
//
// Puzzle content lives in the `puzzles` table (see migrations/105_puzzles.sql);
// the committed seed assets in packages/game/seed/ are synced into it here, on
// first use, gated on a content hash. That makes deploys zero-manual-ops: a
// `git push` that changes the seed re-syncs on the next puzzle request, an
// unchanged deploy is a no-op, and miner-appended rows (source_kind='mined')
// are never touched by the reconciliation.
//
// Persistence-off runtimes (dev:memory, unit tests) serve the seed directly —
// the same corpus, the same order — so the puzzle surface behaves identically
// without Postgres.
//
// Serving order is the `seq` column (registry concatenation order, matching
// the pre-#183 in-memory aggregation); the snapshot caches rows in memory with
// a short TTL so routes stay array-shaped and miner inserts show up without a
// restart. An expired snapshot keeps serving while the next one loads, and a
// reload reads and derives only the rows whose content changed (#1378): doing
// the whole corpus at once stalled every game on the server. Rows whose variant is not a known puzzle variant are SKIPPED with a
// warning (fail-closed: unknown variants never reach dispatch).

import {
  deriveXiangqiPuzzleDifficulty,
  detectXiangqiPuzzleMotifs,
  isRetiredGameSpec,
  JUNGLE_SPEC_ID,
  type JunglePuzzle,
  readXiangqiPositionOnlyPuzzle,
  XIANGQI_SPEC_ID,
  type XiangqiMotifId,
  type XiangqiPuzzle,
  type XiangqiTrainingTagId,
  xiangqiPuzzleTrainingTags,
} from '@mistboard/game';
import {
  loadAllSeedPuzzles,
  loadSeedSourceGames,
  seedPuzzleContentHash,
} from '@mistboard/game/puzzle-seed';
import type pg from 'pg';
import { observeBackgroundJob } from './obs.js';
import { getPool, isInitialized, withTransaction } from './persistence-db.js';

export type StoredPuzzle = JunglePuzzle | XiangqiPuzzle;
export type PuzzleTagId = XiangqiTrainingTagId | NonNullable<XiangqiPuzzle['tags']>[number];

export type PuzzleStoreSnapshot = {
  // Every stored puzzle (including hidden-from-discovery variants), seq order.
  puzzles: readonly StoredPuzzle[];
  byId: ReadonlyMap<string, StoredPuzzle>;
  // Offline difficulty prior per standard-xiangqi puzzle, derived here rather
  // than stored. It is a pure function of the puzzle record, so deriving it
  // alongside the snapshot cannot drift from the content the way a column
  // would, and every future mined batch gets a difficulty without the
  // publication path having to remember to populate one. Derived once per
  // puzzle and kept until its content changes.
  //
  // A real `difficulty` column is still wanted the day selection moves
  // server-side and needs a SQL band query (#302); until then this is the same
  // number with none of the backfill surface.
  difficultyById: ReadonlyMap<string, number>;
  // Named kill patterns (杀法) per standard-xiangqi checkmate puzzle, derived
  // the same way and for the same reasons (#324): a pure function of the
  // solution line, 0.17ms per puzzle, so it can never disagree with the
  // record it describes. The column #302 anticipates arrives with the SQL
  // band query that needs it. Only puzzles with at least one motif appear.
  motifsById: ReadonlyMap<string, readonly XiangqiMotifId[]>;
  // Every tag the trainer filters by, per standard-xiangqi puzzle: its kill
  // patterns plus mate-in-N, phase, goal and length, derived here for the same
  // reason. The `themes` stored at mining time are not read, so a tag rule
  // added later (matein4, 2026-10-28) covers the whole corpus on the next load.
  // Explicit player provenance is appended from the stored record.
  tagsById: ReadonlyMap<string, readonly PuzzleTagId[]>;
  source: 'database' | 'seed';
};

// Jungle is omitted from the discoverable pool (list + random) while its
// puzzle surface is parked. Its puzzles stay resolvable by id/short-code below
// (puzzleById scans the whole store), so existing links do not hard-404.
// Remove a variant from this filter to surface it again.
const UNDISCOVERABLE_PUZZLE_VARIANTS: ReadonlySet<string> = new Set([JUNGLE_SPEC_ID]);

export function discoverablePuzzles(store: PuzzleStoreSnapshot): StoredPuzzle[] {
  return store.puzzles.filter((puzzle) => !UNDISCOVERABLE_PUZZLE_VARIANTS.has(puzzle.variant));
}

/** Count only the pool the public list can discover, with exact player tags. */
export async function playerPuzzleCount(
  slug: string,
  store?: PuzzleStoreSnapshot,
): Promise<number> {
  const snapshot = store ?? (await getPuzzleStore());
  return discoverablePuzzles(snapshot).filter((puzzle) =>
    snapshot.tagsById.get(puzzle.id)?.includes(`player:${slug}`),
  ).length;
}

/** playerPuzzleCount for every player in one pass, keyed by slug. */
export async function playerPuzzleCounts(
  store?: PuzzleStoreSnapshot,
): Promise<Map<string, number>> {
  const snapshot = store ?? (await getPuzzleStore());
  const counts = new Map<string, number>();
  for (const puzzle of discoverablePuzzles(snapshot)) {
    for (const tag of new Set(snapshot.tagsById.get(puzzle.id) ?? [])) {
      if (!tag.startsWith('player:')) continue;
      const slug = tag.slice('player:'.length);
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
  }
  return counts;
}

const KNOWN_PUZZLE_VARIANTS: ReadonlySet<string> = new Set([JUNGLE_SPEC_ID, XIANGQI_SPEC_ID]);

export const SERVED_PUZZLE_FILTER = 'hidden_reason IS NULL';

const SEED_SYNC_SLOT = 'puzzles';
const SEED_SYNC_LOCK_KEY = 'mistboard:puzzle-seed-sync';
// Short enough that miner-appended rows show up without a redeploy, long
// enough that the row scan never sits on the request hot path.
const SNAPSHOT_TTL_MS = 5 * 60_000;

let snapshot: PuzzleStoreSnapshot | null = null;
let snapshotLoadedAt = 0;
let seedSyncChecked = false;
let inFlight: Promise<PuzzleStoreSnapshot> | null = null;

/** One puzzle with everything derived from it. */
type PuzzleEntry = {
  puzzle: StoredPuzzle;
  difficulty?: number;
  motifs?: readonly XiangqiMotifId[];
  tags?: readonly PuzzleTagId[];
};
// Keyed by puzzle id. `entry` is null for a row that is withheld from serving,
// so a bad row is judged (and warned about) once per content change.
type CachedRow = { digest: string; entry: PuzzleEntry | null };
let cachedRows: ReadonlyMap<string, CachedRow> = new Map();

// Rows fetched per query on a load, and how long derivation may hold the event
// loop before other requests get a turn. Every live game shares this loop.
const LOAD_CHUNK_ROWS = 500;
const DERIVE_SLICE_MS = 10;
// The fingerprint covers every column a cached entry depends on.
const ROW_DIGEST_SQL = "md5(position_only::text || ':' || data::text)";

/** Distinct signed-in reporters, not clicks or sessions. Guest reports are kept
 * as evidence but never count: a guest device id is free to mint. Review clears
 * pending reports. */
export const PUZZLE_REPORT_WITHHOLD_THRESHOLD = 3;
const REPORT_HIDDEN_REASON = 'puzzle-reports';
export const PUZZLE_REPORT_REASONS = [
  'wrong-solution',
  'second-winning-move',
  'wrong-theme',
  'other',
] as const;
export type PuzzleReportReason = (typeof PUZZLE_REPORT_REASONS)[number];
export type PuzzleReportEvidence = {
  initial: StoredPuzzle['initial'];
  position: StoredPuzzle['initial'];
  moves: { from: string; to: string }[];
  movePlayed: { from: string; to: string } | null;
  solution: StoredPuzzle['solution'];
  /** The reporter's optional free-text note, trimmed and capped. Admin-only,
   * like the rest of the evidence. */
  note?: string;
};
/** Longest note a reporter may attach; the dialog's textarea uses the same cap. */
export const PUZZLE_REPORT_NOTE_MAX = 500;
export type PuzzleReport = {
  puzzleId: string;
  userId: string | null;
  deviceId: string | null;
  reason: PuzzleReportReason;
  evidence: PuzzleReportEvidence;
  createdAt: string;
  withheld: boolean;
};
const memoryReports = new Map<string, PuzzleReport>();
const memoryWithheld = new Set<string>();
const memoryReviewed = new Set<string>();

// Memory mode is a local preview. Production evidence and review live in SQL.
export async function recordPuzzleReport(input: Omit<PuzzleReport, 'createdAt' | 'withheld'>) {
  const reporter = input.userId ? `account:${input.userId}` : `guest:${input.deviceId}`;
  if (!input.userId && !input.deviceId) throw new Error('puzzle reporter required');
  if (!isInitialized()) {
    const key = `${input.puzzleId}|${reporter}`;
    if (!memoryReports.has(key)) {
      memoryReports.set(key, { ...input, createdAt: new Date().toISOString(), withheld: false });
    }
    const count = [...memoryReports.entries()].filter(
      ([key, r]) => r.puzzleId === input.puzzleId && r.userId && !memoryReviewed.has(key),
    ).length;
    if (count >= PUZZLE_REPORT_WITHHOLD_THRESHOLD) memoryWithheld.add(input.puzzleId);
    snapshot = null;
    return;
  }
  await withTransaction(async (db) => {
    // Serialize inserts and reviews for one puzzle. Concurrent reporters must
    // see each other's committed count before deciding whether to withhold.
    await db.query('SELECT id FROM puzzles WHERE id = $1 FOR UPDATE', [input.puzzleId]);
    await db.query(
      `INSERT INTO puzzle_reports (puzzle_id, reporter, user_id, device_id, reason, evidence)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (puzzle_id, reporter) DO NOTHING`,
      [
        input.puzzleId,
        reporter,
        input.userId,
        input.deviceId,
        input.reason,
        JSON.stringify(input.evidence),
      ],
    );
    await db.query(
      `UPDATE puzzles SET hidden_reason = $2
       WHERE id = $1 AND hidden_reason IS NULL
         AND (SELECT count(*) FROM puzzle_reports
              WHERE puzzle_id = $1 AND reviewed_at IS NULL
                AND user_id IS NOT NULL) >= $3`,
      [input.puzzleId, REPORT_HIDDEN_REASON, PUZZLE_REPORT_WITHHOLD_THRESHOLD],
    );
  });
  await dropSnapshot();
}

export async function listPuzzleReports(): Promise<PuzzleReport[]> {
  if (!isInitialized()) {
    return [...memoryReports.entries()]
      .filter(([key]) => !memoryReviewed.has(key))
      .map(([, r]) => ({ ...r, withheld: memoryWithheld.has(r.puzzleId) }));
  }
  const { rows } = await getPool().query<PuzzleReport>(
    `SELECT r.puzzle_id AS "puzzleId", r.user_id AS "userId", r.device_id AS "deviceId",
            r.reason, r.evidence, r.created_at::text AS "createdAt",
            (p.hidden_reason IS NOT NULL) AS withheld
       FROM puzzle_reports r JOIN puzzles p ON p.id = r.puzzle_id
      WHERE r.reviewed_at IS NULL
      ORDER BY r.created_at, r.puzzle_id LIMIT 200`,
  );
  return rows;
}

export async function reviewPuzzleReports(
  puzzleId: string,
  decision: 'dismiss' | 'retire',
  reviewerId: string | null,
): Promise<void> {
  if (!isInitialized()) {
    let reviewed = false;
    for (const [key, report] of memoryReports) {
      if (report.puzzleId === puzzleId && !memoryReviewed.has(key)) {
        memoryReviewed.add(key);
        reviewed = true;
      }
    }
    if (!reviewed) return;
    if (decision === 'dismiss') memoryWithheld.delete(puzzleId);
    else memoryWithheld.add(puzzleId);
    snapshot = null;
    return;
  }
  await withTransaction(async (db) => {
    await db.query('SELECT id FROM puzzles WHERE id = $1 FOR UPDATE', [puzzleId]);
    const reviewed = await db.query(
      `UPDATE puzzle_reports SET reviewed_at = now(), reviewed_by = $2, decision = $3
        WHERE puzzle_id = $1 AND reviewed_at IS NULL RETURNING puzzle_id`,
      [puzzleId, reviewerId, decision],
    );
    if (!reviewed.rowCount) return;
    // Preserve unrelated editorial holds. Dismissal releases only our hold;
    // retirement is durable and is never cleared by a later dismissal.
    await db.query(
      `UPDATE puzzles SET hidden_reason = $2
        WHERE id = $1 AND (hidden_reason IS NULL OR hidden_reason = $3)`,
      [puzzleId, decision === 'retire' ? 'reported-puzzle-retired' : null, REPORT_HIDDEN_REASON],
    );
  });
  await dropSnapshot();
}

// A report or a review must show on the next read, so it drops the snapshot
// instead of letting it serve stale. Waiting out an in-flight load first keeps
// an older one from repopulating the cache; whether that load succeeded does
// not matter, the write it follows is already committed.
async function dropSnapshot(): Promise<void> {
  await inFlight?.catch(() => {});
  snapshot = null;
}

export function resetPuzzleStoreForTests(): void {
  cachedRows = new Map();
  snapshot = null;
  snapshotLoadedAt = 0;
  seedSyncChecked = false;
  inFlight = null;
  memoryReports.clear();
  memoryWithheld.clear();
  memoryReviewed.clear();
}

export async function getPuzzleStore(): Promise<PuzzleStoreSnapshot> {
  if (!isInitialized()) {
    if (snapshot?.source !== 'seed') {
      snapshot = assembleSnapshot(
        (loadAllSeedPuzzles() as readonly StoredPuzzle[])
          .filter((p) => !memoryWithheld.has(p.id))
          .flatMap((p) => deriveEntry(p) ?? []),
        'seed',
      );
    }
    return snapshot;
  }
  const current = snapshot?.source === 'database' ? snapshot : null;
  if (current && Date.now() - snapshotLoadedAt < SNAPSHOT_TTL_MS) return current;
  if (!inFlight) {
    inFlight = observeBackgroundJob('puzzle_snapshot_load', loadFromDatabase).finally(() => {
      inFlight = null;
    });
  }
  if (!current) return inFlight;
  // Expired: serve what we have and refresh behind it. A failed refresh keeps
  // the last good corpus up, and the next read tries again.
  inFlight.catch((error: unknown) => {
    console.warn('puzzle-store: refresh failed, serving the previous snapshot', {
      message: error instanceof Error ? error.message : String(error),
    });
  });
  return current;
}

// History thumbnails for puzzles that left the serving set (withheld after a
// report or an editorial review). The player already saw the starting position;
// this read never puts the puzzle back into play, and a retired variant's rows
// stay out exactly as they do in the snapshot.
export async function loadPuzzlesOutsideServingSet(
  ids: readonly string[],
): Promise<Map<string, StoredPuzzle>> {
  const found = new Map<string, StoredPuzzle>();
  if (!ids.length) return found;
  if (!isInitialized()) {
    for (const puzzle of loadAllSeedPuzzles() as readonly StoredPuzzle[])
      if (ids.includes(puzzle.id)) found.set(puzzle.id, puzzle);
    return found;
  }
  const { rows } = await getPool().query<{ data: StoredPuzzle }>(
    'SELECT id, data FROM puzzles WHERE id = ANY($1::text[])',
    [[...ids]],
  );
  for (const row of rows) {
    if (isRetiredGameSpec(row.data.variant) || !KNOWN_PUZZLE_VARIANTS.has(row.data.variant))
      continue;
    found.set(row.data.id, row.data);
  }
  return found;
}

type PuzzleRow = { id: string; digest: string; position_only: boolean; data: StoredPuzzle };

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

async function loadFromDatabase(): Promise<PuzzleStoreSnapshot> {
  if (!seedSyncChecked) {
    await ensureSeedSynced();
    seedSyncChecked = true;
  }
  // hidden_reason IS NULL is the serving set. A puzzle is withheld rather than
  // deleted (migration 129): the set this hides asks the solver nothing, which
  // no rating can fix, but re-mining to recover one is expensive and the reason
  // string is worth keeping. Clearing the column serves it again.
  const { rows: served } = await getPool().query<{ id: string; digest: string }>(
    `SELECT id, ${ROW_DIGEST_SQL} AS digest FROM puzzles
      WHERE ${SERVED_PUZZLE_FILTER} ORDER BY seq, id`,
  );
  const rows = new Map<string, CachedRow>();
  const changed: string[] = [];
  for (const { id, digest } of served) {
    const cached = cachedRows.get(id);
    if (cached?.digest === digest) rows.set(id, cached);
    else changed.push(id);
  }
  let sliceStart = performance.now();
  for (let start = 0; start < changed.length; start += LOAD_CHUNK_ROWS) {
    const { rows: fetched } = await getPool().query<PuzzleRow>(
      `SELECT id, ${ROW_DIGEST_SQL} AS digest, position_only, data FROM puzzles
        WHERE ${SERVED_PUZZLE_FILTER} AND id = ANY($1::text[])`,
      [changed.slice(start, start + LOAD_CHUNK_ROWS)],
    );
    for (const row of fetched) {
      if (performance.now() - sliceStart >= DERIVE_SLICE_MS) {
        await yieldToEventLoop();
        sliceStart = performance.now();
      }
      rows.set(row.id, { digest: row.digest, entry: entryFromRow(row) });
    }
  }
  // Replacing the map drops rows that left the serving set.
  cachedRows = rows;
  snapshot = assembleSnapshot(
    served.flatMap(({ id }) => rows.get(id)?.entry ?? []),
    'database',
  );
  snapshotLoadedAt = Date.now();
  return snapshot;
}

function entryFromRow(row: PuzzleRow): PuzzleEntry | null {
  if (row.position_only && (row.data.variant !== XIANGQI_SPEC_ID || !row.data.credit)) {
    console.warn('puzzle-store: withholding position-only row without credit', {
      id: row.data.id,
    });
    return null;
  }
  // A retired variant's rows (Fortress Xiangqi's mined puzzles, 2026-10-11)
  // stay in the table but are never served: every route then answers their
  // ids with a clean 404. Skipped quietly, since they are expected, not a
  // bad insert worth a warning.
  if (isRetiredGameSpec(row.data.variant)) return null;
  // Fail-closed: a row with an unknown variant (bad insert, future variant
  // deployed out of order) is withheld from serving, never dispatched.
  if (!KNOWN_PUZZLE_VARIANTS.has(row.data.variant)) {
    console.warn(`puzzle-store: skipping puzzle ${row.data.id} with unknown variant`, {
      variant: row.data.variant,
    });
    return null;
  }
  return deriveEntry(row.data);
}

function deriveEntry(input: StoredPuzzle): PuzzleEntry | null {
  let puzzle = input;
  if (puzzle.variant !== XIANGQI_SPEC_ID) return { puzzle };
  if ('credit' in puzzle) {
    try {
      puzzle = readXiangqiPositionOnlyPuzzle(puzzle);
    } catch {
      console.warn('puzzle-store: withholding invalid position-only puzzle', { id: puzzle.id });
      return null;
    }
  }
  const entry: PuzzleEntry = { puzzle };
  // Read off the record without replaying it, so even a line that will not
  // replay below is still filterable by mate, phase, goal and length. A row
  // too malformed to read (no solution) goes untagged: one bad row must not
  // fail the whole store load and take every puzzle down with it.
  try {
    entry.tags = xiangqiPuzzleTrainingTags(puzzle);
  } catch (error) {
    console.warn(`puzzle-store: training tags failed for ${puzzle.id}`, {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    entry.difficulty = deriveXiangqiPuzzleDifficulty(puzzle).score;
    const motifs = detectXiangqiPuzzleMotifs(puzzle);
    if (motifs.length > 0) {
      entry.motifs = motifs;
      entry.tags = [...motifs, ...(entry.tags ?? [])];
    }
  } catch (error) {
    // A puzzle whose line will not replay still has to serve; it simply
    // falls back to the depth-only seed rating at the call site.
    console.warn(`puzzle-store: difficulty derivation failed for ${puzzle.id}`, {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  if (Array.isArray(puzzle.tags)) {
    const players = puzzle.tags.filter(
      (tag) => typeof tag === 'string' && tag.startsWith('player:') && tag.length > 7,
    );
    entry.tags = [...new Set([...(entry.tags ?? []), ...players])];
  }
  return entry;
}

function assembleSnapshot(
  entries: readonly PuzzleEntry[],
  source: PuzzleStoreSnapshot['source'],
): PuzzleStoreSnapshot {
  const byId = new Map<string, StoredPuzzle>();
  const difficultyById = new Map<string, number>();
  const motifsById = new Map<string, readonly XiangqiMotifId[]>();
  const tagsById = new Map<string, readonly PuzzleTagId[]>();
  for (const { puzzle, difficulty, motifs, tags } of entries) {
    byId.set(puzzle.id, puzzle);
    if (difficulty !== undefined) difficultyById.set(puzzle.id, difficulty);
    if (motifs) motifsById.set(puzzle.id, motifs);
    if (tags) tagsById.set(puzzle.id, tags);
  }
  return {
    puzzles: entries.map((entry) => entry.puzzle),
    byId,
    difficultyById,
    motifsById,
    tagsById,
    source,
  };
}

// Upsert the committed seed corpus into the puzzles/puzzle_source_games tables.
// Hash-gated (a no-op on every boot after an unchanged deploy) and fully
// reconciling when the seed changed: seed-owned rows are upserted AND removed
// when they left the seed, miner-owned rows are never touched. Runs inside one
// transaction under an advisory lock so concurrent first requests (or several
// server processes) cannot interleave. Its read-only mirror, which prints what
// a candidate seed would insert/update/delete in prod, is
// puzzle-seed-sync-plan.ts: change the two together.
/** The hidden_reason a retired variant's puzzles carry (matches migration 143). */
export const RETIRED_VARIANT_HIDDEN_REASON = 'retired-variant';

async function ensureSeedSynced(): Promise<void> {
  const seedHash = seedPuzzleContentHash();
  const current = await readSyncedHash(getPool());
  if (current === seedHash) return;

  await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [SEED_SYNC_LOCK_KEY]);
    // Another process may have completed the sync while we waited on the lock.
    if ((await readSyncedHash(client)) === seedHash) return;

    const puzzles = loadAllSeedPuzzles();
    for (const [index, puzzle] of puzzles.entries()) {
      // A seed puzzle of a retired variant (docs-private/variant-retirement-
      // plan.md, #396) is stored withheld, whatever order the migration that
      // withholds existing rows (143) and this sync run in: a fresh database
      // seeds after migrating, and without this the retired puzzles came back.
      // A reason already on the row is never cleared; the seed's rows go in
      // Stage 2 of the plan.
      const hiddenReason = isRetiredGameSpec(puzzle.variant) ? RETIRED_VARIANT_HIDDEN_REASON : null;
      await client.query(
        `INSERT INTO puzzles (id, variant, title, seq, goal_type, themes, solution_plies, data, source_kind, hidden_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'seed', $9)
         ON CONFLICT (id) DO UPDATE SET
           variant = EXCLUDED.variant,
           title = EXCLUDED.title,
           seq = EXCLUDED.seq,
           goal_type = EXCLUDED.goal_type,
           themes = EXCLUDED.themes,
           solution_plies = EXCLUDED.solution_plies,
           data = EXCLUDED.data,
           source_kind = 'seed',
           hidden_reason = COALESCE(puzzles.hidden_reason, EXCLUDED.hidden_reason)`,
        [
          puzzle.id,
          puzzle.variant,
          puzzle.title,
          index,
          puzzle.goal.type,
          [...puzzle.themes],
          puzzle.solution.length,
          JSON.stringify(puzzle),
          hiddenReason,
        ],
      );
    }
    await client.query(
      `DELETE FROM puzzles WHERE source_kind = 'seed' AND NOT (id = ANY($1::text[]))`,
      [puzzles.map((puzzle) => puzzle.id)],
    );

    const sourceGames = loadSeedSourceGames();
    const games = [...sourceGames.jungle];
    for (const game of games) {
      await client.query(
        `INSERT INTO puzzle_source_games (id, variant, data, source_kind)
         VALUES ($1, $2, $3, 'seed')
         ON CONFLICT (id) DO UPDATE SET
           variant = EXCLUDED.variant,
           data = EXCLUDED.data,
           source_kind = 'seed'`,
        [game.id, game.variant, JSON.stringify(game)],
      );
    }
    await client.query(
      `DELETE FROM puzzle_source_games WHERE source_kind = 'seed' AND NOT (id = ANY($1::text[]))`,
      [games.map((game) => game.id)],
    );

    await client.query(
      `INSERT INTO puzzle_seed_sync (slot, seed_hash, synced_at)
       VALUES ($1, $2, now())
       ON CONFLICT (slot) DO UPDATE SET seed_hash = EXCLUDED.seed_hash, synced_at = now()`,
      [SEED_SYNC_SLOT, seedHash],
    );
    console.log(
      `puzzle-store: seed sync applied (${puzzles.length} puzzles, ${games.length} source games, hash ${seedHash.slice(0, 12)})`,
    );
  });
}

type Queryable = {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<pg.QueryResult<T>>;
};

async function readSyncedHash(db: Queryable): Promise<string | null> {
  const { rows } = await db.query<{ seed_hash: string }>(
    'SELECT seed_hash FROM puzzle_seed_sync WHERE slot = $1',
    [SEED_SYNC_SLOT],
  );
  return rows[0]?.seed_hash ?? null;
}
