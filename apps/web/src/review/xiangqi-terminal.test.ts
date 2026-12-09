import {
  applyStandardXiangqiMove,
  createInitialStandardXiangqiState,
  parseStandardXiangqiFen,
  type XiangqiGameState,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { xiangqiNoMoveWinner } from './xiangqi-terminal.js';

function fen(text: string): XiangqiGameState {
  const parsed = parseStandardXiangqiFen(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

// Red's chariot on the 9th rank boxes the black general in; the other chariot
// swings to the back rank (i8-i10) for mate.
const BEFORE_MATE = '4k4/R8/8R/9/9/9/9/9/9/3K5 w - - 0 1';

describe('xiangqiNoMoveWinner', () => {
  it('names the side that moved once the other has no legal move', () => {
    const mated = applyStandardXiangqiMove(fen(BEFORE_MATE), { from: 'i8', to: 'i10' });
    expect(mated.status).toMatchObject({ type: 'finished', reason: 'checkmate' });
    expect(xiangqiNoMoveWinner(mated)).toBe('red');
  });

  it('reads the position, not the status: a mated position still marked playing', () => {
    const mated = applyStandardXiangqiMove(fen(BEFORE_MATE), { from: 'i8', to: 'i10' });
    expect(xiangqiNoMoveWinner({ ...mated, status: { type: 'playing', turn: 'black' } })).toBe(
      'red',
    );
  });

  it('has no winner where the side to move still has a move', () => {
    expect(xiangqiNoMoveWinner(createInitialStandardXiangqiState('t'))).toBeNull();
    expect(xiangqiNoMoveWinner(fen(BEFORE_MATE))).toBeNull();
  });

  it('has no winner at a resigned game’s last position, which still has moves', () => {
    const played = applyStandardXiangqiMove(createInitialStandardXiangqiState('t'), {
      from: 'h3',
      to: 'e3',
    });
    const resigned: XiangqiGameState = {
      ...played,
      status: { type: 'finished', winner: 'red', reason: 'resignation' },
    };
    expect(xiangqiNoMoveWinner(resigned)).toBeNull();
  });
});
