import {
  botFailedToMove,
  bothSidesMoved,
  botSeat,
  COUNTED_USER,
  countedAccountSeat,
  countedAuthor,
  countedHumanGame,
  countedPlayerSeat,
  countedPuzzlePlayerRow,
  countedPvpGame,
  excludedFromStats,
  GAME_TIME_CLASSES,
  type GameTimeClass,
  gameTimeClass,
  internalHumanGame,
  MIN_COUNTED_PLIES,
  preLaunchHumanGame,
  puzzlePlayerId,
  puzzlePlayerKind,
  STATS_COUNTED_FROM,
  seatWonGame,
  shortHumanGame,
  sinceLaunch,
  usedUndo,
} from './persistence-counted-games.js';
import { getPool } from './persistence-db.js';
import {
  getLoginEmailDeliveryMetrics,
  type LoginEmailDeliveryMetrics,
} from './persistence-email-delivery.js';
import { PATRON_ACTIVE_STATUSES, patronQualifyingRowSql } from './persistence-patron.js';
import {
  type GuestSignInWeek,
  getWeeklyGuestSignIns,
  getWeeklySignedInPlayers,
  type SignedInPlayersWeek,
} from './persistence-sessions.js';
import { SITE_STATS_TIME_ZONE } from './persistence-site-stats.js';

// Admin /metrics, Postgres-true. Everything in `weekly` and the headline
// figures is COUNTED play only (persistence-counted-games.ts): completed
// pvp/pve games with no seat held by a stats-excluded account. Engine-vs-engine
// (mode 'eve'), the corpus modes ('imported', 'manual'), and the excluded
// accounts' own games are reported separately in `engines`, never folded into
// a player number. See docs-private/metrics-roadmap.md.
//
// Players are distinct (subject_type, subject_id) seats that pass
// countedPlayerSeat: accounts, plus guest seats carrying a browser device id
// (migration 137, 2026-09-11). Guest seats before that date have subject_id
// NULL and are not people, so player series before it are accounts only;
// `guestGames` (games with a guest seat) is the game-count view of the same
// visitors and works across the whole window.
//
// Weeks are ISO (Monday start), oldest first, the current partial week last.
// Postgres' date_trunc('week') is Monday-based, which is what the readout and
// the PostHog tiles use, so a week here can be checked against either.

export const ADMIN_METRICS_WEEKS = 26;

export interface AdminRetentionCohort {
  weekStart: string;
  // Variant of the player's first counted game, not of the return game.
  segment: 'all' | 'jieqi' | 'other';
  players: number;
  returns: { week: number; returned: number | null; percentage: number | null }[];
}

export interface AdminMetricsWeek {
  weekStart: string;
  humanGames: number;
  pvpGames: number;
  pveGames: number;
  // pvpGames by the clock's speed class (gameTimeClass, 2026-12-13). Flat
  // fields so the weekly chart can pick them like every other series.
  pvpBullet: number;
  pvpBlitz: number;
  pvpRapid: number;
  pvpClassical: number;
  pvpCorrespondence: number;
  pvpUntimed: number;
  // Distinct counted players (accounts + guest browsers) that finished a game
  // this week; `signedInPlayers` is the account share.
  players: number;
  signedInPlayers: number;
  newPlayers: number;
  returningPlayers: number;
  // Distinct counted players over the 28 days ending at this week's end (or
  // at `now` for the current week). A rolling MAU sampled once per week.
  activePlayers28d: number;
  // Human games this week with at least one guest seat: the only guest figure
  // the database can give.
  guestGames: number;
  newAccounts: number;
  // Puzzles started this week (a row per puzzle opened that got a move), not
  // people: every started row, with or without an identity.
  puzzleSessions: number;
  puzzleSolves: number;
  // Rated attempts by counted (not stats-excluded) accounts.
  puzzleAttempts: number;
  // Distinct counted people who started a puzzle this week: accounts plus
  // guest browsers (countedPuzzlePlayerRow). Zero before migration 177.
  puzzlePlayers: number;
  // Of those, the ones who had started a puzzle in an earlier week.
  returningPuzzlePlayers: number;
  studiesCreated: number;
  studyChaptersCreated: number;
  practiceSolves: number;
  /** Lobby chat lines. */
  chatLines: number;
  /** Chat in game rooms: the players' room and the spectators' room. */
  gameChatLines: number;
  dmMessages: number;
  // Correspondence seeks closed this week, by outcome (correspondence_seek_outcomes,
  // migration 165, dated by its close time `at`).
  seeksTaken: number;
  seeksExpired: number;
  seeksCancelled: number;
  seeksDeclined: number;
  newPatrons: number;
  eveGames: number;
  internalGames: number;
}

export const VARIANT_OUTCOME_DAYS = 90;

// Who wins, per variant. `botGames` is the n for the human/bot split (pve games
// with a bot seat); `moverGames` is the n for the first/second mover split
// (games with a recorded move-played event). First mover is the colour of the
// room's first move-played event, second mover the first colour after it.
// Draws and other results fall in neither share.
// Counted games over the last `days` days, one row per variant.
export interface AdminVariantOutcomes {
  days: number;
  variants: AdminVariantOutcome[];
}

export interface AdminVariantOutcome {
  variant: string;
  games: number;
  botGames: number;
  humanWins: number;
  botWins: number;
  moverGames: number;
  firstMoverWins: number;
  secondMoverWins: number;
}

