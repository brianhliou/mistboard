// Flip Jungle (翻翻兽棋) before-and-after rules diagrams, verified against
// packages/game/src/variants-jungle-flip.ts. Kept in its own module so Flip
// Jungle's rules pass stays decoupled from vanilla Jungle's diagram file.

import {
  ALL_JUNGLE_FLIP_SQUARES,
  applyJungleFlipMove,
  getJungleFlipLegalMovesFrom,
  type JungleFlipBoard,
  type JungleFlipGameState,
  type JungleFlipMove,
  type JungleFlipSquare,
} from '@mistboard/game';
import { type JungleFlipRenderBoard, renderJungleFlipBoardSvg } from './jungle-flip-render.js';

const FLIP_PAIR_WIDTH = 280;
const DIAGRAM_SKIN = { boardSkin: 'bare', pieceSkin: 'animals' } as const;
const FACE_DOWN = { faceDown: true } as const;
const HIDDEN_FILLER = { color: 'black', role: 'rat', faceDown: true } as const;

function responsive(svg: string, maxWidth: number): string {
  return svg
    .trim()
    .replace(
      '<svg ',
      `<svg width="100%" style="max-width:${maxWidth}px;height:auto;display:block;margin:0 auto" `,
    );
}

function flipDiagramState(board: JungleFlipRenderBoard): JungleFlipGameState {
  const kernelBoard: JungleFlipBoard = {};
  for (const square of ALL_JUNGLE_FLIP_SQUARES) {
    const entry = board[square];
    if (!entry) continue;
    kernelBoard[square] = entry.faceDown
      ? { ...HIDDEN_FILLER }
      : { color: entry.color, role: entry.role, faceDown: false };
  }
  return {
    id: 'flip-diagram',
    board: kernelBoard,
    status: { type: 'playing', turn: 'red' },
    ply: 0,
    firstColor: 'red',
    moveNumber: 1,
    noProgressClock: 0,
    repCounts: {},
    captures: [],
  };
}

function toRenderBoard(board: JungleFlipBoard): JungleFlipRenderBoard {
  const out: JungleFlipRenderBoard = {};
  for (const square of ALL_JUNGLE_FLIP_SQUARES) {
    const piece = board[square];
    if (!piece) continue;
    out[square] = piece.faceDown
      ? FACE_DOWN
      : { faceDown: false, color: piece.color, role: piece.role };
  }
  return out;
}

/** Replay a legal Flip Jungle move through the kernel and return the next state. */
export function jungleFlipRulesAfterState(
  board: JungleFlipRenderBoard,
  move: JungleFlipMove,
): JungleFlipGameState {
  const before = flipDiagramState(board);
  const after = applyJungleFlipMove(before, move);
  if (after === before) {
    throw new Error(`flip jungle diagram: kernel rejected ${move.from} -> ${move.to}`);
  }
  return after;
}

function flipMoveDiagram(opts: {
  id: string;
  board: JungleFlipRenderBoard;
  from: JungleFlipSquare;
}): string {
  const moves = getJungleFlipLegalMovesFrom(flipDiagramState(opts.board), opts.from);
  return responsive(
    renderJungleFlipBoardSvg(opts.board, {
      ...DIAGRAM_SKIN,
      idSuffix: opts.id,
      selected: opts.from,
      targets: moves.filter((m) => m.to !== m.from).map((m) => m.to),
    }),
    FLIP_PAIR_WIDTH,
  );
}

function flipAfterMoveDiagram(opts: {
  id: string;
  board: JungleFlipRenderBoard;
  move: JungleFlipMove;
}): string {
  const after = jungleFlipRulesAfterState(opts.board, opts.move);
  return responsive(
    renderJungleFlipBoardSvg(toRenderBoard(after.board), {
      ...DIAGRAM_SKIN,
      idSuffix: opts.id,
      lastMove: opts.move,
      lastMoveInk: 'red',
    }),
    FLIP_PAIR_WIDTH,
  );
}

const FLIP_ALL_DOWN: JungleFlipRenderBoard = Object.fromEntries(
  ALL_JUNGLE_FLIP_SQUARES.map((sq) => [sq, FACE_DOWN]),
) as JungleFlipRenderBoard;

/** Before the first flip, sized to pair with JUNGLE_FLIP_FIRST_FLIP. */
export const JUNGLE_FLIP_SETUP_PAIR = responsive(
  renderJungleFlipBoardSvg(FLIP_ALL_DOWN, { ...DIAGRAM_SKIN, idSuffix: '-flip-setup-pair' }),
  FLIP_PAIR_WIDTH,
);

/** After the first flip: b2 turned up red, marked with the live room's flip highlight. */
export const JUNGLE_FLIP_FIRST_FLIP = responsive(
  renderJungleFlipBoardSvg(
    { ...FLIP_ALL_DOWN, b2: { faceDown: false, color: 'red', role: 'elephant' } },
    {
      ...DIAGRAM_SKIN,
      idSuffix: '-flip-first-flip',
      lastMove: { from: 'b2', to: 'b2' },
      lastMoveInk: 'red',
    },
  ),
  FLIP_PAIR_WIDTH,
);

/** Higher captures lower: red lion takes blue wolf and occupies b3. */
export const JUNGLE_FLIP_CAPTURE_EXAMPLE = {
  board: {
    a1: FACE_DOWN,
    d4: FACE_DOWN,
    b2: { faceDown: false, color: 'red', role: 'lion' },
    b3: { faceDown: false, color: 'black', role: 'wolf' },
  } satisfies JungleFlipRenderBoard,
  move: { from: 'b2', to: 'b3' } satisfies JungleFlipMove,
};

export const JUNGLE_FLIP_CAPTURE_BEFORE = flipMoveDiagram({
  id: '-flip-cap-before',
  board: JUNGLE_FLIP_CAPTURE_EXAMPLE.board,
  from: JUNGLE_FLIP_CAPTURE_EXAMPLE.move.from,
});

export const JUNGLE_FLIP_CAPTURE_AFTER = flipAfterMoveDiagram({
  id: '-flip-cap-after',
  ...JUNGLE_FLIP_CAPTURE_EXAMPLE,
});

/** Equal ranks trade off: red wolf meets blue wolf; both leave the board. */
export const JUNGLE_FLIP_MUTUAL_EXAMPLE = {
  board: {
    a1: FACE_DOWN,
    d4: FACE_DOWN,
    b2: { faceDown: false, color: 'red', role: 'wolf' },
    b3: { faceDown: false, color: 'black', role: 'wolf' },
  } satisfies JungleFlipRenderBoard,
  move: { from: 'b2', to: 'b3' } satisfies JungleFlipMove,
};

export const JUNGLE_FLIP_MUTUAL_BEFORE = flipMoveDiagram({
  id: '-flip-mut-before',
  board: JUNGLE_FLIP_MUTUAL_EXAMPLE.board,
  from: JUNGLE_FLIP_MUTUAL_EXAMPLE.move.from,
});

export const JUNGLE_FLIP_MUTUAL_AFTER = flipAfterMoveDiagram({
  id: '-flip-mut-after',
  ...JUNGLE_FLIP_MUTUAL_EXAMPLE,
});
