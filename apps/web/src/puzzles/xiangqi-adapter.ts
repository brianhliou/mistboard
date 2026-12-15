/**
 * Puzzle-board adapter for standard Xiangqi (the mined real-game corpus).
 * Renders on the canonical 9x10 intersection board (xiangqi-board.ts, shared
 * with the live room / replay / analysis). No reserves, so it paints straight
 * onto the board host like Jungle; selection state lives on the shared session
 * and the pure xiangqiClickResult decides click-to-move.
 *
 * This is also the only adapter (so far) exposing createAnalysis: the
 * post-completion local-engine panel. It maps to the ceval 'xiangqi' variant
 * and we can serialize its state to an engine FEN (standardXiangqiEngineFen).
 * As each family gets its own engine (Fortress already has a ceval variant;
 * Mini/Jungle will follow), give its adapter a createAnalysis too.
 */

import {
  applyStandardXiangqiMove,
  coordOf,
  createInitialXiangqiState,
  formatXiangqiMove,
  formatXiangqiMoveFromAfter,
  formatXiangqiMoves,
  getStandardXiangqiPlayerView,
  type StandardXiangqiPlayerView,
  standardXiangqiEngineFen,
  XIANGQI_SPEC_ID,
  type XiangqiColor,
  type XiangqiGameState,
  type XiangqiMove,
  type XiangqiPuzzleSetupMove,
  type XiangqiSquare,
  xiangqiPieceLetter,
  xiangqiPuzzlePreSetupState,
} from '@mistboard/game';
import '../live-xiangqi.css';
import { t } from '../i18n/catalog.js';
import { engineArrowsFromLines } from '../review/engine/engine-arrows.js';
import { createEnginePanel } from '../review/engine/engine-panel.js';
import { XIANGQI_ENGINE_PV_FORMAT } from '../review/engine/xiangqi-pv-format.js';
import { installBoardDrag } from '../variant-tenant/board-drag.js';
import {
  animateXiangqiBoardMove,
  XIANGQI_PIECE_SIZE,
  type XiangqiBoardArrow,
  type XiangqiBoardMarker,
  xiangqiArrowSvg,
  xiangqiBoardSvg,
  xiangqiClickResult,
  xiangqiPieceGhostSvg,
} from '../xiangqi-board.js';
import { drawsCrossedSoldier } from '../xiangqi-crossed-soldier.js';
import { currentXiangqiNotationStyle } from '../xiangqi-notation.js';
import {
  isReplayLive,
  type PuzzleAnalysisController,
  type PuzzleBoardAdapter,
  type PuzzleBoardContext,
  type PuzzleDetail,
  type PuzzleMove,
  type PuzzleSession,
} from './adapter.js';

function paintBoard(board: HTMLElement, ctx: PuzzleBoardContext): void {
  const { session } = ctx;
  const perspective = xiangqiPerspective(session);
  const displayed = ctx.displayState as XiangqiGameState;
  const view = getStandardXiangqiPlayerView(
    displayed,
    ctx.exploreMove && displayed.status.type === 'playing' ? displayed.status.turn : perspective,
  );
  const host = document.createElement('div');
  // xiangqi-live-board carries the canonical 552:612 aspect + corner clipping;
  // puzzle-xiangqi-board binds its footprint to the puzzle height budget.
  host.className = 'xiangqi-live-board puzzle-xiangqi-board';
  host.innerHTML = xiangqiBoardSvg(view, perspective, {
    interactive: true,
    // The click layer derives target hints from the view + selection, so drop
    // the selection while scrubbing history instead of painting stale targets.
    selectedSquare:
      isReplayLive(session) || ctx.exploreMove
        ? (session.selectedSquare as XiangqiSquare | null)
        : null,
    draggingFrom: session.draggingFrom as XiangqiSquare | null,
    markers: ctx.moveMarks.map(
      (mark): XiangqiBoardMarker => ({
        square: mark.square as XiangqiSquare,
        kind: 'glyph',
        icon: mark.verdict === 'right' ? 'check' : 'cross',
        className: mark.verdict === 'right' ? 'xq-marker--good' : 'xq-marker--blunder',
      }),
    ),
  });
  board.append(host);
  installBoardDrag({
    board: host,
    ghostSizePx: XIANGQI_PIECE_SIZE,
    onSquareClick: (square) => {
      if (!ctx.exploreMove && !isReplayLive(session)) return;
      void handleXiangqiBoardClick(ctx, square as XiangqiSquare);
    },
    canDragFrom: (square) => canDragXiangqiPiece(ctx, square as XiangqiSquare),
    ghostHtml: (square) => {
      const piece = view.board[square as XiangqiSquare];
      if (!piece) return null;
      return xiangqiPieceGhostSvg(
        piece,
        drawsCrossedSoldier(piece, coordOf(square as XiangqiSquare).rank),
      );
    },
    onDragStart: (from) => {
      session.selectedSquare = from as XiangqiSquare;
      session.selectedDrop = null;
      session.draggingFrom = from as XiangqiSquare;
      ctx.renderSession();
    },
    onDrop: (from, to) => {
      void handleXiangqiBoardDrop(ctx, from as XiangqiSquare, (to as XiangqiSquare | null) ?? null);
    },
  });
}

