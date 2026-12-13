// The stage 1 fair-play scorer (decided 2026-12-13): a sweep inside the server
// that scores each signed-in seat of every finished bot game, then sends the
// games that cross a timing line to the analysis queue for engine agreement.
// A score only; nothing here restricts, hides or marks anyone.
//
// An admin switch (fair-play-switch.ts, migration 237) says what each tick does:
// off (the default) nothing, timing the timing signals only, full timing then
// the engine pass. The tick reads it first, so a change needs no restart.
// MISTBOARD_FAIR_PLAY_SCORER=off is a hard kill: the scorer is never started.
// Each tick reads only games finished
// since the last one (a keyset cursor), at most FAIR_PLAY_GAMES_PER_TICK of
// them. The engine pass runs like the broadcast sweep: one game at a time, only
// while the analysis queue is empty, at most
// MISTBOARD_FAIR_PLAY_ANALYSIS_PER_HOUR (default 2) an hour, so a reader's own
// request always goes first.

import {
  FAIR_PLAY_SCORER_VERSION,
  type FairPlayBaselineGame,
  type FairPlaySignals,
  fairPlaySignalsOver,
  isFairPlayFlagged,
  passesTimingScreen,
  scoreFairPlayEngine,
  scoreFairPlayTiming,
} from './fair-play-game-score.js';
import type { FairPlaySummaryGame } from './fair-play-summary.js';
import { type FairPlayMode, fairPlayHardKilled, fairPlayModeForTick } from './fair-play-switch.js';
import {
  enqueueAnalysisJob,
  FAIR_PLAY_SWEEP_ACCOUNT_ID,
  pendingAnalysisJobCount,
} from './game-analysis-jobs.js';
import { observeBackgroundJob } from './obs.js';
import {
  type FairPlayCandidateSeat,
  type FairPlayCursor,
  type FairPlayQueuedScore,
  type FairPlayScoreRow,
  finishFairPlayEngine,
  listFairPlayCandidates,
  listQueuedFairPlayScores,
  loadFairPlayBaseline,
  loadFairPlayEngineInput,
  pruneFairPlayScores,
  readFairPlayCursor,
  upsertFairPlayScore,
  writeFairPlayCursor,
} from './persistence-fair-play-scores.js';
import { analysisSweepRunner } from './routes/game-analysis-route.js';

export const FAIR_PLAY_TICK_MS = 10 * 60_000;
export const FAIR_PLAY_GAMES_PER_TICK = 200;
/** The first run reads back this far, then follows the cursor. */
export const FAIR_PLAY_BACKFILL_DAYS = 7;
const PRUNE_EVERY_MS = 24 * 60 * 60_000;
/** A started analysis that has not finished by then is given up as unavailable,
 * so a job lost in a restart or a cancelled queue never blocks the lane. */
export const FAIR_PLAY_ANALYSIS_TIMEOUT_MS = 30 * 60_000;
const FIRST_TICK_DELAY_MS = 2 * 60_000;

/** False only under the env hard kill; otherwise the admin switch decides. */
export function fairPlayScorerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !fairPlayHardKilled(env);
}

export function fairPlayAnalysisPerHour(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.MISTBOARD_FAIR_PLAY_ANALYSIS_PER_HOUR;
  const configured = Number(raw);
  return raw && Number.isInteger(configured) && configured >= 0 ? configured : 2;
}

/** Variants whose analysis route is built once at module load, so its runner
 * is request-free (analysisSweepRunner). Others score timing only. */
export const FAIR_PLAY_ANALYSIS_ROUTES: ReadonlySet<string> = new Set([
  'xiangqi',
  'jieqi',
  'banqi',
  'jungle',
  'jungle-flip',
  'fortress-xiangqi',
  'three-kingdoms-banqi',
  'crazyhouse-xiangqi',
  'duck-xiangqi',
  'dark-chess',
]);

export type FairPlayScorerDeps = {
  /** The switch, read at the top of every tick. */
  mode(): Promise<FairPlayMode>;
  readCursor(): Promise<FairPlayCursor | null>;
  writeCursor(cursor: FairPlayCursor): Promise<void>;
  listCandidates(
    after: FairPlayCursor,
    limit: number,
  ): Promise<{ seats: FairPlayCandidateSeat[]; lastRead: FairPlayCursor | null }>;
  baseline(seat: FairPlayCandidateSeat): Promise<FairPlayBaselineGame[]>;
  upsert(row: FairPlayScoreRow): Promise<void>;
  listQueued(limit: number): Promise<FairPlayQueuedScore[]>;
  engineInput(score: FairPlayQueuedScore): Promise<FairPlaySummaryGame>;
  finishEngine: typeof finishFairPlayEngine;
  prune(): Promise<number>;
  canAnalyse(variant: string): boolean;
  pendingJobs(): number;
  /** Enqueue the game's analysis; resolves when it is stored, null when it
   * cannot be had (route off, engine missing, game too long, queue full). */
  analyse(variant: string, roomId: string): Promise<{ done: Promise<void> } | null>;
  now(): number;
};

