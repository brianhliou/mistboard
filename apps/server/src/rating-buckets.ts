import {
  DARK_CHESS_SPEC_ID,
  findTimeControl,
  GAME_SPECS,
  type GameSpecId,
  isCorrespondenceRatedSpec,
  isCustomLivePace,
  isPublicGameSpec,
  isRatedPoolBase,
  maybeGameSpecForId,
  officialCorrespondenceDays,
  type RatedTimeClass,
  type RatingVariant,
  ratingPoolForSpec,
  timeClassForPace,
} from '@mistboard/game';
import { correspondenceRatedEnabled } from './feature-flags.js';
import { ALLOWLISTED_GAME_SPEC_IDS } from './persistence-variant-access.js';

// Rated-pool vocabulary lives on the game spec (single source of truth):
// RatingVariant + ratingPoolForSpec derive from each spec's `rated` flag.
// Re-exported here so existing server importers keep their import path.
export type { RatingVariant } from '@mistboard/game';
// RatedTimeClass plus 'correspondence' is what user_ratings.time_class accepts
// (migrations 026, 160, 228). The type says which classes exist, not which games
// rate: whether a game rates is decided when its room is made. A rated custom
// lobby game (#1398, a custom 25+0 say) files under the class its estimated
// length falls in, 'classical' for that one.
//
// 'correspondence' is its own pool per variant (Brian, 2026-10-02): days-per-move
// games never share a ladder with any live pace. It is not a live pace, so it is
// not in RatedTimeClass (which types TIME_CONTROLS); it exists only here.
export const CORRESPONDENCE_RATING_TIME_CLASS = 'correspondence' as const;
// Spelled out as literals so scripts/drift-check.mjs can compare it with the
// user_ratings.time_class CHECK; the two assignments below keep it equal to
// RatedTimeClass plus the correspondence pool at compile time.
export type RatingTimeClass = 'bullet' | 'blitz' | 'rapid' | 'classical' | 'correspondence';
export const LIVE_TIME_CLASSES_ARE_RATING_CLASSES: readonly RatingTimeClass[] =
  [] as RatedTimeClass[];
export const RATING_CLASSES_ARE_LIVE_OR_CORRESPONDENCE: readonly (
  | RatedTimeClass
  | typeof CORRESPONDENCE_RATING_TIME_CLASS
)[] = [] as RatingTimeClass[];

export type RatingBucket = {
  variant: RatingVariant;
  timeClass: RatingTimeClass;
};

// The DEFAULT public ladder, not the only one: leaderboard/profile surfaces
// show this class unless the caller asks for another. Every rated live pace
// writes to its own bucket (bucketForGame below).
export const PUBLIC_RATING_TIME_CLASS: RatingTimeClass = 'blitz';

// Every time class that can hold rated games, ordered for display: the four live
// paces, then correspondence last (the slowest, and the newest ladder).
export const PUBLIC_RATING_TIME_CLASSES: readonly RatingTimeClass[] = [
  'bullet',
  'blitz',
  'rapid',
  'classical',
  CORRESPONDENCE_RATING_TIME_CLASS,
];

export const DEFAULT_RATING_BUCKET: RatingBucket = {
  variant: currentRatingVariantForSpec(DARK_CHESS_SPEC_ID),
  timeClass: PUBLIC_RATING_TIME_CLASS,
};

type BucketInput = {
  variant?: string | null;
  initialMs?: number | null;
  incrementMs?: number | null;
};

export function bucketForGame(input: BucketInput): RatingBucket | null {
  // A correspondence game is recognised from its stored pace alone (days * DAY_MS,
  // no increment, which no live preset equals) and rates in the variant's own
  // 'correspondence' pool, only for a spec isCorrespondenceRatedSpec admits. A
  // compressed dev allowance matches no official option and stays unrated.
  if (officialCorrespondenceDays(input.initialMs, input.incrementMs) !== null) {
    if (!isCorrespondenceRatedSpec(input.variant)) return null;
    const gameSpec = maybeGameSpecForId(input.variant);
    const variant = gameSpec ? ratingPoolForSpec(gameSpec.id) : null;
    return variant ? { variant, timeClass: CORRESPONDENCE_RATING_TIME_CLASS } : null;
  }
  // A preset files under its own class, and a preset that is not rated yields no
  // bucket. A custom live pace (#1398: only a rated lobby seek makes one rated)
  // files under the class its estimated length falls in, the same bands the
  // pace label uses. Anything else (a pace outside the live clock range) yields
  // no bucket, so the game is simply not rated.
  const spec = findTimeControl(input.initialMs, input.incrementMs);
  let timeClass: RatedTimeClass;
  if (spec) {
    if (!spec.rated) return null;
    timeClass = spec.timeClass;
  } else if (isCustomLivePace(input.initialMs, input.incrementMs)) {
    timeClass = timeClassForPace(input.initialMs as number, input.incrementMs as number);
  } else {
    return null;
  }
  // Same for a casual-only game spec (no active rating pool) and for a variant
  // string the registry no longer knows: no bucket rather than mis-crediting
  // the game to fog. Until 2026-09-12 an unknown variant fell back to the
  // dark-chess spec, which was inert while every persisted variant was still
  // registered; the #396 deletions turned it live, and a rated Dark Mini
  // Xiangqi game from June showed up on a fog-chess rating graph.
  const gameSpec = maybeGameSpecForId(input.variant);
  if (!gameSpec) return null;
  const variant = ratingPoolForSpec(gameSpec.id);
  if (!variant) return null;
  return { variant, timeClass };
}