function xiangqiPerspective(session: PuzzleSession): XiangqiColor {
  return session.puzzle.sideToMove ?? 'red';
}

function xiangqiLiveView(ctx: PuzzleBoardContext): StandardXiangqiPlayerView {
  const { session } = ctx;
  const state = (ctx.exploreMove ? ctx.displayState : session.state) as XiangqiGameState;
  return getStandardXiangqiPlayerView(
    state,
    ctx.exploreMove && state.status.type === 'playing'
      ? state.status.turn
      : xiangqiPerspective(session),
  );
}

function canInteractXiangqi(ctx: PuzzleBoardContext): boolean {
  const { session } = ctx;
  const state = ctx.exploreMove ? ctx.displayState : session.state;
  return (
    !session.locked &&
    !session.submitting &&
    !session.setupIntro &&
    !session.wrongPreview &&
    state.status.type === 'playing' &&
    (!!ctx.exploreMove || (!session.revealed && !session.solved && isReplayLive(session)))
  );
}

function canDragXiangqiPiece(ctx: PuzzleBoardContext, square: XiangqiSquare): boolean {
  if (!canInteractXiangqi(ctx)) return false;
  const view = xiangqiLiveView(ctx);
  const piece = view.board[square];
  // Any of your pieces can be lifted on your turn, even one with no legal move:
  // it shows the origin highlight + faded source, no destination dots, and snaps
  // back on drop. The tap sibling lives in handleXiangqiBoardClick.
  const status = (ctx.exploreMove ? ctx.displayState : ctx.session.state).status;
  return !!piece && status.type === 'playing' && piece.color === status.turn;
}

async function handleXiangqiBoardClick(
  ctx: PuzzleBoardContext,
  square: XiangqiSquare,
): Promise<void> {
  const { session } = ctx;
  if (!canInteractXiangqi(ctx)) return;
  const view = xiangqiLiveView(ctx);
  const turn = (ctx.exploreMove ? ctx.displayState : session.state).status;
  if (turn.type !== 'playing') return;
  const result = xiangqiClickResult(
    view,
    turn.turn,
    session.selectedSquare as XiangqiSquare | null,
    square,
  );
  if (result.kind === 'move') {
    if (ctx.exploreMove) ctx.exploreMove(result.move);
    else await ctx.submitMove(result.move);
    return;
  }
  if (result.kind === 'select') {
    session.selectedSquare = result.square;
    session.selectedDrop = null;
    if (!ctx.exploreMove)
      session.feedback = { kind: 'neutral', text: `${result.square} selected.` };
  } else if (result.kind === 'clear') {
    // xiangqiClickResult only 'select's a piece that has a legal move. Let the
    // solver also tap-pick one of their pieces that has no legal move (origin
    // highlight, no dest dots) instead of clearing — the tap sibling of
    // canDragXiangqiPiece.
    const piece = view.board[square];
    const ownDeadPiece = !!piece && piece.color === turn.turn && square !== session.selectedSquare;
    if (ownDeadPiece) {
      session.selectedSquare = square;
      session.selectedDrop = null;
      if (!ctx.exploreMove) session.feedback = { kind: 'neutral', text: `${square} selected.` };
    } else {
      session.selectedSquare = null;
      session.selectedDrop = null;
      if (!ctx.exploreMove) session.feedback = { kind: 'neutral', text: t('puzzle.findBestMove') };
    }
  }
  ctx.renderSession();
}

