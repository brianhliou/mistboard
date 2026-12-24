import type { IncomingMessage, ServerResponse } from 'node:http';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { broadcastRecordsCredit, xiangqiBroadcastRoundStart } from '@mistboard/game';
import { clientIpForRateLimit, createAuthRateLimiter } from '../auth-rate-limit.js';
import { observeBackgroundJob } from '../obs.js';
import * as persistence from './../persistence.js';
import { cachedPlayers } from '../player-pages.js';
import { playerPuzzleCount } from '../puzzle-store.js';
import { staleWhileRevalidate } from '../stale-while-revalidate.js';
import { XIANGQI_ANALYSIS_ENGINE_ID, XIANGQI_ANALYSIS_REQUEST_DEPTH } from '../xiangqi-analysis.js';
import { handleXiangqiBroadcastAnalysisRoutes } from '../xiangqi-broadcast-analysis.js';
import { roundNumberFromRoundId } from '../xiangqi-broadcast-discovery.js';
import {
  buildBroadcastCalendar,
  dpxqTourIndexForCalendar,
} from '../xiangqi-broadcast-dpxq-index.js';
import { defaultXiangqiBroadcastFetch } from '../xiangqi-broadcast-fetch.js';
import {
  type BroadcastLiveEval,
  cachedBroadcastLiveEval,
  requestBroadcastLiveEvalForBoard,
} from './../xiangqi-broadcast-live-eval.js';
import {
  isXiangqiBroadcastPollMode,
  type XiangqiBroadcastBoardCounts,
  type XiangqiBroadcastPollMode,
  type XiangqiBroadcastPollState,
  xiangqiBroadcastPollState,
  xiangqiBroadcastRoundFinal,
  xiangqiBroadcastTourSettled,
} from '../xiangqi-broadcast-poll-window.js';
import {
  pollXiangqiBroadcastSourceOnce,
  type XiangqiBroadcastPollResult,
} from './../xiangqi-broadcast-poller.js';
import { clampXiangqiBroadcastScheduleIntervalMs } from './../xiangqi-broadcast-scheduler.js';
import {
  buildXiangqiBroadcastBoardReplay,
  finalXiangqiBoardView,
} from './../xiangqi-broadcast-serving.js';
import { translateXiangqiEventName } from '../xiangqi-broadcast-translate.js';
import { type BroadcastViewerRegistry, broadcastViewers } from './../xiangqi-broadcast-viewers.js';
import {
  type HttpApiContext,
  readJsonBody,
  requireAdminSession,
  requireMethod,
  requirePersistence,
  writeJson,
} from './lib.js';

type BroadcastStreamEnvelope<T> = {
  version: string;
  payload: T;
};

/** A board's eval for the round grid's gauge, Red's point of view: the final
 *  position of a finished game's stored analysis, or the live engine layer's
 *  read of a live game's current position. */
export type XiangqiBroadcastBoardEvaluation = {
  cp: number | null;
  mate: number | null;
  source: 'analysis' | 'live';
};

export type XiangqiBroadcastApiPersistence = {
  /** Optional so test fakes need not model the analysis table. */
  listXiangqiBroadcastFinalEvals?(
    boardIds: readonly string[],
  ): Promise<Map<string, { cp: number | null; mate: number | null }>>;
  listXiangqiBroadcastTours(
    options?: Parameters<typeof persistence.listXiangqiBroadcastTours>[0],
  ): ReturnType<typeof persistence.listXiangqiBroadcastTours>;
  getXiangqiBroadcastTour(slug: string): ReturnType<typeof persistence.getXiangqiBroadcastTour>;
  listXiangqiBroadcastRounds(
    tourSlug: string,
  ): ReturnType<typeof persistence.listXiangqiBroadcastRounds>;
  listXiangqiBroadcastBoards(
    roundId: string,
  ): ReturnType<typeof persistence.listXiangqiBroadcastBoards>;
  getXiangqiBroadcastBoard(
    boardId: string,
  ): ReturnType<typeof persistence.getXiangqiBroadcastBoard>;
  listXiangqiBroadcastSyncLogs(
    input: Parameters<typeof persistence.listXiangqiBroadcastSyncLogs>[0],
  ): ReturnType<typeof persistence.listXiangqiBroadcastSyncLogs>;
  // The public index's batch reads (#1477): each covers every tour given.
  listXiangqiBroadcastTourVersions(
    tourSlugs: readonly string[],
  ): ReturnType<typeof persistence.listXiangqiBroadcastTourVersions>;
  listXiangqiBroadcastRoundsForTours(
    tourSlugs: readonly string[],
  ): ReturnType<typeof persistence.listXiangqiBroadcastRoundsForTours>;
  listXiangqiBroadcastIndexBoards(
    tourSlugs: readonly string[],
  ): ReturnType<typeof persistence.listXiangqiBroadcastIndexBoards>;
  listXiangqiBroadcastBoardMoves(
    boardIds: readonly string[],
  ): ReturnType<typeof persistence.listXiangqiBroadcastBoardMoves>;
  listLatestXiangqiBroadcastSyncLogs(
    tourSlugs: readonly string[],
  ): ReturnType<typeof persistence.listLatestXiangqiBroadcastSyncLogs>;
  recordXiangqiBroadcastSyncLog(
    input: Parameters<typeof persistence.recordXiangqiBroadcastSyncLog>[0],
  ): ReturnType<typeof persistence.recordXiangqiBroadcastSyncLog>;
  setXiangqiBroadcastTourSchedule(
    slug: string,
    schedule: Parameters<typeof persistence.setXiangqiBroadcastTourSchedule>[1],
  ): ReturnType<typeof persistence.setXiangqiBroadcastTourSchedule>;
};

