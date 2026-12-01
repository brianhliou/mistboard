// The trial board look on the Chinese checkers game page (#1232):
// ?ccboard=a|b|c|d picks one of the line-drawn looks to judge live; no flag,
// or any other value, keeps the original board.

import {
  type ChineseCheckersBoardLook,
  parseChineseCheckersBoardLook,
} from '@mistboard/board-render';

export function chineseCheckersBoardLookFromSearch(
  search: string,
): ChineseCheckersBoardLook | null {
  return parseChineseCheckersBoardLook(new URLSearchParams(search).get('ccboard'));
}

/** The look for the current page. */
export function currentChineseCheckersBoardLook(): ChineseCheckersBoardLook | null {
  return typeof location === 'undefined'
    ? null
    : chineseCheckersBoardLookFromSearch(location.search);
}
