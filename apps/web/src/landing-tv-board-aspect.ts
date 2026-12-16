// The homepage TV's board shape, published for landing.css.
//
// On the desktop band the viewer board is width-flush with the left rail when
// that fits under the xiangqi board's height, and height-flush (narrower,
// centred) when it would be taller, so a tall board (Jungle, Chinese checkers,
// the next one) never grows the band and stretches the hero beside it. The rule
// is min(rail width, max height x board aspect), and CSS cannot read a board's
// shape, so this reads it from the board SVG's viewBox and sets it on the
// viewer root as --showcase-board-aspect (width over height). A board with no
// viewBox (chess's chessground, the loading skeleton) leaves it unset, which
// the stylesheet reads as square.

export const SHOWCASE_BOARD_ASPECT_VAR = '--showcase-board-aspect';

// The board itself, never a seat disc or a reserve piece: a renderer's board
// SVG is the direct child of its .replay-board host.
const BOARD_SVG_SELECTOR = '.replay-board > svg[viewBox]';

/** Width over height of a viewBox ("minX minY width height"), or null. */
export function boardAspectFromViewBox(viewBox: string | null | undefined): number | null {
  if (!viewBox) return null;
  const parts = viewBox
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4) return null;
  const [, , width, height] = parts as [number, number, number, number];
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return width / height;
}

/** Set (or clear) the root's board aspect from the board it holds now. */
export function syncShowcaseBoardAspect(root: HTMLElement): void {
  const svg = root.querySelector(BOARD_SVG_SELECTOR);
  const aspect = boardAspectFromViewBox(svg?.getAttribute('viewBox'));
  const next = aspect === null ? '' : String(Math.round(aspect * 10_000) / 10_000);
  if (root.style.getPropertyValue(SHOWCASE_BOARD_ASPECT_VAR) === next) return;
  if (next) root.style.setProperty(SHOWCASE_BOARD_ASPECT_VAR, next);
  else root.style.removeProperty(SHOWCASE_BOARD_ASPECT_VAR);
}

/**
 * Keep the aspect in step as the TV swaps games and renderers redraw. Mutation
 * callbacks run before the next paint, so a tall board never shows one frame at
 * the width-flush size. Returns a stop function.
 */
export function trackShowcaseBoardAspect(root: HTMLElement): () => void {
  syncShowcaseBoardAspect(root);
  if (typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver(() => syncShowcaseBoardAspect(root));
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['viewBox'],
  });
  return () => observer.disconnect();
}
