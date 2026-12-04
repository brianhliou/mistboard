// Xiangqi Mahjong analysis board (#1300 slice 1): tree-review around the
// analysis table. One dealt hand, both hands face up, both seats played by the
// reader. The board is the table itself (xiangqi-mahjong-analysis-table.ts), so
// there is nothing to draw arrows or circles on and nothing glides: the shape
// and animation hooks are no-ops and there is no engine. A flip sets which
// seat sits at the foot of the table.

import {
  type XmjAnalysisMove,
  type XmjHandState,
  type XmjSeat,
  xmjAnalysisActor,
  xmjSeatName,
} from '@mistboard/game';
import { t } from '../i18n/catalog.js';
import { mountXmjAnalysisTable } from '../xiangqi-mahjong-analysis-table.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';
import {
  makeXmjAnalysisTreeAdapter,
  xmjAnalysisSeatNames,
} from './xiangqi-mahjong-analysis-tree-adapter.js';

/** Fired once the table has been drawn and measured, so the review re-reads
 *  the board's aspect (TreePresentation.appearanceEvent). */
export const XMJ_ANALYSIS_MEASURE_EVENT = 'mistboard:xmj-analysis-measure';

/** A fresh deal's table, width over height, until the drawn one is measured. */
const XMJ_TABLE_ASPECT_FALLBACK = 560 / 640;

/** The table's own width over height, from its first drawing: the board box is
 *  sized to the table at the deal, not to a square board. Later positions grow
 *  the ponds and the result downward, and the page scrolls to them rather than
 *  narrowing the table move by move. */
function measureTableAspect(host: HTMLElement): number | null {
  const table = host.querySelector<HTMLElement>('.xmj-table');
  if (!table) return null;
  const width = table.offsetWidth;
  const height = table.offsetHeight;
  if (!(width > 0) || !(height > 0)) return null;
  return width / height;
}

export interface XmjAnalysisReviewOptions {
  /** Deal again; offered only while the hand has no move. */
  onNewDeal?: () => void;
}

export function mountXmjAnalysisReview(
  root: HTMLElement,
  config: TreeReviewConfig<XmjAnalysisMove, XmjHandState, null>,
  options: XmjAnalysisReviewOptions = {},
): TreeReviewHandle {
  if (!config.root) throw new Error('xiangqi mahjong analysis needs a dealt root position');
  const deal = config.root.truth;
  let aspect = XMJ_TABLE_ASPECT_FALLBACK;
  let measured = false;

  // "New deal" stands at the top of the move box until the first move: after
  // that the hand is the reader's line, and a new deal is the menu's reload.
  let newDealButton: HTMLButtonElement | null = null;
  let railTop: HTMLElement | undefined;
  if (options.onNewDeal) {
    const onNewDeal = options.onNewDeal;
    railTop = document.createElement('div');
    railTop.className = 'xmj-analysis-deal';
    newDealButton = document.createElement('button');
    newDealButton.type = 'button';
    newDealButton.className = 'xmj-analysis-deal__button';
    newDealButton.textContent = t('review.newDeal');
    newDealButton.addEventListener('click', () => onNewDeal());
    railTop.append(newDealButton);
  }
  const moved = () => {
    if (railTop) railTop.hidden = true;
  };
  if (config.moves.length > 0) moved();

  const presentation: TreePresentation<
    XmjAnalysisMove,
    XmjHandState,
    XmjHandState,
    XmjSeat,
    null,
    null
  > = {
    adapter: makeXmjAnalysisTreeAdapter(),
    engine: null,
    boardHostClassName: 'xiangqi-mahjong-live-board xmj-analysis-board',
    boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
    defaultBoardAriaLabel: config.boardAriaLabel ?? config.title,
    boardAspect: () => aspect,
    boardMaxPx: 560,
    boardCols: 5,
    appearanceEvent: XMJ_ANALYSIS_MEASURE_EVENT,
    moveListLayout: 'single',
    perspective: (flipped) => (flipped ? 'west' : 'east'),
    seatFor: (view) => {
      const actor = xmjAnalysisActor(view);
      return actor === null ? null : xmjSeatName(actor);
    },
    createBoard: (opts) => {
      const table = mountXmjAnalysisTable(opts.board, deal, {
        bottom: opts.getPerspective(),
        names: xmjAnalysisSeatNames(),
        onMove: (move) => {
          const before = opts.getInteractionView();
          moved();
          if (before) opts.onMove(move, before);
        },
      });
      opts.signal?.addEventListener('abort', () => table.destroy(), { once: true });
      return {
        render: (view, perspective) => {
          if (!view) return;
          table.show(view, perspective);
          if (measured) return;
          measured = true;
          requestAnimationFrame(() => {
            const next = measureTableAspect(opts.board);
            if (next === null || Math.abs(next - aspect) < 0.01) return;
            aspect = next;
            window.dispatchEvent(new Event(XMJ_ANALYSIS_MEASURE_EVENT));
          });
        },
        setArrows: () => {},
        setMarkers: () => {},
      };
    },
    animateMove: () => {},
    shapeToArrow: () => null,
    shapeToMarker: () => null,
  };
  return mountTreeReview(root, presentation, railTop ? { ...config, railTop } : config);
}
