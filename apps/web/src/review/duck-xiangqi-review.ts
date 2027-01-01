// Duck Xiangqi review surface: the duck presentation bundle over the generic
// tree-review controller (mountTreeReview). Serves the postgame review, the
// standalone /analysis board, and study chapters, exactly like the fortress and
// jieqi bundles.
//
// TWO THINGS ARE THIS VARIANT'S OWN, AND BOTH LIVE HERE.
//
// 1. THE TWO-PHASE GESTURE, ENTIRELY INSIDE THE BOARD FACTORY.
//
//    A turn is a piece move and THEN a duck placement, so entering a variation
//    takes two clicks where every other board here takes one. The controller
//    knows nothing about that and does not need to: its `onMove` sink takes a
//    whole Move, and a Move here IS the completed {from, to, duckTo}. So the
//    half-made turn is closure state in the factory below, and the shell is
//    called exactly once, when the pair is complete. No shell change was needed,
//    and none was made.
//
//    The rules are not reimplemented either: the click decision is the pure
//    `duckXiangqiClickResult` the live room uses (duck-xiangqi-board.ts) and the
//    phase-two targets come from the kernel's own `duckXiangqiDuckDestinations`.
//    The live board and the review board therefore agree on select-vs-move by
//    construction rather than by two people remembering the same rule.
//
//    The one state a two-phase turn can be stranded in is a half-made turn
//    outliving the position it was made from - navigating the tree, flipping the
//    board, or loading another node while the duck is pending. `render` (which
//    the controller calls on every navigation) drops the phase for exactly that
//    reason; it is the review's counterpart to `reconcileInteractionState` in
//    live-duck-xiangqi.ts.
//
// 2. TWO ENGINES, ONE SPELLING, AND ONE OF THEM GRADES. The engine panel is the
//    browser's MistyDuck (engine/duck-xiangqi-ceval.ts). A finished game's
//    whole-game analysis is the server's (apps/server/src/duck-xiangqi-analysis.ts):
//    the same engine on its trained net, which is not published and stays there,
//    or Fairy-Stockfish where that is not installed. It alone decides what
//    the review calls a mistake and which line it calls better; the panel is
//    labelled with its own engine and never regrades a move. "Learn from your
//    mistakes" is the one place they meet: the stored analysis picks the
//    mistakes, MistyDuck reads the reader's try, and DUCK_RETRO_GRADING
//    (retro-grading.ts) keeps the two scales from being held against each other.
//
//    Both spell a turn as the tree's own key (`b3e3@h9`), never FSF's
//    `b3e3,e3h9`. So the adapter's `fromUci` reads either, the best-played
//    regrade compares with no decoder, and a better turn is drawn and worded one
//    way: the piece's arrow plus a ring on the duck's point, and "b3-e3@h9 was
//    best" in the move list's grammar.