const livePersistence: XiangqiBroadcastApiPersistence = {
  listXiangqiBroadcastTours: (options) => persistence.listXiangqiBroadcastTours(options),
  getXiangqiBroadcastTour: (slug) => persistence.getXiangqiBroadcastTour(slug),
  listXiangqiBroadcastRounds: (tourSlug) => persistence.listXiangqiBroadcastRounds(tourSlug),
  listXiangqiBroadcastBoards: (roundId) => persistence.listXiangqiBroadcastBoards(roundId),
  getXiangqiBroadcastBoard: (boardId) => persistence.getXiangqiBroadcastBoard(boardId),
  listXiangqiBroadcastSyncLogs: (input) => persistence.listXiangqiBroadcastSyncLogs(input),
  listXiangqiBroadcastTourVersions: (tourSlugs) =>
    persistence.listXiangqiBroadcastTourVersions(tourSlugs),
  listXiangqiBroadcastRoundsForTours: (tourSlugs) =>
    persistence.listXiangqiBroadcastRoundsForTours(tourSlugs),
  listXiangqiBroadcastIndexBoards: (tourSlugs) =>
    persistence.listXiangqiBroadcastIndexBoards(tourSlugs),
  listXiangqiBroadcastBoardMoves: (boardIds) =>
    persistence.listXiangqiBroadcastBoardMoves(boardIds),
  listLatestXiangqiBroadcastSyncLogs: (tourSlugs) =>
    persistence.listLatestXiangqiBroadcastSyncLogs(tourSlugs),
  recordXiangqiBroadcastSyncLog: (input) => persistence.recordXiangqiBroadcastSyncLog(input),
  setXiangqiBroadcastTourSchedule: (slug, schedule) =>
    persistence.setXiangqiBroadcastTourSchedule(slug, schedule),
  listXiangqiBroadcastFinalEvals: (boardIds) =>
    persistence.listXiangqiBroadcastFinalEvals({
      boardIds,
      engineId: XIANGQI_ANALYSIS_ENGINE_ID,
      depth: XIANGQI_ANALYSIS_REQUEST_DEPTH,
    }),
};

type XiangqiBroadcastPollSource = typeof pollXiangqiBroadcastSourceOnce;

type ManualPollOptions = {
  allowCorrection: boolean;
  dryRun: boolean;
  timeoutMs: number;
};

type XiangqiBroadcastRoundStats = {
  boardCount: number;
  liveBoardCount: number;
  completeBoardCount: number;
  scheduledBoardCount: number;
  /** Boards with moves to replay; a results-only board (dpxq's 0-ply result rows) is not one. */
  recordedBoardCount: number;
  /** When the round started by its games (`xiangqiBroadcastRoundStart`), else its seed; null when neither says. */
  startedAt: string | null;
};

type SourceHealthState = 'ok' | 'warning' | 'error' | 'unknown' | 'missing_source';

type SourceHealth = {
  state: SourceHealthState;
  label: string;
  lastKind: string | null;
  lastMessage: string | null;
  checkedAt: Date | null;
  buckets: {
    successfulPolls: number;
    fetchFailures: number;
    parseFailures: number;
    dataFailures: number;
    configFailures: number;
    operatorFailures: number;
    corrections: number;
  };
};

/** What the index says about one tour that only its rounds and boards decide. */
type XiangqiBroadcastTourSummary = Omit<ReturnType<typeof countIndexBoards>, 'updatedAt'> & {
  roundCount: number;
  /** Newest write to a round or board; the tour row's own is read each time. */
  updatedAt: Date | null;
  featuredBoard: ReturnType<typeof featuredXiangqiBroadcastBoard> | null;
  latestRound: IndexRound | null;
  /** Seeded rounds with no games, in round order; the clock picks the next one. */
  upcomingRounds: { startsAtMs: number; round: IndexRound }[];
  players: ReturnType<typeof indexPlayers>;
};

/**
 * Reads the public index, keeping the summary of each tour between reads
 * (#1477). Summarising a tour replays its featured game to the final position,
 * about 3.5 ms each: doing every tour on every read held the event loop for
 * half a second, over tours that had not changed in months. A read now asks
 * the database for each tour's version and reads the rounds and boards of only
 * the tours whose version moved; with none, it is three small queries. The
 * tour row, its newest sync log and the next round are read or picked fresh.
 *
 * Reads must not overlap: the cache behind the route runs one at a time.
 */
export function createXiangqiBroadcastIndexReader(
  deps: XiangqiBroadcastApiPersistence = livePersistence,
) {
  let kept = new Map<string, { version: string; summary: XiangqiBroadcastTourSummary }>();
  return async () => {
    const tours = (await deps.listXiangqiBroadcastTours()).filter((tour) => tour.listed);
    const slugs = tours.map((tour) => tour.slug);
    // Versions come before the rows they stand for: a write in between leaves
    // an old version on newer rows, and the next read summarises them again.
    const [versions, latestLogs] = await Promise.all([
      deps.listXiangqiBroadcastTourVersions(slugs),
      deps.listLatestXiangqiBroadcastSyncLogs(slugs),
    ]);
    const next: typeof kept = new Map();
    const changed: string[] = [];
    for (const slug of slugs) {
      const known = kept.get(slug);
      if (known && known.version === (versions.get(slug) ?? '')) next.set(slug, known);
      else changed.push(slug);
    }
    for await (const [slug, summary] of summarizeXiangqiBroadcastTours(changed, deps)) {
      next.set(slug, { version: versions.get(slug) ?? '', summary });
    }
    kept = next;

    const now = Date.now();
    const entries = tours.map((tour) => {
      const { updatedAt, featuredBoard, latestRound, upcomingRounds, players, ...counts } =
        next.get(tour.slug)!.summary;
      const lastSyncLog = latestLogs.get(tour.slug);
      return {
        tour,
        ...counts,
        updatedAt: latestDate(updatedAt ? [tour.updatedAt, updatedAt] : [tour.updatedAt]),
        featuredBoard,
        latestRound,
        nextRound: upcomingRounds.find((entry) => entry.startsAtMs > now)?.round ?? null,
        players,
        lastSyncLog: lastSyncLog
          ? {
              severity: lastSyncLog.severity,
              kind: lastSyncLog.kind,
              createdAt: lastSyncLog.createdAt,
            }
          : null,
      };
    });
    return { tours: entries };
  };
}

/** The index with nothing kept from an earlier read. */
export async function xiangqiBroadcastIndexForApi(
  deps: XiangqiBroadcastApiPersistence = livePersistence,
) {
  return await createXiangqiBroadcastIndexReader(deps)();
}

// Three queries whatever the number of tours. The first read of a process
// summarises every tour, so the loop is given back after each one.
async function* summarizeXiangqiBroadcastTours(
  slugs: readonly string[],
  deps: XiangqiBroadcastApiPersistence,
): AsyncGenerator<[slug: string, summary: XiangqiBroadcastTourSummary]> {
  if (slugs.length === 0) return;
  const [roundsByTour, boardsByRoundId] = await Promise.all([
    deps.listXiangqiBroadcastRoundsForTours(slugs),
    deps.listXiangqiBroadcastIndexBoards(slugs),
  ]);
  const picks = slugs.map((slug) => {
    const rounds = roundsByTour.get(slug) ?? [];
    const boardsByRound = rounds.map((round) => boardsByRoundId.get(round.id) ?? []);
    const boards = boardsByRound.flat();
    return { slug, rounds, boardsByRound, boards, featured: featuredXiangqiBroadcastPick(boards) };
  });
  const featuredMoves = await deps.listXiangqiBroadcastBoardMoves(
    picks.flatMap(({ featured }) => (featured ? [featured.id] : [])),
  );
  for (const { slug, rounds, boardsByRound, boards, featured } of picks) {
    const counts = countIndexBoards(boards);
    yield [
      slug,
      {
        roundCount: rounds.length,
        ...counts,
        updatedAt: latestDate([
          ...rounds.map((round) => round.updatedAt),
          ...(counts.updatedAt ? [counts.updatedAt] : []),
        ]),
        featuredBoard: featured
          ? featuredXiangqiBroadcastBoard(featured, featuredMoves.get(featured.id) ?? [])
          : null,
        ...indexRoundStatus(rounds, boardsByRound),
        players: indexPlayers(boards),
      },
    ];
    await yieldToEventLoop();
  }
}

