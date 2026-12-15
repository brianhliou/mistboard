// Client-side launch registry — single source of truth for which current game
// specs are selectable in the lobby and shown on public rating surfaces
// (leaderboard + profile grid). Turning a game spec on/off is a one-line edit
// here instead of hunting hardcoded lists across the UI.
//
// Note: this is the CLIENT registry. A variant that introduces a new server
// rating pool also needs the server-side pool added (the `rated` spec flag +
// a user_ratings CHECK migration) as part of that variant's integration — the
// client registry doesn't substitute for that, it just centralizes the UI surface.

import type { GameSpecId, RatingVariant } from '@mistboard/game';
import {
  ATOMIC_XIANGQI_SPEC_ID,
  BANQI_SPEC_ID,
  CHINESE_CHECKERS_SPEC_ID,
  CRAZYHOUSE_XIANGQI_SPEC_ID,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  DUCK_XIANGQI_SPEC_ID,
  FFQ_BANQI_SPEC_ID,
  FORTRESS_XIANGQI_SPEC_ID,
  GO_SPEC_ID,
  GOMOKU_SPEC_ID,
  gameSpecForId,
  isPublicGameSpec,
  JIEQI_SPEC_ID,
  JUNGLE_FLIP_SPEC_ID,
  JUNGLE_SPEC_ID,
  maybeGameSpecForId,
  ratingPoolForSpec,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  XIANGQI_MAHJONG_SPEC_ID,
  XIANGQI_SPEC_ID,
} from '@mistboard/game/game-specs';
import {
  banqiEnabled,
  chineseCheckersEnabled,
  crazyhouseXiangqiEnabled,
  darkXiangqiEnabled,
  duckXiangqiEnabled,
  ffqBanqiEnabled,
  goEnabled,
  jieqiEnabled,
  jungleEnabled,
  jungleFlipEnabled,
  threeKingdomsBanqiEnabled,
  xiangqiEnabled,
} from './feature-flags.js';
import type { I18nKey } from './i18n/catalog.js';
import type { VariantMiniId } from './variant-mini-boards.js';

// The rated-pool union lives on the game spec now (single source of truth). Kept
// as a local alias so existing call sites keep the `RatingVariantId` name.
export type RatingVariantId = RatingVariant;

export interface VariantDef {
  id: RatingVariantId;
  gameSpecId: GameSpecId;
  /** `?variant=` value the leaderboard API expects. */
  apiParam: string;
  label: string;
  /** Selectable in the lobby variant picker. */
  enabled: boolean;
  /** Shown on the public leaderboard + profile rating grid. */
  onLeaderboard: boolean;
  /** Shown on subject-scoped profile rating grids. */
  onProfile: boolean;
  /** Which mini-board (renderVariantMiniBoard) represents this variant in the UI. */
  miniId: VariantMiniId;
}

const duckXiangqiOn = duckXiangqiEnabled();
const crazyhouseXiangqiOn = crazyhouseXiangqiEnabled();
const xiangqiOn = xiangqiEnabled();
const jieqiOn = jieqiEnabled();
const banqiOn = banqiEnabled();
const threeKingdomsBanqiOn =
  isPublicGameSpec(THREE_KINGDOMS_BANQI_SPEC_ID) && threeKingdomsBanqiEnabled();
