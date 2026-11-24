import {
  createGoState,
  formatGoMove,
  type GoMove,
  type GoScore,
  type GoState,
  getGoLegalPoints,
  parseGoMove,
  playGoMove,
  scoreGo,
} from '@mistboard/game';
import type { VariantTreeAdapter } from './game-tree.js';

/** What the review board draws for one node: the position, the point the move
 *  into it took, and, once both players have passed, the area score. */
export type GoReviewView = {
  readonly state: GoState;
  readonly lastMove: number | null;
  readonly legalPoints: readonly number[];
  readonly scoring: Pick<GoScore, 'dead' | 'ownership'> | null;
};

/** Dead stones as a chapter's `dead` tag spells them ("C3 D4"), as points. An
 *  unreadable token is dropped rather than failing the whole set. */
export function parseGoDeadTag(tag: string | undefined, size: GoState['size']): number[] {
  if (!tag) return [];
  const points: number[] = [];
  for (const token of tag.trim().split(/\s+/)) {
    const move = parseGoMove(token, size);
    if (move?.type === 'place') points.push(move.point);
  }
  return points;
}

/** The area score of a position both players passed in. The recorded dead set
 *  applies only where every point of it still holds a stone (the mainline's
 *  final position); a sideline that reaches scoring elsewhere is scored with no
 *  stones removed rather than with another position's dead set. */
export function goScoringView(
  state: GoState,
  dead: readonly number[],
): Pick<GoScore, 'dead' | 'ownership'> | null {
  if (state.phase === 'play') return null;
  const applies = dead.length > 0 && dead.every((point) => state.board[point] != null);
  const scored = scoreGo(state, applies ? dead : []);
  return scored.ok ? { dead: scored.score.dead, ownership: scored.score.ownership } : null;
}

export function goReviewView(state: GoState, dead: readonly number[] = []): GoReviewView {
  const last = state.moves.at(-1);
  return {
    state,
    lastMove: last?.type === 'place' ? last.point : null,
    legalPoints: state.phase === 'play' ? getGoLegalPoints(state) : [],
    scoring: goScoringView(state, dead),
  };
}

/** A chapter's parsed start is the root; tree ply zero is that position, never
 *  a synthetic prefix. Moves are keyed by their board name ("E5", "pass"), the
 *  same spelling KataGo's analysis and the stored best moves use. */
export function makeGoTreeAdapter(
  root?: GoState,
  dead: readonly number[] = [],
): VariantTreeAdapter<GoMove, GoState, GoReviewView> {
  const start = root ?? createGoState({ size: 9 });
  const size = start.size;
  return {
    mode: 'perfect-info',
    initialTruth: () => start,
    isLegal: (truth, move) => playGoMove(truth, move).ok,
    applyMove: (truth, move) => {
      const played = playGoMove(truth, move);
      return played.ok ? played.state : truth;
    },
    project: (truth) => [
      { key: 'truth', label: 'Board', tier: 'primary', view: goReviewView(truth, dead) },
    ],
    moveLabel: (move) => formatGoMove(move, size),
    moveKey: (move) => formatGoMove(move, size),
    toEngineUci: (move) => formatGoMove(move, size),
    fromUci: (uci) => parseGoMove(uci, size),
  };
}
