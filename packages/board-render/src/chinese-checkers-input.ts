// Tap-tap move entry for the Chinese checkers board (#1232, slice 3). Pure:
// the caller feeds it the hole a tap landed on (chineseCheckersHoleFromClient,
// null off the board) and renders the selection it returns.
//
//   tap own piece          -> select it, its legal destinations show
//   tap a shown destination -> the move, selection cleared
//   tap another own piece  -> reselect
//   tap the selected piece -> clear
//   tap an own piece with no legal move -> clear (the room says why)
//   tap anything else      -> clear

import type {
  ChineseCheckersMove,
  ChineseCheckersSide,
  ChineseCheckersState,
} from '@mistboard/game';
import { getChineseCheckersDestinations } from '@mistboard/game/variants-chinese-checkers';

export type ChineseCheckersSelection = {
  readonly selected: number | null;
  readonly destinations: readonly number[];
};

export const CHINESE_CHECKERS_NO_SELECTION: ChineseCheckersSelection = Object.freeze({
  selected: null,
  destinations: Object.freeze([]) as readonly number[],
});

export type ChineseCheckersInputContext = {
  readonly board: readonly (ChineseCheckersSide | null)[];
  /** The side this viewer may move now, or null (not their turn, a
   * spectator, a finished game): then nothing selects. */
  readonly mover: ChineseCheckersSide | null;
  readonly destinationsOf: (from: number) => readonly number[];
};

/** The input context for a viewer playing `viewer` in a kernel state. */
export function chineseCheckersInputContext(
  state: ChineseCheckersState,
  viewer: ChineseCheckersSide | null,
): ChineseCheckersInputContext {
  const mover = state.status.type === 'playing' && viewer === state.turn ? viewer : null;
  return {
    board: state.board,
    mover,
    destinationsOf: (from) => getChineseCheckersDestinations(state, from),
  };
}

export type ChineseCheckersTapResult = {
  readonly selection: ChineseCheckersSelection;
  readonly move: ChineseCheckersMove | null;
};

export function chineseCheckersTap(
  current: ChineseCheckersSelection,
  hole: number | null,
  context: ChineseCheckersInputContext,
): ChineseCheckersTapResult {
  const clear = { selection: CHINESE_CHECKERS_NO_SELECTION, move: null };
  if (hole === null || context.mover === null) return clear;
  if (current.selected !== null && current.destinations.includes(hole)) {
    return { selection: CHINESE_CHECKERS_NO_SELECTION, move: { from: current.selected, to: hole } };
  }
  if (hole === current.selected) return clear;
  if (context.board[hole] === context.mover) {
    const destinations = context.destinationsOf(hole);
    if (destinations.length === 0) return clear;
    return { selection: { selected: hole, destinations: [...destinations] }, move: null };
  }
  return clear;
}
