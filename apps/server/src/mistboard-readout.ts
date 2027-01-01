import { createHash } from 'node:crypto';
import {
  type StaleBotRating,
  staleBotRatingKey,
  staleBotRatingLabel,
} from './bot-rating-provenance.js';
import { type HeldBotRating, heldBotRatingKey } from './bot-rating-refresh.js';
import { CONTENT_CAVEATS, type ContentReadout, contentSummary } from './content-readout.js';
import type { ElephantChessPuzzleQualityReport } from './elephantchess-puzzle-quality-report.js';
import {
  KATAGO_MIN_MOVES_FOR_RATE,
  KATAGO_P95_QUEUE_WAIT_MS,
  KATAGO_SLOW_QUEUE_WAIT_MS,
  KATAGO_SLOW_QUEUE_WAIT_SHARE,
} from './jungle-katago-monitor.js';
import type { LoginEmailDeliveryMetrics } from './persistence-email-delivery.js';
import type { GuestSignInWeek } from './persistence-sessions.js';
import {
  type MilestoneTotals,
  milestoneActions,
  milestoneTotalsSeen,
  type ReadoutMilestones,
} from './readout-milestones.js';
import type { XiangqiFsfEngineId } from './xiangqi-fsf-engine.js';

export const MISTBOARD_READOUT_SCHEMA_VERSION = 2 as const;
// v1 snapshots are still the comparison baseline the day after a deploy, so
// reads accept them and fill the fields they predate.
export const SUPPORTED_MISTBOARD_READOUT_SCHEMA_VERSIONS = [1, 2] as const;
export const ELEPHANTCHESS_PILOT_RUN_ID = 'xqpmr_dae53626bf845f80a72aa671';
export const ELEPHANTCHESS_QUALITY_ISSUE = 156;

// Week-over-week swings are Poisson noise at low volume, so the drop rule needs
// a floor before it can call a halving a signal. The surge rule needs both a
// ratio and an absolute step so 2 games to 5 stays quiet.
const PRODUCT_DROP_FLOOR = 15;
const PRODUCT_SURGE_FLOOR = 3;
const PRODUCT_SURGE_ABSOLUTE_STEP = 15;
// Share of the period's terminal games (completed + aborted) that ended
// without a result, above which the readout says so. Judged on the crossing:
// the share is a level that a bad week sets and a normal week clears.
const PRODUCT_ABORT_SHARE_CEILING = 0.4;
// Aborts below this many terminal games are noise, not a share.
const PRODUCT_ABORT_SHARE_FLOOR = 30;
// Engine task failures are a windowed rate (they age out of the period), so
// unlike the latching counters below they can be judged on level.
const ENGINE_FAILED_TASK_FLOOR = 5;
// The worker runs hourly: three missed runs is a stopped queue, not a wait.
export const UNCLAIMED_TASK_HOURS = 3;

export type MistboardReadoutTrigger = 'daily' | 'weekly' | 'manual';
export type MistboardReadoutVerdict = 'healthy' | 'watch' | 'action' | 'blocked' | 'unknown';
export type MistboardReadoutActionSeverity = 'watch' | 'action' | 'blocked';

export type MistboardReadoutAction = {
  code: string;
  severity: MistboardReadoutActionSeverity;
  dedupeKey: string;
  ownerIssue: number | null;
  text: string;
};

export type MistboardReadoutProduct = {
  guestSignInConversion?: GuestSignInWeek[];
  accountsCreated: number;
  previousAccountsCreated: number;
  completedGames: number;
  previousCompletedGames: number;
  completedGamesByMode: Record<string, number>;
  completedGamesByVariant: Array<{ variant: string; count: number }>;
  // The same split for the week before, counted live in the same query (added
  // 2026-12-29), so a stored snapshot that drifted by a game cannot blank the
  // comparison. A variant with no games that week is left out. Optional so
  // older snapshots parse.
  previousCompletedGamesByVariant?: Array<{ variant: string; count: number }>;
  // Games that reached a terminal row without a result (an opening the engine
  // never answered, guest abort). Demand that the completed count cannot see.
  abortedGames: number;
  // Distinct counted players (accounts, plus guest browsers since migration
  // 137) that finished a game in the period. Unlike PostHog this sees
  // visitors who send Do Not Track.
  humanPlayers: number;
  previousHumanPlayers: number;
  // Of humanPlayers, how many had finished a game before this period started.
  returningPlayers: number;
  // The same count for the week before: of previousHumanPlayers, how many had
  // finished a game before that week. Optional so older snapshots parse.
  previousReturningPlayers?: number;
  // The account share of humanPlayers.
  signedInPlayers: number;
  // Distinct counted players in the 28 days ending at periodEnd, and in the
  // 28 days before that. The rolling figure on /metrics, sampled once per
  // readout. Named for what it counted when added (2026-09-11, accounts only;
  // guest browsers joined the same day); optional so older snapshots parse.
  activeAccounts28d?: number;
  previousActiveAccounts28d?: number;
  // The same 28-day count ending one week earlier, at periodStart: what last
  // week's check would read today (added 2026-12-29). Optional so older
  // snapshots parse.
  activeAccounts28dAtPreviousPeriodEnd?: number;
  // Games the busiest counted player finished this period. A week can double
  // on one person grinding the bot, and the surge rule reads this so it does
  // not send anyone looking for a channel that is one player. Optional so
  // older snapshots parse.
  topPlayerGames?: number;
  // Counted games by opponent for this period and the one before (added
  // 2026-12-13; completedGamesByMode carries this period only). Optional so
  // older snapshots parse.
  play?: MistboardReadoutPlay;
  // How far play reaches past the regulars (added 2026-12-14). Optional so
  // older snapshots parse; absent, nothing renders.
  reach?: MistboardReadoutReach;
};

// Counted games and countedPlayerSeat players over UTC Monday weeks, this
// period and the one before (collectReach in persistence-mistboard-readout.ts).
export type MistboardReadoutReach = {
  // Counted games with no counted seat held by one of the period's five
  // players with the most counted games (ties broken by id); the previous
  // figure uses that period's own top five.
  gamesWithoutTopFive: number;
  previousGamesWithoutTopFive: number;
  // Players whose first counted game ever ended inside the period.
  newPlayers: number;
  previousNewPlayers: number;
  // Of previousNewPlayers, how many finished a counted game this period.
  newPlayersReturned: number;
  // The same pair one week earlier: the new players of the period before
  // previousPeriodStart, and how many of them played in the previous period.
  earlierNewPlayers: number;
  earlierNewPlayersReturned: number;
  // The week's counted games by who played: at least one new player seated, or
  // counted players who are all returning (added 2026-12-29). Every game with a
  // counted player is in exactly one of the two, so together they are the
  // headline count. "New" is judged within each week, as newPlayers is.
  // Optional so older snapshots parse.
  playerGames?: {
    withNewPlayer: number;
    returningOnly: number;
    previousWithNewPlayer: number;
    previousReturningOnly: number;
  };
  // New players whose first counted game was against the default first bot
  // (FIRST_BOT_ENGINE_ID), this week and the week before (added 2026-12-29).
  // Optional so older snapshots parse.
  firstBot?: { current: MistboardReadoutFirstBot; previous: MistboardReadoutFirstBot };
};

export type MistboardReadoutFirstBot = {
  players: number;
  // Of players, those whose game ended other than on the clock or by the bot
  // failing to move, and of those, the ones who won. A draw is not a win.
  notTimedOut: number;
  won: number;
};

// The bot a new player meets first: Fairy-Stockfish xiangqi level 2, retuned
// 2026-12-23 (#1434) to a target band for a newcomer's first game.
export const FIRST_BOT_ENGINE_ID = 'fairy-stockfish-xiangqi-level-2' satisfies XiangqiFsfEngineId;

// People-vs-people play, split by the clock's speed class (gameTimeClass in
// persistence-counted-games.ts), and how concentrated it is: a week of PvP can
// be a handful of browsers playing each other, which the raw count hides.
export type MistboardReadoutPlay = {
  pvpGames: number;
  previousPvpGames: number;
  pveGames: number;
  previousPveGames: number;
  // Fastest first; a class with no games in either period is left out.
  pvpByTimeClass: Array<{ timeClass: string; count: number; previous: number }>;
  // Distinct counted players (countedPlayerSeat) with a seat in a counted PvP
  // game this period, and the period before.
  pvpPlayers: number;
  previousPvpPlayers: number;
  // PvP games this period with at least one seat held by one of the five
  // counted players with the most PvP games (ties broken by id, so stable).
  pvpTop5Games: number;
};

// One Monday-to-Monday UTC week, oldest first, so a weekly readout carries a
// trend instead of a two-point delta. Since 2026-12-02 the points are counted
// live from games (collectWeeklyTrend), so a week with no stored snapshot still
// appears, and the last point is the report's own week when it is a weekly.
// Older snapshots carry prior weekly snapshots only, without the report's own
// week. Fields are nullable because v1 snapshots did not record a player count.
export type MistboardReadoutTrendPoint = {
  periodEnd: string;
  completedGames: number | null;
  humanPlayers: number | null;
  activeAccounts28d?: number | null;
};

// The reach figures in plain words, shared by the markdown report and the
// email summary.
export function renderReachLines(reach: MistboardReadoutReach): string[] {
  const count = (value: number) => value.toLocaleString('en-US');
  const share = (returned: number, cohort: number) =>
    `${count(returned)} of ${count(cohort)}${cohort > 0 ? ` (${Math.round((returned / cohort) * 100)}%)` : ''}`;
  const games = reach.playerGames;
  const bot = reach.firstBot;
  return [
    `Games without the five busiest players: ${count(reach.gamesWithoutTopFive)} (was ${count(reach.previousGamesWithoutTopFive)})`,
    `New players: ${count(reach.newPlayers)} (was ${count(reach.previousNewPlayers)})`,
    ...(games
      ? [
          `Games with a new player: ${count(games.withNewPlayer)} (was ${count(games.previousWithNewPlayer)}); ` +
            `returning players only: ${count(games.returningOnly)} (was ${count(games.previousReturningOnly)})`,
        ]
      : []),
    `New players who came back the next week: ${share(reach.newPlayersReturned, reach.previousNewPlayers)}; ` +
      `the week before ${share(reach.earlierNewPlayersReturned, reach.earlierNewPlayers)}`,
    ...(bot
      ? [
          `First game against Fairy-Stockfish level 2: ${count(bot.current.players)} new players (was ${count(bot.previous.players)}); ` +
            `won ${share(bot.current.won, bot.current.notTimedOut)}, timeouts left out; ` +
            `the week before ${share(bot.previous.won, bot.previous.notTimedOut)}; target 50 to 70%`,
        ]
      : []),
  ];
}