function countIndexBoards(boards: readonly persistence.XiangqiBroadcastIndexBoard[]) {
  return {
    boardCount: boards.length,
    liveBoardCount: boards.filter((board) => board.status === 'live').length,
    completeBoardCount: boards.filter((board) => board.status === 'complete').length,
    // Finished games someone can replay. A source can publish results and
    // never the moves (dpxq's 2026 women's league: six results, zero
    // plies), and the homepage must not count those as games to watch.
    recordedBoardCount: boards.filter((board) => board.status === 'complete' && board.plyCount > 0)
      .length,
    scheduledBoardCount: boards.filter((board) => board.status === 'scheduled').length,
    totalPlies: boards.reduce((sum, board) => sum + board.plyCount, 0),
    updatedAt: latestDate(boards.map((board) => board.updatedAt)),
  };
}

type IndexRound = {
  id: string;
  name: string;
  nameEn?: string;
  /** When it started by its games, else its seed (`xiangqiBroadcastRoundStart`). */
  startsAt: string | null;
  live: boolean;
};

/**
 * The index card's status line, lichess's "Round 8 · in 11 hours": the latest
 * round that has games, and the rounds seeded with a start and no games yet, of
 * which the first still in the future is the next one. Rounds are ordered by
 * their number (`<slug>-rNN`), since a round the source named but nobody
 * scheduled has no start to sort by.
 */
function indexRoundStatus(
  rounds: readonly persistence.StoredXiangqiBroadcastRound[],
  boardsByRound: readonly (readonly persistence.XiangqiBroadcastIndexBoard[])[],
): Pick<XiangqiBroadcastTourSummary, 'latestRound' | 'upcomingRounds'> {
  const ordered = rounds
    .map((round, index) => ({ round, boards: boardsByRound[index] ?? [], index }))
    .sort(
      (a, b) =>
        (roundNumberFromRoundId(a.round.id) ?? a.index) -
          (roundNumberFromRoundId(b.round.id) ?? b.index) || a.index - b.index,
    );
  const summary = (entry: (typeof ordered)[number]): IndexRound => {
    return {
      id: entry.round.id,
      name: entry.round.name,
      ...(entry.round.nameEn ? { nameEn: entry.round.nameEn } : {}),
      startsAt:
        xiangqiBroadcastRoundStart(
          entry.boards.map((board) => board.playedAt),
          entry.round.startsAt,
        ) ?? null,
      live: entry.boards.some((board) => board.status === 'live'),
    };
  };
  const withGames = ordered.filter((entry) => entry.boards.length > 0);
  const latest = withGames[withGames.length - 1];
  const upcomingRounds = ordered.flatMap((entry) => {
    if (entry.boards.length > 0 || entry.round.startsAt === undefined) return [];
    const startsAtMs = Date.parse(entry.round.startsAt);
    return Number.isNaN(startsAtMs) ? [] : [{ startsAtMs, round: summary(entry) }];
  });
  return { latestRound: latest ? summary(latest) : null, upcomingRounds };
}

// Who played, for the card's "top players" line; the page ranks them by its
// CXA data, which lives with the player pages in the web app. One entry per
// name, capped so a big open cannot bloat the index.
const INDEX_PLAYER_CAP = 96;

function indexPlayers(boards: readonly persistence.XiangqiBroadcastIndexBoard[]) {
  const seen = new Map<string, { name: string; nameEn?: string; title?: string }>();
  for (const board of boards) {
    for (const player of [board.red, board.black]) {
      if (seen.has(player.name) || seen.size >= INDEX_PLAYER_CAP) continue;
      seen.set(player.name, {
        name: player.name,
        ...(player.nameEn ? { nameEn: player.nameEn } : {}),
        ...(player.title ? { title: player.title } : {}),
      });
    }
  }
  return [...seen.values()];
}

// The index page shows one mini-board thumbnail per tour: the most recently
// updated live board, else the latest complete one. The final position is
// replayed server-side so the payload carries a single compact view instead of
// the board's whole move list.
function featuredXiangqiBroadcastPick(
  boards: readonly persistence.XiangqiBroadcastIndexBoard[],
): persistence.XiangqiBroadcastIndexBoard | null {
  const live = boards.filter((board) => board.status === 'live');
  const complete = boards.filter((board) => board.status === 'complete');
  // A game with moves over a results-only board, whose thumbnail would be
  // the opening position.
  const played = complete.filter((board) => board.plyCount > 0);
  const pool = live.length > 0 ? live : played.length > 0 ? played : complete;
  if (pool.length === 0) return null;
  return pool.reduce((best, board) =>
    board.updatedAt.getTime() > best.updatedAt.getTime() ? board : best,
  );
}

function featuredXiangqiBroadcastBoard(
  pick: persistence.XiangqiBroadcastIndexBoard,
  moves: persistence.StoredXiangqiBroadcastBoard['moves'],
) {
  return {
    id: pick.id,
    roundId: pick.roundId,
    boardNumber: pick.boardNumber,
    red: pick.red,
    black: pick.black,
    status: pick.status,
    result: pick.result,
    plyCount: pick.plyCount,
    updatedAt: pick.updatedAt,
    view: finalXiangqiBoardView({ ...pick, moves }),
  };
}

function roundBoardStats(
  round: persistence.StoredXiangqiBroadcastRound,
  boards: persistence.StoredXiangqiBroadcastBoard[],
): XiangqiBroadcastRoundStats {
  return {
    boardCount: boards.length,
    liveBoardCount: boards.filter((board) => board.status === 'live').length,
    completeBoardCount: boards.filter((board) => board.status === 'complete').length,
    scheduledBoardCount: boards.filter((board) => board.status === 'scheduled').length,
    recordedBoardCount: boards.filter((board) => board.plyCount > 0).length,
    startedAt:
      xiangqiBroadcastRoundStart(
        boards.map((board) => board.details?.playedAt),
        round.startsAt,
      ) ?? null,
  };
}

