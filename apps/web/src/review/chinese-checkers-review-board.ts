import {
  CHINESE_CHECKERS_NO_SELECTION,
  type ChineseCheckersSelection,
  chineseCheckersFlipFor,
  chineseCheckersInputContext,
  chineseCheckersTap,
  renderChineseCheckersBoardSvg,
} from '@mistboard/board-render';
import {
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersKernelState,
} from '@mistboard/game';
import {
  currentChineseCheckersBoardLook,
  currentChineseCheckersMarbleStyle,
} from '../chinese-checkers-board-look.js';
import { t } from '../i18n/catalog.js';
import type { NodeShape } from './game-tree.js';
import type { TreeBoardFactoryOptions, TreeBoardHandle } from './tree-review.js';

function viewKernel(view: ChineseCheckersPlayerView): ChineseCheckersState {
  const { perspective: _perspective, legalMoves: _legalMoves, ...room } = view;
  return chineseCheckersKernelState({ ...room, repetitions: {} });
}

const positionKey = (view: ChineseCheckersPlayerView): string =>
  `${view.ply}:${view.turn}:${view.board.map((side) => side?.[0] ?? '.').join('')}`;

/** The review and analysis board (#1232): the position at the current node
 *  with the last move's path traced, turned for the chosen side. When the
 *  shell offers a seat (the analysis board offers the side to move), it takes
 *  the live game's tap input: tap a marble, then one of its lit holes; a hop
 *  chain is one move. The kernel decides the destinations, so an illegal move
 *  cannot be entered. The finished-game review offers no seat, so its board
 *  takes no input. Arrows and markers have nothing to draw on this board yet. */
export function createChineseCheckersReviewBoard(
  opts: TreeBoardFactoryOptions<
    ChineseCheckersMove,
    ChineseCheckersPlayerView,
    ChineseCheckersSide
  >,
): TreeBoardHandle<ChineseCheckersPlayerView, ChineseCheckersSide, NodeShape, NodeShape> {
  let selection: ChineseCheckersSelection = CHINESE_CHECKERS_NO_SELECTION;
  let shown: { view: ChineseCheckersPlayerView; perspective: ChineseCheckersSide } | null = null;

  const moverOf = (view: ChineseCheckersPlayerView): ChineseCheckersSide | null =>
    opts.enabled() ? opts.seatFor(view) : null;

  const draw = (view: ChineseCheckersPlayerView | null, perspective: ChineseCheckersSide) => {
    if (!view) {
      opts.board.innerHTML = '';
      return;
    }
    const mover = moverOf(view);
    if (mover === null) selection = CHINESE_CHECKERS_NO_SELECTION;
    opts.board.innerHTML = renderChineseCheckersBoardSvg({
      board: view.board,
      piecesPerSide: view.rules.piecesPerSide,
      flip: chineseCheckersFlipFor(perspective),
      lastMovePath: view.lastMove?.path ?? null,
      selected: selection.selected,
      destinations: selection.destinations,
      interactive: mover !== null,
      actionable:
        mover === null ? [] : view.board.flatMap((side, hole) => (side === mover ? [hole] : [])),
      title: t('live.chineseCheckersBoard'),
      // The game page's ?ccboard= / ?ccmarbles= comparison looks, so a
      // look being judged reads the same on the review.
      look: currentChineseCheckersBoardLook(),
      marbles: currentChineseCheckersMarbleStyle(),
    });
  };

  const holeOf = (target: EventTarget | null): number | null => {
    if (!(target instanceof Element) || !opts.board.contains(target)) return null;
    const id = target.closest('[data-hole]')?.getAttribute('data-hole');
    return id === null || id === undefined ? null : Number(id);
  };

  const tap = (event: Event) => {
    const view = opts.getInteractionView();
    if (!view || !shown) return;
    const mover = moverOf(view);
    if (mover === null) return;
    const result = chineseCheckersTap(
      selection,
      holeOf(event.target),
      chineseCheckersInputContext(viewKernel(view), mover),
    );
    selection = result.selection;
    if (result.move) {
      // The shell plays it through the kernel, branches the tree and renders.
      opts.onMove(result.move, view);
      return;
    }
    draw(view, shown.perspective);
  };
  opts.board.addEventListener('click', tap, { signal: opts.signal });
  opts.board.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      tap(event);
    },
    { signal: opts.signal },
  );

  // A mouse over a lit hole shows the ghost marble, as on the game page.
  let hovered: Element | null = null;
  const clearHover = () => {
    hovered?.setAttribute('visibility', 'hidden');
    hovered = null;
  };
  const hover = (event: PointerEvent) => {
    clearHover();
    if ((event.pointerType !== 'mouse' && event.pointerType !== 'pen') || event.buttons !== 0)
      return;
    const hole = holeOf(event.target);
    if (hole === null) return;
    hovered = opts.board.querySelector(`.cc-ghost[data-ghost-hole="${hole}"]`);
    hovered?.setAttribute('visibility', 'visible');
  };
  opts.board.addEventListener('pointerover', hover, { signal: opts.signal });
  opts.board.addEventListener('pointermove', hover, { signal: opts.signal });
  for (const name of ['pointerout', 'pointerleave', 'pointerdown', 'pointercancel'])
    opts.board.addEventListener(name, clearHover, { signal: opts.signal });

  return {
    render(view, perspective) {
      // A new position (navigation, a played move) drops a half-made
      // selection; a redraw of the same one (appearance change) keeps it.
      if (!view || !shown || positionKey(view) !== positionKey(shown.view))
        selection = CHINESE_CHECKERS_NO_SELECTION;
      shown = view ? { view, perspective } : null;
      draw(view, perspective);
    },
    setArrows() {},
    setMarkers() {},
  };
}
