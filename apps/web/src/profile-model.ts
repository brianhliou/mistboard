// The profile page's data model: the route's payload types and the small
// lookups (variant names, paces, the bucket a variant leads with) that its
// modules share with the leaderboard in profile.ts.

import type { RatingVariant } from '@mistboard/game';
import { type Championship, RATING_VARIANT_LABEL_KEY } from './champion-crowns.js';
import type { FeaturedGame } from './game-display.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import type { ProfileAchievement } from './profile-achievements.js';
import type { ProfileGameCounts, ProfileGamesVariant } from './profile-games-tools.js';
import type { VariantMiniId } from './variant-mini-boards.js';
import {
  isProfileActivityVariantId,
  PROFILE_ACTIVITY_VARIANT_DEFS,
  type ProfileActivityVariantId,
} from './variants.js';

export type ProfilePuzzleModes = {
  storm: { best: number; runs: number };
  streak: { best: number; runs: number };
};

export type ProfileRatingVariant = RatingVariant;
// 'correspondence' is its own pool per variant (rated correspondence, 2026-10-02),
// listed after the live paces; it never shares a ladder with them.
export type ProfileRatingTimeClass = 'bullet' | 'blitz' | 'rapid' | 'classical' | 'correspondence';
// The pace a rating surface opens on when the URL/user has not picked one.
// Mirrors the server's PUBLIC_RATING_TIME_CLASS.
export const DEFAULT_LEADERBOARD_TIME_CLASS: ProfileRatingTimeClass = 'blitz';
export type ProfileBucketRating = {
  variant: ProfileRatingVariant;
  timeClass: ProfileRatingTimeClass;
  eloRating: number | null;
  ratedGamesPlayed: number;
  totalGamesPlayed: number;
  provisional: boolean;
  // Movement over the last dozen rated games; absent from older payloads.
  recentChange?: number | null;
};

export type ProfileVariantActivity = {
  variant: ProfileActivityVariantId;
  totalGamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
};

export type ProfileRatingHistoryPoint = {
  endedAt: string;
  ratingBefore: number;
  ratingAfter: number;
  // Daily snapshots mark boundaries so missing puzzle ratings stay gaps.
  startsSegment?: boolean;
};

export type ProfileRatingHistory = {
  variant: ProfileRatingVariant;
  timeClass: ProfileRatingTimeClass;
  points: ProfileRatingHistoryPoint[];
};

export type ProfilePuzzleRating = {
  variant: string;
  rating: number;
  provisional: boolean;
  solved: number;
  attempts: number;
};

export type ProfileRelation = { following: boolean; blocked: boolean };

export type UserProfile = {
  isViewer?: boolean;
  // The signed-in viewer's edge toward this profile; null/absent for anonymous
  // viewers and on your own profile (no buttons in either case).
  relation?: ProfileRelation | null;
  user: {
    handle: string;
    displayName: string;
    bio?: string;
    location?: string;
    profileLinks?: string[];
    profileVisibility: 'private' | 'unlisted' | 'public';
    accountRole: 'player' | 'admin';
    isFounder?: boolean;
    // Verified title key ('xgm', 'gm', ...). Absent/null = untitled. Granted
    // only through the /verify-title pipeline (see routes/titles.ts); unknown
    // values render no badge (fail-closed in player-titles.ts).
    title?: string | null;
    flair?: string | null;
    // Set while a donation is active; drives the cosmetic Patron badge. Absent
    // /null = not a patron. Server-derived (see routes/patron.ts).
    patronSince?: string | null;
    champions?: readonly Championship[];
    createdAt: string;
  };
  ratings: ProfileBucketRating[];
  activity?: ProfileVariantActivity[];
  // Per-variant puzzle ratings; absent/empty when the user has solved no puzzles.
  puzzleRatings?: ProfilePuzzleRating[];
  // Consecutive days with a puzzle solved, on the viewer's calendar; absent
  // from older payloads.
  puzzleStreak?: { current: number; best: number };
  // Puzzle Storm and Puzzle Streak bests with their answered-run counts;
  // absent from older payloads.
  puzzleModes?: ProfilePuzzleModes;
  // Earned achievements, oldest first; absent from older payloads.
  achievements?: ProfileAchievement[];
  games: FeaturedGame[];
  gamesTotal: number;
  /** How many of them each count above the games list holds. */
  gameCounts?: ProfileGameCounts;
  // Public studies and visible forum posts; absent from older payloads.
  studiesCount?: number;
  forumPostsCount?: number;
};

export const LEADERBOARD_TIME_CLASSES: readonly { id: ProfileRatingTimeClass; label: I18nKey }[] = [
  { id: 'bullet', label: 'live.timeClassBullet' },
  { id: 'blitz', label: 'live.timeClassBlitz' },
  { id: 'rapid', label: 'live.timeClassRapid' },
  { id: 'classical', label: 'live.timeClassClassical' },
  { id: 'correspondence', label: 'setup.correspondence' },
];

export function timeClassLabel(
  timeClass: ProfileRatingTimeClass,
  locale: Locale = currentLocale(),
): string {
  const key = LEADERBOARD_TIME_CLASSES.find((pace) => pace.id === timeClass)?.label;
  return key ? t(key, {}, locale) : timeClass;
}

// The pace a variant's rating surfaces default to for this player: the default
// ladder when they have played it, otherwise whichever rated pace they have
// played most, otherwise the activity row (casual/correspondence games, which
// belong to no ladder). Deterministic tie-break so the rail and the graph agree.
export function preferredBucketForVariant(
  ratings: ProfileBucketRating[],
  variant: ProfileRatingVariant,
): ProfileBucketRating | undefined {
  const forVariant = ratings.filter((rating) => rating.variant === variant);
  const ratedAny = forVariant.filter(
    (rating) => rating.eloRating != null && rating.ratedGamesPlayed > 0,
  );
  // A live pace leads whenever the player has one; the correspondence rating then rides
  // the row as a second figure (correspondenceRailBucket). Correspondence leads only for
  // a player with no live rating in the variant.
  const live = ratedAny.filter((rating) => rating.timeClass !== 'correspondence');
  const rated = live.length > 0 ? live : ratedAny;
  const preferred = rated.find((rating) => rating.timeClass === DEFAULT_LEADERBOARD_TIME_CLASS);
  if (preferred) return preferred;
  const mostPlayed = [...rated].sort(
    (a, b) =>
      b.ratedGamesPlayed - a.ratedGamesPlayed ||
      LEADERBOARD_TIME_CLASSES.findIndex((pace) => pace.id === a.timeClass) -
        LEADERBOARD_TIME_CLASSES.findIndex((pace) => pace.id === b.timeClass),
  )[0];
  return mostPlayed ?? forVariant[0];
}

export function profileVariantLabel(
  variant: ProfileGamesVariant,
  locale: Locale = currentLocale(),
): string {
  return t(
    isProfileActivityVariantId(variant)
      ? activityVariantDef(variant).labelKey
      : RATING_VARIANT_LABEL_KEY[variant],
    {},
    locale,
  );
}

export function activityVariantDef(variant: ProfileActivityVariantId) {
  const def = PROFILE_ACTIVITY_VARIANT_DEFS.find((entry) => entry.id === variant);
  if (!def) throw new Error(`no profile activity definition for ${variant}`);
  return def;
}

export function activityVariantMiniId(variant: ProfileActivityVariantId): VariantMiniId {
  return activityVariantDef(variant).miniId;
}
