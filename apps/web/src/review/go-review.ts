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
import type { CevalLine } from './engine/ceval.js';
import { formatGoEval } from './engine/eval-format.js';
import type { NodeShape } from './game-tree.js';
import { createGoReviewBoard } from './go-review-board.js';
import { type GoCountAt, type GoReviewView, makeGoTreeAdapter } from './go-tree-adapter.js';
import { analysisHref } from './position-links.js';
import { GO_RETRO_GRADING } from './retro-grading.js';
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
  /** The analysis board: the side to move plays on the board, and the engine
   *  panel is on the page (`localAnalysis`). */
  analysisBoard?: boolean;
  /** Put the browser engine on the page: KataGo in a worker, with the Go bot's
   *  own search standing in where the browser cannot run it (katago-ceval.ts).
   *  It is off, and downloads nothing, until the reader turns it on. A study
   *  leaves it out and shows its stored analysis only. */
  localAnalysis?: boolean;
};

const ENGINE_CHOICE = 'mistboard.review.go.localEngine';

function readEngineChoice(): boolean {
  try {
    // Off until turned on, as on the other analysis boards; then remembered.
    return window.localStorage.getItem(ENGINE_CHOICE) === 'on';
  } catch {
    return false;
  }
}
function writeEngineChoice(on: boolean): void {
  try {
    window.localStorage.setItem(ENGINE_CHOICE, on ? 'on' : 'off');
  } catch {
    /* The current switch still works. */
  }
}

/** A position the analysis board can play on: one both players passed in (or
 *  a counted one) goes back to play with the passes cleared, as resuming after
 *  a disputed count does. */
export function goPlayablePosition(truth: GoState): GoState {
  return truth.phase === 'play'
    ? truth
    : { ...truth, phase: 'play', consecutivePasses: 0, result: null };
}

/** The analysis board at this position: the review's "Analyse from here". The
 *  position string keeps the stones, the side to move, the prisoners and the
 *  komi; the earlier positions are not carried, so superko starts afresh. */
export function goAnalysisHref(truth: GoState): string {
  return analysisHref('go', goPosition(goPlayablePosition(truth)));
}

function pointOf(text: string, size: GoState['size']): number | null {
  const move = parseGoMove(text, size);
  return move?.type === 'place' ? move.point : null;
}

function bestPointMarker(best: string | null | undefined, size: GoState['size']): GoBoardMarker[] {
  const point = best ? pointOf(best, size) : null;
  return point === null ? [] : [{ kind: 'best', point }];
}

function goLineMarker(pv: readonly string[] | undefined, size: GoState['size']): GoBoardMarker[] {
  const moves: GoMove[] = [];
  for (const uci of pv ?? []) {
    const move = parseGoMove(uci, size);
    if (!move) break;
    moves.push(move);
  }
  return moves.length ? [{ kind: 'pv', moves }] : [];
}

/** Mounted by the study page, the finished-game review (go-postgame.ts) and the
 *  analysis board (variant-analysis.ts). All are public since Go's launch; the
 *  server's Go flag (go-access.ts) still hides them when it is switched off. */
export function mountGoReview(root: HTMLElement, config: GoReviewConfig): TreeReviewHandle {
  const {
    dead = [],
    countAt = 'every',
    komi,
    analysisBoard = false,
    localAnalysis = analysisBoard,
    ...treeConfig
  } = config;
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
    // A finished game shows KataGo's stored analysis from the server, and the
    // reader can search any position in the browser as well. A chapter shows its
    // stored analysis alone.
    engine: localAnalysis
      ? {
          panelVariant: 'go',
          positionMode: 'fen',
          fen: goPosition,
          canEvaluatePosition: (truth) => truth.phase === 'play',
          formatPvMove: (uci) => uci,
          // The best line as numbered stones, played out on the board in its
          // players' colours (a pass takes a number and no stone).
          engineMarkersFromLines: (lines: CevalLine[]) => goLineMarker(lines[0]?.pvUci, size),
          bestMoveMarker: (best) => bestPointMarker(best, size),
          // With the engine off, a finished game still rings the stored
          // analysis's better point; the analysis board draws nothing.
          showStoredBestWhenOff: !analysisBoard,
        }
      : null,
    // cp is a win rate here, not material.
    hideAcpl: true,
    fen: goPosition,
    moveEvalVisible: (truth) => truth.phase === 'play',
    formatEval: (cp) => formatGoEval(cp),
    // The site's Coordinates setting repaints the board as it changes.
    appearanceEvent: DISPLAY_PREFERENCES_CHANGE_EVENT,
    formatBestMove: (best) => best,
    // The same ring on a page with no engine (a study): the stored better
    // point, on the position a judged move was played from. A pass has no point;
    // the advice text names it.
    storedBest: {
      bestMoveMarker: (best) => bestPointMarker(best, size),
    },
    playedPoorMoveMarker: (move, judgment) =>
      move.type === 'place' ? [{ kind: 'played', point: move.point, judgment }] : [],
    moveGlyphMarker: (move, glyph) =>
      move.type === 'place'
        ? { kind: 'glyph', point: move.point, text: glyph.text, tone: glyph.tone }
        : null,
    // A placed stone has no origin, so the mistake is ringed on its point. Two
    // passes end the play without a result: the count comes after.
    retro: {
      moveSquares: () => null,
      grading: GO_RETRO_GRADING,
      winner: () => undefined,
    },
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
    // A stone never moves: the hover board redraws between lines.
    linePreviewGlides: false,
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
    ...(localAnalysis
      ? { localEngine: { enabled: readEngineChoice(), onToggle: writeEngineChoice } }
      : {}),
  });
  // Black moves first, as in Gomoku: the seat ink follows that family.
  for (const child of root.children) {
    if (child instanceof HTMLElement) child.dataset.seatInkFamily = 'gomoku';
  }
  return handle;
}
