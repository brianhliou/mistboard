// The board look and marble paint on the Chinese checkers game page (#1232).
// Look b is the board everywhere; ?ccboard=classic|a|c|d swaps in another
// look to compare live, and ?ccmarbles=shaded paints the marbles lit. No
// flag, or any other value, keeps the defaults.

import {
  type ChineseCheckersBoardLook,
  type ChineseCheckersMarbleStyle,
  parseChineseCheckersBoardLook,
  parseChineseCheckersMarbleStyle,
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