// Exact preceding weekly snapshot, never the most recent daily report. The
// latter is an alert baseline and usually overlaps six days of this week.
export type MistboardReadoutComparison = {
  periodStart: string;
  periodEnd: string;
  content?: ContentReadout;
  product: MistboardReadoutProduct | null;
  broadcastBoards: number | null;
  engineFailedTasks: number | null;
  actionKeys: string[];
};

export type MistboardReadoutMining = {
  runId: string;
  status: string;
  selectedGames: number;
  shards: Record<string, number>;
  remainingGames: number;
  candidates: Record<string, number>;
  staleLeases: number;
};

export type MistboardReadoutEngines = {
  tasks: Record<string, number>;
  failedTasks: number;
  // Tasks the worker should have taken by now. Absent on old reports, which
  // counted worker heartbeats instead.
  unclaimedTasks?: number;
  // Absent on old reports. Each row is the latest published variant/time-class snapshot.
  staleRatings?: StaleBotRating[];
  heldRatings?: HeldBotRating[];
};

// Whether every stored broadcast board would answer the board API. Ingestion
// and serving replay the rows through different code, and on 2026-09-20 52 of
// 376 boards had 500ed for a week with nothing counting them: the only
// broadcast signal was source-sync health, which was green because the rows
// had ingested fine. Optional so snapshots that predate it still parse.
export type MistboardReadoutBroadcasts = {
  boards: number;
  unservableBoards: number;
  // A handful of ids so the comment says which rows, capped so the snapshot
  // stays small when a whole tour breaks.
  unservableBoardIds: string[];
  // Top events dpxq's tour index lists that no tour of ours polls: live,
  // upcoming, or just finished with records up. Null when the index could not
  // be read; absent on snapshots from before 2026-09-23, when the 2026 women's
  // league was found live on dpxq while our calendar said it had no edition.
  untrackedEvents?: MistboardReadoutUntrackedEvent[] | null;
};

export type MistboardReadoutUntrackedEvent = {
  dpxqTour: string;
  name: string;
  startsOn: string;
  endsOn: string;
  section: 'live' | 'upcoming' | 'ended';
  hasGameList: boolean;
};

export type MistboardReadoutMissingEngine = { variant: string; binary: string };

// /contact submissions (feedback_submissions). Counts and page paths only: the
// readout reaches a public issue, so a message body or a reply address never
// enters it. Optional so snapshots from before 2026-10-06 still parse.
export type MistboardReadoutFeedback = {
  // Every submission ever stored: only grows, so the day-over-day difference
  // is what arrived since the last readout.
  received: number;
  // Paths of the newest few submissions, newest first, as the client sent
  // them. The action text filters them to plain page paths.
  recentPaths: Array<string | null>;
};

// Deploy drains, from the 'drain_summary' audit rows (server-drain.ts). A drain
// refuses new games until the release commits its restart, so a long one is
// players turned away (Brian, 2026-10-16: deploys must not stop people starting
// games for 10 to 15 minutes). Optional so older snapshots still parse.
export type MistboardReadoutDeployDrain = {
  activatedAt: number;
  endedAt: number;
  outcome: string;
  committed: boolean;
  // How long new games were refused: up to the commit, or the whole drain when
  // it never committed (cancelled or lapsed while still pending).
  heldMs: number;
  refusedCreates: number;
  // Distinct clients behind refusedCreates: one client retrying through the
  // 503 (#478) is many requests. Absent on drains summarized before 2026-12-13.
  refusedClients?: number;
  buildRevision: string | null;
};

export type MistboardReadoutDeploys = {
  // Drains that ended in the collector's window.
  windowDays: number;
  drains: number;
  // The ones that held creates past DEPLOY_HELD_CREATES_MS or refused any,
  // oldest first.
  disruptive: MistboardReadoutDeployDrain[];
};

// Bot reply timing per variant over the report window (#1061, #1065): counted
// PvE games only, so bot-vs-bot, imported and stats-excluded games stay out.
// A bot losing on time is expected never to happen once replies are paced, so
// any loss is an action item; the p95 reply is compute plus the pacing wait
// (`think_time_ms + pace_wait_ms` on each live-engine-decision artifact), over
// replies in games on a live clock. Optional so older snapshots still parse.
export type MistboardReadoutBotTimingVariant = {
  variant: string;
  // Counted PvE games with an engine seat that ended in the window.
  botGames: number;
  // Of those, games a bot seat ended by running out of time.
  timeLosses: number;
  // Their room ids, oldest first: the newest BOT_TIME_LOSS_ROOM_ID_CAP of
  // them, so a new loss is never the one cut. They are the identity the action
  // rule dedupes on.
  timeLossRoomIds: string[];
  // Recorded bot replies (one live-engine-decision artifact each). Decisions
  // are written at game end, so this covers finished games only.
  replies: number;
  // Nearest-rank 95th percentile of compute plus wait, in ms; null without
  // replies.
  p95ReplyMs: number | null;
  // Replies the pacing held back for any time (pace_wait_ms > 0).
  pacedReplies: number;
};

export type MistboardReadoutBotTiming = {
  variants: MistboardReadoutBotTimingVariant[];
  // The KataGo jungle seat's shared process; absent on older snapshots.
  katagoJungle?: MistboardReadoutKatagoJungle;
  // Games any first-party bot ended because its engine gave no usable move,
  // one entry per variant with any; absent on older snapshots.
  engineFailures?: MistboardReadoutBotEngineFailures[];
};

// A variant's games over the window that its bot resigned or aborted because
// the engine gave no usable move (persistence-mistboard-readout.ts,
// collectBotEngineFailures). Room ids only: the newest
// BOT_TIME_LOSS_ROOM_ID_CAP of each list, oldest first, as above.
export type MistboardReadoutBotEngineFailures = {
  variant: string;
  // The game finished and the bot lost it: it resigned, or forfeited
  // (termination engine-failure, engine-failure-abort.ts).
  resignedRoomIds: string[];
  // The game was voided: the server aborted it (an opening the engine never
  // answered, or any engine forfeit from before 2027-01-01).
  abortedRoomIds: string[];
};

// The one KataGo process every jungle game against the KataGo seat shares
// (jungle-katago-monitor.ts), over the report window: counted PvE games only,
// as above. The move figures read the `katago` block on its live-engine-decision
// artifacts in games on a live clock; the room ids are failures in any of
// those games, each list the newest BOT_TIME_LOSS_ROOM_ID_CAP, oldest first.
export type MistboardReadoutKatagoJungle = {
  // Recorded moves with a queue wait (decisions from before the record had none).
  moves: number;
  // Moves that waited more than KATAGO_SLOW_QUEUE_WAIT_MS behind other games.
  slowWaitMoves: number;
  // Nearest-rank 95th percentile and the longest queue wait, in ms.
  p95QueueWaitMs: number | null;
  maxQueueWaitMs: number | null;
  // Moves that paid a process start, and those whose start followed a crash.
  coldStarts: number;
  restarts: number;
  // Moves that needed a second attempt.
  retriedMoves: number;
  // Games where a move gave up waiting for the process.
  queueTimeoutRoomIds: string[];
  // Games the seat resigned because the engine gave no usable move.
  engineResignRoomIds: string[];
  // Games the KataGo seat lost on time.
  timeLossRoomIds: string[];
};

export const BOT_TIME_LOSS_ROOM_ID_CAP = 20;

export const DEPLOY_HELD_CREATES_MS = 5 * 60 * 1000;

// Who a drain turned away: distinct clients when the summary counted them,
// else the request count older summaries carry.
export function drainRefusedCount(
  drain: Pick<MistboardReadoutDeployDrain, 'refusedCreates' | 'refusedClients'>,
): number {
  return drain.refusedClients ?? drain.refusedCreates;
}

export function isDisruptiveDrain(
  drain: Pick<MistboardReadoutDeployDrain, 'heldMs' | 'refusedCreates' | 'refusedClients'>,
): boolean {
  return drain.heldMs > DEPLOY_HELD_CREATES_MS || drainRefusedCount(drain) > 0;
}

function drainRefusedText(
  drain: Pick<MistboardReadoutDeployDrain, 'refusedCreates' | 'refusedClients'>,
  outcome: string,
): string {
  const requests = drain.refusedCreates;
  if (requests === 0 && !drain.refusedClients) return `0 refused (${outcome})`;
  const requestText = `${requests} request${requests === 1 ? '' : 's'}`;
  if (drain.refusedClients === undefined) return `${requestText} refused (${outcome})`;
  const clients = drain.refusedClients;
  return `${clients} client${clients === 1 ? '' : 's'} refused (${requestText}, ${outcome})`;
}

