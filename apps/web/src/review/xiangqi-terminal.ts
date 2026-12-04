// Who has won a xiangqi position whose side to move has no legal move. In
// xiangqi that is a loss whether the general is in check (checkmate) or not
// (stalemate), so the side that just moved has won. Decided from the position
// by the rules' own legal-move generation, never from the recorded result: a
// resigned or timed-out game's last position still has moves and reads null.

import {
  getStandardXiangqiLegalMoves,
  type XiangqiColor,
  type XiangqiGameState,
} from '@mistboard/game';

const other = (color: XiangqiColor): XiangqiColor => (color === 'red' ? 'black' : 'red');

/** The side to move in `truth`: the status names it while the game is on; once
 *  the kernel has called the game, it is whoever did not make the last move. */
function sideToMove(truth: XiangqiGameState): XiangqiColor | null {
  if (truth.status.type === 'playing') return truth.status.turn;
  const mover = truth.lastMove ? truth.board[truth.lastMove.to]?.color : undefined;
  return mover ? other(mover) : null;
}

export function xiangqiNoMoveWinner(truth: XiangqiGameState): XiangqiColor | null {
  const toMove = sideToMove(truth);
  if (!toMove) return null;
  try {
    const position: XiangqiGameState = { ...truth, status: { type: 'playing', turn: toMove } };
    return getStandardXiangqiLegalMoves(position).length === 0 ? other(toMove) : null;
  } catch {
    // A position the rules cannot set up (no general) has no verdict to show.
    return null;
  }
}
