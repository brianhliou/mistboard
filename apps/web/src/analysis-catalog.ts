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
// additionally require gomokuOffered(), even when it is the current variant.

import { type GameSpecId, gameSpecForId } from '@mistboard/game';

/** Variants with a standalone analysis board. Slugs double as GameSpecIds. */
export type AnalysisVariantId =
  | 'xiangqi'
  | 'banqi'
  | 'three-kingdoms-banqi'
  | 'jungle'
  | 'jungle-flip'
  | 'fortress-xiangqi'
  | 'jieqi'
  | 'dark-xiangqi'
  | 'dark-chess'
  | 'gomoku'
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
  entry('three-kingdoms-banqi'),
  entry('duck-xiangqi'),
  entry('crazyhouse-xiangqi'),
  entry('dark-xiangqi'),
  entry('dark-chess'),
  entry('jungle'),
  entry('jungle-flip'),
  entry('gomoku'),
  // Retired 2026-10-11, off the canonical order so at the tail: kept so
  // /analysis/<slug> still opens a board for a finished game's position.
  entry('fortress-xiangqi'),
  entry('atomic-xiangqi'),
];

export function analysisVariantLabel(id: AnalysisVariantId): string {
  return gameSpecForId(id).publicName;
}

/** Parse an /analysis path: bare /analysis opens the flagship (xiangqi); a known
 *  slug opens that variant; anything else is null (the caller 404s). The
 *  xiangqi board alone also answers under /zh-hans and /zh-hant (象棋AI分析);
 *  the prefix sets the locale, as on /zh-hans/bots. */
export function analysisVariantFromPath(path: string): AnalysisVariantId | null {
  if (path === '/analysis') return 'xiangqi';
  if (path === '/zh-hans/analysis/xiangqi' || path === '/zh-hant/analysis/xiangqi') {
    return 'xiangqi';
  }
  const match = /^\/analysis\/([a-z0-9-]+)$/.exec(path);
  if (!match) return null;
  const slug = match[1];
  return ANALYSIS_VARIANTS.some((variant) => variant.id === slug)
    ? (slug as AnalysisVariantId)
    : null;
}
