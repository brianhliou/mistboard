import { DISPLAY_PREFERENCES_CHANGE_EVENT } from '../display-preferences.js';
import { xiangqiAppearanceChangedEvent } from '../theme.js';
// Flip Jungle (jungle-flip) review surface: the jungle-flip presentation bundle over
// the generic tree-review controller (mountTreeReview). It drives the in-browser
// MistyJungleFlip wasm client engine (positionMode 'fen', per-node redacted FEN), mirroring
// banqi. Like banqi the adapter is DEAL-BOUND (a factory over the reconstructed deal), so
// the presentation is built per-game rather than held as a module constant.

import {
  engineUciToJungleFlipMove,
  type JungleFlipDeal,
  type JungleFlipGameState,
  type JungleFlipMove,
  type JungleFlipPieceRole,
  type JungleFlipPlayerView,
  type JungleFlipSeat,
  jungleFlipHiddenPool,
  jungleFlipMoveLabel,
  jungleFlipStateToEngineFen,
} from '@mistboard/game';

import { rectangularGridAspect } from '../board-metrics.js';
import { t } from '../i18n/catalog.js';
import { createJungleFlipInteractiveBoard } from '../jungle-flip-board.js';
import {
  animateJungleFlipStep,
  JUNGLE_FLIP_BOARD_VIEW,
  type JungleFlipBoardArrow,
  type JungleFlipBoardMarker,
  jungleFlipPieceGhostSvg,
} from '../jungle-flip-render.js';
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
import { jungleFlipLuckDetail, jungleFlipLuckPieceSvg } from './flip-luck.js';
import type { NodeShape, VariantTreeAdapter } from './game-tree.js';
import { makeJungleFlipTreeAdapter } from './jungle-flip-tree-adapter.js';
import { attachLuckBadgeCard, attachLuckMarkCard, type LuckCardDetail } from './luck-mark-card.js';
import { formatFlipVariantBestMove } from './move-advice.js';
import { renderStudyHiddenPool } from './study-hidden-pool.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

/** Config for a jungle-flip review mount. Truth-typed so a caller can root the
 *  tree at a parsed dealt position (`root`) and read the current truth back from
 *  the position hand-off hooks (`analyseFromHere`, `boardEditorHref`). */
export type JungleFlipReviewConfig = TreeReviewConfig<JungleFlipMove, JungleFlipGameState>;

/** Handle returned by mountJungleFlipReview: snapshot the current tree to persist it. */
export type JungleFlipReviewHandle = TreeReviewHandle;

// Engine UCI uses 0-indexed ranks (a0..d3) with a flip as from===to; the MultiPV panel shows
// the move-list label (flip-move-label.ts). A flip in a line has not happened: "b3(?)".
function formatJungleFlipEngineMove(uci: string): string {
  const move = engineUciToJungleFlipMove(uci);
  return move ? jungleFlipMoveLabel(move, null) : uci;
}

// No board-overlay layer, so the engine presentation omits that capability and the
// panel hides its arrow setting. The eval gauge + MultiPV panel still light up and
// Arrow/Marker remain unused. Jungle-flip is symmetric-info (both seats see the identical board), so
// `perspective` never changes the render.
function makeJungleFlipPresentation(
  adapter: VariantTreeAdapter<JungleFlipMove, JungleFlipGameState, JungleFlipPlayerView>,
): TreePresentation<
  JungleFlipMove,
  JungleFlipGameState,
  JungleFlipPlayerView,
  JungleFlipSeat,
  JungleFlipBoardArrow,
  JungleFlipBoardMarker