const liveDeps: FairPlayScorerDeps = {
  mode: () => fairPlayModeForTick(),
  readCursor: () => readFairPlayCursor(),
  writeCursor: (cursor) => writeFairPlayCursor(cursor),
  listCandidates: (after, limit) => listFairPlayCandidates(after, limit),
  baseline: (seat) => loadFairPlayBaseline(seat),
  upsert: (row) => upsertFairPlayScore(row),
  listQueued: (limit) => listQueuedFairPlayScores(limit),
  engineInput: (score) => loadFairPlayEngineInput(score),
  finishEngine: (score, result) => finishFairPlayEngine(score, result),
  prune: () => pruneFairPlayScores(),
  canAnalyse: (variant) => FAIR_PLAY_ANALYSIS_ROUTES.has(variant),
  pendingJobs: () => pendingAnalysisJobCount(),
  analyse: async (variant, roomId) => {
    const runner = FAIR_PLAY_ANALYSIS_ROUTES.has(variant) ? analysisSweepRunner(variant) : null;
    const prepared = runner ? await runner(roomId) : null;
    if (!prepared) return null;
    let resolveDone: () => void = () => {};
    let rejectDone: (error: unknown) => void = () => {};
    const done = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    const enqueued = enqueueAnalysisJob({
      variant,
      roomId,
      kind: 'analysis',
      accountId: FAIR_PLAY_SWEEP_ACCOUNT_ID,
      total: prepared.plies + 1,
      run: async () => {
        try {
          const result = await prepared.run();
          resolveDone();
          return result;
        } catch (error) {
          rejectDone(error);
          throw error;
        }
      },
    });
    if (!enqueued.ok) return null;
    return { done };
  },
  now: () => Date.now(),
};

export type FairPlayTickResult = {
  mode: FairPlayMode;
  scored: number;
  engineDone: number;
  analysesStarted: number;
};

export type FairPlayScorer = {
  tick(): Promise<FairPlayTickResult>;
  /** Resolves once every analysis this scorer started has been scored. */
  settled(): Promise<void>;
  start(): void;
  stop(): void;
};