export interface AdminMetricsEngines {
  eveGames: number;
  eveGamesLast7d: number;
  importedGames: number;
  manualGames: number;
  // Completed human games with a seat held by a stats-excluded account (the
  // operator's own). Left out of every count above this block.
  internalGames: number;
  internalGamesLast7d: number;
  // Completed human games before STATS_COUNTED_FROM with no excluded seat:
  // the operator's pre-launch guest-seat testing, unreachable by any flag.
  preLaunchGames: number;
  // Completed human games since launch, no excluded seat, that ended before
  // both sides had moved: opened a bot game and resigned or left.
  shortGames: number;
  countedFrom: string;
  minCountedPlies: number;
  eveByVariant: Record<string, number>;
}

export interface AdminMetrics {
  generatedAt: string;
  weekCount: number;
  accounts: number;
  accountsLast7d: number;
  accountsLast30d: number;
  humanGames: number;
  humanGamesLast7d: number;
  gamePace: {
    thisWeekSoFar: number;
    lastWeekSamePoint: number;
    lastWeekTotal: number;
  };
  publicHumanGames: number;
  activePlayers28d: number;
  previousActivePlayers28d: number;
  activePatrons: number;
  // Correspondence seeks open at `now` (not expired), by counted creators.
  openCorrespondenceSeeks: number;
  humanGamesByVariant: Record<string, number>;
  // Counted games split by mode, same filter as humanGamesByVariant. Admin
  // only: /api/stats/public carries no per-mode split (decided 2026-12-02).
  humanGamesByMode: { pvp: number; pve: number };
  weekly: AdminMetricsWeek[];
  retentionCohorts: AdminRetentionCohort[];
  guestSignInConversion?: GuestSignInWeek[];
  // The sign-in headline (#1323): accounts and guest browsers playing each
  // UTC Monday week, and the share signed in.
  signedInPlayers?: SignedInPlayersWeek[];
  loginEmailDelivery: LoginEmailDeliveryMetrics;
  engines: AdminMetricsEngines;
}

export type AdminMetricsOptions = {
  now?: Date;
  weeks?: number;
};

type Queryable = { query: <R>(text: string, params?: unknown[]) => Promise<{ rows: R[] }> };

// These fragments assume `games g` and `game_participants p`; the exclusion
// of flagged accounts and devices lives inside them.
const HUMAN_GAME = countedHumanGame('g');
const PLAYER_SEAT = countedPlayerSeat('p');
const SIGNED_IN_SEAT = countedAccountSeat('p');
const PUZZLE_PLAYER_ROW = countedPuzzlePlayerRow('q');
const INTERNAL_GAME = internalHumanGame('g');
const EXCLUDED_SEAT = excludedFromStats('g');
const PRE_LAUNCH_GAME = preLaunchHumanGame('g');
const SHORT_GAME = shortHumanGame('g');
const SINCE_LAUNCH = sinceLaunch('g');
// The weekly by-mode scan shares one pass over completed rows with EvE, so it
// spells the human filter out of the same fragments countedHumanGame is built
// from; EvE rows carry no ply floor (an engine game is the ladder, not play).
const COUNTED_ROW = `NOT ${EXCLUDED_SEAT} AND ${SINCE_LAUNCH} AND (g.mode = 'eve' OR ${bothSidesMoved('g')})`;
// Start of the oldest week in the window; $1 is `now`, $2 the week count.
const WINDOW_START = `date_trunc('week', $1::timestamptz) - ($2::int - 1) * INTERVAL '1 week'`;

// One run at a time: a reload or a second tab joins the run already going
// instead of starting the same queries again, and a result younger than keepMs
// is handed back as it is. A failed run is not kept.
export function sharedRun<T>(
  load: () => Promise<T>,
  keepMs = 0,
  clock: () => number = Date.now,
): () => Promise<T> {
  let run: Promise<T> | null = null;
  let kept: { value: T; until: number } | null = null;
  return () => {
    if (kept && clock() < kept.until) return Promise.resolve(kept.value);
    run ??= load()
      .then((value) => {
        if (keepMs > 0) kept = { value, until: clock() + keepMs };
        return value;
      })
      .finally(() => {
        run = null;
      });
    return run;
  };
}

// Every Ops tab asks for these numbers.
export const getCurrentAdminMetrics = sharedRun<AdminMetrics>(() => getAdminMetrics());

// Who moved first is read from the events of every counted game in the window,
// so this takes half a minute. It has its own request and its own hour-long
// copy; no other number waits for it.
export const getCurrentVariantOutcomes = sharedRun<AdminVariantOutcomes>(
  () => getVariantOutcomes(),
  60 * 60_000,
);

