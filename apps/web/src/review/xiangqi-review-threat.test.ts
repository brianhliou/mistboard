import { parseStandardXiangqiFen, type XiangqiGameState } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { ENGINE_THREAT_INK, threatArrowsFromLines } from './engine/engine-arrows.js';
import { xiangqiThreatFen } from './xiangqi-review.js';

// Threat mode (#1284): the engine searches the position on the board with the
// other side to move. The FEN it gets is the same position, turn switched, and
// none at all while the side to move is in check.

function state(fen: string): XiangqiGameState {
  const parsed = parseStandardXiangqiFen(fen);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

describe('xiangqi threat FEN', () => {
  it('is the same position with the other side to move', () => {
    const fen = xiangqiThreatFen(state('4k4/9/9/9/9/R8/9/9/9/3K5 b - - 0 1'));
    expect(fen?.split(' ').slice(0, 2)).toEqual(['4k4/9/9/9/9/R8/9/9/9/3K5', 'w']);
    const back = xiangqiThreatFen(state('4k4/9/9/9/9/R8/9/9/9/3K5 w - - 0 1'));
    expect(back?.split(' ')[1]).toBe('b');
  });

  it('is null while the side to move is in check', () => {
    // The red chariot on e5 gives check down the open e-file.
    expect(xiangqiThreatFen(state('4k4/9/9/9/9/4R4/9/9/9/3K5 b - - 0 1'))).toBeNull();
  });
});

describe('threat arrows', () => {
  it('draw only the best line, in the threat ink', () => {
    const arrows = threatArrowsFromLines([
      { multipv: 2, depth: 10, scoreCp: 10, mate: null, pvUci: ['b2b9'] },
      { multipv: 1, depth: 10, scoreCp: 40, mate: null, pvUci: ['h2e2', 'h9g7'] },
    ]);
    expect(arrows).toHaveLength(1);
    expect(arrows[0]).toMatchObject({
      from: 'h2',
      to: 'e2',
      className: 'xq-arrow--threat',
      color: ENGINE_THREAT_INK,
    });
    expect(threatArrowsFromLines([])).toEqual([]);
  });
});
