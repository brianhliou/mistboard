import { DISPLAY_PREFERENCES_CHANGE_EVENT } from '../display-preferences.js';
// Banqi review surface: the banqi presentation bundle over the
// generic tree-review controller (mountTreeReview). The client engine is the in-browser
// MistyBanqi wasm build (a Misty ceval backend, fed the per-node redacted FEN), so the
// eval gauge + MultiPV panel light up alongside the interactive branching board (flip +
// move), move tree, control bar, and replay. Unlike jungle/xiangqi the adapter is
// DEAL-BOUND (a factory over the reconstructed deal), so the presentation is built
// per-game rather than held as a module constant.

import {
  type BanqiGameState,
  type BanqiMove,
  type BanqiPieceRole,
  type BanqiPlayerView,
  type BanqiSeat,
  banqiHiddenPool,
  banqiMoveLabel,
  banqiNoProgressLimitOf,
  banqiStateToEngineFen,
  engineUciToBanqiMove,
} from '@mistboard/game';

import { createBanqiInteractiveBoard } from '../banqi-board.js';
import { t } from '../i18n/catalog.js';
import type { BanqiBoardArrow, BanqiBoardMarker } from '../live-banqi-render.js';
import {
  animateBanqiBoardMove,
  animateBanqiReveal,
  banqiPieceGhostSvg,
} from '../live-banqi-render.js';
import './banqi-review.css';
import { attachBanqiRailAlign } from './banqi-rail-align.js';
import { createBanqiTablebasePanel } from './banqi-tablebase-panel.js';
import { type BanqiReviewStart, makeBanqiTreeAdapter } from './banqi-tree-adapter.js';
import { fillCapturedPoolWith } from './captured-pool.js';
import {
  bestMoveArrowWithParser,
  bestMoveMarkerWithParser,
  engineArrowsFromLinesWithParser,
  engineMarkersFromLinesWithParser,
  playedPoorMoveArrow,
  playedPoorMoveMarker,
} from './engine/engine-arrows.js';
import { withFaceDownReview } from './face-down-faces.js';
import { banqiLuckDetail, banqiLuckPieceSvg } from './flip-luck.js';
import type { NodeShape, VariantTreeAdapter } from './game-tree.js';
import { hoverArrowStyle } from './hover-arrow.js';
import { attachLuckBadgeCard, attachLuckMarkCard, type LuckCardDetail } from './luck-mark-card.js';
import { formatFlipVariantBestMove } from './move-advice.js';
import { renderStudyHiddenPool } from './study-hidden-pool.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

/** Config for a banqi review mount. Truth-typed so a caller can root the tree
 *  at a parsed dealt position (`root`) and read the current truth back from the
 *  position hand-off hooks (`analyseFromHere`, `boardEditorHref`). */
export type BanqiReviewConfig = TreeReviewConfig<BanqiMove, BanqiGameState, BanqiBoardArrow> & {
  /** Show the exact endgame table (review/banqi-tablebase-panel.ts) in the
   *  book pane for covered, all face-up endgames. Defaults to on. */
  tablebasePanel?: boolean;
};

/** Handle returned by mountBanqiReview: snapshot the current tree to persist it. */
export type BanqiReviewHandle = TreeReviewHandle;

/** Engine PV move (redacted engine UCI, e.g. "a0b0" or a flip "e0e0") -> the move-list label
 *  (flip-move-label.ts). A flip in a line has not happened, so it names no piece: "e1(?)". */
function formatBanqiEngineMove(uci: string): string {
  const move = engineUciToBanqiMove(uci);
  return move ? banqiMoveLabel(move, null) : uci;
}

// The banqi renderer has no board-overlay layer, so the engine presentation omits
// that capability and the panel hides its arrow setting. The eval gauge + MultiPV
// panel still light up. The shapeTo* hooks pass shapes through opaquely. Banqi is
// symmetric-info — the same board shows to both seats — so
// `perspective` never changes the render (the Flip control is a visual no-op here).
function makeBanqiPresentation(
  adapter: VariantTreeAdapter<BanqiMove, BanqiGameState, BanqiPlayerView>,
): TreePresentation<
  BanqiMove,
  BanqiGameState,
  BanqiPlayerView,
  BanqiSeat,
  BanqiBoardArrow,
  BanqiBoardMarker