export async function getAdminMetrics(options: AdminMetricsOptions = {}): Promise<AdminMetrics> {
  const now = options.now ?? new Date();
  const weeks = options.weeks ?? ADMIN_METRICS_WEEKS;
  const pool = getPool() as unknown as Queryable;

  const [
    axis,
    headline,
    engines,
    gamesByWeek,
    playersByWeek,
    mauByWeek,
    activity,
    puzzlePlayersByWeek,
    retentionCohorts,
    loginEmailDelivery,
    gamePace,
    guestSignInConversion,
    signedInPlayers,
    pvpByTimeClass,
  ] = await Promise.all([
    weekAxis(pool, now, weeks),
    collectHeadline(pool, now),
    collectEngines(pool, now),
    collectGamesByWeek(pool, now, weeks),
    collectPlayersByWeek(pool, now, weeks),
    collectActive28dByWeek(pool, now, weeks),
    collectActivityByWeek(pool, now, weeks),
    collectPuzzlePlayersByWeek(pool, now, weeks),
    collectRetentionCohorts(pool, now, weeks),
    getLoginEmailDeliveryMetrics(now),
    collectGamePace(pool, now),
    getWeeklyGuestSignIns({ now, weeks }),
    getWeeklySignedInPlayers({ now, weeks }),
    collectPvpTimeClassByWeek(pool, now, weeks),
  ]);

  const weekly = axis.map((weekStart): AdminMetricsWeek => {
    const games = gamesByWeek.get(weekStart);
    const players = playersByWeek.get(weekStart);
    const act = activity.get(weekStart);
    const puzzlePlayers = puzzlePlayersByWeek.get(weekStart);
    const pvpClass = (timeClass: GameTimeClass) => pvpByTimeClass.get(weekStart)?.[timeClass] ?? 0;
    return {
      weekStart,
      humanGames: (games?.pvp ?? 0) + (games?.pve ?? 0),
      pvpGames: games?.pvp ?? 0,
      pveGames: games?.pve ?? 0,
      pvpBullet: pvpClass('bullet'),
      pvpBlitz: pvpClass('blitz'),
      pvpRapid: pvpClass('rapid'),
      pvpClassical: pvpClass('classical'),
      pvpCorrespondence: pvpClass('correspondence'),
      pvpUntimed: pvpClass('untimed'),
      players: players?.players ?? 0,
      signedInPlayers: players?.signedIn ?? 0,
      newPlayers: players?.newPlayers ?? 0,
      returningPlayers: (players?.players ?? 0) - (players?.newPlayers ?? 0),
      activePlayers28d: mauByWeek.get(weekStart) ?? 0,
      guestGames: games?.guest ?? 0,
      newAccounts: act?.newAccounts ?? 0,
      puzzleSessions: act?.puzzleSessions ?? 0,
      puzzleSolves: act?.puzzleSolves ?? 0,
      puzzleAttempts: act?.puzzleAttempts ?? 0,
      puzzlePlayers: puzzlePlayers?.players ?? 0,
      returningPuzzlePlayers: puzzlePlayers?.returning ?? 0,
      studiesCreated: act?.studiesCreated ?? 0,
      studyChaptersCreated: act?.studyChaptersCreated ?? 0,
      practiceSolves: act?.practiceSolves ?? 0,
      chatLines: act?.chatLines ?? 0,
      gameChatLines: act?.gameChatLines ?? 0,
      dmMessages: act?.dmMessages ?? 0,
      seeksTaken: act?.seeksTaken ?? 0,
      seeksExpired: act?.seeksExpired ?? 0,
      seeksCancelled: act?.seeksCancelled ?? 0,
      seeksDeclined: act?.seeksDeclined ?? 0,
      newPatrons: act?.newPatrons ?? 0,
      eveGames: games?.eve ?? 0,
      internalGames: games?.internal ?? 0,
    };
  });

  return {
    generatedAt: now.toISOString(),
    weekCount: weeks,
    ...headline,
    weekly,
    retentionCohorts,
    guestSignInConversion,
    signedInPlayers,
    loginEmailDelivery,
    gamePace,
    engines,
  };
}

// Pace uses Pacific calendar weeks, like /stats. Subtract the week in local
// wall time before converting the bounds to instants: 168 elapsed hours is
// not the same weekday and time when a daylight-saving transition intervenes.
async function collectGamePace(db: Queryable, now: Date): Promise<AdminMetrics['gamePace']> {
  const result = await db.query<{
    this_week: number;
    last_week_same_point: number;
    last_week_total: number;
  }>(
    `WITH local AS (
       SELECT $1::timestamptz AT TIME ZONE '${SITE_STATS_TIME_ZONE}' AS now
     ), bounds AS (
       SELECT
         date_trunc('week', now) AT TIME ZONE '${SITE_STATS_TIME_ZONE}' AS week_start,
         (date_trunc('week', now) - INTERVAL '1 week') AT TIME ZONE '${SITE_STATS_TIME_ZONE}' AS last_week_start,
         (now - INTERVAL '1 week') AT TIME ZONE '${SITE_STATS_TIME_ZONE}' AS last_week_same_point
       FROM local
     )
     SELECT
       count(*) FILTER (WHERE g.ended_at >= b.week_start)::int AS this_week,
       count(*) FILTER (WHERE g.ended_at < b.last_week_same_point)::int AS last_week_same_point,
       count(*) FILTER (WHERE g.ended_at < b.week_start)::int AS last_week_total
     FROM games g CROSS JOIN bounds b
     WHERE ${HUMAN_GAME}
       AND g.ended_at >= b.last_week_start AND g.ended_at < $1::timestamptz`,
    [now],
  );
  const row = result.rows[0];
  return {
    thisWeekSoFar: row?.this_week ?? 0,
    lastWeekSamePoint: row?.last_week_same_point ?? 0,
    lastWeekTotal: row?.last_week_total ?? 0,
  };
}

