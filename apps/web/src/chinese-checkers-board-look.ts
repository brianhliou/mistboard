// The board look and marble paint on the Chinese checkers game page (#1232).
// Look b is the board everywhere; ?ccboard=classic|a|c|d swaps in another
// look to compare live, and ?ccmarbles=shaded paints the marbles lit. No
// flag, or any other value, keeps the defaults.
//
// In a dev build only, ?ccRows=<fraction> (0.5 to 1, for example 0.866 for
// the equilateral board the default 0.645 replaced)
// redraws every Chinese checkers board on the page with flatter or taller
// rows, to compare shapes by eye: live game, finished game and analysis. A
// production build drops the branch (import.meta.env.DEV is false there), so
// a visitor's board always has the default rows.

import {
  type ChineseCheckersBoardLook,
  type ChineseCheckersMarbleStyle,
  chineseCheckersViewBox,
  parseChineseCheckersBoardLook,
  parseChineseCheckersMarbleStyle,
  parseChineseCheckersRowFraction,
  setChineseCheckersRowFraction,
} from '@mistboard/board-render';

export function chineseCheckersBoardLookFromSearch(
  search: string,
): ChineseCheckersBoardLook | null {
  return parseChineseCheckersBoardLook(new URLSearchParams(search).get('ccboard'));
}

export function chineseCheckersMarbleStyleFromSearch(
  search: string,
): ChineseCheckersMarbleStyle | null {
  return parseChineseCheckersMarbleStyle(new URLSearchParams(search).get('ccmarbles'));
}

/** The look for the current page; null is the renderer's default. */
export function currentChineseCheckersBoardLook(): ChineseCheckersBoardLook | null {
  return typeof location === 'undefined'
    ? null
    : chineseCheckersBoardLookFromSearch(location.search);
}

/** The marble paint for the current page; null is the renderer's default. */
export function currentChineseCheckersMarbleStyle(): ChineseCheckersMarbleStyle | null {
  return typeof location === 'undefined'
    ? null
    : chineseCheckersMarbleStyleFromSearch(location.search);
}

/** The ?ccRows value in a search string, else null (the default rows). */
export function chineseCheckersRowFractionFromSearch(search: string): number | null {
  return parseChineseCheckersRowFraction(new URLSearchParams(search).get('ccRows'));
}

/**
 * Dev builds only: apply ?ccRows to every board this page draws, and size the
 * board's box to the new shape (live-chinese-checkers.css reads
 * --cc-board-aspect under [data-cc-rows]). Returns the fraction applied, or
 * null when the page keeps the default.
 */
export function applyChineseCheckersRowsFlag(
  search: string | null = typeof location === 'undefined' ? null : location.search,
  dev: boolean = import.meta.env.DEV,
): number | null {
  if (!dev || search === null) return null;
  const fraction = chineseCheckersRowFractionFromSearch(search);
  if (fraction === null) return null;
  setChineseCheckersRowFraction(fraction);
  if (typeof document !== 'undefined') {
    const { width, height } = chineseCheckersViewBox(fraction);
    const root = document.documentElement;
    root.dataset.ccRows = String(fraction);
    root.style.setProperty('--cc-board-aspect', String(width / height));
  }
  return fraction;
}

applyChineseCheckersRowsFlag();
