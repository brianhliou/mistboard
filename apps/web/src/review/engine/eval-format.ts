// Shared score formatting for the engine panel and the on-board eval bar, so the
// number and the gauge always agree. All inputs are from Red's POV (positive =
// Red better), matching how the review board normalises engine scores.

import { CHINESE_CHECKERS_WIN_PCT_K, WIN_PCT_K, winPercent } from '@mistboard/game';

/** Sign a rounded score. A value that rounds to zero is plain zero: a score of
 *  -3 centipawns is level at this precision, not "-0.0", and +3 is not "+0.0". */
function signed(rounded: string): string {
  const value = Number(rounded);
  if (value === 0) return rounded.replace('-', '');
  return value > 0 ? `+${rounded}` : rounded;
}

export function formatEval(cp: number | null, mate: number | null): string {
  if (mate != null) return `${mate > 0 ? '#' : '-#'}${Math.abs(mate)}`;
  if (cp == null) return '–';
  // The server encodes an already-checkmated position (mate 0) as a decisive
  // ±30000cp — render it as the checkmate it is, not as "+300.0".
  if (Math.abs(cp) >= 30000) return cp > 0 ? '#' : '-#';
  return signed((cp / 100).toFixed(1));
}

/** Misty transports its normalized [-1, 1] evaluation through the shared
 *  integer score field as value * 1000. Keep that native scale visible instead
 *  of presenting it as a chess pawn score. */
export function formatMistyEval(cp: number | null, mate: number | null): string {
  if (mate != null) return formatEval(cp, mate);
  if (cp == null) return '–';
  return signed((cp / 1000).toFixed(2));
}

/** Chinese checkers scores are tenths of a row of progress (#1232), carried in
 *  the centipawn field. As with Misty, the native scale stays visible rather
 *  than reading as a chess pawn score: +61 is "+6.1", six rows ahead, where the
 *  chess format would print "+0.6". A found finish keeps the shared "#n". */
export function formatChineseCheckersEval(cp: number | null, mate: number | null): string {
  if (mate != null) return formatEval(cp, mate);
  if (cp == null) return '–';
  if (Math.abs(cp) >= 30000) return formatEval(cp, mate);
  return signed((cp / 10).toFixed(1));
}

/** A Go score is a win rate written as linear cp: +1000 a sure win for the
 *  first seat (Black), 0 even. Both the stored KataGo analysis
 *  (go-analysis.ts goWinrateToCp) and the browser search write it. Read back as
 *  the leader's chance: "B 73%", "W 61%". */
export function formatGoEval(cp: number | null, mate: number | null = null): string {
  if (mate != null) return mate > 0 ? 'B 100%' : 'W 100%';
  if (cp == null || !Number.isFinite(cp)) return '';
  const black = Math.max(0, Math.min(1, (cp / 1000 + 1) / 2));
  return black >= 0.5 ? `B ${Math.round(black * 100)}%` : `W ${Math.round((1 - black) * 100)}%`;
}

// Rough logistic map from centipawns to Red win probability, for the gauge fill.
// The default scale is a display heuristic, not a calibrated model; an engine
// with a fitted curve (winPercentK) passes its own constant `k`.
export function winProbRed(cp: number | null, mate: number | null, k = 1 / 320): number {
  if (mate != null) return mate > 0 ? 1 : 0;
  if (cp == null) return 0.5;
  return 1 / (1 + Math.exp(-cp * k));
}

// Positional assessment glyph (chess informant symbols, red as the "White" side).
// Marks the value at the END of a server-analysis variation, the way an opening
// book closes a line: a symbol reads faster than a number when the point is
// "who stands better", not "by exactly how much". Thresholds are in Red-POV
// centipawns and mirror the common informant bands; a mate is always decisive.
//
//   =   equal        ⩲ red slight   ⩱ black slight
//   ±   red clear     ∓ black clear
//   +−  red winning   −+ black winning
const ADVANTAGE_SLIGHT_CP = 60;
const ADVANTAGE_CLEAR_CP = 180;
const ADVANTAGE_WINNING_CP = 450;

/** The lower edges of the slight, clear and winning bands, in the engine's own
 *  score units, from Red's POV. */
export type AdvantageBands = {
  readonly slight: number;
  readonly clear: number;
  readonly winning: number;
};

/** The chess bands, in centipawns. */
export const CHESS_ADVANTAGE_BANDS: AdvantageBands = Object.freeze({
  slight: ADVANTAGE_SLIGHT_CP,
  clear: ADVANTAGE_CLEAR_CP,
  winning: ADVANTAGE_WINNING_CP,
});

/** Bands for an engine with its own fitted logistic win curve (`k`): each edge
 *  sits at the win chance the chess edge has on the chess curve (WIN_PCT_K),
 *  so a symbol means the same odds whatever the engine's units. On zero-
 *  intercept logistics that is the chess edge scaled by WIN_PCT_K / k. */
export function advantageBandsForWinK(k: number): AdvantageBands {
  const scale = WIN_PCT_K / k;
  return Object.freeze({
    slight: ADVANTAGE_SLIGHT_CP * scale,
    clear: ADVANTAGE_CLEAR_CP * scale,
    winning: ADVANTAGE_WINNING_CP * scale,
  });
}

/** Chinese checkers (#1232) on its own win curve: about 56%, 66% and 84% for
 *  Red, the chess bands' odds, in tenths of a row. With the chess bands 60
 *  units (already a near-certain win) still read "=". */
export const CHINESE_CHECKERS_ADVANTAGE_BANDS: AdvantageBands = advantageBandsForWinK(
  CHINESE_CHECKERS_WIN_PCT_K,
);

export function advantageSymbol(
  cp: number | null,
  mate: number | null,
  bands: AdvantageBands = CHESS_ADVANTAGE_BANDS,
): string {
  if (mate != null) return mate > 0 ? '+−' : '−+';
  if (cp == null) return '';
  if (Math.abs(cp) >= 30000) return cp > 0 ? '+−' : '−+';
  const a = Math.abs(cp);
  if (a < bands.slight) return '=';
  const red = cp > 0;
  if (a < bands.clear) return red ? '⩲' : '⩱';
  if (a < bands.winning) return red ? '±' : '∓';
  return red ? '+−' : '−+';
}

/** advantageSymbol on the Chinese checkers bands. */
export function chineseCheckersAdvantageSymbol(cp: number | null, mate: number | null): string {
  return advantageSymbol(cp, mate, CHINESE_CHECKERS_ADVANTAGE_BANDS);
}

/** The same bands for Red's expected score in [0, 1]. Compare on the score
 *  scale: rounding an inverse-logistic cp moves a boundary by half a cp, and
 *  even an unrounded inverse can put an exact boundary just below its band. */
export function advantageSymbolForScore(score: number): string {
  if (score >= winPercent(ADVANTAGE_WINNING_CP, null) / 100) return '+−';
  if (score <= winPercent(-ADVANTAGE_WINNING_CP, null) / 100) return '−+';
  if (score >= winPercent(ADVANTAGE_CLEAR_CP, null) / 100) return '±';
  if (score <= winPercent(-ADVANTAGE_CLEAR_CP, null) / 100) return '∓';
  if (score >= winPercent(ADVANTAGE_SLIGHT_CP, null) / 100) return '⩲';
  if (score <= winPercent(-ADVANTAGE_SLIGHT_CP, null) / 100) return '⩱';
  return '=';
}