// First-game cohorts use the full counted history before applying the display
// window. Otherwise an established player's first game IN the window would
// incorrectly make them new. Identity is the same account/browser pair used
// by the other player metrics; no ids leave this aggregate query.
async function collectRetentionCohorts(
  db: Queryable,
  now: Date,
  weeks: number,
): Promise<AdminRetentionCohort[]> {
  const result = await db.query<{
    week: string;
    segment: AdminRetentionCohort['segment'];
    players: number;
    return_week: number;
    returned: number | null;
  }>(
    `WITH human AS (
       SELECT p.subject_type, p.subject_id, g.room_id, g.variant,
              g.ended_at AT TIME ZONE 'UTC' AS ended_at
       FROM game_participants p
       JOIN games g ON g.room_id = p.game_id
       WHERE ${PLAYER_SEAT} AND ${HUMAN_GAME} AND g.ended_at < $1::timestamptz
     ),
     first_game AS (
       SELECT DISTINCT ON (subject_type, subject_id)
         subject_type, subject_id, variant, date_trunc('week', ended_at) AS week
       FROM human
       ORDER BY subject_type, subject_id, ended_at, room_id
     ),
     members AS (
       SELECT f.subject_type, f.subject_id, f.week, s.segment
       FROM first_game f
       CROSS JOIN LATERAL (VALUES ('all'),
         (CASE WHEN f.variant = 'jieqi' THEN 'jieqi' ELSE 'other' END)) s(segment)
       WHERE f.week >= date_trunc('week', $1::timestamptz AT TIME ZONE 'UTC')
         - ($2::int - 1) * INTERVAL '1 week'
     ),
     cohorts AS (
       SELECT week, segment, count(*)::int AS players FROM members GROUP BY week, segment
     ),
     player_weeks AS (
       SELECT DISTINCT subject_type, subject_id, date_trunc('week', ended_at) AS week FROM human
     ),
     returned AS (
       SELECT m.week, m.segment, p.week AS return_week, count(*)::int AS players
       FROM members m JOIN player_weeks p USING (subject_type, subject_id)
       WHERE p.week > m.week
       GROUP BY m.week, m.segment, p.week
     )
     SELECT c.week::date::text AS week, c.segment, c.players, w.n AS return_week,
       CASE WHEN c.week + (w.n + 1) * INTERVAL '1 week'
                   <= ($1::timestamptz AT TIME ZONE 'UTC')
         THEN coalesce(r.players, 0) ELSE NULL END AS returned
     FROM cohorts c CROSS JOIN generate_series(1, greatest(4, $2::int - 1)) w(n)
     LEFT JOIN returned r ON r.week = c.week AND r.segment = c.segment
       AND r.return_week = c.week + w.n * INTERVAL '1 week'
     ORDER BY c.week DESC, c.segment, w.n`,
    [now, weeks],
  );
  const cohorts = new Map<string, AdminRetentionCohort>();
  for (const row of result.rows) {
    const key = `${row.week}:${row.segment}`;
    let cohort = cohorts.get(key);
    if (!cohort) {
      cohort = { weekStart: row.week, segment: row.segment, players: row.players, returns: [] };
      cohorts.set(key, cohort);
    }
    cohort.returns.push({
      week: row.return_week,
      returned: row.returned,
      percentage: row.returned === null ? null : (100 * row.returned) / row.players,
    });
  }
  return [...cohorts.values()];
}

// Monday-start weeks, oldest first, ending with the week containing `now`.
async function weekAxis(db: Queryable, now: Date, weeks: number): Promise<string[]> {
  const result = await db.query<{ week: Date | string }>(
    `SELECT generate_series(
       ${WINDOW_START},
       date_trunc('week', $1::timestamptz),
       INTERVAL '1 week'
     )::date::text AS week`,
    [now, weeks],
  );
  return result.rows.map((row) => isoDate(row.week));
}

async function collectHeadline(
  db: Queryable,
  now: Date,
): Promise<
  Pick<
    AdminMetrics,
    | 'accounts'
    | 'accountsLast7d'
    | 'accountsLast30d'
    | 'humanGames'
    | 'humanGamesLast7d'
    | 'publicHumanGames'
    | 'activePlayers28d'
    | 'previousActivePlayers28d'
    | 'activePatrons'
    | 'openCorrespondenceSeeks'
    | 'humanGamesByVariant'
    | 'humanGamesByMode'
  >
