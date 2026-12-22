// Why a xiangqi piece cannot go where the player asked (#1468): a bubble on the
// board, on the point it is about, when the check rule refuses a move the
// piece's own movement allows. Without it a pinned piece looked stuck: no
// targets appeared and nothing said why.
//
// It states a rule the server already enforces and reads only the board the
// player sees (standard xiangqi is open information). It never names the piece
// giving check, marks a threat or suggests a move (the in-game aids bar). A
// piece hemmed in by its own movement rule (a hobbled horse) gets nothing.
//
// The bubble is the board notice from live-banqi-chase-bubble.ts: over the
// board stage, pointer-events none, clamped inside the board, on the side away
// from the piece in hand, up for noticeReadMs or until the next interaction.

import {
  type StandardXiangqiCheckRefusal,
  type StandardXiangqiPlayerView,
  standardXiangqiCheckRefusal,
  type XiangqiSquare,
} from '@mistboard/game';
import { t } from './i18n/catalog.js';
import type { PlayI18nKey } from './i18n/catalogs/play.js';
import { createBanqiChaseBubble, noticeReadMs } from './live-banqi-chase-bubble.js';
import { isXiangqiColor } from './xiangqi-board.js';

export type XiangqiCheckNotice = {
  /** The point the bubble points at. */
  square: XiangqiSquare;
  /** The piece in hand, which the bubble keeps clear of (null: `square` is it). */
  from: XiangqiSquare | null;
  reason: StandardXiangqiCheckRefusal;
  /** A whole piece with no legal move, or one refused destination. */
  scope: 'piece' | 'move';
};

const NOTICE_KEYS: Record<
  XiangqiCheckNotice['scope'],
  Record<StandardXiangqiCheckRefusal, PlayI18nKey>
> = {
  piece: {
    'exposes-general': 'live.checkRefusal.pieceExposes',
    'generals-facing': 'live.checkRefusal.pieceFacing',
    'in-check': 'live.checkRefusal.pieceInCheck',
  },
  move: {
    'exposes-general': 'live.checkRefusal.moveExposes',
    'generals-facing': 'live.checkRefusal.moveFacing',
    'in-check': 'live.checkRefusal.moveInCheck',
  },
};

export function xiangqiCheckNoticeKey(notice: XiangqiCheckNotice): PlayI18nKey {
  return NOTICE_KEYS[notice.scope][notice.reason];
}

function ownTurn(view: StandardXiangqiPlayerView, seat: unknown): seat is 'red' | 'black' {
  return view.status.type === 'playing' && isXiangqiColor(seat) && view.status.turn === seat;
}

/** A refused destination for the piece in hand (a tap on a point, or a drop). */
export function xiangqiCheckNoticeForMove(
  view: StandardXiangqiPlayerView,
  seat: unknown,
  from: XiangqiSquare,
  to: XiangqiSquare,
): XiangqiCheckNotice | null {
  if (!ownTurn(view, seat) || from === to) return null;
  if (view.legalMoves.some((move) => move.from === from && move.to === to)) return null;
  const reason = standardXiangqiCheckRefusal(view.board, seat, from, to);
  return reason ? { square: to, from, reason, scope: 'move' } : null;
}

/**
 * The notice for a tap on `square` with `selected` in hand, read before the
 * click is applied: a refused destination for the selected piece, else one of
 * the player's own pieces that has moves by its movement rule and no legal one.
 */
export function xiangqiCheckNoticeForTap(
  view: StandardXiangqiPlayerView,
  seat: unknown,
  selected: XiangqiSquare | null,
  square: XiangqiSquare,
): XiangqiCheckNotice | null {
  if (!ownTurn(view, seat)) return null;
  if (selected && selected !== square) {
    const refused = xiangqiCheckNoticeForMove(view, seat, selected, square);
    if (refused) return refused;
  }
  if (view.board[square]?.color !== seat) return null;
  if (view.legalMoves.some((move) => move.from === square)) return null;
  const reason = standardXiangqiCheckRefusal(view.board, seat, square);
  return reason ? { square, from: null, reason, scope: 'piece' } : null;
}

export type XiangqiCheckBubble = {
  show(notice: XiangqiCheckNotice): void;
  /** Re-anchor after a board render (the render may have replaced the stage). */
  sync(): void;
  clear(): void;
};

export function createXiangqiCheckBubble(board: HTMLElement): XiangqiCheckBubble {
  const bubble = createBanqiChaseBubble(board, {
    keep: (host, square) => host.querySelector(`[data-square="${square}"]`) !== null,
    marker: 'xiangqiCheckNotice',
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    bubble.clear();
  };
  return {
    show(notice) {
      const text = t(xiangqiCheckNoticeKey(notice));
      if (timer !== null) clearTimeout(timer);
      bubble.show(notice.square, notice.from, text);
      timer = setTimeout(clear, noticeReadMs(text));
    },
    sync: bubble.sync,
    clear,
  };
}