const jungleOn = jungleEnabled();
const jungleFlipOn = jungleFlipEnabled();
const darkXiangqiOn = darkXiangqiEnabled();
const darkChessSpec = gameSpecForId(DARK_CHESS_SPEC_ID);
const fortressXiangqiSpec = gameSpecForId(FORTRESS_XIANGQI_SPEC_ID);
const duckXiangqiSpec = gameSpecForId(DUCK_XIANGQI_SPEC_ID);
const atomicXiangqiSpec = gameSpecForId(ATOMIC_XIANGQI_SPEC_ID);
const crazyhouseXiangqiSpec = gameSpecForId(CRAZYHOUSE_XIANGQI_SPEC_ID);
const xiangqiSpec = gameSpecForId(XIANGQI_SPEC_ID);
const darkXiangqiSpec = gameSpecForId(DARK_XIANGQI_SPEC_ID);
const jieqiSpec = gameSpecForId(JIEQI_SPEC_ID);
const banqiSpec = gameSpecForId(BANQI_SPEC_ID);
const jungleSpec = gameSpecForId(JUNGLE_SPEC_ID);
const jungleFlipSpec = gameSpecForId(JUNGLE_FLIP_SPEC_ID);
const xiangqiMahjongSpec = gameSpecForId(XIANGQI_MAHJONG_SPEC_ID);
// Xiangqi Mahjong joins the rating grids when its spec goes public, read from
// the spec rather than the web flag: before launch the flag is on for the
// allowlisted playtest, and the server keeps the pool off every grid.
const xiangqiMahjongPublic = isPublicGameSpec(XIANGQI_MAHJONG_SPEC_ID);
const chineseCheckersOpen = isPublicGameSpec(CHINESE_CHECKERS_SPEC_ID) && chineseCheckersEnabled();
const goOpen = isPublicGameSpec(GO_SPEC_ID) && goEnabled();
const ffqBanqiOpen = isPublicGameSpec(FFQ_BANQI_SPEC_ID) && ffqBanqiEnabled();

// Marker coverage is broader than the rated/current variant registry: the play
// picker can surface casual tenants, and rules/articles can reference variants
// that are not leaderboard rows. Exhaustive over GameSpecId: a new spec does not
// compile until it names its marker, or says null on purpose (a spec that is
// never shown as a variant). variant-markers.test.ts holds every live spec
// outside that null list to a marker file on disk.
export const VARIANT_MINI_BY_GAME_SPEC: Readonly<Record<GameSpecId, VariantMiniId | null>> = {
  // Gomoku shares its marker across play and rating surfaces.
  gomoku: 'gomoku',
  go: 'go',
  [DARK_CHESS_SPEC_ID]: 'dark-chess',
  [FORTRESS_XIANGQI_SPEC_ID]: 'fortress-xiangqi',
  [DUCK_XIANGQI_SPEC_ID]: 'duck-xiangqi',
  [ATOMIC_XIANGQI_SPEC_ID]: 'atomic-xiangqi',
  [CRAZYHOUSE_XIANGQI_SPEC_ID]: 'crazyhouse-xiangqi',
  [XIANGQI_SPEC_ID]: 'xiangqi',
  [DARK_XIANGQI_SPEC_ID]: 'dark-xiangqi',
  [JIEQI_SPEC_ID]: 'jieqi',
  [BANQI_SPEC_ID]: 'banqi',
  // Shared by play and rating surfaces.
  'ffq-banqi': 'ffq-banqi',
  [JUNGLE_SPEC_ID]: 'jungle',
  [JUNGLE_FLIP_SPEC_ID]: 'jungle-flip',
  [XIANGQI_MAHJONG_SPEC_ID]: 'xiangqi-mahjong',
  // Behind a server flag and a per-account grant; no variant surface shows it.
  mahjong: null,
  // Shared by play and rating surfaces.
  'three-kingdoms-banqi': 'three-kingdoms-banqi',
  // Study-only (game-specs.ts): never playable, so never a variant marker.
  chess: null,
  // Unlaunched (#1232): its marker, without a public play or rating row, like
  // FFQ; only the surfaces its flag opens draw it.
  'chinese-checkers': 'chinese-checkers',
};

