// One definition of "a game that counts" for every aggregate surface: the
// public /stats page and the homepage number (persistence-site-stats.ts), the
// admin /metrics series (persistence-admin-metrics.ts), and the scheduled
// readout (persistence-mistboard-readout.ts). They used to each spell the
// filter out; three copies of `mode IN ('pvp', 'pve')` were fine until the
// filter grew a second clause.
//
// A counted game is a completed human game (people against people or a bot),
// finished on or after the public launch date, with no seat held by an
// account flagged `users.stats_excluded_at` (migration 136: the operator's
// own accounts, which had played half of all games). Engine-vs-engine and
// corpus modes were already out; excluded seats and the launch date are the
// same idea applied to accounts and to time. The games themselves are
// untouched: profiles, replays, and the /accounts roster still show them.
//
// The launch date exists because 197 of the 476 games that survived the
// account exclusion were guest-seat fog chess games from May 2026, played by
// the operator before accounts existed and before anyone else had found the
// site. A guest seat carries no identity, so no account flag can reach them;
// the date can. June 2026 had 16 guest games across six variants, which is
// what visitors look like. Set 2026-09-11.
//
// The ply floor exists because a room can reach status='completed' without
// anyone having played: a human who opens a bot game and resigns at ply 0,
// or leaves after the bot's opening move and forfeits 30 s later
// (termination 'abandonment', ply_count 1). Eleven duck xiangqi rows of the
// second shape landed on 2026-09-11 while the variant's move counter closed
// the pregame abort a ply early (fdd1ed4b). Both sides having moved is the
// boundary the room lifecycle itself uses for "a game is underway" (the
// abort window closes at moveNumber 2, the forfeit window opens there), so
// the count uses the same line: 25 of 324 counted games sat under it on
// 2026-09-12. Set 2026-09-12.

import {
  CHINESE_CHECKERS_SPEC_ID,
  DAY_MS,
  DAYS_PER_MOVE_OPTIONS,
  FFQ_BANQI_SPEC_ID,
  GAME_SPECS,
  type GameSpecId,
  GO_SPEC_ID,
  isPublicGameSpec,
  RETIRED_GAME_SPEC_IDS,
  TIME_CLASS_ESTIMATE_BANDS,
  type TimeClass,
} from '@mistboard/game';
import type { GameParticipantColor, GameResult } from './persistence-games.js';

// SQL counterpart of officialCorrespondenceDays, the pace check in bucketForGame.
// Missing or unofficial paces are live for this aggregate, never correspondence.
export function correspondenceGame(gamesAlias = 'g'): string {
  const allowances = DAYS_PER_MOVE_OPTIONS.map((days) => days * DAY_MS).join(', ');
  return `((${gamesAlias}.increment_ms = 0 AND ${gamesAlias}.initial_ms IN (${allowances})) IS TRUE)`;
}

// The speed class a game's clock falls in, for the reporting splits (readout,
// admin /metrics): timeClassForPace on the row's (initial_ms, increment_ms),
// fastest first. A day or more on the clock is a days-per-move allowance,
// which no live pace reaches (the same bound as persistence-games.ts
// timeClassSql), so it is 'correspondence'; a row with no clock is 'untimed'.
// Bands come from TIME_CLASS_ESTIMATE_BANDS, so a class edit there moves
// these splits with it. Set 2026-12-13.
export const GAME_TIME_CLASSES = [
  'bullet',
  'blitz',
  'rapid',
  'classical',
  'correspondence',
  'untimed',
] as const;
export type GameTimeClass = (typeof GAME_TIME_CLASSES)[number];