/** A drain_summary audit payload as the readout reads it; null when malformed. */
export function deployDrainFromSummary(
  payload: Record<string, unknown>,
  buildRevision: string | null,
): MistboardReadoutDeployDrain | null {
  const num = (key: string): number | null => {
    const value = payload[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const activatedAt = num('activatedAt');
  const endedAt = num('endedAt');
  if (activatedAt === null || endedAt === null) return null;
  const committed = payload.committed === true;
  const commitWaitMs = num('commitWaitMs');
  const heldMs =
    committed && commitWaitMs !== null
      ? commitWaitMs
      : (num('durationMs') ?? endedAt - activatedAt);
  const refusedClients = num('refusedClients');
  return {
    activatedAt,
    endedAt,
    outcome: typeof payload.outcome === 'string' ? payload.outcome : 'unknown',
    committed,
    heldMs,
    refusedCreates: num('refusedCreates') ?? 0,
    ...(refusedClients === null ? {} : { refusedClients }),
    buildRevision,
  };
}

export type MistboardReadoutCollectorError = {
  section:
    | 'product'
    | 'puzzles'
    | 'mining'
    | 'engines'
    | 'broadcasts'
    | 'feedback'
    | 'deploys'
    | 'loginEmailDelivery'
    | 'botTiming';
  code: 'collector_failed';
};

export type MistboardReadoutLoginEmailDelivery = LoginEmailDeliveryMetrics & {
  // Lifetime distinct complained-about login messages. A rolling count can
  // stay flat when an old complaint ages out as a new one arrives.
  complaintsReceived: number;
};

export type MistboardReadoutV1 = {
  kind: 'mistboard-readout';
  // Not the current version literal: a report read back from storage can carry
  // any supported version, and the type has to admit that.
  schemaVersion: number;
  snapshotId: string;
  snapshotKey: string | null;
  generatedAt: string;
  periodStart: string;
  periodEnd: string;
  previousPeriodStart: string;
  trigger: MistboardReadoutTrigger;
  verdict: MistboardReadoutVerdict;
  // Set on a weekly built after the fact for a past week (`--period-end`).
  // The sections listed measure only the live moment, so they were not
  // collected and the renderers say so. Absent on every scheduled snapshot.
  backfill?: { sections: MistboardReadoutBackfillSection[] };
  production: {
    revision: string | null;
    activeGames: number;
    databaseRequired: boolean;
    persistence: 'enabled' | 'disabled';
    persistenceErrors: { count1m: number; lastAt: number | null };
    // Peak open broadcast SSE streams this UTC day, from the process's viewer
    // census. Runtime-only: absent on snapshots from before it existed, and
    // it restarts from whoever is connected when the server restarts.
    broadcastViewersPeak?: number;
    // Enabled engines the serving box cannot run (engine-boot-check.ts), such as
    // AB-JChess when its net's build-time download soft-failed and the top jieqi
    // slot is hidden. Absent where the caller cannot see the serving box (the
    // local CLI) and on snapshots from before 2026-10-06.
    missingEngines?: MistboardReadoutMissingEngine[];
  };
  content?: ContentReadout;
  product: MistboardReadoutProduct | null;
  puzzles: ElephantChessPuzzleQualityReport | null;
  mining: MistboardReadoutMining | null;
  engines: MistboardReadoutEngines | null;
  broadcasts?: MistboardReadoutBroadcasts | null;
  feedback?: MistboardReadoutFeedback | null;
  deploys?: MistboardReadoutDeploys | null;
  loginEmailDelivery?: MistboardReadoutLoginEmailDelivery | null;
  botTiming?: MistboardReadoutBotTiming | null;
  // Last successful complaint observation, carried across failed collectors.
  // Absent on older snapshots; never turn missing delivery facts into zeros.
  loginEmailComplaintsSeen?: number;
  // Preserve the edge baseline when the engine collector temporarily fails.
  staleBotRatingsSeen?: string[];
  heldBotRatingsSeen?: string[];
  // Fingerprint of the last observed puzzle outlier set (null: observed empty),
  // carried across a failed puzzle collector so the set's edge survives it.
  // Absent on snapshots from before 2026-12-22; those fall back to `puzzles`.
  puzzleOutliersSeen?: string | null;
  milestones?: ReadoutMilestones;
  milestoneTotalsSeen?: MilestoneTotals;
  milestoneHeadsUpsSeen?: string[];
  actions: MistboardReadoutAction[];
  collectorErrors: MistboardReadoutCollectorError[];
  trend: MistboardReadoutTrendPoint[];
  comparison?: MistboardReadoutComparison | null;
  decisionFingerprint: string;
  // Stable while the same problem persists, so a daily alert can be posted once
  // per distinct problem instead of once per day. decisionFingerprint cannot do
  // this: it moves whenever any counter moves.
  alertKey: string;
};

export type MistboardReadoutFacts = {
  milestones?: ReadoutMilestones;
  content?: ContentReadout;
  product: MistboardReadoutProduct | null;
  puzzles: ElephantChessPuzzleQualityReport | null;
  mining: MistboardReadoutMining | null;
  engines: MistboardReadoutEngines | null;
  broadcasts?: MistboardReadoutBroadcasts | null;
  feedback?: MistboardReadoutFeedback | null;
  deploys?: MistboardReadoutDeploys | null;
  loginEmailDelivery?: MistboardReadoutLoginEmailDelivery | null;
  botTiming?: MistboardReadoutBotTiming | null;
  collectorErrors?: MistboardReadoutCollectorError[];
  trend?: MistboardReadoutTrendPoint[];
  comparison?: MistboardReadoutComparison | null;
};

export type MistboardReadoutRuntime = MistboardReadoutV1['production'];

// Sections that only measure the live moment (lifetime counters, current
// queue and worker state, the serving process). A backfilled week cannot see
// them as they were, so they are left out and labelled rather than filled
// with today's values.
export const BACKFILL_UNAVAILABLE_SECTIONS = [
  'puzzles',
  'mining',
  'broadcasts',
  'feedback',
  'engineWorkers',
  'runtime',
] as const;
export type MistboardReadoutBackfillSection = (typeof BACKFILL_UNAVAILABLE_SECTIONS)[number];
export const BACKFILL_UNAVAILABLE_TEXT = 'not available for a backfilled week';

const DAY_MS = 24 * 60 * 60 * 1_000;

function utcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The Monday 00:00 UTC at or before `now`: the end of the last completed
 *  Monday-to-Monday UTC week. A Monday run gets that Monday. */
export function weeklyPeriodEnd(now: Date): Date {
  const midnight = utcMidnight(now);
  const sinceMonday = (midnight.getUTCDay() + 6) % 7;
  return new Date(midnight.getTime() - sinceMonday * DAY_MS);
}

// A weekly covers the last completed Monday-to-Monday UTC week whatever day it
// runs on, so a late run (the scheduler landed on a Tuesday) reports the same
// week the Monday run would have. Daily and manual reports keep the rolling
// seven days ending at today's UTC midnight.
export function readoutPeriods(
  now: Date,
  trigger: MistboardReadoutTrigger = 'daily',
): {
  periodStart: Date;
  periodEnd: Date;
  previousPeriodStart: Date;
} {
  const periodEnd = trigger === 'weekly' ? weeklyPeriodEnd(now) : utcMidnight(now);
  const periodStart = new Date(periodEnd.getTime() - 7 * DAY_MS);
  const previousPeriodStart = new Date(periodStart.getTime() - 7 * DAY_MS);
  return { periodStart, periodEnd, previousPeriodStart };
}

// Weekly keys name the period's end date. Until 2026-12-02 they named the ISO
// week of the run day, so a Tuesday run took the key of a Monday-anchored week
// it did not cover; the date form cannot collide with those old keys.
export function readoutSnapshotKey(trigger: MistboardReadoutTrigger, now: Date): string | null {
  const date = now.toISOString().slice(0, 10);
  if (trigger === 'daily') return `readout:v1:daily:${date}`;
  if (trigger === 'weekly')
    return `readout:v1:weekly-ending:${weeklyPeriodEnd(now).toISOString().slice(0, 10)}`;
  return null;
}

export function buildMistboardReadout(input: {
  snapshotId: string;
  trigger: MistboardReadoutTrigger;
  now: Date;
  /** A past weekly being backfilled: the period comes from here, not `now`. */
  periodEnd?: Date;
  runtime: MistboardReadoutRuntime;
  facts: MistboardReadoutFacts;
  previousReport?: MistboardReadoutV1 | null;
}): MistboardReadoutV1 {
  const asOf = input.periodEnd ?? input.now;
  const periods = readoutPeriods(asOf, input.trigger);
  const collectorErrors = [...(input.facts.collectorErrors ?? [])].sort((a, b) =>
    a.section.localeCompare(b.section),
  );
  const actions = [
    ...buildActions(input.facts, input.previousReport ?? null, input.runtime),
    ...milestoneActions(
      input.facts.milestones,
      input.previousReport?.milestoneTotalsSeen,
      input.previousReport?.milestoneHeadsUpsSeen ?? [],
      input.now,
    ),
  ].sort((a, b) => a.dedupeKey.localeCompare(b.dedupeKey));
  const verdict = readoutVerdict(actions, collectorErrors, input.runtime);
  const reportWithoutFingerprint = {
    kind: 'mistboard-readout' as const,
    schemaVersion: MISTBOARD_READOUT_SCHEMA_VERSION,
    snapshotId: input.snapshotId,
    snapshotKey: readoutSnapshotKey(input.trigger, asOf),
    generatedAt: input.now.toISOString(),
    periodStart: periods.periodStart.toISOString(),
    periodEnd: periods.periodEnd.toISOString(),
    previousPeriodStart: periods.previousPeriodStart.toISOString(),
    trigger: input.trigger,
    verdict,
    ...(input.periodEnd ? { backfill: { sections: [...BACKFILL_UNAVAILABLE_SECTIONS] } } : {}),
    production: input.runtime,
    milestones: input.facts.milestones,
    milestoneTotalsSeen: milestoneTotalsSeen(
      input.facts.milestones,
      input.previousReport?.milestoneTotalsSeen,
    ),
    milestoneHeadsUpsSeen: [
      ...new Set([
        ...(input.previousReport?.milestoneHeadsUpsSeen ?? []),
        ...actions.filter((a) => a.code === 'site-milestone-near').map((a) => a.dedupeKey),
      ]),
    ].sort(),
    content: input.facts.content,
    product: input.facts.product,
    puzzles: input.facts.puzzles,
    mining: input.facts.mining,
    engines: input.facts.engines,
    staleBotRatingsSeen:
      input.facts.engines?.staleRatings?.map(staleBotRatingKey) ??
      input.previousReport?.staleBotRatingsSeen ??
      input.previousReport?.engines?.staleRatings?.map(staleBotRatingKey) ??
      [],
    heldBotRatingsSeen:
      input.facts.engines?.heldRatings?.map(heldBotRatingKey) ??
      input.previousReport?.heldBotRatingsSeen ??
      input.previousReport?.engines?.heldRatings?.map(heldBotRatingKey) ??
      [],
    puzzleOutliersSeen: input.facts.puzzles
      ? puzzleOutlierFingerprint(input.facts.puzzles.outliers)
      : previousPuzzleOutlierFingerprint(input.previousReport ?? null),
    broadcasts: input.facts.broadcasts ?? null,
    feedback: input.facts.feedback ?? null,
    deploys: input.facts.deploys ?? null,
    loginEmailDelivery: input.facts.loginEmailDelivery ?? null,
    botTiming: input.facts.botTiming ?? null,
    loginEmailComplaintsSeen:
      input.facts.loginEmailDelivery?.complaintsReceived ??
      input.previousReport?.loginEmailComplaintsSeen ??
      input.previousReport?.loginEmailDelivery?.complaintsReceived,
    actions,
    collectorErrors,
    trend: input.facts.trend ?? [],
    comparison: input.facts.comparison ?? null,
  };
  return {
    ...reportWithoutFingerprint,
    decisionFingerprint: decisionFingerprint(reportWithoutFingerprint),
    alertKey: alertKey(verdict, actions, reportWithoutFingerprint.loginEmailComplaintsSeen),
  };
}

function buildActions(
  facts: MistboardReadoutFacts,
  previousReport: MistboardReadoutV1 | null,
  runtime: MistboardReadoutRuntime,
): MistboardReadoutAction[] {
  const actions: MistboardReadoutAction[] = [
    ...productActions(facts.product, previousReport),
    ...operationsActions(facts, previousReport),
    ...missingEngineActions(runtime, previousReport),
    ...feedbackActions(facts.feedback ?? null, previousReport),
    ...deployDisruptionActions(facts.deploys ?? null, previousReport),
    ...loginEmailDeliveryActions(facts.loginEmailDelivery ?? null, previousReport),
    ...botTimeLossActions(facts.botTiming ?? null, previousReport),
    ...katagoJungleActions(facts.botTiming?.katagoJungle, previousReport),
    ...botEngineFailureActions(facts.botTiming ?? null, previousReport),
    ...staleBotRatingActions(facts.engines?.staleRatings, previousReport),
    ...heldBotRatingActions(facts.engines?.heldRatings, previousReport),
  ];
  const quality = facts.puzzles;
  // A checkpoint is a level that never falls back: sessions only go up, so
  // `plumbing === 'ready'` stays true forever once crossed. Emitting it on the
  // level pinned every verdict from 2026-07-27 onward at watch and buried the
  // list under a line no one could clear. Emit on the crossing instead.
  if (
    quality?.checkpoint.plumbing === 'ready' &&
    checkpointJustCrossed(previousReport, 'plumbing')
  ) {
    actions.push({
      code: 'puzzle-plumbing-ready',
      severity: 'watch',
      dedupeKey: 'puzzle-plumbing-ready:elephantchess-pilot-v1',
      ownerIssue: ELEPHANTCHESS_QUALITY_ISSUE,
      text: 'ElephantChess puzzle telemetry crossed 100 sessions. Verify the funnel, then keep collecting.',
    });
  }
  if (
    quality?.checkpoint.meaningful === 'ready' &&
    checkpointJustCrossed(previousReport, 'meaningful')
  ) {
    actions.push({
      code: 'puzzle-quality-gate-ready',
      severity: 'action',
      dedupeKey: 'puzzle-quality-gate-ready:elephantchess-pilot-v1',
      ownerIssue: ELEPHANTCHESS_QUALITY_ISSUE,
      text: 'ElephantChess puzzle quality crossed 1,000 meaningful starts. Review the gate before expanding the corpus.',
    });
  }
  // The outlier set is a level too: a reviewed set that stays live stays in
  // the list. Emitting it on the level raised the same ACTION every day, so
  // it fires only when the set differs from the previous report's. The set
  // itself stays in the puzzle section of every report.
  if (quality) {
    const current = puzzleOutlierFingerprint(quality.outliers);
    const previous = previousPuzzleOutlierFingerprint(previousReport);
    // No previous report at all: announce. A previous report that saw no
    // puzzles says nothing about the set, so stay quiet (as checkpoints do).
    const changed = previousReport === null || (previous !== undefined && previous !== current);
    if (current !== null && changed) {
      actions.push({
        code: 'puzzle-outlier-set-changed',
        severity: 'action',
        dedupeKey: `puzzle-outliers:${current}`,
        ownerIssue: ELEPHANTCHESS_QUALITY_ISSUE,
        text: `${quality.outliers.length} sample-qualified ElephantChess puzzle outlier${quality.outliers.length === 1 ? '' : 's'} need review.`,
      });
    } else if (current === null && typeof previous === 'string') {
      actions.push({
        code: 'puzzle-outliers-resolved',
        severity: 'watch',
        dedupeKey: `puzzle-outliers-resolved:${previous}`,
        ownerIssue: ELEPHANTCHESS_QUALITY_ISSUE,
        text: 'The previously qualified ElephantChess puzzle outlier set has cleared.',
      });
    }
  }
  return actions;
}

// The set's identity: puzzle ids and their sorted flags, in id order. The
// quality report orders outliers by sample size, which grows daily, so a
// fingerprint taken in that order moved while the set stood still.
function puzzleOutlierFingerprint(
  outliers: ElephantChessPuzzleQualityReport['outliers'],
): string | null {
  if (outliers.length === 0) return null;
  const set = outliers
    .map((outlier) => ({ puzzleId: outlier.puzzleId, flags: [...outlier.flags].sort() }))
    .sort((left, right) => left.puzzleId.localeCompare(right.puzzleId));
  return createHash('sha256').update(JSON.stringify(set)).digest('hex').slice(0, 16);
}

// null: the previous report saw an empty set. undefined: it has no baseline
// (no report, or its puzzle collector failed before the carried field existed).
function previousPuzzleOutlierFingerprint(
  previousReport: MistboardReadoutV1 | null,
): string | null | undefined {
  if (!previousReport) return undefined;
  if (previousReport.puzzles) return puzzleOutlierFingerprint(previousReport.puzzles.outliers);
  return previousReport.puzzleOutliersSeen;
}

// A previous report whose collector failed says nothing about the level, so
// treat it as "no comparison available" and stay quiet rather than
// re-announcing a crossing from months ago.
function checkpointJustCrossed(
  previousReport: MistboardReadoutV1 | null,
  key: 'plumbing' | 'meaningful',
): boolean {
  if (!previousReport) return true;
  if (!previousReport.puzzles) return false;
  return previousReport.puzzles.checkpoint[key] !== 'ready';
}

// The number this project steers by is play volume, and until now it could 4x
// or halve without the readout raising anything: the counters were printed and
// the action list only ever spoke about puzzles.
function productActions(
  product: MistboardReadoutProduct | null,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  if (!product) return [];
  const current = product.completedGames;
  const before = product.previousCompletedGames;
  const actions: MistboardReadoutAction[] = [];
  if (before >= PRODUCT_DROP_FLOOR && current * 2 <= before) {
    actions.push({
      code: current === 0 ? 'product-activity-stopped' : 'product-activity-dropped',
      severity: 'action',
      dedupeKey: `product-activity-dropped:${before}-${current}`,
      ownerIssue: null,
      text:
        current === 0
          ? `No games finished this week, after ${before} the week before. Check that games are still being recorded.`
          : `Completed games fell to ${current} from ${before} week over week.`,
    });
  } else if (
    before >= PRODUCT_SURGE_FLOOR &&
    current >= before * 2 &&
    current - before >= PRODUCT_SURGE_ABSOLUTE_STEP
  ) {
    // A surge is worth chasing when it is many people. Judge it with the
    // busiest player taken out: 156 games of which 129 are one person is a
    // regular, not a channel, and the Product section already names the share.
    const topPlayer = product.topPlayerGames ?? 0;
    const others = current - topPlayer;
    const manyPeople =
      typeof product.topPlayerGames !== 'number' ||
      (others >= before * 2 && others - before >= PRODUCT_SURGE_ABSOLUTE_STEP);
    if (manyPeople) {
      actions.push({
        code: 'product-activity-surged',
        severity: 'watch',
        dedupeKey: `product-activity-surged:${before}-${current}`,
        ownerIssue: null,
        text: `Completed games rose to ${current} from ${before} week over week${typeof product.humanPlayers === 'number' ? `, across ${product.humanPlayers} players` : ''}. Find out where they came from while the trail is warm.`,
      });
    }
  }
  // Aborts are demand the completed count cannot see, and the guest-pace fix
  // was meant to move exactly this share. Fire on the crossing, not the level.
  const terminal = current + product.abortedGames;
  const abortShare = terminal > 0 ? product.abortedGames / terminal : 0;
  if (
    terminal >= PRODUCT_ABORT_SHARE_FLOOR &&
    abortShare >= PRODUCT_ABORT_SHARE_CEILING &&
    previousAbortShare(previousReport) < PRODUCT_ABORT_SHARE_CEILING
  ) {
    actions.push({
      code: 'product-abort-share-high',
      severity: 'watch',
      dedupeKey: `product-abort-share-high:${product.abortedGames}-${current}`,
      ownerIssue: null,
      text: `${Math.round(abortShare * 100)}% of games ended without a result this week (${product.abortedGames} aborted, ${current} completed). Read the per-variant abort rate before assuming it is the guest pace.`,
    });
  }
  // Retention is the half of the funnel that a volume count hides: a week can
  // double on new arrivals while every previous player leaves.
  if (
    product.humanPlayers >= PRODUCT_DROP_FLOOR &&
    product.returningPlayers === 0 &&
    previousPlayerCount(previousReport) > 0
  ) {
    actions.push({
      code: 'product-no-returning-players',
      severity: 'watch',
      dedupeKey: `product-no-returning-players:${product.humanPlayers}`,
      ownerIssue: null,
      text: `All ${product.humanPlayers} players this week were new. Nobody came back.`,
    });
  }
  return actions;
}

// The previous report's abort share, or 0 when it has no product section (a
// failed collector, or a v1 snapshot without abortedGames): a missing baseline
// counts as below the ceiling, so the first sweep after a deploy can fire once.
function previousAbortShare(previousReport: MistboardReadoutV1 | null): number {
  const product = previousReport?.product;
  if (!product) return 0;
  const aborted = product.abortedGames ?? 0;
  const terminal = product.completedGames + aborted;
  return terminal > 0 ? aborted / terminal : 0;
}

// Stale mining leases are a level that can latch: a dead shard holds its lease
// forever. Alerting on the level would recreate exactly the stuck-action
// problem this file just fixed, so alert on the increase. Unclaimed engine tasks
// alert on the level: they are games still owed, and the alert ends by itself
// when a worker takes them.
function operationsActions(
  facts: MistboardReadoutFacts,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  const actions: MistboardReadoutAction[] = [];
  const engines = facts.engines;
  const unclaimed = engines?.unclaimedTasks ?? 0;
  if (unclaimed > 0) {
    actions.push({
      code: 'engine-tasks-unclaimed',
      severity: 'action',
      dedupeKey: `engine-tasks-unclaimed:${unclaimed}`,
      ownerIssue: null,
      text: `${unclaimed} bot game${unclaimed === 1 ? ' has' : 's have'} waited over ${UNCLAIMED_TASK_HOURS} hours for the engine worker, which runs every hour.`,
    });
  }
  if (engines && engines.failedTasks >= ENGINE_FAILED_TASK_FLOOR) {
    actions.push({
      code: 'engine-tasks-failing',
      severity: 'watch',
      dedupeKey: `engine-tasks-failing:${engines.failedTasks}`,
      ownerIssue: null,
      text: `${engines.failedTasks} engine tasks failed this period.`,
    });
  }
  const mining = facts.mining;
  if (
    mining &&
    grewSinceLastReport(
      previousReport?.mining?.staleLeases,
      mining.staleLeases,
      previousReport !== null && previousReport.mining === null,
    )
  ) {
    actions.push({
      code: 'mining-leases-stale',
      severity: 'watch',
      dedupeKey: `mining-leases-stale:${mining.staleLeases}`,
      ownerIssue: null,
      text: `${mining.staleLeases} mining shard lease${mining.staleLeases === 1 ? '' : 's'} expired without being reclaimed.`,
    });
  }
  // A stored board that the API cannot replay is a 500 on a public page and
  // stays one until code or data changes, so it latches like the counters
  // above: fire on the increase. A snapshot from before the section existed
  // has no baseline, so the first sweep after a deploy fires on any count.
  const broadcasts = facts.broadcasts;
  if (
    broadcasts &&
    grewSinceLastReport(
      previousReport?.broadcasts?.unservableBoards,
      broadcasts.unservableBoards,
      previousReport !== null && previousReport.broadcasts === null,
    )
  ) {
    const sample = broadcasts.unservableBoardIds.slice(0, 3).join(', ');
    actions.push({
      code: 'broadcast-boards-unservable',
      severity: 'action',
      dedupeKey: `broadcast-boards-unservable:${broadcasts.unservableBoards}`,
      ownerIssue: null,
      text: `${broadcasts.unservableBoards} of ${broadcasts.boards} stored broadcast board${broadcasts.boards === 1 ? '' : 's'} cannot be replayed by the board API (500 on the page)${sample ? `: ${sample}` : ''}.`,
    });
  }
  // An event dpxq tracks and we do not is a seed waiting to happen, and a
  // league's rounds are announced days ahead, so this fires the day a new one
  // appears, not on the standing list. An unreadable index says nothing.
  const untracked = broadcasts?.untrackedEvents;
  if (untracked && untracked.length > 0) {
    const previousIds = new Set(
      (previousReport?.broadcasts?.untrackedEvents ?? []).map((event) => event.dpxqTour),
    );
    const fresh = untracked.filter((event) => !previousIds.has(event.dpxqTour));
    if (fresh.length > 0) {
      const listed = fresh
        .slice(0, 3)
        .map(
          (event) =>
            `${event.name} (dpxq ${event.dpxqTour}, ${event.section === 'ended' ? 'records up' : event.section}, ${event.startsOn.slice(5)} to ${event.endsOn.slice(5)})`,
        )
        .join('; ');
      actions.push({
        code: 'broadcast-events-untracked',
        severity: 'action',
        dedupeKey: `broadcast-events-untracked:${fresh
          .map((event) => event.dpxqTour)
          .sort()
          .join(',')}`,
        ownerIssue: null,
        text: `dpxq lists ${fresh.length} top event${fresh.length === 1 ? '' : 's'} we do not relay: ${listed}${fresh.length > 3 ? '; …' : ''}. Seed and grade it (xiangqi-broadcast-levels.ts).`,
      });
    }
  }
  return actions;
}

// An enabled engine missing from the serving box latches until a build puts it
// back, so fire on the day an engine joins the missing set, not on the level:
// the daily email goes out once per new gap, and the Operations line keeps
// naming it in every report after. The AB-JChess net is the expected case: the
// build fetches it from the authors' release and builds without it when that
// fails (scripts/fetch-abjchess-net.sh), which hides the top jieqi slot.
function missingEngineActions(
  runtime: MistboardReadoutRuntime,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  const missing = runtime.missingEngines;
  if (!missing || missing.length === 0) return [];
  const before = new Set((previousReport?.production.missingEngines ?? []).map(missingEngineKey));
  const fresh = missing.filter((engine) => !before.has(missingEngineKey(engine)));
  if (fresh.length === 0) return [];
  const hints = fresh.some((engine) => engine.binary === 'ab-jchess')
    ? ` AB-JChess: the build skips its net when the download from the authors' release fails or does not match its checksum (build log: "abjchess-net: WARNING"), so the top jieqi bot is hidden. Redeploy once their release answers.`
    : '';
  return [
    {
      code: 'engines-missing',
      severity: 'action',
      dedupeKey: `engines-missing:${missing.map(missingEngineKey).sort().join(',')}`,
      ownerIssue: null,
      text: `Enabled engine${fresh.length === 1 ? '' : 's'} missing on the serving box: ${fresh.map(renderMissingEngine).join(', ')}.${hints}`,
    },
  ];
}

function missingEngineKey(engine: MistboardReadoutMissingEngine): string {
  return `${engine.variant}:${engine.binary}`;
}

function heldBotRatingLabel(rating: HeldBotRating): string {
  return `${rating.botId} (${rating.gameSpecId}, ${rating.timeClass}): calibration rating held (${rating.previousRating} → ${rating.estimatedRating} Elo, more than 200 Elo on the same build)`;
}

function heldBotRatingActions(
  held: HeldBotRating[] | undefined,
  previous: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  const before = new Set(
    previous?.heldBotRatingsSeen ?? previous?.engines?.heldRatings?.map(heldBotRatingKey) ?? [],
  );
  const fresh = (held ?? []).filter((rating) => !before.has(heldBotRatingKey(rating)));
  return fresh.length === 0
    ? []
    : [
        {
          code: 'bot-ratings-calibration-held',
          severity: 'action',
          ownerIssue: null,
          dedupeKey: `bot-ratings-calibration-held:${fresh.map(heldBotRatingKey).sort().join(',')}`,
          text: `${fresh.map(heldBotRatingLabel).join('; ')}. Review the calibration games before importing a replacement; the published rating is unchanged.`,
        },
      ];
}

function staleBotRatingActions(
  stale: StaleBotRating[] | undefined,
  previous: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  const before = new Set(
    previous?.staleBotRatingsSeen ?? previous?.engines?.staleRatings?.map(staleBotRatingKey) ?? [],
  );
  const fresh = (stale ?? []).filter((rating) => !before.has(staleBotRatingKey(rating)));
  if (fresh.length === 0) return [];
  return [
    {
      code: 'bot-ratings-stale',
      severity: 'action',
      dedupeKey: `bot-ratings-stale:${fresh.map(staleBotRatingKey).sort().join(',')}`,
      ownerIssue: null,
      text: `${fresh.map(staleBotRatingLabel).join('; ')}. Queue rated ladders for the affected variants, review the results, then import.`,
    },
  ];
}

function renderMissingEngine(engine: MistboardReadoutMissingEngine): string {
  return `${engine.binary} (${engine.variant})`;
}

// Feedback sat unread in the table until someone happened to look (2026-10-06).
// This is awareness only: arrivals are an edge on the received counter, so the
// line fires the day messages land and never for what was already there. With
// no baseline (the first readout to count it, or a failed collector last time,
// which already reads unknown) there is no telling what is new, so it is quiet.
const FEEDBACK_PATHS_SHOWN = 3;

function feedbackActions(
  feedback: MistboardReadoutFeedback | null,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  if (!feedback) return [];
  const previous = previousReport?.feedback?.received;
  if (typeof previous !== 'number') return [];
  const count = feedback.received - previous;
  if (count <= 0) return [];
  const shown = feedback.recentPaths.slice(0, Math.min(count, FEEDBACK_PATHS_SHOWN));
  const paths = `${shown.map(feedbackPathLabel).join(', ')}${count > shown.length ? ', …' : ''}`;
  const plural = count === 1 ? '' : 's';
  return [
    {
      code: 'feedback-new',
      severity: 'action',
      dedupeKey: `feedback-new:${feedback.received}`,
      ownerIssue: null,
      text: `${count} new feedback message${plural} since the last readout (${paths}). Read with npm run feedback:inbox.`,
    },
  ];
}

// The path is whatever the client posted, and this text lands on a public
// GitHub issue: echo a plain page path in a code span (never a link), and
// nothing else.
function feedbackPathLabel(path: string | null): string {
  if (!path) return 'no page given';
  const bare = path.split(/[?#]/, 1)[0] ?? '';
  return /^\/[A-Za-z0-9/_.%-]{0,96}$/.test(bare) ? `\`${bare}\`` : 'an unlisted page';
}

function loginEmailDeliveryActions(
  delivery: MistboardReadoutLoginEmailDelivery | null,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  if (!delivery) return [];
  const actions: MistboardReadoutAction[] = [];
  const { sent, bounced, suppressed } = delivery.last7d;
  const failures = bounced + suppressed;
  // Integer comparison keeps exactly 5% quiet. This is a rate of delivery
  // events, independent of the address-blocking rule for permanent bounces.
  if (sent >= 20 && failures * 20 > sent) {
    actions.push({
      code: 'login-email-delivery-rate',
      severity: 'action',
      dedupeKey: 'login-email-delivery-rate',
      ownerIssue: 841,
      text: `Login email bounces plus suppressions reached ${failures} of ${sent} sends (${((failures / sent) * 100).toFixed(1)}%) in the trailing seven days, above 5%. Check provider delivery health.`,
    });
  }
  const seen =
    previousReport?.loginEmailComplaintsSeen ??
    previousReport?.loginEmailDelivery?.complaintsReceived ??
    0;
  const fresh = delivery.complaintsReceived - seen;
  if (fresh > 0) {
    actions.push({
      code: 'login-email-complaint-new',
      severity: 'action',
      dedupeKey: `login-email-complaint-new:${delivery.complaintsReceived}`,
      ownerIssue: 841,
      text: `${fresh} new login email spam complaint${fresh === 1 ? '' : 's'}. Review provider complaints and login sending.`,
    });
  }
  return actions;
}

// A drain is an event with its own end time, so the edge is the previous
// readout's generation time: a disruptive drain is reported by the first
// readout generated after it ended, and never again. With no previous readout,
// or one whose deploys collector failed (so it reported nothing), every
// disruptive drain in the window not already listed there is new.
function deployDisruptionActions(
  deploys: MistboardReadoutDeploys | null,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  if (!deploys) return [];
  const previousMissed =
    !previousReport || previousReport.collectorErrors.some((error) => error.section === 'deploys');
  const since = previousMissed ? null : Date.parse(previousReport.generatedAt);
  const reported = new Set(
    (previousReport?.deploys?.disruptive ?? []).map((drain) => drain.activatedAt),
  );
  const fresh = deploys.disruptive.filter((drain) =>
    since === null || Number.isNaN(since)
      ? !reported.has(drain.activatedAt)
      : drain.endedAt > since,
  );
  if (fresh.length === 0) return [];
  // A hold alone is the cost of every release, so it is only a watch; a player
  // actually turned away is the disruption, and that asks for action (2026-12-02).
  // Judged on distinct clients where the summary has them (2026-12-13): one
  // client retrying through the 503 is one player turned away, not sixteen.
  const refused = fresh.reduce((sum, drain) => sum + drainRefusedCount(drain), 0);
  const list = fresh
    .map(
      (drain) =>
        `${new Date(drain.activatedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC held ` +
        `${(drain.heldMs / 60_000).toFixed(1)} min, ${drainRefusedText(drain, drain.outcome)}`,
    )
    .join('; ');
  const plural = fresh.length === 1 ? '' : 's';
  return [
    {
      code: 'deploy-held-creates',
      severity: refused > 0 ? 'action' : 'watch',
      dedupeKey: `deploy-held-creates:${fresh.map((drain) => drain.activatedAt).join(',')}`,
      ownerIssue: null,
      text:
        `${fresh.length} deploy drain${plural} ${refused > 0 ? 'turned new games away' : 'held new games, none refused'}: ${list}. ` +
        'See /metrics deploy history and npm run release:profile.',
    },
  ];
}

// A bot loss on time is an event with its own game, so the edge is the room id:
// a loss is reported by the first readout whose window holds it and never again,
// however long it stays in the rolling window, and a new loss on a day an old
// one ages out still reports (a flat count would hide it). With no previous
// readout, one from before this section existed, or one whose botTiming
// collector failed (so it listed nothing), every loss in the window is new, as
// with deploy drains: a loss expected never to happen is worse missed than
// told twice.
function botTimeLossActions(
  botTiming: MistboardReadoutBotTiming | null,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  if (!botTiming) return [];
  const reported = new Set(
    (previousReport?.botTiming?.variants ?? []).flatMap((entry) =>
      entry.timeLossRoomIds.map((roomId) => `${entry.variant}:${roomId}`),
    ),
  );
  // The KataGo seat's losses on time are told by its own rule below, with the
  // shared process named as the likely cause; one game is one line.
  const katagoRooms = new Set(botTiming.katagoJungle?.timeLossRoomIds ?? []);
  // Every variant's new losses are one action: one rule is one item to review,
  // however many variants it touched.
  const perVariant = botTiming.variants
    .map((entry) => ({
      variant: entry.variant,
      timeLosses: entry.timeLosses,
      fresh: entry.timeLossRoomIds.filter(
        (roomId) =>
          !reported.has(`${entry.variant}:${roomId}`) &&
          !(entry.variant === 'jungle' && katagoRooms.has(roomId)),
      ),
    }))
    .filter((entry) => entry.fresh.length > 0)
    .sort((a, b) => a.variant.localeCompare(b.variant));
  if (perVariant.length === 0) return [];
  const freshKeys = perVariant
    .flatMap((entry) => entry.fresh.map((roomId) => `${entry.variant}:${roomId}`))
    .sort();
  const freshRooms = perVariant.flatMap((entry) => entry.fresh);
  const windowLosses = perVariant.reduce((sum, entry) => sum + entry.timeLosses, 0);
  const byVariant = perVariant.map((entry) => `${entry.variant} ${entry.fresh.length}`).join(', ');
  const plural = freshRooms.length === 1 ? '' : 's';
  return [
    {
      code: 'bot-time-losses',
      severity: 'action' as const,
      dedupeKey: `bot-time-losses:${freshKeys.join(',')}`,
      ownerIssue: null,
      text:
        `Bots lost ${freshRooms.length} new game${plural} on time ` +
        `(${byVariant}; ${windowLosses} in the last 7 days, expected 0): ` +
        `${freshRooms.slice(0, 3).join(', ')}${freshRooms.length > 3 ? ', ...' : ''}. ` +
        "Read those games' live-engine-decision artifacts for the reply that ran out the clock.",
    },
  ];
}

// Two rules for the shared KataGo jungle process.
//
// Busy queue (watch): a rate over the window, judged on its level, so it stays
// up while the week stays busy and its alert key is the code. It reads the
// queue wait alone, not the process start: a start is the idle close or a
// crash, which the restart count and the failure rule cover, not traffic.
// Silent under KATAGO_MIN_MOVES_FOR_RATE moves, where one overlapping pair of
// games would read as 10%.
//
// Failures (action): each game is its own event, edge-triggered on room ids the
// way bot losses on time are, and fires at any count, however few moves.
function katagoJungleActions(
  katago: MistboardReadoutKatagoJungle | undefined,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  if (!katago) return [];
  const actions: MistboardReadoutAction[] = [];
  const share = katago.moves > 0 ? katago.slowWaitMoves / katago.moves : 0;
  const p95 = katago.p95QueueWaitMs ?? 0;
  if (
    katago.moves >= KATAGO_MIN_MOVES_FOR_RATE &&
    (share > KATAGO_SLOW_QUEUE_WAIT_SHARE || p95 > KATAGO_P95_QUEUE_WAIT_MS)
  ) {
    actions.push({
      code: 'katago-jungle-queue-busy',
      severity: 'watch',
      dedupeKey: 'katago-jungle-queue-busy',
      ownerIssue: null,
      text:
        `Jungle KataGo bot: ${Math.round(share * 100)}% of its ${katago.moves} moves in the last 7 days ` +
        `waited more than ${seconds(KATAGO_SLOW_QUEUE_WAIT_MS)} for another game's move to finish, ` +
        `and 1 move in 20 waited ${seconds(p95)} or longer. Every game shares one KataGo process, ` +
        "and a 1+1 move has only about 0.15 s to spare, so the waits come out of the bot's clock. " +
        'Add a second Jungle KataGo process before the bot starts losing on time.',
    });
  }
  const previous = previousReport?.botTiming?.katagoJungle;
  const fresh = (current: string[], before: string[] | undefined) =>
    current.filter((roomId) => !(before ?? []).includes(roomId));
  const timeouts = fresh(katago.queueTimeoutRoomIds, previous?.queueTimeoutRoomIds);
  const resigns = fresh(katago.engineResignRoomIds, previous?.engineResignRoomIds);
  const flags = fresh(katago.timeLossRoomIds, previous?.timeLossRoomIds);
  if (timeouts.length + resigns.length + flags.length > 0) {
    const games = (n: number) => `${n} game${n === 1 ? '' : 's'}`;
    const list = (ids: string[]) => `${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', ...' : ''}`;
    const parts = [
      ...(timeouts.length > 0
        ? [
            `${games(timeouts.length)} where a move gave up waiting for the engine (${list(timeouts)})`,
          ]
        : []),
      ...(resigns.length > 0
        ? [
            `${games(resigns.length)} the bot resigned because the engine gave no move (${list(resigns)})`,
          ]
        : []),
      ...(flags.length > 0 ? [`${games(flags.length)} lost on time (${list(flags)})`] : []),
    ];
    actions.push({
      code: 'katago-jungle-engine-failures',
      severity: 'action',
      dedupeKey:
        'katago-jungle-engine-failures:' +
        [
          ...timeouts.map((id) => `queue:${id}`),
          ...resigns.map((id) => `resign:${id}`),
          ...flags.map((id) => `flag:${id}`),
        ].join(','),
      ownerIssue: null,
      text:
        `Jungle KataGo bot, new since the last readout (expected none): ${parts.join('; ')}. ` +
        "Read those games' live-engine-decision artifacts (the katago block) and the server log's " +
        'katago_jungle lines. If moves were waiting on each other, add a second Jungle KataGo process.',
    });
  }
  return actions;
}

// Any bot whose engine gave no usable move (action): each game is its own
// event, edge-triggered on variant and room id the way bot losses on time are,
// one line per variant, at any count. With no previous readout, or one from
// before this list existed, every game in the window is new. The KataGo jungle
// seat's resignations are told by katago-jungle-engine-failures above, with the
// shared process named, so a jungle room in its list is left out here: one game
// is one line.
function botEngineFailureActions(
  botTiming: MistboardReadoutBotTiming | null,
  previousReport: MistboardReadoutV1 | null,
): MistboardReadoutAction[] {
  if (!botTiming?.engineFailures) return [];
  const reported = new Set(
    (previousReport?.botTiming?.engineFailures ?? []).flatMap((entry) =>
      [...entry.resignedRoomIds, ...entry.abortedRoomIds].map(
        (roomId) => `${entry.variant}:${roomId}`,
      ),
    ),
  );
  const katagoRooms = new Set(botTiming.katagoJungle?.engineResignRoomIds ?? []);
  const games = (n: number) => `${n} game${n === 1 ? '' : 's'}`;
  const list = (ids: string[]) => `${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', ...' : ''}`;
  return botTiming.engineFailures.flatMap((entry) => {
    const fresh = (ids: string[]) =>
      ids.filter(
        (roomId) =>
          !reported.has(`${entry.variant}:${roomId}`) &&
          !(entry.variant === 'jungle' && katagoRooms.has(roomId)),
      );
    const resigned = fresh(entry.resignedRoomIds);
    const aborted = fresh(entry.abortedRoomIds);
    if (resigned.length + aborted.length === 0) return [];
    const parts = [
      ...(resigned.length > 0
        ? [`${games(resigned.length)} the bot lost (${list(resigned)})`]
        : []),
      ...(aborted.length > 0 ? [`${games(aborted.length)} aborted (${list(aborted)})`] : []),
    ];
    return [
      {
        code: 'bot-engine-failures',
        severity: 'action' as const,
        dedupeKey:
          `bot-engine-failures:${entry.variant}:` +
          [...resigned.map((id) => `resign:${id}`), ...aborted.map((id) => `abort:${id}`)].join(
            ',',
          ),
        ownerIssue: null,
        text:
          `${entry.variant}: ${parts.join(' and ')} because the bot's engine gave no move, ` +
          'new since the last readout (expected none). ' +
          "Read those games' live-engine-decision artifacts and the server log's " +
          '*_engine_failed_closed lines for the reject reason.',
      },
    ];
  });
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

// A schema-v1 snapshot carries no player count at all, so the runtime check is
// load-bearing even though the type says otherwise.
function previousPlayerCount(previousReport: MistboardReadoutV1 | null): number {
  const value = previousReport?.product?.humanPlayers;
  return typeof value === 'number' ? value : 0;
}

function grewSinceLastReport(
  previous: number | undefined,
  current: number,
  previousSectionUnknown: boolean,
): boolean {
  if (current === 0) return false;
  if (previousSectionUnknown) return false;
  return current > (previous ?? 0);
}

function readoutVerdict(
  actions: readonly MistboardReadoutAction[],
  errors: readonly MistboardReadoutCollectorError[],
  runtime: MistboardReadoutRuntime,
): MistboardReadoutVerdict {
  if (
    errors.length > 0 ||
    (runtime.databaseRequired && runtime.persistence !== 'enabled') ||
    runtime.persistenceErrors.count1m > 0
  ) {
    return 'unknown';
  }
  if (actions.some((action) => action.severity === 'blocked')) return 'blocked';
  if (actions.some((action) => action.severity === 'action')) return 'action';
  if (actions.some((action) => action.severity === 'watch')) return 'watch';
  return 'healthy';
}

// Codes whose every firing is a new event rather than a persisting problem key
// on their dedupeKey. New feedback is one: two days of arrivals are two
// different messages, and collapsing the second into "same problem" would skip
// the email and issue comment that are the whole point of the line.
// A disruptive deploy is the same: each one is its own incident.
const ALERT_PER_EVENT_CODES: ReadonlySet<string> = new Set([
  'feedback-new',
  'deploy-held-creates',
  'puzzle-outlier-set-changed',
  'login-email-complaint-new',
  // Each bot loss on time is its own game; the key names the rooms.
  'bot-time-losses',
  'katago-jungle-engine-failures',
  'bot-engine-failures',
  'bot-ratings-stale',
  'bot-ratings-calibration-held',
  'site-milestone-crossed',
  'site-milestone-near',
]);

function alertKey(
  verdict: MistboardReadoutVerdict,
  actions: readonly MistboardReadoutAction[],
  loginEmailComplaintsSeen?: number,
): string {
  // Keep the complaint arrival token after its one-report action clears.
  // Otherwise an unchanged rate problem would send again the following day
  // just because the complaint left the actions list. New arrivals advance
  // this token; rate recovery and re-crossing still change the verdict/code.
  const keys = new Set(
    actions.map((action) =>
      ALERT_PER_EVENT_CODES.has(action.code) ? action.dedupeKey : action.code,
    ),
  );
  if (loginEmailComplaintsSeen) {
    keys.add(`login-email-complaint-new:${loginEmailComplaintsSeen}`);
  }
  const shape = [verdict, ...[...keys].sort()].join('|');
  return createHash('sha256').update(shape).digest('hex').slice(0, 16);
}

// The trend is history rather than state, so it stays out of the fingerprint:
// including it would change the fingerprint every week even when nothing about
// the current state moved, which is the opposite of what a fingerprint is for.
function decisionFingerprint(
  report: Omit<MistboardReadoutV1, 'decisionFingerprint' | 'alertKey'>,
): string {
  const normalized = {
    schemaVersion: report.schemaVersion,
    verdict: report.verdict,
    production: report.production,
    product: report.product,
    milestones: report.milestones,
    puzzles: report.puzzles
      ? {
          checkpoint: report.puzzles.checkpoint,
          pilot: report.puzzles.pilot,
          baseline: report.puzzles.baseline,
          outliers: report.puzzles.outliers,
          recommendation: report.puzzles.recommendation,
        }
      : null,
    mining: report.mining,
    engines: report.engines,
    loginEmailDelivery: report.loginEmailDelivery,
    botTiming: report.botTiming,
    actions: report.actions,
    collectorErrors: report.collectorErrors,
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function renderMistboardReadoutMarkdown(report: MistboardReadoutV1): string {
  const lines = [
    `# Mistboard Readout - ${report.generatedAt.slice(0, 10)}`,
    '',
    `**Verdict:** ${report.verdict.toUpperCase()}`,
    '',
  ];
  if (report.trigger === 'weekly') {
    lines.push(`**Week:** ${renderPeriod(report)} (UTC)`, '');
  }
  if (report.backfill) {
    lines.push(
      `**Backfilled:** built on ${report.generatedAt.slice(0, 10)} for a past week. ` +
        `${backfillSectionNames(report.backfill.sections)} are ${BACKFILL_UNAVAILABLE_TEXT}.`,
      '',
    );
  }
  lines.push('## Actions', '');
  if (report.actions.length === 0) lines.push('No action needed.');
  else {
    report.actions.forEach((action, index) => {
      lines.push(`${index + 1}. ${action.text}`);
    });
  }

  lines.push('', '## Product', '');
  if (!report.product) lines.push('Product activity unavailable.');
  else {
    const product = report.product;
    lines.push(
      `- Completed games: ${product.completedGames} (${signedDelta(product.completedGames - product.previousCompletedGames)} week over week)`,
    );
    const playersLine = renderPlayers(product);
    if (playersLine) lines.push(playersLine);
    const activeLine = renderActiveAccounts(product);
    if (activeLine) lines.push(activeLine);
    const trendLine = renderTrend(report);
    if (trendLine) lines.push(trendLine);
    const modesLine = renderModes(product.completedGamesByMode, product.play);
    if (modesLine) lines.push(modesLine);
    if (product.play) lines.push(...renderPlay(product.play));
    if (product.completedGamesByVariant.length > 0) {
      lines.push(`- Variants: ${renderVariants(product.completedGamesByVariant)}`);
    }
    if (product.abortedGames > 0) {
      const terminal = product.completedGames + product.abortedGames;
      lines.push(
        `- Aborted before a result: ${product.abortedGames} (${Math.round((product.abortedGames / terminal) * 100)}% of ${terminal} that ended)`,
      );
    }
    if (typeof product.topPlayerGames === 'number' && product.completedGames > 0) {
      lines.push(
        `- Busiest player: ${product.topPlayerGames} of the ${product.completedGames} completed games (${Math.round((product.topPlayerGames / product.completedGames) * 100)}%)`,
      );
    }
    if (product.reach) lines.push(...renderReachLines(product.reach).map((line) => `- ${line}`));
    if (product.guestSignInConversion) {
      lines.push(
        '- Guest sign-in after playing a person (UTC game-finish week; distinct browsers; sign-in within 7 days):',
      );
      for (const week of product.guestSignInConversion) {
        lines.push(
          `  - ${week.weekStart}: ${week.signedInWithin7d}/${week.guests}${week.complete ? '' : ' (window still open)'}`,
        );
      }
      lines.push(
        '- Browser links are recorded from deployment; earlier sign-ins cannot be backfilled.',
      );
    }
    lines.push(
      `- New accounts: ${product.accountsCreated} (${signedDelta(product.accountsCreated - product.previousAccountsCreated)} week over week)`,
      '- Counts games that reached the database, which happens at game end. Games started, including the ones nobody finished, are a client metric and live in PostHog.',
    );
  }

  lines.push('', '## Puzzles', '');
  if (isBackfilled(report, 'puzzles')) lines.push(`Puzzles: ${BACKFILL_UNAVAILABLE_TEXT}.`);
  else if (!report.puzzles) lines.push('Puzzle quality unavailable.');
  else {
    lines.push(
      `- ElephantChess pilot: ${report.puzzles.pilot.sessions} sessions, ${report.puzzles.pilot.starts} starts`,
      `- Checkpoints: ${renderCheckpoints(report.puzzles)}`,
      `- Quality: ${report.puzzles.outliers.length} sample-qualified outliers, recommendation \`${report.puzzles.recommendation}\``,
    );
  }

  lines.push('', '## Operations', '');
  if (report.loginEmailDelivery) {
    const delivery = report.loginEmailDelivery.last7d;
    lines.push(
      `- Login email, trailing seven days: ${delivery.sent} sent, ${delivery.delivered} delivered, ${delivery.bounced} bounced, ${delivery.suppressed} suppressed, ${delivery.complained} complaints`,
    );
  } else if ('loginEmailDelivery' in report) {
    lines.push('- Login email delivery unavailable.');
  }
  if (isBackfilled(report, 'runtime')) {
    lines.push(`- Production runtime: ${BACKFILL_UNAVAILABLE_TEXT}.`);
  } else {
    lines.push(
      `- Production revision: \`${report.production.revision ?? 'unknown'}\`; active games: ${report.production.activeGames}`,
    );
  }
  if (report.production.broadcastViewersPeak !== undefined) {
    lines.push(
      `- Broadcast viewers: peak ${report.production.broadcastViewersPeak} open streams today (UTC day, runtime counter)`,
    );
  }
  const missingEngines = report.production.missingEngines;
  if (missingEngines && missingEngines.length > 0) {
    lines.push(
      `- Engines missing on the serving box: ${missingEngines.map(renderMissingEngine).join(', ')}`,
    );
  }
  if (isBackfilled(report, 'mining')) lines.push(`- Mining: ${BACKFILL_UNAVAILABLE_TEXT}.`);
  else if (!report.mining) lines.push('- Mining status unavailable.');
  else {
    lines.push(
      `- Mining: ${report.mining.status}; ${report.mining.candidates.published ?? 0} published; ${report.mining.remainingGames} games remaining`,
    );
  }
  if (!report.engines) lines.push('- Engine status unavailable.');
  else if (isBackfilled(report, 'engineWorkers')) {
    lines.push(
      `- Engines: ${report.engines.failedTasks} failed tasks in the week; waiting tasks ${BACKFILL_UNAVAILABLE_TEXT}`,
    );
  } else if (Object.values(report.engines.tasks).reduce((sum, count) => sum + count, 0) === 0) {
    lines.push('- Engines: idle, no queued work.');
  } else {
    lines.push(
      `- Engines: ${report.engines.tasks.queued ?? 0} queued tasks, ${report.engines.failedTasks} failed tasks, ${report.engines.unclaimedTasks ?? 0} waiting over ${UNCLAIMED_TASK_HOURS} hours`,
    );
  }
  for (const rating of report.engines?.staleRatings ?? []) {
    lines.push(`- ${staleBotRatingLabel(rating)}.`);
  }
  for (const rating of report.engines?.heldRatings ?? []) {
    lines.push(`- ${heldBotRatingLabel(rating)}.`);
  }
  // Optional on the type because older snapshots predate the section; the
  // renderer meets those on /readouts.
  if (isBackfilled(report, 'broadcasts')) {
    lines.push(`- Broadcasts: ${BACKFILL_UNAVAILABLE_TEXT}.`);
  } else if (report.broadcasts) {
    const untracked = report.broadcasts.untrackedEvents;
    lines.push(
      `- Broadcasts: ${report.broadcasts.boards} stored boards, ${report.broadcasts.unservableBoards} unservable` +
        (untracked === undefined
          ? ''
          : untracked === null
            ? ', dpxq index unreadable'
            : `, ${untracked.length} top event${untracked.length === 1 ? '' : 's'} on dpxq not relayed`),
    );
  }
  if (report.deploys) {
    lines.push(
      `- Deploys: ${report.deploys.drains} drain${report.deploys.drains === 1 ? '' : 's'} in the last ${report.deploys.windowDays} days, ` +
        `${report.deploys.disruptive.length} held new games over ${DEPLOY_HELD_CREATES_MS / 60_000} min or refused a create`,
    );
  }
  if (report.botTiming) {
    lines.push(renderBotTiming(report.botTiming));
    if (report.botTiming.katagoJungle) {
      lines.push(renderKatagoJungle(report.botTiming.katagoJungle));
    }
  } else if (report.botTiming === null) {
    lines.push('- Bot timing unavailable.');
  }
  if (report.collectorErrors.length > 0) {
    lines.push(
      `- Unknown sections: ${report.collectorErrors.map((error) => error.section).join(', ')}`,
    );
  }
  lines.push(
    '',
    '## Content',
    ...contentSummary(report.content),
    ...CONTENT_CAVEATS.map((line) => `- ${line}`),
  );
  lines.push('', `<!-- mistboard-readout-snapshot:${report.snapshotId} -->`, '');
  return lines.join('\n');
}

// One line for every variant, busiest first. A snapshot from before the section
// has no botTiming key and prints nothing here.
export function renderBotTiming(botTiming: MistboardReadoutBotTiming): string {
  if (botTiming.variants.length === 0) {
    return '- Bot timing, last 7 days: no counted PvE games with a bot seat.';
  }
  const parts = [...botTiming.variants]
    .sort((a, b) => b.botGames - a.botGames || a.variant.localeCompare(b.variant))
    .map(
      (entry) =>
        `${entry.variant} ${entry.botGames} game${entry.botGames === 1 ? '' : 's'}, ` +
        `${entry.timeLosses} lost on time, p95 reply ` +
        (entry.p95ReplyMs === null ? 'n/a' : `${(entry.p95ReplyMs / 1000).toFixed(1)} s`) +
        ` over ${entry.replies} repl${entry.replies === 1 ? 'y' : 'ies'}`,
    );
  return `- Bot timing, last 7 days (compute plus pacing wait): ${parts.join('; ')}`;
}

export function renderKatagoJungle(katago: MistboardReadoutKatagoJungle): string {
  const wait =
    katago.p95QueueWaitMs === null
      ? 'no recorded waits'
      : `${katago.slowWaitMoves} waited over ${seconds(KATAGO_SLOW_QUEUE_WAIT_MS)} for another game, ` +
        `1 in 20 waited ${seconds(katago.p95QueueWaitMs)} or longer, the longest ${seconds(katago.maxQueueWaitMs ?? 0)}`;
  return (
    `- Jungle KataGo process, last 7 days: ${katago.moves} move${katago.moves === 1 ? '' : 's'}, ${wait}; ` +
    `${katago.coldStarts} cold start${katago.coldStarts === 1 ? '' : 's'} (${katago.restarts} after a crash), ` +
    `${katago.retriedMoves} retried, ${katago.queueTimeoutRoomIds.length} gave up waiting, ` +
    `${katago.engineResignRoomIds.length} engine resignation${katago.engineResignRoomIds.length === 1 ? '' : 's'}, ` +
    `${katago.timeLossRoomIds.length} lost on time`
  );
}

function signedDelta(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

// A two-point delta cannot tell a rebound from a new plateau, and every weekly
// comment so far has carried only that. The stored snapshots already held the
// history; nothing was reading them.
// Since 2026-12-02 the trend is counted live per Monday week and already ends
// with the report's own week; older snapshots end one week short, so the
// current count is appended only when the last point is some other week.
export function renderTrend(report: MistboardReadoutV1): string | null {
  if (report.trend.length === 0) return null;
  const points = report.trend.map((point) => formatTrendCount(point.completedGames));
  const last = report.trend[report.trend.length - 1];
  if (last && Date.parse(last.periodEnd) !== Date.parse(report.periodEnd)) {
    points.push(String(report.product?.completedGames ?? 0));
  }
  return `- Completed-game trend, oldest first: ${points.join(' ')}`;
}

function renderPeriod(report: MistboardReadoutV1): string {
  const last = new Date(Date.parse(report.periodEnd) - DAY_MS).toISOString().slice(0, 10);
  return `${report.periodStart.slice(0, 10)} to ${last}`;
}

const BACKFILL_SECTION_LABELS: Record<MistboardReadoutBackfillSection, string> = {
  puzzles: 'Puzzles',
  mining: 'mining',
  broadcasts: 'broadcasts',
  feedback: 'feedback',
  engineWorkers: 'engine workers',
  runtime: 'production runtime',
};

function backfillSectionNames(sections: readonly MistboardReadoutBackfillSection[]): string {
  const names = sections.map((section) => BACKFILL_SECTION_LABELS[section]);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function isBackfilled(report: MistboardReadoutV1, section: MistboardReadoutBackfillSection) {
  return report.backfill?.sections.includes(section) ?? false;
}

function formatTrendCount(value: number | null): string {
  return value === null ? '?' : String(value);
}

function renderVariants(entries: ReadonlyArray<{ variant: string; count: number }>): string {
  const top = entries.slice(0, 5).map((entry) => `${entry.variant} ${entry.count}`);
  const remaining = entries.length - top.length;
  return remaining > 0 ? `${top.join(', ')}, and ${remaining} more` : top.join(', ');
}

// A schema-v1 snapshot carries no player counts, and this renderer is used on
// stored reports as well as fresh ones, so it meets v1 payloads long after the
// collector stopped producing them. Omit the line rather than print
// "undefined (NaN week over week)", which is what /readouts showed on the first
// prod load.
function renderPlayers(product: MistboardReadoutProduct): string | null {
  if (typeof product.humanPlayers !== 'number') return null;
  const delta =
    typeof product.previousHumanPlayers === 'number'
      ? ` (${signedDelta(product.humanPlayers - product.previousHumanPlayers)} week over week)`
      : '';
  // Players are accounts plus guest browsers (since migration 137); the
  // signed-in share says how much of the week was accounts.
  const parts = [`- Players: ${product.humanPlayers}${delta}`];
  if (typeof product.returningPlayers === 'number') {
    parts.push(
      typeof product.previousReturningPlayers === 'number'
        ? `${product.returningPlayers} returning (${product.previousReturningPlayers} the week before)`
        : `${product.returningPlayers} returning`,
    );
  }
  if (typeof product.signedInPlayers === 'number') {
    parts.push(`${product.signedInPlayers} signed in`);
  }
  return parts.join(', ');
}

// The rolling 28-day figure is the one that moves slowly enough to steer by;
// the weekly count above it swings on a single returning regular.
function renderActiveAccounts(product: MistboardReadoutProduct): string | null {
  if (typeof product.activeAccounts28d !== 'number') return null;
  const delta =
    typeof product.previousActiveAccounts28d === 'number'
      ? ` (${signedDelta(product.activeAccounts28d - product.previousActiveAccounts28d)} vs the 28 days before)`
      : '';
  return `- Active players, 28 days: ${product.activeAccounts28d}${delta}`;
}

// The by-mode counts include bot-vs-bot, which the headline count deliberately
// excludes, so the two lines have to say why they disagree.
// With the play split (2026-12-13) both human modes print with their
// week-over-week change, a mode with no games this period included; older
// snapshots print this period's nonzero counts alone.
function renderModes(
  byMode: Record<string, number>,
  play?: Pick<
    MistboardReadoutPlay,
    'pvpGames' | 'previousPvpGames' | 'pveGames' | 'previousPveGames'
  >,
): string | null {
  const human = play
    ? [
        ['pvp', play.pvpGames, play.previousPvpGames] as const,
        ['pve', play.pveGames, play.previousPveGames] as const,
      ]
        .filter(([, count, before]) => count > 0 || before > 0)
        .sort((left, right) => right[1] - left[1])
        .map(
          ([mode, count, before]) =>
            `${mode} ${count} (${signedDelta(count - before)} week over week)`,
        )
    : Object.entries(byMode)
        .filter(([mode, count]) => count > 0 && (mode === 'pvp' || mode === 'pve'))
        .sort((left, right) => right[1] - left[1])
        .map(([mode, count]) => `${mode} ${count}`);
  const eve = byMode.eve ?? 0;
  if (human.length === 0 && eve === 0) return null;
  const suffix = eve > 0 ? `, plus ${eve} bot-vs-bot outside the count above` : '';
  return `- Modes: ${human.join(', ')}${suffix}`;
}

// PvP by speed class, then how concentrated it is: a PvP count that grew on
// five browsers playing each other reads very differently from one that grew
// on fifty people.
export function renderPlay(play: MistboardReadoutPlay): string[] {
  const lines: string[] = [];
  if (play.pvpByTimeClass.length > 0) {
    const parts = play.pvpByTimeClass.map(
      (entry) => `${entry.timeClass} ${entry.count} (${signedDelta(entry.count - entry.previous)})`,
    );
    lines.push(`- PvP by time control, change week over week: ${parts.join(', ')}`);
  }
  if (play.pvpGames > 0 || play.previousPvpGames > 0) {
    const share =
      play.pvpGames > 0
        ? `; the top 5 players sit in ${play.pvpTop5Games} of ${play.pvpGames} PvP games (${Math.round((play.pvpTop5Games / play.pvpGames) * 100)}%)`
        : '';
    lines.push(
      `- PvP players: ${play.pvpPlayers} (${play.previousPvpPlayers} the week before)${share}`,
    );
  }
  return lines;
}

// Says what is left to reach, and says "cleared" once there is nothing left,
// rather than printing a permanent "0 remaining".
function renderCheckpoints(puzzles: ElephantChessPuzzleQualityReport): string {
  const parts = [
    puzzles.checkpoint.plumbing === 'ready'
      ? 'plumbing cleared'
      : `${puzzles.checkpoint.sessionsRemaining} sessions to plumbing`,
    puzzles.checkpoint.meaningful === 'ready'
      ? 'quality gate cleared'
      : `${puzzles.checkpoint.startsRemaining} starts to quality gate`,
  ];
  return parts.join(', ');
}