// The pools of allowlisted specs (139): rated, written like any other pool, and
// shown on NO public rating surface (leaderboard, profile, best-rating badges,
// rating history) while the spec needs a grant. A variant nobody may see must
// not surface through somebody's rating either.
//
// Also the pool of every live hidden spec rated in its own right (as Chinese
// Checkers was before its launch, #1232): its games rate behind its own flag,
// and its pool comes onto the public surfaces when the spec turns public. Only a spec
// with `rated: true` counts, never a spec borrowing another's pool (Standard
// chess names the fog pool but is not rated), and never a retired spec, whose
// old ratings stay where they are.
export function privateRatingPoolsFor(
  allowlisted: readonly GameSpecId[],
  isPublic: (id: GameSpecId) => boolean = isPublicGameSpec,
): readonly RatingVariant[] {
  const hiddenRated = GAME_SPECS.flatMap((spec) =>
    spec.rated === true &&
    spec.runtimeStatus !== 'retired' &&
    !isPublic(spec.id) &&
    !allowlisted.includes(spec.id)
      ? [spec.id]
      : [],
  );
  const pools = [...allowlisted, ...hiddenRated].flatMap((specId) => {
    const pool = ratingPoolForSpec(specId);
    return pool ? [pool] : [];
  });
  return [...new Set(pools)];
}

export const PRIVATE_RATING_POOLS: readonly RatingVariant[] =
  privateRatingPoolsFor(ALLOWLISTED_GAME_SPEC_IDS);

export function isPublicRatingPool(pool: string): boolean {
  return !(PRIVATE_RATING_POOLS as readonly string[]).includes(pool);
}

/** A SQL predicate keeping `column` (a user_ratings.variant) to public pools.
 * Built from code constants only, never from input. */
export function publicRatingPoolSql(column: string): string {
  if (PRIVATE_RATING_POOLS.length === 0) return 'TRUE';
  for (const pool of PRIVATE_RATING_POOLS) {
    if (!/^[a-z_]+$/.test(pool)) throw new Error(`rating pool "${pool}" is not a plain identifier`);
  }
  return `${column} NOT IN (${PRIVATE_RATING_POOLS.map((pool) => `'${pool}'`).join(', ')})`;
}

// Accepts a canonical pool name ('fog') or a game spec id ('dark-chess') and
// returns the rated pool, or null if casual. A public surface's parser: a
// private pool (above) reads as no pool.
export function parseRatingVariant(value: string | null | undefined): RatingVariant | null {
  const spec = isRatedPoolBase(value) ? null : maybeGameSpecForId(value);
  const pool = isRatedPoolBase(value) ? value : spec ? ratingPoolForSpec(spec.id) : null;
  return pool && isPublicRatingPool(pool) ? pool : null;
}

// The time classes a rating SURFACE may show (profile rail, players page, rating
// history). Correspondence is held back while MISTBOARD_CORRESPONDENCE_RATED_ENABLED
// is off, so no correspondence rating is shown while rated correspondence is held.
export function visibleRatingTimeClasses(
  correspondenceShown: boolean = correspondenceRatedEnabled(),
): readonly RatingTimeClass[] {
  return correspondenceShown
    ? PUBLIC_RATING_TIME_CLASSES
    : PUBLIC_RATING_TIME_CLASSES.filter((tc) => tc !== CORRESPONDENCE_RATING_TIME_CLASS);
}

// parseRatingTimeClass narrowed to the classes a surface may show.
export function parseVisibleRatingTimeClass(
  value: string | null | undefined,
): RatingTimeClass | null {
  const parsed = parseRatingTimeClass(value);
  return parsed && visibleRatingTimeClasses().includes(parsed) ? parsed : null;
}

export function parseRatingTimeClass(value: string | null | undefined): RatingTimeClass | null {
  if (value === 'bullet') return 'bullet';
  if (value === 'blitz') return 'blitz';
  if (value === 'rapid') return 'rapid';
  if (value === 'classical') return 'classical';
  if (value === CORRESPONDENCE_RATING_TIME_CLASS) return CORRESPONDENCE_RATING_TIME_CLASS;
  return null;
}

function currentRatingVariantForSpec(id: GameSpecId): RatingVariant {
  const pool = ratingPoolForSpec(id);
  if (!pool) throw new Error(`game spec ${id} is not a current rating variant`);
  return pool;
}