export async function xiangqiBroadcastOpsIndexForApi(
  deps: XiangqiBroadcastApiPersistence = livePersistence,
) {
  const tours = await deps.listXiangqiBroadcastTours({ includeUnlisted: true });
  const entries = await Promise.all(
    tours.map(async (tour) => {
      const [rounds, syncLogs] = await Promise.all([
        deps.listXiangqiBroadcastRounds(tour.slug),
        deps.listXiangqiBroadcastSyncLogs({ tourSlug: tour.slug }),
      ]);
      const boardsByRound = await Promise.all(
        rounds.map((round) => deps.listXiangqiBroadcastBoards(round.id)),
      );
      const boards = boardsByRound.flat();
      return {
        tour,
        sourceUrl: tour.sourceUrl ?? null,
        schedule: scheduleForApi({
          sourceUrl: tour.sourceUrl ?? null,
          pollMode: tour.pollMode,
          pollIntervalMs: tour.pollIntervalMs,
          startsAt: tour.startsAt ?? null,
          endsAt: tour.endsAt ?? null,
          createdAt: tour.createdAt,
          boards: {
            total: boards.length,
            recorded: boards.filter((board) => board.plyCount > 0).length,
          },
        }),
        roundCount: rounds.length,
        boardCount: boards.length,
        liveBoardCount: boards.filter((board) => board.status === 'live').length,
        completeBoardCount: boards.filter((board) => board.status === 'complete').length,
        scheduledBoardCount: boards.filter((board) => board.status === 'scheduled').length,
        totalPlies: boards.reduce((sum, board) => sum + board.plyCount, 0),
        updatedAt: latestDate([
          tour.updatedAt,
          ...rounds.map((round) => round.updatedAt),
          ...boards.map((board) => board.updatedAt),
        ]),
        sourceHealth: sourceHealthFromLogs(tour.sourceUrl ?? null, syncLogs),
        syncLogs: syncLogs.slice(0, 8).map((log) => ({
          id: log.id,
          tourSlug: log.tourSlug,
          roundId: log.roundId,
          boardId: log.boardId,
          sourceBoardId: log.sourceBoardId,
          severity: log.severity,
          kind: log.kind,
          message: log.message,
          createdAt: log.createdAt,
        })),
      };
    }),
  );
  return { tours: entries };
}

export async function manualXiangqiBroadcastPollForApi(
  tourSlug: string,
  options: ManualPollOptions,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
  pollSource: XiangqiBroadcastPollSource = pollXiangqiBroadcastSourceOnce,
): Promise<
  | { ok: true; result: Extract<XiangqiBroadcastPollResult, { ok: true }> }
  | { ok: false; status: 400 | 404 | 502; error: string; result?: XiangqiBroadcastPollResult }
> {
  const tour = await deps.getXiangqiBroadcastTour(tourSlug);
  if (!tour) return { ok: false, status: 404, error: 'broadcast_not_found' };
  if (!tour.sourceUrl) return { ok: false, status: 400, error: 'missing_source_url' };

  const result = await pollSource({
    sourceUrl: tour.sourceUrl,
    tourSlug: tour.slug,
    allowCorrection: options.allowCorrection,
    dryRun: options.dryRun,
    timeoutMs: options.timeoutMs,
  });
  if (!result.ok) {
    if (!options.dryRun) {
      await deps.recordXiangqiBroadcastSyncLog({
        tourSlug: tour.slug,
        severity: 'error',
        kind: 'manual_poll_failed',
        message: result.message,
        payload: {
          sourceUrl: result.sourceUrl,
          errorKind: result.kind,
          allowCorrection: options.allowCorrection,
        },
      });
    }
    return {
      ok: false,
      status: result.kind === 'source_disallowed' ? 400 : 502,
      error: result.kind,
      result,
    };
  }

  if (!options.dryRun) {
    await deps.recordXiangqiBroadcastSyncLog({
      tourSlug: result.tourSlug,
      severity: result.boardsFailed > 0 || result.sourcesFailed > 0 ? 'warning' : 'info',
      kind: 'manual_poll_ok',
      message: 'manual source poll completed',
      payload: {
        sourceUrl: result.sourceUrl,
        roundsImported: result.roundsImported,
        boardsSeen: result.boardsSeen,
        boardsFailed: result.boardsFailed,
        sourcesSeen: result.sourcesSeen,
        sourcesFailed: result.sourcesFailed,
        allowCorrection: options.allowCorrection,
      },
    });
  }
  return { ok: true, result };
}

export async function manualXiangqiBroadcastSourceImportForApi(
  sourceUrl: unknown,
  options: ManualPollOptions,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
  pollSource: XiangqiBroadcastPollSource = pollXiangqiBroadcastSourceOnce,
): Promise<
  | { ok: true; result: Extract<XiangqiBroadcastPollResult, { ok: true }> }
  | { ok: false; status: 400 | 502; error: string; result?: XiangqiBroadcastPollResult }
> {
  if (typeof sourceUrl !== 'string' || sourceUrl.length === 0 || sourceUrl.length > 2048) {
    return { ok: false, status: 400, error: 'invalid_source_url' };
  }

  const result = await pollSource({
    sourceUrl,
    allowCorrection: options.allowCorrection,
    dryRun: options.dryRun,
    timeoutMs: options.timeoutMs,
  });
  if (!result.ok) {
    if (!options.dryRun) {
      await deps.recordXiangqiBroadcastSyncLog({
        severity: 'error',
        kind: 'manual_poll_failed',
        message: result.message,
        payload: {
          sourceUrl: result.sourceUrl,
          errorKind: result.kind,
          allowCorrection: options.allowCorrection,
          via: 'source_import',
        },
      });
    }
    return {
      ok: false,
      status: result.kind === 'source_disallowed' ? 400 : 502,
      error: result.kind,
      result,
    };
  }

  if (!options.dryRun) {
    await deps.recordXiangqiBroadcastSyncLog({
      tourSlug: result.tourSlug,
      severity: result.boardsFailed > 0 || result.sourcesFailed > 0 ? 'warning' : 'info',
      kind: 'manual_poll_ok',
      message: 'manual source import completed',
      payload: {
        sourceUrl: result.sourceUrl,
        roundsImported: result.roundsImported,
        boardsSeen: result.boardsSeen,
        boardsFailed: result.boardsFailed,
        sourcesSeen: result.sourcesSeen,
        sourcesFailed: result.sourcesFailed,
        allowCorrection: options.allowCorrection,
        via: 'source_import',
      },
    });
  }
  return { ok: true, result };
}

export type XiangqiBroadcastScheduleForApi = {
  pollMode: XiangqiBroadcastPollMode;
  /** Derived: whether the scheduler polls the tour now. */
  pollEnabled: boolean;
  pollIntervalMs: number;
  pollState: XiangqiBroadcastPollState;
};

