// Crazyhouse Xiangqi whole-game analysis: the engine's better lines, checked.
//
// Fairy-Stockfish spells this variant's moves as the kernel does (`h3h10`,
// drops `N@e5`), so a line needs no translation, but it does need the rules:
// the hands a drop comes from exist only by replaying the captures before it,
// and the engine may search past a point where our repetition rule has already
// ended the game. Each line is therefore replayed through the kernel from the
// position it was searched in and cut at the first move the rules refuse, or
// once the line has ended the game, so a stored line always plays out.

import {
  applyCrazyhouseXiangqiMove,
  type CrazyhouseXiangqiGameState,
  type CrazyhouseXiangqiMove,
  crazyhouseXiangqiMoveFromUci,
  createInitialCrazyhouseXiangqiState,
  isCrazyhouseXiangqiLegalMove,
} from '@mistboard/game';
import type { SweepPlyEval } from './game-analysis-sweep.js';

/** `pv` from `state`, cut at the first token that is not a legal move there. */
export function crazyhouseXiangqiLegalPv(
  state: CrazyhouseXiangqiGameState,
  pv: readonly string[],
): string[] {
  const line: string[] = [];
  let at = state;
  for (const uci of pv) {
    if (at.status.type !== 'playing') break;
    const move = crazyhouseXiangqiMoveFromUci(uci);
    if (!move || !isCrazyhouseXiangqiLegalMove(at, move)) break;
    line.push(uci);
    at = applyCrazyhouseXiangqiMove(at, move);
  }
  return line;
}

/**
 * Cut every ply's `pv` to what the rules allow, each read in the position after
 * `moves[0..ply)`. A line that does not open with that ply's `best` is dropped:
 * the review names `best` in words and draws the line under it, and the two must
 * agree. A dropped line leaves `best`, which the review draws alone. Scores and
 * every other field pass through untouched.
 */
export function crazyhouseXiangqiPliesWithLegalPvs(
  moves: readonly CrazyhouseXiangqiMove[],
  plies: readonly SweepPlyEval[],
): SweepPlyEval[] {
  const states = [createInitialCrazyhouseXiangqiState('analysis')];
  for (const move of moves) {
    const last = states[states.length - 1] as CrazyhouseXiangqiGameState;
    if (last.status.type !== 'playing' || !isCrazyhouseXiangqiLegalMove(last, move)) break;
    states.push(applyCrazyhouseXiangqiMove(last, move));
  }
  return plies.map(({ pv, ...entry }) => {
    const state = states[entry.ply];
    if (!pv || !state || pv[0] !== entry.best) return entry;
    const line = crazyhouseXiangqiLegalPv(state, pv);
    return line.length > 0 ? { ...entry, pv: line } : entry;
  });
}
