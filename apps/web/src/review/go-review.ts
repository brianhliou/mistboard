import {
  createGoState,
  type GoColor,
  type GoMove,
  type GoState,
  goPosition,
  parseGoMove,
} from '@mistboard/game';
import { DISPLAY_PREFERENCES_CHANGE_EVENT } from '../display-preferences.js';
import type { GoBoardMarker } from '../go-board-markers.js';
import { t } from '../i18n/catalog.js';
import type { NodeShape } from './game-tree.js';
import { createGoReviewBoard } from './go-review-board.js';
import { type GoCountAt, type GoReviewView, makeGoTreeAdapter } from './go-tree-adapter.js';
import {
  mountTreeReview,
  type TreePresentation,
  type TreeReviewConfig,
  type TreeReviewHandle,
} from './tree-review.js';

export type GoReviewConfig = TreeReviewConfig<GoMove, GoState> & {
  /** The finished position's dead stones, as points (a chapter's `dead` tag). */
  dead?: readonly number[];
  /** Which positions show a count (go-tree-adapter.ts); studies count every
   *  position both players passed in. */
  countAt?: GoCountAt;
  /** A finished game's own komi, for a review that starts from the empty
   *  board: a game recorded at the old 7.5 still counts at 7.5, and a study
   *  saved from the review keeps it in the chapter's root position. A chapter
   *  with a parsed root carries its komi in that root. */
  komi?: number;
};

/** A stored Go eval is KataGo's Black win rate, written as linear cp
 *  (go-analysis.ts goWinrateToCp). Read back as the leader's chance:
 *  "B 73%", "W 61%". */
export function formatGoEval(cp: number | null): string {
  if (cp == null || !Number.isFinite(cp)) return '';
  const black = Math.max(0, Math.min(1, (cp / 1000 + 1) / 2));
  return black >= 0.5 ? `B ${Math.round(black * 100)}%` : `W ${Math.round((1 - black) * 100)}%`;
}

function pointOf(text: string, size: GoState['size']): number | null {
  const move = parseGoMove(text, size);
  return move?.type === 'place' ? move.point : null;
}

/** Mounted by the study page and the finished-game review (go-postgame.ts).
 *  Both are public since Go's launch; the server's Go flag (go-access.ts)
 *  still hides them when it is switched off. */
export function mountGoReview(root: HTMLElement, config: GoReviewConfig): TreeReviewHandle {
  const { dead = [], countAt = 'every', komi, ...treeConfig } = config;
  const chapterRoot =
    config.root?.truth ?? (komi === undefined ? undefined : createGoState({ size: 9, komi }));
  const adapter = makeGoTreeAdapter(chapterRoot, dead, countAt);
  const size = adapter.initialTruth().size;
  const presentation: TreePresentation<
    GoMove,
    GoState,
    GoReviewView,
    GoColor,
    NodeShape,
    GoBoardMarker
  > = {
    adapter,
    // No browser engine for Go: a chapter's analysis is stored, not live.
    engine: null,
    // cp is a win rate here, not material.
    hideAcpl: true,
    fen: goPosition,
    moveEvalVisible: (truth) => truth.phase === 'play',
    formatEval: (cp) => formatGoEval(cp),
    // The site's Coordinates setting repaints the board as it changes.
    appearanceEvent: DISPLAY_PREFERENCES_CHANGE_EVENT,
    formatBestMove: (best) => best,
    // The stored analysis's better point, ringed on the position a judged move
    // was played from. A pass has no point; the advice text names it.
    storedBest: {
      bestMoveMarker: (best) => {
        const point = best ? pointOf(best, size) : null;
        return point === null ? [] : [{ kind: 'best', point }];
      },
    },
    moveGlyphMarker: (move, glyph) =>
      move.type === 'place'
        ? { kind: 'glyph', point: move.point, text: glyph.text, tone: glyph.tone }
        : null,
    boardHostClassName: 'go-review-board',
    boardWrapClassName: 'review-board-host',
    defaultBoardAriaLabel: t('live.goBoard'),
    boardAspect: 1,
    boardCols: size,
    fixedOrientation: true,
    perspective: (flipped) => (flipped ? 'white' : 'black'),
    seatFor: (view) => (view.state.phase === 'play' ? view.state.turn : null),
    createBoard: createGoReviewBoard,
    animateMove: () => {},
    shapeToArrow: (shape) => shape,
    // An unreadable point is -1, which the marker layer skips.
    shapeToMarker: (shape) => ({ kind: 'circle', point: pointOf(shape.orig, size) ?? -1 }),
  };
  // A game's komi seeds the tree root as a position, so "Add to study" saves
  // it as the chapter's root and the study counts at the game's own komi.
  const komiRoot =
    !config.root && komi !== undefined && chapterRoot
      ? { truth: chapterRoot, fen: goPosition(chapterRoot) }
      : undefined;
  const handle = mountTreeReview(root, presentation, {
    seatColors: { red: 'black', black: 'white' },
    firstMover: (chapterRoot?.turn ?? 'black') === 'white' ? 'black' : 'red',
    ...(komiRoot ? { root: komiRoot } : {}),
    ...treeConfig,
  });
  // Black moves first, as in Gomoku: the seat ink follows that family.
  for (const child of root.children) {
    if (child instanceof HTMLElement) child.dataset.seatInkFamily = 'gomoku';
  }
  return handle;
}
