// Jieqi review surface: the jieqi presentation bundle over the
// generic tree-review controller (mountTreeReview). The client engine is the
// in-browser PikaJieQi wasm build, fed a redacted FEN for each node. Like banqi the
// adapter is DEAL-BOUND (a factory over the reconstructed deal), so the
// presentation is built per-game rather than held as a module constant.

import {
  type JieqiAdjudicationRule,
  type JieqiColor,
  type JieqiDeal,
  type JieqiGameState,
  type JieqiMove,
  type JieqiPieceRole,
  type JieqiPlayerView,
  jieqiStateToPikafishFen,
  pikafishUciToJieqiMove,
} from '@mistboard/game';
import { createJieqiInteractiveBoard } from '../jieqi-board.js';
import { renderJieqiMaterial } from '../jieqi-material.js';
import type { JieqiBoardArrow, JieqiBoardMarker } from '../live-jieqi-render.js';
import {
  animateJieqiBoardMove,
  animateJieqiStepReveal,
  JIEQI_GEO,
  jieqiPieceGhostSvg,
} from '../live-jieqi-render.js';
import { xiangqiAppearanceChangedEvent } from '../theme.js';
import { xiangqiBoardAspect } from '../xiangqi-board-aspect.js';
import { xiangqiNotationChangedEvent } from '../xiangqi-notation.js';
import {
  bestMoveArrowWithParser,
  candidateArrowsWithParser,
  engineArrowsFromLinesWithParser,
  playedPoorMoveArrow,
} from './engine/engine-arrows.js';
import { withFaceDownReview } from './face-down-faces.js';
import type { NodeShape, VariantTreeAdapter } from './game-tree.js';
import { jieqiChanceOdds, jieqiRevealOdds } from './jieqi-luck-mark.js';
import { makeJieqiTreeAdapter } from './jieqi-tree-adapter.js';
import { attachLuckBadgeCard, attachLuckMarkCard, type LuckCardDetail } from './luck-mark-card.js';
import { formatJieqiBestMove } from './move-advice.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

/** Config for a jieqi review mount. Truth-typed so a caller can root the tree
 *  at a parsed dealt position (`root`) and read the current truth back from the
 *  position hand-off hooks (`analyseFromHere`, `boardEditorHref`). */
export type JieqiReviewConfig = TreeReviewConfig<JieqiMove, JieqiGameState> & {
  /** Persisted game's public stamp. Unstamped games retain legacy rules. */
  adjudicationRule?: JieqiAdjudicationRule;
  /** Engine-only rule for compositions; leaves local adjudication unchanged.
   *  The displayed truth's own stamp takes precedence when present. */
  engineRule?: JieqiAdjudicationRule;
  revealLuckOnly?: boolean;
};

/** Handle returned by mountJieqiReview: snapshot the current tree to persist it. */
export type JieqiReviewHandle = TreeReviewHandle;

/** The luck card's detail for a scored chance move: the odds from the pool the server
 *  averaged over (the mover's own bag, the victim's, or both). Null when the move has no
 *  mover (never for a played move). One builder for the board's die and the move-list
 *  badge, so both open the same card. */
export function jieqiLuckDetail(
  move: JieqiMove,
  info: { luck: number; before: JieqiGameState },
  revealOnly = false,
): LuckCardDetail | null {
  const mover = info.before.board[move.from]?.color;
  if (!mover) return null;
  const chance = revealOnly
    ? { kind: 'reveal' as const, reveal: jieqiRevealOdds(info.before, move), capture: null }
    : jieqiChanceOdds(info.before, move);
  return {
    square: move.to,
    color: mover,
    luck: info.luck,
    kind: chance?.kind ?? 'reveal',
    odds: chance?.reveal ?? null,
    capture: chance?.capture ?? null,
  };
}

function makeJieqiPresentation(
  adapter: VariantTreeAdapter<JieqiMove, JieqiGameState, JieqiPlayerView>,
  revealLuckOnly = false,
  engineRule?: JieqiAdjudicationRule,
): TreePresentation<
  JieqiMove,
  JieqiGameState,
  JieqiPlayerView,
  JieqiColor,
  JieqiBoardArrow,
  unknown