> {
  const [scalar, byVariant, byMode] = await Promise.all([
    db.query<{
      accounts: number;
      accounts_last7d: number;
      accounts_last30d: number;
      human_games: number;
      human_games_last7d: number;
      public_human_games: number;
      active_28d: number;
      previous_active_28d: number;
      active_patrons: number;
      open_seeks: number;
    }>(
      `WITH human_players AS (
         SELECT p.subject_type, p.subject_id, g.ended_at
         FROM game_participants p
         JOIN games g ON g.room_id = p.game_id
         WHERE ${PLAYER_SEAT} AND ${HUMAN_GAME}
           AND g.ended_at >= $1::timestamptz - INTERVAL '56 days'
           AND g.ended_at < $1::timestamptz
       )
       SELECT
         (SELECT count(*) FROM users WHERE ${COUNTED_USER})::int AS accounts,
         (SELECT count(*) FROM users WHERE ${COUNTED_USER}
            AND created_at > $1::timestamptz - INTERVAL '7 days')::int AS accounts_last7d,
         (SELECT count(*) FROM users WHERE ${COUNTED_USER}
            AND created_at > $1::timestamptz - INTERVAL '30 days')::int AS accounts_last30d,
         (SELECT count(*) FROM games g WHERE ${HUMAN_GAME})::int AS human_games,
         (SELECT count(*) FROM games g WHERE ${HUMAN_GAME}
            AND ended_at > $1::timestamptz - INTERVAL '7 days')::int AS human_games_last7d,
         (SELECT count(*) FROM games g WHERE ${HUMAN_GAME}
            AND visibility = 'public')::int AS public_human_games,
         (SELECT count(DISTINCT (subject_type, subject_id)) FROM human_players
            WHERE ended_at >= $1::timestamptz - INTERVAL '28 days')::int AS active_28d,
         (SELECT count(DISTINCT (subject_type, subject_id)) FROM human_players
            WHERE ended_at < $1::timestamptz - INTERVAL '28 days')::int AS previous_active_28d,
         (SELECT count(DISTINCT account_id) FROM patron_subscriptions
            WHERE ${patronQualifyingRowSql('$2', '$1')})::int AS active_patrons,
         (SELECT count(*) FROM correspondence_seeks
            WHERE created_at < $1::timestamptz
              AND (expires_at IS NULL OR expires_at > $1::timestamptz)
              AND ${countedAuthor('creator_user_id')})::int AS open_seeks`,
      [now, PATRON_ACTIVE_STATUSES],
    ),
    db.query<{ variant: string; n: number }>(
      `SELECT variant, count(*)::int AS n FROM games g WHERE ${HUMAN_GAME}
       GROUP BY variant ORDER BY n DESC, variant ASC`,
    ),
    db.query<{ mode: 'pvp' | 'pve'; n: number }>(
      `SELECT mode, count(*)::int AS n FROM games g WHERE ${HUMAN_GAME} GROUP BY mode`,
    ),
  ]);
  const modeCount = (mode: 'pvp' | 'pve') => byMode.rows.find((r) => r.mode === mode)?.n ?? 0;
  const row = scalar.rows[0];
  return {
    accounts: row?.accounts ?? 0,
    accountsLast7d: row?.accounts_last7d ?? 0,
    accountsLast30d: row?.accounts_last30d ?? 0,
    humanGames: row?.human_games ?? 0,
    humanGamesLast7d: row?.human_games_last7d ?? 0,
    publicHumanGames: row?.public_human_games ?? 0,
    activePlayers28d: row?.active_28d ?? 0,
    previousActivePlayers28d: row?.previous_active_28d ?? 0,
    activePatrons: row?.active_patrons ?? 0,
    openCorrespondenceSeeks: row?.open_seeks ?? 0,
    humanGamesByVariant: Object.fromEntries(byVariant.rows.map((r) => [r.variant, r.n])),
    humanGamesByMode: { pvp: modeCount('pvp'), pve: modeCount('pve') },
  };
}

// Counted games in the window ending at `now`, by variant: who wins bot games
// (the person or the bot) and whether moving first wins. A seat wins on its
// colour's result (seatWonGame); the mover colours come from the room's
// move-played events, so a variant whose first colour is not white (red in
// xiangqi, the flipper in banqi) needs no table of its own. A game with an undo,
// or one the bot lost by failing to move, counts as a game and in neither share.
export async function getVariantOutcomes(now = new Date()): Promise<AdminVariantOutcomes> {
  const db = getPool() as unknown as Queryable;
  const botGame = `g.mode = 'pve' AND EXISTS (
    SELECT 1 FROM game_participants bp WHERE bp.game_id = g.room_id AND ${botSeat('bp')})
    AND NOT ${usedUndo('g')} AND NOT ${botFailedToMove('g')}`;
  const humanWon = `EXISTS (
    SELECT 1 FROM game_participants hp WHERE hp.game_id = g.room_id
      AND NOT ${botSeat('hp')} AND ${seatWonGame('hp', 'g')})`;
  const botWon = `EXISTS (
    SELECT 1 FROM game_participants wp WHERE wp.game_id = g.room_id
      AND ${botSeat('wp')} AND ${seatWonGame('wp', 'g')})`;
  const result = await db.query<{
    variant: string;
    games: number;
    bot_games: number;
    human_wins: number;
    bot_wins: number;
    mover_games: number;
    first_mover_wins: number;
    second_mover_wins: number;
  }>(
    `SELECT g.variant,
       count(*)::int AS games,
       count(*) FILTER (WHERE ${botGame})::int AS bot_games,
       count(*) FILTER (WHERE ${botGame} AND ${humanWon})::int AS human_wins,
       count(*) FILTER (WHERE ${botGame} AND ${botWon})::int AS bot_wins,
       count(*) FILTER (WHERE fm.color IS NOT NULL)::int AS mover_games,
       count(*) FILTER (WHERE g.result = fm.color || '-wins')::int AS first_mover_wins,
       count(*) FILTER (WHERE g.result = sm.color || '-wins')::int AS second_mover_wins
     FROM games g
     LEFT JOIN LATERAL (
       SELECT e.payload->>'color' AS color FROM events e
       WHERE e.room_id = g.room_id AND e.type = 'move-played' AND NOT ${usedUndo('g')}
         AND NOT ${botFailedToMove('g')}
       ORDER BY e.seq LIMIT 1
     ) fm ON true
     LEFT JOIN LATERAL (
       SELECT e.payload->>'color' AS color FROM events e
       WHERE e.room_id = g.room_id AND e.type = 'move-played'
         AND e.payload->>'color' IS DISTINCT FROM fm.color
       ORDER BY e.seq LIMIT 1
     ) sm ON fm.color IS NOT NULL
     WHERE ${HUMAN_GAME}
       AND g.ended_at >= $1::timestamptz - $2::int * INTERVAL '1 day'
       AND g.ended_at < $1::timestamptz
     GROUP BY g.variant
     ORDER BY games DESC, g.variant ASC`,
    [now, VARIANT_OUTCOME_DAYS],
  );
  const variants = result.rows.map((r) => ({
    variant: r.variant,
    games: r.games,
    botGames: r.bot_games,
    humanWins: r.human_wins,
    botWins: r.bot_wins,
    moverGames: r.mover_games,
    firstMoverWins: r.first_mover_wins,
    secondMoverWins: r.second_mover_wins,
  }));
  return { days: VARIANT_OUTCOME_DAYS, variants };
}

