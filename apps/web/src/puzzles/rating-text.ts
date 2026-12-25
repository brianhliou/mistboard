import type { UserPuzzleRating } from './api.js';

/** A puzzle rating as players see it: "2218", or "2218?" while provisional. */
export function puzzleRatingText(rating: Pick<UserPuzzleRating, 'rating' | 'provisional'>): string {
  return `${rating.rating}${rating.provisional ? '?' : ''}`;
}

/** The change this puzzle made, " +48" in green or " -12" in red; null for none. */
export function puzzleRatingDelta(delta: number | null): HTMLElement | null {
  if (!delta) return null;
  const change = document.createElement('span');
  change.className = `puzzle-rating-delta puzzle-rating-delta--${delta > 0 ? 'up' : 'down'}`;
  change.textContent = ` ${delta > 0 ? '+' : ''}${delta}`;
  return change;
}