> {
  // The mark drawn now, for the hover card; the card itself checks the mark is on the board.
  let luckDetail: LuckCardDetail | null = null;
  const pieceArt = (role: JieqiPieceRole, color: JieqiColor): string =>
    jieqiPieceGhostSvg({ color, role, faceDown: false });
  return {
    adapter,
    engine: {
      panelVariant: 'jieqi',
      positionMode: 'fen',
      // The public pool: every piece no one has seen, face-down or captured
      // face-down. A review's deal may hold placeholders for those (a finished
      // game's public deal), so the default pool would hand the engine guesses.
      fen: (truth) => jieqiStateToPikafishFen(truth, { public: true }),
      jieqiRule: (truth) => truth.adjudicationRule ?? engineRule ?? 'legacy',
      canEvaluatePosition: (truth) => truth.status.type === 'playing',
      formatPvMove: formatJieqiBestMove,
      moveFromEngineUci: pikafishUciToJieqiMove,
      // A face-down mover turns up a piece the engine only guessed at (#1279).
      pvStopsAfter: (truth, move) => truth.board[move.from]?.faceDown === true,
      engineArrowsFromLines: (lines) =>
        engineArrowsFromLinesWithParser(lines, pikafishUciToJieqiMove),
      bestMoveArrow: (best) => bestMoveArrowWithParser(best, pikafishUciToJieqiMove),
      // A reveal's ranked alternatives, weighted: the arrows behind "?? e1-d1 was best."
      candidateArrows: (moves) => candidateArrowsWithParser(moves, pikafishUciToJieqiMove),
    },
    // The analysis engine's best move is Pikafish UCI (0-indexed ranks, no flips); render it in
    // board coords ("e8-a8") for the "… was best" advice line, not the raw "e7a7".
    formatBestMove: formatJieqiBestMove,
    boardHostClassName: 'jieqi-postgame-board jieqi-live-board',
    boardWrapClassName: 'dxq-postgame__board-wrap review-board-host',
    defaultBoardAriaLabel: 'Jieqi board',
    // 9×10 board (WIDTH 660 / HEIGHT 732 from live-jieqi-render).
    boardAspect: () => xiangqiBoardAspect(JIEQI_GEO),
    // Both events matter now that coordinates are drawn ON the board: a notation
    // change relabels them, and toggling them changes the board's geometry. Before
    // that, this surface needed neither -- its pieces pick up their set via CSS --
    // which is why /analysis/{variant} ignored every appearance change until 2026-08-27.
    appearanceEvent: xiangqiAppearanceChangedEvent,
    labelsEvent: xiangqiNotationChangedEvent,
    boardCols: 16,
    // Xiangqi pieces pick up their look from the render call; a full re-render
    // happens on every navigation, so no appearance event.
    perspective: (flipped) => (flipped ? 'black' : 'red'),
    // Review plays BOTH sides: the interactive seat is the side to move.
    seatFor: (view) => (view.status.type === 'playing' ? view.status.turn : null),
    createBoard: (opts) => {
      const board = createJieqiInteractiveBoard(opts);
      const detachCard = attachLuckMarkCard(opts.board, () => luckDetail, pieceArt);
      opts.signal?.addEventListener('abort', detachCard, { once: true });
      return board;
    },
    // The same glide the replay, TV and embed boards use. A face-down piece
    // keeps its slot through the move, so it glides like a revealed one; a
    // forward step that turned it face up turns it over on the way.
    animateMove: (boardEl, move, perspective, opts) => {
      animateJieqiBoardMove(boardEl, move, perspective, opts);
      if (!opts?.reverse && opts?.after) {
        animateJieqiStepReveal(boardEl, move, opts.before?.board, opts.after.board, perspective);
      }
    },
    shapeToArrow: (s: NodeShape): JieqiBoardArrow => ({
      from: s.orig as JieqiBoardArrow['from'],
      to: (s.dest ?? s.orig) as JieqiBoardArrow['to'],
      className: `xq-arrow--draw xq-shape--${s.brush}`,
    }),
    shapeToMarker: (s: NodeShape) => s,
    playedPoorMoveArrow,
    seatCaptures: (host, view, _rootView, owner) => {
      if (owner !== 'red' && owner !== 'black') return;
      const top = document.createElement('div');
      renderJieqiMaterial(
        { capturesTop: top, capturesBottom: host, hiddenPool: document.createElement('div') },
        view,
        owner === 'red' ? 'black' : 'red',
      );
    },
    // Judgment badge on the square the move landed on, so the board states the
    // same verdict the move list does (lila pins its glyphs the same way).
    moveGlyphMarker: (move: JieqiMove, glyph): JieqiBoardMarker => ({
      square: move.to,
      kind: 'glyph',
      text: glyph.text,
      className: `xq-marker--${glyph.tone}`,
    }),
    // A chance move's luck as a die on its destination square: where the revealed piece
    // landed, or where the face-down piece was taken. The card states the odds from the
    // pool the server averaged over (the mover's own bag, the victim's, or both).
    moveLuckMarker: (move, info): JieqiBoardMarker | null => {
      luckDetail = jieqiLuckDetail(move, info, revealLuckOnly);
      if (!luckDetail) return null;
      return { square: move.to, kind: 'luck', luck: { luck: info.luck } };
    },
    // The move list's 🎲 badge opens the same card, for its own move (not only the current one).
    moveListLuck: ({ list, luckAt, signal }) => {
      const detach = attachLuckBadgeCard(
        list,
        (badge) => {
          const at = luckAt(badge.dataset.luckPath ?? '');
          return at ? jieqiLuckDetail(at.move, at, revealLuckOnly) : null;
        },
        pieceArt,
      );
      signal.addEventListener('abort', detach, { once: true });
    },
  };
}

/** `deal` is the recovered postgame deal, or null for a surface that roots the
 *  tree at a parsed position (`config.root`, the analysis board): a null deal
 *  with no root throws at mount, never a silently different deal. */
export function mountJieqiReview(
  root: HTMLElement,
  gameId: string,
  deal: JieqiDeal | null,
  config: JieqiReviewConfig,
): JieqiReviewHandle {
  // Revealing the public deal is a presentation switch; undetermined pieces
  // stay unknown. The flag lives beside the adapter and the menu item that
  // flips it, and nothing else in the review needs to know about it.
  let revealAll = false;
  const faceDown = withFaceDownReview(
    makeJieqiTreeAdapter(gameId, deal, {
      adjudicationRule: config.adjudicationRule,
      revealAll: () => revealAll,
    }),
    {
      ...config,
      revealHidden: {
        setRevealed: (next: boolean) => {
          revealAll = next;
        },
      },
    },
  );
  return mountTreeReview(
    root,
    makeJieqiPresentation(faceDown.adapter, config.revealLuckOnly, config.engineRule),
    faceDown.config,
  );
}
