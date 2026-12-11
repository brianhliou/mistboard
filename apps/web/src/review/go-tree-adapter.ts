import {
  createGoState,
  formatGoMove,
  type GoMove,
  type GoScore,
  type GoState,
  getGoLegalPoints,
  parseGoMove,
  playGoMove,
  resumeGoPlay,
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

/** Which positions carry a count. `'every'` (studies): any position both
 *  players passed in. A number (a finished game's review): only the position
 *  that many moves in, the room's final one, so a scoring phase that was
 *  resumed shows no count. `'none'`: a game that ended by resignation or on
 *  time, whose result is the room's and was never counted. */
export type GoCountAt = 'every' | 'none' | number;

export function goReviewView(
  state: GoState,
  dead: readonly number[] = [],
  countAt: GoCountAt = 'every',
): GoReviewView {
  const last = state.moves.at(-1);
  const counted = countAt === 'every' || (countAt !== 'none' && state.moves.length === countAt);
  return {
    state,
    lastMove: last?.type === 'place' ? last.point : null,
    legalPoints: state.phase === 'play' ? getGoLegalPoints(state) : [],
    scoring: counted ? goScoringView(state, dead) : null,
  };
}

/** A move after two passes resumes play first, as the room did and as
 *  replayGoMoves does, so a resumed game replays to its real end. */
function playResuming(state: GoState, move: GoMove) {
  const resumed = state.phase === 'scoring' ? resumeGoPlay(state) : null;
  return playGoMove(resumed?.ok ? resumed.state : state, move);
}

/** A chapter's parsed start is the root; tree ply zero is that position, never
 *  a synthetic prefix. Moves are keyed by their board name ("E5", "pass"), the
 *  same spelling KataGo's analysis and the stored best moves use. */
export function makeGoTreeAdapter(
  root?: GoState,
  dead: readonly number[] = [],
  countAt: GoCountAt = 'every',
): VariantTreeAdapter<GoMove, GoState, GoReviewView> {
  const start = root ?? createGoState({ size: 9 });
  const size = start.size;
  return {
    mode: 'perfect-info',
    initialTruth: () => start,
    isLegal: (truth, move) => playResuming(truth, move).ok,
    applyMove: (truth, move) => {
      const played = playResuming(truth, move);
      return played.ok ? played.state : truth;
    },
    project: (truth) => [
      { key: 'truth', label: 'Board', tier: 'primary', view: goReviewView(truth, dead, countAt) },
    ],
    moveLabel: (move) => formatGoMove(move, size),
    moveKey: (move) => formatGoMove(move, size),
    toEngineUci: (move) => formatGoMove(move, size),
    fromUci: (uci) => parseGoMove(uci, size),
  };
}
