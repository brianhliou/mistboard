import { randomUUID } from 'node:crypto';
import { XIANGQI_SPEC_ID } from '@mistboard/game';
import type pg from 'pg';
import { collectStaleBotRatings } from './bot-rating-provenance.js';
import { refreshCalibrationBotRatings } from './bot-rating-refresh.js';
import { type ContentReadout, collectContentReadout } from './content-readout.js';
import { buildElephantChessPuzzleQualityReport } from './elephantchess-puzzle-quality-report.js';
import { KATAGO_JUNGLE_ENGINE_ID } from './jungle-katago-engine.js';
import { KATAGO_SLOW_QUEUE_WAIT_MS } from './jungle-katago-monitor.js';
import {
  BOT_TIME_LOSS_ROOM_ID_CAP,
  buildMistboardReadout,
  deployDrainFromSummary,
  ELEPHANTCHESS_PILOT_RUN_ID,
  FIRST_BOT_ENGINE_ID,
  isDisruptiveDrain,
  type MistboardReadoutBotEngineFailures,
  type MistboardReadoutBotTiming,
  type MistboardReadoutBroadcasts,
  type MistboardReadoutCollectorError,
  type MistboardReadoutComparison,
  type MistboardReadoutDeploys,
  type MistboardReadoutEngines,
  type MistboardReadoutFacts,
  type MistboardReadoutFeedback,
  type MistboardReadoutKatagoJungle,
  type MistboardReadoutMining,
  type MistboardReadoutPlay,
  type MistboardReadoutProduct,
  type MistboardReadoutReach,
  type MistboardReadoutRuntime,
  type MistboardReadoutTrendPoint,
  type MistboardReadoutTrigger,
  type MistboardReadoutV1,
  readoutPeriods,
  readoutSnapshotKey,
  SUPPORTED_MISTBOARD_READOUT_SCHEMA_VERSIONS,
  UNCLAIMED_TASK_HOURS,
  weeklyPeriodEnd,
} from './mistboard-readout.js';
import {
  botFailedToMove,
  botLostOnTime,
  botSeat,
  COUNTED_USER,
  countedAbortedGame,
  countedHumanGame,
  countedPlayerSeat,
  countedPvpGame,
  GAME_TIME_CLASSES,
  gameTimeClass,
  liveClockGame,
  pveBotGameEnded,
  seatWonGame,
} from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';
import { getLoginEmailDeliveryMetrics } from './persistence-email-delivery.js';
import { LIVE_ENGINE_DECISION_ARTIFACT_TYPE } from './persistence-game-lifecycle.js';
import { listPuzzleQualityAggregates } from './persistence-puzzle-quality.js';
import { collectReadoutMilestones } from './persistence-readout-milestones.js';
import { getWeeklyGuestSignIns } from './persistence-sessions.js';
import {
  listAllXiangqiBroadcastBoardsOn,
  listXiangqiBroadcastTourSourcesOn,
} from './persistence-xiangqi-broadcasts.js';
import {
  getXiangqiPuzzleMiningRun,
  listXiangqiPuzzleEditorialCandidates,
} from './persistence-xiangqi-puzzle-mining.js';
import { fetchDpxqTourIndex, planDpxqIndexSync } from './xiangqi-broadcast-dpxq-index.js';
import type { XiangqiBroadcastSourceFetch } from './xiangqi-broadcast-fetch.js';
import { findUnservableXiangqiBroadcastBoards } from './xiangqi-broadcast-serving.js';
import { xiangqiEditorialCandidateSignals } from './xiangqi-puzzle-editorial-ranking.js';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Rating provenance is an add-on to the daily readout: a failure there (pins
// unreadable in the image, a bad row) rolls back only its own writes and the
// report still commits.
async function withinSavepoint<T>(
  client: Pick<pg.PoolClient, 'query'>,
  name: string,
  run: () => Promise<T>,
): Promise<T | null> {
  await client.query(`SAVEPOINT ${name}`);
  try {
    const value = await run();
    await client.query(`RELEASE SAVEPOINT ${name}`);
    return value;
  } catch (error) {
    await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
    console.warn(`[readout] ${name} skipped: ${errorText(error)}`);
    return null;
  }
}

type Queryable = Pick<pg.Pool, 'query'>;

// Shared counted-game filter (persistence-counted-games.ts): completed
// pvp/pve, no seat held by a stats-excluded account. Fragments assume
// `games g` and `game_participants p`.
const COUNTED_GAME = countedHumanGame('g');
const COUNTED_ABORTED = countedAbortedGame('g');
const COUNTED_SEAT = countedPlayerSeat('p');
const COUNTED_PVP = countedPvpGame('g');
const GAME_TIME_CLASS = gameTimeClass('g');

// Is the weekly for the last completed Monday-to-Monday UTC week stored? Matched
// on the period, not the key, so a weekly stored under the pre-2026-12-02 ISO
// week key still counts when its period is the right one.
async function weeklySnapshotPayload(db: Queryable, periodEnd: Date): Promise<unknown | null> {
  const { periodStart } = readoutPeriods(periodEnd, 'weekly');
  const { rows } = await db.query<{ payload: unknown }>(
    `SELECT payload FROM ops_readout_snapshots
     WHERE trigger = 'weekly' AND period_start = $1 AND period_end = $2
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [periodStart, periodEnd],
  );
  return rows[0]?.payload ?? null;
}

async function existingSnapshotPayload(
  db: Queryable,
  trigger: MistboardReadoutTrigger,
  periodEnd: Date,
  snapshotKey: string | null,
): Promise<unknown | null> {
  if (trigger === 'weekly') return weeklySnapshotPayload(db, periodEnd);
  if (!snapshotKey) return null;
  const { rows } = await db.query<{ payload: unknown }>(
    'SELECT payload FROM ops_readout_snapshots WHERE snapshot_key = $1',
    [snapshotKey],
  );
  return rows[0]?.payload ?? null;
}

/**
 * What the scheduled `auto` trigger means: the weekly when the last completed
 * Monday-to-Monday week has no weekly snapshot yet, otherwise the daily. It
 * used to mean "today is Monday in UTC", so a scheduler that ran late or
 * skipped Monday never produced that week's weekly at all (11-16 and 11-30).
 */
export async function resolveAutoReadoutTrigger(
  now: Date,
  db: Queryable = getPool(),
): Promise<'weekly' | 'daily'> {
  return (await weeklySnapshotPayload(db, weeklyPeriodEnd(now))) ? 'daily' : 'weekly';
}

export async function generateMistboardReadout(input: {
  trigger: MistboardReadoutTrigger;
  now?: Date;
  /** Backfill: build the weekly for the Monday-to-Monday week ending on this
   *  Monday (00:00 UTC) instead of the last completed one. Forces the weekly
   *  trigger, skips the calibration refresh and leaves out the sections that
   *  measure only the live moment (BACKFILL_UNAVAILABLE_SECTIONS). Callers
   *  must not email the result. */
  periodEnd?: Date;
  runtime: MistboardReadoutRuntime;
  dryRun?: boolean;
  db?: pg.Pool;
  /** Test seam for the calibration refresh. */
  refreshCalibration?: typeof refreshCalibrationBotRatings;
  /** Reads dpxq's tour index for the untracked-events line. The route and
   *  the CLI pass the real fetch; left out (the tests), the line is not
   *  collected, so no test reaches dpxq. */
  dpxqIndexFetch?: XiangqiBroadcastSourceFetch;
  contentCollect?: (now: Date) => Promise<ContentReadout>;
}): Promise<{ report: MistboardReadoutV1; reused: boolean; previousAlertKey: string | null }> {
  const db = input.db ?? getPool();
  const now = input.now ?? new Date();
  const backfill = input.periodEnd !== undefined;
  if (backfill) {
    const end = input.periodEnd as Date;
    if (input.trigger !== 'weekly') throw new Error('a backfill builds a weekly readout');
    if (weeklyPeriodEnd(end).getTime() !== end.getTime())
      throw new Error('a backfill period must end on a Monday at 00:00 UTC');
    if (end.getTime() > weeklyPeriodEnd(now).getTime())
      throw new Error('a backfill period must be a completed week');
  }
  // The day the period ends on. Weekly collectors read their window from it,
  // so a Tuesday run, or a backfill, reports the Monday-to-Monday week and not
  // the seven days before the run.
  const asOf = input.periodEnd ?? (input.trigger === 'weekly' ? weeklyPeriodEnd(now) : now);
  const snapshotKey = readoutSnapshotKey(input.trigger, asOf);
  const refreshCalibration = input.refreshCalibration ?? refreshCalibrationBotRatings;

  // Scheduled retries return before any external collector. The transaction
  // still checks again to make insertion idempotent across concurrent callers.
  if (!input.dryRun) {
    const existing = await existingSnapshotPayload(db, input.trigger, asOf, snapshotKey);
    if (existing)
      return {
        report: parseStoredReadout(existing),
        reused: true,
        previousAlertKey: null,
      };
  }
  // Context is fetched outside the advisory lock, and ordinary dailies retain
  // the last successful source window/as-of timestamp. The first deployment
  // bootstraps without waiting until Monday. Missing credentials never retry
  // the provider; a failed configured bootstrap may retry on the next day.
  const previousContent = await db.query<{ payload: { content?: ContentReadout } }>(
    `SELECT payload FROM ops_readout_snapshots
     WHERE payload->'content'->>'status' = 'available'
       AND payload->'content'->>'version' = '1'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
  const storedContent = previousContent.rows[0]?.payload.content;
  const content =
    input.trigger === 'weekly' || !storedContent
      ? await (input.contentCollect ?? collectContentReadout)(asOf)
      : storedContent;

  // Read dpxq before taking the generation lock: a slow source must not hold
  // the transaction open. Today's dpxq index says nothing about a past week.
  const untrackedEvents =
    input.dpxqIndexFetch && !backfill
      ? await collectUntrackedDpxqEvents(db, now, input.dpxqIndexFetch)
      : undefined;
  const collect = async () => ({
    ...(await collectMistboardReadoutFacts(db, now, { untrackedEvents, asOf, backfill })),
    content,
  });
  // A backfill compares against what was stored before its week, never
  // against a report written after it.
  const previous = () =>
    latestMistboardReadout(
      db,
      backfill ? { endingBy: readoutPeriods(asOf, 'weekly').periodStart } : {},
    );
  const refreshes = input.trigger !== 'manual' && !backfill;

  if (input.dryRun) {
    const [facts, previousReport] = await Promise.all([collect(), previous()]);
    if (refreshes && facts.engines) {
      const refresh = await refreshCalibration(db, now, false).catch((error) => {
        console.warn(`[readout] bot rating refresh preview skipped: ${errorText(error)}`);
        return null;
      });
      if (refresh) facts.engines.heldRatings = refresh.heldRatings;
    }
    return {
      report: buildMistboardReadout({
        snapshotId: `readout_dry_${randomUUID()}`,
        trigger: input.trigger,
        now,
        periodEnd: input.periodEnd,
        runtime: input.runtime,
        facts,
        previousReport,
      }),
      reused: false,
      previousAlertKey: previousReport?.alertKey ?? null,
    };
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('mistboard:readout-generation'))`);
    const existing = await existingSnapshotPayload(client, input.trigger, asOf, snapshotKey);
    if (existing) {
      const report = parseStoredReadout(existing);
      await client.query('COMMIT');
      return { report, reused: true, previousAlertKey: null };
    }

    // Calibration and the report commit atomically under the existing daily lock.
    // The weekly readout replaces the daily, so it refreshes too. A backfill
    // does not: the refresh writes today's ratings, not the past week's.
    const refresh = !refreshes
      ? null
      : await withinSavepoint(client, 'bot_rating_refresh', () =>
          refreshCalibration(client, now, true),
        );

    // Keep the advisory lock on this transaction while independent read-only
    // collectors use the pool. Parallel query() calls on one PoolClient rely on
    // pg's deprecated implicit queuing and will stop working in pg 9.
    const [facts, previousReport] = await Promise.all([collect(), previous()]);
    if (refresh && facts.engines) {
      facts.engines.heldRatings = refresh.heldRatings;
      // Pool collectors cannot see the snapshots inserted in this transaction yet.
      facts.engines.staleRatings =
        (await withinSavepoint(client, 'stale_bot_ratings', () =>
          collectStaleBotRatings(client),
        )) ?? facts.engines.staleRatings;
    }
    const report = buildMistboardReadout({
      snapshotId: `readout_${randomUUID()}`,
      trigger: input.trigger,
      now,
      periodEnd: input.periodEnd,
      runtime: input.runtime,
      facts,
      previousReport,
    });
    await client.query(
      `INSERT INTO ops_readout_snapshots
         (id, schema_version, trigger, snapshot_key, period_start, period_end,
          verdict, decision_fingerprint, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        report.snapshotId,
        report.schemaVersion,
        report.trigger,
        report.snapshotKey,
        report.periodStart,
        report.periodEnd,
        report.verdict,
        report.decisionFingerprint,
        JSON.stringify(report),
      ],
    );
    await client.query('COMMIT');
    return { report, reused: false, previousAlertKey: previousReport?.alertKey ?? null };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export type MistboardReadoutSummary = {
  snapshotId: string;
  snapshotKey: string | null;
  trigger: MistboardReadoutTrigger;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  verdict: MistboardReadoutV1['verdict'];
  completedGames: number | null;
  humanPlayers: number | null;
  activeAccounts28d: number | null;
  actions: number;
};

// Row-shaped rather than full payloads: the history view needs one line per
// snapshot, and the payloads are large enough that sending 50 of them to a
// browser to render 50 table rows would be the wrong trade.
export async function listMistboardReadoutSummaries(
  db: Queryable = getPool(),
  options: { limit?: number; trigger?: MistboardReadoutTrigger } = {},
): Promise<MistboardReadoutSummary[]> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const result = await db.query<{
    id: string;
    snapshot_key: string | null;
    trigger: MistboardReadoutTrigger;
    period_start: Date;
    period_end: Date;
    generated_at: string | null;
    verdict: MistboardReadoutV1['verdict'];
    completed_games: number | null;
    human_players: number | null;
    active_accounts_28d: number | null;
    actions: number;
  }>(
    `SELECT id, snapshot_key, trigger, period_start, period_end, verdict,
            payload ->> 'generatedAt' AS generated_at,
            (payload -> 'product' ->> 'completedGames')::int AS completed_games,
            (payload -> 'product' ->> 'humanPlayers')::int AS human_players,
            (payload -> 'product' ->> 'activeAccounts28d')::int AS active_accounts_28d,
            COALESCE(jsonb_array_length(payload -> 'actions'), 0)::int AS actions
     FROM ops_readout_snapshots
     WHERE ($2::text IS NULL OR trigger = $2)
     ORDER BY period_end DESC, created_at DESC
     LIMIT $1`,
    [limit, options.trigger ?? null],
  );
  return result.rows.map((row) => ({
    snapshotId: row.id,
    snapshotKey: row.snapshot_key,
    trigger: row.trigger,
    periodStart: row.period_start.toISOString(),
    periodEnd: row.period_end.toISOString(),
    generatedAt: row.generated_at ?? row.period_end.toISOString(),
    verdict: row.verdict,
    completedGames: row.completed_games ?? null,
    humanPlayers: row.human_players ?? null,
    activeAccounts28d: row.active_accounts_28d ?? null,
    actions: row.actions,
  }));
}

export async function latestMistboardReadout(
  db: Queryable = getPool(),
  options: { trigger?: MistboardReadoutTrigger; endingBy?: Date } = {},
): Promise<MistboardReadoutV1 | null> {
  // Ordered by the period covered, then by write time: a backfill written
  // today for an old week must not become the latest readout, or the next
  // daily would compare its alerts against that old week.
  const result = await db.query<{ payload: unknown }>(
    `SELECT payload FROM ops_readout_snapshots
     WHERE ($1::text IS NULL OR trigger = $1)
       AND ($2::timestamptz IS NULL OR period_end <= $2)
     ORDER BY period_end DESC, created_at DESC, id DESC LIMIT 1`,
    [options.trigger ?? null, options.endingBy ?? null],
  );
  return result.rows[0] ? parseStoredReadout(result.rows[0].payload) : null;
}

export async function mistboardReadoutById(
  id: string,
  db: Queryable = getPool(),
): Promise<MistboardReadoutV1 | null> {
  const result = await db.query<{ payload: unknown }>(
    'SELECT payload FROM ops_readout_snapshots WHERE id = $1',
    [id],
  );
  return result.rows[0] ? parseStoredReadout(result.rows[0].payload) : null;
}

export const WEEKLY_TREND_WEEKS = 8;

// The last eight Monday-to-Monday UTC weeks ending at the last Monday at or
// before `asOf`, counted live from games. It used to read stored weekly
// snapshots, so a week whose weekly never ran (11-16, 11-30) vanished from the
// trend instead of showing its count; generate_series keeps every week, an
// empty one as zero. Counts go through the shared counted-game fragments.
export async function collectWeeklyTrend(
  db: Queryable,
  asOf: Date,
  weeks = WEEKLY_TREND_WEEKS,
): Promise<MistboardReadoutTrendPoint[]> {
  const end = weeklyPeriodEnd(asOf);
  const result = await db.query<{
    period_end: Date;
    completed_games: number;
    human_players: number;
  }>(
    `WITH weeks AS (
       SELECT generate_series(
         $1::timestamptz - make_interval(days => 7 * $2::int),
         $1::timestamptz - interval '7 days',
         interval '7 days'
       ) AS week_start
     ), counted AS (
       SELECT g.room_id,
              date_trunc('week', g.ended_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS week_start
       FROM games g
       WHERE ${COUNTED_GAME}
         AND g.ended_at >= $1::timestamptz - make_interval(days => 7 * $2::int)
         AND g.ended_at < $1
     ), games_by_week AS (
       SELECT week_start, count(*)::int AS games FROM counted GROUP BY week_start
     ), players_by_week AS (
       SELECT c.week_start, count(DISTINCT (p.subject_type, p.subject_id))::int AS players
       FROM counted c
       JOIN game_participants p ON p.game_id = c.room_id
       WHERE ${COUNTED_SEAT}
       GROUP BY c.week_start
     )
     SELECT w.week_start + interval '7 days' AS period_end,
            COALESCE(gw.games, 0)::int AS completed_games,
            COALESCE(pw.players, 0)::int AS human_players
     FROM weeks w
     LEFT JOIN games_by_week gw ON gw.week_start = w.week_start
     LEFT JOIN players_by_week pw ON pw.week_start = w.week_start
     ORDER BY w.week_start`,
    [end, weeks],
  );
  return result.rows.map((row) => ({
    periodEnd: row.period_end.toISOString(),
    completedGames: row.completed_games,
    humanPlayers: row.human_players,
  }));
}

export async function collectMistboardReadoutFacts(
  db: Queryable,
  now: Date,
  extra: {
    untrackedEvents?: MistboardReadoutBroadcasts['untrackedEvents'];
    /** The day the report's period ends on; period-windowed sections read
     *  from it. Defaults to `now` (the rolling daily window). */
    asOf?: Date;
    /** A past week: live-moment sections are not collected. */
    backfill?: boolean;
  } = {},
): Promise<MistboardReadoutFacts> {
  const asOf = extra.asOf ?? now;
  const backfill = extra.backfill === true;
  const live = <T>(collect: () => Promise<T>): Promise<T | null> =>
    backfill ? Promise.resolve(null) : collect();
  const [collectors, trend, comparison, milestones] = await Promise.all([
    Promise.allSettled([
      collectProduct(db, asOf),
      live(() => collectPuzzles(db, now)),
      live(() => collectMining(db)),
      collectEngines(db, { asOf, now, backfill }),
      live(() => collectBroadcasts(db, extra.untrackedEvents)),
      live(() => collectFeedback(db)),
      collectDeploys(db, asOf),
      collectLoginEmailDelivery(db, asOf),
      collectBotTiming(db, asOf),
    ] as const),
    // Context, not a graded section: losing the trend line must not turn a
    // healthy readout into an unknown one.
    collectWeeklyTrend(db, asOf).catch(() => []),
    collectReadoutComparison(db, asOf).catch(() => null),
    collectReadoutMilestones(db, asOf),
  ]);
  const sections: MistboardReadoutCollectorError['section'][] = [
    'product',
    'puzzles',
    'mining',
    'engines',
    'broadcasts',
    'feedback',
    'deploys',
    'loginEmailDelivery',
    'botTiming',
  ];
  const collectorErrors = collectors.flatMap((result, index) =>
    result.status === 'rejected'
      ? [{ section: sections[index]!, code: 'collector_failed' as const }]
      : [],
  );
  return {
    milestones,
    product: settledValue(collectors[0]),
    puzzles: settledValue(collectors[1]),
    mining: settledValue(collectors[2]),
    engines: settledValue(collectors[3]),
    broadcasts: settledValue(collectors[4]),
    feedback: settledValue(collectors[5]),
    deploys: settledValue(collectors[6]),
    loginEmailDelivery: settledValue(collectors[7]),
    botTiming: settledValue(collectors[8]),
    collectorErrors,
    trend,
    comparison,
  };
}

export async function collectReadoutComparison(
  db: Queryable,
  now: Date,
): Promise<MistboardReadoutComparison | null> {
  const { previousPeriodStart, periodStart } = readoutPeriods(now);
  const result = await db.query<{ payload: unknown }>(
    `SELECT payload FROM ops_readout_snapshots
     WHERE trigger = 'weekly' AND period_start = $1 AND period_end = $2
     ORDER BY created_at DESC LIMIT 1`,
    [previousPeriodStart, periodStart],
  );
  if (!result.rows[0]) return null;
  const previous = parseStoredReadout(result.rows[0].payload);
  if (
    previous.trigger !== 'weekly' ||
    previous.periodStart !== previousPeriodStart.toISOString() ||
    previous.periodEnd !== periodStart.toISOString()
  )
    return null;
  return {
    periodStart: previous.periodStart,
    periodEnd: previous.periodEnd,
    product: previous.product,
    broadcastBoards: previous.broadcasts?.boards ?? null,
    engineFailedTasks: previous.engines?.failedTasks ?? null,
    actionKeys: previous.actions.map((action) => action.dedupeKey),
  };
}

async function collectLoginEmailDelivery(db: Queryable, now: Date) {
  const [metrics, complaints] = await Promise.all([
    getLoginEmailDeliveryMetrics(now, db),
    // Count messages rather than webhook retries, correlated by provider id.
    // No time window: delayed arrivals and complaints aging out must not hide
    // the next complaint. Only the count enters the stored readout.
    Promise.resolve().then(() =>
      db.query<{ received: number }>(
        `SELECT count(DISTINCT e.provider_email_id)::int AS received
       FROM email_delivery_events e
       JOIN login_email_requests r USING (provider_email_id)
       WHERE e.event_type = 'email.complained' AND e.occurred_at < $1`,
        [now],
      ),
    ),
  ]);
  return { ...metrics, complaintsReceived: complaints.rows[0]!.received };
}

async function collectProduct(db: Queryable, now: Date): Promise<MistboardReadoutProduct> {
  const { periodStart, periodEnd, previousPeriodStart } = readoutPeriods(now);
  const [counts, modes, variants, players, guestSignInConversion, play, reach] = await Promise.all([
    db.query<{
      accounts_created: number;
      previous_accounts_created: number;
      completed_games: number;
      previous_completed_games: number;
      aborted_games: number;
    }>(
      `SELECT
         (SELECT count(*) FROM users WHERE ${COUNTED_USER}
            AND created_at >= $1 AND created_at < $2)::int AS accounts_created,
         (SELECT count(*) FROM users WHERE ${COUNTED_USER}
            AND created_at >= $3 AND created_at < $1)::int AS previous_accounts_created,
         (SELECT count(*) FROM games g
            WHERE ${COUNTED_GAME}
              AND g.ended_at >= $1 AND g.ended_at < $2)::int AS completed_games,
         (SELECT count(*) FROM games g
            WHERE ${COUNTED_GAME}
              AND g.ended_at >= $3 AND g.ended_at < $1)::int AS previous_completed_games,
         (SELECT count(*) FROM games g
            WHERE ${COUNTED_ABORTED}
              AND g.ended_at >= $1 AND g.ended_at < $2)::int AS aborted_games`,
      [periodStart, periodEnd, previousPeriodStart],
    ),
    db.query<{ mode: string; count: number }>(
      `SELECT g.mode, count(*)::int AS count
       FROM games g
       WHERE ((${COUNTED_GAME}) OR (g.status = 'completed' AND g.mode = 'eve'))
         AND g.ended_at >= $1 AND g.ended_at < $2
       GROUP BY g.mode ORDER BY g.mode`,
      [periodStart, periodEnd],
    ),
    db.query<{ variant: string; count: number; previous: number }>(
      `SELECT g.variant,
         count(*) FILTER (WHERE g.ended_at >= $1)::int AS count,
         count(*) FILTER (WHERE g.ended_at < $1)::int AS previous
       FROM games g
       WHERE ${COUNTED_GAME}
         AND g.ended_at >= $3 AND g.ended_at < $2
       GROUP BY g.variant ORDER BY count DESC, g.variant`,
      [periodStart, periodEnd, previousPeriodStart],
    ),
    collectPlayers(db, { periodStart, periodEnd, previousPeriodStart }),
    getWeeklyGuestSignIns({ now, weeks: 6 }, db),
    collectPlay(db, { periodStart, periodEnd, previousPeriodStart }),
    collectReach(db, { periodStart, periodEnd, previousPeriodStart }),
  ]);
  const row = counts.rows[0];
  return {
    accountsCreated: row?.accounts_created ?? 0,
    previousAccountsCreated: row?.previous_accounts_created ?? 0,
    completedGames: row?.completed_games ?? 0,
    previousCompletedGames: row?.previous_completed_games ?? 0,
    completedGamesByMode: Object.fromEntries(modes.rows.map((entry) => [entry.mode, entry.count])),
    completedGamesByVariant: variants.rows
      .filter((entry) => entry.count > 0)
      .map(({ variant, count }) => ({ variant, count })),
    previousCompletedGamesByVariant: variants.rows
      .filter((entry) => entry.previous > 0)
      .map(({ variant, previous }) => ({ variant, count: previous })),
    abortedGames: row?.aborted_games ?? 0,
    ...players,
    guestSignInConversion,
    play,
    reach,
  };
}

// Counted games by opponent, PvP by the clock's speed class, and how
// concentrated PvP is, this period and the one before (2026-12-13). Every
// count is a counted game (countedHumanGame), so the two modes add up to the
// headline; players are countedPlayerSeat, as in collectPlayers.
export async function collectPlay(
  db: Queryable,
  period: { periodStart: Date; periodEnd: Date; previousPeriodStart: Date },
): Promise<MistboardReadoutPlay> {
  const [modes, classes, concentration] = await Promise.all([
    db.query<{
      pvp: number;
      previous_pvp: number;
      pve: number;
      previous_pve: number;
    }>(
      `SELECT
         count(*) FILTER (WHERE g.mode = 'pvp' AND g.ended_at >= $1)::int AS pvp,
         count(*) FILTER (WHERE g.mode = 'pvp' AND g.ended_at < $1)::int AS previous_pvp,
         count(*) FILTER (WHERE g.mode = 'pve' AND g.ended_at >= $1)::int AS pve,
         count(*) FILTER (WHERE g.mode = 'pve' AND g.ended_at < $1)::int AS previous_pve
       FROM games g
       WHERE ${COUNTED_GAME} AND g.ended_at >= $3 AND g.ended_at < $2`,
      [period.periodStart, period.periodEnd, period.previousPeriodStart],
    ),
    db.query<{ time_class: string; count: number; previous: number }>(
      `SELECT ${GAME_TIME_CLASS} AS time_class,
         count(*) FILTER (WHERE g.ended_at >= $1)::int AS count,
         count(*) FILTER (WHERE g.ended_at < $1)::int AS previous
       FROM games g
       WHERE ${COUNTED_PVP} AND g.ended_at >= $3 AND g.ended_at < $2
       GROUP BY 1`,
      [period.periodStart, period.periodEnd, period.previousPeriodStart],
    ),
    db.query<{ pvp_players: number; previous_pvp_players: number; top5_games: number }>(
      `WITH seats AS (
         SELECT g.room_id, g.ended_at >= $1 AS current, p.subject_type, p.subject_id
         FROM games g
         JOIN game_participants p ON p.game_id = g.room_id
         WHERE ${COUNTED_PVP} AND ${COUNTED_SEAT}
           AND g.ended_at >= $3 AND g.ended_at < $2
       ), top5 AS (
         SELECT subject_type, subject_id
         FROM seats WHERE current
         GROUP BY subject_type, subject_id
         ORDER BY count(DISTINCT room_id) DESC, subject_type, subject_id
         LIMIT 5
       )
       SELECT
         (SELECT count(DISTINCT (subject_type, subject_id)) FROM seats WHERE current)::int
           AS pvp_players,
         (SELECT count(DISTINCT (subject_type, subject_id)) FROM seats WHERE NOT current)::int
           AS previous_pvp_players,
         (SELECT count(DISTINCT s.room_id) FROM seats s
            JOIN top5 t ON t.subject_type = s.subject_type AND t.subject_id = s.subject_id
            WHERE s.current)::int AS top5_games`,
      [period.periodStart, period.periodEnd, period.previousPeriodStart],
    ),
  ]);
  const mode = modes.rows[0];
  const byClass = new Map(classes.rows.map((entry) => [entry.time_class, entry]));
  const spread = concentration.rows[0];
  return {
    pvpGames: mode?.pvp ?? 0,
    previousPvpGames: mode?.previous_pvp ?? 0,
    pveGames: mode?.pve ?? 0,
    previousPveGames: mode?.previous_pve ?? 0,
    pvpByTimeClass: GAME_TIME_CLASSES.flatMap((timeClass) => {
      const entry = byClass.get(timeClass);
      return entry && (entry.count > 0 || entry.previous > 0)
        ? [{ timeClass, count: entry.count, previous: entry.previous }]
        : [];
    }),
    pvpPlayers: spread?.pvp_players ?? 0,
    previousPvpPlayers: spread?.previous_pvp_players ?? 0,
    pvpTop5Games: spread?.top5_games ?? 0,
  };
}

// How far play reaches past the regulars, this period and the one before
// (2026-12-14). Players are countedPlayerSeat identities (accounts and guest
// browsers) and games are counted games, as in collectPlayers. A new player is
// one whose first counted game ever ended inside the period, judged over the
// full history before periodEnd (the rule collectRetentionCohorts uses), so a
// returning player's first game of the week never makes them new. The return
// figure is a week-1 cohort: of the period before's new players, how many
// finished a counted game this period; the earlier pair is the same one week
// back. The games split counts each game once: with a new player seated, or
// with returning players only. The first-bot figures take each new player's
// first counted game and keep those against FIRST_BOT_ENGINE_ID, read from the
// bot seat's engine_id (its subject_id covers other variants too, and
// bot_level is recorded for Misty only). Only counts leave the query.
export async function collectReach(
  db: Queryable,
  period: { periodStart: Date; periodEnd: Date; previousPeriodStart: Date },
): Promise<MistboardReadoutReach> {
  const earlierPeriodStart = new Date(
    period.previousPeriodStart.getTime() -
      (period.periodStart.getTime() - period.previousPeriodStart.getTime()),
  );
  const result = await db.query<{
    games_without_top5: number;
    previous_games_without_top5: number;
    new_players: number;
    previous_new_players: number;
    new_players_returned: number;
    earlier_new_players: number;
    earlier_new_players_returned: number;
    new_player_games: number;
    previous_new_player_games: number;
    returning_only_games: number;
    previous_returning_only_games: number;
    first_bot_players: number;
    first_bot_not_timed_out: number;
    first_bot_won: number;
    previous_first_bot_players: number;
    previous_first_bot_not_timed_out: number;
    previous_first_bot_won: number;
  }>(
    `WITH seats AS (
       SELECT p.subject_type, p.subject_id, g.room_id, g.ended_at
       FROM game_participants p
       JOIN games g ON g.room_id = p.game_id
       WHERE ${COUNTED_SEAT} AND ${COUNTED_GAME} AND g.ended_at < $1
     ), firsts AS (
       SELECT subject_type, subject_id,
         CASE WHEN min(ended_at) >= $2 THEN 0 WHEN min(ended_at) >= $3 THEN 1 ELSE 2 END AS week
       FROM seats
       GROUP BY subject_type, subject_id
       HAVING min(ended_at) >= $4
     ), played AS (
       SELECT DISTINCT subject_type, subject_id,
         CASE WHEN ended_at >= $2 THEN 0 WHEN ended_at >= $3 THEN 1 ELSE 2 END AS week
       FROM seats
       WHERE ended_at >= $4
     ), recent_seats AS (
       SELECT subject_type, subject_id, room_id,
         CASE WHEN ended_at >= $2 THEN 0 ELSE 1 END AS week
       FROM seats
       WHERE ended_at >= $3
     ), top5 AS (
       SELECT week, subject_type, subject_id FROM (
         SELECT week, subject_type, subject_id,
           row_number() OVER (
             PARTITION BY week
             ORDER BY count(DISTINCT room_id) DESC, subject_type, subject_id
           ) AS rank
         FROM recent_seats
         GROUP BY week, subject_type, subject_id
       ) ranked
       WHERE rank <= 5
     ), week_games AS (
       SELECT g.room_id, CASE WHEN g.ended_at >= $2 THEN 0 ELSE 1 END AS week
       FROM games g
       WHERE ${COUNTED_GAME} AND g.ended_at >= $3 AND g.ended_at < $1
     ), spread_games AS (
       SELECT w.week FROM week_games w
       WHERE NOT EXISTS (
         SELECT 1 FROM recent_seats s
         JOIN top5 t USING (week, subject_type, subject_id)
         WHERE s.room_id = w.room_id AND s.week = w.week
       )
     ), player_games AS (
       SELECT s.week, s.room_id, bool_or(f.week IS NOT NULL) AS has_new
       FROM recent_seats s
       LEFT JOIN firsts f USING (week, subject_type, subject_id)
       GROUP BY s.week, s.room_id
     ), first_games AS (
       SELECT DISTINCT ON (s.subject_type, s.subject_id)
         s.week, s.subject_type, s.subject_id, s.room_id
       FROM recent_seats s
       JOIN firsts f USING (week, subject_type, subject_id)
       JOIN games g ON g.room_id = s.room_id
       ORDER BY s.subject_type, s.subject_id, g.ended_at, s.room_id
     ), first_bot AS (
       SELECT f.week,
         g.termination IS DISTINCT FROM 'timeout' AND NOT ${botFailedToMove('g')}
           AS not_timed_out,
         ${seatWonGame('p', 'g')} AS won
       FROM first_games f
       JOIN games g ON g.room_id = f.room_id
       JOIN game_participants p ON p.game_id = f.room_id
         AND p.subject_type = f.subject_type AND p.subject_id = f.subject_id
       WHERE g.mode = 'pve' AND g.variant = $5 AND EXISTS (
         SELECT 1 FROM game_participants b
         WHERE b.game_id = f.room_id AND ${botSeat('b')} AND b.engine_id = $6
       )
     )
     SELECT
       (SELECT count(*) FROM spread_games WHERE week = 0)::int AS games_without_top5,
       (SELECT count(*) FROM spread_games WHERE week = 1)::int AS previous_games_without_top5,
       (SELECT count(*) FROM firsts WHERE week = 0)::int AS new_players,
       (SELECT count(*) FROM firsts WHERE week = 1)::int AS previous_new_players,
       (SELECT count(*) FROM firsts f JOIN played p USING (subject_type, subject_id)
          WHERE f.week = 1 AND p.week = 0)::int AS new_players_returned,
       (SELECT count(*) FROM firsts WHERE week = 2)::int AS earlier_new_players,
       (SELECT count(*) FROM firsts f JOIN played p USING (subject_type, subject_id)
          WHERE f.week = 2 AND p.week = 1)::int AS earlier_new_players_returned,
       (SELECT count(*) FROM player_games WHERE week = 0 AND has_new)::int AS new_player_games,
       (SELECT count(*) FROM player_games WHERE week = 1 AND has_new)::int
         AS previous_new_player_games,
       (SELECT count(*) FROM player_games WHERE week = 0 AND NOT has_new)::int
         AS returning_only_games,
       (SELECT count(*) FROM player_games WHERE week = 1 AND NOT has_new)::int
         AS previous_returning_only_games,
       (SELECT count(*) FROM first_bot WHERE week = 0)::int AS first_bot_players,
       (SELECT count(*) FROM first_bot WHERE week = 0 AND not_timed_out)::int
         AS first_bot_not_timed_out,
       (SELECT count(*) FROM first_bot WHERE week = 0 AND not_timed_out AND won)::int
         AS first_bot_won,
       (SELECT count(*) FROM first_bot WHERE week = 1)::int AS previous_first_bot_players,
       (SELECT count(*) FROM first_bot WHERE week = 1 AND not_timed_out)::int
         AS previous_first_bot_not_timed_out,
       (SELECT count(*) FROM first_bot WHERE week = 1 AND not_timed_out AND won)::int
         AS previous_first_bot_won`,
    [
      period.periodEnd,
      period.periodStart,
      period.previousPeriodStart,
      earlierPeriodStart,
      XIANGQI_SPEC_ID,
      FIRST_BOT_ENGINE_ID,
    ],
  );
  const row = result.rows[0];
  return {
    gamesWithoutTopFive: row?.games_without_top5 ?? 0,
    previousGamesWithoutTopFive: row?.previous_games_without_top5 ?? 0,
    newPlayers: row?.new_players ?? 0,
    previousNewPlayers: row?.previous_new_players ?? 0,
    newPlayersReturned: row?.new_players_returned ?? 0,
    earlierNewPlayers: row?.earlier_new_players ?? 0,
    earlierNewPlayersReturned: row?.earlier_new_players_returned ?? 0,
    playerGames: {
      withNewPlayer: row?.new_player_games ?? 0,
      returningOnly: row?.returning_only_games ?? 0,
      previousWithNewPlayer: row?.previous_new_player_games ?? 0,
      previousReturningOnly: row?.previous_returning_only_games ?? 0,
    },
    firstBot: {
      current: {
        players: row?.first_bot_players ?? 0,
        notTimedOut: row?.first_bot_not_timed_out ?? 0,
        won: row?.first_bot_won ?? 0,
      },
      previous: {
        players: row?.previous_first_bot_players ?? 0,
        notTimedOut: row?.previous_first_bot_not_timed_out ?? 0,
        won: row?.previous_first_bot_won ?? 0,
      },
    },
  };
}

// Distinct people rather than distinct games. A week can double on one player
// grinding the bot, and the game count cannot tell that apart from a week that
// doubled because eight new people arrived.
//
// Counted players are distinct (subject_type, subject_id) seats: accounts,
// plus guest seats carrying a browser device id (migration 137, 2026-09-11).
// Guest seats before that date have subject_id NULL and are not people, so
// snapshots before it are accounts only; `signedInPlayers` is the account
// share. A person who plays both signed in and out on one browser counts
// twice, which is the known floor.
async function collectPlayers(
  db: Queryable,
  period: { periodStart: Date; periodEnd: Date; previousPeriodStart: Date },
): Promise<{
  humanPlayers: number;
  previousHumanPlayers: number;
  returningPlayers: number;
  previousReturningPlayers: number;
  signedInPlayers: number;
  activeAccounts28d: number;
  previousActiveAccounts28d: number;
  activeAccounts28dAtPreviousPeriodEnd: number;
  topPlayerGames: number;
}> {
  const result = await db.query<{
    human_players: number;
    previous_human_players: number;
    returning_players: number;
    previous_returning_players: number;
    signed_in_players: number;
    active_accounts_28d: number;
    previous_active_accounts_28d: number;
    active_accounts_28d_at_previous_period_end: number;
    top_player_games: number;
  }>(
    `WITH current_players AS (
       SELECT DISTINCT p.subject_type, p.subject_id
       FROM game_participants p
       JOIN games g ON g.room_id = p.game_id
       WHERE ${COUNTED_SEAT} AND ${COUNTED_GAME}
         AND g.ended_at >= $1 AND g.ended_at < $2
     ), previous_players AS (
       SELECT DISTINCT p.subject_type, p.subject_id
       FROM game_participants p
       JOIN games g ON g.room_id = p.game_id
       WHERE ${COUNTED_SEAT} AND ${COUNTED_GAME}
         AND g.ended_at >= $3 AND g.ended_at < $1
     )
     SELECT
       (SELECT count(*) FROM current_players)::int AS human_players,
       (SELECT count(*) FROM previous_players)::int AS previous_human_players,
       (SELECT count(*) FROM current_players WHERE subject_type = 'user')::int
         AS signed_in_players,
       (SELECT count(*) FROM current_players c WHERE EXISTS (
          SELECT 1 FROM game_participants p
          JOIN games g ON g.room_id = p.game_id
          WHERE p.subject_type = c.subject_type AND p.subject_id = c.subject_id
            AND ${COUNTED_GAME} AND g.ended_at < $1
        ))::int AS returning_players,
       (SELECT count(*) FROM previous_players c WHERE EXISTS (
          SELECT 1 FROM game_participants p
          JOIN games g ON g.room_id = p.game_id
          WHERE p.subject_type = c.subject_type AND p.subject_id = c.subject_id
            AND ${COUNTED_GAME} AND g.ended_at < $3
        ))::int AS previous_returning_players,
       (SELECT count(DISTINCT (p.subject_type, p.subject_id))
          FROM game_participants p
          JOIN games g ON g.room_id = p.game_id
          WHERE ${COUNTED_SEAT} AND ${COUNTED_GAME}
            AND g.ended_at >= $2::timestamptz - INTERVAL '28 days'
            AND g.ended_at < $2)::int AS active_accounts_28d,
       (SELECT count(DISTINCT (p.subject_type, p.subject_id))
          FROM game_participants p
          JOIN games g ON g.room_id = p.game_id
          WHERE ${COUNTED_SEAT} AND ${COUNTED_GAME}
            AND g.ended_at >= $2::timestamptz - INTERVAL '56 days'
            AND g.ended_at < $2::timestamptz - INTERVAL '28 days')::int
         AS previous_active_accounts_28d,
       (SELECT count(DISTINCT (p.subject_type, p.subject_id))
          FROM game_participants p
          JOIN games g ON g.room_id = p.game_id
          WHERE ${COUNTED_SEAT} AND ${COUNTED_GAME}
            AND g.ended_at >= $1::timestamptz - INTERVAL '28 days'
            AND g.ended_at < $1)::int AS active_accounts_28d_at_previous_period_end,
       COALESCE((SELECT count(*)::int
          FROM game_participants p
          JOIN games g ON g.room_id = p.game_id
          WHERE ${COUNTED_SEAT} AND ${COUNTED_GAME}
            AND g.ended_at >= $1 AND g.ended_at < $2
          GROUP BY p.subject_type, p.subject_id
          ORDER BY count(*) DESC
          LIMIT 1), 0) AS top_player_games`,
    [period.periodStart, period.periodEnd, period.previousPeriodStart],
  );
  const row = result.rows[0];
  return {
    humanPlayers: row?.human_players ?? 0,
    previousHumanPlayers: row?.previous_human_players ?? 0,
    returningPlayers: row?.returning_players ?? 0,
    previousReturningPlayers: row?.previous_returning_players ?? 0,
    signedInPlayers: row?.signed_in_players ?? 0,
    activeAccounts28d: row?.active_accounts_28d ?? 0,
    previousActiveAccounts28d: row?.previous_active_accounts_28d ?? 0,
    activeAccounts28dAtPreviousPeriodEnd: row?.active_accounts_28d_at_previous_period_end ?? 0,
    topPlayerGames: row?.top_player_games ?? 0,
  };
}

async function collectPuzzles(db: Queryable, now: Date) {
  const [aggregates, entries] = await Promise.all([
    listPuzzleQualityAggregates(db, XIANGQI_SPEC_ID),
    listXiangqiPuzzleEditorialCandidates(db, {
      runId: ELEPHANTCHESS_PILOT_RUN_ID,
      statuses: ['published'],
    }),
  ]);
  const signalsByCandidateId = new Map(
    entries.map((entry) => [entry.candidate.id, xiangqiEditorialCandidateSignals(entry)]),
  );
  return buildElephantChessPuzzleQualityReport({
    aggregates,
    pilotRunId: ELEPHANTCHESS_PILOT_RUN_ID,
    signalsByCandidateId,
    generatedAt: now.toISOString(),
  });
}

async function collectMining(db: Queryable): Promise<MistboardReadoutMining> {
  const [run, shards, candidates] = await Promise.all([
    getXiangqiPuzzleMiningRun(db, ELEPHANTCHESS_PILOT_RUN_ID),
    db.query<{
      status: string;
      count: number;
      remaining_games: number;
      stale_leases: number;
    }>(
      `SELECT status, count(*)::int AS count,
              COALESCE(sum(selection_end - next_selection_index), 0)::int AS remaining_games,
              count(*) FILTER (
                WHERE status = 'running' AND lease_expires_at <= now()
              )::int AS stale_leases
       FROM xiangqi_puzzle_mining_shards
       WHERE run_id = $1
       GROUP BY status ORDER BY status`,
      [ELEPHANTCHESS_PILOT_RUN_ID],
    ),
    db.query<{ status: string; count: number }>(
      `SELECT status, count(*)::int AS count
       FROM xiangqi_puzzle_mining_candidates
       WHERE run_id = $1
       GROUP BY status ORDER BY status`,
      [ELEPHANTCHESS_PILOT_RUN_ID],
    ),
  ]);
  return {
    runId: run.id,
    status: run.status,
    selectedGames: run.selectedGames,
    shards: Object.fromEntries(shards.rows.map((row) => [row.status, row.count])),
    remainingGames: shards.rows.reduce((sum, row) => sum + row.remaining_games, 0),
    candidates: Object.fromEntries(candidates.rows.map((row) => [row.status, row.count])),
    staleLeases: shards.rows.reduce((sum, row) => sum + row.stale_leases, 0),
  };
}

// Replays every stored broadcast board the way the board API does and counts
// the ones it would 500 on. Whole-corpus on purpose: a board breaks when its
// record is written, not when someone opens it, and the readout is the only
// scheduled reader.
const UNSERVABLE_BOARD_ID_CAP = 10;

async function collectBroadcasts(
  db: Queryable,
  untrackedEvents: MistboardReadoutBroadcasts['untrackedEvents'],
): Promise<MistboardReadoutBroadcasts> {
  const boards = await listAllXiangqiBroadcastBoardsOn(db);
  const unservable = await findUnservableXiangqiBroadcastBoards(boards);
  return {
    boards: boards.length,
    unservableBoards: unservable.length,
    unservableBoardIds: unservable.slice(0, UNSERVABLE_BOARD_ID_CAP).map((board) => board.id),
    ...(untrackedEvents === undefined ? {} : { untrackedEvents }),
  };
}

// dpxq's tour index against the tours we poll. An unreachable dpxq is null,
// not a collector failure: the stored-board sweep above must still report.
async function collectUntrackedDpxqEvents(
  db: Queryable,
  now: Date,
  fetchImpl: XiangqiBroadcastSourceFetch,
): Promise<MistboardReadoutBroadcasts['untrackedEvents']> {
  const [index, tours] = await Promise.all([
    fetchDpxqTourIndex({ fetchImpl, timeoutMs: 15_000 }),
    listXiangqiBroadcastTourSourcesOn(db),
  ]);
  if (!index.ok) return null;
  return planDpxqIndexSync({ rows: index.rows, tours, now: now.getTime() }).untracked.map(
    (row) => ({
      dpxqTour: row.tourId,
      name: row.name,
      startsOn: row.startsOn,
      endsOn: row.endsOn,
      section: row.section,
      hasGameList: row.hasGameList,
    }),
  );
}

// Counts and paths only; the bodies and reply addresses stay in the table,
// where `npm run feedback:inbox` reads them.
const FEEDBACK_RECENT_PATHS = 5;

async function collectFeedback(db: Queryable): Promise<MistboardReadoutFeedback> {
  const [counts, recent] = await Promise.all([
    db.query<{ received: number }>(`SELECT count(*)::int AS received FROM feedback_submissions`),
    db.query<{ path: string | null }>(
      `SELECT path FROM feedback_submissions ORDER BY created_at DESC, id LIMIT $1`,
      [FEEDBACK_RECENT_PATHS],
    ),
  ]);
  return {
    received: counts.rows[0]?.received ?? 0,
    recentPaths: recent.rows.map((row) => row.path),
  };
}

// Drains that ended in the last week, from their one summary row each
// (server-drain.ts writes it at shutdown, cancel or lapse).
const DEPLOY_WINDOW_DAYS = 7;

export async function collectDeploys(db: Queryable, now: Date): Promise<MistboardReadoutDeploys> {
  const since = new Date(now.getTime() - DEPLOY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const { rows } = await db.query<{
    payload: Record<string, unknown>;
    build_revision: string | null;
  }>(
    `SELECT payload, build_revision
     FROM room_lifecycle_audit
     WHERE kind = 'drain_summary' AND occurred_at >= $1 AND occurred_at <= $2
     ORDER BY occurred_at ASC, id ASC`,
    [since, now],
  );
  const drains = rows.flatMap((row) => {
    const drain = deployDrainFromSummary(row.payload ?? {}, row.build_revision);
    return drain ? [drain] : [];
  });
  return {
    windowDays: DEPLOY_WINDOW_DAYS,
    drains: drains.length,
    disruptive: drains.filter(isDisruptiveDrain),
  };
}

// Per-variant bot timing over the report window (#1065). Games are counted PvE
// games (countedHumanGame, so no bot-vs-bot, imported or stats-excluded rows)
// with a bot seat. Replies are their live-engine-decision artifacts, written at
// game end, in games on a live clock: a correspondence reply has days, and its
// compute would only blur the live percentile. A reply is the wall time the
// engine took (think_time_ms, every attempt) plus the pacing wait added before
// the move went out (pace_wait_ms, absent on unpaced variants and on decisions
// from before #1061). Nearest-rank p95 (percentile_disc), so the figure is a
// reply that happened.
export async function collectBotTiming(
  db: Queryable,
  now: Date,
): Promise<MistboardReadoutBotTiming> {
  const { periodStart, periodEnd } = readoutPeriods(now);
  const [games, replies] = await Promise.all([
    db.query<{ variant: string; bot_games: number; time_losses: number; room_ids: string[] }>(
      `SELECT g.variant,
              count(*)::int AS bot_games,
              count(*) FILTER (WHERE ${botLostOnTime('g')})::int AS time_losses,
              COALESCE(
                array_agg(g.room_id ORDER BY g.ended_at DESC, g.room_id DESC)
                  FILTER (WHERE ${botLostOnTime('g')}),
                '{}'
              ) AS room_ids
       FROM games g
       WHERE ${COUNTED_GAME} AND g.mode = 'pve'
         AND g.ended_at >= $1 AND g.ended_at < $2
         AND EXISTS (
           SELECT 1 FROM game_participants bp
           WHERE bp.game_id = g.room_id AND ${botSeat('bp')}
         )
       GROUP BY g.variant
       ORDER BY g.variant`,
      [periodStart, periodEnd],
    ),
    db.query<{ variant: string; replies: number; p95_ms: number | null; paced: number }>(
      `SELECT g.variant,
              count(*)::int AS replies,
              round(percentile_disc(0.95) WITHIN GROUP (ORDER BY r.reply_ms))::int AS p95_ms,
              count(*) FILTER (WHERE r.wait_ms > 0)::int AS paced
       FROM games g
       JOIN game_debug_artifacts a
         ON a.game_id = g.room_id AND a.artifact_type = $3
       CROSS JOIN LATERAL (
         SELECT
           CASE WHEN jsonb_typeof(a.payload->'pace_wait_ms') = 'number'
             THEN (a.payload->>'pace_wait_ms')::numeric ELSE 0 END AS wait_ms
       ) w
       CROSS JOIN LATERAL (
         SELECT (a.payload->>'think_time_ms')::numeric + w.wait_ms AS reply_ms, w.wait_ms
       ) r
       WHERE ${COUNTED_GAME} AND g.mode = 'pve'
         AND g.ended_at >= $1 AND g.ended_at < $2
         AND ${liveClockGame('g')}
         AND jsonb_typeof(a.payload->'think_time_ms') = 'number'
       GROUP BY g.variant
       ORDER BY g.variant`,
      [periodStart, periodEnd, LIVE_ENGINE_DECISION_ARTIFACT_TYPE],
    ),
  ]);
  const byVariant = new Map<string, MistboardReadoutBotTiming['variants'][number]>();
  const entry = (variant: string) => {
    let value = byVariant.get(variant);
    if (!value) {
      value = {
        variant,
        botGames: 0,
        timeLosses: 0,
        timeLossRoomIds: [],
        replies: 0,
        p95ReplyMs: null,
        pacedReplies: 0,
      };
      byVariant.set(variant, value);
    }
    return value;
  };
  for (const row of games.rows) {
    const value = entry(row.variant);
    value.botGames = row.bot_games;
    value.timeLosses = row.time_losses;
    // Keep the newest past the cap, so a new loss is always listed (and so
    // always reported); the ones cut were reported by earlier readouts.
    value.timeLossRoomIds = row.room_ids.slice(0, BOT_TIME_LOSS_ROOM_ID_CAP).reverse();
  }
  for (const row of replies.rows) {
    const value = entry(row.variant);
    value.replies = row.replies;
    value.p95ReplyMs = row.p95_ms;
    value.pacedReplies = row.paced;
  }
  return {
    variants: [...byVariant.values()].sort((a, b) => a.variant.localeCompare(b.variant)),
    katagoJungle: await collectKatagoJungle(db, periodStart, periodEnd),
    engineFailures: await collectBotEngineFailures(db, periodStart, periodEnd),
  };
}

// The shared KataGo jungle process over the window (jungle-katago-monitor.ts).
// A KataGo game is a counted PvE jungle game with a decision from the KataGo
// engine, or with the KataGo bot seated (a game it flagged on its first move
// has no decision). The move figures read the `katago` block, live clocks only;
// failures count on any clock.
async function collectKatagoJungle(
  db: Queryable,
  periodStart: Date,
  periodEnd: Date,
): Promise<MistboardReadoutKatagoJungle> {
  const katagoDecision = (g: string, a: string) =>
    `${a}.game_id = ${g}.room_id AND ${a}.artifact_type = $3
       AND ${a}.payload->>'engine_id' = $4`;
  const window = `${COUNTED_GAME} AND g.mode = 'pve' AND g.variant = 'jungle'
         AND g.ended_at >= $1 AND g.ended_at < $2`;
  const params = [
    periodStart,
    periodEnd,
    LIVE_ENGINE_DECISION_ARTIFACT_TYPE,
    KATAGO_JUNGLE_ENGINE_ID,
  ];
  const [moves, rooms] = await Promise.all([
    db.query<{
      moves: number;
      slow: number;
      p95_ms: number | null;
      max_ms: number | null;
      cold: number;
      restarts: number;
      retried: number;
    }>(
      `SELECT count(*)::int AS moves,
              count(*) FILTER (WHERE m.wait_ms > $5)::int AS slow,
              round(percentile_disc(0.95) WITHIN GROUP (ORDER BY m.wait_ms))::int AS p95_ms,
              round(max(m.wait_ms))::int AS max_ms,
              count(*) FILTER (WHERE a.payload->'katago'->>'process' = 'cold')::int AS cold,
              count(*) FILTER (WHERE a.payload->'katago'->>'restart' = 'true')::int AS restarts,
              count(*) FILTER (WHERE a.payload->'katago'->>'retried' = 'true')::int AS retried
       FROM games g
       JOIN game_debug_artifacts a ON ${katagoDecision('g', 'a')}
       CROSS JOIN LATERAL (
         SELECT (a.payload->'katago'->>'queue_wait_ms')::numeric AS wait_ms
       ) m
       WHERE ${window}
         AND ${liveClockGame('g')}
         AND jsonb_typeof(a.payload->'katago'->'queue_wait_ms') = 'number'`,
      [...params, KATAGO_SLOW_QUEUE_WAIT_MS],
    ),
    db.query<{ room_id: string; queue_timeout: boolean; engine_resign: boolean; flagged: boolean }>(
      `SELECT g.room_id,
              EXISTS (
                SELECT 1 FROM game_debug_artifacts q
                WHERE ${katagoDecision('g', 'q')}
                  AND (q.payload->'katago'->>'queue_timeouts')::numeric > 0
              ) AS queue_timeout,
              EXISTS (
                SELECT 1 FROM game_debug_artifacts f
                WHERE ${katagoDecision('g', 'f')}
                  AND f.payload->>'failed_closed' = 'true'
              ) AS engine_resign,
              ${botLostOnTime('g')} AS flagged
       FROM games g
       WHERE ${window}
         AND (
           EXISTS (SELECT 1 FROM game_debug_artifacts k WHERE ${katagoDecision('g', 'k')})
           OR EXISTS (
             SELECT 1 FROM game_participants kp
             WHERE kp.game_id = g.room_id AND kp.subject_type = 'bot' AND kp.subject_id = 'katago'
           )
         )
       ORDER BY g.ended_at DESC, g.room_id DESC`,
      params,
    ),
  ]);
  const row = moves.rows[0];
  // Newest first from the query; keep the newest past the cap, oldest first,
  // as collectBotTiming does, so a new failure is always listed.
  const ids = (pick: (room: (typeof rooms.rows)[number]) => boolean) =>
    rooms.rows
      .filter(pick)
      .map((room) => room.room_id)
      .slice(0, BOT_TIME_LOSS_ROOM_ID_CAP)
      .reverse();
  return {
    moves: row?.moves ?? 0,
    slowWaitMoves: row?.slow ?? 0,
    p95QueueWaitMs: row?.p95_ms ?? null,
    maxQueueWaitMs: row?.max_ms ?? null,
    coldStarts: row?.cold ?? 0,
    restarts: row?.restarts ?? 0,
    retriedMoves: row?.retried ?? 0,
    queueTimeoutRoomIds: ids((room) => room.queue_timeout),
    engineResignRoomIds: ids((room) => room.engine_resign),
    timeLossRoomIds: ids((room) => room.flagged),
  };
}

// Games a first-party bot ended because its engine gave no usable move, per
// variant, over the window. Three durable marks, one per way the bots fail:
// a `live-engine-decision` with failed_closed true (the resigning bots, queued
// before the resignation and flushed at game end), termination
// 'engine-failure' (the forfeiting bots, engine-failure-abort.ts: Gomoku,
// Fog Xiangqi, the chess-stack fog bots; lost since 2027-01-01, voided before),
// and an abort whose reason is 'engine-unavailable' (Duck Xiangqi's opening
// abort, on the row its game start wrote). A game counts as aborted when its row
// says so, else as one the bot lost (resignedRoomIds, by either mark). The
// population is pveBotGameEnded, not COUNTED_GAME: an engine that fails on its
// first move leaves a game neither side finished. Lists are the newest
// BOT_TIME_LOSS_ROOM_ID_CAP per variant and outcome, oldest first.
async function collectBotEngineFailures(
  db: Queryable,
  periodStart: Date,
  periodEnd: Date,
): Promise<MistboardReadoutBotEngineFailures[]> {
  const { rows } = await db.query<{ variant: string; room_id: string; aborted: boolean }>(
    `SELECT g.variant, g.room_id, g.status = 'aborted' AS aborted
     FROM games g
     WHERE ${pveBotGameEnded('g')}
       AND g.ended_at >= $1 AND g.ended_at < $2
       AND (
         g.termination = 'engine-failure'
         OR (g.status = 'aborted' AND g.aborted_reason = 'engine-unavailable')
         OR EXISTS (
           SELECT 1 FROM game_debug_artifacts f
           WHERE f.game_id = g.room_id AND f.artifact_type = $3
             AND f.payload->>'failed_closed' = 'true'
         )
       )
     ORDER BY g.ended_at DESC, g.room_id DESC`,
    [periodStart, periodEnd, LIVE_ENGINE_DECISION_ARTIFACT_TYPE],
  );
  const byVariant = new Map<string, MistboardReadoutBotEngineFailures>();
  for (const row of rows) {
    let entry = byVariant.get(row.variant);
    if (!entry) {
      entry = { variant: row.variant, resignedRoomIds: [], abortedRoomIds: [] };
      byVariant.set(row.variant, entry);
    }
    const list = row.aborted ? entry.abortedRoomIds : entry.resignedRoomIds;
    if (list.length < BOT_TIME_LOSS_ROOM_ID_CAP) list.push(row.room_id);
  }
  return [...byVariant.values()]
    .map((entry) => ({
      variant: entry.variant,
      resignedRoomIds: entry.resignedRoomIds.reverse(),
      abortedRoomIds: entry.abortedRoomIds.reverse(),
    }))
    .sort((a, b) => a.variant.localeCompare(b.variant));
}

// Tasks are the ones queued or running now plus the ones that finished inside
// the period, capped at its end so a late or backfilled weekly reports its own
// week. Waiting tasks and stale ratings are the live state; a backfill leaves
// them out (there is no record of what was waiting last Monday).
//
// The worker is an hourly job, so a missing heartbeat says nothing. A task counts
// as unclaimed when it has waited UNCLAIMED_TASK_HOURS and nothing at or ahead of
// its place in line (claimNextEngineGameTask's order) was started in that time. So
// a long batch that is being worked through is quiet, while a game the worker
// keeps passing over (its engine binary is missing) still counts.
export async function collectEngines(
  db: Queryable,
  at: { asOf: Date; now: Date; backfill?: boolean },
): Promise<MistboardReadoutEngines> {
  const { periodStart, periodEnd } = readoutPeriods(at.asOf);
  const backfill = at.backfill === true;
  const [tasks, unclaimed, staleRatings] = await Promise.all([
    db.query<{ status: string; count: number }>(
      `SELECT status, count(*)::int AS count
       FROM engine_game_tasks
       WHERE (NOT $3::boolean AND status IN ('queued', 'running'))
          OR (finished_at >= $1 AND finished_at < $2)
       GROUP BY status ORDER BY status`,
      [periodStart, periodEnd, backfill],
    ),
    backfill
      ? Promise.resolve({ rows: [{ count: 0 }] })
      : db.query<{ count: number }>(
          `SELECT count(*)::int AS count
       FROM engine_game_tasks waiting
       WHERE waiting.status = 'queued'
         AND waiting.scheduled_at < $1::timestamptz - $2::int * interval '1 hour'
         AND NOT EXISTS (
           SELECT 1
           FROM engine_game_tasks ahead
           WHERE ahead.started_at >= $1::timestamptz - $2::int * interval '1 hour'
             AND (ahead.priority > waiting.priority
               OR (ahead.priority = waiting.priority
                 AND ahead.scheduled_at <= waiting.scheduled_at))
         )`,
          [at.now, UNCLAIMED_TASK_HOURS],
        ),
    backfill
      ? Promise.resolve([])
      : collectStaleBotRatings(db).catch((error) => {
          console.warn(`[readout] stale bot ratings skipped: ${errorText(error)}`);
          return [];
        }),
  ]);
  const taskMap = Object.fromEntries(tasks.rows.map((row) => [row.status, row.count]));
  return {
    tasks: taskMap,
    failedTasks: taskMap.failed ?? 0,
    unclaimedTasks: unclaimed.rows[0]?.count ?? 0,
    staleRatings,
  };
}

function settledValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === 'fulfilled' ? result.value : null;
}

// Reads accept every supported schema version, not just the current one. The
// previous report is the comparison baseline for every transition rule, so
// rejecting the version written yesterday would break the readout for a day
// after each schema bump and silently re-fire every crossing.
function parseStoredReadout(value: unknown): MistboardReadoutV1 {
  if (!value || typeof value !== 'object') throw new Error('stored readout payload is invalid');
  const payload = value as Partial<MistboardReadoutV1> & { schemaVersion?: number };
  const version = payload.schemaVersion;
  if (
    payload.kind !== 'mistboard-readout' ||
    typeof version !== 'number' ||
    !(SUPPORTED_MISTBOARD_READOUT_SCHEMA_VERSIONS as readonly number[]).includes(version) ||
    typeof payload.snapshotId !== 'string' ||
    typeof payload.decisionFingerprint !== 'string'
  ) {
    throw new Error('stored readout payload has an unsupported schema');
  }
  // Keep the stored version: a v1 payload really does lack the player counts,
  // and rewriting the version would hide that from every reader. Only the two
  // additions that every consumer touches get a default.
  return {
    ...payload,
    trend: payload.trend ?? [],
    alertKey: payload.alertKey ?? '',
  } as MistboardReadoutV1;
}
