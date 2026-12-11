// A scored Go result in words, shared by the room (live-go.ts) and the
// finished game's review (go-postgame.ts) so the two cards read the same.
import { t } from './i18n/catalog.js';

type GoSide = 'black' | 'white';

export type GoCount = { readonly black: number; readonly white: number; readonly komi: number };
export type GoScoredCount = GoCount & { readonly margin: number };

function colorWord(color: GoSide): string {
  return t(color === 'black' ? 'setup.black' : 'setup.white');
}

/** Each side's total, komi already added to White's, so nobody has to add:
 *  "Black 50, White 38.5", with "(31 + 7.5 komi)" as the explanation. */
export function goCountLines(score: GoCount): { totals: string; komi: string | null } {
  return {
    totals: t('live.goScoreLine', {
      black: String(score.black),
      white: String(score.white + score.komi),
    }),
    komi: score.komi
      ? t('live.goScoreKomi', { white: String(score.white), komi: String(score.komi) })
      : null,
  };
}

/** "Black wins by 11.5 points: Black 50, White 38.5 (31 + 7.5 komi)"; a tie
 *  (jigo, possible with whole-number komi) reads "Draw: Black 41, White 41
 *  (34 + 7 komi)". */
export function goPointsBreakdown(winner: GoSide | null, score: GoScoredCount): string {
  const count = goCountLines(score);
  return t('result.goPointsBreakdown', {
    line: winner
      ? t('result.goWinsByPoints', { color: colorWord(winner), margin: String(score.margin) })
      : t('result.draw'),
    count: count.komi ? `${count.totals} ${count.komi}` : count.totals,
  });
}

/** The info card's one line: "White wins by 38.5" and, muted after a middle
 *  dot, "63.5 to 25" (winner's total first, komi in White's). The komi working
 *  is the line's hover text, the full breakdown above. A tie reads "Draw" and
 *  "41 to 41". */
export function goCardResult(
  winner: GoSide | null,
  score: GoScoredCount,
): { line: string; detail: string; title: string } {
  const white = score.white + score.komi;
  const [won, lost] = winner === 'white' ? [white, score.black] : [score.black, white];
  return {
    line: winner
      ? t('result.goWinsByMargin', { color: colorWord(winner), margin: String(score.margin) })
      : t('result.draw'),
    detail: t('result.goTotals', { winner: String(won), loser: String(lost) }),
    title: goPointsBreakdown(winner, score),
  };
}