function scheduleForApi(
  schedule: {
    sourceUrl: string | null;
    pollMode: XiangqiBroadcastPollMode;
    pollIntervalMs: number;
    startsAt: string | null;
    endsAt: string | null;
    createdAt?: string | Date | null;
    boards?: XiangqiBroadcastBoardCounts | null;
  },
  now = Date.now(),
): XiangqiBroadcastScheduleForApi {
  const pollState = xiangqiBroadcastPollState({ ...schedule, now });
  return {
    pollMode: schedule.pollMode,
    pollEnabled: pollState.polling,
    pollIntervalMs: schedule.pollIntervalMs,
    pollState,
  };
}

/** The requested mode: `mode` (auto/on/off), or the pre-mode `enabled`
 *  boolean an older console sends (true is on, false is off). */
function requestedPollMode(body: Record<string, unknown>): XiangqiBroadcastPollMode | null {
  if (body.mode !== undefined) return isXiangqiBroadcastPollMode(body.mode) ? body.mode : null;
  if (typeof body.enabled === 'boolean') return body.enabled ? 'on' : 'off';
  return null;
}

export async function xiangqiBroadcastScheduleUpdateForApi(
  tourSlug: string,
  body: Record<string, unknown>,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
  now = Date.now(),
): Promise<
  | { ok: true; schedule: XiangqiBroadcastScheduleForApi }
  | { ok: false; status: 400 | 404; error: string }
> {
  const mode = requestedPollMode(body);
  if (!mode) return { ok: false, status: 400, error: 'invalid_schedule' };
  if (body.intervalMs !== undefined && !Number.isInteger(body.intervalMs)) {
    return { ok: false, status: 400, error: 'invalid_schedule' };
  }
  const tour = await deps.getXiangqiBroadcastTour(tourSlug);
  if (!tour) return { ok: false, status: 404, error: 'broadcast_not_found' };
  // Auto on a sourceless tour is the default and simply never polls; forcing
  // it on is the operator asking for something that cannot happen.
  if (mode === 'on' && !tour.sourceUrl) {
    return { ok: false, status: 400, error: 'missing_source_url' };
  }

  const updated = await deps.setXiangqiBroadcastTourSchedule(tourSlug, {
    pollMode: mode,
    pollIntervalMs: clampXiangqiBroadcastScheduleIntervalMs(
      body.intervalMs !== undefined ? body.intervalMs : tour.pollIntervalMs,
    ),
  });
  if (!updated) return { ok: false, status: 404, error: 'broadcast_not_found' };
  return { ok: true, schedule: scheduleForApi(updated, now) };
}

export async function xiangqiBroadcastTourForApi(
  tourSlug: string,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
) {
  const [tour, rounds] = await Promise.all([
    deps.getXiangqiBroadcastTour(tourSlug),
    deps.listXiangqiBroadcastRounds(tourSlug),
  ]);
  if (!tour) return null;
  // Per-round board counts drive the status icons on the tour page rows.
  const boardsByRound = await Promise.all(
    rounds.map((round) => deps.listXiangqiBroadcastBoards(round.id)),
  );
  return {
    tour,
    // Who to credit for the records, derived from the boards we already loaded
    // for the counts. The tour payload carries no boards, so the client cannot
    // work this out for itself -- which is why the tour PAGE credited nobody
    // while every round page did, on a tour whose 61 games all came from one
    // volunteer archive. It is also the page an outside link points at.
    recordsSource: broadcastRecordsCredit(boardsByRound.flat(), tour),
    rounds: rounds.map((round, index) => ({
      ...round,
      ...roundBoardStats(round, boardsByRound[index] ?? []),
    })),
  };
}

export async function xiangqiBroadcastRoundForApi(
  tourSlug: string,
  roundId: string,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
  liveEval: XiangqiBroadcastLiveEvalLookup = cachedBroadcastLiveEval,
) {
  const [tour, rounds, storedBoards] = await Promise.all([
    deps.getXiangqiBroadcastTour(tourSlug),
    deps.listXiangqiBroadcastRounds(tourSlug),
    deps.listXiangqiBroadcastBoards(roundId),
  ]);
  if (!tour) return null;
  const round = rounds.find((entry) => entry.id === roundId);
  if (!round) return null;
  const finals =
    (await deps.listXiangqiBroadcastFinalEvals?.(
      storedBoards.filter((board) => board.status === 'complete').map((board) => board.id),
    )) ?? new Map<string, { cp: number | null; mate: number | null }>();
  const boards = storedBoards.map((board) => {
    const evaluation = boardEvaluation(board, finals, liveEval);
    return evaluation ? { ...board, evaluation } : board;
  });
  // Sibling rounds with stats power the round switcher on the round and board
  // pages. The current round reuses the boards already fetched above; the SSE
  // poller shares this path, so the extra queries scale with round count.
  const boardsByRound = await Promise.all(
    rounds.map((entry) =>
      entry.id === roundId
        ? Promise.resolve(storedBoards)
        : deps.listXiangqiBroadcastBoards(entry.id),
    ),
  );
  return {
    tour,
    round,
    boards,
    // Nothing will change this round's games on its own any more: its page
    // opens no live-update stream, and the stream route answers 204 (#1479).
    final: xiangqiBroadcastRoundFinal(tour, storedBoards, Date.now()),
    rounds: rounds.map((entry, index) => ({
      ...entry,
      ...roundBoardStats(entry, boardsByRound[index] ?? []),
    })),
  };
}

function boardEvaluation(
  board: { id: string; status: string; plyCount: number },
  finals: Map<string, { cp: number | null; mate: number | null }>,
  liveEval: XiangqiBroadcastLiveEvalLookup,
): XiangqiBroadcastBoardEvaluation | null {
  if (board.status === 'complete') {
    // No moves (results only, or a withheld record): an analysis stored when
    // the board had a replay scores a game we no longer show.
    if (board.plyCount === 0) return null;
    const final = finals.get(board.id);
    return final ? { ...final, source: 'analysis' } : null;
  }
  if (board.status === 'live') {
    const live = liveEval(board.id, board.plyCount);
    return live ? { cp: live.cp, mate: live.mate, source: 'live' } : null;
  }
  return null;
}

// Live counts on a card may trail by up to 15s; a board page and its stream
// read the boards directly, so nothing a viewer watches is stale.
const readXiangqiBroadcastIndex = createXiangqiBroadcastIndexReader();
const cachedXiangqiBroadcastIndex = staleWhileRevalidate(
  () => observeBackgroundJob('xiangqi_broadcast_index_refresh', readXiangqiBroadcastIndex),
  {
    freshMs: 15_000,
    staleMs: 10 * 60_000,
  },
);

