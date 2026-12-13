// The Flagged tab's daily summary (decided 2026-12-13: build the monitoring
// before the scorer is switched on), and the analysis queue's wait record it
// reads (migration 237). Admin-only: routes/fair-play-admin.ts is the reader.

import type { FairPlaySwitchState } from './fair-play-switch.js';
import type { AnalysisJobWaitRow } from './game-analysis-jobs.js';
import { getPool } from './persistence-db.js';
import type { FairPlaySummaryDb } from './persistence-fair-play-summary.js';

const DAY_MS = 24 * 60 * 60_000;
export const FAIR_PLAY_SUMMARY_TOP_ACCOUNTS = 10;

export async function recordAnalysisJobWait(
  row: AnalysisJobWaitRow,
  db: FairPlaySummaryDb = getPool(),
): Promise<void> {
  await db.query(
    `INSERT INTO analysis_job_waits
       (variant, kind, lane, requester, outcome, enqueued_at, started_at, finished_at,
        wait_ms, run_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      row.variant,
      row.kind,
      row.lane,
      row.requester,
      row.outcome,
      row.enqueuedAt,
      row.startedAt,
      row.finishedAt,
      row.waitMs === null ? null : Math.round(row.waitMs),
      row.runMs === null ? null : Math.round(row.runMs),
    ],
  );
}

export type FairPlayVariantCount = {
  variant: string;
  scored: number;
  flagged: number;
  /** flagged / scored, 0..1. */
  flagRate: number;
};

export type FairPlayTopAccount = {
  accountId: string;
  handle: string | null;
  displayName: string | null;
  scored: number;
  flagged: number;
};

export type AnalysisWaitStats = {
  from: string;
  to: string;
  /** Jobs that ran (ok or failed). */
  jobs: number;
  /** Refused at enqueue (queue full, account cap). */
  dropped: number;
  medianWaitMs: number | null;
  p90WaitMs: number | null;
};

export type FairPlaySummaryWindow = {
  days: number;
  from: string;
  variants: FairPlayVariantCount[];
  totals: { scored: number; flagged: number; flagRate: number };
  topAccounts: FairPlayTopAccount[];
  engine: {
    /** Seats the scorer scored in the window, by engine_status. */
    queued: number;
    done: number;
    unavailable: number;
    /** Analyses the scorer itself ran on the queue in the window. */
    analysesRun: number;
    analysesFailed: number;
    analysisRunMs: number;
  };
  playerWaits: AnalysisWaitStats;
};

export type FairPlayAdminSummary = {
  generatedAt: string;
  switch: {
    mode: string;
    effectiveMode: string;
    hardKilled: boolean;
    changedAt: string | null;
    onSince: string | null;
  };
  windows: FairPlaySummaryWindow[];
  /** Player waits in the 7 days before the switch last went on; null before
   * it ever has. Waits are recorded only from migration 237 on. */
  playerWaitsBeforeOn: AnalysisWaitStats | null;
};

async function waitStats(from: Date, to: Date, db: FairPlaySummaryDb): Promise<AnalysisWaitStats> {
  const { rows } = await db.query<{
    jobs: number;
    dropped: number;
    median: number | null;
    p90: number | null;
  }>(
    `SELECT count(*) FILTER (WHERE outcome <> 'dropped')::int AS jobs,
            count(*) FILTER (WHERE outcome = 'dropped')::int AS dropped,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)
              FILTER (WHERE outcome <> 'dropped') AS median,
            percentile_cont(0.9) WITHIN GROUP (ORDER BY wait_ms)
              FILTER (WHERE outcome <> 'dropped') AS p90
     FROM analysis_job_waits
     WHERE requester = 'player' AND finished_at >= $1 AND finished_at < $2`,
    [from, to],
  );
  const row = rows[0];
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    jobs: row?.jobs ?? 0,
    dropped: row?.dropped ?? 0,
    medianWaitMs: row?.median == null ? null : Math.round(Number(row.median)),
    p90WaitMs: row?.p90 == null ? null : Math.round(Number(row.p90)),
  };
}

async function summaryWindow(
  days: number,
  now: Date,
  db: FairPlaySummaryDb,
): Promise<FairPlaySummaryWindow> {
  const from = new Date(now.getTime() - days * DAY_MS);
  const [variants, accounts, engine, runs, playerWaits] = await Promise.all([
    db.query<{ variant: string; scored: number; flagged: number }>(
      `SELECT variant, count(*)::int AS scored, count(*) FILTER (WHERE flagged)::int AS flagged
       FROM fair_play_game_scores
       WHERE scored_at >= $1 AND scored_at <= $2
       GROUP BY variant ORDER BY variant`,
      [from, now],
    ),
    db.query<{
      account_id: string;
      handle: string | null;
      display_name: string | null;
      scored: number;
      flagged: number;
    }>(
      `SELECT s.account_id, u.handle, u.display_name,
              count(*)::int AS scored, count(*) FILTER (WHERE s.flagged)::int AS flagged
       FROM fair_play_game_scores s
       LEFT JOIN users u ON u.id = s.account_id
       WHERE s.scored_at >= $1 AND s.scored_at <= $2
       GROUP BY s.account_id, u.handle, u.display_name
       HAVING count(*) FILTER (WHERE s.flagged) > 0
       ORDER BY flagged DESC, scored DESC, s.account_id
       LIMIT $3`,
      [from, now, FAIR_PLAY_SUMMARY_TOP_ACCOUNTS],
    ),
    db.query<{ engine_status: string; n: number }>(
      `SELECT engine_status, count(*)::int AS n
       FROM fair_play_game_scores
       WHERE scored_at >= $1 AND scored_at <= $2
       GROUP BY engine_status`,
      [from, now],
    ),
    db.query<{ ran: number; failed: number; run_ms: number | null }>(
      `SELECT count(*) FILTER (WHERE outcome <> 'dropped')::int AS ran,
              count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
              sum(run_ms)::bigint AS run_ms
       FROM analysis_job_waits
       WHERE requester = 'fair_play' AND finished_at >= $1 AND finished_at <= $2`,
      [from, now],
    ),
    waitStats(from, now, db),
  ]);
  const byStatus = new Map(engine.rows.map((r) => [r.engine_status, r.n]));
  const variantCounts = variants.rows.map((r) => ({
    variant: r.variant,
    scored: r.scored,
    flagged: r.flagged,
    flagRate: r.scored ? r.flagged / r.scored : 0,
  }));
  const scored = variantCounts.reduce((n, v) => n + v.scored, 0);
  const flagged = variantCounts.reduce((n, v) => n + v.flagged, 0);
  return {
    days,
    from: from.toISOString(),
    variants: variantCounts,
    totals: { scored, flagged, flagRate: scored ? flagged / scored : 0 },
    topAccounts: accounts.rows.map((r) => ({
      accountId: r.account_id,
      handle: r.handle,
      displayName: r.display_name,
      scored: r.scored,
      flagged: r.flagged,
    })),
    engine: {
      queued: byStatus.get('queued') ?? 0,
      done: byStatus.get('done') ?? 0,
      unavailable: byStatus.get('unavailable') ?? 0,
      analysesRun: runs.rows[0]?.ran ?? 0,
      analysesFailed: runs.rows[0]?.failed ?? 0,
      analysisRunMs: Number(runs.rows[0]?.run_ms ?? 0),
    },
    playerWaits,
  };
}

export async function loadFairPlayAdminSummary(
  switchState: FairPlaySwitchState,
  now: Date = new Date(),
  db: FairPlaySummaryDb = getPool(),
): Promise<FairPlayAdminSummary> {
  const windows = [];
  for (const days of [1, 7]) windows.push(await summaryWindow(days, now, db));
  const onSince = switchState.onSince;
  return {
    generatedAt: now.toISOString(),
    switch: {
      mode: switchState.mode,
      effectiveMode: switchState.effectiveMode,
      hardKilled: switchState.hardKilled,
      changedAt: switchState.changedAt?.toISOString() ?? null,
      onSince: onSince?.toISOString() ?? null,
    },
    windows,
    playerWaitsBeforeOn: onSince
      ? await waitStats(new Date(onSince.getTime() - 7 * DAY_MS), onSince, db)
      : null,
  };
}
