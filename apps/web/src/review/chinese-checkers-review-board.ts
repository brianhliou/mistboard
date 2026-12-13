import {
  CHINESE_CHECKERS_NO_SELECTION,
  CHINESE_CHECKERS_SPACING,
  type ChineseCheckersPoint,
  type ChineseCheckersSelection,
  chineseCheckersFlipFor,
  chineseCheckersHoleCenter,
  chineseCheckersInputContext,
  chineseCheckersRadii,
  chineseCheckersTap,
  renderChineseCheckersBoardSvg,
} from '@mistboard/board-render';
import {
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersKernelState,
  chineseCheckersMovePath,
  parseChineseCheckersMove,
} from '@mistboard/game';
import {
  currentChineseCheckersBoardLook,
  currentChineseCheckersMarbleStyle,
} from '../chinese-checkers-board-look.js';
import { t } from '../i18n/catalog.js';
import { type SvgBoardSquareArrow, svgBoardArrow } from '../svg-board-arrow.js';
import {
  GLYPH_OFFSET_RATIO,
  GLYPH_RADIUS_RATIO,
  type SvgBoardGlyphStyle,
  type SvgBoardMarkerStyle,
  svgBoardCircleMarker,
  svgBoardGlyphMarker,
} from '../svg-board-marker.js';
import type { TreeBoardFactoryOptions, TreeBoardHandle } from './tree-review.js';

function viewKernel(view: ChineseCheckersPlayerView): ChineseCheckersState {
  const { perspective: _perspective, legalMoves: _legalMoves, ...room } = view;
  return chineseCheckersKernelState({ ...room, repetitions: {} });
}

// Arrow widths are tuned on the 72-unit xiangqi point spacing (engine-arrows.ts
// BEST_STYLE); scale them to this board's hole spacing, as the Jungle board
// scales to its cell.
const ARROW_SCALE = CHINESE_CHECKERS_SPACING / 72;
const ARROW_START_INSET = CHINESE_CHECKERS_SPACING / 6;
const ARROWS_OPEN = '<g class="cc-arrows" pointer-events="none" aria-hidden="true">';
const MARKERS_OPEN = '<g class="cc-markers" pointer-events="none" aria-hidden="true">';
const fmt = (value: number): number => Math.round(value * 10) / 10;

/** One arrow as a move on `state`: a step or single hop is a straight arrow, a
 *  hop chain is a shaft through every hop with the head on the last leg. An
 *  arrow that is not a legal move here (a line from the position before, a
 *  drawn shape between arbitrary holes) draws nothing. */
export function chineseCheckersArrowSvg(
  arrow: SvgBoardSquareArrow,
  state: ChineseCheckersState,
  flip: boolean,
): string {
  const move = parseChineseCheckersMove(`${arrow.from}-${arrow.to}`, state.rules);
  const path = move ? chineseCheckersMovePath(state, move) : null;
  if (!path || path.length < 2) return '';
  const points = path.map((hole) => chineseCheckersHoleCenter(hole, flip));
  const width = (arrow.width ?? 14) * ARROW_SCALE;
  const options = {
    baseClassName: 'xq-arrow',
    defaultWidth: width,
    startInset: ARROW_START_INSET,
    tipInset: 0,
  };
  const scaled = { ...arrow, width };
  if (points.length === 2) return svgBoardArrow(scaled, points[0]!, points[1]!, options);
  // A chain: one group carries the opacity, so the shaft and the head's own
  // segment do not stack where they meet.
  const first = points[0]!;
  const second = points[1]!;
  const span = Math.hypot(second.x - first.x, second.y - first.y);
  const start: ChineseCheckersPoint = {
    x: first.x + ((second.x - first.x) / span) * ARROW_START_INSET,
    y: first.y + ((second.y - first.y) / span) * ARROW_START_INSET,
  };
  const shaft = [start, ...points.slice(1, -1)].map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' ');
  const color = arrow.color ?? '#2b6cb8';
  const className = arrow.className ? `xq-arrow ${arrow.className}` : 'xq-arrow';
  const dash = arrow.dashed ? ` stroke-dasharray="${arrow.dashPattern ?? '10 8'}"` : '';
  return (
    `<g class="${className} cc-arrow-chain" opacity="${arrow.opacity ?? 0.9}" fill="${color}" stroke="${color}" pointer-events="none">` +
    `<polyline points="${shaft}" fill="none" stroke-width="${fmt(width)}" stroke-linecap="round" stroke-linejoin="round"${dash}/>` +
    svgBoardArrow({ ...scaled, opacity: 1 }, points.at(-2)!, points.at(-1)!, {
      ...options,
      startInset: 0,
    }) +
    '</g>'
  );
}