> {
  let luckDetail: LuckCardDetail<BanqiPieceRole> | null = null;
  return {
    adapter,
    // Client engine: the in-browser MistyBanqi wasm (single-shot MultiPV). It is fed the
    // per-node REDACTED FEN (positionMode 'fen') — face-down tiles as X — so the client
    // engine never sees more than the as-played info-state, same boundary as the server.
    engine: {
      panelVariant: 'banqi',
      positionMode: 'fen',
      fen: banqiStateToEngineFen,
      canEvaluatePosition: (truth) => truth.status.type === 'playing',
      // The game's own draw limit, so the engine does not score plies 40-60 of a
      // 60-ply game as already drawn.
      noProgressLimit: banqiNoProgressLimitOf,
      formatPvMove: formatBanqiEngineMove,
      moveFromEngineUci: engineUciToBanqiMove,
      // A flip turns up a piece the engine only guessed at (#1279).
      pvStopsAfter: (truth, move) =>
        move.from === move.to && truth.board[move.from]?.faceDown === true,
      engineArrowsFromLines: (lines) =>
        engineArrowsFromLinesWithParser(lines, engineUciToBanqiMove),
      engineMarkersFromLines: (lines) =>
        engineMarkersFromLinesWithParser(lines, engineUciToBanqiMove),
      bestMoveArrow: (best) => bestMoveArrowWithParser(best, engineUciToBanqiMove),
      bestMoveMarker: (best) => bestMoveMarkerWithParser(best, engineUciToBanqiMove),
    },
    // The analysis engine's best move is 0-indexed UCI with flips as from===to; render it in
    // board coords ("b3 flip") for the "… was best" advice line, not the raw "B2-B2".
    formatBestMove: formatFlipVariantBestMove,
    // Each flip says how close it came to the engine's best, so gaps under the
    // 5-point inaccuracy bar still show (review/choice-gap.ts).
    moveListChoiceGap: true,
    boardHostClassName: 'banqi-postgame-board banqi-live-board',
    boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
    defaultBoardAriaLabel: 'Banqi board',
    // 8×4 board (WIDTH 568 / HEIGHT 312 from live-banqi-render).
    boardAspect: 568 / 312,
    // Coordinates are drawn inside the board, so a toggle only needs a re-render.
    appearanceEvent: DISPLAY_PREFERENCES_CHANGE_EVENT,
    // Discs sit inset within their cell, so capture tiles size a touch under one
    // cell (board width / 10), matching the linear postgame.
    boardCols: 10,
    // Cap the width: an 8×4 board (aspect ~1.82) otherwise stretches to the full
    // column, rendering as a long, short strip. ~its native SVG width keeps it sane.
    boardMaxPx: 560,
    phoneForkPicker: true,
    perspective: (flipped) => (flipped ? 'black' : 'red'),
    // Review plays BOTH sides: the interactive seat is the side to move.
    seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
    createBoard: (opts) => {
      const board = createBanqiInteractiveBoard(opts);
      const detach = attachLuckMarkCard(opts.board, () => luckDetail, banqiLuckPieceSvg);
      opts.signal?.addEventListener('abort', detach, { once: true });
      return board;
    },
    // Banqi is symmetric, so there is no perspective to pass; the presentation
    // contract takes one anyway for the fog variants, and it is dropped here.
    // A step forward onto a flip turns the tile over (#709); back over one,
    // the back just reappears.
    animateMove: (boardEl, move, _perspective, opts) => {
      if (move.from !== move.to) animateBanqiBoardMove(boardEl, move, opts);
      else if (!opts?.reverse) animateBanqiReveal(boardEl, move.to);
    },
    shapeToArrow: (s: NodeShape): BanqiBoardArrow => ({
      from: s.orig as BanqiBoardArrow['from'],
      to: (s.dest ?? s.orig) as BanqiBoardArrow['to'],
      className: `xq-arrow--draw xq-shape--${s.brush}`,
    }),
    shapeToMarker: (s: NodeShape): BanqiBoardMarker => ({
      square: s.orig as BanqiBoardMarker['square'],
      kind: 'circle',
      className: `xq-shape--${s.brush}`,
    }),
    firstSeatInk: (view) => view.firstColor,
    playedPoorMoveArrow,
    playedPoorMoveMarker,
    seatCaptures: (host, view, _rootView, owner) => {
      if (owner !== 'red' && owner !== 'black') return;
      fillCapturedPoolWith(host, view.captured, owner, banqiPieceGhostSvg);
    },
    hiddenPool: (host, view, rootView) =>
      renderStudyHiddenPool(
        host,
        view,
        rootView,
        banqiHiddenPool(view),
        (ink) => t(ink === 'red' ? 'setup.red' : 'setup.black'),
        banqiPieceGhostSvg,
      ),
    // Judgment badge on the square the move landed on, so the board states the
    // same verdict the move list does (lila pins its glyphs the same way).
    moveGlyphMarker: (move: BanqiMove, glyph): BanqiBoardMarker => ({
      square: move.to,
      kind: 'glyph',
      text: glyph.text,
      className: `xq-marker--${glyph.tone}`,
    }),
    moveLuckMarker: (move, info) => {
      luckDetail = banqiLuckDetail(move, info);
      return luckDetail ? { square: move.to, kind: 'luck', luck: { luck: info.luck } } : null;
    },
    moveListLuck: ({ list, luckAt, signal }) => {
      const detach = attachLuckBadgeCard(
        list,
        (badge) => {
          const at = luckAt(badge.dataset.luckPath ?? '');
          return at ? banqiLuckDetail(at.move, at) : null;
        },
        banqiLuckPieceSvg,
      );
      signal.addEventListener('abort', detach, { once: true });
    },
  };
}