export function gameTimeClass(gamesAlias = 'g'): string {
  const g = gamesAlias;
  const estimate = `(${g}.initial_ms::bigint + 40 * ${g}.increment_ms::bigint)`;
  const live = (['bullet', 'blitz', 'rapid'] as const satisfies readonly TimeClass[]).map(
    (timeClass) =>
      `WHEN ${estimate} < ${TIME_CLASS_ESTIMATE_BANDS[timeClass].maxSeconds * 1000} THEN '${timeClass}'`,
  );
  return `(CASE WHEN ${g}.initial_ms IS NULL OR ${g}.increment_ms IS NULL THEN 'untimed'
    WHEN ${g}.initial_ms >= ${DAY_MS} THEN 'correspondence'
    ${live.join('\n    ')}
    ELSE 'classical' END)`;
}

export const STATS_COUNTED_FROM = '2026-06-01';
export const MIN_COUNTED_PLIES = 2;
// Keep this filter module loadable directly by native-TypeScript reporting
// scripts, without importing the server's unbuilt .js source graph.
export const INTERNAL_BANQI_CORPUS_ID = 'internal-banqi-provider';
export const RELEASE_SMOKE_CORPUS_ID = 'release-smoke';

// An excluded seat is a signed-in seat of a stats-excluded account, or a
// guest seat whose device id belongs to a browser such an account has used
// (stats_excluded_devices, migration 137). Participants alias must be the
// game_participants alias in the caller's query.
export function excludedSeat(participantsAlias: string): string {
  const p = participantsAlias;
  return `(
    (${p}.subject_type = 'user' AND EXISTS (
      SELECT 1 FROM users xu
      WHERE xu.id = ${p}.subject_id AND xu.stats_excluded_at IS NOT NULL
    ))
    OR (${p}.subject_type = 'guest' AND ${p}.subject_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM stats_excluded_devices xd WHERE xd.device_id = ${p}.subject_id
    ))
  )`;
}

// Some seat in the game is an excluded seat. Games alias must be the table
// alias in the caller's FROM clause.
export function excludedSeatExists(gamesAlias: string): string {
  return `EXISTS (
    SELECT 1 FROM game_participants xp
    WHERE xp.game_id = ${gamesAlias}.room_id AND ${excludedSeat('xp')}
  )`;
}

// A guest seat from a browser no stats-excluded account is known to have
// used: it has a device id (migration 137), the device is not in
// stats_excluded_devices (an excluded account connected to a live room or a
// puzzle from it, recorded since 2026-09-11), and no excluded account ever
// signed in on it (account_sessions.device_id, recorded since 2026-11-12,
// migration 196). Session rows are revoked, never deleted, so a sign-in stays
// evidence for good. Blind spot, by construction: a browser the excluded
// account never signed in on (a private window, a second browser profile, a
// cleared localStorage) carries a fresh device id and passes. Participants
// alias as above.
export function unlinkedGuestSeat(participantsAlias: string): string {
  const p = participantsAlias;
  return `(${p}.subject_type = 'guest' AND ${p}.subject_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM stats_excluded_devices ud WHERE ud.device_id = ${p}.subject_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM account_sessions us JOIN users uu ON uu.id = us.user_id
      WHERE us.device_id = ${p}.subject_id AND uu.stats_excluded_at IS NOT NULL
    ))`;
}

// A seat that makes an excluded account's game count: a signed-in account
// that is not excluded, or an unlinked guest browser.
function personOpposite(participantsAlias: string): string {
  return `(${countedAccountSeat(participantsAlias)} OR ${unlinkedGuestSeat(participantsAlias)})`;
}

// The operator playing real people: a pvp room where every seat is either an
// excluded seat or a person opposite (personOpposite), and at least one seat
// is the latter. Any bot, engine, imported seat, pre-137 guest seat, or guest
// browser an excluded account signed in on fails it. Games alias as above.
export function excludedVersusPeopleOnly(gamesAlias: string): string {
  return `(${gamesAlias}.mode = 'pvp'
    AND EXISTS (
      SELECT 1 FROM game_participants ap
      WHERE ap.game_id = ${gamesAlias}.room_id AND ${personOpposite('ap')}
    )
    AND NOT EXISTS (
      SELECT 1 FROM game_participants op
      WHERE op.game_id = ${gamesAlias}.room_id
        AND NOT ${excludedSeat('op')}
        AND NOT ${personOpposite('op')}
    ))`;
}

