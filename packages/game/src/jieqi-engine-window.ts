// What the outside jieqi engines (Pikafish, AB-JChess, jqe) are told about
// repetition. Each knows one rule: a position's third occurrence ends the game,
// whoever completed it. Under the 'jqe-v2' stamp a game can go on past that
// point, and an engine handed such a history treats the position as finished:
// Pikafish answers `bestmove 0000` without searching. So the history a v2 game
// sends is cut to start late enough that the engine's third occurrence is one
// the kernel would also end the game on.

import {
  applyJieqiMove,
  getJieqiLegalMoves,
  type JieqiAdjudicationRule,
  type JieqiGameState,
  type JieqiMove,
  parseJieqiAdjudicationRule,
} from './variants-jieqi.js';

/**
 * The value Pikafish's `Jieqi Rule` option takes for a game's stamp. The binary
 * has only `legacy` and `jqe-v1` and silently ignores anything else, so a new
 * stamp must be mapped here, never passed through.
 */
export function jieqiEngineRuleOption(
  rule: JieqiAdjudicationRule | 'legacy' | undefined,
): 'legacy' | 'jqe-v1' {
  return rule === 'legacy' || !parseJieqiAdjudicationRule(rule) ? 'legacy' : 'jqe-v1';
}

/** Plies to drop so that `state`'s last position counts twice, not three times or more. */
function pliesPastThirdLast(state: JieqiGameState): number {
  const log = state.repetitionLog;
  const key = log?.at(-1)?.key;
  if (!log || state.status.type !== 'playing' || (state.positionCounts?.[key!] ?? 0) < 3) return 0;
  const occurrences = log.flatMap((entry, i) => (entry.key === key ? [i] : []));
  return occurrences.at(-3)! + 1;
}

/** Quiet moves of pieces already face up: the only ones that can repeat a position. */
function reversibleMoves(state: JieqiGameState): JieqiMove[] {
  return getJieqiLegalMoves(state).filter(
    (move) => state.board[move.from]?.faceDown !== true && !state.board[move.to],
  );
}

/**
 * The repetition window to send an engine for `state`, given the position after
 * the last capture or reveal (`start`) and the quiet `moves` since. Unchanged
 * unless the game is stamped 'jqe-v2' and `state`, or a position one or two plies
 * on, is a third occurrence the kernel plays past. Those two plies keep a review
 * from scoring the innocent side's completing move as an instant win.
 */
export function jieqiEngineWindow(
  start: JieqiGameState,
  moves: readonly JieqiMove[],
  state: JieqiGameState,
): { start: JieqiGameState; moves: readonly JieqiMove[] } {
  if (
    parseJieqiAdjudicationRule(state.adjudicationRule) !== 'jqe-v2' ||
    state.status.type !== 'playing' ||
    !Object.values(state.positionCounts ?? {}).some((count) => count >= 2)
  )
    return { start, moves };

  let skip = pliesPastThirdLast(state);
  for (const move of reversibleMoves(state)) {
    const child = applyJieqiMove(state, move);
    skip = Math.max(skip, pliesPastThirdLast(child));
    if ((child.positionCounts?.[child.repetitionLog?.at(-1)?.key ?? ''] ?? 0) < 2) continue;
    for (const reply of reversibleMoves(child))
      skip = Math.max(skip, pliesPastThirdLast(applyJieqiMove(child, reply)));
  }
  skip = Math.min(skip, moves.length);
  let from = start;
  for (const move of moves.slice(0, skip)) {
    const next = applyJieqiMove(from, move);
    if (next === from) throw new Error('jieqi engine window does not replay');
    from = next;
  }
  return { start: from, moves: moves.slice(skip) };
}
