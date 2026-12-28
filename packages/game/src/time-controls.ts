// Single source of truth for Mistboard time controls.
// Every time control the platform officially supports is defined here once;
// rating buckets, UI pickers, server allowlists, and analytics all derive
// from this list.

import { engineAffordsClock, engineMoveCost } from './engine-move-cost.js';
import type { RoomTimeControl } from './events.js';
import {
  ATOMIC_XIANGQI_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  type GameSpecId,
  JIEQI_SPEC_ID,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from './game-specs.js';

// The classes a rating bucket may hold: with 'correspondence' added, the exact
// mirror of the user_ratings.time_class CHECK (migrations 026, 160, 228).
// scripts/drift-check.mjs compares rating-buckets.ts RatingTimeClass, which is
// pinned to this union, against that constraint, so keep it a plain literal
// union. A class added here needs its migration in the same change.
export type RatedTimeClass = 'bullet' | 'blitz' | 'rapid' | 'classical';

// Every class the pace classifier can produce. Equal to RatedTimeClass since
// 30+20 became a rated preset (migration 228). Still named apart, because the
// two mean different things: timeClassForPace labels any pace, custom ones
// included; a rating bucket holds a rated preset's class or, for a rated custom
// lobby game (#1398), the class its estimate falls in.
export type TimeClass = RatedTimeClass;

export type TimeControlId = '1m1' | '3m2' | '5m5' | '10m5' | '30m20';

export type TimeControlSpec = {
  id: TimeControlId;
  label: string;
  initialMs: number;
  incrementMs: number;
  timeClass: RatedTimeClass;
  // Whether a game at this pace can be rated. Mirrors the `rated` flag on
  // GameSpec: one source of truth, so the server allowlist and the web time
  // picker derive rather than each hand-maintaining a list (they drifted
  // apart while rated was 3+2-only). A new pace ships casual-only until this
  // is deliberately set.
  rated: boolean;
};

export const TIME_CONTROLS: readonly TimeControlSpec[] = [
  {
    id: '1m1',
    label: '1 + 1',
    initialMs: 60_000,
    incrementMs: 1_000,
    timeClass: 'bullet',
    rated: true,
  },
  {
    id: '3m2',
    label: '3 + 2',
    initialMs: 180_000,
    incrementMs: 2_000,
    timeClass: 'blitz',
    rated: true,
  },
  {
    id: '5m5',
    label: '5 + 5',
    initialMs: 300_000,
    incrementMs: 5_000,
    timeClass: 'rapid',
    rated: true,
  },
  {
    // The deliberate-variant rung. Measured 2026-09-01 over every finished PvE
    // game with a human seat: guests spend a median 17s/move in jieqi and 12s
    // in xiangqi, and a game that reaches a real result runs 30 (p75) to 42
    // (p90) human moves. 3+2 affords 8.0s/move at 30 moves and 5+5 affords
    // 15.0, so a guest on a full xiangqi board cannot finish one — they flagged
    // in 32% of jieqi and 36% of xiangqi games, against 0 of 159 for signed-in
    // players at the same pace. 10+5 affords 25.0s/move, the first rung clear
    // of the measured need. Rated since 2026-11-06 (Brian: "yes, ok"): it
    // shares the rapid rating with 5+5, as Lichess classes both, so it adds
    // no rating pool, and a variant whose default is 10+5 no longer drops to
    // 1+1 when the player picks Rated.
    id: '10m5',
    label: '10 + 5',
    initialMs: 600_000,
    incrementMs: 5_000,
    timeClass: 'rapid',
    rated: true,
  },
  {
    // The slow rung (decided 2026-12-10, #1375) and the only classical preset,
    // so it is the whole Classical ladder. The increment does the work: 30 + 40
    // x 20s is 43 minutes a side.
    id: '30m20',
    label: '30 + 20',
    initialMs: 1_800_000,
    incrementMs: 20_000,
    timeClass: 'classical',
    rated: true,
  },
];

// Rated eligibility for a live pace. Correspondence never qualifies: at
// days-per-move cadence engine assistance is unenforceable, and the
// perfect-information correspondence allowance (routes/correspondence-rooms.ts)
// rests on correspondence being casual by construction.
export function isRatedTimeControl(tc: RoomTimeControl): boolean {
  if (tc.daysPerMove !== undefined) return false;
  return findTimeControl(tc.initialMs, tc.incrementMs)?.rated === true;
}

export const RATED_TIME_CONTROLS: readonly TimeControlSpec[] = TIME_CONTROLS.filter(
  (tc) => tc.rated,
);

// The live clock range a room accepts (server parseRoomTimeControl): 10 seconds
// to an hour to start, up to 30 seconds added a move (cut from three hours and a
// minute on 2026-12-14). A custom pace (the two
// sliders) is any pace in this range that is not a preset.
export const LIVE_PACE_MIN_INITIAL_MS = 10_000;
export const LIVE_PACE_MAX_INITIAL_MS = 60 * 60 * 1000;
export const LIVE_PACE_MAX_INCREMENT_MS = 30_000;

// One slider step per entry, so the spacing is even under the thumb while the
// times are fine at the short end and coarse at the long end: 1 to 60 minutes is
// one drag, and the first five minutes get as much room as the last half hour.
// Every entry is a time people play. Both lists hold every preset's numbers,
// because the sliders open on the pace that was picked, and both stay inside the
// live clock range above.
export const CUSTOM_INITIAL_STEPS_MS: readonly number[] = [
  0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 45, 60,
].map((minutes) => minutes * 60_000);

export const CUSTOM_INCREMENT_STEPS_MS: readonly number[] = [
  0, 1, 2, 3, 5, 8, 10, 12, 15, 20, 25, 30,
].map((seconds) => seconds * 1_000);

/** A live pace inside the room clock range that matches no preset (#1398). */
export function isCustomLivePace(
  initialMs: number | null | undefined,
  incrementMs: number | null | undefined,
): boolean {
  if (initialMs == null || incrementMs == null) return false;
  if (!Number.isInteger(initialMs) || !Number.isInteger(incrementMs)) return false;
  if (initialMs < LIVE_PACE_MIN_INITIAL_MS || initialMs > LIVE_PACE_MAX_INITIAL_MS) return false;
  if (incrementMs < 0 || incrementMs > LIVE_PACE_MAX_INCREMENT_MS) return false;
  return findTimeControl(initialMs, incrementMs) === null;
}

// The smallest increment an engine can live on, for engines whose per-move
// cost has a floor the clock does not govern.
//
// Misty's per-move cost in fog has a floor of roughly 5s: belief enumeration
// runs before the search's time budget applies, so the clock does not govern
// it. A 1s or 2s increment cannot cover that, the bank drains a few seconds
// per move, and the engine loses on time in any long enough game — measured in
// prod game 14f0ca10 at 3+2, where Misty flagged while the guest still held
// 117s of 180. Until the floor is bounded (#283) the fog engines need an
// increment of at least 5s. The bank does not matter, the increment does, so
// this is a floor on the increment rather than a single pinned pace: 10+5 is
// strictly safer than 5+5 and was refused only because the rule named one pace.
//
// PvE only, and per game spec: the floor belongs to the engine, not to the
// variant, so human games keep every pace their landing config offers. The
// other bots are held to the clocks they can play out one engine at a time
// (engine-move-cost.ts, #1484), and most of them take every clock.
//
// One source for both sides: the web picker narrows to this (landing-play.ts
// allowedTimePresetIds) and each create route rejects against it (routes/
// rooms.ts for fog chess, routes/dark-xiangqi-rooms.ts for fog xiangqi,
// variant-tenant/rooms-route.ts for every other variant), so a hand-crafted
// POST cannot start a pace the picker refuses.
//
// A floored variant MUST still offer some pace that clears the floor, or the
// picker narrows to an empty set while the create route rejects everything,
// which strands the surface. `variant-registry-sync.test.ts` holds that.
const ENGINE_MIN_INCREMENT_MS: Readonly<Partial<Record<GameSpecId, number>>> = {
  [DARK_CHESS_SPEC_ID]: 5_000,
  // Fog xiangqi (python-fdx) runs its own belief stack rather than the fog
  // chess time manager, so its floor is not separately measured; floored on the
  // shared-mechanism argument while #283 is open, not on its own flag evidence.
  [DARK_XIANGQI_SPEC_ID]: 5_000,
};

// The only paces a Fog bot game may run at (#1431, decided 2026-12-14): 5+5 and
// 10+5, no custom pace and no Classical. A Fog bot holds a live engine seat for
// the whole game, the human's turns included, and production has four seats,
// so four long games (a 60+30 custom, a 30+20) would refuse every new Fog bot
// game with engine_busy. The non-Fog engines take a slot per move and are
// unaffected. Human Fog games keep every pace and the full custom range.
const ENGINE_TIME_CONTROL_IDS: Readonly<Partial<Record<GameSpecId, readonly TimeControlId[]>>> = {
  [DARK_CHESS_SPEC_ID]: ['5m5', '10m5'],
  [DARK_XIANGQI_SPEC_ID]: ['5m5', '10m5'],
};

/** Every spec whose engine carries an increment floor. Exported so
 *  conformance tests can assert each still offers a pace that clears it. */
export const ENGINE_FLOORED_GAME_SPEC_IDS: readonly GameSpecId[] = Object.keys(
  ENGINE_MIN_INCREMENT_MS,
) as GameSpecId[];

// The pace every bot game starts at when nobody picked one, in every variant.
// Bot games never rate, and they are where a new player lands first: guests
// flagged in a third of their xiangqi and jieqi bot games at 3+2 (measured
// 2026-09-01, see 10m5 above), running out of clock rather than being
// outplayed. So bot games default to the unhurried rung everywhere, while human
// games keep each variant's own default (VARIANT_DEFAULT_TIME_CONTROLS below).
// It must clear every engine floor and be offered by every variant; tests hold
// both.
export const BOT_DEFAULT_TIME_CONTROL_ID: TimeControlId = '10m5';

// Variants whose bot games start somewhere other than BOT_DEFAULT_TIME_CONTROL_ID.
// Xiangqi mahjong: a turn is one discard, and the clock runs only for the seat
// to discard, so 10+5 left a four-hand match mostly unspent clock (Brian,
// 2026-10-15: "way too much time"). 5+5, its human default, so a bot game and a
// human game start at one pace.
const BOT_TIME_CONTROL_OVERRIDES: Readonly<Partial<Record<GameSpecId, TimeControlId>>> = {
  [XIANGQI_MAHJONG_SPEC_ID]: '5m5',
};

// The pace a variant PRESELECTS for human games, for variants that want
// something other than the house 3+2. Bot games ignore this and start at
// BOT_DEFAULT_TIME_CONTROL_ID. A preference, not a constraint: every pace the variant offers
// stays selectable, and a player's stored choice outranks this.
//
// Deliberate variants sit here because a full xiangqi board at 3+2 is a pace
// guests could not finish a game in. Measured 2026-09-01 across every finished
// PvE game with a human seat: guests flagged in 32% of jieqi and 36% of xiangqi
// games while signed-in players flagged 0 of 159 at the same pace, and the
// arithmetic agrees — guests spend 12-17s a move where 3+2 affords 8.0.
//
// Lives here rather than in the web tenant registry because BOTH sides need it:
// the picker preselects it (landing-play.ts), the Lobby/Quick-Pairing chip
// advertises it (landing-bot-policy.ts offerPace), and the server applies it
// when a bot-id create omits a time control (routes/rooms.ts). Those three
// disagreeing is how a chip advertises one clock and starts another.
//
// A default MUST be a pace the variant offers; variant-registry-sync.test.ts
// holds that against each tenant's timePresetIds.
const VARIANT_DEFAULT_TIME_CONTROLS: Readonly<Partial<Record<GameSpecId, TimeControlId>>> = {
  [XIANGQI_SPEC_ID]: '10m5',
  [JIEQI_SPEC_ID]: '10m5',
  // Duck offers every preset (registry.ts). This entry is a PREFERENCE,
  // not a guard: a turn is a move plus a duck placement, so 3+2 buys 1.8s per
  // decision at the long end and 5+5 buys 3.8s. Both are playable, so 3+2 is
  // selectable, but the pace a first-time player is dropped into should be the
  // one that lets them see the board.
  //
  // It was a guard until 2026-09-12, when 3+2 was added to the picker: before
  // that, the house 3+2 would have been preselected and advertised on a
  // variant whose picker did not render it.
  [DUCK_XIANGQI_SPEC_ID]: '5m5',
  // Xiangqi's pace: same board, same array, and one more thing to see before
  // every capture.
  [ATOMIC_XIANGQI_SPEC_ID]: '10m5',
  // Xiangqi's pace, and every capture hands the opponent a piece to place.
  [CRAZYHOUSE_XIANGQI_SPEC_ID]: '10m5',
  // A PREFERENCE: the table offers every preset (no clock runs while a claim
  // is open), but a first-time player starts where a claim can be read.
  [XIANGQI_MAHJONG_SPEC_ID]: '5m5',
  // A PREFERENCE: the table offers every preset (Brian, 2026-10-31), and a
  // first-time player starts where it started before 1+1 and 3+2 were added.
  [THREE_KINGDOMS_BANQI_SPEC_ID]: '5m5',
};

/** The house pace, for every variant that does not name its own. */
export const DEFAULT_TIME_CONTROL_ID: TimeControlId = '3m2';

export const VARIANT_DEFAULT_GAME_SPEC_IDS: readonly GameSpecId[] = Object.keys(
  VARIANT_DEFAULT_TIME_CONTROLS,
) as GameSpecId[];

/**
 * The pace a new HUMAN game on this spec should start at when nobody picked
 * one. Bot games start at defaultEngineTimeControl instead.
 */
export function variantDefaultTimeControl(gameSpecId: GameSpecId | string): TimeControlSpec {
  const id = VARIANT_DEFAULT_TIME_CONTROLS[gameSpecId as GameSpecId] ?? DEFAULT_TIME_CONTROL_ID;
  const spec = TIME_CONTROLS.find((tc) => tc.id === id);
  if (!spec) throw new Error(`variant default ${id} is not a known time control`);
  return spec;
}

/**
 * The pace a PvE game on this spec starts at absent an explicit request. One
 * function so the web chip, the picker and the server create routes cannot
 * drift into advertising one clock and starting another. Takes the spec so a
 * future per-variant bot pace has one place to go.
 */
export function defaultEngineTimeControl(gameSpecId: GameSpecId | string): TimeControlSpec {
  const id = BOT_TIME_CONTROL_OVERRIDES[gameSpecId as GameSpecId] ?? BOT_DEFAULT_TIME_CONTROL_ID;
  const spec = TIME_CONTROLS.find((tc) => tc.id === id);
  if (!spec) throw new Error(`bot default ${id} is not a known time control`);
  return spec;
}

/** The smallest increment an engine game on this spec may run at (0 = any). */
export function engineMinIncrementMs(gameSpecId: GameSpecId | string): number {
  return ENGINE_MIN_INCREMENT_MS[gameSpecId as GameSpecId] ?? 0;
}

/** The presets an engine game on this spec is limited to, or null for any pace. */
export function engineTimeControlIds(
  gameSpecId: GameSpecId | string,
): readonly TimeControlId[] | null {
  return ENGINE_TIME_CONTROL_IDS[gameSpecId as GameSpecId] ?? null;
}

/**
 * Whether an engine game for this spec may run at this pace. A floored spec (the
 * Fog bots) accepts a pace whose increment clears its floor and, where the spec
 * names its presets, only one of those presets, never a custom pace. Naming the
 * engine also holds the pace to a clock that engine can play a whole game on
 * (engine-move-cost.ts): KataGo Jungle takes 1+1 and 5+0, not 1+0. An engine
 * with no measured cost is not held to one; a test keeps every playable bot
 * measured. Correspondence is out of scope: no engine plays it.
 */
export function isAllowedEngineTimeControl(
  gameSpecId: GameSpecId | string,
  tc: Pick<RoomTimeControl, 'initialMs' | 'incrementMs'>,
  engineId?: string | null,
): boolean {
  if (tc.incrementMs < engineMinIncrementMs(gameSpecId)) return false;
  const presets = engineTimeControlIds(gameSpecId);
  if (presets !== null) {
    const preset = findTimeControl(tc.initialMs, tc.incrementMs);
    if (preset === null || !presets.includes(preset.id)) return false;
  }
  const cost = engineId ? engineMoveCost(engineId) : null;
  return cost === null || engineAffordsClock(cost, tc);
}

export type EngineIncrementFloor = {
  /** The smallest increment step the engine can play this starting clock with. */
  incrementMs: number;
  /** The first starting clock step where a smaller increment is enough too, if any. */
  untilInitialMs: number | null;
};

/**
 * The least seconds a move the custom sliders may show for this engine at this
 * starting clock, and the clock from which it may go lower; null when the engine
 * plays the clock with nothing added.
 */
export function engineIncrementFloor(
  gameSpecId: GameSpecId | string,
  engineId: string | null | undefined,
  initialMs: number,
): EngineIncrementFloor | null {
  const plays = (startMs: number, incrementMs: number): boolean =>
    isAllowedEngineTimeControl(gameSpecId, { initialMs: startMs, incrementMs }, engineId);
  const at = CUSTOM_INCREMENT_STEPS_MS.findIndex((incrementMs) => plays(initialMs, incrementMs));
  if (at <= 0) return null;
  const below = CUSTOM_INCREMENT_STEPS_MS[at - 1]!;
  const until = CUSTOM_INITIAL_STEPS_MS.find(
    (startMs) => startMs > initialMs && plays(startMs, below),
  );
  return { incrementMs: CUSTOM_INCREMENT_STEPS_MS[at]!, untilInitialMs: until ?? null };
}

/**
 * The pace nearest to this one that the engine can play: the pace itself, else
 * the same starting clock with the smallest increment step that is enough, else
 * the bot default (the Fog bots, which take named presets only). For a game that
 * carries a clock over from somewhere else: a rematch, the next bot up.
 */
export function playableEngineTimeControl(
  gameSpecId: GameSpecId | string,
  tc: Pick<RoomTimeControl, 'initialMs' | 'incrementMs'>,
  engineId: string | null | undefined,
): { initialMs: number; incrementMs: number } {
  const { initialMs, incrementMs } = tc;
  if (isAllowedEngineTimeControl(gameSpecId, tc, engineId)) return { initialMs, incrementMs };
  const raised = CUSTOM_INCREMENT_STEPS_MS.find(
    (step) =>
      step > incrementMs &&
      isAllowedEngineTimeControl(gameSpecId, { initialMs, incrementMs: step }, engineId),
  );
  if (raised !== undefined) return { initialMs, incrementMs: raised };
  const fallback = defaultEngineTimeControl(gameSpecId);
  return { initialMs: fallback.initialMs, incrementMs: fallback.incrementMs };
}

export function findTimeControl(
  initialMs: number | null | undefined,
  incrementMs: number | null | undefined,
): TimeControlSpec | null {
  if (initialMs == null || incrementMs == null) return null;
  return (
    TIME_CONTROLS.find((tc) => tc.initialMs === initialMs && tc.incrementMs === incrementMs) ?? null
  );
}

/** A starting clock the way every surface writes it: whole minutes as a bare
 *  number ("10"), anything else with its seconds ("0:30", "1:30"). Rounding to
 *  minutes instead called a 30-second start both "0" and "1", and 1:30 "2". */
export function startClockLabel(initialMs: number): string {
  const totalSeconds = Math.max(0, Math.round(initialMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? String(minutes) : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** "10+5", "1:30+0": any minutes-scale pace in one compact word. Not for
 *  correspondence, whose allowance is days per move. */
export function compactPaceLabel(initialMs: number, incrementMs: number): string {
  return `${startClockLabel(initialMs)}+${Math.round(incrementMs / 1000)}`;
}

/** How long a game at this pace is assumed to last: 40 moves a side, the same
 *  estimate lichess uses (scalachess Clock.scala estimateTotalSeconds). */
export function estimatedTimeControlSeconds(initialMs: number, incrementMs: number): number {
  return Math.round((initialMs + 40 * incrementMs) / 1000);
}

/** The estimate each class covers, in seconds: from min up to, not including,
 *  max. One table for timeClassForPace and the server's SQL filter. */
export const TIME_CLASS_ESTIMATE_BANDS = {
  bullet: { minSeconds: 0, maxSeconds: 180 },
  blitz: { minSeconds: 180, maxSeconds: 480 },
  rapid: { minSeconds: 480, maxSeconds: 1500 },
  classical: { minSeconds: 1500, maxSeconds: null },
} as const satisfies Record<TimeClass, { minSeconds: number; maxSeconds: number | null }>;

/**
 * Speed class for ANY pace, official or not. Bands match lila's Speed.scala
 * (bullet <180s, blitz <480s, rapid <1500s, classical above) on the estimate
 * above — the same rule we already ran as an analytics-only fallback in
 * apps/web/src/analytics.ts while this function did an exact preset lookup, so
 * every existing pace keeps the class it had: 1+1 -> 100s bullet, 3+2 -> 260s
 * blitz, 5+5 -> 500s rapid. No stored game is reclassified by the switch.
 *
 * Total by design, so a pace off the preset table still gets a sensible LABEL.
 * It is NOT the rated gate: whether a game rates is decided when its room is
 * made (a rated preset, or since #1398 a custom pace on a rated lobby seek), and
 * apps/server/src/rating-buckets.ts bucketForGame then files a custom pace by
 * this class. Any caller that means "is this pace one of ours" must keep using
 * findTimeControl, not this.
 */
export function timeClassForPace(initialMs: number, incrementMs: number): TimeClass {
  const estimated = estimatedTimeControlSeconds(initialMs, incrementMs);
  for (const timeClass of ['bullet', 'blitz', 'rapid'] as const) {
    if (estimated < TIME_CLASS_ESTIMATE_BANDS[timeClass].maxSeconds) return timeClass;
  }
  return 'classical';
}

/** Nullable-tolerant wrapper: null in, null out (a game row with no clock). */
export function timeClassFromTimeControl(
  initialMs: number | null | undefined,
  incrementMs: number | null | undefined,
): TimeClass | null {
  if (initialMs == null || incrementMs == null) return null;
  return timeClassForPace(initialMs, incrementMs);
}

export function isOfficialTimeControl(tc: RoomTimeControl): boolean {
  // The live allowlist never admits a correspondence time control, even one
  // whose ms values happen to collide with a live spec.
  if (tc.daysPerMove !== undefined) return false;
  return findTimeControl(tc.initialMs, tc.incrementMs) !== null;
}

// Correspondence (days-per-move) time controls. Kept apart from
// TIME_CONTROLS: live specs feed the LIVE rating buckets and the PvE allowlist.
// Correspondence has no live-engine surface; a rated correspondence game rates
// in its own 'correspondence' pool (officialCorrespondenceDays below), never a
// live one.
export const DAY_MS = 24 * 60 * 60 * 1000;
export const DAYS_PER_MOVE_OPTIONS = [1, 2, 3, 7] as const;
export type DaysPerMove = (typeof DAYS_PER_MOVE_OPTIONS)[number];
// The pace a picker opens on. Named rather than read as an index so a new
// option (2 days, added 2026-10-23) does not move every default with it.
export const DEFAULT_DAYS_PER_MOVE: DaysPerMove = 3;

export function correspondenceTimeControl(daysPerMove: DaysPerMove): RoomTimeControl {
  return { initialMs: daysPerMove * DAY_MS, incrementMs: 0, daysPerMove };
}

export function isOfficialCorrespondenceTimeControl(tc: RoomTimeControl): boolean {
  return (
    tc.daysPerMove !== undefined &&
    (DAYS_PER_MOVE_OPTIONS as readonly number[]).includes(tc.daysPerMove) &&
    tc.initialMs === tc.daysPerMove * DAY_MS &&
    tc.incrementMs === 0
  );
}

/**
 * The official days-per-move allowance a stored (initialMs, incrementMs) pair
 * encodes, or null. A games row keeps only the two ms values, and a
 * correspondence game stores daysPerMove * DAY_MS with no increment, which no
 * live preset can equal; this is how the rating bucket recognises a
 * correspondence game from the row alone. Fail closed: a compressed dev
 * allowance (MISTBOARD_DEV_CORRESPONDENCE_TC) matches no option and returns null.
 */
export function officialCorrespondenceDays(
  initialMs: number | null | undefined,
  incrementMs: number | null | undefined,
): DaysPerMove | null {
  if (initialMs == null || incrementMs !== 0) return null;
  return DAYS_PER_MOVE_OPTIONS.find((days) => days * DAY_MS === initialMs) ?? null;
}