// The game is left out of the aggregates for its seats. An excluded seat drops
// the game unless it was people against people and every other seat is a
// signed-in account that is not excluded or an unlinked guest browser: the
// operator playing a real person is that person's game, and it happened. Set
// 2026-10-23 for accounts, when the owner became the guaranteed
// correspondence opponent; widened to guests 2026-11-24, once guest browsers
// could be tied to the accounts that signed in on them. The operator against
// a bot, another excluded account, or a browser an excluded account has used
// stays out, since that is the operator testing against himself. The excluded
// seat itself is never a player (countedPlayerSeat); the person opposite is.
// Every count below uses this one clause, so the counted and not-counted rows
// still partition completed human games.
//
// A CASE, not an AND: Postgres does not promise to evaluate AND operands in
// order, and adding the people-opposite check took /api/stats/public on prod
// from 1.4 s to 5 s (2026-10-23), consistent with its two nested seat scans
// running for every game. CASE evaluates its WHEN first, so those scans run
// only for the few games that have an excluded seat.
export function excludedFromStats(gamesAlias: string): string {
  return `(CASE WHEN ${excludedSeatExists(gamesAlias)}
    THEN NOT ${excludedVersusPeopleOnly(gamesAlias)}
    ELSE FALSE END)`;
}

// Finished on or after the launch date.
export function sinceLaunch(gamesAlias: string): string {
  return `${gamesAlias}.ended_at >= '${STATS_COUNTED_FROM}'::timestamptz`;
}

// Both sides have moved.
export function bothSidesMoved(gamesAlias: string): string {
  return `${gamesAlias}.ply_count >= ${MIN_COUNTED_PLIES}`;
}