/** `?view=home`: only what the homepage's broadcast cards read
 *  (apps/web/src/landing-event-banners.ts BroadcastTourSummary). The full index
 *  carries each tour's featured board, players and rounds, ~400 KB on prod
 *  (2026-12-04), which the homepage fetched and dropped. */
export function xiangqiBroadcastHomeIndex(
  index: Awaited<ReturnType<typeof xiangqiBroadcastIndexForApi>>,
) {
  return {
    tours: index.tours.map(({ tour, boardCount, liveBoardCount, recordedBoardCount }) => ({
      tour: {
        slug: tour.slug,
        name: tour.name,
        nameEn: tour.nameEn,
        startsAt: tour.startsAt,
        endsAt: tour.endsAt,
      },
      boardCount,
      liveBoardCount,
      recordedBoardCount,
    })),
  };
}

export async function xiangqiBroadcastRoundStreamForApi(
  tourSlug: string,
  roundId: string,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
) {
  const payload = await xiangqiBroadcastRoundForApi(tourSlug, roundId, deps);
  if (!payload) return null;
  return {
    version: versionKey([
      payload.tour.updatedAt,
      payload.round.updatedAt,
      ...payload.boards.map((board) =>
        versionKey([
          board.id,
          board.updatedAt,
          board.plyCount,
          board.status,
          board.result,
          // A new live read or a finished analysis repaints the gauge.
          'evaluation' in board ? board.evaluation?.cp : null,
          'evaluation' in board ? board.evaluation?.mate : null,
        ]),
      ),
    ]),
    payload,
  };
}

/** Cached live-engine eval for a board at a ply; injectable for tests. */
export type XiangqiBroadcastLiveEvalLookup = (
  boardId: string,
  plyCount: number,
) => BroadcastLiveEval | null;

export async function xiangqiBroadcastBoardForApi(
  boardId: string,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
  liveEval: XiangqiBroadcastLiveEvalLookup = cachedBroadcastLiveEval,
) {
  const board = await deps.getXiangqiBroadcastBoard(boardId);
  if (!board) return null;
  const replay = buildXiangqiBroadcastBoardReplay(board);
  // Only a live board carries the server eval: a finished one is a review
  // page with its own engine, and a scheduled one has no position yet.
  const evaluation = board.status === 'live' ? liveEval(board.id, board.plyCount) : null;
  // A complete game of a settled event can no longer change: the page opens
  // no stream for it (#1479). Only a complete board reads its tour, so a live
  // or scheduled board costs what it did.
  const tour =
    board.status === 'complete' ? await deps.getXiangqiBroadcastTour(board.tourSlug) : null;
  const final = tour ? xiangqiBroadcastTourSettled(tour, Date.now()) : false;
  return { ...replay, final, ...(evaluation ? { liveEval: evaluation } : {}) };
}

export async function xiangqiBroadcastBoardStreamForApi(
  boardId: string,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
  liveEval: XiangqiBroadcastLiveEvalLookup = cachedBroadcastLiveEval,
) {
  const payload = await xiangqiBroadcastBoardForApi(boardId, deps, liveEval);
  if (!payload) return null;
  return {
    version: versionKey([
      payload.board.id,
      payload.board.updatedAt,
      payload.board.plyCount,
      payload.board.status,
      payload.board.result,
      payload.state.status.type,
      // A fresh eval for the current ply is a change worth a push of its own.
      payload.liveEval?.ply,
      payload.liveEval?.nodes,
    ]),
    payload,
  };
}

export async function xiangqiBroadcastBoardExportForApi(
  boardId: string,
  deps: XiangqiBroadcastApiPersistence = livePersistence,
) {
  const board = await deps.getXiangqiBroadcastBoard(boardId);
  if (!board) return null;
  return {
    schema: board.schema,
    id: board.id,
    tourSlug: board.tourSlug,
    roundId: board.roundId,
    sourceBoardId: board.sourceBoardId,
    boardNumber: board.boardNumber,
    red: board.red,
    black: board.black,
    status: board.status,
    result: board.result,
    moves: board.moves,
    ...(board.clock ? { clock: board.clock } : {}),
    ...(board.sourceUrl ? { sourceUrl: board.sourceUrl } : {}),
    ...(board.recordWithheld ? { recordWithheld: board.recordWithheld } : {}),
  };
}

function latestDate(values: Date[]): Date | null {
  let latest: Date | null = null;
  for (const value of values) {
    if (!latest || value.getTime() > latest.getTime()) latest = value;
  }
  return latest;
}

function sourceHealthFromLogs(
  sourceUrl: string | null,
  logs: Awaited<ReturnType<typeof persistence.listXiangqiBroadcastSyncLogs>>,
): SourceHealth {
  const buckets = {
    successfulPolls: 0,
    fetchFailures: 0,
    parseFailures: 0,
    dataFailures: 0,
    configFailures: 0,
    operatorFailures: 0,
    corrections: 0,
  };

  for (const log of logs) {
    if (log.kind === 'manual_poll_ok' || log.kind === 'poll_ok') buckets.successfulPolls += 1;
    if (
      log.kind === 'source_http_error' ||
      log.kind === 'source_fetch_error' ||
      log.kind === 'source_timeout'
    ) {
      buckets.fetchFailures += 1;
    }
    if (log.kind === 'source_malformed' || log.kind === 'source_frames_skipped') {
      buckets.parseFailures += 1;
    }
    if (log.kind === 'illegal_move' || log.kind === 'incompatible_update') {
      buckets.dataFailures += 1;
    }
    if (log.kind === 'source_disallowed') buckets.configFailures += 1;
    if (log.kind === 'manual_poll_failed') buckets.operatorFailures += 1;
    if (log.kind === 'corrected') buckets.corrections += 1;
  }

  if (!sourceUrl) {
    return {
      state: 'missing_source',
      label: 'No source configured',
      lastKind: null,
      lastMessage: null,
      checkedAt: null,
      buckets,
    };
  }

  const latest = logs[0] ?? null;
  if (!latest) {
    return {
      state: 'unknown',
      label: 'No source checks yet',
      lastKind: null,
      lastMessage: null,
      checkedAt: null,
      buckets,
    };
  }

  const state: SourceHealthState =
    latest.severity === 'error' ? 'error' : latest.severity === 'warning' ? 'warning' : 'ok';
  return {
    state,
    label:
      state === 'error'
        ? 'Source needs attention'
        : state === 'warning'
          ? 'Source has warnings'
          : 'Source healthy',
    lastKind: latest.kind,
    lastMessage: latest.message,
    checkedAt: latest.createdAt,
    buckets,
  };
}

function versionKey(values: Array<Date | string | number | null | undefined>): string {
  return values
    .map((value) => {
      if (value instanceof Date) return value.toISOString();
      return value ?? '';
    })
    .join('|');
}

