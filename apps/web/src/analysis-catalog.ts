// The /analysis/<variant> catalog: which variants have a standalone analysis
// board, in dropdown order. A variant qualifies only when its tree-review stack
// exists (a VariantTreeAdapter + TreePresentation in review/) — the catalog is
// the fail-closed allowlist for the route, so an unknown or unlisted slug 404s
// instead of falling back to another variant's board.
//
// This module is imported by main.ts route matching: keep it tiny (types + the
// list + the path parser; no review/board imports).
//
// THE BOARD EDITOR IS A SUBSET OF THIS LIST, NOT A MIRROR OF IT. Every editor
// variant is an analysis variant (the editor hands its position to the analysis
// board), but not the other way round: EDITOR_VARIANT_IDS in
// editor/editor-catalog.ts is the editor's own allowlist, derived from this
// union with `satisfies`. Membership here therefore asserts a tree-review stack
// and nothing else.
// Membership is a capability, not an offering: the Gomoku route and picker
// additionally require gomokuOffered(), and Fanfanqi's ffqBanqiOffered() (its
// build flag), even when it is the current variant. Xiangqi Mahjong's board
// (#1300) is admin-only although the game is public: xmjAnalysisOffered(), and
// ADMIN_ONLY_ANALYSIS_VARIANT_IDS keeps it off the zh URLs, the prerender and
// the sitemap. Chinese Checkers' route and picker additionally require
// chineseCheckersEnabled(), its kill switch since launch (#1232), and Go's
// goOffered() (#1231).

import type { GameSpecId } from '@mistboard/game';
import { gameSpecForId, isPublicGameSpec, isRetiredGameSpec } from '@mistboard/game/game-specs';

/** Variants with a standalone analysis board. Slugs double as GameSpecIds. */
export type AnalysisVariantId =
  | 'xiangqi'
  | 'banqi'
  | 'three-kingdoms-banqi'
  | 'ffq-banqi'
  | 'jungle'
  | 'jungle-flip'
  | 'fortress-xiangqi'
  | 'jieqi'
  | 'dark-xiangqi'
  | 'dark-chess'
  | 'go'
  | 'gomoku'
  | 'xiangqi-mahjong'
  | 'chinese-checkers'
  | 'duck-xiangqi'
  | 'atomic-xiangqi'
  | 'crazyhouse-xiangqi';

export type AnalysisVariant = {
  id: AnalysisVariantId;
  /** Site display name (the spec's publicName, e.g. "Banqi"). */
  label: string;
};

function entry(id: AnalysisVariantId): AnalysisVariant {
  const publicName = gameSpecForId(id satisfies GameSpecId).publicName;
  // The compact site brand is "Fortress", but the analysis dropdown benefits
  // from naming the game family explicitly beside standard Xiangqi.
  return { id, label: id === 'fortress-xiangqi' ? 'Fortress Xiangqi' : publicName };
}

/** Dropdown order follows CANONICAL_VARIANT_ORDER (game-specs.ts). */
export const ANALYSIS_VARIANTS: readonly AnalysisVariant[] = [
  entry('xiangqi'),
  entry('jieqi'),
  entry('banqi'),
  entry('ffq-banqi'),
  entry('three-kingdoms-banqi'),
  entry('duck-xiangqi'),
  entry('crazyhouse-xiangqi'),
  entry('dark-xiangqi'),
  entry('dark-chess'),
  entry('jungle'),
  entry('jungle-flip'),
  entry('chinese-checkers'),
  entry('xiangqi-mahjong'),
  entry('go'),
  entry('gomoku'),
  // Retired 2026-10-11, off the canonical order so at the tail: kept so
  // /analysis/<slug> still opens a board for a finished game's position.
  entry('fortress-xiangqi'),
  entry('atomic-xiangqi'),
];

/** Catalog members not yet released: their board answers by URL behind a
 *  build flag, but no static page is prerendered for them, so no crawler,
 *  sitemap or logged-out visitor is served their name. Empty since Chinese
 *  Checkers launched (#1232). */
export const UNRELEASED_ANALYSIS_VARIANT_IDS: readonly AnalysisVariantId[] = [];

export function analysisVariantLabel(id: AnalysisVariantId): string {
  return gameSpecForId(id).publicName;
}

/** Boards shown only to signed-in admins although their game is launched: no
 *  zh URL, no prerendered page, no sitemap line, and the picker and route ask
 *  the board's own access check. The server mirrors the list
 *  (server-policy.ts ADMIN_ONLY_ANALYSIS_SLUGS). */
export const ADMIN_ONLY_ANALYSIS_VARIANT_IDS: readonly AnalysisVariantId[] = ['xiangqi-mahjong'];

/** The boards that also answer under /zh-hans and /zh-hant (象棋AI分析,
 *  揭棋在线分析, ...): every launched catalog member, read from the spec's own
 *  launch switch. A retired board (fortress, atomic) and a hidden one stay on
 *  their English URL only, so a zh prefix on them is an unknown path; so does an
 *  admin-only board. The server
 *  derives the same list (server-policy.ts localizedAnalysisSlugs). */
export const LOCALIZED_ANALYSIS_VARIANT_IDS: readonly AnalysisVariantId[] = ANALYSIS_VARIANTS.map(
  (variant) => variant.id,
).filter(
  (id) =>
    isPublicGameSpec(id) && !isRetiredGameSpec(id) && !ADMIN_ONLY_ANALYSIS_VARIANT_IDS.includes(id),
);

/** Unreleased boards whose zh URLs answer behind their build flag only. Never
 *  in LOCALIZED_ANALYSIS_VARIANT_IDS, so nothing is prerendered for them; the
 *  server gates the same URLs (server-policy.ts UNRELEASED_LOCALIZED_ANALYSIS). */
const UNRELEASED_LOCALIZED_ANALYSIS: Readonly<Partial<Record<AnalysisVariantId, () => boolean>>> =
  {};

export function isLocalizedAnalysisVariant(slug: string): slug is AnalysisVariantId {
  return (
    (LOCALIZED_ANALYSIS_VARIANT_IDS as readonly string[]).includes(slug) ||
    UNRELEASED_LOCALIZED_ANALYSIS[slug as AnalysisVariantId]?.() === true
  );
}

/** Parse an /analysis path: bare /analysis opens the flagship (xiangqi); a known
 *  slug opens that variant; anything else is null (the caller 404s). A launched
 *  board, and an unreleased one with its flag on, also answers under /zh-hans
 *  and /zh-hant; the prefix sets the locale, as on /zh-hans/bots. */
export function analysisVariantFromPath(path: string): AnalysisVariantId | null {
  if (path === '/analysis') return 'xiangqi';
  const localized = /^\/(?:zh-hans|zh-hant)\/analysis\/([a-z0-9-]+)$/.exec(path);
  if (localized) return isLocalizedAnalysisVariant(localized[1]) ? localized[1] : null;
  const match = /^\/analysis\/([a-z0-9-]+)$/.exec(path);
  if (!match) return null;
  const slug = match[1];
  return ANALYSIS_VARIANTS.some((variant) => variant.id === slug)
    ? (slug as AnalysisVariantId)
    : null;
}
