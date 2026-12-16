// Replay mode (lichess autoplay parity, ui/analyse/src/autoplay.ts): the
// review's ☰ menu offers Fast, Slow, Real time and By eval loss, each stepping
// the move cursor forward on a timer until the line ends or the reader moves
// the cursor themselves.
//
// - Fast and Slow are fixed delays.
// - Real time waits each move's recorded think time. It is offered only for a
//   game with a real clock (timed, not correspondence), as lichess hides it for
//   correspondence and for games with no move times.
// - By eval loss lingers on a position in proportion to how far the next move
//   swings the eval, so the reader has time to find the better move before the
//   mistake lands. Offered only once the whole-game analysis exists.
//
// Steps go through the page's ordinary navigation, so each one animates (or
// not, under prefers-reduced-motion) exactly as an arrow key would. Reduced
// motion never stops the stepping itself.

import { t } from '../i18n/catalog.js';
import './review-autoplay.css';

export type ReplaySpeed = 'fast' | 'slow' | 'realtime' | 'eval-loss';

export const REPLAY_SPEEDS: readonly ReplaySpeed[] = ['fast', 'slow', 'realtime', 'eval-loss'];

export const REPLAY_FAST_MS = 1000;
export const REPLAY_SLOW_MS = 5000;
/** Real time and By eval loss off the main line: a side line has no recorded
 *  times and no whole-game evals. */
export const REPLAY_OFF_MAINLINE_MS = 1500;
/** Real time on the first two moves: their recorded time includes the wait for
 *  the game to start. */
export const REPLAY_REALTIME_OPENING_MS = 1000;
/** Real time, added to each recorded time for the page's own lag (lichess). */
export const REPLAY_REALTIME_LAG_MS = 130;
/** Real time for a move with no recorded time. */
export const REPLAY_REALTIME_MISSING_MS = 2000;
/** By eval loss: milliseconds per centipawn of swing, clamped to the bounds. */
export const REPLAY_EVAL_LOSS_MS_PER_CP = 30;
export const REPLAY_EVAL_LOSS_MIN_MS = 500;
export const REPLAY_EVAL_LOSS_MAX_MS = 10_000;
/** A mate score counts as this many centipawns for its side. */
export const REPLAY_MATE_CP = 990;

export type ReplayEval = { cp: number | null; mate: number | null };

export type ReplayDelayContext = {
  /** Whether the shown node is on the game's main line. */
  onMainline: boolean;
  /** Plies from the root to the shown node. */
  ply: number;
  /** Plies on the main line. */
  mainlinePlies: number;
  /** Per-ply elapsed milliseconds, index 0 = ply 1. */
  moveTimes?: readonly number[];
  /** The whole-game eval of the position after `ply` plies, if any. */
  evalAt?(ply: number): ReplayEval | null | undefined;
};

/** How long the shown node stays before the next move plays. */
export function replayDelayMs(speed: ReplaySpeed, ctx: ReplayDelayContext): number {
  if (speed === 'fast') return REPLAY_FAST_MS;
  if (speed === 'slow') return REPLAY_SLOW_MS;
  if (!ctx.onMainline) return REPLAY_OFF_MAINLINE_MS;
  if (speed === 'realtime') {
    if (ctx.ply < 2) return REPLAY_REALTIME_OPENING_MS;
    // moveTimes[ply] is the think time of the NEXT move (ply + 1).
    const ms = ctx.moveTimes?.[ctx.ply];
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      return REPLAY_REALTIME_MISSING_MS;
    }
    return ms + REPLAY_REALTIME_LAG_MS;
  }
  // By eval loss. The last position has no next move to linger before.
  if (ctx.ply >= ctx.mainlinePlies) return 0;
  const now = evalCp(ctx.evalAt?.(ctx.ply));
  const next = evalCp(ctx.evalAt?.(ctx.ply + 1));
  if (now === null || next === null) return REPLAY_OFF_MAINLINE_MS;
  return Math.max(
    REPLAY_EVAL_LOSS_MIN_MS,
    Math.min(REPLAY_EVAL_LOSS_MAX_MS, Math.abs(now - next) * REPLAY_EVAL_LOSS_MS_PER_CP),
  );
}

function evalCp(point: ReplayEval | null | undefined): number | null {
  if (!point) return null;
  if (point.mate !== null && point.mate !== 0) {
    return point.mate > 0 ? REPLAY_MATE_CP : -REPLAY_MATE_CP;
  }
  return point.cp;
}

