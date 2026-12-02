// Chinese checkers move motion (#1232). A move plays out along its path: a step
// is one quick slide; a hop chain is one continuous motion that eases in at the
// start, runs at a near-constant pace through every landing and eases out at the
// end, each hop rising a little (the marble grows and lifts, a soft shadow
// stays on the board under it) and touching down on each hole it passes. The
// first hop is the slowest and later ones gather pace, the whole chain held
// under a cap. The path is the kernel's (chineseCheckersMovePath), on the
// position before the move. Timings are tuned at the 'normal' piece speed and
// follow the player's piece-animation preference; reduced motion and the 'none'
// preference skip the motion entirely.

import { CHINESE_CHECKERS_RADII, chineseCheckersHoleCenter } from '@mistboard/board-render';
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
export const CHINESE_CHECKERS_STEP_MS = 180;
/** The first hop of a chain, at the normal piece speed. */
export const CHINESE_CHECKERS_HOP_MS = 210;
/** Each later hop takes this share of the one before it, down to the floor. */
export const CHINESE_CHECKERS_HOP_PACE = 0.92;
const HOP_FLOOR_MS = 150;
/** A whole chain at the normal speed: longer chains run faster to fit. */
export const CHINESE_CHECKERS_MOVE_CAP_MS = 1100;
/** Never longer than this at any speed: the live room holds the next render
 *  for at most 2 s, and a reply must not cut the marble off mid-chain. */
export const CHINESE_CHECKERS_MOVE_MAX_MS = 1800;
/** How much a marble grows at the top of a hop. */
export const CHINESE_CHECKERS_HOP_LIFT = 1.1;
/** How far it rises up the screen at the top of a hop, in viewBox units. */
const HOP_RISE = 5;
/** The shadow's opacity at the top of a hop (none on the ground). */
const SHADOW_OPACITY = 0.22;
/** Keyframes per hop: enough for the arc to read smooth between them. */
export const CHINESE_CHECKERS_HOP_SAMPLES = 8;
/** The piece speed the timings above are tuned at (board-anim 'normal'). */
const NORMAL_PIECE_MS = 250;

/**
 * How long a move along `path` plays, in ms: each leg's share of the schedule
 * and the total. `pieceMs` is the current piece-glide duration
 * (pieceAnimationDurationMs: 250 at normal, 0 for reduced motion or the 'none'
 * preference). Pure.
 */
export function chineseCheckersMoveTiming(
  path: readonly number[],
  pieceMs: number,
): { legsMs: number[]; totalMs: number } {
  const legs = path.length - 1;
  if (legs < 1 || pieceMs <= 0) return { legsMs: [], totalMs: 0 };
  const normal =
    legs === 1 && isStep(path)
      ? [CHINESE_CHECKERS_STEP_MS]
      : Array.from({ length: legs }, (_, leg) =>
          Math.max(CHINESE_CHECKERS_HOP_MS * CHINESE_CHECKERS_HOP_PACE ** leg, HOP_FLOOR_MS),
        );
  const normalSum = normal.reduce((sum, ms) => sum + ms, 0);
  const normalTotal = Math.min(normalSum, CHINESE_CHECKERS_MOVE_CAP_MS);
  const totalMs = Math.round(
    Math.min((normalTotal * pieceMs) / NORMAL_PIECE_MS, CHINESE_CHECKERS_MOVE_MAX_MS),
  );
  return { legsMs: normal.map((ms) => (ms / normalSum) * totalMs), totalMs };
}

/** A two-hole path whose ends are neighbours (one spacing apart, not two). */
function isStep(path: readonly number[]): boolean {
  if (path.length !== 2) return false;
  const a = chineseCheckersHoleCenter(path[0]!);
  const b = chineseCheckersHoleCenter(path[1]!);
  return Math.hypot(a.x - b.x, a.y - b.y) < 60;
}

/**
 * When (as a fraction of the whole move) the marble reaches fraction `p` of its
 * schedule, under a trapezoid speed profile: it speeds up evenly over the first
 * `a` of the time, holds one pace, and slows evenly over the last `b`. Pure.
 */
function easedTime(p: number, a: number, b: number): number {
  const v = 1 / (1 - a / 2 - b / 2);
  if (p <= (v * a) / 2) return Math.sqrt((2 * a * p) / v);
  if (p <= 1 - (v * b) / 2) return p / v + a / 2;
  return 1 - Math.sqrt((2 * b * (1 - p)) / v);
}

type Offset = { x: number; y: number };

/** A hop chain's legs at the normal speed, their sum and its ease in and out. */
function hopSchedule(path: readonly number[]): {
  legsMs: number[];
  total: number;
  easeIn: number;
  easeOut: number;
} {
  const { legsMs } = chineseCheckersMoveTiming(path, NORMAL_PIECE_MS);
  const total = legsMs.reduce((sum, ms) => sum + ms, 0);
  // Ease in over half the first hop and out over half the last; a lone hop
  // eases over its whole length.
  const easeIn = Math.min(0.5, legsMs[0]! / total / 2);
  const easeOut = Math.min(0.5, legsMs.at(-1)! / total / 2);
  return { legsMs, total, easeIn, easeOut };
}

/**
 * When the marble touches down on each hole after the first, in ms from the
 * start of a move along `path` that plays for `totalMs` (what
 * animateChineseCheckersMove returned): a step lands once, at the end; a hop
 * chain lands on every hole it passes, on the same eased schedule as its
 * keyframes, the last landing at `totalMs`. Empty when nothing moves. Pure.
 */
