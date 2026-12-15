// The drawing half of a profile game's final board (profile-game-board.ts):
// the position the list sent, drawn by the same renderer the variant's own
// pages use, so it follows the viewer's piece set and board theme. Nothing here
// replays a game or asks the server for anything.
//
// Boards are drawn from the first side's seat (Red, White in chess), with no
// last move marked. A face-down piece arrives without an identity and is drawn
// as a back. Every renderer is a dynamic import, so a page pays only for the
// variants in its list.

import {
  decodeFinalBoardRows,
  type FinalBoard,
  type FinalBoardCell,
  type FinalBoardHands,
  type FinalBoardPlacement,
  type FinalBoardPlacementVariant,
  isFinalBoardPlacementVariant,
} from '@mistboard/board-render';
import type { BanqiPlayerBoard, GoColor, GomokuColor, XiangqiBoard } from '@mistboard/game';

/** The board as SVG markup, or null for one this build cannot draw (a variant
 *  it does not know, or a placement that does not fill the board). `key` is
 *  unique per board on the page: some renderers build element ids from it. */
export async function drawFinalBoardSvg(board: FinalBoard, key: string): Promise<string | null> {
  if (board.variant === 'xiangqi-mahjong') return handsSvg(board);
  if (!isFinalBoardPlacementVariant(board.variant)) return null;
  const cells = decodeFinalBoardRows(board.variant, board.rows);
  return cells ? placementSvg(board.variant, board, cells, key) : null;
}

async function placementSvg(
  variant: FinalBoardPlacementVariant,
  board: FinalBoardPlacement,
  cells: readonly FinalBoardCell[],
  key: string,
): Promise<string> {
  const game = await import('@mistboard/game');
  switch (variant) {
    case 'xiangqi':
    case 'atomic-xiangqi':
    case 'crazyhouse-xiangqi':
    // The finished fog game, both armies in view.
    case 'dark-xiangqi': {
      const [render] = await Promise.all([
        import('./xiangqi-board.js'),
        import('./live-xiangqi.css'),
      ]);
      const view = game.getStandardXiangqiPlayerView(game.createInitialXiangqiState(key), 'red');
      return render.renderXiangqiBoardSvg(
        { ...view, board: openBoard<XiangqiBoard>(cells), legalMoves: [] },
        'red',
        { coordinates: false },
      );
    }
    case 'duck-xiangqi': {
      const [render] = await Promise.all([
        import('./duck-xiangqi-board.js'),
        import('./live-xiangqi.css'),
      ]);
      const view = game.getDuckXiangqiPlayerView(game.createInitialDuckXiangqiState(key), 'red');
      const duck = cells.find((cell) => cell.kind === 'duck');
      return render.duckXiangqiBoardSvg(
        {
          ...view,
          board: openBoard<typeof view.board>(cells),
          duck: duck ? (squareOf(duck) as NonNullable<typeof view.duck>) : undefined,
          legalPieceMoves: [],
        },
        'red',
        {
          interactive: false,
          phase: { kind: 'piece', selected: null },
          targets: [],
          coordinates: false,
        },
      );
    }
    case 'jieqi': {
      const render = await import('./live-jieqi-render.js');
      render.installJieqiBoardStyles();
      const view = game.getJieqiPlayerView(game.createInitialJieqiState(key), 'red');
      return render.renderJieqiBoardSvg(
        { ...view, board: coveredBoard<typeof view.board>(cells), legalMoves: [] },
        'red',
        { coordinates: false, check: false },
      );
    }
    case 'banqi':
    // Already turned onto banqi's wide board by the server.
    case 'ffq-banqi': {
      const render = await import('./live-banqi-render.js');
      render.installBanqiBoardStyles();
      const view = game.getBanqiPlayerView(game.createInitialBanqiState(key), 'red');
      return render.renderBanqiBoardSvg(
        { ...view, board: coveredBoard<BanqiPlayerBoard>(cells), legalMoves: [] },
        'red',
      );
    }
    case 'three-kingdoms-banqi': {
      const [render, styles, diagrams, theme] = await Promise.all([
        import('./three-kingdoms-banqi-diagrams.js'),
        import('./live-banqi-render.js'),
        import('./articles/diagrams.js'),
        import('./theme.js'),
      ]);
      styles.installBanqiBoardStyles();
      // This renderer takes the piece set from the diagram context, not the
      // stored preference.
      return diagrams.withXiangqiPieceSet(theme.readStoredXiangqiPieceSet(), () =>
        render.renderThreeKingdomsBanqiLiveBoardSvg(coveredBoard(cells), {
          selected: null,
          targets: [],
          draggingFrom: null,
          lastMove: null,
        }),
      );
    }
    case 'jungle': {
      const render = await import('./jungle-render.js');
      return render.renderJungleBoardSvg(openBoard(cells), { idSuffix: `-${key}` });
    }
    case 'jungle-flip': {
      const render = await import('./jungle-flip-render.js');
      return render.renderJungleFlipBoardSvg(coveredBoard(cells), { idSuffix: `-${key}` });
    }
    case 'dark-chess': {
      const render = await import('./dark-chess-render.js');
      return render.renderDarkChessBoardSvg(
        { board: openBoard(cells), visibleSquares: [] },
        { perspective: 'white', showFog: false },
      );
    }
    case 'gomoku': {
      const [render] = await Promise.all([
        import('./gomoku-board.js'),
        import('./gomoku-board.css'),
      ]);
      const view = game.getGomokuPlayerView(game.createGomokuRoomState(key), 'black');
      const stones = new Array<GomokuColor | null>(view.board.length).fill(null);
      for (const cell of cells) {
        if (cell.kind === 'piece') {
          stones[(cell.rank - 1) * game.GOMOKU_BOARD_SIZE + cell.file] = cell.color as GomokuColor;
        }
      }
      return render.gomokuBoardSvg({ ...view, board: stones }, false);
    }
    case 'go': {
      const [render, { installGoBoardCss }] = await Promise.all([
        import('@mistboard/board-render'),
        import('./go-board-markers.js'),
      ]);
      installGoBoardCss();
      const size = game.GO_ROOM_SIZE;
      const stones = new Array<GoColor | null>(size * size).fill(null);
      for (const cell of cells) {
        if (cell.kind === 'piece') {
          stones[(cell.rank - 1) * size + cell.file] = cell.color as GoColor;
        }
      }
      return render.renderGoBoardSvg(
        { size, board: stones },
        { coordinates: false, includeStyle: false },
      );
    }
    case 'chinese-checkers': {
      // Drawn on nothing: the diamond has no board rectangle of its own.
      const render = await import('@mistboard/board-render');
      const holes = new Array<'red' | 'blue' | null>(
        render.FINAL_BOARD_SHAPES['chinese-checkers'].files,
      ).fill(null);
      for (const cell of cells) {
        if (cell.kind === 'piece') holes[cell.file] = cell.color as 'red' | 'blue';
      }
      return render.renderChineseCheckersBoardSvg({
        board: holes,
        piecesPerSide: board.piecesPerSide ?? game.CHINESE_CHECKERS_DEFAULT_RULES.piecesPerSide,
        flip: render.chineseCheckersFlipFor('red'),
      });
    }
    default: {
      const unreachable: never = variant;
      throw new Error(`final board: no renderer for ${String(unreachable)}`);
    }
  }
}