async function handleXiangqiBoardDrop(
  ctx: PuzzleBoardContext,
  from: XiangqiSquare,
  to: XiangqiSquare | null,
): Promise<void> {
  const { session } = ctx;
  session.draggingFrom = null;
  if (!to || !canInteractXiangqi(ctx)) {
    session.selectedSquare = null;
    session.selectedDrop = null;
    ctx.renderSession();
    return;
  }
  const move = xiangqiLiveView(ctx).legalMoves.find(
    (candidate) => candidate.from === from && candidate.to === to,
  );
  if (move) {
    if (ctx.exploreMove) ctx.exploreMove(move);
    else await ctx.submitMove(move);
    return;
  }
  session.selectedSquare = null;
  session.selectedDrop = null;
  if (!ctx.exploreMove) session.feedback = { kind: 'neutral', text: t('puzzle.findBestMove') };
  ctx.renderSession();
}

// Post-completion engine analysis: an on/off toggle, eval + principal-variation
// lines, and the engine's candidate moves drawn as arrows on the puzzle board.
// Reuses the review board's ceval stack unchanged; the only puzzle-specific bit
// is feeding the engine a FEN of the displayed position — mined puzzles begin
// mid-game, so there is no game-start move list for the engine to replay to it.
// The "Open in analysis board" link is separate (puzzleAnalysisHref): it seeds
// the full board from the puzzle's own start position plus the played line.
function createPuzzleAnalysis(): PuzzleAnalysisController {
  let arrows: XiangqiBoardArrow[] = [];
  let boardHost: HTMLElement | null = null;
  let perspective: XiangqiColor = 'red';
  let lastFen: string | null = null;

  const paintArrows = (): void => {
    const layer = boardHost?.querySelector('.xq-live-arrows');
    if (layer)
      layer.innerHTML = arrows.map((arrow) => xiangqiArrowSvg(arrow, perspective)).join('');
  };

  const panel = createEnginePanel({
    variant: 'xiangqi',
    // The lines read in the reader's notation, as the move list beside them
    // does, and repaint when it changes. Unnumbered: the move list numbers its
    // rows from the puzzle's first move, not by the game's move number the
    // FEN carries.
    ...XIANGQI_ENGINE_PV_FORMAT,
    formatPvLine: (pvUci, position) => {
      const line = XIANGQI_ENGINE_PV_FORMAT.formatPvLine(pvUci, position);
      return line && { moves: line.moves };
    },
    onLines: (lines) => {
      arrows = lines?.length ? engineArrowsFromLines(lines) : [];
      paintArrows();
    },
  });

  // Jump to the full /analysis/xiangqi board seeded from the puzzle's START
  // position with the whole solution line as a navigable tree (?fen= the start,
  // ?moves= the played line), so the board opens where the puzzle began and the
  // solver can step through the moves — not just a snapshot of the end.
  const openLink = document.createElement('a');
  openLink.className = 'puzzle-analysis-open-link';
  openLink.textContent = t('puzzle.openInAnalysis');

  return {
    // The engine bar and the jump-out link live in different spots on the puzzle
    // column (engine at the top of the move list, link beside the vote prompt),
    // so they are handed back as two elements rather than one bundled section.
    engineEl: panel.el,
    openLinkEl: openLink,
    refresh(session, displayState, host) {
      boardHost = host;
      perspective = xiangqiPerspective(session);
      // Re-apply the last-known arrows onto the rebuilt board immediately (the
      // board's arrow layer is regenerated empty on every render).
      paintArrows();
      const fen = puzzleAnalysisFen(displayState as XiangqiGameState);
      openLink.href = puzzleAnalysisHref(session);
      if (fen !== lastFen) {
        lastFen = fen;
        // setPosition clears arrows (onLines(null)) then re-evaluates if the
        // engine is on; a no-op while the engine is off beyond storing the FEN.
        panel.setPosition([], fen);
      }
    },
    dispose() {
      panel.dispose();
    },
  };
}

// standardXiangqiEngineFen writes a 'w' fallback turn for a FINISHED state (a
// finished game has no side to move) — but the solved mate is exactly the
// position this panel shows. "Red to move" over a mated black is an illegal
// diagram (the mover could capture the general): the engine evaluates the
// wrong side and parseStandardXiangqiFen rejects the analysis link, silently
// opening the start position. Restore the real continuation turn: the side
// that did not win is to move in the final position.
// The "Open in analysis board" link. Seed the analysis board from the puzzle's
// START position (session.puzzle.initial — always the solver's turn, a legal
// 'playing' FEN, so no side-to-move fixup is needed) and pass the full played
// line as ?moves= coordinates. That reconstructs the whole puzzle as a
// navigable tree instead of dropping the solver at a single end snapshot.
// playedMoves holds the complete solution once the puzzle is complete (the
// accumulated attempt line on a solve, the fetched solution on a reveal); every
// standard-xiangqi puzzle move is a board move ({from,to}), never a drop.
function puzzleAnalysisHref(session: PuzzleSession): string {
  const fen = standardXiangqiEngineFen(session.puzzle.initial as XiangqiGameState);
  const selectedLine = session.exploration
    ? [
        ...session.playedMoves.slice(0, session.exploration.rootPly),
        ...session.exploration.moves.slice(0, session.exploration.cursor),
      ]
    : session.playedMoves;
  const moves = selectedLine
    .map((move) => ('drop' in move ? '' : `${move.from}-${move.to}`))
    .filter(Boolean)
    .join(' ');
  const params = new URLSearchParams({ fen });
  if (moves) params.set('moves', moves);
  return `/analysis/xiangqi?${params.toString()}`;
}

