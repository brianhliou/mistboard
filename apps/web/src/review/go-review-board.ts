import type { GoColor, GoMove } from '@mistboard/game';
import { boardCoordinatesEnabled } from '../display-preferences.js';
import {
  type GoBoardMarker,
  goBoardSvgWithMarkers,
  installGoBoardCss,
} from '../go-board-markers.js';
import { t } from '../i18n/catalog.js';
import type { NodeShape } from './game-tree.js';
import type { GoReviewView } from './go-tree-adapter.js';
import type { TreeBoardFactoryOptions, TreeBoardHandle } from './tree-review.js';

/** The review board on the shared Go renderer. A tap on a legal point adds a
 *  move to the tree; a pass has no point, so it is not entered from the board
 *  (a recorded pass still steps and shows like any other move). */
export function createGoReviewBoard(
  opts: TreeBoardFactoryOptions<GoMove, GoReviewView, GoColor>,
): TreeBoardHandle<GoReviewView, GoColor, NodeShape, GoBoardMarker> {
  installGoBoardCss(opts.board.ownerDocument);
  let view: GoReviewView | null = null;
  let markers: readonly GoBoardMarker[] = [];
  const paint = () => {
    if (!view) {
      opts.board.innerHTML = '';
      return;
    }
    const interactive = opts.enabled() && view.state.phase === 'play';
    opts.board.innerHTML = goBoardSvgWithMarkers(
      {
        size: view.state.size,
        board: view.state.board,
        lastMove: view.lastMove,
        scoring: view.scoring,
      },
      {
        coordinates: boardCoordinatesEnabled(),
        interactive,
        actionable: new Set(view.legalPoints),
        includeStyle: false,
        label: t('live.goBoard'),
      },
      markers,
      view.state,
    );
  };
  const place = (event: Event) => {
    const current = opts.getInteractionView();
    if (!opts.enabled() || !current || !opts.seatFor(current)) return;
    if (!(event.target instanceof Element) || !opts.board.contains(event.target)) return;
    const raw = event.target.closest('[data-go-point]')?.getAttribute('data-go-point');
    const point = raw == null ? Number.NaN : Number(raw);
    if (Number.isInteger(point) && current.legalPoints.includes(point))
      opts.onMove({ type: 'place', point }, current);
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    place(event);
  };
  opts.board.addEventListener('click', place, { signal: opts.signal });
  opts.board.addEventListener('keydown', keydown, { signal: opts.signal });
  return {
    render(next) {
      view = next;
      paint();
    },
    // Go moves have no travel, so the board carries point marks only.
    setArrows() {},
    setMarkers(next) {
      markers = next;
      paint();
    },
  };
}