// Completed pvp/pve game since launch, both sides moved, not excluded for its
// seats (excludedFromStats).
export function countedHumanGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.status = 'completed' AND ${gamesAlias}.mode IN ('pvp', 'pve')
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${INTERNAL_BANQI_CORPUS_ID}'
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${RELEASE_SMOKE_CORPUS_ID}'
    AND ${sinceLaunch(gamesAlias)}
    AND ${bothSidesMoved(gamesAlias)}
    AND NOT ${excludedFromStats(gamesAlias)}`;
}

// A counted game between people (mode 'pvp'), live or correspondence.
export function countedPvpGame(gamesAlias = 'g'): string {
  return `${countedHumanGame(gamesAlias)} AND ${gamesAlias}.mode = 'pvp'`;
}

// The public figures (/stats, the homepage counts, the play panel's variant
// order) also leave out games in retired variants, so every public number
// adds up to the variants a visitor can still play. The ids come from
// RETIRED_GAME_SPEC_IDS (a spec's runtimeStatus), never a hand list. Admin
// /metrics and the readout keep counting them: those games happened, and the
// operator's history should not shift when a variant retires. Set 2026-10-11
// with the Fortress and Atomic retirement. A variant deleted outright has no
// spec to read: see DELETED_GAME_SPEC_IDS.
export function notRetiredVariant(
  gamesAlias = 'g',
  retiredIds: readonly string[] = RETIRED_GAME_SPEC_IDS,
): string {
  if (retiredIds.length === 0) return 'TRUE';
  for (const id of retiredIds) {
    // Spec ids are inlined as SQL literals; refuse anything that is not one.
    if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`unexpected game spec id: ${JSON.stringify(id)}`);
  }
  return `${gamesAlias}.variant NOT IN (${retiredIds.map((id) => `'${id}'`).join(', ')})`;
}

// Variants left out of every public figure: the retired ones, and the
// hidden ones, derived from each spec's publicSurface rather than its access
// policy. A hidden variant's games would otherwise show in
// the /stats totals and its per-variant JSON before anyone may see the game;
// the day the switch flips, its games count, history included. Set 2026-10-16.
//
// This includes admin-only playtests and specs with no grant rows, so a new
// hidden spec stays off the public figures without another exclusion list.
export function offPublicGameSpecIds(
  isPublic: (id: GameSpecId) => boolean = isPublicGameSpec,
): readonly string[] {
  return GAME_SPECS.filter((spec) => spec.runtimeStatus === 'retired' || !isPublic(spec.id)).map(
    (spec) => spec.id,
  );
}

// Exclude hidden playtests before pagination: FFQ banqi, Go 9x9 (#1231) and
// Chinese checkers (#1232), on one clause so every listing that hides one hides
// all. Once public, live and correspondence games follow each listing's
// existing visibility clauses. `lifted` names the hidden specs an authorized
// caller may list (FFQ banqi for its insiders, a player's own Chinese checkers
// games while its flag is on); every other hidden spec stays excluded.
export function notHiddenPlaytestGame(
  gamesAlias = 'games',
  lifted: readonly string[] = [],
): string {
  const hidden = [FFQ_BANQI_SPEC_ID, GO_SPEC_ID, CHINESE_CHECKERS_SPEC_ID].filter(
    (id) => !isPublicGameSpec(id) && !lifted.includes(id),
  );
  return hidden.length > 0 ? notRetiredVariant(gamesAlias, hidden) : 'TRUE';
}

export const OFF_PUBLIC_GAME_SPEC_IDS: readonly string[] = offPublicGameSpecIds();

// Variants deleted from the registry on 2026-09-12 (#396). A retired spec is
// found through its runtimeStatus; a deleted one has no spec left to read, while
// its old games stay in the table, so they are named here. Deleting a spec with
// games means adding its id. Admin figures keep counting them, as they do retired
// variants. A spec that comes back has to leave this list (a test fails otherwise).
export const DELETED_GAME_SPEC_IDS: readonly string[] = [
  'crossroads-chess',
  'dark-crossroads-chess',
  'dark-crazyhouse',
  'dark-draft960',
  'dark-mini-xiangqi',
  'dark-shogi',
  'drop-mini-xiangqi',
  'kriegspiel',
  'luzhanqi',
  'mini-xiangqi',
  'reveal-chess',
];

// A game in a variant a visitor can play and see: not deleted, not retired, not
// a hidden variant.
export function publicVariant(
  gamesAlias = 'g',
  offPublicIds: readonly string[] = offPublicGameSpecIds(),
): string {
  return `${notRetiredVariant(gamesAlias, [...DELETED_GAME_SPEC_IDS, ...offPublicIds])}
    AND ${notHiddenPlaytestGame(gamesAlias)}`;
}

// A counted game in a variant that is still live and public: the filter
// behind every public aggregate.
export function countedPublicGame(gamesAlias = 'g'): string {
  return `${countedHumanGame(gamesAlias)}
    AND ${publicVariant(gamesAlias)}`;
}

// A person sat in the game: at least one guest or user seat. The prod smoke
// probes (scripts/prod-*-smoke.mjs) create a PvE room and pregame-abort it,
// leaving status='aborted', ply 0, untimed rows with no guest/user participant
// at all, and the dark-chess pvp probe does the same. Over the 42 days to
// 2026-09-21 that was 796 such rows against 5 real human aborts, so an aborted
// count without this clause is a probe count (#424): the readout reported
// "125 aborted vs 69 completed" and a retention issue was opened on it.
export function humanSeatExists(gamesAlias: string): string {
  return `EXISTS (
    SELECT 1 FROM game_participants hp
    WHERE hp.game_id = ${gamesAlias}.room_id AND hp.subject_type IN ('guest', 'user')
  )`;
}

// Aborted pvp/pve game since launch with a human seat and no excluded seat
// (the readout's demand signal).
export function countedAbortedGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.status = 'aborted' AND ${gamesAlias}.mode IN ('pvp', 'pve')
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${INTERNAL_BANQI_CORPUS_ID}'
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${RELEASE_SMOKE_CORPUS_ID}'
    AND ${sinceLaunch(gamesAlias)}
    AND ${humanSeatExists(gamesAlias)}
    AND NOT ${excludedFromStats(gamesAlias)}`;
}