function puzzleAnalysisFen(state: XiangqiGameState): string {
  const fen = standardXiangqiEngineFen(state);
  if (state.status.type !== 'finished' || !state.status.winner) return fen;
  const parts = fen.split(' ');
  parts[1] = state.status.winner === 'red' ? 'b' : 'w';
  return parts.join(' ');
}

export const xiangqiPuzzleAdapter: PuzzleBoardAdapter = {
  variant: XIANGQI_SPEC_ID,
  labelKey: 'variant.xiangqi.name',
  markerId: 'xiangqi',
  paintBoard,
  animateMove: (board, session, move, opts) => {
    const host = board.querySelector<HTMLElement>('.puzzle-xiangqi-board') ?? board;
    animateXiangqiBoardMove(host, move as XiangqiMove, xiangqiPerspective(session), opts);
  },
  applyMove: (state, move) =>
    applyStandardXiangqiMove(state as XiangqiGameState, move as XiangqiMove),
  moveLabel: (move: PuzzleMove) => ('drop' in move ? `@${move.to}` : `${move.from}-${move.to}`),
  // The reader's notation, replayed from the puzzle position. The setup move
  // reads in the same style as the line after it: formatted from the board
  // before it when the server's capture record rebuilds that board, else
  // from the board after it, where algebraic drops to the piece and its
  // destination (Rg6) rather than the long from-to form (Rc6-g6).
  moveLabels: (puzzle: PuzzleDetail, played: readonly PuzzleMove[]) => {
    const style = currentXiangqiNotationStyle();
    const initial = puzzle.initial as XiangqiGameState;
    const setup = initial.lastMove as XiangqiMove | undefined;
    return {
      setup: setup ? xiangqiSetupLabel(puzzle, initial, setup, style) : null,
      played: formatXiangqiMoves(played as XiangqiMove[], style, initial),
    };
  },
  // Open information, so the pre-setup board (the captured piece back on its
  // square) is what both players saw. Rebuilt only from the server's capture
  // record and re-verified against `initial`; anything else stays null.
  preSetupState: (puzzle: PuzzleDetail) =>
    xiangqiPuzzlePreSetupState(
      puzzle.initial as XiangqiGameState,
      puzzle.setupMove as XiangqiPuzzleSetupMove | undefined,
    ),
  // Every standard game opens from the standard array, red to move.
  historyStart: (puzzle: PuzzleDetail) =>
    puzzle.history && puzzle.history.length > 0
      ? createInitialXiangqiState(`${puzzle.id}:history`)
      : null,
  historyLabels: (puzzle: PuzzleDetail, history: readonly PuzzleMove[]) =>
    formatXiangqiMoves(
      history as XiangqiMove[],
      currentXiangqiNotationStyle(),
      createInitialXiangqiState(`${puzzle.id}:history`),
    ),
  sideIconSvg: (puzzle: PuzzleDetail) =>
    xiangqiPieceGhostSvg({ color: puzzle.sideToMove ?? 'red', role: 'general' }),
  createAnalysis: createPuzzleAnalysis,
};

function xiangqiSetupLabel(
  puzzle: PuzzleDetail,
  initial: XiangqiGameState,
  setup: XiangqiMove,
  style: ReturnType<typeof currentXiangqiNotationStyle>,
): string {
  const before = xiangqiPuzzlePreSetupState(
    initial,
    puzzle.setupMove as XiangqiPuzzleSetupMove | undefined,
  );
  if (before) return formatXiangqiMove(before, setup, style);
  const piece = initial.board[setup.to];
  if (style === 'algebraic' && piece) return `${xiangqiPieceLetter(piece.role)}${setup.to}`;
  return formatXiangqiMoveFromAfter(initial, setup, style);
}