import {
  type DuckXiangqiColor,
  type DuckXiangqiGameState,
  type DuckXiangqiPlayerView,
  type DuckXiangqiSquare,
  type DuckXiangqiTurn,
  duckXiangqiDuckDestinations,
  duckXiangqiFen,
} from '@mistboard/game';
// ORDER IS LOAD-BEARING. live-xiangqi.css draws the board ground, the grid, the
// palace diagonals and the river; duck-xiangqi.css only adds the duck token and
// the phase-two target dots. Without the first the markup is correct and the
// board is invisible, which has already cost a session once.
import '../live-xiangqi.css';
import '../duck-xiangqi.css';
import {
  animateDuckXiangqiTurn,
  type DuckXiangqiBoardPhase,
  duckXiangqiBoardSvg,
  duckXiangqiClickResult,
  duckXiangqiGhostSvg,
  installDuckXiangqiDrag,
} from '../duck-xiangqi-board.js';
import { duckXiangqiTurnLabel } from '../duck-xiangqi-turn-label.js';
import { xiangqiAppearanceChangedEvent } from '../theme.js';
import { installBoardDraw } from '../variant-tenant/board-drag.js';
import { installSelectionClickAway } from '../variant-tenant/selection-click-away.js';
import {
  readStoredXiangqiBoardLayout,
  type XiangqiBoardLayout,
} from '../xiangqi-appearance-storage.js';
import {
  LIVE_BOARD_GEO,
  type XiangqiBoardArrow,
  type XiangqiBoardMarker,
  xiangqiArrowSvg,
  xiangqiMarkerSvg,
} from '../xiangqi-board.js';
import { xiangqiBoardAspect } from '../xiangqi-board-aspect.js';
import { xiangqiNotationChangedEvent } from '../xiangqi-notation.js';
import { duckXiangqiTreeAdapter, parseDuckXiangqiTurnToken } from './duck-xiangqi-tree-adapter.js';
import {
  bestMoveArrowWithParser,
  bestMoveMarkerWithParser,
  playedPoorMoveArrow,
} from './engine/engine-arrows.js';
import type { NodeShape } from './game-tree.js';
import { DUCK_RETRO_GRADING } from './retro-grading.js';
import {
  mountTreeReview,
  type TreeBoardFactoryOptions,
  type TreeBoardHandle,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

/**
 * The overlay patches below have to use the layout the SVG was built with or an
 * arrow lands on the wrong point, so every draw reads it through this one
 * function; duckXiangqiBoardSvg defaults to the same preference. It was pinned to
 * 'intersection' while boardAspect (xiangqiBoardAspect) already followed the
 * stored layout, so a 'Square grid' reader got a lined board in a square box.
 */
function duckBoardLayout(): XiangqiBoardLayout {
  return readStoredXiangqiBoardLayout();
}

/**
 * The review board's width/height for the reader's layout and coordinates
 * preference. The live geometry, gutter included: xiangqiBoardAspect drops the
 * gutter when coordinates are off, exactly as the renderer does. The host clips,
 * so this must match the SVG's viewBox. It was a gutterless geometry while the
 * board drew no labels (until 2026-10-17).
 */
export function duckXiangqiReviewBoardAspect(): number {
  return xiangqiBoardAspect(LIVE_BOARD_GEO);
}

/** Config for a Duck Xiangqi review mount. */
export type DuckXiangqiReviewConfig = TreeReviewConfig<DuckXiangqiTurn, DuckXiangqiGameState>;

/** Handle returned by mountDuckXiangqiReview: snapshot the tree to persist it. */
export type DuckXiangqiReviewHandle = TreeReviewHandle;

type DuckBoardHandle = TreeBoardHandle<
  DuckXiangqiPlayerView,
  DuckXiangqiColor,
  XiangqiBoardArrow,
  XiangqiBoardMarker
>;

/**
 * The interactive Duck Xiangqi board for the review/analysis surface.
 *
 * Not in apps/web/src/ beside the other board factories because it is not a
 * general board: it exists only to hold the review's half of the two-phase turn,
 * and every rule it applies comes from the kernel or from
 * `duckXiangqiClickResult`.
 */
/** A half-weight duck on each point the stored best turn sends the duck to (the
 *  `engine-marker--best` rings); empty when no best turn moves the duck. */
export function bestDuckGhostSvg(
  markers: readonly XiangqiBoardMarker[],
  perspective: DuckXiangqiColor,
  layout: XiangqiBoardLayout,
): string {
  return markers
    .filter((marker) => marker.kind === 'circle' && marker.className === 'engine-marker--best')
    .map((marker) =>
      duckXiangqiGhostSvg(marker.square as DuckXiangqiSquare, perspective, layout, undefined),
    )
    .join('');
}

export function createDuckXiangqiInteractiveBoard(
  opts: TreeBoardFactoryOptions<DuckXiangqiTurn, DuckXiangqiPlayerView, DuckXiangqiColor>,
): DuckBoardHandle {
  // The half-made turn. `piece` is the ordinary state; `duck` means a piece move
  // has been chosen and is shown optimistically, with nothing handed to the tree.
  let phase: DuckXiangqiBoardPhase = { kind: 'piece', selected: null };
  let arrows: readonly XiangqiBoardArrow[] = [];
  let markers: readonly XiangqiBoardMarker[] = [];
  // The view/perspective the controller last handed us. Held rather than pulled
  // through getInteractionView() on every repaint so a phase-two repaint paints
  // the SAME position the piece move was chosen from.
  let view: DuckXiangqiPlayerView | null = null;
  let perspective: DuckXiangqiColor = 'red';
  // The point a drag has lifted its piece (or the duck) off.
  let lifted: DuckXiangqiSquare | null = null;

  /** Legal destinations for whichever half of the turn is being collected. */
  function targets(): readonly DuckXiangqiSquare[] {
    if (!view) return [];
    if (phase.kind === 'duck') {
      return duckXiangqiDuckDestinations(view.board, view.duck, phase.move.from, phase.move.to);
    }
    const from = phase.selected;
    if (!from) return [];
    return view.legalPieceMoves.filter((move) => move.from === from).map((move) => move.to);
  }

  function paint(): void {
    if (!view) {
      opts.board.replaceChildren();
      return;
    }
    opts.board.innerHTML = duckXiangqiBoardSvg(view, perspective, {
      interactive: opts.enabled(),
      phase,
      targets: targets(),
      layout: duckBoardLayout(),
      arrows,
      markers,
      lifted,
    });
    paintBestDuckGhost();
  }

  // The stored best turn's duck point gets the duck itself at half weight inside
  // its ring, so the hint reads as "the duck goes here" rather than a bare circle.
  function paintBestDuckGhost(): void {
    const layer = opts.board.querySelector('.dkx-duck-ghost');
    if (layer) layer.innerHTML = bestDuckGhostSvg(markers, perspective, duckBoardLayout());
  }

  function render(next: DuckXiangqiPlayerView | null, nextPerspective: DuckXiangqiColor): void {
    // A navigation (or a flip, or a fresh node) invalidates a half-made turn:
    // the pending piece move was chosen from a position that is no longer on
    // screen, and completing it would branch the tree from the wrong node.
    phase = { kind: 'piece', selected: null };
    view = next;
    perspective = nextPerspective;
    paint();
  }

  // Arrows and markers are patched in place rather than rebuilt through the full
  // SVG: paintOverlays fires on every render, every engine update and every
  // annotation edit, and a full rebuild mid-gesture would throw away the
  // optimistic phase-two board.
  function setArrows(next: readonly XiangqiBoardArrow[]): void {
    arrows = next;
    const layer = opts.board.querySelector('.xq-live-arrows');
    if (layer) {
      layer.innerHTML = arrows
        .map((arrow) => xiangqiArrowSvg(arrow, perspective, duckBoardLayout()))
        .join('');
    }
  }

  function setMarkers(next: readonly XiangqiBoardMarker[]): void {
    markers = next;
    // Two bands, the same split duckXiangqiBoardSvg does: point decorations sit
    // UNDER the arrows, judgment glyphs OVER them, so an arrowhead never covers
    // the verdict it is competing with for attention.
    for (const [selector, glyphBand] of [
      ['.xq-live-markers', false],
      ['.xq-live-glyphs', true],
    ] as const) {
      const layer = opts.board.querySelector(selector);
      if (!layer) continue;
      layer.innerHTML = markers
        .filter((marker) => (marker.kind === 'glyph') === glyphBand)
        .map((marker) => xiangqiMarkerSvg(marker, perspective, duckBoardLayout()))
        .join('');
    }
    paintBestDuckGhost();
  }

  function handleClick(square: DuckXiangqiSquare): void {
    const current = view;
    if (!current || !opts.enabled()) return;
    const seat = opts.seatFor(current);
    const result = duckXiangqiClickResult({
      view: current,
      seat,
      phase,
      targets: targets(),
      square,
      // A turn that takes the enemy general ends the game before the duck would
      // move, so it completes in ONE click and the kernel wants duckTo: null.
      capturesGeneral: (_from, to) => {
        const target = current.board[to];
        return !!target && target.role === 'general' && target.color !== seat;
      },
    });

    switch (result.kind) {
      case 'select':
        phase = { kind: 'piece', selected: result.square };
        break;
      case 'clear':
        phase = { kind: 'piece', selected: null };
        break;
      case 'await-duck':
        // Phase one. Deliberately silent: the turn is half-made and the tree has
        // not been told anything.
        phase = { kind: 'duck', move: result.move };
        break;
      case 'turn': {
        phase = { kind: 'piece', selected: null };
        // On success the controller re-renders through `render` above, which
        // repaints; on a rejected move it does not, so paint unconditionally
        // afterwards rather than leaving the optimistic board on screen.
        opts.onMove(result.turn, current);
        break;
      }
      case 'noop':
        return;
    }
    paint();
  }

  // The same drag the live room installs, resolving through handleClick.
  installDuckXiangqiDrag({
    board: opts.board,
    view: () => (view && opts.enabled() ? view : null),
    seat: (current) => opts.seatFor(current),
    phase: () => phase,
    setPhase: (next) => {
      phase = next;
    },
    targets,
    lift: (square) => {
      lifted = square;
      paint();
    },
    click: handleClick,
  });

  const onDrawShape = opts.onDrawShape;
  if (onDrawShape) {
    installBoardDraw({
      board: opts.board,
      onDraw: (orig, dest, drawOpts) => onDrawShape(orig, dest, drawOpts),
    });
  }

  installSelectionClickAway({
    roots: () => [opts.board],
    hasSelection: () => phase.kind === 'duck' || phase.selected !== null,
    clearSelection: () => {
      // Clicking away in phase two abandons the whole turn. Free: nothing has
      // reached the tree, so there is no half-move to unwind.
      phase = { kind: 'piece', selected: null };
      paint();
    },
  });

  return { render, setArrows, setMarkers };
}

/** A better turn as board ink: the piece's arrow, and a ring where the duck goes
 *  (none for a general capture, which ends the game before the duck moves). The
 *  ring is the stored and the live engine's alike, so both get the half-weight
 *  duck inside it (bestDuckGhostSvg). */
function bestTurnArrow(key: string | null | undefined): XiangqiBoardArrow[] {
  return bestMoveArrowWithParser<DuckXiangqiSquare>(key, parseDuckXiangqiTurnToken);
}
function bestTurnMarker(key: string | null | undefined): XiangqiBoardMarker[] {
  return bestMoveMarkerWithParser<DuckXiangqiSquare>(key, (token) => {
    const duckTo = parseDuckXiangqiTurnToken(token)?.duckTo;
    return duckTo ? { to: duckTo } : null;
  });
}
function formatDuckTurn(key: string): string {
  const turn = parseDuckXiangqiTurnToken(key);
  return turn ? duckXiangqiTurnLabel(turn) : key;
}

const duckXiangqiPresentation: TreePresentation<
  DuckXiangqiTurn,
  DuckXiangqiGameState,
  DuckXiangqiPlayerView,
  DuckXiangqiColor,
  XiangqiBoardArrow,
  XiangqiBoardMarker
> = {
  adapter: duckXiangqiTreeAdapter,
  // MistyDuck, fed the turns played from the root ('moves' mode, the default):
  // a position repeated three times is a draw, which a lone FEN cannot say. Open
  // information, so it sees exactly the board the reader sees.
  engine: {
    panelVariant: 'duckxiangqi',
    // The kernel's own codec, whose seventh field carries the duck ('-' while it
    // is off the board).
    fen: duckXiangqiFen,
    canEvaluatePosition: (truth) => truth.status.type === 'playing',
    formatPvMove: formatDuckTurn,
    engineArrowsFromLines: (lines) => bestTurnArrow(lines[0]?.pvUci[0]),
    engineMarkersFromLines: (lines) => bestTurnMarker(lines[0]?.pvUci[0]),
    bestMoveArrow: bestTurnArrow,
    bestMoveMarker: bestTurnMarker,
  },
  formatBestMove: formatDuckTurn,
  // Either half of a turn can be the mistake, so the prompt shows both: the
  // piece's red arrow and a red ring on the point the duck went to.
  retro: {
    moveSquares: (turn) => ({ orig: turn.from, dest: turn.to }),
    moveMarkers: (turn) =>
      turn.duckTo ? [{ kind: 'circle', brush: 'red', orig: turn.duckTo }] : [],
    grading: DUCK_RETRO_GRADING,
    winner: (view) => (view.status.type === 'finished' ? view.status.winner : undefined),
  },
  boardHostClassName: 'dxq-postgame__board duck-xiangqi-live-board',
  boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
  defaultBoardAriaLabel: 'Duck Xiangqi board',
  boardAspect: () => duckXiangqiReviewBoardAspect(),
  // Pieces are rendered inline as SVG (renderXiangqiPiece reads the stored set),
  // so a piece-set change needs a full re-render; toggling coordinates fires the
  // same event and changes the board's geometry. A notation change relabels the
  // coordinates drawn on the board, as on the Crazyhouse Xiangqi review.
  appearanceEvent: xiangqiAppearanceChangedEvent,
  labelsEvent: xiangqiNotationChangedEvent,
  boardCols: 9,
  perspective: (flipped) => (flipped ? 'black' : 'red'),
  // Review plays BOTH sides: the interactive seat is the side to move.
  seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
  createBoard: (opts) => createDuckXiangqiInteractiveBoard(opts),
  // A turn moves two things: the piece and the duck glide together. `before` and
  // `after` are the views either side of the turn, in either direction.
  animateMove: (boardEl, turn, perspective, opts) => {
    animateDuckXiangqiTurn(
      boardEl,
      opts?.before,
      opts?.after ?? { lastMove: { from: turn.from, to: turn.to }, duck: turn.duckTo ?? undefined },
      perspective,
      { reverse: opts?.reverse },
    );
  },
  shapeToArrow: (s: NodeShape): XiangqiBoardArrow => ({
    from: s.orig as XiangqiBoardArrow['from'],
    to: (s.dest ?? s.orig) as XiangqiBoardArrow['to'],
    className: `xq-arrow--draw xq-shape--${s.brush}`,
  }),
  shapeToMarker: (s: NodeShape): XiangqiBoardMarker => ({
    square: s.orig as XiangqiBoardMarker['square'],
    kind: 'circle',
    className: `xq-shape--${s.brush}`,
  }),
  playedPoorMoveArrow: (turn, judgment) =>
    playedPoorMoveArrow<DuckXiangqiSquare>({ from: turn.from, to: turn.to }, judgment),
  // Judgment badge on the point the PIECE landed on, not the duck's: the verdict
  // grades the move, and the move list says the same thing on the same ply.
  moveGlyphMarker: (turn: DuckXiangqiTurn, glyph): XiangqiBoardMarker => ({
    square: turn.to as XiangqiBoardMarker['square'],
    kind: 'glyph',
    text: glyph.text,
    className: `xq-marker--${glyph.tone}`,
  }),
};

export function mountDuckXiangqiReview(
  root: HTMLElement,
  config: DuckXiangqiReviewConfig,
): DuckXiangqiReviewHandle {
  return mountTreeReview(root, duckXiangqiPresentation, config);
}
