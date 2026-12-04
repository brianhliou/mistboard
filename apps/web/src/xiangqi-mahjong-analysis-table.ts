/**
 * Xiangqi mahjong analysis table, spike (#1300 slice 2): one dealt hand on the
 * live table's renderer, both hands face up and both seats played by the
 * reader, every move applied by the kernel in the browser. No room, no socket,
 * no clock. Not mounted on any route yet; the analysis page hosts it inside
 * tree-review as the board-less presentation's board.
 *
 * The click decoder mirrors `installTableInteraction` in live-xiangqi-mahjong.ts
 * (same data attributes, same armed-discard and declaration taps) but returns
 * a move instead of sending one, so live play is untouched.
 */

import {
  type XmjAnalysisMove,
  type XmjClaimKind,
  type XmjHandState,
  type XmjPlayerView,
  type XmjSeat,
  type XmjTile,
  xmjAnalysisApply,
  xmjAnalysisView,
} from '@mistboard/game';
import { xiangqiMahjongTableHtml, xmjActingSeat } from './xiangqi-mahjong-table.js';
// The table's stylesheet: the live room imports it, and this page never loads
// the live room.
import './xiangqi-mahjong.css';

export interface XmjAnalysisTableOptions {
  /** The seat drawn at the foot of the table. */
  readonly bottom?: XmjSeat;
  readonly names?: Readonly<Record<XmjSeat, string>>;
  /** Called with each applied move and the position it made. */
  readonly onMove?: (move: XmjAnalysisMove, next: XmjHandState) => void;
}

export interface XmjAnalysisTable {
  readonly state: () => XmjHandState;
  /** Show a position (the tree's navigation), with the seat at the foot when
   *  given (the board's flip); clears any armed tile. */
  readonly show: (state: XmjHandState, bottom?: XmjSeat) => void;
  readonly destroy: () => void;
}

interface LocalChoice {
  armed: { tile: XmjTile; drawn: boolean } | null;
  declaring: boolean;
}

/**
 * The move a tap on the table means, or a local change (arming a tile,
 * toggling the declaration), or null for a tap on nothing actionable.
 */
export function xmjAnalysisMoveFromTap(
  target: HTMLElement,
  view: XmjPlayerView,
  local: LocalChoice,
): XmjAnalysisMove | 'local' | null {
  const data = target.dataset;
  if (data.xmjDeclare !== undefined) {
    if (!view.legal.declareReady?.length) return null;
    local.declaring = !local.declaring;
    local.armed = null;
    return 'local';
  }
  if (data.xmjSelfdraw !== undefined) return { action: 'self-draw' };
  if (data.xmjPass !== undefined) return { action: 'pass' };
  if (data.xmjClaim) {
    const fromHand = (data.xmjFrom ?? '').split(',').filter(Boolean) as XmjTile[];
    return { action: 'claim', kind: data.xmjClaim as XmjClaimKind, fromHand };
  }
  const tile = data.xmjTile as XmjTile | undefined;
  if (!tile || !view.legal.discard.includes(tile)) return null;
  const drawn = view.phase.type === 'discard' ? view.phase.drawn : null;
  const fromDrawnSlot = target.classList.contains('xmj-tile--drawn');
  const handCopy = drawn === tile && !fromDrawnSlot;
  if (local.declaring && !view.legal.declareReady?.includes(tile)) return null;
  if (view.legal.selfDraw && !target.classList.contains('xmj-tile--armed')) {
    local.armed = { tile, drawn: fromDrawnSlot };
    return 'local';
  }
  const action = local.declaring ? 'declare-ready' : 'discard';
  local.armed = null;
  local.declaring = false;
  return handCopy ? { action, tile, handCopy: true } : { action, tile };
}

export function mountXmjAnalysisTable(
  host: HTMLElement,
  root: XmjHandState,
  options: XmjAnalysisTableOptions = {},
): XmjAnalysisTable {
  let bottom: XmjSeat = options.bottom ?? 'east';
  const names = options.names ?? { east: 'East', west: 'West' };
  let state = root;
  const local: LocalChoice = { armed: null, declaring: false };

  const render = () => {
    const view = xmjAnalysisView(state, bottom);
    host.innerHTML = xiangqiMahjongTableHtml(view, {
      canAct: true,
      names,
      now: 0,
      analysis: true,
      armedDiscard: local.armed,
      declaring: local.declaring,
    });
    host.dataset.xmjActing = xmjActingSeat(view);
  };

  const onClick = (event: Event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
      '[data-xmj-tile], [data-xmj-claim], [data-xmj-pass], [data-xmj-selfdraw], [data-xmj-declare]',
    );
    if (!target) return;
    const move = xmjAnalysisMoveFromTap(target, xmjAnalysisView(state, bottom), local);
    if (move === null) return;
    if (move !== 'local') {
      const next = xmjAnalysisApply(state, move);
      if (next === state) return;
      state = next;
      options.onMove?.(move, next);
    }
    render();
  };

  host.addEventListener('click', onClick);
  render();
  return {
    state: () => state,
    show: (next, seat) => {
      state = next;
      if (seat) bottom = seat;
      local.armed = null;
      local.declaring = false;
      render();
    },
    destroy: () => {
      host.removeEventListener('click', onClick);
      host.innerHTML = '';
    },
  };
}