// Public variants lead in the shared CANONICAL_VARIANT_ORDER (packages/game);
// internal and retired definitions remain afterward for flags and deep links.
// variants.test.ts asserts this array is already sorted by
// canonicalVariantOrderIndex.
export const VARIANTS: VariantDef[] = [
  // Standard Xiangqi (9x10 open info): the pivot anchor. Launched 2026-07-04:
  // on the rating grids + News rail, account-gated rated like Fortress/jieqi/banqi
  // (rated games activate with the global MISTBOARD_RATED_ENABLED flip). PvE via
  // Pikafish, PvP via friend links.
  {
    id: currentRatingVariantForSpec(XIANGQI_SPEC_ID),
    gameSpecId: xiangqiSpec.id,
    apiParam: XIANGQI_SPEC_ID,
    label: xiangqiSpec.publicName,
    miniId: 'xiangqi',
    enabled: false,
    onLeaderboard: xiangqiOn,
    onProfile: xiangqiOn,
  },
  // Jieqi is the established full-board reveal member of the xiangqi family.
  // It is launched casual and rating-ready (gated globally by
  // MISTBOARD_RATED_ENABLED), with no open-seek matchmaking.
  {
    id: currentRatingVariantForSpec(JIEQI_SPEC_ID),
    gameSpecId: jieqiSpec.id,
    apiParam: JIEQI_SPEC_ID,
    label: jieqiSpec.publicName,
    miniId: 'jieqi',
    enabled: false,
    onLeaderboard: jieqiOn,
    onProfile: jieqiOn,
  },
  // Banqi is the established half-board flip member of the xiangqi family.
  {
    id: currentRatingVariantForSpec(BANQI_SPEC_ID),
    gameSpecId: banqiSpec.id,
    apiParam: BANQI_SPEC_ID,
    label: banqiSpec.publicName,
    miniId: 'banqi',
    enabled: false,
    onLeaderboard: banqiOn,
    onProfile: banqiOn,
  },
  // Fanfanqi: rated in its own pool since 2026-12-12. The grids show it while
  // the spec is public and its flag (the kill switch) is on.
  {
    id: currentRatingVariantForSpec(FFQ_BANQI_SPEC_ID),
    gameSpecId: FFQ_BANQI_SPEC_ID,
    apiParam: FFQ_BANQI_SPEC_ID,
    label: gameSpecForId(FFQ_BANQI_SPEC_ID).publicName,
    miniId: 'ffq-banqi',
    enabled: false,
    onLeaderboard: ffqBanqiOpen,
    onProfile: ffqBanqiOpen,
  },
  {
    id: currentRatingVariantForSpec(THREE_KINGDOMS_BANQI_SPEC_ID),
    gameSpecId: THREE_KINGDOMS_BANQI_SPEC_ID,
    apiParam: THREE_KINGDOMS_BANQI_SPEC_ID,
    label: gameSpecForId(THREE_KINGDOMS_BANQI_SPEC_ID).publicName,
    miniId: 'three-kingdoms-banqi',
    enabled: false,
    onLeaderboard: threeKingdomsBanqiOn,
    onProfile: threeKingdomsBanqiOn,
  },
  // Duck: xiangqi plus Duck Chess's shared blocker. Launched casual and
  // rating-ready on the same terms as Fortress; the lobby seek stays unrated
  // (registration.ts) until the pool has games in it.
  {
    id: currentRatingVariantForSpec(DUCK_XIANGQI_SPEC_ID),
    gameSpecId: duckXiangqiSpec.id,
    apiParam: DUCK_XIANGQI_SPEC_ID,
    label: duckXiangqiSpec.publicName,
    miniId: 'duck-xiangqi',
    enabled: false,
    onLeaderboard: duckXiangqiOn,
    onProfile: duckXiangqiOn,
  },
  // Crazyhouse: xiangqi with captures to hand and drops. Rated through the
  // lobby seek on the duck and atomic terms (migration 158).
  {
    id: currentRatingVariantForSpec(CRAZYHOUSE_XIANGQI_SPEC_ID),
    gameSpecId: crazyhouseXiangqiSpec.id,
    apiParam: CRAZYHOUSE_XIANGQI_SPEC_ID,
    label: crazyhouseXiangqiSpec.publicName,
    miniId: 'crazyhouse-xiangqi',
    enabled: false,
    onLeaderboard: crazyhouseXiangqiOn,
    onProfile: crazyhouseXiangqiOn,
  },
  // Full Fog Xiangqi (9x10): launched PvP-first (no bot, no open-seek lobby),
  // rating-ready like Jieqi/Banqi, and paired directly with Fog Chess.
  {
    id: currentRatingVariantForSpec(DARK_XIANGQI_SPEC_ID),
    gameSpecId: darkXiangqiSpec.id,
    apiParam: DARK_XIANGQI_SPEC_ID,
    label: darkXiangqiSpec.publicName,
    miniId: 'dark-xiangqi',
    enabled: false,
    onLeaderboard: darkXiangqiOn,
    onProfile: darkXiangqiOn,
  },
  {
    id: currentRatingVariantForSpec(DARK_CHESS_SPEC_ID),
    gameSpecId: darkChessSpec.id,
    apiParam: 'fog',
    label: darkChessSpec.publicName,
    miniId: 'dark-chess',
    enabled: true,
    onLeaderboard: true,
    onProfile: true,
  },
  // Jungle + Flip Jungle close the public shelf as a family pair. Both use
  // rated human PvP pools; PvE bot games stay unrated. They are not open-seek
  // lobby variants, so `enabled` remains false.
  {
    id: currentRatingVariantForSpec(JUNGLE_SPEC_ID),
    gameSpecId: jungleSpec.id,
    apiParam: JUNGLE_SPEC_ID,
    label: jungleSpec.publicName,
    miniId: 'jungle',
    enabled: false,
    onLeaderboard: jungleOn,
    onProfile: jungleOn,
  },
  {
    id: currentRatingVariantForSpec(JUNGLE_FLIP_SPEC_ID),
    gameSpecId: jungleFlipSpec.id,
    apiParam: JUNGLE_FLIP_SPEC_ID,
    label: jungleFlipSpec.publicName,
    miniId: 'jungle-flip',
    enabled: false,
    onLeaderboard: jungleFlipOn,
    onProfile: jungleFlipOn,
  },
  // Chinese checkers (#1232): rated in its own pool. The grids show it while
  // the spec is public and its flag (the kill switch) is on.
  {
    id: currentRatingVariantForSpec(CHINESE_CHECKERS_SPEC_ID),
    gameSpecId: CHINESE_CHECKERS_SPEC_ID,
    apiParam: CHINESE_CHECKERS_SPEC_ID,
    label: gameSpecForId(CHINESE_CHECKERS_SPEC_ID).publicName,
    miniId: 'chinese-checkers',
    enabled: false,
    onLeaderboard: chineseCheckersOpen,
    onProfile: chineseCheckersOpen,
  },
  // Xiangqi Mahjong: the 32 pieces as tiles, rated by the four-hand match.
  // A new family on the canonical order, and on the grids only once its spec
  // is public.
  {
    id: currentRatingVariantForSpec(XIANGQI_MAHJONG_SPEC_ID),
    gameSpecId: xiangqiMahjongSpec.id,
    apiParam: XIANGQI_MAHJONG_SPEC_ID,
    label: xiangqiMahjongSpec.publicName,
    miniId: 'xiangqi-mahjong',
    enabled: false,
    onLeaderboard: xiangqiMahjongPublic,
    onProfile: xiangqiMahjongPublic,
  },
  // Go 9x9: on the grids once its spec is public and its flag is on.
  {
    id: currentRatingVariantForSpec(GO_SPEC_ID),
    gameSpecId: GO_SPEC_ID,
    apiParam: GO_SPEC_ID,
    label: gameSpecForId(GO_SPEC_ID).publicName,
    miniId: 'go',
    enabled: false,
    onLeaderboard: goOpen,
    onProfile: goOpen,
  },
  // A definition exists while hidden; only publicSurface opens the grids.
  {
    id: currentRatingVariantForSpec(GOMOKU_SPEC_ID),
    gameSpecId: GOMOKU_SPEC_ID,
    apiParam: GOMOKU_SPEC_ID,
    label: gameSpecForId(GOMOKU_SPEC_ID).publicName,
    miniId: 'gomoku',
    enabled: false,
    onLeaderboard: isPublicGameSpec(GOMOKU_SPEC_ID),
    onProfile: isPublicGameSpec(GOMOKU_SPEC_ID),
  },
  // Retired 2026-10-11, so off the canonical order and at the tail: the
  // entries stay so labels and finished games resolve, and no rating surface
  // lists them. Fortress: the authored open-information xiangqi variant.
  {
    id: currentRatingVariantForSpec(FORTRESS_XIANGQI_SPEC_ID),
    gameSpecId: fortressXiangqiSpec.id,
    apiParam: FORTRESS_XIANGQI_SPEC_ID,
    label: fortressXiangqiSpec.publicName,
    miniId: 'fortress-xiangqi',
    enabled: false,
    // Retired 2026-10-11: the pool's ratings are kept, not shown.
    onLeaderboard: false,
    onProfile: false,
  },
  // Atomic: xiangqi where a capture explodes. Launched casual and rating-ready
  // on the same terms as duck (migration 147); the lobby seek can be rated.
  {
    id: currentRatingVariantForSpec(ATOMIC_XIANGQI_SPEC_ID),
    gameSpecId: atomicXiangqiSpec.id,
    apiParam: ATOMIC_XIANGQI_SPEC_ID,
    label: atomicXiangqiSpec.publicName,
    miniId: 'atomic-xiangqi',
    enabled: false,
    // Retired 2026-10-11: the pool's ratings are kept, not shown.
    onLeaderboard: false,
    onProfile: false,
  },
];

