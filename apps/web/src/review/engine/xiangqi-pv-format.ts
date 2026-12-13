// Xiangqi engine lines in the reader's notation, for surfaces whose engine
// panel is not a tree review's (the puzzle page, the broadcast's server lines).
// A tree review spells its lines through its move list (pvMoveListLabels);
// these spell them the same way from the searched position alone.

import {
  applyXiangqiRecordMove,
  createInitialStandardXiangqiState,
  formatXiangqiMoves,
  fsfUciToXiangqiSquares,
  parseStandardXiangqiFen,
  type XiangqiGameState,
  type XiangqiMove,
} from '@mistboard/game';
import {
  currentXiangqiNotationStyle,
  xiangqiNotationChangedEvent,
} from '../../xiangqi-notation.js';
import type { EnginePanelOptions, EnginePvLine, EnginePvPosition } from './engine-panel.js';

// Fairy-Stockfish xiangqi UCI back to our `from-to` notation, for a move no
// position can spell. FSF is 1-indexed like us, so this is a plain square split.
export function formatXiangqiEngineMove(uci: string): string {
  const squares = fsfUciToXiangqiSquares(uci);
  return squares ? `${squares.from}-${squares.to}` : uci;
}

// The position an engine request starts from, kept for the next update: the
// panel repaints the same position several times a second while it searches.
let pvStartCache: { key: string; state: XiangqiGameState | null } | null = null;

function xiangqiPvStartState(position: EnginePvPosition): XiangqiGameState | null {
  const key = `${position.initialFen ?? ''}|${position.movesUci.join(' ')}`;
  if (pvStartCache?.key === key) return pvStartCache.state;
  let state: XiangqiGameState | null = position.initialFen
    ? (() => {
        const parsed = parseStandardXiangqiFen(position.initialFen, 'engine-pv');
        return parsed.ok ? parsed.state : null;
      })()
    : createInitialStandardXiangqiState('engine-pv');
  for (const uci of position.movesUci) {
    const squares = state ? fsfUciToXiangqiSquares(uci) : null;
    if (!state || !squares) {
      state = null;
      break;
    }
    const next = applyXiangqiRecordMove(state, squares);
    state = next === state ? null : next;
  }
  pvStartCache = { key, state };
  return state;
}

/** An engine PV in the reader's notation, numbered from the analysed
 *  position's ply (#1278). Null when the start position cannot be rebuilt,
 *  so the panel falls back to formatXiangqiEngineMove. */
export function formatXiangqiEnginePvLine(
  pvUci: readonly string[],
  position: EnginePvPosition,
): EnginePvLine | null {
  const start = xiangqiPvStartState(position);
  if (!start) return null;
  const moves: XiangqiMove[] = [];
  for (const uci of pvUci) {
    const squares = fsfUciToXiangqiSquares(uci);
    if (!squares) return null;
    moves.push(squares);
  }
  const blackToMove = start.status.type === 'playing' && start.status.turn === 'black';
  const startPly = (start.moveNumber - 1) * 2 + (blackToMove ? 1 : 0);
  return {
    startPly: Math.max(0, startPly),
    moves: formatXiangqiMoves(moves, currentXiangqiNotationStyle(), start),
  };
}

/** Everything an engine panel outside a tree review needs to print xiangqi
 *  lines in the reader's notation and repaint them when it changes. Spread it
 *  into createEnginePanel's options. */
export const XIANGQI_ENGINE_PV_FORMAT = {
  formatPvMove: formatXiangqiEngineMove,
  formatPvLine: formatXiangqiEnginePvLine,
  relabelEvent: xiangqiNotationChangedEvent,
} as const satisfies Pick<EnginePanelOptions, 'formatPvMove' | 'formatPvLine' | 'relabelEvent'>;
