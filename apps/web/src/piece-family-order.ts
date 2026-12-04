// The Pieces panel shows one heading per game family that has a choice of
// piece set (2026-12-03), with the current game's family first and no family
// dropdown. Chess ships one set, so it has no heading. Kept free of imports so
// theme.ts (loaded on every page) can reorder an open menu without pulling in
// the panel's art.

export type PieceFamily = 'xiangqi' | 'jungle';

/** Default order when the page belongs to neither family (home, blog, chess). */
export const PIECE_FAMILIES: readonly PieceFamily[] = ['xiangqi', 'jungle'];

/** Every family, the current one first, the rest in default order. */
export function orderPieceFamilies(current: PieceFamily | null): PieceFamily[] {
  if (!current) return [...PIECE_FAMILIES];
  return [current, ...PIECE_FAMILIES.filter((family) => family !== current)];
}

const JUNGLE_SEGMENTS = new Set(['jungle', 'jungle-flip']);
/** Jungle and Flip Jungle room ids (variant-tenant/registry.ts roomIdPrefix;
 *  a test keeps them in step), so `/room/jgl_…` and a review of one read as Jungle. */
export const JUNGLE_ROOM_ID_PREFIXES = ['jgl_', 'jgf_'] as const;

function isJungleSegment(segment: string): boolean {
  return (
    JUNGLE_SEGMENTS.has(segment) ||
    JUNGLE_ROOM_ID_PREFIXES.some((prefix) => segment.startsWith(prefix))
  );
}

/**
 * The family of the page the reader is on, from the URL: a Jungle path segment
 * (`/room/jgl_…`, `/analysis/jungle-flip`, `/zh-hans/rules/jungle`) or a Jungle `gameSpecId` (the setup deep link) means
 * Jungle. Anything else falls back to the board family the route set, which is
 * xiangqi or chess; chess has no heading, so it orders like no family.
 */
export function pieceFamilyForLocation(
  pathname: string,
  search: string,
  boardFamily: string | undefined,
): PieceFamily | null {
  if (pathname.split('/').some(isJungleSegment)) return 'jungle';
  let spec: string | null = null;
  try {
    spec = new URLSearchParams(search).get('gameSpecId');
  } catch {
    spec = null;
  }
  if (spec && JUNGLE_SEGMENTS.has(spec)) return 'jungle';
  if (boardFamily === 'jungle') return 'jungle';
  if (boardFamily === 'xiangqi') return 'xiangqi';
  return null;
}

export function currentPieceFamily(): PieceFamily | null {
  if (typeof window === 'undefined') return null;
  return pieceFamilyForLocation(
    window.location.pathname,
    window.location.search,
    document.documentElement.dataset.boardFamily,
  );
}

/** Put the family sections inside every `[data-piece-families]` container in
 *  the current order. Called whenever a menu opens or changes view, since the
 *  page (and so the current family) can change under a mounted menu. */
export function reorderPieceFamilySections(root: ParentNode = document): void {
  const order = orderPieceFamilies(currentPieceFamily());
  for (const container of root.querySelectorAll<HTMLElement>('[data-piece-families]')) {
    for (const family of order) {
      const section = container.querySelector<HTMLElement>(
        `:scope > [data-piece-family="${family}"]`,
      );
      if (section) container.append(section);
    }
  }
}