/** Variants shown on public rating surfaces (leaderboard + profile grid). */
export const leaderboardVariants = VARIANTS.filter((v) => v.onLeaderboard);

/** Variants shown on subject-scoped profile rating surfaces. */
export const profileRatingVariants = VARIANTS.filter((v) => v.onProfile);

// Profile activity can exist without a rating pool. Keep this registry apart
// from VARIANTS so casual-only games never reach ladders or champion crowns.
// Chinese checkers (#1232) and Fanfanqi (2026-12-12) left this list when they
// got rating pools: their games, casual ones included, reach a profile through
// their VARIANTS entries. Empty until the next public casual-only variant.
export type ProfileActivityVariantId = never;

export interface ProfileActivityVariantDef {
  id: ProfileActivityVariantId;
  gameSpecId: ProfileActivityVariantId;
  miniId: VariantMiniId;
  labelKey: I18nKey;
}

export const PROFILE_ACTIVITY_VARIANT_DEFS: readonly ProfileActivityVariantDef[] = [];

function profileActivityVariantOpen(id: ProfileActivityVariantId): boolean {
  return isPublicGameSpec(id);
}

export const profileActivityVariants: readonly ProfileActivityVariantDef[] =
  PROFILE_ACTIVITY_VARIANT_DEFS.filter((v) => profileActivityVariantOpen(v.id));

