// Engine lines in the move list's own notation. The engine panel prints a PV
// beside the move list, so its moves are spelled by the same function that
// spells the move list (the tree adapter's moveLabel), replayed from the
// position the engine searched. One path for every review surface: a reader's
// notation setting reaches the lines because it already reaches the move list.

export interface MoveListPvHooks<Move, Truth> {
  /** The engine's UCI token as a move from `truth`, or null if unreadable. */
  decode(uci: string, truth: Truth): Move | null;
  isLegal(truth: Truth, move: Move): boolean;
  applyMove(truth: Truth, move: Move): Truth;
  /** The move list's label for `move` played from `parentTruth`. */
  moveLabel(move: Move, parentTruth: Truth): string;
  /** The variant's per-move spelling, for moves the rules cannot replay. */
  fallback(uci: string): string;
}

/** Label every move of `pvUci` as the move list would, starting at `start`.
 *  From the first move that cannot be decoded, is illegal, or fails to label,
 *  the rest of the line falls back to the variant's per-move spelling: the
 *  board after it is no longer one the rules can vouch for. */
export function pvMoveListLabels<Move, Truth>(
  pvUci: readonly string[],
  start: Truth,
  hooks: MoveListPvHooks<Move, Truth>,
): string[] {
  const labels: string[] = [];
  let truth: Truth | null = start;
  for (const uci of pvUci) {
    let label: string | null = null;
    if (truth !== null) {
      try {
        const move = hooks.decode(uci, truth);
        if (move && hooks.isLegal(truth, move)) {
          const text = hooks.moveLabel(move, truth);
          truth = hooks.applyMove(truth, move);
          label = text;
        }
      } catch {
        label = null;
      }
      if (label === null) truth = null;
    }
    labels.push(label ?? hooks.fallback(uci));
  }
  return labels;
}