> {
  let luckDetail: LuckCardDetail<JungleFlipPieceRole> | null = null;
  return {
    adapter,
    // Client engine: the in-browser MistyJungleFlip wasm (single-shot MultiPV), fed the
    // per-node REDACTED FEN (positionMode 'fen') — face-down tiles as X — so the client
    // engine never sees more than the as-played info-state, same boundary as the server.
    engine: {
      panelVariant: 'jungleflip',
      positionMode: 'fen',
      fen: jungleFlipStateToEngineFen,
      canEvaluatePosition: (truth) => truth.status.type === 'playing',
      formatPvMove: formatJungleFlipEngineMove,
      moveFromEngineUci: engineUciToJungleFlipMove,
      // A flip turns up a piece the engine only guessed at (#1279).
      pvStopsAfter: (truth, move) =>
        move.from === move.to && truth.board[move.from]?.faceDown === true,
      engineArrowsFromLines: (lines) =>
        engineArrowsFromLinesWithParser(lines, engineUciToJungleFlipMove),
      engineMarkersFromLines: (lines) =>
        engineMarkersFromLinesWithParser(lines, engineUciToJungleFlipMove),
      bestMoveArrow: (best) => bestMoveArrowWithParser(best, engineUciToJungleFlipMove),
      bestMoveMarker: (best) => bestMoveMarkerWithParser(best, engineUciToJungleFlipMove),
    },
    // The analysis engine's best move is 0-indexed UCI with flips as from===to; render it in
    // board coords ("b3 flip") for the "… was best" advice line, not the raw "B2-B2".
    formatBestMove: formatFlipVariantBestMove,
    boardHostClassName: 'jungle-flip-postgame-board jungle-flip-live-board',
    boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
    defaultBoardAriaLabel: 'Flip Jungle board',
    boardAspect: rectangularGridAspect(JUNGLE_FLIP_BOARD_VIEW),
    // Coordinates are drawn inside the board, so a toggle only needs a re-render.
    appearanceEvent: [DISPLAY_PREFERENCES_CHANGE_EVENT, xiangqiAppearanceChangedEvent],
    // 4×4 board: keep capture tiles compact so the board grows to fill the box.
    boardCols: 8,
    // Cap the width so four cells don't balloon to fill a large square area (the
    // linear layout capped this at 560 too).
    boardMaxPx: 560,
    perspective: (flipped) => (flipped ? 'black' : 'red'),
    seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
    createBoard: (opts) => {
      const board = createJungleFlipInteractiveBoard(opts);
      const detach = attachLuckMarkCard(opts.board, () => luckDetail, jungleFlipLuckPieceSvg);
      opts.signal?.addEventListener('abort', detach, { once: true });
      return board;
    },
    // A step forward onto a flip turns the tile over; other moves glide.
    // The board never flips (the deal has no sides), so the glide ignores the
    // review's perspective too.
    animateMove: (host, move, _perspective, opts) => animateJungleFlipStep(host, move, opts),
    shapeToArrow: (s: NodeShape): JungleFlipBoardArrow => ({
      from: s.orig as JungleFlipBoardArrow['from'],
      to: (s.dest ?? s.orig) as JungleFlipBoardArrow['to'],
      className: `xq-arrow--draw xq-shape--${s.brush}`,
    }),
    shapeToMarker: (s: NodeShape): JungleFlipBoardMarker => ({
      square: s.orig as JungleFlipBoardMarker['square'],
      kind: 'circle',
      className: `xq-shape--${s.brush}`,
    }),
    firstSeatInk: (view) => view.firstColor,
    // The Jungle family brands its navy ink "Blue" (internal ink id stays 'black').
    seatInkLabel: (ink) => (ink === 'black' ? t('setup.blue') : null),
    playedPoorMoveArrow,
    playedPoorMoveMarker,
    seatCaptures: (host, view, _rootView, owner) => {
      if (owner !== 'red' && owner !== 'black') return;
      fillCapturedPoolWith(host, view.captured, owner, jungleFlipPieceGhostSvg);
    },
    hiddenPool: (host, view, rootView) =>
      renderStudyHiddenPool(
        host,
        view,
        rootView,
        jungleFlipHiddenPool(view),
        (ink) => t(ink === 'red' ? 'setup.red' : 'setup.blue'),
        jungleFlipPieceGhostSvg,
      ),
    // Judgment badge on the square the move landed on, so the board states the
    // same verdict the move list does (lila pins its glyphs the same way).
    moveGlyphMarker: (move: JungleFlipMove, glyph): JungleFlipBoardMarker => ({
      square: move.to,
      kind: 'glyph',
      text: glyph.text,
      className: `xq-marker--${glyph.tone}`,
    }),
    moveLuckMarker: (move, info) => {
      luckDetail = jungleFlipLuckDetail(move, info);
      return luckDetail ? { square: move.to, kind: 'luck', luck: { luck: info.luck } } : null;
    },
    moveListLuck: ({ list, luckAt, signal }) => {
      const detach = attachLuckBadgeCard(
        list,
        (badge) => {
          const at = luckAt(badge.dataset.luckPath ?? '');
          return at ? jungleFlipLuckDetail(at.move, at) : null;
        },
        jungleFlipLuckPieceSvg,
      );
      signal.addEventListener('abort', detach, { once: true });
    },
  };
}

/** `deal` is the recovered postgame deal, or null for a surface that roots the
 *  tree at a parsed position (`config.root`, the analysis board): a null deal
 *  with no root throws at mount, never a silently different deal. */
export function mountJungleFlipReview(
  root: HTMLElement,
  gameId: string,
  deal: JungleFlipDeal | null,
  config: JungleFlipReviewConfig,
): JungleFlipReviewHandle {
  const faceDown = withFaceDownReview(makeJungleFlipTreeAdapter(gameId, deal), config);
  return mountTreeReview(root, makeJungleFlipPresentation(faceDown.adapter), faceDown.config);
}