/** A casual-only profile activity variant id (listed or not). */
export function isProfileActivityVariantId(value: string): value is ProfileActivityVariantId {
  return PROFILE_ACTIVITY_VARIANT_DEFS.some((v) => v.id === value);
}

/** Variants selectable in the lobby. */
export const enabledVariants = VARIANTS.filter((v) => v.enabled);

/** Mini-board id for a game spec (picker/landing), or null if none. */
export function variantMiniIdForGameSpec(id: GameSpecId): VariantMiniId | null {
  return VARIANT_MINI_BY_GAME_SPEC[id] ?? null;
}

/** Mini-board id for a rating variant (leaderboard/profile), or null if none. */
export function variantMiniIdForRating(id: RatingVariantId): VariantMiniId | null {
  return VARIANTS.find((v) => v.id === id)?.miniId ?? null;
}

/**
 * Mini-board id for a raw persisted variant string (e.g. a FeaturedGame.variant
 * off the wire), normalizing the legacy alias (fog) through
 * their canonical game spec first. Null if the string maps to no marker.
 */
export function variantMiniIdForRawVariant(variant: string): VariantMiniId | null {
  const spec = maybeGameSpecForId(variant);
  return spec ? variantMiniIdForGameSpec(spec.id) : null;
}

/** Display label for a rating-variant id off the wire, or null if unknown. */
export function ratingVariantLabel(id: string): string | null {
  return VARIANTS.find((v) => v.id === id)?.label ?? null;
}

function currentRatingVariantForSpec(id: GameSpecId): RatingVariantId {
  const pool = ratingPoolForSpec(id);
  if (!pool) throw new Error(`game spec ${id} is not a current web rating variant`);
  return pool;
}
