// Chinese checkers move motion (#1232). A move plays out along its path: a step
// is one slide, a hop chain one short hop per leg, the marble lifting at the
// middle of each hop. The path is the kernel's (chineseCheckersMovePath), on the
// position before the move. Timings are tuned at the 'normal' piece speed and
// follow the player's piece-animation preference; reduced motion and the 'none'
// preference skip the motion entirely.

import { chineseCheckersHoleCenter } from '@mistboard/board-render';
import {
  type ChineseCheckersMove,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersMovePath,
} from '@mistboard/game';
import {
  drawMarkerOnArrival,
  PIECE_GLIDE_EASING,
  pieceAnimationDurationMs,
  trackPieceAnimation,
} from './board-anim.js';

/** One slide to a neighbouring hole, at the normal piece speed. */
export const CHINESE_CHECKERS_STEP_MS = 200;
/** One hop over a marble, at the normal piece speed. */
export const CHINESE_CHECKERS_HOP_MS = 220;
/** A whole chain at the normal speed: longer chains hop faster to fit. */
export const CHINESE_CHECKERS_MOVE_CAP_MS = 1200;
/** Never longer than this at any speed: the live room holds the next render
 *  for at most 2 s, and a reply must not cut the marble off mid-chain. */
export const CHINESE_CHECKERS_MOVE_MAX_MS = 1800;
/** How much a marble grows at the top of a hop. */
export const CHINESE_CHECKERS_HOP_LIFT = 1.18;
/** The piece speed the timings above are tuned at (board-anim 'normal'). */
const NORMAL_PIECE_MS = 250;

/**
 * How long a move along `path` plays, in ms: each leg's time and the total.
 * `pieceMs` is the current piece-glide duration (pieceAnimationDurationMs:
 * 250 at normal, 0 for reduced motion or the 'none' preference). Pure.
 */
export function chineseCheckersMoveTiming(
  path: readonly number[],
  pieceMs: number,
): { legMs: number; totalMs: number } {
  const legs = path.length - 1;
  if (legs < 1 || pieceMs <= 0) return { legMs: 0, totalMs: 0 };
  const base = legs === 1 && isStep(path) ? CHINESE_CHECKERS_STEP_MS : CHINESE_CHECKERS_HOP_MS;
  const normalTotal = Math.min(base * legs, CHINESE_CHECKERS_MOVE_CAP_MS);
  const totalMs = Math.round(
    Math.min((normalTotal * pieceMs) / NORMAL_PIECE_MS, CHINESE_CHECKERS_MOVE_MAX_MS),
  );
  return { legMs: totalMs / legs, totalMs };
}

/** A two-hole path whose ends are neighbours (one spacing apart, not two). */
function isStep(path: readonly number[]): boolean {
  if (path.length !== 2) return false;
  const a = chineseCheckersHoleCenter(path[0]!);
  const b = chineseCheckersHoleCenter(path[1]!);
  return Math.hypot(a.x - b.x, a.y - b.y) < 60;
}

const HOP_RISE = 'cubic-bezier(0.3, 0, 0.7, 0.6)';
const HOP_FALL = 'cubic-bezier(0.3, 0.4, 0.7, 1)';

/**
 * Keyframes for a marble already drawn at the end of `path`: it starts offset
 * back at the origin and passes each hole on the path. A step is one slide with
 * the site's glide easing; each hop leg rises to a lift at its middle and lands.
 * Offsets are viewBox units (CSS px on an SVG element). Pure.
 */
export function chineseCheckersMoveKeyframes(path: readonly number[], flip: boolean): Keyframe[] {
  if (path.length < 2) return [];
  const end = chineseCheckersHoleCenter(path[path.length - 1]!, flip);
  const offset = (id: number) => {
    const point = chineseCheckersHoleCenter(id, flip);
    return { x: round(point.x - end.x), y: round(point.y - end.y) };
  };
  const at = (x: number, y: number, scale: number) =>
    `translate(${round(x)}px, ${round(y)}px) scale(${scale})`;
  const legs = path.length - 1;
  if (legs === 1 && isStep(path)) {
    const start = offset(path[0]!);
    return [
      { transform: at(start.x, start.y, 1), offset: 0, easing: PIECE_GLIDE_EASING },
      { transform: at(0, 0, 1), offset: 1 },
    ];
  }
  const frames: Keyframe[] = [];
  for (let leg = 0; leg < legs; leg += 1) {
    const a = offset(path[leg]!);
    const b = offset(path[leg + 1]!);
    frames.push({ transform: at(a.x, a.y, 1), offset: leg / legs, easing: HOP_RISE });
    frames.push({
      transform: at((a.x + b.x) / 2, (a.y + b.y) / 2, CHINESE_CHECKERS_HOP_LIFT),
      offset: (leg + 0.5) / legs,
      easing: HOP_FALL,
    });
  }
  frames.push({ transform: at(0, 0, 1), offset: 1 });
  return frames;
}

function round(value: number): number {
  return Math.round(value * 100) / 100 || 0;
}

/**
 * The path a move took: the room's recorded last-move path when it is this
 * move, else the kernel's shortest path on the position before it (`after`
 * with the marble put back on its origin). Null when neither gives one.
 */
export function chineseCheckersAnimationPath(
  after: ChineseCheckersState,
  move: ChineseCheckersMove,
  side: ChineseCheckersSide,
  recorded: { from: number; to: number; path: readonly number[] } | null,
): readonly number[] | null {
  if (
    recorded &&
    recorded.from === move.from &&
    recorded.to === move.to &&
    recorded.path.length >= 2 &&
    recorded.path[0] === move.from &&
    recorded.path[recorded.path.length - 1] === move.to
  ) {
    return recorded.path;
  }
  if (after.board[move.to] !== side || after.board[move.from] !== null) return null;
  const board = [...after.board];
  board[move.to] = null;
  board[move.from] = side;
  return chineseCheckersMovePath(
    { ...after, board, turn: side, status: { type: 'playing' } },
    move,
  );
}

type Animatable = Element & {
  animate?: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => Animation;
  getAnimations?: () => Animation[];
};

/**
 * Play a move on a board that already shows the position after it. Returns how
 * long the motion runs (0 when nothing moved: no marble at the destination,
 * reduced motion, the 'none' preference, or no Web Animations support). The
 * board is drawn final first, so an interrupted or skipped motion still leaves
 * every marble where it belongs.
 */
export function animateChineseCheckersMove(
  board: Element,
  path: readonly number[],
  flip: boolean,
): number {
  const { totalMs } = chineseCheckersMoveTiming(path, pieceAnimationDurationMs());
  if (totalMs <= 0) return 0;
  const marble = board.querySelector(
    `[data-piece-hole="${path[path.length - 1]}"]`,
  ) as Animatable | null;
  if (!marble || typeof marble.animate !== 'function') return 0;
  if (typeof marble.getAnimations === 'function') {
    for (const animation of marble.getAnimations()) animation.cancel();
  }
  // Above every other marble while it travels, and lifted about its own centre.
  marble.parentElement?.append(marble);
  const style = (marble as Element & { style?: CSSStyleDeclaration }).style;
  if (style) {
    style.transformBox = 'fill-box';
    style.transformOrigin = 'center';
  }
  trackPieceAnimation(
    marble.animate(chineseCheckersMoveKeyframes(path, flip), {
      duration: totalMs,
      easing: 'linear',
    }),
  );
  drawMarkerOnArrival(board.querySelector('.cc-last'), totalMs);
  return totalMs;
}