function parseEventPollMs(parsedUrl: URL): number {
  const raw = parsedUrl.searchParams.get('pollMs');
  if (!raw) return 1_500;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 1_500;
  return Math.min(Math.max(parsed, 250), 30_000);
}

function parseManualPollOptions(body: Record<string, unknown>): ManualPollOptions {
  const rawTimeoutMs = body.timeoutMs;
  const timeoutMs =
    typeof rawTimeoutMs === 'number' && Number.isInteger(rawTimeoutMs)
      ? Math.min(Math.max(rawTimeoutMs, 250), 30_000)
      : 5_000;
  return {
    allowCorrection: body.allowCorrection === true,
    dryRun: body.dryRun === true,
    timeoutMs,
  };
}

function writeSseEvent<T>(
  response: ServerResponse,
  event: string,
  envelope: BroadcastStreamEnvelope<T>,
): void {
  response.write(`event: ${event}\n`);
  response.write(`data: ${JSON.stringify(envelope)}\n\n`);
}

/** A stream asked for on a round or game that can no longer change (a final
 *  payload, #1479): 204 with no body. An EventSource stops reconnecting on a
 *  204, so an old tab of an archived round stops asking too, where a held
 *  stream re-read the whole round every poll for as long as the tab stayed
 *  open. */
function answerFinalStream(response: ServerResponse): void {
  response.writeHead(204, { 'cache-control': 'no-store' });
  response.end();
}