async function collectEngines(db: Queryable, now: Date): Promise<AdminMetricsEngines> {
  const [scalar, byVariant] = await Promise.all([
    db.query<{
      eve_games: number;
      eve_games_last7d: number;
      imported_games: number;
      manual_games: number;
      internal_games: number;
      internal_games_last7d: number;
      pre_launch_games: number;
      short_games: number;
    }>(
      `SELECT
         count(*) FILTER (WHERE g.mode = 'eve')::int AS eve_games,
         count(*) FILTER (WHERE g.mode = 'eve'
           AND g.ended_at > $1::timestamptz - INTERVAL '7 days')::int AS eve_games_last7d,
         count(*) FILTER (WHERE g.mode = 'imported')::int AS imported_games,
         count(*) FILTER (WHERE g.mode = 'manual')::int AS manual_games,
         count(*) FILTER (WHERE ${INTERNAL_GAME})::int AS internal_games,
         count(*) FILTER (WHERE ${INTERNAL_GAME}
           AND g.ended_at > $1::timestamptz - INTERVAL '7 days')::int AS internal_games_last7d,
         count(*) FILTER (WHERE ${PRE_LAUNCH_GAME})::int AS pre_launch_games,
         count(*) FILTER (WHERE ${SHORT_GAME})::int AS short_games
       FROM games g
       WHERE g.status = 'completed'`,
      [now],
    ),
    db.query<{ variant: string; n: number }>(
      `SELECT variant, count(*)::int AS n FROM games
       WHERE status = 'completed' AND mode = 'eve'
       GROUP BY variant ORDER BY n DESC, variant ASC`,
    ),
  ]);
  const row = scalar.rows[0];
  return {
    eveGames: row?.eve_games ?? 0,
    eveGamesLast7d: row?.eve_games_last7d ?? 0,
    importedGames: row?.imported_games ?? 0,
    manualGames: row?.manual_games ?? 0,
    internalGames: row?.internal_games ?? 0,
    internalGamesLast7d: row?.internal_games_last7d ?? 0,
    preLaunchGames: row?.pre_launch_games ?? 0,
    shortGames: row?.short_games ?? 0,
    countedFrom: STATS_COUNTED_FROM,
    minCountedPlies: MIN_COUNTED_PLIES,
    eveByVariant: Object.fromEntries(byVariant.rows.map((r) => [r.variant, r.n])),
  };
}

async function collectGamesByWeek(
  db: Queryable,
  now: Date,
  weeks: number,
): Promise<
  Map<string, { pvp: number; pve: number; eve: number; guest: number; internal: number }>
> {
  // Human-mode rows split into counted (no excluded seat) and internal; EvE
  // rows are never internal. `guest` is counted rows with a guest seat.
  const result = await db.query<{
    week: Date | string;
    mode: string;
    n: number;
    guest: number;
    internal: number;
  }>(
    `SELECT date_trunc('week', g.ended_at)::date::text AS week, g.mode,
            count(*) FILTER (WHERE ${COUNTED_ROW})::int AS n,
            count(*) FILTER (WHERE ${COUNTED_ROW} AND EXISTS (
              SELECT 1 FROM game_participants p
              WHERE p.game_id = g.room_id AND p.subject_type = 'guest'
            ))::int AS guest,
            count(*) FILTER (WHERE g.mode <> 'eve' AND ${EXCLUDED_SEAT})::int AS internal
     FROM games g
     WHERE g.status = 'completed' AND g.mode IN ('pvp', 'pve', 'eve')
       AND g.ended_at >= ${WINDOW_START} AND g.ended_at < $1::timestamptz
     GROUP BY week, g.mode`,
    [now, weeks],
  );
  const out = new Map<
    string,
    { pvp: number; pve: number; eve: number; guest: number; internal: number }
  >();
  for (const row of result.rows) {
    const key = isoDate(row.week);
    const entry = out.get(key) ?? { pvp: 0, pve: 0, eve: 0, guest: 0, internal: 0 };
    if (row.mode === 'pvp') entry.pvp = row.n;
    else if (row.mode === 'pve') entry.pve = row.n;
    else if (row.mode === 'eve') entry.eve = row.n;
    if (row.mode !== 'eve') {
      entry.guest += row.guest;
      entry.internal += row.internal;
    }
    out.set(key, entry);
  }
  return out;
}

