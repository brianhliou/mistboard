// The engine's note under a move in the review move list when the played choice fell
// clearly short of the engine's best without reaching the 5-point inaccuracy
// bar ("Engine's 2nd choice. f1 was best, by 2.7."). Pure: no DOM.
//
// Shown only from CHOICE_GAP_MIN up. A deeper-search test on a finished Banqi
// game (2026-12-17, 200k to 16M nodes) found the engine's top choice swapping
// between budgets whenever candidates sat within about 2 win points, so smaller
// gaps are search noise and would read as signal.
//
// The engine ranked every legal move but only the top three plus the played one
// are stored, so the copy names the rank and never "of 3".

import { t } from '../i18n/catalog.js';
import { currentLocale, type Locale } from '../i18n/locale.js';
import type { DecisionMoveInfo } from './analysis-marks.js';

/** Gaps below this (win points) are within the engine's own noise and hidden. */
export const CHOICE_GAP_MIN = 2;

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

/** The gap line for one chance ply, or null when there is nothing worth saying:
 *  no decision data, no stored played row, the played move was the engine's
 *  first choice, or it fell less than CHOICE_GAP_MIN below the best. */
export function choiceGapText(
  info: Pick<DecisionMoveInfo, 'playedRank' | 'candidates'> | null | undefined,
  locale: Locale = currentLocale(),
): string | null {
  const candidates = info?.candidates ?? [];
  const rank = info?.playedRank;
  const played = candidates.find((candidate) => candidate.played);
  if (!rank || rank < 2 || !played) return null;
  const top = candidates.reduce((a, b) => (b.win > a.win ? b : a));
  const best = top.win;
  // Floored to the tenth, so the number shown never reaches a grade the move did
  // not earn (4.96 reads 4.9, under the 5-point bar, as its missing glyph says).
  const gap = Math.floor(Math.max(0, best - played.win) * 10 + 1e-9) / 10;
  if (gap < CHOICE_GAP_MIN) return null;
  const rankText = locale === 'en' ? englishOrdinal(rank) : String(rank);
  return t(
    'review.choiceGap.below',
    { rank: rankText, best: top.label, gap: gap.toFixed(1) },
    locale,
  );
}