/** What the review paints on one hole: a drawn circle, or the judgment badge
 *  (`??`, `!`) of the move that landed there. */
export type ChineseCheckersBoardMarker =
  | (SvgBoardMarkerStyle & { kind: 'circle'; hole: number | null })
  | (SvgBoardGlyphStyle & { kind: 'glyph'; hole: number | null });

/** One marker on the board turned by `flip`. The badge takes the shared
 *  proportions of the hole spacing, so it sits on the marble's top-right edge
 *  as it does on a xiangqi piece. */
export function chineseCheckersMarkerSvg(
  marker: ChineseCheckersBoardMarker,
  flip: boolean,
): string {
  // A stored shape naming no hole on this board draws nothing.
  if (marker.hole === null) return '';
  const center = chineseCheckersHoleCenter(marker.hole, flip);
  const unit = chineseCheckersRadii().hit * 2;
  if (marker.kind === 'glyph')
    return svgBoardGlyphMarker(
      marker,
      center,
      unit * GLYPH_RADIUS_RATIO,
      unit * GLYPH_OFFSET_RATIO,
      { baseClassName: 'xq-marker' },
    );
  return svgBoardCircleMarker(marker, center, chineseCheckersRadii().hit, {
    baseClassName: 'xq-marker engine-marker',
  });
}

const positionKey = (view: ChineseCheckersPlayerView): string =>
  `${view.ply}:${view.turn}:${view.board.map((side) => side?.[0] ?? '.').join('')}`;

/** The review and analysis board (#1232): the position at the current node
 *  with the last move's path traced, turned for the chosen side. When the
 *  shell offers a seat (the analysis board offers the side to move), it takes
 *  the live game's tap input: tap a marble, then one of its lit holes; a hop
 *  chain is one move. The kernel decides the destinations, so an illegal move
 *  cannot be entered. The finished-game review offers no seat, so its board
 *  takes no input. Engine arrows are drawn as moves on the shown position, in
 *  a layer under the tap targets that is repainted on its own, so a new line
 *  does not rebuild the marbles mid-animation. Markers (drawn circles and the
 *  move's judgment badge) ride a layer of their own above the arrows. */
export function createChineseCheckersReviewBoard(
  opts: TreeBoardFactoryOptions<
    ChineseCheckersMove,
    ChineseCheckersPlayerView,
    ChineseCheckersSide
  >,
): TreeBoardHandle<
  ChineseCheckersPlayerView,
  ChineseCheckersSide,
  SvgBoardSquareArrow,
  ChineseCheckersBoardMarker
> {
  let selection: ChineseCheckersSelection = CHINESE_CHECKERS_NO_SELECTION;
  let shown: { view: ChineseCheckersPlayerView; perspective: ChineseCheckersSide } | null = null;
  let arrows: readonly SvgBoardSquareArrow[] = [];
  let markers: readonly ChineseCheckersBoardMarker[] = [];

  const markersMarkup = (): string => {
    if (!shown || markers.length === 0) return '';
    const flip = chineseCheckersFlipFor(shown.perspective);
    return markers.map((marker) => chineseCheckersMarkerSvg(marker, flip)).join('');
  };

  const arrowsMarkup = (): string => {
    if (!shown || arrows.length === 0) return '';
    const state = viewKernel(shown.view);
    const flip = chineseCheckersFlipFor(shown.perspective);
    return arrows.map((arrow) => chineseCheckersArrowSvg(arrow, state, flip)).join('');
  };

  const moverOf = (view: ChineseCheckersPlayerView): ChineseCheckersSide | null =>
    opts.enabled() ? opts.seatFor(view) : null;

  const draw = (view: ChineseCheckersPlayerView | null, perspective: ChineseCheckersSide) => {
    if (!view) {
      opts.board.innerHTML = '';
      return;
    }
    const mover = moverOf(view);
    if (mover === null) selection = CHINESE_CHECKERS_NO_SELECTION;
    const svg = renderChineseCheckersBoardSvg({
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
    // The arrow and marker layers sit over the marbles and under the tap
    // targets.
    opts.board.innerHTML = svg.replace(
      '<g class="cc-hits">',
      () =>
        `${ARROWS_OPEN}${arrowsMarkup()}</g>${MARKERS_OPEN}${markersMarkup()}</g><g class="cc-hits">`,
    );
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
    setArrows(next) {
      arrows = next;
      const layer = opts.board.querySelector('.cc-arrows');
      if (layer) layer.innerHTML = arrowsMarkup();
    },
    setMarkers(next) {
      markers = next;
      const layer = opts.board.querySelector('.cc-markers');
      if (layer) layer.innerHTML = markersMarkup();
    },
  };
}