// Exported for the viewer-census test; the routes below are its only callers.
export function streamSnapshotEvents<T>(
  request: IncomingMessage,
  response: ServerResponse,
  input: {
    event: string;
    /** `board:<id>` / `round:<tour>/<round>`: the viewer registry's key. */
    streamKey: string;
    pollMs: number;
    initial: BroadcastStreamEnvelope<T>;
    load(): Promise<BroadcastStreamEnvelope<T> | null>;
    viewers?: BroadcastViewerRegistry;
  },
): void {
  let closed = false;
  let polling = false;
  let lastVersion = input.initial.version;
  const releaseViewer = (input.viewers ?? broadcastViewers).open(input.streamKey);

  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  response.flushHeaders?.();
  writeSseEvent(response, input.event, input.initial);

  const poll = async () => {
    if (closed || polling) return;
    polling = true;
    try {
      const next = await input.load();
      if (next && next.version !== lastVersion) {
        lastVersion = next.version;
        writeSseEvent(response, input.event, next);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      response.write(`event: stream-error\n`);
      response.write(`data: ${JSON.stringify({ message })}\n\n`);
    } finally {
      polling = false;
    }
  };

  const interval = setInterval(() => {
    void poll();
  }, input.pollMs);
  interval.unref?.();

  const close = () => {
    closed = true;
    clearInterval(interval);
    releaseViewer();
  };
  request.on('close', close);
  response.on('close', close);
}

// A board's export is its whole move list as a file, one board a request. A
// person downloads a game or a round's worth; a loop over every board id gets
// a 429 after the first minute's share.
export const BOARD_EXPORT_LIMIT = 30;
const BOARD_EXPORT_WINDOW_MS = 60_000;
let boardExportLimiter = createAuthRateLimiter(BOARD_EXPORT_LIMIT, BOARD_EXPORT_WINDOW_MS);

/** Tests only: start every case with an empty bucket. */
export function resetBoardExportLimiterForTests(): void {
  boardExportLimiter = createAuthRateLimiter(BOARD_EXPORT_LIMIT, BOARD_EXPORT_WINDOW_MS);
}

// A round's payload carries every board in it, moves included. A viewer loads
// one round, then every other round at once for the standings (a dozen or so),
// and live updates come over the round's event stream, not this route. A loop
// over every tour's rounds gets a 429 after the first minute's share.
export const ROUND_API_LIMIT = 120;
const ROUND_API_WINDOW_MS = 60_000;
let roundApiLimiter = createAuthRateLimiter(ROUND_API_LIMIT, ROUND_API_WINDOW_MS);

/** Tests only: start every case with an empty bucket. */
export function resetRoundApiLimiterForTests(): void {
  roundApiLimiter = createAuthRateLimiter(ROUND_API_LIMIT, ROUND_API_WINDOW_MS);
}

export async function tryHandle(
  _ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  _parsedUrl: URL,
): Promise<boolean> {
  if (await handleXiangqiBroadcastAnalysisRoutes(request, response, pathname)) return true;
  if (pathname === '/api/admin/xiangqi/broadcasts') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    writeJson(response, 200, await xiangqiBroadcastOpsIndexForApi());
    return true;
  }

  if (pathname === '/api/admin/xiangqi/broadcasts/import') {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const body = await readJsonBody(request);
    const result = await manualXiangqiBroadcastSourceImportForApi(
      body.sourceUrl,
      parseManualPollOptions(body),
    );
    if (!result.ok) {
      writeJson(response, result.status, {
        error: result.error,
        ...(result.result ? { result: result.result } : {}),
      });
      return true;
    }
    writeJson(response, 200, { result: result.result });
    return true;
  }

  const adminDeleteMatch = pathname.match(/^\/api\/admin\/xiangqi\/broadcasts\/([^/]+)$/);
  if (adminDeleteMatch && request.method === 'DELETE') {
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const slug = decodeURIComponent(adminDeleteMatch[1]!);
    const deleted = await persistence.deleteXiangqiBroadcastTour(slug);
    if (!deleted) {
      writeJson(response, 404, { error: 'tour_not_found' });
      return true;
    }
    writeJson(response, 200, { deleted: true, slug });
    return true;
  }

  const adminScheduleMatch = pathname.match(
    /^\/api\/admin\/xiangqi\/broadcasts\/([^/]+)\/schedule$/,
  );
  if (adminScheduleMatch) {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const body = await readJsonBody(request);
    const result = await xiangqiBroadcastScheduleUpdateForApi(
      decodeURIComponent(adminScheduleMatch[1]!),
      body,
    );
    if (!result.ok) {
      writeJson(response, result.status, { error: result.error });
      return true;
    }
    writeJson(response, 200, { schedule: result.schedule });
    return true;
  }

  const adminPollMatch = pathname.match(/^\/api\/admin\/xiangqi\/broadcasts\/([^/]+)\/poll$/);
  if (adminPollMatch) {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const body = await readJsonBody(request);
    const result = await manualXiangqiBroadcastPollForApi(
      decodeURIComponent(adminPollMatch[1]!),
      parseManualPollOptions(body),
    );
    if (!result.ok) {
      writeJson(response, result.status, {
        error: result.error,
        ...(result.result ? { result: result.result } : {}),
      });
      return true;
    }
    writeJson(response, 200, { result: result.result });
    return true;
  }

  const boardEventsMatch = pathname.match(/^\/api\/xiangqi\/broadcasts\/boards\/([^/]+)\/events$/);
  if (boardEventsMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const boardId = decodeURIComponent(boardEventsMatch[1]!);
    const initial = await xiangqiBroadcastBoardStreamForApi(boardId);
    if (!initial) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    if (initial.payload.final) {
      answerFinalStream(response);
      return true;
    }
    // A viewer who arrives between polls still gets a number: the scheduler
    // only evaluates when a poll changes a board, so an uncached live head is
    // searched on stream open and the stream pushes it when the cache fills.
    if (initial.payload.board.status === 'live' && !initial.payload.liveEval) {
      void requestBroadcastLiveEvalForBoard(boardId);
    }
    streamSnapshotEvents(request, response, {
      event: 'board',
      streamKey: `board:${boardId}`,
      pollMs: parseEventPollMs(_parsedUrl),
      initial,
      load: () => xiangqiBroadcastBoardStreamForApi(boardId),
    });
    return true;
  }

  const boardExportMatch = pathname.match(/^\/api\/xiangqi\/broadcasts\/boards\/([^/]+)\/export$/);
  if (boardExportMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!boardExportLimiter.check(clientIpForRateLimit(request))) {
      writeJson(response, 429, { error: 'rate_limited' });
      return true;
    }
    if (!requirePersistence(response)) return true;
    const payload = await xiangqiBroadcastBoardExportForApi(
      decodeURIComponent(boardExportMatch[1]!),
    );
    if (!payload) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    writeJson(response, 200, payload);
    return true;
  }

  // The broadcast calendar: top events from dpxq's tour index (cached six
  // hours; the scheduler's sweep keeps it warm) merged with the events we relay.
  if (pathname === '/api/xiangqi/broadcasts/calendar') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const [rows, tours] = await Promise.all([
      dpxqTourIndexForCalendar({ fetchImpl: defaultXiangqiBroadcastFetch }),
      persistence.listXiangqiBroadcastTours({ includeUnlisted: true }),
    ]);
    writeJson(response, 200, {
      sourceReadable: rows !== null,
      events: buildBroadcastCalendar({
        rows: rows ?? [],
        tours,
        now: Date.now(),
        translate: translateXiangqiEventName,
      }),
    });
    return true;
  }

  // Player pages, derived from the archive (docs-private/players/
  // players-surface-spec.md): the index and one player with every board they
  // sat at. Public, read-only, no persistence means no players.
  if (pathname === '/api/xiangqi/players') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const players = await persistence.listXiangqiPlayers();
    writeJson(response, 200, { players });
    return true;
  }
  const playerMatch = pathname.match(/^\/api\/xiangqi\/players\/([^/]+)$/);
  if (playerMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const players = await persistence.listXiangqiPlayers();
    const slug = decodeURIComponent(playerMatch[1]!);
    const player = players.find((p) => p.slug === slug);
    if (!player) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    const slugOf = (name: string): string | null =>
      players.find((p) => p.name === name)?.slug ?? null;
    const boards = await persistence.listXiangqiPlayerBoards(player, slugOf);
    writeJson(response, 200, {
      player: { ...player, puzzleCount: await playerPuzzleCount(slug) },
      boards,
    });
    return true;
  }

  const boardMatch = pathname.match(/^\/api\/xiangqi\/broadcasts\/boards\/([^/]+)$/);
  if (boardMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const payload = await xiangqiBroadcastBoardForApi(decodeURIComponent(boardMatch[1]!));
    if (!payload) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    // Each side's player page, for the name strips around the board. The same
    // name -> slug match the player page uses for its opponents.
    const players = await cachedPlayers();
    const slugOf = (name: string): string | null =>
      players.find((player) => player.name === name)?.slug ?? null;
    writeJson(response, 200, {
      ...payload,
      playerSlugs: {
        red: slugOf(payload.board.red.name),
        black: slugOf(payload.board.black.name),
      },
    });
    return true;
  }

  const roundEventsMatch = pathname.match(
    /^\/api\/xiangqi\/broadcasts\/([^/]+)\/rounds\/([^/]+)\/events$/,
  );
  if (roundEventsMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const tourSlug = decodeURIComponent(roundEventsMatch[1]!);
    const roundId = decodeURIComponent(roundEventsMatch[2]!);
    const initial = await xiangqiBroadcastRoundStreamForApi(tourSlug, roundId);
    if (!initial) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    if (initial.payload.final) {
      answerFinalStream(response);
      return true;
    }
    streamSnapshotEvents(request, response, {
      event: 'round',
      streamKey: `round:${tourSlug}/${roundId}`,
      pollMs: parseEventPollMs(_parsedUrl),
      initial,
      load: () => xiangqiBroadcastRoundStreamForApi(tourSlug, roundId),
    });
    return true;
  }

  const roundMatch = pathname.match(/^\/api\/xiangqi\/broadcasts\/([^/]+)\/rounds\/([^/]+)$/);
  if (roundMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!roundApiLimiter.check(clientIpForRateLimit(request))) {
      writeJson(response, 429, { error: 'rate_limited' });
      return true;
    }
    if (!requirePersistence(response)) return true;
    const payload = await xiangqiBroadcastRoundForApi(
      decodeURIComponent(roundMatch[1]!),
      decodeURIComponent(roundMatch[2]!),
    );
    if (!payload) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    // Each player's page, by Chinese name, for the Players tab's links (lichess
    // opens a player from there). Only players who have a page are listed.
    const players = await cachedPlayers();
    const slugByName = new Map(players.map((player) => [player.name, player.slug]));
    const playerSlugs: Record<string, string> = {};
    for (const board of payload.boards) {
      for (const seat of [board.red, board.black]) {
        const slug = slugByName.get(seat.name);
        if (slug) playerSlugs[seat.name] = slug;
      }
    }
    writeJson(response, 200, { ...payload, playerSlugs });
    return true;
  }

  if (pathname === '/api/xiangqi/broadcasts') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const index = await cachedXiangqiBroadcastIndex();
    const home = _parsedUrl.searchParams.get('view') === 'home';
    writeJson(response, 200, home ? xiangqiBroadcastHomeIndex(index) : index);
    return true;
  }

  const tourMatch = pathname.match(/^\/api\/xiangqi\/broadcasts\/([^/]+)$/);
  if (!tourMatch) return false;
  if (!requireMethod(request, response, 'GET')) return true;
  if (!requirePersistence(response)) return true;
  const payload = await xiangqiBroadcastTourForApi(decodeURIComponent(tourMatch[1]!));
  if (!payload) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  writeJson(response, 200, payload);
  return true;
}