export function chineseCheckersLandingTimesMs(path: readonly number[], totalMs: number): number[] {
  if (path.length < 2 || totalMs <= 0) return [];
  if (path.length === 2 && isStep(path)) return [totalMs];
  const { legsMs, total, easeIn, easeOut } = hopSchedule(path);
  let begun = 0;
  return legsMs.map((ms, leg) => {
    begun += ms;
    if (leg === legsMs.length - 1) return totalMs;
    return Math.round(easedTime(begun / total, easeIn, easeOut) * totalMs);
  });
}

/** The hops of `path` as ground offsets from its end, with their schedule. */
function hopSamples(
  path: readonly number[],
  flip: boolean,
): { at: number; ground: Offset; height: number }[] {
  const end = chineseCheckersHoleCenter(path[path.length - 1]!, flip);
  const offset = (id: number): Offset => {
    const point = chineseCheckersHoleCenter(id, flip);
    return { x: point.x - end.x, y: point.y - end.y };
  };
  const { legsMs, total, easeIn, easeOut } = hopSchedule(path);
  const samples: { at: number; ground: Offset; height: number }[] = [];
  let begun = 0;
  legsMs.forEach((ms, leg) => {
    const a = offset(path[leg]!);
    const b = offset(path[leg + 1]!);
    for (let k = leg === 0 ? 0 : 1; k <= CHINESE_CHECKERS_HOP_SAMPLES; k += 1) {
      const f = k / CHINESE_CHECKERS_HOP_SAMPLES;
      samples.push({
        at: easedTime((begun + ms * f) / total, easeIn, easeOut),
        ground: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f },
        height: Math.sin(Math.PI * f),
      });
    }
    begun += ms;
  });
  const last = samples.at(-1)!;
  last.at = 1;
  last.height = 0;
  return samples;
}

/**
 * Keyframes for a marble already drawn at the end of `path`: it starts offset
 * back at the origin and passes each hole on the path. A step is one slide with
 * the site's glide easing; a chain is sampled along its eased schedule, each hop
 * arcing up and touching down on its hole, and plays with linear easing.
 * Offsets are viewBox units (CSS px on an SVG element). Pure.
 */
export function chineseCheckersMoveKeyframes(path: readonly number[], flip: boolean): Keyframe[] {
  if (path.length < 2) return [];
  const at = (x: number, y: number, scale: number) =>
    `translate(${round(x)}px, ${round(y)}px) scale(${round(scale)})`;
  if (path.length === 2 && isStep(path)) {
    const a = chineseCheckersHoleCenter(path[0]!, flip);
    const b = chineseCheckersHoleCenter(path[1]!, flip);
    return [
      { transform: at(a.x - b.x, a.y - b.y, 1), offset: 0, easing: PIECE_GLIDE_EASING },
      { transform: at(0, 0, 1), offset: 1 },
    ];
  }
  return hopSamples(path, flip).map(({ at: time, ground, height }) => ({
    transform: at(
      ground.x,
      ground.y - HOP_RISE * height,
      1 + (CHINESE_CHECKERS_HOP_LIFT - 1) * height,
    ),
    offset: round4(time),
  }));
}

/** The shadow under a hopping marble: on the board, darker as it rises. */
export function chineseCheckersShadowKeyframes(path: readonly number[], flip: boolean): Keyframe[] {
  if (path.length < 2 || (path.length === 2 && isStep(path))) return [];
  return hopSamples(path, flip).map(({ at, ground, height }) => ({
    transform: `translate(${round(ground.x)}px, ${round(ground.y)}px)`,
    opacity: round(SHADOW_OPACITY * height),
    offset: round4(at),
  }));
}

function round(value: number): number {
  return Math.round(value * 100) / 100 || 0;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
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
 * every marble where it belongs; the hop shadow lives inside the board, so a
 * redraw drops it with the motion.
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
  for (const stale of board.querySelectorAll('.cc-hop-shadow')) stale.remove();
  // Above every other marble while it travels, and lifted about its own centre.
  marble.parentElement?.append(marble);
  const style = (marble as Element & { style?: CSSStyleDeclaration }).style;
  if (style) {
    style.transformBox = 'fill-box';
    style.transformOrigin = 'center';
  }
  const shadowFrames = chineseCheckersShadowKeyframes(path, flip);
  if (shadowFrames.length > 0) {
    const shadow = marble.ownerDocument.createElementNS(
      'http://www.w3.org/2000/svg',
      'circle',
    ) as Animatable;
    shadow.setAttribute('class', 'cc-hop-shadow');
    shadow.setAttribute('cx', marble.getAttribute('cx') ?? '0');
    shadow.setAttribute('cy', marble.getAttribute('cy') ?? '0');
    shadow.setAttribute('r', String(CHINESE_CHECKERS_RADII.piece));
    shadow.setAttribute('aria-hidden', 'true');
    shadow.setAttribute('style', 'fill:#000;opacity:0;pointer-events:none');
    marble.before(shadow);
    if (typeof shadow.animate === 'function') {
      const motion = shadow.animate(shadowFrames, { duration: totalMs, easing: 'linear' });
      const drop = () => shadow.remove();
      motion?.addEventListener?.('finish', drop);
      motion?.addEventListener?.('cancel', drop);
    } else {
      shadow.remove();
    }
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
