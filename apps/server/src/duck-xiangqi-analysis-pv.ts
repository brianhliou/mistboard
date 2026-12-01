// Duck Xiangqi whole-game analysis: Fairy-Stockfish's turn tokens to our turns.
//
// FSF writes a duck turn as ONE token with two halves, `b3e3,e3h9`: the piece
// move, a comma, then the duck's move, whose "from" is the piece's destination
// (FSF gates the duck in from the square the piece just reached). Our turn is
// `{from, to, duckTo}`, and the review tree keys a turn as `b3e3@h9`
// (duckXiangqiTurnKey in apps/web/src/review/duck-xiangqi-tree-adapter.ts),
// which is also what its `fromUci` reads. So the stored analysis carries that
// key, never the engine's token: the review has no Duck Xiangqi engine to own a
// second dialect, and a key is the one string the tree, the "... was best"
// advice and the best-played regrade all compare against.
//
// The one turn the two sides spell differently is the GENERAL CAPTURE. The game
// ends on it, so the kernel wants `duckTo: null` and has one such turn, while
// FSF lists it once per duck point with a duck half that means nothing. The
// converter therefore tries the full turn first and only then the bare capture,
// and the kernel's own `isDuckXiangqiLegalTurn` decides both, so a malformed or
// illegal token converts to nothing rather than to a guess.
//
// A PV is replayed through the kernel from the position it was searched in and
// cut at the first token that does not convert, or once the line has ended the
// game; a PV can never graft a move the board would refuse.
//
// The same asymmetry runs the other way for the sweep's INPUT. The live bot
// never sends a general capture as history (the game is over by then), so
// duckXiangqiTurnToFsfUci spells it bare, `d8e10`. FSF's `position … moves`
// refuses that token and silently stops applying the list there, so a game won
// by a general capture would have its last ply scored in the position BEFORE
// the capture, with the wrong side to move. duckXiangqiAnalysisFsfMoves gives
// the capture a duck half FSF accepts; which point it names cannot matter,
// since nothing moves after it.

import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  type DuckXiangqiGameState,
  type DuckXiangqiSquare,
  type DuckXiangqiTurn,
  duckXiangqiDuckDestinations,
  isDuckXiangqiLegalTurn,
} from '@mistboard/game';
import type { SweepPlyEval } from './game-analysis-sweep.js';

const SQUARE = '([a-i](?:10|[1-9]))';
const FSF_TURN = new RegExp(`^${SQUARE}${SQUARE}(?:,${SQUARE}${SQUARE})?$`);

/** The review tree's node key for a turn: `b3e3@h9`, or `e2e10` for a general capture. */
export function duckXiangqiAnalysisKey(turn: DuckXiangqiTurn): string {
  return turn.duckTo === null ? `${turn.from}${turn.to}` : `${turn.from}${turn.to}@${turn.duckTo}`;
}

/** One FSF duckxiangqi token, read in `state`, as the kernel's legal turn; null otherwise. */
export function duckXiangqiFsfTokenToTurn(
  state: DuckXiangqiGameState,
  token: string,
): DuckXiangqiTurn | null {
  const match = FSF_TURN.exec(token);
  if (!match) return null;
  const from = match[1] as DuckXiangqiSquare;
  const to = match[2] as DuckXiangqiSquare;
  const duckFrom = match[3] as DuckXiangqiSquare | undefined;
  const duckTo = match[4] as DuckXiangqiSquare | undefined;
  // The duck half always starts where the piece landed; anything else is not a
  // turn FSF can have meant.
  if (duckFrom !== undefined && duckFrom !== to) return null;
  if (duckTo !== undefined) {
    const turn: DuckXiangqiTurn = { from, to, duckTo };
    if (isDuckXiangqiLegalTurn(state, turn)) return turn;
  }
  const capture: DuckXiangqiTurn = { from, to, duckTo: null };
  return isDuckXiangqiLegalTurn(state, capture) ? capture : null;
}

/**
 * A game's turns as the FSF `position startpos moves …` list. Every ordinary turn
 * is `from to , to duckTo`; a general capture borrows the first duck point FSF
 * would list for it. Stops at the first turn the kernel refuses, as the replay
 * in duckXiangqiAnalysisPliesToKeys does, so the two always agree on the plies.
 */
export function duckXiangqiAnalysisFsfMoves(turns: readonly DuckXiangqiTurn[]): string[] {
  const out: string[] = [];
  let state = createInitialDuckXiangqiState('analysis');
  for (const turn of turns) {
    if (state.status.type !== 'playing' || !isDuckXiangqiLegalTurn(state, turn)) break;
    const duckTo =
      turn.duckTo ?? duckXiangqiDuckDestinations(state.board, state.duck, turn.from, turn.to)[0];
    if (duckTo === undefined) break;
    out.push(`${turn.from}${turn.to},${turn.to}${duckTo}`);
    state = applyDuckXiangqiTurn(state, turn);
  }
  return out;
}

/** A PV of FSF tokens from `state`, as turns, cut at the first token that does not convert. */
export function duckXiangqiFsfPvToTurns(
  state: DuckXiangqiGameState,
  tokens: readonly string[],
): DuckXiangqiTurn[] {
  const turns: DuckXiangqiTurn[] = [];
  let at = state;
  for (const token of tokens) {
    if (at.status.type !== 'playing') break;
    const turn = duckXiangqiFsfTokenToTurn(at, token);
    if (!turn) break;
    turns.push(turn);
    at = applyDuckXiangqiTurn(at, turn);
  }
  return turns;
}

/**
 * Rewrite a sweep's `best` and `pv` from FSF tokens to review keys, each read in
 * the position its ply was searched in (the position after `turns[0..ply)`).
 * Scores and every other field pass through untouched.
 */
export function duckXiangqiAnalysisPliesToKeys(
  turns: readonly DuckXiangqiTurn[],
  plies: readonly SweepPlyEval[],
): SweepPlyEval[] {
  const states: DuckXiangqiGameState[] = [createInitialDuckXiangqiState('analysis')];
  for (const turn of turns) {
    const last = states[states.length - 1] as DuckXiangqiGameState;
    if (last.status.type !== 'playing' || !isDuckXiangqiLegalTurn(last, turn)) break;
    states.push(applyDuckXiangqiTurn(last, turn));
  }
  return plies.map((entry) => {
    const state = states[entry.ply];
    const { pv: _pv, ...rest } = entry;
    if (!state) return { ...rest, best: null };
    const bestTurn = entry.best ? duckXiangqiFsfTokenToTurn(state, entry.best) : null;
    const pv = duckXiangqiFsfPvToTurns(state, entry.pv ?? []).map(duckXiangqiAnalysisKey);
    return {
      ...rest,
      best: bestTurn ? duckXiangqiAnalysisKey(bestTurn) : null,
      ...(pv.length ? { pv } : {}),
    };
  });
}
