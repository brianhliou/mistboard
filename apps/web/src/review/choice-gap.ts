// How close a chance ply's played choice came to the engine's best, for a quiet
// line under the move in the review move list ("2nd choice, 0.6 below best").
// The glyph only appears past the 5-point inaccuracy bar, so a game of small
// gaps reads as perfect play; this line makes those gaps visible without
// grading them. Pure: no DOM.
//
// The engine ranked every legal move but only the top three plus the played one
// are stored, so the copy names the rank and never "of 3".

import { t } from '../i18n/catalog.js';
import { currentLocale, type Locale } from '../i18n/locale.js';
import type { DecisionMoveInfo } from './analysis-marks.js';

/** Below this spread across the stored candidates the choice did not matter (a
 *  decided position, a forced move), and the line is hidden. */
export const CHOICE_GAP_FLAT = 0.1;

/** "2nd", "3rd", "11th", "21st". */
export function englishOrdinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** The gap line for one chance ply, or null when there is nothing to say: no
 *  decision data, no stored played row, or every stored candidate within 0.1. */
export function choiceGapText(
  info: Pick<DecisionMoveInfo, 'playedRank' | 'candidates'> | null | undefined,
  locale: Locale = currentLocale(),
): string | null {
  const candidates = info?.candidates ?? [];
  const rank = info?.playedRank;
  const played = candidates.find((candidate) => candidate.played);
  if (!rank || !played) return null;
  const wins = candidates.map((candidate) => candidate.win);
  const best = Math.max(...wins);
  if (best - Math.min(...wins) < CHOICE_GAP_FLAT) return null;
  if (rank === 1) return t('review.choiceGap.top', {}, locale);
  const rankText = locale === 'en' ? englishOrdinal(rank) : String(rank);
  // Floored to the tenth, so the number shown never reaches a grade the move did
  // not earn (4.96 reads 4.9, under the 5-point bar, as its missing glyph says).
  const gap = Math.floor(Math.max(0, best - played.win) * 10 + 1e-9) / 10;
  if (gap < CHOICE_GAP_FLAT) return t('review.choiceGap.within', { rank: rankText }, locale);
  return t('review.choiceGap.below', { rank: rankText, gap: gap.toFixed(1) }, locale);
}