// Completed pvp/pve game left out for an excluded seat, any date: what the
// counts above leave out, reported on /metrics beside bot-vs-bot so the
// exclusion is visible rather than silent.
export function internalHumanGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.status = 'completed' AND ${gamesAlias}.mode IN ('pvp', 'pve')
    AND (${gamesAlias}.corpus_id IS NOT DISTINCT FROM '${INTERNAL_BANQI_CORPUS_ID}'
      OR ${gamesAlias}.corpus_id IS NOT DISTINCT FROM '${RELEASE_SMOKE_CORPUS_ID}'
      OR ${excludedFromStats(gamesAlias)})`;
}

// Completed pvp/pve game before the launch date with no excluded seat: the
// second thing the counts leave out, reported the same way.
export function preLaunchHumanGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.status = 'completed' AND ${gamesAlias}.mode IN ('pvp', 'pve')
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${INTERNAL_BANQI_CORPUS_ID}'
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${RELEASE_SMOKE_CORPUS_ID}'
    AND NOT ${sinceLaunch(gamesAlias)}
    AND NOT ${excludedFromStats(gamesAlias)}`;
}

// Completed pvp/pve game since launch with no excluded seat that ended before
// both sides had moved: the third thing the counts leave out. The three
// not-counted rows and the counted row partition completed human games.
export function shortHumanGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.status = 'completed' AND ${gamesAlias}.mode IN ('pvp', 'pve')
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${INTERNAL_BANQI_CORPUS_ID}'
    AND ${gamesAlias}.corpus_id IS DISTINCT FROM '${RELEASE_SMOKE_CORPUS_ID}'
    AND ${sinceLaunch(gamesAlias)}
    AND NOT ${bothSidesMoved(gamesAlias)}
    AND NOT ${excludedFromStats(gamesAlias)}`;
}

// A seat with a countable person behind it: a signed-in account that is not
// excluded, or a guest seat with a device id (migration 137; guest seats
// before it carry NULL and are not people) from a browser that is not
// excluded. Distinct (subject_type, subject_id) pairs are then "players": an
// account is one player, a browser is one player, and a person who plays
// both signed in and out on one browser is two, which is the known floor.
export function countedPlayerSeat(participantsAlias = 'p'): string {
  return `${participantsAlias}.subject_id IS NOT NULL
    AND (
      (${participantsAlias}.subject_type = 'user' AND EXISTS (
        SELECT 1 FROM users cu
        WHERE cu.id = ${participantsAlias}.subject_id AND cu.stats_excluded_at IS NULL
      ))
      OR (${participantsAlias}.subject_type = 'guest' AND NOT EXISTS (
        SELECT 1 FROM stats_excluded_devices cd
        WHERE cd.device_id = ${participantsAlias}.subject_id
      ))
    )`;
}

// Signed-in, not excluded: the account half of countedPlayerSeat.
export function countedAccountSeat(participantsAlias = 'p'): string {
  return `${participantsAlias}.subject_type = 'user'
    AND ${participantsAlias}.subject_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM users cu
      WHERE cu.id = ${participantsAlias}.subject_id AND cu.stats_excluded_at IS NULL
    )`;
}

// A puzzle_quality_sessions row with a countable person behind it (migration
// 177): a signed-in account that is not excluded, or, signed out, a browser
// device id that is not excluded. The same two halves as countedPlayerSeat,
// read from the row's own columns. Rows from before migration 177 carry
// neither and are not people, as guest seats before 137 are not. A row's
// person is puzzlePlayerKind/puzzlePlayerId: the account when there is one,
// else the browser, so a person who solves both signed in and out on one
// browser is two players, the same known floor as games.
export function countedPuzzlePlayerRow(sessionsAlias = 'q'): string {
  const q = sessionsAlias;
  return `(
    (${q}.user_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM users pu
      WHERE pu.id = ${q}.user_id AND pu.stats_excluded_at IS NULL
    ))
    OR (${q}.user_id IS NULL AND ${q}.device_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM stats_excluded_devices pd WHERE pd.device_id = ${q}.device_id
    ))
  )`;
}

// 'user' or 'guest', the subject_type a game seat would carry for this row.
export function puzzlePlayerKind(sessionsAlias = 'q'): string {
  return `(CASE WHEN ${sessionsAlias}.user_id IS NOT NULL THEN 'user' ELSE 'guest' END)`;
}

// The account id, else the browser device id.
export function puzzlePlayerId(sessionsAlias = 'q'): string {
  return `COALESCE(${sessionsAlias}.user_id, ${sessionsAlias}.device_id)`;
}

// Row filter for counts over the users table itself.
export const COUNTED_USER = `stats_excluded_at IS NULL`;

// One eligibility filter for every public rating/leaderboard read.
export function fairPlayEligible(usersAlias: string): string {
  return `${usersAlias}.fair_play_marked_at IS NULL`;
}

// Row filter for rows an account wrote (chat lines): counted unless the author
// is excluded. A NULL author (the account was deleted) still counts; the line
// was a person's.
export function countedAuthor(authorColumn: string): string {
  return `NOT EXISTS (
    SELECT 1 FROM users xa
    WHERE xa.id = ${authorColumn} AND xa.stats_excluded_at IS NOT NULL
  )`;
}

// A game that counts toward one account's own record (achievements,
// persistence-achievements.ts): a completed pvp/pve game where both sides moved,
// in a variant that is still live. Not an aggregate, so it carries neither the
// launch date nor the excluded-seat clause: a stats-excluded account still
// earns its own achievements, and its games still count for the person across
// the board. Public holder counts drop excluded accounts with COUNTED_USER.
export function playedHumanGame(gamesAlias = 'g'): string {
  return `${gamesAlias}.status = 'completed' AND ${gamesAlias}.mode IN ('pvp', 'pve')
    AND ${gamesAlias}.ended_at IS NOT NULL
    AND ${bothSidesMoved(gamesAlias)}
    AND ${notRetiredVariant(gamesAlias)}`;
}

// The result each seat wins on: every seat wins on its own colour's result.
// A Record over GameParticipantColor, so a seat added to the type (and to
// game_participants_color_check) fails the typecheck here until it has a
// winning result, instead of silently counting every win as a loss.
export const SEAT_WIN_RESULT = {
  white: 'white-wins',
  black: 'black-wins',
  red: 'red-wins',
  east: 'east-wins',
  south: 'south-wins',
  west: 'west-wins',
  north: 'north-wins',
  blue: 'blue-wins',
} as const satisfies Record<GameParticipantColor, GameResult>;

// A seat the server's engine played: a first-party bot ('bot', as
// persistence-bots.ts reads it) or an engine with no bot profile, which
// room-manager.ts records as 'engine-version'. Participants alias as above.
export function botSeat(participantsAlias = 'p'): string {
  return `${participantsAlias}.subject_type IN ('bot', 'engine-version')`;
}

// A person's PvE game against a first-party bot that ended, completed or
// aborted, at any length: the population the readout's bot-engine-failures
// rule searches. Looser than countedHumanGame on purpose: an engine that fails
// on its first move leaves a game where only one side moved (or none), and an
// opening the server voids (or a failure from before 2027-01-01, when every one
// was voided) leaves status 'aborted'. Still
// launch-dated, internal corpora and stats-excluded seats out, a person seated
// (humanSeatExists, so the prod smoke probes' aborted rooms stay out), and a
// bot seated. Games alias as above.
export function pveBotGameEnded(gamesAlias = 'g'): string {
  const g = gamesAlias;
  return `${g}.mode = 'pve' AND ${g}.status IN ('completed', 'aborted')
    AND ${g}.corpus_id IS DISTINCT FROM '${INTERNAL_BANQI_CORPUS_ID}'
    AND ${g}.corpus_id IS DISTINCT FROM '${RELEASE_SMOKE_CORPUS_ID}'
    AND ${sinceLaunch(g)}
    AND ${humanSeatExists(g)}
    AND EXISTS (
      SELECT 1 FROM game_participants bsp
      WHERE bsp.game_id = ${g}.room_id AND ${botSeat('bsp')}
    )
    AND NOT ${excludedFromStats(g)}`;
}

// A game on a live clock: not days-per-move correspondence. The room-created
// event (seq 0) is the durable home of the time control, as in
// persistence-games.ts's NOT_CORRESPONDENCE_SQL. Games alias as above.
export function liveClockGame(gamesAlias = 'g'): string {
  return `NOT EXISTS (
    SELECT 1 FROM events lc
    WHERE lc.room_id = ${gamesAlias}.room_id AND lc.seq = 0
      AND lc.payload->'timeControl' ? 'daysPerMove'
  )`;
}

// A bot seat ran out of time and that ended the game. The flagged seat is the
// colour on the room's last clock-expired event (room-manager.ts and the tenant
// lifecycle both write it); a game with no such event falls back to "the bot
// seat neither won nor drew", which is the same seat in a two-player game. A
// flag the rules scored as a draw (no mating material) still counts: the bot
// ran out of time either way. Games alias as above (#1065).
export function botLostOnTime(gamesAlias = 'g'): string {
  const g = gamesAlias;
  return `(${g}.termination = 'timeout' AND EXISTS (
    SELECT 1 FROM game_participants tp
    WHERE tp.game_id = ${g}.room_id AND ${botSeat('tp')}
      AND COALESCE(
        (SELECT ce.payload->>'color' FROM events ce
         WHERE ce.room_id = ${g}.room_id AND ce.type = 'clock-expired'
         ORDER BY ce.seq DESC LIMIT 1) = tp.color,
        ${g}.result IS DISTINCT FROM 'draw' AND NOT ${seatWonGame('tp', g)}
      )
  ))`;
}

// The seat won the game: the seat's colour matches the result (SEAT_WIN_RESULT).
// The profile's Wins filter and row tone (persistence-profiles.ts,
// apps/web/src/profile-ui.ts), the wins achievement family and the bot records
// (persistence-bots.ts) read this one definition, so "Wins" on every surface
// agrees.
export function seatWonGame(participantsAlias = 'p', gamesAlias = 'g'): string {
  const p = participantsAlias;
  const g = gamesAlias;
  const clauses = Object.entries(SEAT_WIN_RESULT).map(
    ([color, result]) => `(${p}.color = '${color}' AND ${g}.result = '${result}')`,
  );
  return `(
  ${clauses.join('\n  OR ')}
)`;
}

// The player took back at least one move against the bot (variant-tenant/undo.ts).
// The game still counts as played, and as theirs; it does not say who is
// stronger, so win rates against bots and the level badges leave it out.
// The type check is events_position_restored_idx's WHERE (migration 249): keep the
// two in step, or this reads every event of every game it is asked about.
export function usedUndo(gamesAlias = 'g'): string {
  return `EXISTS (
    SELECT 1 FROM events undo_event
    WHERE undo_event.room_id = ${gamesAlias}.room_id AND undo_event.type = 'position-restored')`;
}

// The bot lost because its engine gave no usable move (engine-failure-abort.ts).
// As with an undo, the game counts as played and as the person's win, but it
// does not say who is stronger: win rates against bots and the level badges
// leave it out. Not "the person abandoned", which stays a real loss.
export function botFailedToMove(gamesAlias = 'g'): string {
  return `${gamesAlias}.termination IS NOT DISTINCT FROM 'engine-failure'`;
}
