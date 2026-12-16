// Replay mode (review-autoplay.ts): the per-mode delays (lichess autoplay
// parity) and the rule that any cursor move autoplay did not make stops it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createReplayModeSection,
  createReviewAutoplay,
  REPLAY_EVAL_LOSS_MAX_MS,
  REPLAY_EVAL_LOSS_MIN_MS,
  REPLAY_FAST_MS,
  REPLAY_OFF_MAINLINE_MS,
  REPLAY_REALTIME_LAG_MS,
  REPLAY_REALTIME_MISSING_MS,
  REPLAY_REALTIME_OPENING_MS,
  REPLAY_SLOW_MS,
  type ReplayEval,
  type ReplaySpeed,
  replayDelayMs,
} from './review-autoplay.js';

describe('replayDelayMs', () => {
  const base = { onMainline: true, ply: 4, mainlinePlies: 10 };

  it('uses fixed delays for Fast and Slow, on or off the main line', () => {
    expect(replayDelayMs('fast', base)).toBe(REPLAY_FAST_MS);
    expect(replayDelayMs('slow', base)).toBe(REPLAY_SLOW_MS);
    expect(replayDelayMs('fast', { ...base, onMainline: false })).toBe(REPLAY_FAST_MS);
    expect(REPLAY_FAST_MS).toBe(1000);
    expect(REPLAY_SLOW_MS).toBe(5000);
  });

  it('waits the next move’s recorded think time in Real time', () => {
    const moveTimes = [100, 200, 300, 400, 4200, 600];
    // At ply 4 the next move is ply 5, whose time is moveTimes[4].
    expect(replayDelayMs('realtime', { ...base, moveTimes })).toBe(4200 + REPLAY_REALTIME_LAG_MS);
  });

  it('plays the first two moves quickly in Real time', () => {
    const moveTimes = [30_000, 30_000, 30_000];
    expect(replayDelayMs('realtime', { ...base, ply: 0, moveTimes })).toBe(
      REPLAY_REALTIME_OPENING_MS,
    );
    expect(replayDelayMs('realtime', { ...base, ply: 1, moveTimes })).toBe(
      REPLAY_REALTIME_OPENING_MS,
    );
  });

  it('falls back when a move has no recorded time or the line is a variation', () => {
    expect(replayDelayMs('realtime', { ...base, moveTimes: [1, 2] })).toBe(
      REPLAY_REALTIME_MISSING_MS,
    );
    expect(replayDelayMs('realtime', base)).toBe(REPLAY_REALTIME_MISSING_MS);
    expect(
      replayDelayMs('realtime', { ...base, onMainline: false, moveTimes: [9, 9, 9, 9, 9] }),
    ).toBe(REPLAY_OFF_MAINLINE_MS);
    expect(replayDelayMs('eval-loss', { ...base, onMainline: false })).toBe(REPLAY_OFF_MAINLINE_MS);
  });

  it('lingers in proportion to the eval swing of the next move, clamped', () => {
    const evals: Record<number, ReplayEval> = {
      4: { cp: 50, mate: null },
      5: { cp: -150, mate: null }, // a 200 cp drop
      6: { cp: -140, mate: null }, // a 10 cp change
      7: { cp: null, mate: 3 }, // a mate swing
    };
    const evalAt = (ply: number) => evals[ply] ?? null;
    expect(replayDelayMs('eval-loss', { ...base, ply: 4, evalAt })).toBe(200 * 30);
    expect(replayDelayMs('eval-loss', { ...base, ply: 5, evalAt })).toBe(REPLAY_EVAL_LOSS_MIN_MS);
    expect(replayDelayMs('eval-loss', { ...base, ply: 6, evalAt })).toBe(REPLAY_EVAL_LOSS_MAX_MS);
  });

  it('does not linger on the last position, and falls back without evals', () => {
    const evalAt = () => ({ cp: 0, mate: null });
    expect(replayDelayMs('eval-loss', { ...base, ply: 10, evalAt })).toBe(0);
    expect(replayDelayMs('eval-loss', { ...base, ply: 4 })).toBe(REPLAY_OFF_MAINLINE_MS);
    expect(replayDelayMs('eval-loss', { ...base, ply: 4, evalAt: () => null })).toBe(
      REPLAY_OFF_MAINLINE_MS,
    );
  });
});