function logError(kind: string, error: unknown, extra: Record<string, unknown> = {}): void {
  console.error(
    JSON.stringify({
      level: 'error',
      kind,
      ...extra,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

export function createFairPlayScorer(
  deps: FairPlayScorerDeps = liveDeps,
  options: {
    perHour?: number;
    gamesPerTick?: number;
    backfillDays?: number;
    analysisTimeoutMs?: number;
  } = {},
): FairPlayScorer {
  const analysisTimeoutMs = options.analysisTimeoutMs ?? FAIR_PLAY_ANALYSIS_TIMEOUT_MS;
  const perHour = options.perHour ?? fairPlayAnalysisPerHour();
  const gamesPerTick = options.gamesPerTick ?? FAIR_PLAY_GAMES_PER_TICK;
  const backfillDays = options.backfillDays ?? FAIR_PLAY_BACKFILL_DAYS;
  const startedAt: number[] = [];
  const running = new Map<string, Promise<void>>();
  let lastPruneAt = 0;
  let busy = false;
  let interval: NodeJS.Timeout | null = null;
  let firstTick: NodeJS.Timeout | null = null;

  async function scoreNewGames(): Promise<number> {
    const cursor = (await deps.readCursor()) ?? {
      endedAt: new Date(deps.now() - backfillDays * 24 * 60 * 60_000),
      roomId: '',
    };
    const { seats, lastRead } = await deps.listCandidates(cursor, gamesPerTick);
    let scored = 0;
    for (const seat of seats) {
      // No moves: an unfinished or unreadable log, or a variant left out of the
      // timing screen on purpose (seat.excluded says why).
      if (!seat.moves) continue;
      const timing = scoreFairPlayTiming({
        variant: seat.variant,
        timeClass: seat.timeClass,
        color: seat.color,
        moves: seat.moves,
        baseline: await deps.baseline(seat),
      });
      const screened = passesTimingScreen(timing.signals);
      await deps.upsert({
        gameId: seat.gameId,
        color: seat.color,
        accountId: seat.accountId,
        mode: seat.mode,
        variant: seat.variant,
        timeClass: seat.timeClass,
        endedAt: seat.endedAt,
        scorerVersion: FAIR_PLAY_SCORER_VERSION,
        signals: timing.signals,
        signalsOver: fairPlaySignalsOver(timing.signals),
        flagged: isFairPlayFlagged(timing.signals),
        medianMs: timing.medianMs,
        timedMoves: timing.timedMoves,
        engineStatus: !screened
          ? 'not_needed'
          : deps.canAnalyse(seat.variant)
            ? 'queued'
            : 'unavailable',
      });
      scored++;
    }
    if (lastRead) await deps.writeCursor(lastRead);
    return scored;
  }

  async function finishEngine(score: FairPlayQueuedScore, game: FairPlaySummaryGame) {
    const engine = scoreFairPlayEngine(game);
    const signals: FairPlaySignals = { ...score.signals };
    if (engine) signals.engineAgreement = engine;
    await deps.finishEngine(score, {
      signals,
      signalsOver: fairPlaySignalsOver(signals),
      flagged: isFairPlayFlagged(signals),
      engineStatus: engine ? 'done' : 'unavailable',
    });
  }

  const key = (score: FairPlayQueuedScore) => `${score.gameId}:${score.color}`;

  /** Score queued seats whose analysis now exists (someone may have asked for
   * it), and start at most one analysis when the queue is idle. */
  async function engineLane(): Promise<{ done: number; started: number }> {
    let done = 0;
    let started = 0;
    for (const score of await deps.listQueued(20)) {
      if (running.has(key(score))) continue;
      const game = await deps.engineInput(score);
      if (game.analysis) {
        await finishEngine(score, game);
        done++;
        continue;
      }
      // One game at a time, behind any reader's request, inside the hourly rate.
      if (started > 0 || running.size > 0 || deps.pendingJobs() > 0) continue;
      const now = deps.now();
      while (startedAt.length > 0 && now - startedAt[0]! > 60 * 60_000) startedAt.shift();
      if (startedAt.length >= perHour) continue;
      const job = await deps.analyse(score.variant, score.gameId);
      if (!job) {
        await finishEngine(score, game);
        continue;
      }
      startedAt.push(now);
      started++;
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('analysis_timeout')), analysisTimeoutMs);
        timer.unref?.();
      });
      const tracked = Promise.race([job.done, timedOut])
        .then(async () => finishEngine(score, await deps.engineInput(score)))
        .catch(async (error: unknown) => {
          logError('fair_play_analysis_failed', error, { gameId: score.gameId });
          await finishEngine(score, { ...game, analysis: null }).catch(() => {});
        })
        .finally(() => {
          clearTimeout(timer);
          running.delete(key(score));
        });
      running.set(key(score), tracked);
    }
    return { done, started };
  }

  async function runTick(): Promise<FairPlayTickResult> {
    const result: FairPlayTickResult = {
      mode: 'off',
      scored: 0,
      engineDone: 0,
      analysesStarted: 0,
    };
    if (busy) return result;
    busy = true;
    try {
      result.mode = await deps.mode();
      // Off: nothing is read, and the cursor stays where it was, so switching
      // back on picks up from the last game scored.
      if (result.mode === 'off') return result;
      result.scored = await scoreNewGames();
      // Timing: screened seats wait as 'queued' for a later switch to full.
      if (result.mode === 'full') {
        const lane = await engineLane();
        result.engineDone = lane.done;
        result.analysesStarted = lane.started;
      }
      if (deps.now() - lastPruneAt >= PRUNE_EVERY_MS) {
        await deps.prune();
        lastPruneAt = deps.now();
      }
    } catch (error) {
      logError('fair_play_scorer_tick_failed', error);
    } finally {
      busy = false;
    }
    return result;
  }

  const tick = () => observeBackgroundJob('fair_play_scorer', runTick);
  return {
    tick,
    async settled() {
      while (running.size) await Promise.all([...running.values()]);
    },
    start() {
      if (interval) return;
      firstTick = setTimeout(() => {
        void tick();
      }, FIRST_TICK_DELAY_MS);
      firstTick.unref?.();
      interval = setInterval(() => {
        void tick();
      }, FAIR_PLAY_TICK_MS);
      interval.unref?.();
    },
    stop() {
      if (interval) clearInterval(interval);
      if (firstTick) clearTimeout(firstTick);
      interval = null;
      firstTick = null;
    },
  };
}

/** Started at boot with persistence; each tick no-ops while the switch is off.
 * Null (never started) under the env hard kill. */
export function startFairPlayScorer(env: NodeJS.ProcessEnv = process.env): FairPlayScorer | null {
  if (!fairPlayScorerEnabled(env)) return null;
  const scorer = createFairPlayScorer();
  scorer.start();
  return scorer;
}