// Counted PvP games per week by the clock's speed class (gameTimeClass).
// Same week keys as collectGamesByWeek.
export async function collectPvpTimeClassByWeek(
  db: Queryable,
  now: Date,
  weeks: number,
): Promise<Map<string, Record<GameTimeClass, number>>> {
  const result = await db.query<{ week: Date | string; time_class: GameTimeClass; n: number }>(
    `SELECT date_trunc('week', g.ended_at)::date::text AS week,
            ${gameTimeClass('g')} AS time_class, count(*)::int AS n
     FROM games g
     WHERE ${countedPvpGame('g')}
       AND g.ended_at >= ${WINDOW_START} AND g.ended_at < $1::timestamptz
     GROUP BY 1, 2`,
    [now, weeks],
  );
  const out = new Map<string, Record<GameTimeClass, number>>();
  for (const row of result.rows) {
    const key = isoDate(row.week);
    const entry =
      out.get(key) ??
      (Object.fromEntries(GAME_TIME_CLASSES.map((timeClass) => [timeClass, 0])) as Record<
        GameTimeClass,
        number
      >);
    entry[row.time_class] = row.n;
    out.set(key, entry);
  }
  return out;
}

// A player is "new" in the week of their first completed human game ever,
// not just within the window, so the first week of the window does not read
// as an all-new cohort.
async function collectPlayersByWeek(
  db: Queryable,
  now: Date,
  weeks: number,
): Promise<Map<string, { players: number; signedIn: number; newPlayers: number }>> {
  const result = await db.query<{
    week: Date | string;
    players: number;
    signed_in: number;
    new_players: number;
  }>(
    `WITH human AS (
       SELECT p.subject_type, p.subject_id, g.ended_at
       FROM game_participants p
       JOIN games g ON g.room_id = p.game_id
       WHERE ${PLAYER_SEAT} AND ${HUMAN_GAME}
     ),
     first_seen AS (
       SELECT subject_type, subject_id, date_trunc('week', min(ended_at))::date::text AS first_week
       FROM human
       GROUP BY subject_type, subject_id
     ),
     weekly AS (
       SELECT DISTINCT date_trunc('week', ended_at)::date::text AS week, subject_type, subject_id
       FROM human
       WHERE ended_at >= ${WINDOW_START} AND ended_at < $1::timestamptz
     )
     SELECT w.week,
       count(*)::int AS players,
       count(*) FILTER (WHERE w.subject_type = 'user')::int AS signed_in,
       count(*) FILTER (WHERE f.first_week = w.week)::int AS new_players
     FROM weekly w
     JOIN first_seen f USING (subject_type, subject_id)
     GROUP BY w.week`,
    [now, weeks],
  );
  return new Map(
    result.rows.map((row) => [
      isoDate(row.week),
      { players: row.players, signedIn: row.signed_in, newPlayers: row.new_players },
    ]),
  );
}

// Rolling 28-day distinct counted players, sampled at each week's end (the
// current week samples at `now`). One correlated count per week; fine at this
// table size, revisit if games passes a few hundred thousand rows.
async function collectActive28dByWeek(
  db: Queryable,
  now: Date,
  weeks: number,
): Promise<Map<string, number>> {
  const result = await db.query<{ week: Date | string; n: number }>(
    `WITH weeks AS (
       SELECT generate_series(
         ${WINDOW_START},
         date_trunc('week', $1::timestamptz),
         INTERVAL '1 week'
       ) AS week_start
     )
     SELECT weeks.week_start::date::text AS week,
       (SELECT count(DISTINCT (p.subject_type, p.subject_id))
          FROM game_participants p
          JOIN games g ON g.room_id = p.game_id
          WHERE ${PLAYER_SEAT} AND ${HUMAN_GAME}
            AND g.ended_at < LEAST(weeks.week_start + INTERVAL '1 week', $1::timestamptz)
            AND g.ended_at >= LEAST(weeks.week_start + INTERVAL '1 week', $1::timestamptz)
                              - INTERVAL '28 days')::int AS n
     FROM weeks
     ORDER BY weeks.week_start`,
    [now, weeks],
  );
  return new Map(result.rows.map((row) => [isoDate(row.week), row.n]));
}

// Distinct counted people who started a puzzle each week (moved at least once:
// a landing page opens a puzzle for every visitor, so an open is not play),
// and how many of them had started one in an earlier week. Same shape as
// collectPlayersByWeek: first_seen is over all time, not just the window.
async function collectPuzzlePlayersByWeek(
  db: Queryable,
  now: Date,
  weeks: number,
): Promise<Map<string, { players: number; returning: number }>> {
  const result = await db.query<{ week: Date | string; players: number; returning: number }>(
    `WITH puzzle AS (
       SELECT ${puzzlePlayerKind('q')} AS kind, ${puzzlePlayerId('q')} AS id, q.started_at
       FROM puzzle_quality_sessions q
       WHERE q.started_at IS NOT NULL AND q.started_at < $1::timestamptz
         AND ${PUZZLE_PLAYER_ROW}
     ),
     first_seen AS (
       SELECT kind, id, date_trunc('week', min(started_at))::date::text AS first_week
       FROM puzzle
       GROUP BY kind, id
     ),
     weekly AS (
       SELECT DISTINCT date_trunc('week', started_at)::date::text AS week, kind, id
       FROM puzzle
       WHERE started_at >= ${WINDOW_START}
     )
     SELECT w.week,
       count(*)::int AS players,
       count(*) FILTER (WHERE f.first_week < w.week)::int AS returning
     FROM weekly w
     JOIN first_seen f USING (kind, id)
     GROUP BY w.week`,
    [now, weeks],
  );
  return new Map(
    result.rows.map((row) => [
      isoDate(row.week),
      { players: row.players, returning: row.returning },
    ]),
  );
}