/** A stand-in review: a cursor on a line of `length` plies; navigating reports
 *  to autoplay the way tree-review's afterNavigate does. */
function fakeReview(length: number, startAt = 0) {
  let ply = startAt;
  const changes: (ReplaySpeed | null)[] = [];
  const autoplay = createReviewAutoplay({
    step: () => {
      if (ply >= length) return false;
      navigate(ply + 1);
      return true;
    },
    restart: () => navigate(0),
    delayFor: () => 1000,
    onChange: (speed) => changes.push(speed),
  });
  function navigate(to: number): void {
    ply = to;
    autoplay.onNavigate();
  }
  return { autoplay, navigate, changes, ply: () => ply };
}

describe('createReviewAutoplay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('plays a move at once, then one per delay, and stops at the end of the line', () => {
    const review = fakeReview(3);
    review.autoplay.toggle('fast');
    expect(review.ply()).toBe(1);
    expect(review.autoplay.speed()).toBe('fast');
    vi.advanceTimersByTime(1000);
    expect(review.ply()).toBe(2);
    vi.advanceTimersByTime(1000);
    expect(review.ply()).toBe(3);
    vi.advanceTimersByTime(1000);
    expect(review.autoplay.speed()).toBeNull();
    expect(review.changes).toEqual(['fast', null]);
  });

  it('stops when the reader moves the cursor themselves', () => {
    const review = fakeReview(10);
    review.autoplay.toggle('slow');
    expect(review.ply()).toBe(1);
    review.navigate(0); // an arrow key, a move-list click, a board move
    expect(review.autoplay.speed()).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(review.ply()).toBe(0);
  });

  it('stops when the running mode is picked again, and switches to another mode', () => {
    const review = fakeReview(10);
    review.autoplay.toggle('fast');
    review.autoplay.toggle('slow');
    expect(review.autoplay.speed()).toBe('slow');
    // Switching does not play an extra move.
    expect(review.ply()).toBe(1);
    review.autoplay.toggle('slow');
    expect(review.autoplay.speed()).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(review.ply()).toBe(1);
  });

  it('starts again from the beginning when picked at the end of the line', () => {
    const review = fakeReview(4, 4);
    review.autoplay.toggle('fast');
    expect(review.ply()).toBe(0);
    expect(review.autoplay.speed()).toBe('fast');
    vi.advanceTimersByTime(1000);
    expect(review.ply()).toBe(1);
  });

  it('stops its timer on teardown', () => {
    const abort = new AbortController();
    let steps = 0;
    const autoplay = createReviewAutoplay({
      signal: abort.signal,
      step: () => {
        steps += 1;
        return true;
      },
      restart: () => {},
      delayFor: () => 1000,
    });
    autoplay.toggle('fast');
    abort.abort();
    vi.advanceTimersByTime(5000);
    expect(steps).toBe(1);
  });
});

describe('createReplayModeSection', () => {
  it('shows only the offered modes, marks the running one, and hides with none', () => {
    const review = fakeReview(10);
    let offered: ReplaySpeed[] = ['fast', 'slow'];
    let picks = 0;
    const section = createReplayModeSection({
      autoplay: review.autoplay,
      speeds: () => offered,
      onPick: () => {
        picks += 1;
      },
    });
    const button = (speed: ReplaySpeed) =>
      section.el.querySelector<HTMLButtonElement>(`[data-replay-speed="${speed}"]`)!;
    expect(section.el.hidden).toBe(false);
    expect(button('realtime').hidden).toBe(true);
    expect(button('eval-loss').hidden).toBe(true);
    expect(button('fast').textContent).toBe('Fast');

    button('slow').click();
    expect(picks).toBe(1);
    expect(review.autoplay.speed()).toBe('slow');
    expect(button('slow').getAttribute('aria-pressed')).toBe('true');
    expect(button('fast').getAttribute('aria-pressed')).toBe('false');

    button('slow').click();
    expect(review.autoplay.speed()).toBeNull();
    expect(button('slow').getAttribute('aria-pressed')).toBe('false');

    offered = [];
    section.sync();
    expect(section.el.hidden).toBe(true);
  });
});