async function handsSvg(board: FinalBoardHands): Promise<string> {
  const [card, appearance] = await Promise.all([
    import('./current-games-xmj-card.js'),
    import('./xiangqi-appearance-storage.js'),
  ]);
  // No title: the whole board is hidden from assistive tech, the row names it.
  return card.xmjFinalHandsSvg(
    board,
    'east',
    board.winner,
    appearance.readStoredXiangqiPieceSet(),
    '',
  );
}

function squareOf(cell: FinalBoardCell): string {
  return `${String.fromCharCode(97 + cell.file)}${cell.rank}`;
}

// The codec only yields the squares, sides and roles of the variant asked for
// (FINAL_BOARD_SHAPES), so a board keyed by square is that variant's own type.

/** Pieces that all stand face up. */
function openBoard<B extends object>(cells: readonly FinalBoardCell[]): B {
  const board: Record<string, { color: string; role: string }> = {};
  for (const cell of cells) {
    if (cell.kind === 'piece') board[squareOf(cell)] = { color: cell.color, role: cell.role };
  }
  return board as B;
}

/** Pieces that may lie face down; a jieqi back still shows its side. */
function coveredBoard<B extends object>(cells: readonly FinalBoardCell[]): B {
  const board: Record<string, { faceDown: boolean; color?: string; role?: string }> = {};
  for (const cell of cells) {
    const square = squareOf(cell);
    if (cell.kind === 'piece')
      board[square] = { faceDown: false, color: cell.color, role: cell.role };
    else if (cell.kind === 'face-down') board[square] = { faceDown: true, color: cell.color };
    else if (cell.kind === 'hidden') board[square] = { faceDown: true };
  }
  return board as B;
}