type ActivityWeek = {
  newAccounts: number;
  puzzleSessions: number;
  puzzleSolves: number;
  puzzleAttempts: number;
  studiesCreated: number;
  studyChaptersCreated: number;
  practiceSolves: number;
  /** Lobby chat lines. */
  chatLines: number;
  /** Chat in game rooms: the players' room and the spectators' room. */
  gameChatLines: number;
  dmMessages: number;
  seeksTaken: number;
  seeksExpired: number;
  seeksCancelled: number;
  seeksDeclined: number;
  newPatrons: number;
};

const VISIBLE_CHAT_LINE = 'hidden_at IS NULL AND shadow = false';

// One UNION of per-table weekly counts rather than eleven round trips. Each
// arm is (week, metric, n); the map is assembled here.
async function collectActivityByWeek(
  db: Queryable,
  now: Date,
  weeks: number,
): Promise<Map<string, ActivityWeek>> {
  const arm = (metric: string, table: string, column: string, where = 'true') =>
    `SELECT date_trunc('week', ${column})::date::text AS week, '${metric}' AS metric, count(*)::int AS n
     FROM ${table}
     WHERE ${where} AND ${column} >= ${WINDOW_START} AND ${column} < $1::timestamptz
     GROUP BY week`;
  const result = await db.query<{ week: Date | string; metric: keyof ActivityWeek; n: number }>(
    [
      arm('newAccounts', 'users', 'created_at', COUNTED_USER),
      // Puzzles started. The session id is minted per puzzle opened, so the
      // distinct count is a row count: one person starting five puzzles is
      // five. People are puzzlePlayers (collectPuzzlePlayersByWeek).
      `SELECT date_trunc('week', started_at)::date::text AS week, 'puzzleSessions' AS metric,
              count(DISTINCT session_id)::int AS n
       FROM puzzle_quality_sessions
       WHERE started_at IS NOT NULL
         AND started_at >= ${WINDOW_START} AND started_at < $1::timestamptz
       GROUP BY week`,
      arm('puzzleSolves', 'puzzle_quality_sessions', 'completed_at', `outcome = 'solved'`),
      arm('puzzleAttempts', 'puzzle_attempts', 'created_at', countedAuthor('user_id')),
      // Studies and chapters count by the study's owner, DMs by their sender:
      // until 2026-12-02 these arms counted every account, and the operator's
      // and QA accounts' studies were most of the chart.
      arm('studiesCreated', 'studies', 'created_at', countedAuthor('studies.owner_id')),
      arm(
        'studyChaptersCreated',
        'study_chapters',
        'created_at',
        countedAuthor('(SELECT cs.owner_id FROM studies cs WHERE cs.id = study_chapters.study_id)'),
      ),
      arm('practiceSolves', 'practice_progress', 'solved_at'),
      // Chat by room kind (routes/chat.ts names rooms 'lobby', 'player:<room>',
      // 'game:<room>', 'study:<id>', 'broadcast:<slug>'). Lobby and game rooms
      // are separate series; study and broadcast chat are neither. Until
      // 2026-10-08 one unfiltered arm reported every room as "Lobby chat".
      arm(
        'chatLines',
        'chat_lines',
        'created_at',
        `room = 'lobby' AND ${VISIBLE_CHAT_LINE} AND ${countedAuthor('author_account_id')}`,
      ),
      arm(
        'gameChatLines',
        'chat_lines',
        'created_at',
        `(room LIKE 'player:%' OR room LIKE 'game:%') AND ${VISIBLE_CHAT_LINE}
         AND ${countedAuthor('author_account_id')}`,
      ),
      arm('dmMessages', 'dm_messages', 'created_at', countedAuthor('dm_messages.sender_id')),
      // Seeks by how they closed. The seek row itself is deleted on accept,
      // cancel, decline and expiry, so counting correspondence_seeks by
      // created_at (the arm here until 2026-12-02) saw only the still-open ones.
      `SELECT date_trunc('week', at)::date::text AS week,
              CASE outcome WHEN 'taken' THEN 'seeksTaken' WHEN 'expired' THEN 'seeksExpired'
                WHEN 'cancelled' THEN 'seeksCancelled' WHEN 'declined' THEN 'seeksDeclined' END
                AS metric,
              count(*)::int AS n
       FROM correspondence_seek_outcomes
       WHERE outcome IN ('taken', 'expired', 'cancelled', 'declined')
         AND ${countedAuthor('creator_user_id')}
         AND at >= ${WINDOW_START} AND at < $1::timestamptz
       GROUP BY week, outcome`,
      arm('newPatrons', 'users', 'patron_since', `patron_since IS NOT NULL AND ${COUNTED_USER}`),
    ].join('\nUNION ALL\n'),
    [now, weeks],
  );
  const out = new Map<string, ActivityWeek>();
  for (const row of result.rows) {
    const key = isoDate(row.week);
    const entry = out.get(key) ?? {
      newAccounts: 0,
      puzzleSessions: 0,
      puzzleSolves: 0,
      puzzleAttempts: 0,
      studiesCreated: 0,
      studyChaptersCreated: 0,
      practiceSolves: 0,
      chatLines: 0,
      gameChatLines: 0,
      dmMessages: 0,
      seeksTaken: 0,
      seeksExpired: 0,
      seeksCancelled: 0,
      seeksDeclined: 0,
      newPatrons: 0,
    };
    entry[row.metric] = row.n;
    out.set(key, entry);
  }
  return out;
}

// Every week column is cast to text in SQL so a non-UTC process (local dev on a
// laptop) cannot shift a Monday to the Sunday before it through a Date round
// trip. The Date branch is a guard for a driver type parser we do not set.
function isoDate(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value;
}
