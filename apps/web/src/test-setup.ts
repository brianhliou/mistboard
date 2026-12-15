import { beforeEach } from 'vitest';
import { pinLadderStepArmForTests } from './ladder-step-split.js';
import { ANALYSIS_ENGINE_PREF_KEY } from './review/engine/analysis-engine-pref.js';

// happy-dom 21 rejects Animation.finished on cancel but misses the spec's
// PromiseIsHandled step. Browsers handle that base promise internally; only
// an unhandled derived promise (e.g. finished.then(...)) should report an error.
// https://w3c.github.io/web-animations/#canceling-an-animation
// Keep real animations and cancellation, including rejected finished promises.
if (typeof Animation !== 'undefined') {
  const cancelAnimation = Animation.prototype.cancel;
  Animation.prototype.cancel = function (): void {
    void this.finished.catch((error: unknown) => {
      if (!(error instanceof DOMException) || error.name !== 'AbortError') throw error;
    });
    cancelAnimation.call(this);
  };
}

// Ladder step split (#1432): the arm is a coin flip per browser, so a test that
// renders a post-game panel after a ladder win would pass or fail on the draw.
// Every test starts in the control arm; a test of the test arm pins it itself.
beforeEach(() => {
  pinLadderStepArmForTests('control');
});

// The analysis boards remember whether the engine was on
// (analysis-engine-pref.ts). Where a test file's storage lasts across its tests
// (Node 22 in CI), one test switching the engine on made the next board mount
// with it on, so that test's click turned it off. Every test starts from a
// first visit: the engine off.
beforeEach(() => {
  try {
    window.localStorage.removeItem(ANALYSIS_ENGINE_PREF_KEY);
  } catch {
    // No storage in this environment: nothing is remembered either.
  }
});