/** `start` is the recovered postgame deal plus the rules the game was played under,
 *  or null for a surface that roots the tree at a parsed position (`config.root`,
 *  the analysis board): a null start with no root throws at mount, never a
 *  silently different deal. */
export function mountBanqiReview(
  root: HTMLElement,
  gameId: string,
  start: BanqiReviewStart | null,
  config: BanqiReviewConfig,
): BanqiReviewHandle {
  const faceDown = withFaceDownReview(makeBanqiTreeAdapter(gameId, start), config);
  // Banqi has no opening book, so the book pane holds the endgame tablebase,
  // on every banqi review surface (game review, analysis, study). It is closed
  // until the reader opens it, and invisible on any position it does not
  // cover, which is every position with a face-down tile.
  const explorer =
    config.explorer ?? (config.tablebasePanel === false ? undefined : banqiTablebaseExplorer());
  const handle = mountTreeReview(root, makeBanqiPresentation(faceDown.adapter), {
    ...faceDown.config,
    explorer,
  });
  // Desktop: the move table and playback row end on the left column's bottom
  // line (#1446).
  const detachRailAlign = attachBanqiRailAlign(root);
  return {
    ...handle,
    destroy: () => {
      detachRailAlign();
      handle.destroy();
    },
  };
}

/** The tablebase panel in the shape of the tree-review explorer slot. */
export function banqiTablebaseExplorer(): NonNullable<BanqiReviewConfig['explorer']> {
  const panel = createBanqiTablebasePanel();
  return {
    el: panel.el,
    label: t('analysis.tablebase.title'),
    // The 4x8 board is short, so the move list beside it has no room to share.
    placement: 'below-rail',
    setTruth: (truth) => void panel.setState(truth),
    setActive: (active) => panel.setActive(active),
    onPlayMove: (handler) => panel.onPlayMove(handler),
    onHoverMove: (handler) =>
      panel.onHoverMove((move, result) => handler(banqiHoverArrow(move, result))),
  };
}

/** The board preview for a hovered tablebase row, inked by its result. */
export function banqiHoverArrow(
  move: BanqiMove | null,
  result: 'win' | 'draw' | 'loss' | null,
): BanqiBoardArrow | null {
  return move ? { from: move.from, to: move.to, ...hoverArrowStyle(result ?? 'book') } : null;
}