export type ReviewAutoplayOptions = {
  /** One move forward along the shown line through the page's navigation;
   *  false at the line's end (or when the page refuses the step). */
  step(): boolean;
  /** Back to the start, when a mode is picked at the end of the line. */
  restart(): void;
  delayFor(speed: ReplaySpeed): number;
  /** Fires whenever the running mode changes (started, switched, stopped). */
  onChange?(speed: ReplaySpeed | null): void;
  /** Stops the timer on teardown. */
  signal?: AbortSignal;
};

export type ReviewAutoplay = {
  /** The running mode, or null. */
  speed(): ReplaySpeed | null;
  /** Start `speed`; picking the running mode again stops it. */
  toggle(speed: ReplaySpeed): void;
  stop(): void;
  /** Call on every cursor move. A move autoplay did not make itself (an arrow
   *  key, a click in the move list, a move played on the board) stops it. */
  onNavigate(): void;
};

export function createReviewAutoplay(opts: ReviewAutoplayOptions): ReviewAutoplay {
  let current: ReplaySpeed | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // True while autoplay itself moves the cursor, so its own step is not read
  // as the reader taking over.
  let ownStep = false;

  const own = <T>(fn: () => T): T => {
    ownStep = true;
    try {
      return fn();
    } finally {
      ownStep = false;
    }
  };

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function stop(): void {
    const was = current;
    clearTimer();
    current = null;
    if (was !== null) opts.onChange?.(null);
  }

  function schedule(): void {
    if (current === null) return;
    const speed = current;
    timer = setTimeout(() => {
      timer = null;
      if (current !== speed) return;
      if (own(() => opts.step())) schedule();
      else stop();
    }, opts.delayFor(speed));
  }

  function toggle(speed: ReplaySpeed): void {
    if (current === speed) {
      stop();
      return;
    }
    const wasRunning = current !== null;
    clearTimer();
    // Starting from rest plays the first move at once (lichess), and a reader
    // at the end of the line starts again from the beginning.
    if (!wasRunning) {
      own(() => {
        if (!opts.step()) opts.restart();
      });
    }
    current = speed;
    schedule();
    opts.onChange?.(current);
  }

  opts.signal?.addEventListener('abort', () => clearTimer(), { once: true });

  return {
    speed: () => current,
    toggle,
    stop,
    onNavigate: () => {
      if (!ownStep) stop();
    },
  };
}

const SPEED_LABEL_KEYS = {
  fast: 'review.replayFast',
  slow: 'review.replaySlow',
  realtime: 'review.replayRealtime',
  'eval-loss': 'review.replayEvalLoss',
} as const satisfies Record<ReplaySpeed, string>;

export type ReplayModeSection = {
  el: HTMLElement;
  /** Re-reads which modes are offered and which one is running. */
  sync(): void;
};

/** The ☰ menu's "Replay mode" block: a heading over one button per mode, the
 *  running one pressed (lichess's action menu). Hidden while no mode is offered. */
export function createReplayModeSection(opts: {
  autoplay: ReviewAutoplay;
  /** The modes this game offers right now, in display order. */
  speeds(): readonly ReplaySpeed[];
  /** After a pick (the review closes its menu, as lichess does). */
  onPick?(): void;
}): ReplayModeSection {
  const el = document.createElement('section');
  el.className = 'review-replay-mode';
  el.dataset.reviewReplayMode = '';
  const heading = document.createElement('h3');
  heading.className = 'review-replay-mode__title';
  heading.textContent = t('review.replayMode');
  const group = document.createElement('div');
  group.className = 'review-replay-mode__speeds';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('review.replayMode'));
  const buttons = new Map<ReplaySpeed, HTMLButtonElement>();
  for (const speed of REPLAY_SPEEDS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'review-replay-mode__speed';
    button.dataset.replaySpeed = speed;
    button.textContent = t(SPEED_LABEL_KEYS[speed]);
    button.addEventListener('click', () => {
      opts.autoplay.toggle(speed);
      sync();
      opts.onPick?.();
    });
    buttons.set(speed, button);
    group.append(button);
  }
  el.append(heading, group);

  function sync(): void {
    const offered = opts.speeds();
    el.hidden = offered.length === 0;
    const running = opts.autoplay.speed();
    for (const [speed, button] of buttons) {
      button.hidden = !offered.includes(speed);
      const on = running === speed;
      button.setAttribute('aria-pressed', String(on));
      button.classList.toggle('review-replay-mode__speed--on', on);
    }
  }
  sync();
  return { el, sync };
}
