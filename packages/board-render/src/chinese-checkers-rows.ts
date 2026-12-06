// The Chinese checkers board's row height (#1232): how far apart neighbouring
// rows of holes are, as a fraction of the hole spacing. Every place that
// places a hole reads it from here: hole centres, hit testing, the outline and
// home triangles, the viewBox, and through them the move path, the review
// arrows, the animation and the share card.
//
// The default, 0.645, is the flatter "Jungle" shape (decided 2026-12-03 after
// three shapes were compared side by side): the holes span about 1.29 times
// as tall as wide, near the Jungle board's proportions, and the board's
// viewBox is 312 x 381.6 (its height set by the classic plate's tips, the
// outline needing 374.61). sqrt(3) / 2 is the equilateral value, where every
// neighbour is one spacing away and the neighbour scale below is exactly 1
// (a 312 x 508.49 board, about 1.73 times as tall as wide).
// Below sqrt(3) / 2 diagonal neighbours come closer than a spacing
// (sqrt(1/4 + f^2), about 0.82 at the default), so the marble, its selection
// disc, its tap target and the outline's margin shrink by that distance; row
// neighbours stay a spacing apart. Above sqrt(3) / 2 nothing grows.
//
// The runtime override exists only to compare shapes by eye: the web app sets
// it from ?ccRows in a dev build (chinese-checkers-board-look.ts;
// ?ccRows=0.866 shows the equilateral board). Nothing in
// production calls the setter, so every board there draws the default.

/** Row height over hole spacing: the flatter "Jungle" shape. sqrt(3) / 2
 * would draw equilateral triangles. */
export const CHINESE_CHECKERS_ROW_FRACTION = 0.645;

/** The range a row fraction may take: flatter than 0.5 crowds the diagonals
 * below 0.71 of a spacing, taller than 1 is past any shape worth comparing. */
export const CHINESE_CHECKERS_ROW_FRACTION_MIN = 0.5;
export const CHINESE_CHECKERS_ROW_FRACTION_MAX = 1;

let current = CHINESE_CHECKERS_ROW_FRACTION;

/** The row fraction boards draw with when none is passed: the default unless
 * a dev build set another. */
export function chineseCheckersRowFraction(): number {
  return current;
}

/** Dev comparison only: draw every later board with another row fraction;
 * null or an out-of-range value restores the default. */
export function setChineseCheckersRowFraction(value: number | null): void {
  current = isRowFraction(value) ? value : CHINESE_CHECKERS_ROW_FRACTION;
}

function isRowFraction(value: number | null | undefined): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= CHINESE_CHECKERS_ROW_FRACTION_MIN &&
    value <= CHINESE_CHECKERS_ROW_FRACTION_MAX
  );
}

/** A row fraction from a query value (`0.645`), else null (the default). */
export function parseChineseCheckersRowFraction(value: string | null | undefined): number | null {
  const text = (value ?? '').trim();
  if (!/^\d*\.?\d+$/.test(text)) return null;
  const parsed = Number(text);
  return isRowFraction(parsed) ? parsed : null;
}

/** The scale applied to everything sized against the nearest neighbour (the
 * marble, selection disc, tap target, outline margin): the diagonal
 * neighbour distance in spacings, capped at 1: exactly 1 at sqrt(3) / 2,
 * about 0.82 at the default. */
export function chineseCheckersNeighbourScale(rowFraction: number): number {
  return Math.min(1, Math.hypot(0.5, rowFraction));
}
