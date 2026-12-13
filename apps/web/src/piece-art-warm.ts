// Piece-set switches wait for the new art.
//
// Every board draws its pieces as SVG <image>s and re-renders the moment a piece
// set changes, so a set the browser has not fetched yet showed empty discs (or
// nothing, for the asset sets) until each file arrived: on Fast 4G about 1.4 s for
// the Dobutsu xiangqi set (1.1 MB) and 2.1 s for the Jungle animals. Now the
// picker fetches and decodes the set first, keeps the old pieces on the board
// meanwhile, and swaps in one step. Hovering or pressing a tile starts the fetch
// early. A set already decoded, or one with no image files (the character sets),
// applies synchronously, as before.

/** How long a pick waits for its art before applying anyway (the board then
 *  fills in as the files arrive, the old behaviour). */
export const PIECE_ART_WAIT_MS = 3000;

const decoded = new Set<string>();
const inflight = new Map<string, Promise<void>>();
// Held so the decoded bitmaps stay in the memory cache the boards draw from.
const held = new Map<string, HTMLImageElement>();

/** Every distinct href an SVG fragment draws, attribute-unescaped. */
export function svgImageHrefs(markup: string): string[] {
  const hrefs = new Set<string>();
  for (const match of markup.matchAll(/<image\b[^>]*?\bhref="([^"]+)"/g)) {
    hrefs.add(match[1].replace(/&amp;/g, '&'));
  }
  return [...hrefs];
}

/** True when every href has already been fetched and decoded here. */
export function pieceArtReady(hrefs: readonly string[]): boolean {
  return hrefs.every((href) => decoded.has(href));
}

/** Fetch and decode the hrefs; resolves when all have loaded or failed. */
export function warmPieceArt(hrefs: readonly string[]): Promise<void> {
  return Promise.all(hrefs.map(warmOne)).then(() => undefined);
}

function warmOne(href: string): Promise<void> {
  if (decoded.has(href) || typeof Image === 'undefined') return Promise.resolve();
  const existing = inflight.get(href);
  if (existing) return existing;
  const image = new Image();
  image.decoding = 'async';
  image.src = href;
  const done = image.decode().then(
    () => {
      decoded.add(href);
      held.set(href, image);
    },
    // A failed file never blocks a pick; the board shows what it can, as before.
    () => undefined,
  );
  const settled = done.finally(() => inflight.delete(href));
  inflight.set(href, settled);
  return settled;
}

const latestPick = new Map<string, number>();

/**
 * Run `apply` once `hrefs` are decoded: at once when they already are, else
 * after they load or `waitMs` passes, whichever is first. A later pick under
 * the same `key` supersedes an earlier one that is still waiting.
 */
export function applyWhenPieceArtReady(
  key: string,
  hrefs: readonly string[],
  apply: () => void,
  waitMs: number = PIECE_ART_WAIT_MS,
): void {
  const pick = (latestPick.get(key) ?? 0) + 1;
  latestPick.set(key, pick);
  if (pieceArtReady(hrefs)) {
    apply();
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  void Promise.race([warmPieceArt(hrefs), timeout]).then(() => {
    clearTimeout(timer);
    if (latestPick.get(key) === pick) apply();
  });
}

/** Test hook: forget every decoded and pending href. */
export function resetPieceArtWarmForTest(): void {
  decoded.clear();
  inflight.clear();
  held.clear();
  latestPick.clear();
}
